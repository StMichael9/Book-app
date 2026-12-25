"""The catalogue clean-up (plan of 14 Dec): fix what is already in the catalogue with the same rulebook new books go through.

    python -m data.catalogue_cleanup --mode production --step facts --dry-run [--limit N] [--report FILE]
    python -m data.catalogue_cleanup --mode production --step facts --apply --tag TAG --expect N [--limit N] [--report FILE]
    python -m data.catalogue_cleanup --mode production --undo TAG

Reads CATALOGUE_DATABASE_URL. Each step is one rule from `data.book_rules`; nothing here decides a fact on its own.

Step `facts`: the year a book was first published and its typical length.
- Open Library's search document for each work (50 works a request, 3 requests a second, answers cached in a local SQLite file so
  a rerun never asks again) goes through `book_rules.work_year` and `book_rules.work_pages`.
- A value is changed only when the rule trusts it and it differs materially: a year by 2 or more, a length by 15% and 16 pages or more,
  or the book has none. A rule that is not sure changes nothing; the book is counted on the review list with the rule's reason.
- A changed field stops being source-managed, so a later import cannot put the old value back.

Bulletproof rules:
- The dry run and the apply build the same plan. The dry run applies it inside a transaction, checks the golden list, and rolls back.
- Circuit breakers, checked before anything is written: more than `--max-share` of the examined books changed in one field; more
  changes than `--expect` (the approved dry run's count); any golden book that passes today failing afterwards.
- Most popular books first; 500 changes a transaction; a rerun finds the done ones unchanged and carries on.
- Every change is logged in `catalogue_import_issues` (code `cleanup_fact`, the tag, old and new value) and `--undo TAG` puts the old
  value back where the book still has the value this run wrote.
- Reader data is never touched. The screen output carries counts only; titles go to `--report` (kept out of the public repo).
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sqlite3
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from sqlalchemy import create_engine, insert, select, text
from sqlalchemy.orm import Session, sessionmaker

from data import author_merge, book_rules, catalogue_audit, taxonomy
from models import CatalogueImportIssue

CODE = "cleanup_fact"
TAG = author_merge.TAG
BATCH = 50                      # works in one Open Library search request
WORKERS = 6                     # requests in flight at once
CHUNK = 500                     # changes in one transaction
MAX_SHARE = 0.40                # a field changed on more of the examined books than this stops the run
YEAR_STEP = 2                   # a trusted year this far from ours (or more) replaces it
ISOLATED_GAP = 3                # an earliest edition further than this from the next one stands alone
PAGES_SHARE, PAGES_STEP = 0.15, 16   # a trusted length replaces ours when it differs by this share and this many pages
BACKOFF = (2, 4, 8, 16, 32)
FIELDS = {"published_year": 4, "page_count": 32}       # the `source_managed_fields` bits (data.merge)
DOC_FIELDS = "key,first_publish_year,number_of_pages_median,publish_year,edition_count,ratings_count,subject,language,author_key"
TITLE_BIT = 1
STEPS = ("facts", "genres", "hide")
KEEP_ON_FICTION = {"biography_memoir", "christian_faith"}   # graphic memoirs, Christian fiction: real reader genres on fiction

BOOKS = text("""
    SELECT b.id, b.title, b.source_id, b.published_year, b.page_count, b.source_managed_fields AS bits, b.quality_score,
           b.popularity, EXISTS (SELECT 1 FROM user_books x WHERE x.book_id = b.id) OR EXISTS (SELECT 1 FROM reading_list_items x WHERE x.book_id = b.id)
             OR EXISTS (SELECT 1 FROM club_books x WHERE x.book_id = b.id) OR EXISTS (SELECT 1 FROM club_suggestions x WHERE x.book_id = b.id)
             OR EXISTS (SELECT 1 FROM user_taste x WHERE x.book_id = b.id) AS readers,
           (SELECT coalesce(array_agg(t.name), '{}') FROM book_tags bt JOIN tags t ON t.id = bt.tag_id AND t.type = 'genre'
             WHERE bt.book_id = b.id) AS genres,
           (SELECT string_agg(a.name, '; ' ORDER BY a.id) FROM book_authors ba JOIN authors a ON a.id = ba.author_id
             WHERE ba.book_id = b.id) AS authors
    FROM books b
    WHERE b.is_listed AND b.source_id LIKE '/works/OL%W'
      AND (CAST(:ids AS int[]) IS NULL OR b.id = ANY(CAST(:ids AS int[])))
    ORDER BY b.popularity DESC NULLS LAST, b.id
    LIMIT :limit""")


# --- Open Library, politely and once -----------------------------------------------------------------------------------------

class DocCache:
    """Search documents by work key in a SQLite file (None: an in-memory cache). A work Open Library does not know is cached too."""

    def __init__(self, path: str | None = None):
        self.db = sqlite3.connect(path or ":memory:")
        self.db.execute("CREATE TABLE IF NOT EXISTS docs_v3 (key TEXT PRIMARY KEY, doc TEXT)")   # v3: with subjects, languages, author keys

    def get(self, keys: list[str]) -> dict[str, dict | None]:
        found = {}
        for start in range(0, len(keys), 500):
            part = keys[start:start + 500]
            rows = self.db.execute(f"SELECT key, doc FROM docs_v3 WHERE key IN ({','.join('?' * len(part))})", part).fetchall()
            found.update({key: json.loads(doc) if doc else None for key, doc in rows})
        return found

    def put(self, docs: dict[str, dict | None]) -> None:
        self.db.executemany("INSERT OR REPLACE INTO docs_v3 VALUES (?, ?)", [(k, json.dumps(v) if v else None) for k, v in docs.items()])
        self.db.commit()


def open_library_docs(keys: list[str]) -> dict[str, dict | None]:
    """One search request for up to 50 works; a key missing from the answer (a merged or deleted work) maps to None."""
    from services.catalogue_resolver import OpenLibraryUnavailable, ol_get
    query = "key:(" + " OR ".join(f'"{key}"' for key in keys) + ")"
    for wait in (*BACKOFF, None):
        try:
            data = ol_get("/search.json", {"q": query, "fields": DOC_FIELDS, "limit": len(keys)}, timeout=30)
            break
        except OpenLibraryUnavailable:
            if wait is None:
                raise
            time.sleep(wait)
    docs = {doc.get("key"): doc for doc in (data or {}).get("docs", []) if isinstance(doc, dict)}
    return {key: docs.get(key) for key in keys}


def fetch_docs(keys: list[str], cache: DocCache, fetch: Callable[[list[str]], dict]) -> dict[str, dict | None]:
    """Cached documents, and the rest from Open Library: WORKERS requests in flight (each takes seconds), the shared limiter keeps the
    rate at 3 a second at most."""
    from concurrent.futures import ThreadPoolExecutor
    docs = cache.get(keys)
    missing = [k for k in keys if k not in docs]
    batches = [missing[start:start + BATCH] for start in range(0, len(missing), BATCH)]
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        for answer in pool.map(fetch, batches):
            cache.put(answer)
            docs.update(answer)
    return docs


# --- the plan ----------------------------------------------------------------------------------------------------------------

def _year_change(old: int | None, fact: book_rules.Fact) -> bool:
    return fact.trusted and fact.value is not None and (old is None or abs(fact.value - old) >= YEAR_STEP)


def _pages_change(old: int | None, fact: book_rules.Fact) -> bool:
    if not fact.trusted or fact.value is None:
        return False
    if old is None:
        return True
    gap = abs(fact.value - old)
    return gap >= PAGES_STEP and gap >= old * PAGES_SHARE


def _stray_first(doc: dict, ours: int | None, fact: book_rules.Fact) -> bool:
    """The rule's year is one edition standing alone, and ours is where the editions really begin (Slaughterhouse-Five: a stray
    "1956" record, then editions from 1968; ours 1969). Then the stray is more likely a misdated record than ours a reprint year."""
    if ours is None or not fact.trusted:
        return False
    years = sorted({y for y in doc.get("publish_year") or [] if isinstance(y, int)})
    after = [y for y in years if y > fact.value]
    return bool(after) and after[0] - fact.value > ISOLATED_GAP and after[0] - YEAR_STEP <= ours <= after[0] + book_rules.YEAR_WINDOW


def plan_facts(rows, docs: dict[str, dict | None]) -> dict:
    """The changes, and why every other book stays as it is. Pure: the rows and documents in, the plan out."""
    changes, review, unchanged = [], [], Counter()
    for row in rows:
        doc = docs.get(row.source_id)
        if doc is None:
            unchanged["not_in_open_library"] += 1
            continue
        year = book_rules.work_year(None, None, doc)
        if year.trusted and year.reason == "earliest_edition" and row.published_year is not None:
            # One edition with nothing near it (The Vikings "1661", Murder at School "1911"): for a book we already hold, not enough.
            unchanged["published_year:earliest_edition_alone"] += 1
            review.append({"book_id": row.id, "title": row.title, "authors": row.authors, "field": "published_year",
                           "ours": row.published_year, "suggestion": year.value, "why": "earliest_edition_alone"})
            year = book_rules.Fact(None, False, "stray_first_edition")
        elif _stray_first(doc, row.published_year, year):
            unchanged["published_year:stray_first_edition"] += 1
            review.append({"book_id": row.id, "title": row.title, "authors": row.authors, "field": "published_year",
                           "ours": row.published_year, "suggestion": year.value, "why": "stray_first_edition"})
            year = book_rules.Fact(None, False, "stray_first_edition")
        pages = book_rules.work_pages(None, None, doc, genres=row.genres)
        for field, old, fact, moves in (("published_year", row.published_year, year, _year_change),
                                         ("page_count", row.page_count, pages, _pages_change)):
            if moves(old, fact):
                changes.append({"book_id": row.id, "field": field, "old": old, "new": fact.value, "bits": row.bits,
                                "title": row.title, "authors": row.authors, "why": fact.reason})
            elif not fact.trusted:
                if fact.reason != "stray_first_edition":
                    unchanged[f"{field}:{fact.reason}"] += 1
                if field == "published_year" and fact.suggestion and (old is None or abs(fact.suggestion - old) >= YEAR_STEP):
                    review.append({"book_id": row.id, "title": row.title, "authors": row.authors, "field": field, "ours": old,
                                   "suggestion": fact.suggestion, "why": fact.reason})
            else:
                unchanged[f"{field}:agrees"] += 1
    return {"changes": changes, "review": review, "unchanged": dict(unchanged)}


def plan_genres(rows, docs: dict[str, dict | None], known: set[str]) -> dict:
    """Genres rebuilt with the fixed rules. Only a different set of genres is a change; a book is never left with none, and a genre
    the catalogue has no tag for is left out (counted)."""
    changes, unchanged = [], Counter()
    for row in rows:
        doc = docs.get(row.source_id)
        if doc is None:
            unchanged["not_in_open_library"] += 1
            continue
        ruled = book_rules.genres(None, None, doc)
        # Remove only, never add (the T94 lesson): a nonfiction genre the rules no longer give a fiction book goes; drama, children's,
        # classics and every fiction genre stay as they are (Open Library's subjects misfire there: The Crucible, The Invisible Man).
        keys = [taxonomy._subject_key(x) for x in doc.get("subject") or [] if isinstance(x, str)]
        fiction = bool(keys) and taxonomy.is_fiction_work(keys)
        new = [g for g in sorted(row.genres) if not (fiction and g in taxonomy._NONFICTION - KEEP_ON_FICTION and g not in ruled)]
        if not fiction:
            unchanged["genres:not_fiction"] += 1
        elif not ruled:
            unchanged["genres:none_from_rules"] += 1
        elif not new:
            unchanged["genres:would_be_empty"] += 1
        elif set(new) == set(row.genres):
            unchanged["genres:agrees"] += 1
        else:
            changes.append({"book_id": row.id, "field": "genres", "old": sorted(row.genres), "new": new, "bits": 0,
                            "title": row.title, "authors": row.authors, "why": "rules"})
    return {"changes": changes, "review": [], "unchanged": dict(unchanged)}


def plan_hide(rows, docs: dict[str, dict | None]) -> dict:
    """Non-books (book_rules.is_non_book) and non-English copies of an English work we hold (book_rules.foreign_duplicate_of: same
    author key and the same first year; titles are never compared). Hidden, never deleted; a book any reader has is never hidden."""
    changes, review, unchanged = [], [], Counter()
    held: dict[str, list[dict]] = {}
    for row in rows:
        doc = docs.get(row.source_id) or {}
        if "eng" in (doc.get("language") or []):
            for key in doc.get("author_key") or []:
                held.setdefault(key, []).append({"language": "eng", "author_keys": doc.get("author_key"), "year": doc.get("first_publish_year"),
                                                 "id": row.id, "title": row.title, "popularity": row.popularity or 0})
    for row in rows:
        doc = docs.get(row.source_id)
        if doc is None:
            unchanged["not_in_open_library"] += 1
            continue
        authors = [a.strip() for a in (row.authors or "").split(";") if a.strip()]
        reason = book_rules.is_non_book(row.title, authors, doc.get("subject"))
        twin = None
        if reason is None:
            candidate = {"languages": doc.get("language") or [], "author_keys": doc.get("author_key") or [], "isbns": [],
                         "year": doc.get("first_publish_year")}
            pool = [h for key in candidate["author_keys"] for h in held.get(key, []) if h["id"] != row.id]
            twin = book_rules.foreign_duplicate_of(candidate, pool)
            if twin and (twin["popularity"] or 0) < (row.popularity or 0):
                unchanged["foreign_more_popular_than_english"] += 1
                review.append({"book_id": row.id, "title": row.title, "authors": row.authors, "field": "hidden", "ours": "listed",
                               "suggestion": f"copy of {twin['id']} {twin['title']}", "why": "foreign_more_popular"})
                continue
            reason = "foreign_duplicate" if twin else None
        if reason is None:
            unchanged["hide:a_book"] += 1
        elif row.readers:
            unchanged[f"hide:{reason}_but_readers_have_it"] += 1
            review.append({"book_id": row.id, "title": row.title, "authors": row.authors, "field": "hidden", "ours": "listed",
                           "suggestion": reason, "why": "readers_have_it"})
        else:
            changes.append({"book_id": row.id, "field": "hidden", "old": row.quality_score, "new": 0, "bits": 0, "title": row.title,
                            "authors": row.authors, "why": reason + (f" of {twin['id']} {twin['title']}" if twin else "")})
    return {"changes": changes, "review": review, "unchanged": dict(unchanged)}


GENRES_NOW = text("SELECT t.name, bt.source_managed FROM book_tags bt JOIN tags t ON t.id = bt.tag_id AND t.type = 'genre' "
                  "WHERE bt.book_id = :b")


def _set_genres(db: Session, book_id: int, expect: list[str], links: list[tuple[str, bool]]) -> list | None:
    """Replace the book's genre links with `links` if its genres are still `expect`; the links it had, else None."""
    had = [(r.name, r.source_managed) for r in db.execute(GENRES_NOW, {"b": book_id})]
    if sorted(n for n, _ in had) != sorted(expect):
        return None
    db.execute(text("DELETE FROM book_tags bt USING tags t WHERE bt.book_id = :b AND t.id = bt.tag_id AND t.type = 'genre'"),
               {"b": book_id})
    for name, managed in links:
        db.execute(text("INSERT INTO book_tags (book_id, tag_id, source_managed) SELECT :b, id, :m FROM tags "
                        "WHERE name = :n AND type = 'genre' ON CONFLICT DO NOTHING"), {"b": book_id, "n": name, "m": managed})
    return had


