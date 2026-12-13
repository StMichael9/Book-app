"""Re-tag the genres of the books we hold with the corrected subject rules (T57). Dry run by default; every change is logged.

    python -m data.retag_genres --mode production --dry-run [--snapshot auto] [--samples 50] [--report FILE]
    python -m data.retag_genres --mode production --apply   [--snapshot auto] [--tag TAG] [--skip-empty] [--report FILE]
    python -m data.retag_genres --mode production --undo TAG

Reads CATALOGUE_DATABASE_URL. Open Library subjects are not kept in our database, so, like `remap_genres`, this streams the same
pinned works dump once (never saved) and looks up only the works we hold. It only REMOVES, and only what rules R1-R5 target:
Children's on a young adult or "juvenile"-only book, History on fiction, Classics on a work first published in or after 1980 (the
dump's first_publish year only; no year keeps Classics), and the stray `adventure` tag. It never adds a genre and never touches
any other genre. Only subject-derived links (`book_tags.source_managed = true`) are removed.

A book whose work has no subjects in the dump is left alone and counted. A book that would end with no genre is listed in a dry
run (counts per genre and samples) and `--skip-empty` makes apply leave it as it is.
Each changed book writes one `catalogue_import_issues` row (code `retag_genre`) with the genres removed and added, so
`--undo TAG` can put them back. Nothing here is meant for a public log.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import re
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import Integer, column, create_engine, delete, func, insert, select, values
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session, sessionmaker

from data.taxonomy import CLASSICS_BEFORE, GENRE_KEYS, MAX_GENRES_PER_BOOK, _is_fiction, _subject_key, genres_for_subjects
from models import Book, CatalogueImportIssue, Tag, TagType, book_tags

CODE = "retag_genre"
DROPPED = ("adventure",)   # T94 R5: a genre-type tag that is not one of the 28; its subject-derived links are removed, never re-added
CHUNK = 2000  # changed books per write
# R4 (Classics only before 1980) is off: Open Library's first_publish year is often a reprint year (Wuthering Heights, Othello,
# Middlemarch all read as modern), so the dry run of 13 Dec stripped real classics. Michael, 13 Dec: apply without it.
R4_ON = False
TAG = re.compile(r"[A-Za-z0-9_.-]{1,40}")
BENCHMARK_ID = 1977  # Murder on the Orient Express
BENCHMARK_TITLES = (
    "Harry Potter and the Philosopher's Stone", "Dracula", "The 48 Laws of Power", "The Psychology of Money",
    "A Game of Thrones", "The Very Hungry Caterpillar", "A Walk in the Woods", "Salt, Fat, Acid, Heat", "Good to Great",
    "Good Omens", "Charlotte's Web", "Dune", "Sapiens", "Atomic Habits", "Maus")


@dataclass
class Plan:
    book_id: int
    work_key: str
    before: list[str]   # every genre link the book has now
    after: list[str]    # every genre link it would have
    removed: list[str]
    added: list[str]
    loses_all: bool = False


def _juvenile(subjects) -> bool:
    return any("juvenile" in _subject_key(item) for item in subjects if isinstance(item, str))


def _rule_removals(current: dict[str, bool], new: list[str], subjects, year: int | None) -> list[str]:
    """The subject-derived genres a book loses to rules R1-R5, and nothing else (the clean-up never adds a genre and never removes one
    a rule does not target). `new` is what the taxonomy gives now, `year` the work's first_publish year from the dump (None if unknown)."""
    managed = [genre for genre, is_managed in current.items() if is_managed]
    gone = []
    for genre in managed:
        if genre == "adventure":                                                                   # R5
            gone.append(genre)
        elif genre == "childrens" and "childrens" not in new and ("young_adult" in new or _juvenile(subjects)):   # R1, R2
            gone.append(genre)
        elif genre == "history" and _fiction(subjects):                                            # R3
            gone.append(genre)
        elif R4_ON and genre == "classics" and year is not None and year >= CLASSICS_BEFORE:                 # R4: a real first-publication year only
            gone.append(genre)
    return gone


def _plan(book_id: int, work_key: str, current: dict[str, bool], removals: list[str]) -> Plan:
    """What the clean-up does to one book: its links minus `removals` (managed links only). Nothing is added."""
    before = list(current)
    removed = [genre for genre in removals if current.get(genre)]
    after = [genre for genre in before if genre not in removed]
    managed_now = [genre for genre, managed in current.items() if managed]
    return Plan(book_id, work_key, before, after, removed, [], loses_all=bool(managed_now) and not after)


