"""Read-only audit of the listed catalogue: how many books break each rule, 20 samples per check, and the golden-list result.

    python -m data.catalogue_audit --mode production [--samples 20] [--report FILE] [--baseline FILE] [--compare FILE]

Reads CATALOGUE_DATABASE_URL. Everything runs in one read-only transaction that is rolled back: nothing is written. Each check is one
SQL statement (or one pass over the listed books through `data.book_rules`), so the same rules the importers and the clean-up use decide
what is wrong. The audit sees only what the database holds (Open Library subjects and edition lists are not stored), so some checks are
proxies, named as such; the clean-up job reads Open Library for the real answer.

`--baseline FILE` saves the counts as JSON (the before numbers); `--compare FILE` adds the change against such a file and the exit
code is 3 when a check count rose or a golden book failed. The screen output is counts and golden totals only (the repository is public, so
Actions logs show no titles); `--report FILE` holds the titles and goes to `.local-dev/reports`.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
from collections import Counter
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from data import book_rules, cleaner

GOLDEN = Path(__file__).resolve().parent / "golden_books.csv"
LISTED = "b.is_listed"
_SHORT = "('childrens','drama','poetry','short_stories','graphic_novels','humor')"
_FICTION = "('literary_fiction','mystery_crime','thriller','horror','romance','fantasy','science_fiction','historical_fiction')"
_TAG = "EXISTS (SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id AND t.type = 'genre' WHERE bt.book_id = b.id AND t.name {cond})"
_YEAR_OF_EDITION = "substring(e.publication_date from '(1[4-9][0-9]{2}|20[0-9]{2})')::int"

# name -> (what it means, SQL selecting the book ids that fail). All over listed books; `b` is the book.
CHECKS: dict[str, tuple[str, str]] = {
    "pages_tiny": ("under 30 pages and not a picture book, play, poem, short story, comic or humour book",
                   f"SELECT b.id FROM books b WHERE {LISTED} AND b.page_count < 30 AND NOT " + _TAG.format(cond=f"IN {_SHORT}")),
    "pages_huge": ("over 1,500 pages", f"SELECT b.id FROM books b WHERE {LISTED} AND b.page_count > 1500"),
    "year_after_edition": ("the year is more than 2 years later than an edition we hold (a reprint year)",
                           f"SELECT b.id FROM books b WHERE {LISTED} AND b.published_year > (SELECT min({_YEAR_OF_EDITION}) FROM editions e "
                           "WHERE e.book_id = b.id) + 2"),
    "year_placeholder": ("a bare century (1800, 1900, 2000) or a year in the future",
                         f"SELECT b.id FROM books b WHERE {LISTED} AND (b.published_year % 100 = 0 OR b.published_year > date_part('year', now()) + 1)"),
    "drama_beside_novel_genre": ("Drama together with a novel genre (proxy: Open Library's bare 'Drama' on a novel)",
                                 f"SELECT b.id FROM books b WHERE {LISTED} AND " + _TAG.format(cond="= 'drama'") + " AND "
                                 + _TAG.format(cond=f"IN {_FICTION}") + " AND NOT " + _TAG.format(cond="IN ('poetry','classics')")),
    "genres_over_three": ("more than three genres",
                          f"SELECT b.id FROM books b WHERE {LISTED} AND (SELECT count(*) FROM book_tags bt JOIN tags t ON t.id = bt.tag_id "
                          "AND t.type = 'genre' WHERE bt.book_id = b.id) > 3"),
    "genres_none": ("no genre at all",
                    f"SELECT b.id FROM books b WHERE {LISTED} AND NOT EXISTS (SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id "
                    "AND t.type = 'genre' WHERE bt.book_id = b.id)"),
    "childrens_with_adult_length": ("Children's on a book of 450 pages or more with a novel genre (proxy: an adult classic read as a children's book)",
                                    f"SELECT b.id FROM books b WHERE {LISTED} AND b.page_count >= 450 AND " + _TAG.format(cond="= 'childrens'")
                                    + " AND " + _TAG.format(cond=f"IN {_FICTION}")),
    "classics_after_1980": ("Classics on a book first published in 1980 or later",
                            f"SELECT b.id FROM books b WHERE {LISTED} AND b.published_year >= 1980 AND " + _TAG.format(cond="= 'classics'")),
    "description_none": ("no description", f"SELECT b.id FROM books b WHERE {LISTED} AND coalesce(btrim(b.description), '') = ''"),
    "title_not_latin": ("a title in another alphabet and no English title to show for it",
                        f"SELECT b.id FROM books b WHERE {LISTED} AND b.title !~ '[A-Za-z0-9]' AND NOT EXISTS (SELECT 1 FROM book_title_aliases a "
                        "WHERE a.book_id = b.id AND a.language = 'eng')"),
    "authors_none": ("no author", f"SELECT b.id FROM books b WHERE {LISTED} AND NOT EXISTS (SELECT 1 FROM book_authors ba WHERE ba.book_id = b.id)"),
    "authors_over_three": ("more than three authors",
                           f"SELECT b.id FROM books b WHERE {LISTED} AND (SELECT count(*) FROM book_authors ba WHERE ba.book_id = b.id) > 3"),
    "duplicate_title": ("another listed book has the same title (the clean-up folds the real copies)",
                        f"SELECT b.id FROM books b WHERE {LISTED} AND EXISTS (SELECT 1 FROM books o WHERE o.is_listed AND o.id <> b.id AND o.title_key = b.title_key)"),
    "cover_colour_missing": ("a cover but no cover colour",
                             f"SELECT b.id FROM books b WHERE {LISTED} AND b.cover_color IS NULL"),
    "foreign_title_or_language": ("a non-Latin title, or a preferred edition with no English language",
                                  f"SELECT b.id FROM books b LEFT JOIN editions pe ON pe.id = b.preferred_edition_id WHERE {LISTED} AND "
                                  "(b.title ~ '[^\\u0001-\\u024F\\u2000-\\u206F]' OR (pe.id IS NOT NULL AND jsonb_array_length(pe.languages) > 0 "
                                  "AND NOT pe.languages @> '\"/languages/eng\"'::jsonb))"),
}
ORDER = "ORDER BY b.popularity DESC NULLS LAST, b.id"
LABEL = "SELECT b.id, b.title, b.published_year, b.page_count, (SELECT string_agg(a.name, '; ' ORDER BY a.id) FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = b.id) AS authors FROM books b WHERE b.id = ANY(:ids)"


def _samples(db, ids: list[int]) -> list[dict]:
    if not ids:
        return []
    rows = {r.id: r for r in db.execute(text(LABEL), {"ids": ids})}
    return [{"id": i, "title": rows[i].title, "year": rows[i].published_year, "pages": rows[i].page_count, "authors": rows[i].authors}
            for i in ids if i in rows]


def _sql_checks(db, samples: int) -> dict:
    out = {}
    for name, (meaning, sql) in CHECKS.items():
        count = db.scalar(text(f"SELECT count(*) FROM ({sql}) x"))
        ids = [r[0] for r in db.execute(text(f"SELECT b.id FROM books b WHERE b.id IN ({sql}) {ORDER} LIMIT :n"), {"n": samples})]
        out[name] = {"meaning": meaning, "count": count, "samples": _samples(db, ids)}
    return out


def _python_checks(db, samples: int) -> dict:
    """Checks that need the rulebook's Python (names and non-books) over the listed books' titles and authors."""
    rows = db.execute(text(
        "SELECT b.id, b.title, (SELECT array_agg(a.name ORDER BY a.id) FROM book_authors ba JOIN authors a ON a.id = ba.author_id "
        "WHERE ba.book_id = b.id) AS authors FROM books b WHERE b.is_listed " + ORDER)).all()
    bad_names, non_books, reasons = [], [], Counter()
    for row in rows:
        names = row.authors or []
        if any(("," in n or "(" in n) and cleaner.fix_author_name(n)[1] for n in names):
            bad_names.append(row.id)
        reason = book_rules.is_non_book(row.title, names)
        if reason:
            non_books.append(row.id)
            reasons[reason] += 1
    return {
        "author_names_need_cleaning": {"meaning": "an author name the name rules would rewrite (Surname, Given; brackets)",
                                       "count": len(bad_names), "samples": _samples(db, bad_names[:samples])},
        "non_books": {"meaning": "conference proceedings, box or gift sets, omnibus records, toy books, study aids",
                      "count": len(non_books), "samples": _samples(db, non_books[:samples]), "by_reason": dict(reasons)},
    }


def _golden(db, path: Path) -> dict:
    """Each golden book: found once (when it must be), year within one, pages in range, genres that must and must not appear.

    A row whose `source` is `unverified` (its year could not be checked against a reference) is still run, but its result is counted
    apart and never as a failure. A book that is not found is sorted: found_unlisted (in the catalogue, not listed),
    found_foreign_title (listed under another language's title; the English title is one of its aliases), only_retellings (only a
    book by another author has the title) or missing."""
    with open(path, encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    args = {"titles": [r["title"] for r in rows], "idx": list(range(len(rows)))}
    found = db.execute(text(
        "SELECT g.i, b.id, b.title, b.published_year, b.page_count, b.is_listed, "
        "(SELECT array_agg(a.name) FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = b.id) AS authors, "
        "(SELECT coalesce(array_agg(t.name), '{}') FROM book_tags bt JOIN tags t ON t.id = bt.tag_id AND t.type = 'genre' WHERE bt.book_id = b.id) AS genres "
        "FROM unnest(CAST(:titles AS text[]), CAST(:idx AS int[])) AS g(title, i) "
        "JOIN books b ON b.title_key = bookvane_search_key(g.title)"), args).all()
    aliased = db.execute(text(
        "SELECT g.i, b.id, b.is_listed, "
        "(SELECT array_agg(a.name) FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = b.id) AS authors "
        "FROM unnest(CAST(:titles AS text[]), CAST(:idx AS int[])) AS g(title, i) "
        "JOIN book_title_aliases al ON al.title_key = bookvane_search_key(g.title) JOIN books b ON b.id = al.book_id"),
        args).all()
    by_row: dict[int, list] = {}
    for item in found:
        by_row.setdefault(item.i, []).append(item)
    alias_by_row: dict[int, list] = {}
    for item in aliased:
        alias_by_row.setdefault(item.i, []).append(item)
    passed, failed, not_found = 0, [], {"found_unlisted": [], "found_foreign_title": [], "only_retellings": [], "missing": []}
    unverified = {"total": 0, "passed": 0, "failed": [], "not_found": 0}
    for index, row in enumerate(rows):
        loose = (row.get("source") or "unverified").strip().lower() == "unverified"
        bucket = unverified if loose else None
        if loose:
            unverified["total"] += 1
        surname = cleaner.name_tokens(row["author"])[-1:] or [""]
        by_author = lambda items: [b for b in items if any(surname[0] in cleaner.name_tokens(n) for n in b.authors or [])]
        everything = by_row.get(index, [])
        mine = by_author([b for b in everything if b.is_listed])
        if not mine:
            entry = {"title": row["title"], "author": row["author"], "why": ["not found"]}
            if by_author([b for b in everything if not b.is_listed]):
                kind = "found_unlisted"
            elif by_author([a for a in alias_by_row.get(index, [])]):
                kind = "found_foreign_title"
            elif [b for b in everything if b.is_listed]:
                kind = "only_retellings"
            else:
                kind = "missing"
            if loose:
                unverified["not_found"] += 1
            else:
                not_found[kind].append(entry)
                failed.append({**entry, "why": [f"not found ({kind})"]})
            continue
        problems = []
        if row["single_copy"] == "1" and len(mine) > 1:
            problems.append(f"{len(mine)} copies")
        book = max(mine, key=lambda b: (len(b.genres), -b.i))
        if row["first_year"] and (book.published_year is None or abs(book.published_year - int(row["first_year"])) > 1):
            problems.append(f"year {book.published_year}, expected {row['first_year']}")
        if book.page_count is None or not int(row["pages_min"]) <= book.page_count <= int(row["pages_max"]):
            problems.append(f"{book.page_count} pages, expected {row['pages_min']}-{row['pages_max']}")
        if row["genres_must"] and row["genres_must"] not in book.genres:
            problems.append(f"missing genre {row['genres_must']} (has {', '.join(book.genres) or 'none'})")
        for bad in filter(None, row["genres_not"].split(";")):
            if bad in book.genres:
                problems.append(f"has {bad}")
        if bucket is not None:
            if problems:
                bucket["failed"].append({"title": row["title"], "author": row["author"], "book_id": book.id, "why": problems})
            else:
                bucket["passed"] += 1
        elif problems:
            failed.append({"title": row["title"], "author": row["author"], "book_id": book.id, "why": problems})
        else:
            passed += 1
    return {"total": len(rows) - unverified["total"], "passed": passed, "failed": failed, "unverified": unverified,
            "not_found": {k: len(v) for k, v in not_found.items()}, "not_found_titles": not_found}


def audit(factory: sessionmaker, *, samples: int = 20, golden: Path | None = GOLDEN) -> dict:
    """One read-only pass. Nothing is written; the transaction is rolled back."""
    with factory() as db:
        db.execute(text("SET TRANSACTION READ ONLY"))
        db.execute(text("SET LOCAL statement_timeout = '600s'"))
        listed = db.scalar(text("SELECT count(*) FROM books WHERE is_listed"))
        checks = {**_sql_checks(db, samples), **_python_checks(db, samples)}
        result = {"listed": listed, "checks": checks, "golden": _golden(db, golden) if golden else None}
        db.rollback()
    return result


def counts(report: dict) -> dict:
    """Only numbers: safe for a public log and for the baseline file."""
    gold = report.get("golden")
    return {"listed": report["listed"], "checks": {name: item["count"] for name, item in report["checks"].items()},
            "golden": None if gold is None else {"total": gold["total"], "passed": gold["passed"], "failed": len(gold["failed"]),
                                                 "not_found": gold["not_found"],
                                                 "unverified": {"total": gold["unverified"]["total"], "passed": gold["unverified"]["passed"],
                                                                "failed": len(gold["unverified"]["failed"]), "not_found": gold["unverified"]["not_found"]}}}


def compare(now: dict, before: dict, slack: int = 0) -> dict:
    """Which checks rose against a baseline, and whether the golden passes fell. `slack` (percent, and at least that many books) is what
    the nightly top-up may add before a weekly check calls it a problem; a famous book that breaks always counts."""
    def allowed(count: int) -> int:
        return count + max(slack, count * slack // 100)
    rose = {name: (before["checks"].get(name, 0), value) for name, value in now["checks"].items() if value > allowed(before["checks"].get(name, 0))}
    right = lambda g: g["passed"] + g.get("unverified", {}).get("passed", 0)
    golden_fell = bool(now["golden"] and before.get("golden") and right(now["golden"]) < right(before["golden"]))
    return {"rose": rose, "golden_fell": golden_fell}


def markdown(report: dict, *, counts_only: bool = False, baseline: dict | None = None) -> str:
    lines = ["# Catalogue audit", "", f"Listed books: {report['listed']}", "", "| check | count | meaning |", "|---|---|---|"]
    for name, item in report["checks"].items():
        before = "" if not baseline else f" (was {baseline['checks'].get(name, '?')})"
        lines.append(f"| {name} | {item['count']}{before} | {item['meaning']} |")
    gold = report.get("golden")
    if gold:
        nf = gold["not_found"]
        lines += ["", f"Golden list (verified rows): {gold['passed']} of {gold['total']} pass, {len(gold['failed'])} fail",
                  f"Not found: found_unlisted {nf['found_unlisted']}, found_foreign_title {nf['found_foreign_title']}, "
                  f"only_retellings {nf['only_retellings']}, missing {nf['missing']}",
                  f"Unverified rows (not counted as failures): {gold['unverified']['total']}, {gold['unverified']['passed']} pass, "
                  f"{len(gold['unverified']['failed'])} fail, {gold['unverified']['not_found']} not found"]
    if "by_reason" in report["checks"].get("non_books", {}):
        lines += ["", "Non-books by reason: " + ", ".join(f"{k} {v}" for k, v in sorted(report["checks"]["non_books"]["by_reason"].items()))]
    if counts_only:
        return "\n".join(lines) + "\n"
    for name, item in report["checks"].items():
        if item["samples"]:
            lines += ["", f"## {name} ({item['count']})", ""]
            lines += [f"- #{s['id']} {s['title']} ({s['year']}, {s['pages']} pages) by {s['authors']}" for s in item["samples"]]
    if gold and gold["failed"]:
        lines += ["", "## Golden list failures", ""]
        lines += [f"- {f['title']} ({f['author']}): {'; '.join(f['why'])}" for f in gold["failed"]]
    if gold and gold["unverified"]["failed"]:
        lines += ["", "## Unverified rows that disagree with the catalogue (check the row before the book)", ""]
        lines += [f"- {f['title']} ({f['author']}): {'; '.join(f['why'])}" for f in gold["unverified"]["failed"]]
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mode", choices=("test", "production"), required=True)
    parser.add_argument("--samples", type=int, default=20)
    parser.add_argument("--report")
    parser.add_argument("--baseline", help="save the counts here (JSON)")
    parser.add_argument("--compare", help="compare with a saved baseline; exit 3 if a count rose or a golden book fails")
    parser.add_argument("--slack", type=int, default=0, help="with --compare: a count may rise by this percent (and at least this many)")
    parser.add_argument("--golden", default=str(GOLDEN))
    args = parser.parse_args()
    url = os.getenv("CATALOGUE_DATABASE_URL")
    if not url:
        parser.error("CATALOGUE_DATABASE_URL must be set")
    from data.config import validate_database_target
    validate_database_target(url, args.mode)
    engine = create_engine(url, pool_pre_ping=True)
    try:
        report = audit(sessionmaker(bind=engine), samples=args.samples, golden=Path(args.golden))
    finally:
        engine.dispose()
    now = counts(report)
    before = json.loads(Path(args.compare).read_text(encoding="utf-8")) if args.compare else None
    if args.baseline:
        Path(args.baseline).write_text(json.dumps(now, indent=1), encoding="utf-8")
    if args.report:
        Path(args.report).write_text(markdown(report, baseline=before), encoding="utf-8")
    print(markdown(report, counts_only=True, baseline=before))      # the log is public: counts only; titles go to --report
    if before:
        verdict = compare(now, before, args.slack)
        if verdict["rose"] or verdict["golden_fell"]:
            print("WORSE:", json.dumps(verdict))
            raise SystemExit(3)


if __name__ == "__main__":
    main()