def _log(db: Session, log: dict) -> None:
    db.execute(insert(CatalogueImportIssue), [{"run_id": None, "code": CODE, "source_id": str(log["book_id"]),
                                               "detail": json.dumps(log, separators=(",", ":"))}])


def _write(db: Session, change: dict, tag: str) -> bool:
    if change["field"] == "hidden":
        done = db.execute(text("UPDATE books SET quality_score = 0 WHERE id = :id AND quality_score IS NOT DISTINCT FROM :old"),
                          {"id": change["book_id"], "old": change["old"]}).rowcount
        if done == 1:
            _log(db, {"tag": tag, "book_id": change["book_id"], "field": "hidden", "old": change["old"], "new": 0, "why": change["why"],
                      "hidden_at": datetime.now(timezone.utc).isoformat(timespec="seconds")})
        return done == 1
    if change["field"] == "genres":
        had = _set_genres(db, change["book_id"], change["old"], [(g, False) for g in change["new"]])
        if had is None:
            return False
        log = {"tag": tag, "book_id": change["book_id"], "field": "genres", "old": had, "new": change["new"]}
        db.execute(insert(CatalogueImportIssue), [{"run_id": None, "code": CODE, "source_id": str(change["book_id"]),
                                                   "detail": json.dumps(log, separators=(",", ":"))}])
        return True
    field, bit = change["field"], FIELDS[change["field"]]
    done = db.execute(text(f"UPDATE books SET {field} = :new, source_managed_fields = source_managed_fields & ~{bit} "
                           f"WHERE id = :id AND {field} IS NOT DISTINCT FROM :old"),
                      {"new": change["new"], "id": change["book_id"], "old": change["old"]}).rowcount
    if done != 1:
        return False                                    # changed since the plan was made: left alone, not logged
    log = {"tag": tag, "book_id": change["book_id"], "field": field, "old": change["old"], "new": change["new"],
           "managed": bool(change["bits"] & bit)}
    db.execute(insert(CatalogueImportIssue), [{"run_id": None, "code": CODE, "source_id": str(change["book_id"]),
                                               "detail": json.dumps(log, separators=(",", ":"))}])
    return True


