"""Copies every listed book's cover into our R2 bucket through the covers Worker, at the two sizes the app shows most
(120 and 360 px wide). Covers already stored are skipped by the Worker, so this can be re-run after each import.

Reads only books.cover_image_url (no reader data). Needs CATALOGUE_DATABASE_URL, COVERS_WORKER_URL and COVERS_FILL_SECRET.
Each POST stores up to 40 covers, so 70,000 books (140,000 covers) take about 3,500 Worker requests, well inside the free
plan's 100,000 a day.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from sqlalchemy import create_engine, text

OPEN_LIBRARY_COVER = re.compile(r"^https://covers\.openlibrary\.org/b/([a-z]{2,8})/([A-Za-z0-9_-]{1,64})-[SML]\.jpg(?:\?[^#]*)?$", re.I)
WIDTHS = (120, 360)
BATCH = 40


def cover_keys(urls):
    keys = []
    for url in urls:
        match = OPEN_LIBRARY_COVER.match(url or "")
        if match:
            keys.extend(f"{match.group(1).lower()}/{match.group(2)}/{width}" for width in WIDTHS)
    return list(dict.fromkeys(keys))


def post(worker, secret, items, tries=3):
    body = json.dumps({"items": items}).encode()
    for attempt in range(tries):
        request = urllib.request.Request(f"{worker.rstrip('/')}/fill", data=body, method="POST",
                                         headers={"content-type": "application/json", "x-fill-secret": secret,
                                                  "user-agent": "bookvane-cover-fill"})
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return json.load(response)
        except Exception as error:  # noqa: BLE001 - retried, then counted
            if attempt == tries - 1:
                return {"failed_batch": len(items), "error": type(error).__name__}
            time.sleep(5 * (attempt + 1))


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=0, help="only the first N books (by popularity)")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args(argv)
    worker, secret = os.environ["COVERS_WORKER_URL"], os.environ["COVERS_FILL_SECRET"]
    engine = create_engine(os.environ["CATALOGUE_DATABASE_URL"])
    sql = "SELECT cover_image_url FROM books WHERE is_listed ORDER BY popularity DESC NULLS LAST, id"
    if args.limit:
        sql += f" LIMIT {int(args.limit)}"
    with engine.connect() as connection:
        keys = cover_keys(row[0] for row in connection.execute(text(sql)))
    batches = [keys[i:i + BATCH] for i in range(0, len(keys), BATCH)]
    print(f"{len(keys)} covers in {len(batches)} batches", flush=True)
    totals: dict[str, int] = {}
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for done, counts in enumerate(pool.map(lambda items: post(worker, secret, items), batches), start=1):
            for name, value in counts.items():
                if isinstance(value, int):
                    totals[name] = totals.get(name, 0) + value
            if done % 100 == 0 or done == len(batches):
                print(f"{done}/{len(batches)} batches: {totals}", flush=True)
    failed = totals.get("failed_batch", 0) + totals.get("failed", 0)
    return 1 if failed > len(keys) // 20 else 0


if __name__ == "__main__":
    sys.exit(main())
