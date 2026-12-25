"""Catalogue clean-up batch (T3 of 2 Dec): work out every change on the runner copy, write a report and a change file,
then apply the change file to the real database in ONE transaction after the owner has read the report.

    python -m data.catalogue_clean shelved --db NEON_URL --out shelved.json           # one short read-only query
    python -m data.catalogue_clean popularity --db COPY_URL --out popularity.json     # streams the Open Library dumps (runner)
    python -m data.catalogue_clean plan  --db COPY_URL --shelved shelved.json [--ol-jsonl works.jsonl] [--popularity-json p.json]
                                         --out changes.json --report report.md [--api-descriptions N]
    python -m data.catalogue_clean apply --db TARGET_URL --changes changes.json [--max-mb 512] [--dry-run]

Rules (a book on any reader's shelf, club or list is never deleted):
  1. delete hidden books, low-quality books (quality_score < 60) and derivatives (summary of / workbook / journal / study guide ...);
  2. books with no description: delete those that are a foreign-language edition of a work we hold in English by the same author,
     and those whose popularity is empty or below the median; fill the rest from Open Library;
  3. merge true duplicates (same title key, same first author) into the best copy, moving every reader link onto it;
  4. set published_year to the Open Library first-publication year when that is earlier;
  5. fill missing popularity from the Open Library reading-log and ratings dumps;
  6. report (never delete) whether catalogue_source_aliases is still read;
  7. merge author rows that are one person: the same normalised name, with books that share a title key. The row with more books
     is kept, every book_authors link is repointed, and the old author key is kept as a source alias (type merged_author);
  8. flag textbooks and reference books (by title and description) as candidates for unlisting: quality_score is set just under
     the listing line, never for a book on a shelf, club or list. They are listed in the report for the owner to read first.
  9. never the last copy of a work (every copy hidden or low quality, none listed): the best copy is kept and listed again when popular and listable (else the group goes);
     --protect-from-id N never deletes or folds away a book with id >= N; --skip-unlist reports the textbook candidates but unlists none.
Apply is idempotent: ids that are already gone, years already earlier and fields already filled are left alone.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import gzip
import hashlib
import json
import logging
from pathlib import Path
import re
import statistics
from collections import Counter, defaultdict
from dataclasses import dataclass, field

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from services.search import DERIVATIVE_TITLE

log = logging.getLogger("bookvane.catalogue")
CHANGES_VERSION = 1
MAX_DATABASE_MB = 512
LOW_QUALITY = 60
SAMPLES = 20
_DERIVATIVE = re.compile(DERIVATIVE_TITLE)

# Every table that points at a book a reader (or a club) chose. A book referenced by any of them is "shelved".
# (A loan points at the reader's `user_books` row, so a lent or borrowed book is covered by it.)
REFERENCES = ("user_books", "club_books", "club_suggestions", "reading_list_items", "user_taste")
SHELVED_SQL = " UNION ".join(f"SELECT book_id FROM {table} WHERE book_id IS NOT NULL" for table in REFERENCES)

SOURCE_ALIAS_READERS = (
    "services/catalogue_resolver.py (resolve an old Open Library key to the book we hold)",
    "services/combined_search.py (hide works we already hold from the 'more books' search)",
    "services/library_imports/matching.py (match imported rows that carry an old work key)",
    "data/staging.py, data/aliases.py, data/load_title_aliases.py (the importer and alias loader)",
)


def is_derivative(title: str | None) -> bool:
    return bool(title and _DERIVATIVE.search(title.lower()))


@dataclass
class Book:
    id: int
    source_id: str | None
    title: str
    title_key: str | None
    description: str | None
    popularity: float | None
    quality_score: int | None
    is_listed: bool
    is_complete: bool
    published_year: int | None
    first_author: int | None
    alias_keys: frozenset = frozenset()
    authors: frozenset = frozenset()      # every author id of the book (empty: only first_author is known)
    listable: bool = True                 # has the cover, pages and year a listed book needs (only the quality score may be what hides it)


@dataclass
class Plan:
    deletes: list = field(default_factory=list)       # {id, source_id, title, reason}
    merges: list = field(default_factory=list)        # {keep, keep_source, keep_title, drops: [{id, source_id, title}]}
    years: list = field(default_factory=list)         # {id, source_id, title, from, to}
    popularity: list = field(default_factory=list)    # {id, source_id, title, value}
    descriptions: list = field(default_factory=list)  # {id, source_id, title, text}
    author_merges: list = field(default_factory=list)  # {keep, keep_source, keep_name, drops: [{id, source_id, name}]}
    unlist: list = field(default_factory=list)        # {id, source_id, title, why}
    relist: list = field(default_factory=list)        # {id, source_id, title, why: "last_copy"}
    unlist_candidates: list = field(default_factory=list)   # the textbook/reference candidates, applied or not
    last_copies: list = field(default_factory=list)   # {id, title, relisted}: the last copy of a work, kept instead of deleted
    facts: dict = field(default_factory=dict)

    def as_json(self) -> dict:
        return {"version": CHANGES_VERSION, "deletes": self.deletes, "merges": self.merges, "years": self.years,
                "popularity": self.popularity, "descriptions": self.descriptions, "author_merges": self.author_merges,
                "unlist": self.unlist, "relist": self.relist, "facts": self.facts}


def read_books(conn: Connection) -> list[Book]:
    aliases = defaultdict(set)
    for row in conn.execute(text("SELECT book_id, title_key FROM book_title_aliases WHERE title_key IS NOT NULL")):
        aliases[row.book_id].add(row.title_key)
    links = defaultdict(set)
    for row in conn.execute(text("SELECT book_id, author_id FROM book_authors")):
        links[row.book_id].add(row.author_id)
    rows = conn.execute(text(
        "SELECT b.id, b.source_id, b.title, b.title_key, b.description, b.popularity, b.quality_score, coalesce(b.is_listed, false) AS listed, "
        "coalesce(b.is_complete, false) AS complete, b.published_year, "
        "(b.cover_image_url IS NOT NULL AND btrim(b.cover_image_url) <> '' AND b.page_count > 0 AND b.published_year IS NOT NULL) AS listable, "
        "(SELECT min(ba.author_id) FROM book_authors ba WHERE ba.book_id = b.id) AS first_author FROM books b ORDER BY b.id")).all()
    return [Book(r.id, r.source_id, r.title, r.title_key, r.description, r.popularity, r.quality_score, r.listed, r.complete,
                 r.published_year, r.first_author, frozenset(aliases.get(r.id, ())), frozenset(links.get(r.id, ())), bool(r.listable)) for r in rows]


def read_authors(conn: Connection) -> dict[int, dict]:
    return {r.id: {"source_id": r.source_id, "name": r.name} for r in conn.execute(text("SELECT id, source_id, name FROM authors"))}


def name_key(name: str | None) -> str:
    """An author's name for matching: case, punctuation and spacing ignored (as in the search's shared-author rule)."""
    return " ".join(re.findall(r"[^\W_]+", (name or "").casefold()))


# Textbooks and reference works: candidates for unlisting (the plan lists them; the owner reads the report first).
_REFERENCE_TITLE = re.compile(
    r"\b(textbook|study aid|exam prep|test prep|nclex|usmle|mcat|encyclop(?:a)?edia|dictionary of|anatomy and physiology|"
    r"principles of anatomy|gray'?s anatomy|organic chemistry|college physics|biochemistry|microeconomics|macroeconomics|"
    r"fundamentals of [a-z]+ (?:engineering|nursing|accounting))\b", re.I)
_REFERENCE_DESCRIPTION = re.compile(
    r"\b(textbook|text book|study aid|course (?:text|material)s?|undergraduate (?:students|course)|for students of|"
    r"exam preparation)\b", re.I)


def reference_reason(title: str | None, description: str | None) -> str | None:
    if title and _REFERENCE_TITLE.search(title):
        return "title"
    if description and _REFERENCE_DESCRIPTION.search(description):
        return "description"
    return None


def best_copy_key(book: Book) -> tuple:
    """Higher is better: popularity, then complete, then quality, then the lowest id."""
    return (book.popularity if book.popularity is not None else -1.0, 1 if book.is_complete else 0,
            book.quality_score if book.quality_score is not None else -1, -book.id)


def _blank(value: str | None) -> bool:
    return value is None or not value.strip()


def make_plan(books: list[Book], shelved: set[int], source_aliases: dict[str, str], ol: dict[str, dict],
              popularity: dict[str, float], describe=None, authors: dict[int, dict] | None = None,
              protect_from_id: int | None = None, skip_unlist: bool = False, only_delete: dict[int, str] | None = None) -> Plan:
    """Everything in memory; `ol` maps a work key to {"description", "first_publish_year"} (the dump extractor's rows),
    `popularity` maps a work key to its score, `describe(book) -> text | None` is an optional fallback for descriptions.
    `protect_from_id`: a book with that id or more is never deleted or folded into another (it is still filled, and can be the kept copy).
    `skip_unlist`: the textbook candidates are worked out and reported, but nothing is unlisted.
    `only_delete` ({book id: reason}): exactly these books are deleted (never a shelved one) and rules 1 and 2 delete nothing; descriptions
    are still filled and duplicates still merged."""
    plan = Plan()
    deleted: set[int] = set()
    reasons = Counter()
    protected_saved: set[int] = set()       # books that a rule would have deleted, kept because of protect_from_id
    last_copy_ids: set[int] = set()

    def protected(book: Book) -> bool:
        return protect_from_id is not None and book.id >= protect_from_id

    def drop(book: Book, reason: str) -> bool:
        """Delete the book, unless it is protected; says whether it was deleted."""
        if protected(book):
            protected_saved.add(book.id)
            return False
        deleted.add(book.id)
        reasons[reason] += 1
        plan.deletes.append({"id": book.id, "source_id": book.source_id, "title": book.title, "reason": reason})
        return True

    known = [b.popularity for b in books if b.is_listed and b.popularity is not None]
    median = statistics.median(known) if known else None

    # 1. hidden, low quality, derivatives
    for book in books:
        if book.id in shelved:
            continue
        if only_delete is not None:
            if book.id in only_delete:
                drop(book, only_delete[book.id])
            continue
        if book.quality_score is not None and book.quality_score < LOW_QUALITY:
            drop(book, "low_quality")
        elif not book.is_listed:
            drop(book, "hidden")
        elif is_derivative(book.title):
            drop(book, "derivative")

    # 1b. never delete the last copy of a work: when every copy (same title key and first author) would go for being hidden or low quality
    # and none is listed, the best copy stays (listed again when it is popular and has what a listed book needs, else kept unlisted).
    why_dropped = {d["id"]: d["reason"] for d in plan.deletes}
    works = defaultdict(list)
    for book in books:
        if book.title_key and book.first_author is not None:
            works[(book.title_key, book.first_author)].append(book)
    for copies in works.values():
        if all(why_dropped.get(c.id) in ("hidden", "low_quality") for c in copies) and not any(c.is_listed for c in copies):
            best = max(copies, key=best_copy_key)
            if not (best.listable and median is not None and best.popularity is not None and best.popularity >= median):
                continue                                    # not worth listing again: the group is deleted as before
            deleted.discard(best.id)
            reasons[why_dropped[best.id]] -= 1
            plan.deletes = [d for d in plan.deletes if d["id"] != best.id]
            last_copy_ids.add(best.id)
            plan.relist.append({"id": best.id, "source_id": best.source_id, "title": best.title, "why": "last_copy"})
            plan.last_copies.append({"id": best.id, "title": best.title, "relisted": True})

    # 2. no description
    held = [b for b in books if b.id not in deleted]
    by_key = defaultdict(list)
    for book in held:
        if book.title_key and book.first_author is not None:
            by_key[(book.title_key, book.first_author)].append(book)
    by_source = {b.source_id: b for b in held if b.source_id}
    blank_total = sum(1 for b in books if _blank(b.description))
    foreign = unpopular = 0
    kept_blank: list[Book] = []
    for book in held:
        if not _blank(book.description):
            continue
        if only_delete is not None:
            kept_blank.append(book)
            continue
        if book.id in shelved:
            continue
        canonical = by_source.get(source_aliases.get(book.source_id or "", ""))
        english_sibling = canonical is not None and canonical.id != book.id and canonical.first_author == book.first_author \
            and book.first_author is not None
        if not english_sibling and book.first_author is not None:
            english_sibling = any(other.id != book.id and not _blank(other.description)
                                  for key in book.alias_keys for other in by_key.get((key, book.first_author), ()))
        if english_sibling:
            if drop(book, "foreign_edition_of_held_work"):
                foreign += 1
            else:
                kept_blank.append(book)
        elif book.popularity is None or (median is not None and book.popularity < median):
            if book.id not in last_copy_ids and drop(book, "no_description_unpopular"):
                unpopular += 1
            else:
                kept_blank.append(book)
        else:
            kept_blank.append(book)
    filled = missing = 0
    for book in kept_blank:
        value = (ol.get(book.source_id or "") or {}).get("description") or (describe(book) if describe else None)
        if value and value.strip():
            filled += 1
            plan.descriptions.append({"id": book.id, "source_id": book.source_id, "title": book.title, "text": value.strip()})
        else:
            missing += 1

    # 7 (done first, so duplicates are found across author rows). One person, several author rows: same normalised name and at
    # least one title key in common among the books that are left. The row with the most books is kept.
    canonical: dict[int, int] = {}
    if authors:
        left = [b for b in books if b.id not in deleted]
        held_count = Counter(a for b in left for a in (b.authors or ({b.first_author} if b.first_author is not None else set())))
        by_title = defaultdict(set)
        for b in left:
            if b.title_key:
                by_title[b.title_key].update(b.authors or ({b.first_author} if b.first_author is not None else set()))
        parent: dict[int, int] = {}

        def find(x):
            while parent.get(x, x) != x:
                parent[x] = parent.get(parent[x], parent[x])
                x = parent[x]
            return x

        for people in by_title.values():
            by_name = defaultdict(list)
            for person in people:
                key = name_key((authors.get(person) or {}).get("name"))
                if key:
                    by_name[key].append(person)
            for same in by_name.values():
                for other in same[1:]:
                    parent[find(other)] = find(same[0])
        clusters = defaultdict(set)
        for person in list(parent):
            clusters[find(person)].add(person)
            clusters[find(person)].add(find(person))
        for members in clusters.values():
            ordered = sorted(members, key=lambda a: (-held_count[a], a))
            keep, drops = ordered[0], ordered[1:]
            for d in drops:
                canonical[d] = keep
            plan.author_merges.append({
                "keep": keep, "keep_source": authors[keep]["source_id"], "keep_name": authors[keep]["name"],
                "drops": [{"id": d, "source_id": authors[d]["source_id"], "name": authors[d]["name"]} for d in drops]})

    # 3. true duplicates among what is left: the same title key and an author in common (after the author merge above)
    merged_away: set[int] = set()
    by_title_books = defaultdict(list)
    for book in books:
        if book.id not in deleted and book.title_key:
            people = {canonical.get(a, a) for a in (book.authors or ({book.first_author} if book.first_author is not None else set()))}
            if people:
                by_title_books[book.title_key].append((book, people))
    groups = []
    for entries in by_title_books.values():
        if len(entries) < 2:
            groups.append([e[0] for e in entries])
            continue
        parent_b = list(range(len(entries)))

        def find_b(x):
            while parent_b[x] != x:
                parent_b[x] = parent_b[parent_b[x]]
                x = parent_b[x]
            return x

        for i in range(len(entries)):
            for j in range(i + 1, len(entries)):
                if entries[i][1] & entries[j][1]:
                    parent_b[find_b(i)] = find_b(j)
        cluster = defaultdict(list)
        for i, (book, _p) in enumerate(entries):
            cluster[find_b(i)].append(book)
        groups.extend(cluster.values())
    for members in groups:
        if len(members) < 2:
            continue
        ordered = sorted(members, key=best_copy_key, reverse=True)
        keep, drops = ordered[0], [d for d in ordered[1:] if not protected(d)]
        if not drops:
            continue
        merged_away.update(d.id for d in drops)
        plan.merges.append({"keep": keep.id, "keep_source": keep.source_id, "keep_title": keep.title,
                            "drops": [{"id": d.id, "source_id": d.source_id, "title": d.title} for d in drops]})

    # 8. textbooks and reference books among what is left (never a book on a shelf, club or list)
    for book in books:
        if book.id in deleted or book.id in merged_away or book.id in shelved or not book.is_listed:
            continue
        why = reference_reason(book.title, book.description)
        if why:
            plan.unlist_candidates.append({"id": book.id, "source_id": book.source_id, "title": book.title, "why": why})
    if not skip_unlist:
        plan.unlist = list(plan.unlist_candidates)

    # 4 and 5 on the books that remain
    for book in books:
        if book.id in deleted or book.id in merged_away or not book.source_id:
            continue
        year = (ol.get(book.source_id) or {}).get("first_publish_year")
        if isinstance(year, int) and (book.published_year is None or year < book.published_year):
            plan.years.append({"id": book.id, "source_id": book.source_id, "title": book.title, "from": book.published_year, "to": year})
        score = popularity.get(book.source_id)
        if book.popularity is None and score is not None:
            plan.popularity.append({"id": book.id, "source_id": book.source_id, "title": book.title, "value": score})

    plan.facts = {
        "books_before": len(books), "books_after": len(books) - len(deleted) - len(merged_away),
        "delete_reasons": dict(reasons), "no_description_before": blank_total, "foreign_edition": foreign,
        "unpopular_no_description": unpopular, "description_median_popularity": median,
        "descriptions_found": filled, "descriptions_not_found": missing, "merge_groups": len(plan.merges),
        "merged_away": len(merged_away), "author_merge_groups": len(plan.author_merges),
        "authors_merged_away": sum(len(m["drops"]) for m in plan.author_merges), "unlist_candidates": len(plan.unlist_candidates),
        "unlist_skipped": skip_unlist, "protect_from_id": protect_from_id, "protected_saved": len(protected_saved),
        "last_copy_kept": len(plan.last_copies), "last_copy_relisted": len(plan.relist),
        "shelved_books": len(shelved),
        "shelved_but_would_have_been_deleted": sum(1 for b in books if b.id in shelved and (
            (b.quality_score is not None and b.quality_score < LOW_QUALITY) or not b.is_listed or is_derivative(b.title))),
    }
    return plan


def report(plan: Plan, size_before_mb: float | None, source_alias_stats: dict | None = None) -> str:
    f = plan.facts
    lines = ["# Catalogue clean-up report", "",
             f"- Books before: **{f['books_before']}**, after: **{f['books_after']}** "
             f"(-{f['books_before'] - f['books_after']})",
             f"- Books on a shelf, club or list (never deleted): {f['shelved_books']}; "
             f"{f['shelved_but_would_have_been_deleted']} of them would otherwise have gone"]
    if size_before_mb is not None:
        lines.append(f"- Database size now: {size_before_mb:.0f} MB. Space is only returned after the rows are vacuumed; "
                     "deleted rows are about 3 KB each in the tables and indexes, so expect roughly "
                     f"{(len(plan.deletes) + f['merged_away']) * 3 / 1024:.0f} MB back")
    if f["protect_from_id"] is not None:
        lines.append(f"- Protected (id ≥ {f['protect_from_id']}): {f['protected_saved']} books that would otherwise have been deleted")
    lines += ["", "## 1. Deleted (hidden, low quality, derivative)", ""]
    for reason in ("hidden", "low_quality", "derivative"):
        lines.append(f"- {reason}: {f['delete_reasons'].get(reason, 0)}")
    lines += ["", f"- Kept as last copy of a work (not deleted): {f['last_copy_kept']} (relisted: {f['last_copy_relisted']})"]
    lines += [f"  - relisted: {r['title']} (id {r['id']})" for r in plan.relist]
    lines += ["", "## 2. Books with no description", "",
              f"- Before: {f['no_description_before']}",
              f"- Deleted as a foreign-language edition of a work we hold in English: {f['foreign_edition']}",
              f"- Deleted for no or below-median popularity (median {f['description_median_popularity']}): {f['unpopular_no_description']}",
              f"- Kept and filled from Open Library: {f['descriptions_found']}; kept, no description found: {f['descriptions_not_found']}",
              "", f"## 3. Duplicates merged: {f['merge_groups']} groups, {f['merged_away']} copies folded away", "",
              f"## 7. Author rows merged: {f['author_merge_groups']} people, {f['authors_merged_away']} duplicate rows folded in", "",
              (f"## 8. Not applied: textbook/reference candidates for review: {f['unlist_candidates']} (nothing is unlisted in this run)"
              if f["unlist_skipped"] else
              f"## 8. Textbook and reference books to unlist: {f['unlist_candidates']} (read the list below before approving)"), "",
              f"## 4. First-publication year set earlier: {len(plan.years)}", "",
              f"## 5. Popularity filled: {len(plan.popularity)}", "", "## 6. catalogue_source_aliases", ""]
    if source_alias_stats:
        lines.append(f"- {source_alias_stats['rows']} rows, {source_alias_stats['mb']:.0f} MB")
    lines += ["- Still read by the running site and importer, so NOT safe to delete as a whole:", *[f"  - {r}" for r in SOURCE_ALIAS_READERS],
              "- `data/slim.py` already prunes the rows nothing reads.", "", "## Samples (titles only)", ""]

    def sample(name: str, titles: list[str]) -> None:
        lines.append(f"**{name}:** " + ("; ".join(titles[:SAMPLES]) if titles else "none"))

    for reason in ("hidden", "low_quality", "derivative", "foreign_edition_of_held_work", "no_description_unpopular"):
        sample(f"delete: {reason}", [d["title"] for d in plan.deletes if d["reason"] == reason])
    sample("descriptions filled", [d["title"] for d in plan.descriptions])
    sample("merged (kept <- folded)", [f"{m['keep_title']} <- {len(m['drops'])}" for m in plan.merges])
    sample("authors merged (kept <- folded)", [f"{m['keep_name']} <- {', '.join(d['source_id'] or str(d['id']) for d in m['drops'])}"
                                              for m in plan.author_merges])
    sample("unlist (textbook/reference)" if not f["unlist_skipped"] else "not applied: textbook/reference candidates for review",
           [f"{u['title']} ({u['why']})" for u in plan.unlist_candidates])
    sample("year earlier", [f"{y['title']} {y['from']}->{y['to']}" for y in plan.years])
    sample("popularity filled", [p["title"] for p in plan.popularity])
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------------------------------------------------
# Apply: one transaction, idempotent, never deletes a book a reader (or club or list) holds *now*.


def _values(rows: list[tuple]) -> str:
    return ",".join("(" + ",".join(str(int(v)) if isinstance(v, int) else "NULL" for v in row) + ")" for row in rows)


TEMPORARY_INDEXES = {"tmp_cleanup_books_preferred_edition": "books (preferred_edition_id)", "tmp_cleanup_book_authors_author": "book_authors (author_id)"}


@contextmanager
def temporary_indexes(engine):
    """Two links have no index, so every deleted edition and every merged author would read a whole table: ten minutes with the tables locked
    instead of seconds. Built just before the transaction and dropped after it, both without blocking readers or writers (an index
    made inside the transaction cannot be used for the rows it has already changed)."""
    def run(sql: str) -> None:
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            conn.execute(text("SET lock_timeout = '120s'"))  # it waits for every open transaction: a forgotten one must not hang the run
            conn.execute(text(sql))
            conn.execute(text("RESET lock_timeout"))
    drop = [f"DROP INDEX CONCURRENTLY IF EXISTS {name}" for name in TEMPORARY_INDEXES]
    for sql in drop:                                        # left over from a run that was killed
        run(sql)
    try:
        for name, column in TEMPORARY_INDEXES.items():
            run(f"CREATE INDEX CONCURRENTLY {name} ON {column}")
        yield
    finally:
        for sql in drop:
            try:
                run(sql)
            except DBAPIError:                              # harmless if it stays: the next run drops it first
                print(f"left behind, drop by hand: {sql}")


def read_changes(path: str) -> dict:
    """A change file, plain or gzipped. Its checksum is printed: the run log shows it is the very file that was approved."""
    raw = Path(path).read_bytes()
    print("change file sha256", hashlib.sha256(raw).hexdigest())
    return json.loads(gzip.decompress(raw) if path.endswith(".gz") else raw)


def _famous_books(conn: Connection) -> dict:
    from data import catalogue_audit
    with Session(bind=conn) as db:
        result = catalogue_audit._golden(db, catalogue_audit.GOLDEN)
        db.commit()
    return result


def apply_changes(conn: Connection, changes: dict, max_mb: float = MAX_DATABASE_MB) -> dict:
    """Apply a change file in the caller's transaction; raises (so the caller rolls back) if it would pass `max_mb`."""
    if changes.get("version") != CHANGES_VERSION:
        raise ValueError("unknown change file version")
    conn.execute(text("SET LOCAL lock_timeout = '15s'"))
    out = Counter()
    famous_before = _famous_books(conn) if changes.get("tag") else None
    for c in changes.get("adopt", []):          # our oldest books, never linked to a work: only while they still have none and nobody else has it
        out["adopted"] += conn.execute(text(
            "UPDATE books SET source_id = :s, page_count = coalesce(page_count, CAST(:p AS int)), popularity = coalesce(popularity, CAST(:v AS float8)) "
            "WHERE id = :i AND source_id IS NULL AND NOT EXISTS (SELECT 1 FROM books o WHERE o.source_id = :s)"),
            {"i": c["id"], "s": c["source_id"], "p": c["page_count"], "v": c["popularity"]}).rowcount
    if changes.get("corrections"):              # titles, authors and facts first: the merges below were worked out on the corrected books
        from data import catalogue_cleanup
        with Session(bind=conn) as db:
            out["corrected"] = catalogue_cleanup._write_many(db, changes["corrections"], changes["tag"])
            db.commit()                         # the caller's transaction is still open: this only hands the work over to it
    held = " OR ".join(f"EXISTS (SELECT 1 FROM {t} x WHERE x.book_id = b.id)" for t in REFERENCES)

    for chunk in _chunks(changes["deletes"]):
        wanted = {d["id"]: d["source_id"] for d in chunk}
        rows = conn.execute(text(f"SELECT b.id, b.source_id, ({held}) AS held FROM books b WHERE b.id = ANY(:ids)"),
                            {"ids": list(wanted)}).all()
        present = {r.id for r in rows}
        out["delete_already_gone"] += len(wanted) - len(present)
        safe = [r.id for r in rows if not r.held and r.source_id == wanted[r.id]]
        out["delete_kept_because_held_or_changed"] += len(present) - len(safe)
        if safe:
            out["deleted"] += conn.execute(text("DELETE FROM books b WHERE b.id = ANY(:ids)"), {"ids": safe}).rowcount

    for merge in changes.get("author_merges", []):
        keep = conn.execute(text("SELECT id FROM authors WHERE id = :k AND source_id IS NOT DISTINCT FROM :s"),
                            {"k": merge["keep"], "s": merge["keep_source"]}).first()
        if keep is None:
            out["author_merge_skipped_keep_missing"] += 1
            continue
        for d in merge["drops"]:
            dup = conn.execute(text("SELECT id FROM authors WHERE id = :d AND source_id IS NOT DISTINCT FROM :s"),
                               {"d": d["id"], "s": d["source_id"]}).first()
            if dup is None:
                out["author_merge_already_done"] += 1
                continue
            p = {"k": keep.id, "d": dup.id}
            # Every book the duplicate row had now points at the kept row (a book that already had both keeps one link).
            out["author_links_moved"] += conn.execute(text(
                "UPDATE book_authors SET author_id = :k WHERE author_id = :d AND book_id NOT IN "
                "(SELECT book_id FROM book_authors WHERE author_id = :k)"), p).rowcount
            conn.execute(text("DELETE FROM book_authors WHERE author_id = :d"), p)
            if d["source_id"] and merge["keep_source"] and d["source_id"] != merge["keep_source"]:
                conn.execute(text("INSERT INTO catalogue_source_aliases (old_source_id, canonical_source_id, source_type) "
                                  "VALUES (:o, :c, 'merged_author') ON CONFLICT DO NOTHING"),
                             {"o": d["source_id"], "c": merge["keep_source"]})
            conn.execute(text("DELETE FROM authors WHERE id = :d"), p)
            out["authors_merged_away"] += 1

    for merge in changes["merges"]:
        keep = conn.execute(text("SELECT id, title FROM books WHERE id = :k AND source_id IS NOT DISTINCT FROM :s"),
                            {"k": merge["keep"], "s": merge["keep_source"]}).first()
        if keep is None:
            out["merge_skipped_keep_missing"] += 1
            continue
        for d in merge["drops"]:
            dup = conn.execute(text("SELECT id, title FROM books WHERE id = :d AND source_id IS NOT DISTINCT FROM :s"),
                               {"d": d["id"], "s": d["source_id"]}).first()
            if dup is None:
                out["merge_already_done"] += 1
                continue
            p = {"k": keep.id, "d": dup.id}
            out["moved_user_books"] += conn.execute(text(
                "UPDATE user_books SET book_id = :k WHERE book_id = :d AND user_id NOT IN "
                "(SELECT user_id FROM user_books WHERE book_id = :k)"), p).rowcount
            conn.execute(text("UPDATE club_books SET book_id = :k WHERE book_id = :d AND club_id NOT IN "
                              "(SELECT club_id FROM club_books WHERE book_id = :k)"), p)
            conn.execute(text("UPDATE club_suggestions SET book_id = :k WHERE book_id = :d AND club_id NOT IN "
                              "(SELECT club_id FROM club_suggestions WHERE book_id = :k)"), p)
            conn.execute(text("UPDATE reading_list_items SET book_id = :k WHERE book_id = :d AND list_id NOT IN "
                              "(SELECT list_id FROM reading_list_items WHERE book_id = :k)"), p)
            conn.execute(text("UPDATE user_taste SET book_id = :k WHERE book_id = :d AND user_id NOT IN "
                              "(SELECT user_id FROM user_taste WHERE book_id = :k)"), p)
            conn.execute(text("UPDATE catalogue_lookups SET result_book_id = :k WHERE result_book_id = :d"), p)
            conn.execute(text("UPDATE editions SET book_id = :k WHERE book_id = :d"), p)
            conn.execute(text("INSERT INTO book_tags (book_id, tag_id, source_managed) SELECT :k, tag_id, source_managed "
                              "FROM book_tags WHERE book_id = :d ON CONFLICT DO NOTHING"), p)
            conn.execute(text("INSERT INTO book_title_aliases (book_id, title, language, source) SELECT :k, title, language, source "
                              "FROM book_title_aliases WHERE book_id = :d ON CONFLICT DO NOTHING"), p)
            if dup.title.strip().lower() != keep.title.strip().lower():
                conn.execute(text("INSERT INTO book_title_aliases (book_id, title, language, source) "
                                  "VALUES (:k, :t, NULL, 'openlibrary_edition') ON CONFLICT DO NOTHING"), {**p, "t": dup.title})
            if d["source_id"] and merge["keep_source"] and d["source_id"] != merge["keep_source"]:
                conn.execute(text("INSERT INTO catalogue_source_aliases (old_source_id, canonical_source_id, source_type) "
                                  "VALUES (:o, :c, 'merged_work') ON CONFLICT DO NOTHING"), {"o": d["source_id"], "c": merge["keep_source"]})
            if conn.execute(text(f"SELECT 1 FROM books b WHERE b.id = :d AND ({held})"), p).first():
                out["merge_kept_copy_reader_holds_both"] += 1  # never lose a reader's entry: that copy stays
                continue
            conn.execute(text("DELETE FROM books WHERE id = :d"), p)
            out["merged_away"] += 1

    for chunk in _chunks(changes["years"]):
        out["years_set"] += conn.execute(text(
            "UPDATE books b SET published_year = v.y FROM (VALUES " + _values([(c["id"], c["to"]) for c in chunk]) +
            ") AS v(id, y) WHERE b.id = v.id AND (b.published_year IS NULL OR b.published_year > v.y)")).rowcount
    for chunk in _chunks(changes["popularity"]):
        for c in chunk:
            out["popularity_set"] += conn.execute(text("UPDATE books SET popularity = :v WHERE id = :i AND popularity IS NULL"),
                                                  {"v": c["value"], "i": c["id"]}).rowcount
    for chunk in _chunks(changes.get("popularity_refresh", []), 2000):
        out["popularity_refreshed"] += conn.execute(text(
            "UPDATE books b SET popularity = x.v FROM unnest(CAST(:i AS int[]), CAST(:v AS float8[])) AS x(i, v) WHERE b.id = x.i "
            "AND b.popularity IS DISTINCT FROM x.v"), {"i": [c[0] for c in chunk], "v": [c[1] for c in chunk]}).rowcount
    for chunk in _chunks(changes["descriptions"]):
        for c in chunk:
            out["descriptions_set"] += conn.execute(text(
                "UPDATE books SET description = :t WHERE id = :i AND (description IS NULL OR btrim(description) = '')"),
                {"t": c["text"], "i": c["id"]}).rowcount
    for chunk in _chunks(changes.get("relist", [])):
        for c in chunk:
            # The last copy of a work, listed again: its quality score is cleared (never set by us) and only when the book has the cover,
            # pages and year a listed book needs, so it really appears. Same transaction as the rest.
            out["relisted"] += conn.execute(text(
                "UPDATE books SET quality_score = NULL WHERE id = :i AND source_id IS NOT DISTINCT FROM :s AND quality_score < 60 "
                "AND cover_image_url IS NOT NULL AND btrim(cover_image_url) <> '' AND page_count > 0 AND published_year IS NOT NULL "
                "AND (is_listed IS NOT TRUE)"), {"i": c["id"], "s": c["source_id"]}).rowcount
    for chunk in _chunks(changes.get("unlist", [])):
        for c in chunk:
            # Just under the listing line (quality 60); never a book a reader, club or list holds now.
            out["unlisted"] += conn.execute(text(
                f"UPDATE books b SET quality_score = LEAST(coalesce(b.quality_score, 59), 59) WHERE b.id = :i "
                f"AND b.source_id IS NOT DISTINCT FROM :s AND NOT ({held})"), {"i": c["id"], "s": c["source_id"]}).rowcount
    if famous_before is not None:
        from data import catalogue_cleanup
        famous_after = _famous_books(conn)
        out["famous_books_right_before"], out["famous_books_right_after"] = (g["passed"] + g["unverified"]["passed"] for g in (famous_before, famous_after))
        if lost := catalogue_cleanup._golden_lost(famous_before, famous_after):
            raise RuntimeError(f"{len(lost)} famous book(s) that are right today would not be afterwards; rolled back.")
    size_mb = conn.execute(text("SELECT pg_database_size(current_database()) / 1048576.0")).scalar_one()
    out["database_mb_after"] = round(float(size_mb))
    if size_mb >= max_mb:
        raise RuntimeError(f"The database is {size_mb:.0f} MB (limit {max_mb} MB); rolled back.")
    return dict(out)


def _chunks(rows: list, size: int = 500):
    for start in range(0, len(rows), size):
        yield rows[start:start + size]


# ---------------------------------------------------------------------------------------------------------------------


def _api_describer(limit: int):
    """A polite fallback for kept books the dump had no description for: Open Library's API through the resolver's limiter."""
    from data import fill_descriptions
    from services.catalogue_resolver import OpenLibraryUnavailable  # noqa: F401  (the limiter lives with ol_get)
    budget = {"left": limit}

    def describe(book: Book) -> str | None:
        if budget["left"] <= 0 or not (book.source_id or "").startswith("/works/"):
            return None
        budget["left"] -= 1
        outcome = fill_descriptions.resolve(fill_descriptions.Candidate(book.id, book.source_id, None, book.description))
        return outcome.text

    return describe


def _read_jsonl(path: str | None) -> dict[str, dict]:
    out = {}
    if path:
        for line in open(path, encoding="utf-8"):
            if line.strip():
                row = json.loads(line)
                out[row["work"]] = row
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    s = sub.add_parser("shelved"); s.add_argument("--db", required=True); s.add_argument("--out", required=True)
    pop = sub.add_parser("popularity"); pop.add_argument("--db", required=True); pop.add_argument("--out", required=True)
    pl = sub.add_parser("plan"); pl.add_argument("--db", required=True); pl.add_argument("--shelved", required=True)
    pl.add_argument("--ol-jsonl"); pl.add_argument("--popularity-json"); pl.add_argument("--out", required=True)
    pl.add_argument("--report", required=True); pl.add_argument("--api-descriptions", type=int, default=0)
    pl.add_argument("--protect-from-id", type=int, default=None); pl.add_argument("--skip-unlist", action="store_true")
    ap = sub.add_parser("apply"); ap.add_argument("--db", required=True); ap.add_argument("--changes", required=True)
    ap.add_argument("--max-mb", type=float, default=MAX_DATABASE_MB); ap.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    engine = create_engine(args.db, pool_pre_ping=True)
    try:
        if args.command == "shelved":
            with engine.connect() as conn:
                ids = sorted(r[0] for r in conn.execute(text(SHELVED_SQL)))
            json.dump(ids, open(args.out, "w"))
            print(f"{len(ids)} shelved books")
        elif args.command == "popularity":
            from types import SimpleNamespace
            from collections import defaultdict as dd
            from data import popularity as pop_mod, sources
            import os
            agent = os.environ.get("CATALOGUE_USER_AGENT") or "BookvaneCatalogueClean/1.0 (mailto:support@bookvane.me)"
            with engine.connect() as conn:
                wanted = {r[0] for r in conn.execute(text("SELECT source_id FROM books WHERE popularity IS NULL AND source_id LIKE '/works/%'"))}
            snapshot = sources.resolve_snapshot("auto", user_agent=agent)
            config = SimpleNamespace(source_manifest=snapshot.manifest(), user_agent=agent)
            totals = dd(lambda: [0, 0])
            for kind in ("reading-log", "ratings"):
                pop_mod._count(config, kind, snapshot.url(kind), totals, None)
            scores = {k: pop_mod.popularity_score(r, c) for k, (r, c) in totals.items() if k in wanted and (r or c)}
            json.dump(scores, open(args.out, "w"))
            print(f"{len(scores)} of {len(wanted)} books without a score found")
        elif args.command == "plan":
            shelved = set(json.load(open(args.shelved)))
            ol = _read_jsonl(args.ol_jsonl)
            scores = json.load(open(args.popularity_json)) if args.popularity_json else {}
            with engine.connect() as conn:
                books = read_books(conn)
                author_rows = read_authors(conn)
                aliases = dict(conn.execute(text("SELECT old_source_id, canonical_source_id FROM catalogue_source_aliases "
                                                 "WHERE source_type <> 'deleted'")).all())
                size_mb = conn.execute(text("SELECT pg_database_size(current_database()) / 1048576.0")).scalar_one()
                stats = conn.execute(text("SELECT count(*) AS rows, pg_total_relation_size('catalogue_source_aliases') / 1048576.0 AS mb "
                                          "FROM catalogue_source_aliases")).mappings().one()
            describe = _api_describer(args.api_descriptions) if args.api_descriptions else None
            plan = make_plan(books, shelved, aliases, ol, scores, describe, author_rows, args.protect_from_id, args.skip_unlist)
            json.dump(plan.as_json(), open(args.out, "w"))
            open(args.report, "w", encoding="utf-8").write(report(plan, float(size_mb), dict(stats)))
            print(json.dumps(plan.facts))
        else:
            changes = read_changes(args.changes)
            with temporary_indexes(engine), engine.connect() as conn:
                trans = conn.begin()
                try:
                    counts = apply_changes(conn, changes, args.max_mb)
                    print("apply:", counts)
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