def _logs(db: Session, logs: list[dict]) -> None:
    if logs:
        db.execute(insert(CatalogueImportIssue), [{"run_id": None, "code": CODE, "source_id": str(log["book_id"]),
                                                   "detail": json.dumps(log, separators=(",", ":"))} for log in logs])


def _write_titles(db: Session, changes: list[dict], tag: str) -> int:
    """Rename books; the old title stays as a search alias, so whoever types it still finds the book."""
    ids, olds, news = [c["book_id"] for c in changes], [c["old"] for c in changes], [c["new"] for c in changes]
    rows = "FROM unnest(CAST(:ids AS int[]), CAST(:olds AS text[]), CAST(:news AS text[])) AS x(id, old, new)"
    done = set(db.scalars(text(f"UPDATE books b SET title = x.new, source_managed_fields = b.source_managed_fields & ~{TITLE_BIT} {rows} "
                               "WHERE b.id = x.id AND b.title = x.old RETURNING b.id"), {"ids": ids, "olds": olds, "news": news}))
    mine = [c for c in changes if c["book_id"] in done]
    aliased = set(db.scalars(text(
        "INSERT INTO book_title_aliases (book_id, title, language, source) SELECT x.id, x.old, NULL, 'openlibrary_edition' " + rows +
        " WHERE bookvane_search_key(x.old) <> '' AND bookvane_search_key(x.old) <> bookvane_search_key(x.new) AND NOT EXISTS "
        "(SELECT 1 FROM book_title_aliases a WHERE a.book_id = x.id AND a.title_key = bookvane_search_key(x.old)) "
        "ON CONFLICT DO NOTHING RETURNING book_id"),
        {"ids": [c["book_id"] for c in mine], "olds": [c["old"] for c in mine], "news": [c["new"] for c in mine]}))
    _logs(db, [{"tag": tag, "book_id": c["book_id"], "field": "title", "old": c["old"], "new": c["new"],
                "managed": bool(c["bits"] & TITLE_BIT), "alias": c["book_id"] in aliased} for c in mine])
    return len(mine)