def _detail(tag: str, plan: Plan, removed: list[str], added: list[str]) -> str:
    return json.dumps({"tag": tag, "book_id": plan.book_id, "removed": removed, "added": added}, separators=(",", ":"))


def _pairs(rows: list[tuple[int, int]]):
    return values(column("book_id", Integer), column("tag_id", Integer), name="v").data(rows)


def _write(factory: sessionmaker, plans: list[Plan], tag_ids: dict[str, int], tag: str) -> tuple[int, int]:
    """One DELETE, one INSERT and one log INSERT for a chunk of books. Returns (links removed, links added)."""
    names = {tag_id: name for name, tag_id in tag_ids.items()}
    with factory.begin() as session:
        gone = {}
        wanted = [(plan.book_id, tag_ids[genre]) for plan in plans for genre in plan.removed]
        if wanted:
            v = _pairs(wanted)
            for book_id, tag_id in session.execute(delete(book_tags).where(
                    book_tags.c.book_id == v.c.book_id, book_tags.c.tag_id == v.c.tag_id,
                    book_tags.c.source_managed.is_(True)).returning(book_tags.c.book_id, book_tags.c.tag_id)):
                gone.setdefault(book_id, []).append(names[tag_id])
        new = {}
        links = [{"book_id": plan.book_id, "tag_id": tag_ids[genre], "source_managed": True}
                 for plan in plans for genre in plan.added]
        if links:
            for book_id, tag_id in session.execute(pg_insert(book_tags).values(links).on_conflict_do_nothing()
                                                   .returning(book_tags.c.book_id, book_tags.c.tag_id)):
                new.setdefault(book_id, []).append(names[tag_id])
        logs = [{"run_id": None, "code": CODE, "source_id": plan.work_key,
                 "detail": _detail(tag, plan, gone.get(plan.book_id, []), new.get(plan.book_id, []))}
                for plan in plans if gone.get(plan.book_id) or new.get(plan.book_id)]
        if logs:
            session.execute(insert(CatalogueImportIssue), logs)
        return sum(map(len, gone.values())), sum(map(len, new.values()))


def _fiction(subjects) -> bool:
    return any(_is_fiction(_subject_key(item)) for item in subjects)


# Which rule explains a change on a top book (a book can show under several): judged from what it lost and its subjects/year.
RULES = {
    "R1 young adult wins over Children's": lambda d: "childrens" in d[2].removed and "young_adult" in d[3],
    "R2 juvenile is weak for Children's": lambda d: "childrens" in d[2].removed and "young_adult" not in d[3],
    "R3 no History on fiction": lambda d: "history" in d[2].removed and _fiction(d[0]),
    "R4 Classics only before 1980": lambda d: "classics" in d[2].removed and d[1] is not None and d[1] >= CLASSICS_BEFORE,
    "R5 stray adventure dropped": lambda d: "adventure" in d[2].removed,
}


def _coverage(listed: set, top: set, current: dict, after_of: dict) -> dict:
    """Books per genre, before and after, over every listed book and over the top books. Books not seen in the dump keep their genres."""
    out = {genre: {"listed_before": 0, "listed_after": 0, "top_before": 0, "top_after": 0} for genre in GENRE_KEYS}
    for book_id in listed:
        before = [g for g in current.get(book_id, {}) if g in out]
        after = [g for g in after_of[book_id] if g in out] if book_id in after_of else before
        for genre in before:
            out[genre]["listed_before"] += 1
            out[genre]["top_before"] += book_id in top
        for genre in after:
            out[genre]["listed_after"] += 1
            out[genre]["top_after"] += book_id in top
    return out


