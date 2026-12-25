"""Build a catalogue batch away from production, then load it in one short transaction.

The slow work (Open Library lookups, the gate, cleaning) runs against a disposable copy of the catalogue tables on the GitHub
runner. Neon is touched twice: a quick read-only copy at the start, and one load transaction at the end, after Michael approves.

    python -m data.stage_batch watermark --db LOCAL_URL --out watermark.json
    python -m data.stage_batch export    --db LOCAL_URL --watermark watermark.json --out batch.json --report report.md
    python -m data.stage_batch load      --db TARGET_URL --batch batch.json [--fixes fixes.json.gz] [--max-mb 512] [--dry-run]

A batch is self-contained: each book carries its authors (by Open Library key, or name only), its edition and ISBNs, and its
tags by (name, type). Loading never reuses staged ids, so books readers add to production in the meantime can't collide; a book
whose work key production already holds is skipped.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import logging
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection

from data import clean, cleaner, taxonomy

log = logging.getLogger("bookvane.catalogue")
BATCH_VERSION = 1
MAX_DATABASE_MB = 512
BOOK_FIELDS = ("title", "subtitle", "description", "published_year", "cover_image_url", "page_count", "isbn13",
               "source_managed_fields", "popularity", "quality_score", "added_via", "added_at")


def watermark(conn: Connection) -> dict:
    """The highest ids in the copy before anything is added: everything above them is the batch."""
    row = conn.execute(text("SELECT (SELECT coalesce(max(id), 0) FROM books) AS books, "
                            "(SELECT coalesce(max(id), 0) FROM authors) AS authors, "
                            "(SELECT coalesce(max(id), 0) FROM editions) AS editions, "
                            "pg_database_size(current_database()) AS bytes")).mappings().one()
    return dict(row)


def export_batch(conn: Connection, mark: dict) -> list[dict]:
    books = conn.execute(text(f"SELECT id, source_id, {', '.join(BOOK_FIELDS)}, preferred_edition_id FROM books "
                              "WHERE id > :b ORDER BY id"), {"b": mark["books"]}).mappings().all()
    ids = [b["id"] for b in books]
    if not ids:
        return []
    authors, editions, isbns, tags = {}, {}, {}, {}
    for r in conn.execute(text("SELECT ba.book_id, a.source_id, a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id "
                               "WHERE ba.book_id = ANY(:ids) ORDER BY ba.book_id, a.id"), {"ids": ids}).mappings():
        authors.setdefault(r["book_id"], []).append({"key": r["source_id"], "name": r["name"]})
    for r in conn.execute(text("SELECT id, book_id, source_id, page_count, cover_image_url FROM editions WHERE book_id = ANY(:ids)"),
                          {"ids": ids}).mappings():
        editions[r["id"]] = dict(r)
    if editions:
        for r in conn.execute(text("SELECT edition_id, isbn13 FROM edition_isbns WHERE edition_id = ANY(:ids) ORDER BY isbn13"),
                              {"ids": list(editions)}).mappings():
            isbns.setdefault(r["edition_id"], []).append(r["isbn13"])
    for r in conn.execute(text("SELECT bt.book_id, t.name, t.type::text AS type FROM book_tags bt JOIN tags t ON t.id = bt.tag_id "
                               "WHERE bt.book_id = ANY(:ids) ORDER BY t.name"), {"ids": ids}).mappings():
        tags.setdefault(r["book_id"], []).append([r["name"], r["type"]])
    out = []
    for b in books:
        edition = editions.get(b["preferred_edition_id"])
        record = {"source_id": b["source_id"], **{f: b[f] for f in BOOK_FIELDS},
                  "authors": authors.get(b["id"], []), "tags": tags.get(b["id"], []),
                  "edition": None if edition is None else {"source_id": edition["source_id"], "page_count": edition["page_count"],
                                                           "cover_image_url": edition["cover_image_url"],
                                                           "isbns": isbns.get(edition["id"], [])}}
        if isinstance(record["added_at"], datetime):
            record["added_at"] = record["added_at"].isoformat()
        out.append(record)
    return out


def report(records: list[dict], mark: dict, size_after: int, import_report: dict | None = None, sample: int = 8) -> str:
    years = Counter((r["published_year"] // 5) * 5 if r["published_year"] else None for r in records)
    genres = Counter(name for r in records for name, kind in r["tags"] if kind == "genre")
    lines = ["# Catalogue batch report", "",
             f"- Books in the batch: **{len(records)}**",
             f"- Catalogue before: {mark['books_total'] if 'books_total' in mark else 'n/a'} books",
             f"- Copy size before: {mark['bytes'] // 1048576} MB, after: {size_after // 1048576} MB "
             f"(+{(size_after - mark['bytes']) // 1048576} MB)",
             f"- No description: {sum(1 for r in records if not (r['description'] or '').strip())}",
             f"- No edition: {sum(1 for r in records if not r['edition'])}",
             f"- No ISBN on the edition: {sum(1 for r in records if not (r['edition'] or {}).get('isbns'))}",
             f"- No genre tag: {sum(1 for r in records if not any(kind == 'genre' for _name, kind in r['tags']))}",
             f"- Author keys not in the stored form (/authors/OL...A): "
             f"{sum(1 for r in records for a in r['authors'] if a['key'] and not a['key'].startswith('/authors/'))}", ""]
    if import_report:
        lines += ["## Import counts", "", *[f"- {k}: {v}" for k, v in sorted(import_report.items())], ""]
    lines += ["## By first-published year (5-year bands)", "",
              *[f"- {y if y is not None else 'unknown'}: {n}" for y, n in sorted(years.items(), key=lambda i: (i[0] is None, i[0]))], ""]
    lines += ["## By genre (top 28)", "", *[f"- {g}: {n}" for g, n in genres.most_common(28)], ""]
    lines += ["## Most popular in the batch", ""]
    top = sorted(records, key=lambda r: -(r["popularity"] or 0))[:40]
    lines += [f"- {r['title']} ({r['published_year']}) by {', '.join(a['name'] for a in r['authors'])}" for r in top]
    by_genre = {}
    for r in records:
        for name, kind in r["tags"]:
            if kind == "genre" and len(by_genre.setdefault(name, [])) < sample:
                by_genre[name].append(r)
    lines += ["", "## Samples by genre", ""]
    for name in sorted(by_genre):
        lines.append(f"**{name}:** " + "; ".join(f"{r['title']} ({r['published_year']})" for r in by_genre[name]))
    return "\n".join(lines) + "\n"


FIXABLE = {"title": 1, "description": 2, "published_year": 4, "page_count": 32, "authors": 0, "genres": 0}          # field: its "Open Library manages this" bit


def read_fixes(path: str) -> dict:
    """The approved fixes to a batch. The checksum goes into the run log: it shows which file was used."""
    raw = Path(path).read_bytes()
    print("fixes file sha256", hashlib.sha256(raw).hexdigest())
    return json.loads(gzip.decompress(raw) if path.endswith(".gz") else raw)


def apply_fixes(records: list[dict], fixes: dict) -> tuple[list[dict], dict]:
    """The batch with the approved fixes: {"skip": [work keys left out], "set": {work key: {field: value}}}. A fixed field stops being
    managed by Open Library, so a later refresh can't bring the mistake back. A fix for a book the batch doesn't hold, or for a field
    nobody approved, stops the load: the two files don't belong together."""
    skip, changes = set(fixes.get("skip", [])), fixes.get("set", {})
    if stray := (skip | set(changes)) - {r["source_id"] for r in records}:
        raise ValueError(f"{len(stray)} fixes are for books this batch doesn't hold")
    if unknown := {f for c in changes.values() for f in c} - set(FIXABLE):
        raise ValueError(f"unknown fields in the fixes: {sorted(unknown)}")
    if unknown := {g for c in changes.values() for g in c.get("genres", [])} - set(taxonomy.GENRE_KEYS):
        raise ValueError(f"unknown genres in the fixes: {sorted(unknown)}")
    out, counts = [], Counter(skipped=len(skip))
    for record in records:
        if record["source_id"] in skip:
            continue
        change = dict(changes.get(record["source_id"], {}))
        bits = record["source_managed_fields"] or 0
        for field in change:
            bits &= ~FIXABLE[field]
            counts[f"fixed_{field}"] += 1
        if "genres" in change:
            change["tags"] = [t for t in record["tags"] if t[1] != "genre"] + [[name, "genre"] for name in change.pop("genres")]
        out.append({**record, **change, "source_managed_fields": bits})
    return out, dict(counts)