AUTHOR_LINKS = text("SELECT book_id, author_id, source_managed FROM book_authors WHERE book_id = ANY(:ids)")


def _author_links(db: Session, book_ids: list[int]) -> dict[int, list[list]]:
    links: dict[int, list[list]] = {b: [] for b in book_ids}
    for r in db.execute(AUTHOR_LINKS, {"ids": book_ids}):
        links[r.book_id].append([r.author_id, r.source_managed])
    return {b: sorted(v) for b, v in links.items()}


def _set_authors(db: Session, wanted: dict[int, list[tuple[int, bool]]]) -> None:
    db.execute(text("DELETE FROM book_authors WHERE book_id = ANY(:ids)"), {"ids": list(wanted)})
    rows = [(b, a, m) for b, links in wanted.items() for a, m in links]
    db.execute(text("INSERT INTO book_authors (book_id, author_id, source_managed) "
                    "SELECT * FROM unnest(CAST(:b AS int[]), CAST(:a AS int[]), CAST(:m AS boolean[])) ON CONFLICT DO NOTHING"),
               {"b": [r[0] for r in rows], "a": [r[1] for r in rows], "m": [r[2] for r in rows]})


def _write_authors(db: Session, changes: list[dict], tag: str) -> int:
    """Set who a book is by: `new` lists {"id"} (an author row we hold) or {"key", "name"} (Open Library's; found by key, else created)."""
    if any(not c["new"] for c in changes):
        raise ValueError("a book needs at least one author")
    had = _author_links(db, [c["book_id"] for c in changes])
    mine = [c for c in changes if [a for a, _ in had[c["book_id"]]] == sorted(c["old"])]
    keys = {p["key"]: p["name"] for c in mine for p in c["new"] if not p.get("id")}
    find = text("SELECT min(id) AS id, source_id FROM authors WHERE source_id = ANY(:k) GROUP BY source_id")
    held = {r.source_id: r.id for r in db.execute(find, {"k": list(keys)})}
    fresh = [k for k in keys if k not in held]
    if fresh:
        db.execute(text("INSERT INTO authors (name, source_id, source_managed_name) "
                        "SELECT n, k, true FROM unnest(CAST(:n AS text[]), CAST(:k AS text[])) AS x(n, k)"),
                   {"n": [keys[k] for k in fresh], "k": fresh})
        held.update({r.source_id: r.id for r in db.execute(find, {"k": fresh})})
    wanted = {c["book_id"]: [(p.get("id") or held[p["key"]], False) for p in c["new"]] for c in mine}
    _set_authors(db, wanted)
    _logs(db, [{"tag": tag, "book_id": c["book_id"], "field": "authors", "old": had[c["book_id"]],
                "new": sorted({a for a, _ in wanted[c["book_id"]]})} for c in mine])
    return len(mine)