def retag(factory: sessionmaker, rows, *, apply: bool = False, skip_empty: bool = False, tag: str | None = None,
          samples: int = 50, seed: int = 2026, benchmark_titles=BENCHMARK_TITLES, top_n: int = 2000,
          rule_samples: int = 30) -> dict:
    """`rows` yields (work key, subjects). Writes only when `apply` is true."""
    tag = tag or datetime.now(timezone.utc).strftime("%Y%m%d-%H%M")
    if not TAG.fullmatch(tag):
        raise ValueError("tag must be 1-40 letters, digits, dot, dash or underscore")
    with factory() as session:  # the only big read; the session is closed before the dump is streamed
        ids = dict(session.execute(select(Book.source_id, Book.id).where(Book.source_id.is_not(None))).all())
        tag_ids = {name: tag_id for tag_id, name in session.execute(
            select(Tag.id, Tag.name).where(Tag.type == TagType.genre)).all() if name in GENRE_KEYS or name in DROPPED}
        names = {tag_id: name for name, tag_id in tag_ids.items()}
        current: dict[int, dict[str, bool]] = {}
        link_rows = session.execute(select(book_tags.c.book_id, book_tags.c.tag_id, book_tags.c.source_managed)
                                    .where(book_tags.c.tag_id.in_(list(names)))).all()
        for book_id, tag_id, managed in link_rows:
            current.setdefault(book_id, {})[names[tag_id]] = managed
        benchmark = {BENCHMARK_ID: None}
        if benchmark_titles:
            found = session.execute(select(Book.id, Book.title).where(
                func.lower(Book.title).in_([t.casefold() for t in benchmark_titles]), Book.is_listed.is_(True))
                .order_by(Book.popularity.desc().nulls_last(), Book.id)).all()
            seen_titles = set()
            for book_id, title in found:
                if title.casefold() not in seen_titles:
                    seen_titles.add(title.casefold())
                    benchmark[book_id] = title
        listed = set(session.scalars(select(Book.id).where(Book.is_listed.is_(True))))
        top = list(session.scalars(select(Book.id).where(Book.is_listed.is_(True))
                                   .order_by(Book.popularity.desc().nulls_last(), Book.id).limit(top_n)))
        rows_read = len(ids) + len(link_rows) + len(benchmark) + len(listed) + len(top)

    counts, removed_by, added_by, lost_by = Counter(), Counter(), Counter(), Counter()
    plans: dict[int, Plan] = {}
    subjects_of: dict[int, list] = {}
    final: dict[int, int] = {book_id: len(genres) for book_id, genres in current.items()}
    pending: list[Plan] = []
    top_set = set(top)
    after_of: dict[int, list[str]] = {}          # the genres each book ends with (what apply would leave), for the coverage tables
    top_detail: dict[int, tuple] = {}            # top books that change or end empty: (subjects, year used, plan, new genres), for the rule samples
    written = [0, 0]
    done: set[int] = set()

    def flush():
        if pending and apply:
            gone, new = _write(factory, pending, tag_ids, tag)
            written[0] += gone
            written[1] += new
        pending.clear()

    for key, subjects, *dump_year in rows:
        book_id = ids.get(key)
        if book_id is None or book_id in done:
            continue
        done.add(book_id)
        counts["books_seen"] += 1
        have = current.get(book_id, {})
        year = dump_year[0] if dump_year else None   # R4 uses the dump's first_publish year only; unknown keeps Classics
        new = [genre for genre in genres_for_subjects(subjects, first_year=year) if genre in GENRE_KEYS]
        plan = _plan(book_id, key, have, _rule_removals(have, new, subjects, year))
        after_of[book_id] = list(have) if (plan.loses_all and skip_empty) else plan.after
        if book_id in top_set and (plan.removed or plan.added or not plan.after):
            top_detail[book_id] = ([item for item in subjects if isinstance(item, str)][:15], year, plan, new)
        if book_id in benchmark:
            subjects_of[book_id] = [item for item in subjects if isinstance(item, str)][:15]
            plans[book_id] = plan
        if plan.loses_all:
            counts["would_lose_all"] += 1
            lost_by.update(plan.removed)
            plans[book_id] = plan
            if skip_empty:
                counts["skipped_lose_all"] += 1
                final[book_id] = len(have)
                continue
        final[book_id] = len(plan.after)
        if not (plan.removed or plan.added):
            continue
        counts["books_changed"] += 1
        removed_by.update(plan.removed)
        added_by.update(plan.added)
        plans[book_id] = plan
        pending.append(plan)
        if len(pending) >= CHUNK:
            flush()
    flush()

    picks = random.Random(seed).sample(sorted(b for b, p in plans.items() if (p.removed or p.added) and b not in benchmark),
                                       min(samples, sum(1 for b, p in plans.items() if (p.removed or p.added) and b not in benchmark)))
    lost_picks = random.Random(seed).sample(sorted(b for b, p in plans.items() if p.loses_all),
                                            min(20, sum(1 for p in plans.values() if p.loses_all)))
    def view(book_id):
        plan = plans.get(book_id)
        return {"book_id": book_id, "title": titles.get(book_id), "before": plan.before if plan else current.get(book_id, []),
                "after": plan.after if plan else current.get(book_id, []), "subjects": subjects_of.get(book_id),
                "in_dump": book_id in done}

    unmanaged = sum(1 for genres in current.values() for managed in genres.values() if not managed)
    counts["books_not_in_dump_with_genres"] = sum(1 for b in current if b not in done)
    counts["non_subject_links_kept"] = unmanaged
    counts["books_over_three_after"] = sum(1 for n in final.values() if n > MAX_GENRES_PER_BOOK)
    counts["books_over_three_before"] = sum(1 for genres in current.values() if len(genres) > MAX_GENRES_PER_BOOK)
    coverage = _coverage(listed, top_set, current, after_of)
    rules = {name: [b for b in top if b in top_detail and hit(top_detail[b])] for name, hit in RULES.items()}
    top_empty = [b for b in top if not (after_of[b] if b in after_of else [g for g in current.get(b, {}) if g in GENRE_KEYS])]
    counts["top_would_lose_all"] = sum(1 for b in top if b in plans and plans[b].loses_all)
    want = set(picks) | set(lost_picks) | set(benchmark)
    rule_picks = {name: random.Random(seed).sample(ids_, min(rule_samples, len(ids_))) for name, ids_ in rules.items()}
    want |= {b for ids_ in rule_picks.values() for b in ids_} | set(top_empty)
    with factory() as session:
        titles = dict(session.execute(select(Book.id, Book.title).where(Book.id.in_(want))).all()) if want else {}
        rows_read += len(titles)
    for book_id, (subs, _, plan, _new) in top_detail.items():
        if book_id in want:
            subjects_of.setdefault(book_id, subs)
            plans.setdefault(book_id, plan)
    return {"tag": tag, "applied": apply, "skip_empty": skip_empty, "counts": dict(counts),
            "links_removed": dict(removed_by.most_common()), "links_added": dict(added_by.most_common()),
            "would_lose_by_genre": dict(lost_by.most_common()),
            "db": {"rows_read": rows_read, "links_removed": written[0], "links_added": written[1]},
            "benchmark": [view(b) for b in sorted(benchmark)], "lose_all_samples": [view(b) for b in lost_picks],
            "samples": [view(b) for b in picks], "coverage": coverage, "top_n": len(top),
            "rule_counts": {name: len(ids_) for name, ids_ in rules.items()},
            "rule_samples": {name: [view(b) for b in ids_] for name, ids_ in rule_picks.items()},
            "top_no_genre": [view(b) for b in top_empty]}


