"""Works out each listed book's main cover colour (books.cover_color, "#rrggbb") for the book page header tint.

Reads the small (120 px) copy of each cover from our own covers Worker, so it never touches Open Library, and writes the colours
back in batches. Books that already have a colour are skipped, so it can be re-run after imports and cover fills. Reads only
cover URLs; writes only books.cover_color. Each cover is one Worker request, so a run is capped (--limit, default 50,000) to stay
well inside the Workers Free plan's 100,000 requests a day alongside the site's own traffic.
"""
from __future__ import annotations

import argparse
import colorsys
import io
import os
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image
from sqlalchemy import bindparam, create_engine, text

OPEN_LIBRARY_COVER = re.compile(r"^https://covers\.openlibrary\.org/b/([a-z]{2,8})/([A-Za-z0-9_-]{1,64})-[SML]\.jpg(?:\?[^#]*)?$", re.I)
AGENT = "bookvane-cover-colors (support@bookvane.me)"
WRITE_BATCH = 500


def dominant_color(image: Image.Image) -> str:
    """The cover's main colour: the largest of a few colour groups, passing over near-white and near-black (paper, text,
    borders) when a real colour holds a fair share of the cover."""
    small = image.convert("RGB").resize((32, 48))
    quantized = small.quantize(colors=6, method=Image.Quantize.MEDIANCUT)
    palette = quantized.getpalette()
    counts = sorted(quantized.getcolors(), reverse=True)
    total = sum(count for count, _ in counts)
    choices = []
    for count, index in counts:
        r, g, b = palette[index * 3:index * 3 + 3]
        _, lightness, _ = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
        choices.append((count, (r, g, b), 0.08 < lightness < 0.92))
    pick = next((rgb for count, rgb, usable in choices if usable and count >= total * 0.12), choices[0][1])
    return "#{:02x}{:02x}{:02x}".format(*pick)


def color_for(worker, url):
    match = OPEN_LIBRARY_COVER.match(url or "")
    if not match:
        return None
    request = urllib.request.Request(f"{worker.rstrip('/')}/b/{match.group(1).lower()}/{match.group(2)}/120.webp",
                                     headers={"user-agent": AGENT})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            if not response.url.startswith(worker.rstrip("/")):
                return None          # not stored yet: the Worker redirected; leave it for a later run
            data = response.read()
        with Image.open(io.BytesIO(data)) as image:
            return dominant_color(image)
    except Exception:  # noqa: BLE001 - an unreadable cover is left without a colour
        return None


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=50_000)
    parser.add_argument("--workers", type=int, default=16)
    args = parser.parse_args(argv)
    worker = os.environ["COVERS_WORKER_URL"]
    engine = create_engine(os.environ["CATALOGUE_DATABASE_URL"])
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT id, cover_image_url FROM books WHERE is_listed AND cover_color IS NULL "
                                       "ORDER BY popularity DESC NULLS LAST, id LIMIT :n"), {"n": int(args.limit)}).all()
    print(f"{len(rows)} books without a colour", flush=True)
    update = text("UPDATE books SET cover_color = :color WHERE id = :id AND cover_color IS NULL").bindparams(
        bindparam("color"), bindparam("id"))
    done = found = 0
    pending: list[dict] = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for (book_id, _), color in zip(rows, pool.map(lambda row: color_for(worker, row[1]), rows)):
            done += 1
            if color:
                found += 1
                pending.append({"id": book_id, "color": color})
            if len(pending) >= WRITE_BATCH or (done == len(rows) and pending):
                with engine.begin() as connection:
                    connection.execute(update, pending)
                pending.clear()
            if done % 5000 == 0 or done == len(rows):
                print(f"{done}/{len(rows)} books, {found} colours", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