def _write_author_names(db: Session, changes: list[dict], tag: str) -> int:
    """Correct an author's own name (`book_id` holds the author's id): garbled characters, or a script most readers cannot type."""
    done = set(db.scalars(text("UPDATE authors a SET name = x.new, source_managed_name = false FROM unnest(CAST(:ids AS int[]), "
                               "CAST(:olds AS text[]), CAST(:news AS text[])) AS x(id, old, new) WHERE a.id = x.id AND a.name = x.old RETURNING a.id"),
                          {"ids": [c["book_id"] for c in changes], "olds": [c["old"] for c in changes], "news": [c["new"] for c in changes]}))
    mine = [c for c in changes if c["book_id"] in done]
    _logs(db, [{"tag": tag, "book_id": c["book_id"], "field": "author_name", "old": c["old"], "new": c["new"]} for c in mine])
    return len(mine)


NAME_WRITERS = {"title": _write_titles, "authors": _write_authors, "author_name": _write_author_names}


def _undo_name(db: Session, item: dict) -> int:
    """Take one title, author list or author name back, if it still is what the run wrote."""
    p = {"id": item["book_id"], "old": item["old"], "new": item["new"]}
    if item["field"] == "author_name":
        return db.execute(text("UPDATE authors SET name = :old, source_managed_name = true WHERE id = :id AND name = :new"), p).rowcount
    if item["field"] == "authors":
        if [a for a, _ in _author_links(db, [item["book_id"]])[item["book_id"]]] != sorted(item["new"]):
            return 0
        _set_authors(db, {item["book_id"]: [tuple(link) for link in item["old"]]})
        return 1
    back = f"source_managed_fields | {TITLE_BIT}" if item["managed"] else "source_managed_fields"
    done = db.execute(text(f"UPDATE books SET title = :old, source_managed_fields = {back} WHERE id = :id AND title = :new"), p).rowcount
    if done and item["alias"]:
        db.execute(text("DELETE FROM book_title_aliases WHERE book_id = :id AND title = :old"), p)
    return done


