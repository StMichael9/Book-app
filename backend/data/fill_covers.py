"""Copies every listed book's cover into our R2 bucket through the covers Worker, at the two sizes the app shows most
(120 and 360 px wide, never enlarged, WebP at quality 80, like the wsrv.nl copies the app used before).

The job fetches each original from Open Library itself and resizes it here, so it depends on no outside image service.
It asks the Worker which covers are missing first (POST /have), so a re-run only does new books: run it after each import.

Reads only books.cover_image_url (no reader data). Needs CATALOGUE_DATABASE_URL, COVERS_WORKER_URL and COVERS_FILL_SECRET.
Worker requests: one /have per 250 books and one /store per 100 covers, so a full catalogue is about 2,000 requests, far
inside the free plan's 100,000 a day.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import re
import struct
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image
from sqlalchemy import create_engine, text

OPEN_LIBRARY_COVER = re.compile(r"^https://covers\.openlibrary\.org/b/([a-z]{2,8})/([A-Za-z0-9_-]{1,64})-[SML]\.jpg(?:\?[^#]*)?$", re.I)
WIDTHS = (120, 360)
HAVE_BATCH = 250            # books per /have call (two keys each, the Worker takes 500)
STORE_BATCH = 100           # covers per /store call
MAX_IMAGE = 400_000
MIN_BYTES = 1000
AGENT = "bookvane-cover-fill (support@bookvane.me)"


def book_keys(urls):
    books = []
    for url in urls:
        match = OPEN_LIBRARY_COVER.match(url or "")
        if match:
            books.append((match.group(1).lower(), match.group(2)))
    return list(dict.fromkeys(books))


def worker_call(worker, secret, path, body: bytes, content_type: str, tries=4):
    for attempt in range(tries):
        request = urllib.request.Request(f"{worker.rstrip('/')}{path}", data=body, method="POST",
                                         headers={"content-type": content_type, "x-fill-secret": secret, "user-agent": AGENT})
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return json.load(response)
        except Exception:  # noqa: BLE001 - retried, then reported by the caller
            if attempt == tries - 1:
                return None
            time.sleep(5 * (attempt + 1))


def archive_url(kind, key):
    """Open Library keeps its covers at the Internet Archive and redirects each request there, but it limits those redirects
    to about 100 per 5 minutes per address. A cover id maps straight to its archive file, so the job asks the archive itself."""
    if kind != "id" or not key.isdigit():
        return None
    number = int(key)
    item = f"l_covers_{number // 1_000_000:04d}"
    return f"https://archive.org/download/{item}/{item}_{(number // 10_000) % 100:02d}.zip/{number:010d}-L.jpg"


def fetch_original(kind, key, tries=3):
    archived = archive_url(kind, key)
    if archived:
        data = fetch_url(archived, tries=2)
        if data:
            return data
    return fetch_url(f"https://covers.openlibrary.org/b/{kind}/{key}-L.jpg?default=false", tries)


def fetch_url(url, tries=3):
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"user-agent": AGENT}), timeout=60) as response:
                data = response.read()
            return data if len(data) >= MIN_BYTES else None
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            time.sleep(3 * (attempt + 1))
        except Exception:  # noqa: BLE001 - network hiccup, retried
            time.sleep(3 * (attempt + 1))
    return None


def resize(original: bytes, widths):
    out = {}
    with Image.open(io.BytesIO(original)) as image:
        image = image.convert("RGB")
        for width in widths:
            target = min(width, image.width)
            height = max(1, round(image.height * target / image.width))
            buffer = io.BytesIO()
            image.resize((target, height), Image.LANCZOS).save(buffer, "WEBP", quality=80, method=4)
            data = buffer.getvalue()
            if MIN_BYTES <= len(data) <= MAX_IMAGE:
                out[width] = data
    return out


def make_covers(book, missing_widths):
    kind, key = book
    original = fetch_original(kind, key)
    if original is None:
        return book, None
    try:
        return book, resize(original, missing_widths)
    except Exception:  # noqa: BLE001 - an unreadable image is counted as missing
        return book, None


def pack(covers):
    header = json.dumps([{"key": key, "size": len(data)} for key, data in covers]).encode()
    return struct.pack(">I", len(header)) + header + b"".join(data for _, data in covers)


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=0, help="only the first N books (by popularity)")
    parser.add_argument("--workers", type=int, default=16)
    args = parser.parse_args(argv)
    worker, secret = os.environ["COVERS_WORKER_URL"], os.environ["COVERS_FILL_SECRET"]
    engine = create_engine(os.environ["CATALOGUE_DATABASE_URL"])
    sql = "SELECT cover_image_url FROM books WHERE is_listed ORDER BY popularity DESC NULLS LAST, id"
    if args.limit:
        sql += f" LIMIT {int(args.limit)}"
    with engine.connect() as connection:
        books = book_keys(row[0] for row in connection.execute(text(sql)))
    print(f"{len(books)} books", flush=True)
    totals = {"stored": 0, "kept": 0, "no_cover": 0, "worker_errors": 0}
    pending: list[tuple[str, bytes]] = []

    def flush(force=False):
        while pending and (force or len(pending) >= STORE_BATCH):
            batch = pending[:STORE_BATCH]
            del pending[:STORE_BATCH]
            result = worker_call(worker, secret, "/store", pack(batch), "application/octet-stream")
            if result is None:
                totals["worker_errors"] += len(batch)
            else:
                totals["stored"] += result.get("stored", 0)

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for start in range(0, len(books), HAVE_BATCH):
            chunk = books[start:start + HAVE_BATCH]
            keys = [f"{kind}/{key}/{width}" for kind, key in chunk for width in WIDTHS]
            answer = worker_call(worker, secret, "/have", json.dumps({"items": keys}).encode(), "application/json")
            if answer is None:
                totals["worker_errors"] += len(keys)
                continue
            missing = set(answer["missing"])
            totals["kept"] += len(keys) - len(missing)
            todo = [(book, [w for w in WIDTHS if f"{book[0]}/{book[1]}/{w}" in missing]) for book in chunk]
            todo = [(book, widths) for book, widths in todo if widths]
            for (kind, key), covers in pool.map(lambda item: make_covers(*item), todo):
                if not covers:
                    totals["no_cover"] += 1
                    continue
                pending.extend((f"{kind}/{key}/{width}", data) for width, data in covers.items())
                flush()
            done = min(start + HAVE_BATCH, len(books))
            if done % 5000 < HAVE_BATCH or done == len(books):
                print(f"{done}/{len(books)} books: {totals}", flush=True)
    flush(force=True)
    print(f"done: {totals}", flush=True)
    return 1 if totals["worker_errors"] > len(books) // 20 else 0


if __name__ == "__main__":
    sys.exit(main())
