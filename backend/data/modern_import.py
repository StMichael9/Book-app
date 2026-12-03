"""Modern import: add Open Library's most-read works first published in the last N years (default 10).

    CATALOGUE_DATABASE_URL=... python -m data.modern_import [--limit 2000] [--since-years 10] [--dry-run]

It looks in two places, most read first: across all subjects (a few pages), then within each of the 28 genres. Every book then
takes the same path as the nightly top-up and a reader's pick (`top_up.top_up`): the gate's shape rules, then
`catalogue_gate.vet` (cover, author, year and pages; no derivative; no duplicate; the daily cap and the storage guard), then
`promote`. A dry run writes nothing and lists the books it would add, so the owner can check them before a real run.
"""
from __future__ import annotations

import argparse
import datetime
import json
import logging
import os

from sqlalchemy import create_engine, func, select, text
from sqlalchemy.orm import Session

from models import Book

from data.taxonomy import GENRES, SUBJECT_ALIASES
from data.top_up import _search, top_up

MAX_LIMIT = 5000          # the gate's daily cap (CATALOGUE_PROMOTE_DAILY_CAP) also applies; the workflow raises it for this job
DEFAULT_LIMIT = 5000
OVERALL_PAGES = 30        # pages of 100; a run stops early once it has added its limit, so deep pages cost nothing until needed
GENRE_PAGES = 10
PER_GENRE = 100
MAX_DATABASE_MB = 512     # Michael, 2 Dec: stop growing the catalogue at 512 MB


def since_year(years: int, today: datetime.date | None = None) -> int:
    return (today or datetime.date.today()).year - max(1, years)


def modern_batches(since: int, overall_pages: int = OVERALL_PAGES, per_genre: int = PER_GENRE, genre_pages: int = GENRE_PAGES):
    """Most-read works first published in or after `since`: overall pages first, then each genre page by page.
    Books already held are skipped cheaply, so later nights reach deeper pages."""
    years = f"first_publish_year:[{since} TO *] AND language:eng"   # works with an English edition; its title and ISBNs are used
    for page in range(1, overall_pages + 1):
        yield _search({"q": years, "sort": "readinglog", "limit": 100, "page": page})
    for page in range(1, genre_pages + 1):
        for key, _label, _group in GENRES:
            subject = SUBJECT_ALIASES[key][0]
            yield _search({"q": f'subject:"{subject}" {years}', "sort": "readinglog", "limit": per_genre, "page": page})


def database_mb(db: Session) -> float:
    return float(db.scalar(text("SELECT pg_database_size(current_database()) / 1048576.0")))


def _until_full(db: Session, batches, max_mb: float):
    """Stop handing out batches once the database reaches `max_mb`."""
    for batch in batches:
        if database_mb(db) >= max_mb:
            return
        yield batch


def modern_import(db: Session, limit: int = DEFAULT_LIMIT, since_years: int = 10, dry_run: bool = False,
                  batches=None, picked: list | None = None, target_books: int | None = None,
                  max_mb: float = MAX_DATABASE_MB) -> dict:
    """Add up to `limit` books, never past `target_books` in the catalogue or `max_mb` of database."""
    since = since_year(since_years)
    books = db.scalar(select(func.count()).select_from(Book)) or 0
    size = database_mb(db)
    status = {"since": since, "books_before": books, "database_mb_before": round(size)}
    if target_books is not None and books >= target_books:
        return {**status, "stopped": "target_reached"}
    if size >= max_mb:
        return {**status, "stopped": "size_limit"}
    if target_books is not None:
        limit = min(limit, target_books - books)
    source = batches if batches is not None else modern_batches(since)
    report = top_up(db, limit, dry_run, _until_full(db, source, max_mb), cap=MAX_LIMIT, picked=picked)
    return {**status, **report}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    parser.add_argument("--since-years", type=int, default=10)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--target-books", type=int, default=None, help="stop once the catalogue holds this many books")
    parser.add_argument("--max-mb", type=float, default=MAX_DATABASE_MB, help="stop once the database reaches this size")
    parser.add_argument("--report-json", help="also write the counts to this file")
    args = parser.parse_args()
    url = os.getenv("CATALOGUE_DATABASE_URL")
    if not url:
        parser.error("CATALOGUE_DATABASE_URL must be set")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    engine = create_engine(url, pool_pre_ping=True)
    picked: list[str] = []
    try:
        with Session(engine) as db:
            result = modern_import(db, args.limit, args.since_years, args.dry_run, picked=picked,
                                   target_books=args.target_books, max_mb=args.max_mb)
            print("modern import:", result)
            if args.report_json:
                with open(args.report_json, "w", encoding="utf-8") as handle:
                    json.dump(result, handle, ensure_ascii=False)
        print(f"\n{'Would add' if args.dry_run else 'Added'} ({len(picked)}):")
        for line in picked:
            print("-", line)
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