def _write_many(db: Session, changes: list[dict], tag: str) -> int:
    """The same writes as `_write`, a few statements per field for the whole list (one round trip per book was far too slow).
    A book changed since the plan was made is left alone and not logged. Returns the number written."""
    written = 0
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    for field in dict.fromkeys(c["field"] for c in changes):
        mine = [c for c in changes if c["field"] == field]
        ids = [c["book_id"] for c in mine]
        if field in NAME_WRITERS:
            written += NAME_WRITERS[field](db, mine, tag)
            continue
        if field == "genres":
            had: dict[int, list] = {}
            for r in db.execute(text("SELECT bt.book_id, t.name, bt.source_managed FROM book_tags bt JOIN tags t ON t.id = bt.tag_id "
                                     "AND t.type = 'genre' WHERE bt.book_id = ANY(:ids)"), {"ids": ids}):
                had.setdefault(r.book_id, []).append([r.name, r.source_managed])
            ok = [c for c in mine if sorted(n for n, _ in had.get(c["book_id"], [])) == sorted(c["old"])]
            ok_ids = [c["book_id"] for c in ok]
            db.execute(text("DELETE FROM book_tags bt USING tags t WHERE bt.book_id = ANY(:ids) AND t.id = bt.tag_id AND t.type = 'genre'"),
                       {"ids": ok_ids})
            pairs = [(c["book_id"], g) for c in ok for g in c["new"]]
            db.execute(text("INSERT INTO book_tags (book_id, tag_id, source_managed) SELECT x.b, t.id, false "
                            "FROM unnest(CAST(:bs AS int[]), CAST(:ns AS text[])) AS x(b, n) JOIN tags t ON t.name = x.n AND t.type = 'genre' "
                            "ON CONFLICT DO NOTHING"), {"bs": [b for b, _ in pairs], "ns": [n for _, n in pairs]})
            _logs(db, [{"tag": tag, "book_id": c["book_id"], "field": "genres", "old": had.get(c["book_id"], []), "new": c["new"]} for c in ok])
            written += len(ok)
            continue
        column, clear = ("quality_score", "") if field == "hidden" else (field, f", source_managed_fields = b.source_managed_fields & ~{FIELDS[field]}")
        done = set(db.scalars(text(
            f"UPDATE books b SET {column} = x.new{clear} FROM unnest(CAST(:ids AS int[]), CAST(:olds AS int[]), CAST(:news AS int[])) "
            f"AS x(id, old, new) WHERE b.id = x.id AND b.{column} IS NOT DISTINCT FROM x.old RETURNING b.id"),
            {"ids": ids, "olds": [c["old"] for c in mine], "news": [c["new"] for c in mine]}))
        if field == "hidden":
            logs = [{"tag": tag, "book_id": c["book_id"], "field": "hidden", "old": c["old"], "new": 0, "why": c["why"], "hidden_at": now}
                    for c in mine if c["book_id"] in done]
        else:
            logs = [{"tag": tag, "book_id": c["book_id"], "field": field, "old": c["old"], "new": c["new"],
                     "managed": bool(c["bits"] & FIELDS[field])} for c in mine if c["book_id"] in done]
        _logs(db, logs)
        written += len(logs)
    return written


def _golden_lost(before: dict, after: dict) -> list[str]:
    """Golden books that pass now and would fail after the change (verified and unverified rows alike)."""
    def failing(report):
        rows = report["failed"] + report["unverified"]["failed"]
        return {(r["title"], r["author"]) for r in rows}
    return sorted(f"{t} ({a})" for t, a in failing(after) - failing(before))


class Stopped(RuntimeError):
    """A circuit breaker tripped; nothing was written."""