def undo(factory: sessionmaker, tag: str) -> dict:
    """Put back what one tagged run removed and take away what it added (subject-derived links only)."""
    if not TAG.fullmatch(tag):
        raise ValueError("tag must be 1-40 letters, digits, dot, dash or underscore")
    with factory() as session:
        tag_ids = {name: tag_id for tag_id, name in session.execute(
            select(Tag.id, Tag.name).where(Tag.type == TagType.genre)).all() if name in GENRE_KEYS or name in DROPPED}
        details = [json.loads(detail) for detail in session.scalars(select(CatalogueImportIssue.detail).where(
            CatalogueImportIssue.code == CODE, CatalogueImportIssue.detail.like(f'%"tag":"{tag}"%'))
            .order_by(CatalogueImportIssue.id))]
    details = [item for item in details if item.get("tag") == tag]  # LIKE treats "_" as a wildcard: confirm the exact tag
    restored = taken_back = 0
    for start in range(0, len(details), CHUNK):
        chunk = details[start:start + CHUNK]
        with factory.begin() as session:
            added = [(item["book_id"], tag_ids[genre]) for item in chunk for genre in item["added"] if genre in tag_ids]
            if added:
                v = _pairs(added)
                taken_back += session.execute(delete(book_tags).where(
                    book_tags.c.book_id == v.c.book_id, book_tags.c.tag_id == v.c.tag_id,
                    book_tags.c.source_managed.is_(True))).rowcount or 0
            removed = [{"book_id": item["book_id"], "tag_id": tag_ids[genre], "source_managed": True}
                       for item in chunk for genre in item["removed"] if genre in tag_ids]
            if removed:
                restored += session.execute(pg_insert(book_tags).values(removed).on_conflict_do_nothing()).rowcount or 0
    return {"books": len(details), "links_restored": restored, "links_taken_back": taken_back}


def _line(view: dict) -> str:
    text = f"- {view['book_id']} {view['title']!r}: {', '.join(view['before']) or '-'}  ->  {', '.join(view['after']) or '-'}"
    return text + ("" if view["in_dump"] else "  (not in the dump: unchanged)")