_STAGE_DDL = """
CREATE TEMP TABLE sb_books (src text PRIMARY KEY, title text, subtitle text, description text, published_year int,
  cover_image_url text, page_count int, isbn13 varchar(13), source_managed_fields int, popularity float8, quality_score smallint,
  added_via varchar(20), added_at timestamptz, edition_src text, edition_pages int, edition_cover text) ON COMMIT DROP;
CREATE TEMP TABLE sb_authors (book_src text, pos int, author_src text, name text) ON COMMIT DROP;
CREATE TEMP TABLE sb_isbns (edition_src text, isbn13 varchar(13)) ON COMMIT DROP;
CREATE TEMP TABLE sb_tags (book_src text, name text, type text) ON COMMIT DROP;
CREATE TEMP TABLE sb_book_map (id int, src text) ON COMMIT DROP;
CREATE TEMP TABLE sb_edition_map (id int, src text) ON COMMIT DROP;
"""


SEND_ROWS = 2000


def _send(conn: Connection, table: str, rows: list[dict]) -> None:
    """Fill a staging table, thousands of rows a statement. One statement a row costs a network round trip each: 12,683 books and their
    authors, ISBNs and tags would have held the transaction open for over half an hour."""
    for start in range(0, len(rows), SEND_ROWS):
        conn.execute(text(f"INSERT INTO {table} SELECT * FROM jsonb_populate_recordset(NULL::{table}, CAST(:rows AS jsonb)) ON CONFLICT DO NOTHING"),
                     {"rows": json.dumps(rows[start:start + SEND_ROWS])})