def run(factory: sessionmaker, *, step: str = "facts", apply: bool = False, tag: str | None = None, limit: int = 1_000_000, expect: int | None = None,
        max_share: float = MAX_SHARE, golden: Path | None = catalogue_audit.GOLDEN, cache: DocCache | None = None,
        fetch: Callable[[list[str]], dict] = open_library_docs, book_ids: list[int] | None = None, samples: int = 40,
        seed: int = 2026, skip: set[int] | None = None) -> dict:
    if step not in STEPS:
        raise ValueError(f"step must be one of {STEPS}")
    tag = tag or datetime.now(timezone.utc).strftime(f"{step}-%Y%m%d-%H%M")
    if not TAG.fullmatch(tag):
        raise ValueError("tag must be 1-40 letters, digits, dot, dash or underscore")
    if apply and expect is None:
        raise ValueError("--apply needs --expect, the number of changes the approved dry run reported")
    with factory() as db:
        rows = db.execute(BOOKS, {"ids": book_ids, "limit": limit}).all()
        known = set(db.scalars(text("SELECT name FROM tags WHERE type = 'genre'")))
    docs = fetch_docs([r.source_id for r in rows], cache or DocCache(), fetch)
    result = plan_facts(rows, docs) if step == "facts" else plan_genres(rows, docs, known) if step == "genres" else plan_hide(rows, docs)
    changes = [c for c in result["changes"] if c["book_id"] not in (skip or set())]     # books the lead checked and kept

    # Breakers, and the golden list with the plan applied, inside one transaction that is always rolled back.
    by_field = Counter(c["field"] for c in changes)
    stops = [f"{field}: {count} of {len(rows)} books would change (cap {max_share:.0%})"
             for field, count in by_field.items() if rows and count > len(rows) * max_share]
    if expect is not None and len(changes) > expect:
        stops.append(f"{len(changes)} changes planned, more than the {expect} the dry run reported")
    golden_report = None
    if golden is not None:
        with factory() as db:
            before = catalogue_audit._golden(db, golden)
            _write_many(db, changes, tag)
            after = catalogue_audit._golden(db, golden)
            db.rollback()
        lost = _golden_lost(before, after)
        golden_report = {"passed_before": before["passed"], "passed_after": after["passed"], "total": before["total"], "lost": lost}
        if lost:
            stops.append(f"{len(lost)} golden book(s) would stop passing")
    if apply and stops:
        raise Stopped("; ".join(stops))

    written = 0
    if apply:
        for start in range(0, len(changes), CHUNK):
            with factory() as db:
                written += _write_many(db, changes[start:start + CHUNK], tag)
                db.commit()

    rng = random.Random(seed)
    sample = {field: rng.sample([c for c in changes if c["field"] == field], min(samples, count)) for field, count in by_field.items()}
    numeric = [c for c in changes if isinstance(c["old"], int) and isinstance(c["new"], int)]
    biggest = sorted(numeric, key=lambda c: -abs(c["new"] - c["old"]) / max(c["old"], 1))[:samples]
    moves = Counter(f"{'+'.join(c['old']) or '-'} -> {'+'.join(c['new'])}" for c in changes if c["field"] == "genres")
    return {"step": step, "genre_moves": moves.most_common(40), "applied": apply, "tag": tag if apply else None, "examined": len(rows),
            "fetched": sum(1 for r in rows if docs.get(r.source_id) is not None),
            "changes": dict(by_field), "total_changes": len(changes), "written": written, "filled": sum(1 for c in changes if c["old"] is None),
            "unchanged": result["unchanged"], "review_count": len(result["review"]), "golden": golden_report, "stops": stops,
            "samples": sample, "biggest": biggest, "review": result["review"][:200]}


def undo(factory: sessionmaker, tag: str) -> dict:
    """Put each old value back where the book still has the value this run wrote; a book edited since is left as it is."""
    if not TAG.fullmatch(tag):
        raise ValueError("tag must be 1-40 letters, digits, dot, dash or underscore")
    restored = left = 0
    with factory() as db:
        logs = db.execute(select(CatalogueImportIssue.id, CatalogueImportIssue.detail).where(
            CatalogueImportIssue.code == CODE, CatalogueImportIssue.detail.like(f'{{"tag":"{tag}"%')).order_by(CatalogueImportIssue.id)).all()
        for issue_id, detail in logs:
            item = json.loads(detail)
            if item["field"] in NAME_WRITERS:
                done = _undo_name(db, item)
                restored, left = restored + done, left + (1 - done)
                db.execute(text("DELETE FROM catalogue_import_issues WHERE id = :i"), {"i": issue_id})
                continue
            if item["field"] == "hidden":
                done = db.execute(text("UPDATE books SET quality_score = :old WHERE id = :id AND quality_score = 0"),
                                  {"old": item["old"], "id": item["book_id"]}).rowcount
                restored, left = restored + done, left + (1 - done)
                db.execute(text("DELETE FROM catalogue_import_issues WHERE id = :i"), {"i": issue_id})
                continue
            if item["field"] == "genres":
                done = int(_set_genres(db, item["book_id"], item["new"], [tuple(link) for link in item["old"]]) is not None)
                restored, left = restored + done, left + (1 - done)
                db.execute(text("DELETE FROM catalogue_import_issues WHERE id = :i"), {"i": issue_id})
                continue
            field, bit = item["field"], FIELDS[item["field"]]
            back = f"source_managed_fields | {bit}" if item["managed"] else "source_managed_fields"
            done = db.execute(text(f"UPDATE books SET {field} = :old, source_managed_fields = {back} "
                                   f"WHERE id = :id AND {field} IS NOT DISTINCT FROM :new"),
                              {"old": item["old"], "new": item["new"], "id": item["book_id"]}).rowcount
            restored, left = restored + done, left + (1 - done)
            db.execute(text("DELETE FROM catalogue_import_issues WHERE id = :i"), {"i": issue_id})
        db.commit()
    return {"tag": tag, "restored": restored, "left_as_edited": left}