def markdown(report: dict) -> str:
    c, d = report["counts"], report["db"]
    lines = [f"# Re-tag genres ({'applied' if report['applied'] else 'dry run'}), tag `{report['tag']}`", "",
             f"- Books found in the dump: {c.get('books_seen', 0)}",
             f"- Books changed: {c.get('books_changed', 0)}",
             f"- Books with more than three genres: before {c.get('books_over_three_before', 0)}, "
             f"after {c.get('books_over_three_after', 0)} (the clean-up only removes, so a book over three stays over unless a rule touches it)",
             f"- Links kept because they are not subject-derived: {c.get('non_subject_links_kept', 0)}",
             f"- Books with genres that are not in the dump (left unchanged): {c.get('books_not_in_dump_with_genres', 0)}",
             f"- Books that would be left with no genre: {c.get('would_lose_all', 0)}"
             + (f" (skipped, left as they are: {c.get('skipped_lose_all', 0)})" if report["skip_empty"] else ""),
             f"- Database: rows read {d['rows_read']}, links removed {d['links_removed']}, links added {d['links_added']}",
             "", "## Links per genre (removed / added)", ""]
    genres = sorted(set(report["links_removed"]) | set(report["links_added"]))
    lines += [f"- {genre}: -{report['links_removed'].get(genre, 0)} / +{report['links_added'].get(genre, 0)}" for genre in genres]
    lines += ["", "## Genres lost by books that would end with none", ""]
    lines += [f"- {genre}: {n}" for genre, n in report["would_lose_by_genre"].items()] or ["- none"]
    lines += ["", f"### Samples of those ({len(report['lose_all_samples'])})", ""] + [_line(v) for v in report["lose_all_samples"]]
    lines += ["", "## Benchmark books", ""]
    for view in report["benchmark"]:
        lines.append(_line(view))
        if view["subjects"]:
            lines.append(f"    subjects: {view['subjects']}")
    lines += ["", f"## Books per genre, before and after (listed books / top {report['top_n']})", "",
              "| Genre | Listed before | Listed after | Top before | Top after |", "|---|---|---|---|---|"]
    lines += [f"| {g} | {v['listed_before']} | {v['listed_after']} | {v['top_before']} | {v['top_after']} |"
              for g, v in report["coverage"].items()]
    lines += ["", f"Top {report['top_n']} books that would be left with no genre by the change: {c.get('top_would_lose_all', 0)}"]
    for name, picked in report["rule_samples"].items():
        lines += ["", f"## {name}: {report['rule_counts'][name]} top books, {len(picked)} shown", ""] + [_line(v) for v in picked]
    lines += ["", f"## Top {report['top_n']} books with no genre after ({len(report['top_no_genre'])})", ""]
    lines += [_line(v) + (f"  subjects: {v['subjects']}" if v["subjects"] else "") for v in report["top_no_genre"]]
    lines += ["", f"## Random samples of changed books ({len(report['samples'])})", ""] + [_line(v) for v in report["samples"]]
    return "\n".join(lines) + "\n"


def works_with_years(config, heartbeat=None):
    """Like remap_genres.works_from_dump, plus the work's first publication year when the dump record has one."""
    from data import clean
    expected = (config.source_manifest.get("files") or {}).get("works")
    options = {"start_line": 0, "user_agent": config.user_agent, "progress_callback": heartbeat}
    if expected:
        options.update(expected_size=expected["size"], expected_md5=expected["md5"])
    for row in clean.stream_dump(config.works_url, **options):
        if row.error or not row.record:
            continue
        key = clean.work_key(row.record.get("key"))
        subjects = row.record.get("subjects")
        if key and isinstance(subjects, list):
            yield key, subjects, clean.year(row.record.get("first_publish_year")) or clean.year(row.record.get("first_publish_date"))


@dataclass
class DumpSource:
    works_url: str
    user_agent: str
    source_manifest: dict


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--undo", metavar="TAG")
    parser.add_argument("--mode", choices=("test", "production"), required=True)
    parser.add_argument("--snapshot", default="auto", help="'auto' or YYYY-MM-DD, as for remap_genres")
    parser.add_argument("--tag")
    parser.add_argument("--skip-empty", action="store_true", help="apply: leave books that would end with no genre as they are")
    parser.add_argument("--samples", type=int, default=50)
    parser.add_argument("--report", help="write the Markdown report to this file")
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
        from data.sources import resolve_snapshot
        user_agent = os.getenv("CATALOGUE_USER_AGENT", "")
        snapshot = resolve_snapshot(args.snapshot, user_agent=user_agent)
        source = DumpSource(snapshot.url("works"), user_agent, snapshot.manifest())
        report = retag(factory, works_with_years(source), apply=args.apply, skip_empty=args.skip_empty, tag=args.tag,
                       samples=args.samples)
        body = f"Snapshot: {snapshot.identifier}\n\n" + markdown(report)
        if args.report:
            with open(args.report, "w", encoding="utf-8") as handle:
                handle.write(body)
        print(body)
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