def load_batch(conn: Connection, records: list[dict], max_mb: float = MAX_DATABASE_MB) -> dict:
    """Insert a batch in the caller's transaction. Raises (so the caller rolls back) if it would pass `max_mb`."""
    for statement in filter(str.strip, _STAGE_DDL.split(";")):
        conn.execute(text(statement))
    rows = [{"src": r["source_id"], **{f: r[f] for f in BOOK_FIELDS},
             "edition_src": (r["edition"] or {}).get("source_id"), "edition_pages": (r["edition"] or {}).get("page_count"),
             "edition_cover": (r["edition"] or {}).get("cover_image_url")} for r in records if r.get("source_id")]
    if not rows:
        return {"books": 0}
    _send(conn, "sb_books", rows)
    # Production stores author keys as "/authors/OL1A"; a batch may carry the bare "OL1A". Always load the stored form.
    authors = [{"book_src": r["source_id"], "pos": i, "author_src": clean.author_key(a["key"]) if a["key"] else None,
                "name": cleaner.clean_author_name(a["name"])} for r in records for i, a in enumerate(r["authors"])]
    _send(conn, "sb_authors", authors)
    _send(conn, "sb_isbns", [{"edition_src": r["edition"]["source_id"], "isbn13": i} for r in records if r["edition"] for i in r["edition"]["isbns"]])
    _send(conn, "sb_tags", [{"book_src": r["source_id"], "name": n, "type": t} for r in records for n, t in r["tags"]])

    counts = {}
    # A work production already holds (a reader added it since the copy) is skipped, never duplicated.
    counts["skipped_already_held"] = conn.execute(text(
        "DELETE FROM sb_books s USING books b WHERE b.source_id = s.src")).rowcount
    conn.execute(text("DELETE FROM sb_authors a WHERE NOT EXISTS (SELECT 1 FROM sb_books s WHERE s.src = a.book_src)"))
    conn.execute(text("DELETE FROM sb_tags t WHERE NOT EXISTS (SELECT 1 FROM sb_books s WHERE s.src = t.book_src)"))
    # An author production already holds, under the stored key or the bare one, is reused, never added a second time.
    counts["new_authors"] = conn.execute(text(
        "INSERT INTO authors (source_id, name, source_managed_name) "
        "SELECT DISTINCT ON (s.author_src) s.author_src, s.name, true FROM sb_authors s WHERE s.author_src IS NOT NULL "
        "AND NOT EXISTS (SELECT 1 FROM authors x WHERE x.source_id IN (s.author_src, replace(s.author_src, '/authors/', ''))) "
        "ORDER BY s.author_src, s.pos ON CONFLICT (source_id) DO NOTHING")).rowcount
    counts["books"] = conn.execute(text(
        f"WITH ins AS (INSERT INTO books (source_id, {', '.join(BOOK_FIELDS)}) "
        f"SELECT src, {', '.join(BOOK_FIELDS)} FROM sb_books ORDER BY src RETURNING id, source_id) "
        "INSERT INTO sb_book_map SELECT id, source_id FROM ins")).rowcount
    conn.execute(text(
        "INSERT INTO book_authors (book_id, author_id, source_managed) "
        "SELECT DISTINCT ON (m.id, s.author_src) m.id, a.id, true FROM sb_authors s JOIN sb_book_map m ON m.src = s.book_src "
        "JOIN authors a ON a.source_id IN (s.author_src, replace(s.author_src, '/authors/', '')) "
        "WHERE s.author_src IS NOT NULL ORDER BY m.id, s.author_src, (a.source_id = s.author_src) DESC, a.id "
        "ON CONFLICT DO NOTHING"))
    # Authors with no Open Library key get their own row, exactly as the gate's promote does.
    keyless = conn.execute(text("SELECT m.id AS book_id, s.name FROM sb_authors s JOIN sb_book_map m ON m.src = s.book_src "
                                "WHERE s.author_src IS NULL ORDER BY m.id, s.pos")).mappings().all()
    for row in keyless:
        author_id = conn.execute(text("INSERT INTO authors (name, source_managed_name) VALUES (:n, false) RETURNING id"),
                                 {"n": row["name"]}).scalar_one()
        conn.execute(text("INSERT INTO book_authors (book_id, author_id, source_managed) VALUES (:b, :a, true) "
                          "ON CONFLICT DO NOTHING"), {"b": row["book_id"], "a": author_id})
    counts["new_authors"] += len(keyless)
    counts["editions"] = conn.execute(text(
        "WITH ins AS (INSERT INTO editions (book_id, source_id, page_count, cover_image_url, languages, publishers) "
        "SELECT m.id, s.edition_src, s.edition_pages, s.edition_cover, '[]'::jsonb, '[]'::jsonb FROM sb_books s "
        "JOIN sb_book_map m ON m.src = s.src WHERE s.edition_src IS NOT NULL "
        "AND NOT EXISTS (SELECT 1 FROM editions e WHERE e.source_id = s.edition_src) RETURNING id, source_id) "
        "INSERT INTO sb_edition_map SELECT id, source_id FROM ins")).rowcount
    conn.execute(text("UPDATE books b SET preferred_edition_id = em.id FROM sb_books s JOIN sb_book_map m ON m.src = s.src "
                      "JOIN sb_edition_map em ON em.src = s.edition_src WHERE b.id = m.id"))
    conn.execute(text("INSERT INTO edition_isbns (edition_id, isbn13) SELECT em.id, i.isbn13 FROM sb_isbns i "
                      "JOIN sb_edition_map em ON em.src = i.edition_src ON CONFLICT DO NOTHING"))
    counts["tag_links"] = conn.execute(text(
        "INSERT INTO book_tags (book_id, tag_id, source_managed) SELECT m.id, t.id, true FROM sb_tags s "
        "JOIN sb_book_map m ON m.src = s.book_src JOIN tags t ON t.name = s.name AND t.type::text = s.type "
        "ON CONFLICT DO NOTHING")).rowcount
    size_mb = conn.execute(text("SELECT pg_database_size(current_database()) / 1048576.0")).scalar_one()
    counts["database_mb_after"] = round(float(size_mb))
    if size_mb >= max_mb:
        raise RuntimeError(f"Loading would bring the database to {size_mb:.0f} MB (limit {max_mb} MB); rolled back.")
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    w = sub.add_parser("watermark"); w.add_argument("--db", required=True); w.add_argument("--out", required=True)
    e = sub.add_parser("export"); e.add_argument("--db", required=True); e.add_argument("--watermark", required=True)
    e.add_argument("--out", required=True); e.add_argument("--report", required=True); e.add_argument("--import-report")
    lo = sub.add_parser("load"); lo.add_argument("--db", required=True); lo.add_argument("--batch", required=True)
    lo.add_argument("--max-mb", type=float, default=MAX_DATABASE_MB); lo.add_argument("--dry-run", action="store_true")
    lo.add_argument("--fixes", help="approved fixes to this batch (.json or .json.gz)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    engine = create_engine(args.db, pool_pre_ping=True)
    try:
        if args.command == "watermark":
            with engine.connect() as conn:
                mark = watermark(conn)
                mark["books_total"] = conn.execute(text("SELECT count(*) FROM books")).scalar_one()
            with open(args.out, "w", encoding="utf-8") as handle:
                json.dump(mark, handle, ensure_ascii=False)
            print("watermark:", mark)
        elif args.command == "export":
            with open(args.watermark, encoding="utf-8") as handle:
                mark = json.load(handle)
            with engine.connect() as conn:
                records = export_batch(conn, mark)
                size_after = conn.execute(text("SELECT pg_database_size(current_database())")).scalar_one()
            import_report = None
            if args.import_report:
                with open(args.import_report, encoding="utf-8") as handle:
                    import_report = json.load(handle)
            with open(args.out, "w", encoding="utf-8") as handle:
                json.dump({"version": BATCH_VERSION, "created_at": datetime.now(timezone.utc).isoformat(), "watermark": mark,
                           "books": records}, handle, ensure_ascii=False)
            with open(args.report, "w", encoding="utf-8") as handle:
                handle.write(report(records, mark, size_after, import_report))
            print(f"exported {len(records)} books")
        else:
            with open(args.batch, encoding="utf-8") as handle:
                batch = json.load(handle)
            if batch.get("version") != BATCH_VERSION:
                parser.error("unknown batch version")
            if args.fixes:
                batch["books"], fixed = apply_fixes(batch["books"], read_fixes(args.fixes))
                print("fixes:", fixed)
            with engine.connect() as conn:
                trans = conn.begin()
                try:
                    counts = load_batch(conn, batch["books"], args.max_mb)
                    print("load:", counts)
                    if args.dry_run:
                        trans.rollback()
                        print("dry run: rolled back")
                    else:
                        trans.commit()
                        print("committed")
                except Exception:
                    trans.rollback()
                    raise
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