# --- reports ------------------------------------------------------------------------------------------------------------------

def counts(report: dict) -> dict:
    """What the public workflow log may show: numbers, no titles."""
    golden = report["golden"] or {}
    return {k: report[k] for k in ("step", "applied", "tag", "examined", "fetched", "changes", "total_changes", "written", "filled",
                                   "unchanged", "review_count", "stops")} | {"golden": {k: golden.get(k) for k in
                                                                                         ("passed_before", "passed_after", "total")} | {"lost": len(golden.get("lost", []))}}


def _row(c: dict) -> str:
    show = lambda v: ", ".join(v) if isinstance(v, list) else v
    return f"| {c['book_id']} | {c['title']} | {c['authors'] or ''} | {show(c['old'])} | {show(c['new'])} | {c['why']} |"


def markdown(report: dict) -> str:
    g = report["golden"]
    lines = [f"# Catalogue clean-up, step {report['step']}: {'APPLIED, tag ' + report['tag'] if report['applied'] else 'dry run'}", "",
             f"- Books examined (listed, most popular first): {report['examined']:,}; found in Open Library: {report['fetched']:,}",
             f"- Changes: {report['total_changes']:,} ({', '.join(f'{k} {v:,}' for k, v in report['changes'].items()) or 'none'}); "
             f"{report['filled']:,} fill an empty value" + (f"; written {report['written']:,}" if report["applied"] else ""),
             f"- Review list (rule unsure, a likely value differs): {report['review_count']:,}"]
    if g:
        lines.append(f"- Golden list: {g['passed_before']} → {g['passed_after']} of {g['total']} pass; lost: {', '.join(g['lost']) or 'none'}")
    lines.append(f"- Stops: {'; '.join(report['stops']) or 'none'}")
    if not report["applied"] and not report["stops"]:
        lines.append(f"- To apply this exact plan: `--apply --expect {report['total_changes']}`")
    if report.get("genre_moves"):
        lines += ["", "## Most common genre changes (old -> new)", ""] + [f"- {move}: {n:,}" for move, n in report["genre_moves"]]
    lines += ["", "## Unchanged, and why", ""] + [f"- {k}: {v:,}" for k, v in sorted(report["unchanged"].items())]
    head = ["| id | title | authors | ours | new | why |", "|---|---|---|---|---|---|"]
    for field, items in report["samples"].items():
        lines += ["", f"## Sample: {field}", ""] + head + [_row(c) for c in items]
    lines += ["", "## Biggest changes", ""] + head + [_row(c) for c in report["biggest"]]
    lines += ["", "## Review list (first 200)", "", "| id | title | authors | ours | likely | why |", "|---|---|---|---|---|---|"]
    lines += [f"| {r['book_id']} | {r['title']} | {r['authors'] or ''} | {r['ours']} | {r['suggestion']} | {r['why']} |" for r in report["review"]]
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--undo", metavar="TAG")
    parser.add_argument("--mode", choices=("test", "production"), required=True)
    parser.add_argument("--step", choices=STEPS, default="facts")
    parser.add_argument("--tag")
    parser.add_argument("--expect", type=int)
    parser.add_argument("--limit", type=int, default=1_000_000)
    parser.add_argument("--max-share", type=float, default=MAX_SHARE)
    parser.add_argument("--cache", default=".catalogue-cleanup-cache.sqlite")
    parser.add_argument("--samples", type=int, default=40)
    parser.add_argument("--skip", default="", help="comma-separated book ids to leave alone (checked by hand)")
    parser.add_argument("--report")
    parser.add_argument("--json", help="also write the full report as JSON here")
    args = parser.parse_args()
    url = os.getenv("CATALOGUE_DATABASE_URL")
    if not url:
        parser.error("CATALOGUE_DATABASE_URL must be set")
    from data.config import validate_database_target
    validate_database_target(url, args.mode)
    engine = create_engine(url, pool_pre_ping=True)
    try:
        factory = sessionmaker(bind=engine)
        if args.undo:
            print(json.dumps(undo(factory, args.undo)))
            return
        try:
            report = run(factory, step=args.step, apply=args.apply, tag=args.tag, limit=args.limit, expect=args.expect, max_share=args.max_share,
                         cache=DocCache(args.cache), samples=args.samples,
                         skip={int(x) for x in args.skip.split(",") if x.strip()})
        except Stopped as stop:
            print(json.dumps({"stopped": str(stop)}))
            raise SystemExit(4)
        if args.report:
            Path(args.report).write_text(markdown(report), encoding="utf-8")
        if args.json:
            Path(args.json).write_text(json.dumps(report, default=str), encoding="utf-8")
        print(json.dumps(counts(report)))
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
