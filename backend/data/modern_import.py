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
import logging
import os

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from data.taxonomy import GENRES, SUBJECT_ALIASES
from data.top_up import _search, top_up

MAX_LIMIT = 2000          # the gate's own daily cap (CATALOGUE_PROMOTE_DAILY_CAP) stops a run earlier if it is lower
DEFAULT_LIMIT = 2000
OVERALL_PAGES = 5
PER_GENRE = 100


def since_year(years: int, today: datetime.date | None = None) -> int:
    return (today or datetime.date.today()).year - max(1, years)


def modern_batches(since: int, overall_pages: int = OVERALL_PAGES, per_genre: int = PER_GENRE):
    """Most-read works first published in or after `since`: overall pages first, then each genre."""
    years = f"first_publish_year:[{since} TO *]"
    for page in range(1, overall_pages + 1):
        yield _search({"q": years, "sort": "readinglog", "limit": 100, "page": page})
    for key, _label, _group in GENRES:
        subject = SUBJECT_ALIASES[key][0]
        yield _search({"q": f'subject:"{subject}" {years}', "sort": "readinglog", "limit": per_genre})


def modern_import(db: Session, limit: int = DEFAULT_LIMIT, since_years: int = 10, dry_run: bool = False,
                  batches=None, picked: list | None = None) -> dict:
    since = since_year(since_years)
    report = top_up(db, limit, dry_run, batches if batches is not None else modern_batches(since), cap=MAX_LIMIT,
                    picked=picked)
    return {"since": since, **report}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    parser.add_argument("--since-years", type=int, default=10)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    url = os.getenv("CATALOGUE_DATABASE_URL")
    if not url:
        parser.error("CATALOGUE_DATABASE_URL must be set")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    engine = create_engine(url, pool_pre_ping=True)
    picked: list[str] = []
    try:
        with Session(engine) as db:
            print("modern import:", modern_import(db, args.limit, args.since_years, args.dry_run, picked=picked))
        print(f"\n{'Would add' if args.dry_run else 'Added'} ({len(picked)}):")
        for line in picked:
            print("-", line)
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
