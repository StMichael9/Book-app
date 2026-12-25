"""The total clean-up (plan of 25 Dec): every change worked out on a copy of the catalogue, into ONE change file that is read, approved and
then applied as it is by `data.catalogue_clean apply` in one transaction.

    python -m data.total_cleanup plan --db COPY_URL --cache docs.sqlite --shelved shelved.json --tag TAG --out changes.json --report report.json

- Corrections (`plan_corrections`): titles, authors, years, lengths and missing genres. A line in `data/corrections.csv` (read by hand)
  beats a rule; a rule that is not sure changes nothing and the book goes on the review list.
- Deletions (`plan_deletions`): books with no reader at all in Open Library's log today, and knock-off summaries. Never a book any reader,
  club or list holds: that is checked here and again when the file is applied.
- Merges, author merges and descriptions come from `data.catalogue_clean.make_plan` on the corrected copy.
The cache is a SQLite file of Open Library answers: `d` (search documents by work) and `ed` (first editions of the books worth a look).
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import re
import sqlite3
from collections import Counter, defaultdict
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection

from data import book_rules, catalogue_audit, catalogue_cleanup, cleaner
from data.popularity import popularity_score

CORRECTIONS = Path(__file__).with_name("corrections.csv")
CSV_FIELDS = {"title", "published_year", "page_count", "drop_author", "add_author", "author_name", "add_genre", "drop_genre", "delete", "adopt", "relist"}
FICTION = {"literary_fiction", "fantasy", "science_fiction", "romance", "thriller", "horror", "historical_fiction", "mystery_crime",
           "childrens", "young_adult", "drama", "poetry", "short_stories", "graphic_novels"}
POPULARITY_STEP = 0.05

BOOKS = text("""
    SELECT b.id, b.title, b.source_id, b.published_year, b.page_count, b.source_managed_fields AS bits, b.quality_score, b.popularity,
           coalesce(b.is_listed, false) AS listed,
           (SELECT coalesce(json_agg(json_build_object('id', a.id, 'key', a.source_id, 'name', a.name) ORDER BY a.id), '[]')
              FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = b.id) AS authors,
           (SELECT coalesce(array_agg(t.name ORDER BY t.name), '{}') FROM book_tags bt JOIN tags t ON t.id = bt.tag_id AND t.type = 'genre'
             WHERE bt.book_id = b.id) AS genres,
           (SELECT a.title FROM book_title_aliases a WHERE a.book_id = b.id AND a.language = 'eng' ORDER BY a.id LIMIT 1) AS english
    FROM books b ORDER BY b.popularity DESC NULLS LAST, b.id""")


class Cache:
    def __init__(self, path: str):
        self.db = sqlite3.connect(path, timeout=60)

    def docs(self) -> dict[str, dict | None]:
        return {k: json.loads(v) if v else None for k, v in self.db.execute("SELECT key, doc FROM d")}

    def editions(self) -> dict[str, list]:
        return {k: json.loads(v) for k, v in self.db.execute("SELECT key, editions FROM ed")}


def read_corrections(path: Path = CORRECTIONS) -> dict[str, list[dict]]:
    """{work or author key: its lines}. An unknown field stops the run: a typo must never pass as "nothing to do"."""
    lines = defaultdict(list)
    with open(path, encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            if row["field"] not in CSV_FIELDS:
                raise ValueError(f"unknown field in corrections: {row['field']}")
            lines[row["source_id"]].append(row)
    return dict(lines)


def fresh_popularity(doc: dict | None) -> float | None:
    """Today's score from the search document; None when nobody has logged or rated the work."""
    count = lambda v: v if isinstance(v, int) and not isinstance(v, bool) else 0
    readers, ratings = count((doc or {}).get("readinglog_count")), count((doc or {}).get("ratings_count"))
    return round(popularity_score(readers, ratings), 4) if readers or ratings else None


def _shown_title(book) -> str:
    """What the site shows: the English alias leads when the book's own title is not English."""
    from services.alias_display import display_titles
    return display_titles(book.title, book.english)[0]


def _title(book, doc: dict | None, editions: list | None) -> tuple[str | None, str]:
    from services.alias_display import looks_non_english
    shown, new, why = _shown_title(book), None, "not_checked"
    if editions is not None:
        if shown != book.title and not looks_non_english(shown):
            return None, "shown_in_english"            # Crime and Punishment with its Russian title underneath: as designed
        new, why = book_rules.title_correction(book.title, editions, (doc or {}).get("title"))
    if new is None and (tidy := book_rules.tidy_title(book.title)) != " ".join((book.title or "").split()):
        return tidy, "packaging"                       # "Instructions for Dancing 9-Copy Floor Display"
    return new, why


_NOT_A_WRITER = re.compile(r"\b(conference|workshop|symposium|colloquium|seminar|congress|meeting|summer school|project|various|staff|"
                           r"publishing|publications?|press|group)\b|\d", re.IGNORECASE)


def credible_author(name: str | None) -> str | None:
    """The name to show for a book that has no author, or None when Open Library only names an event or a publisher."""
    name = re.sub(r"\s*\((?:b\.\s*|ca\.\s*)?\d{4}[^)]*\)|,?\s*(?:b\.|d\.)?\s*\d{4}-?(?:\d{4})?\s*$|,\s*\d\w*\s+edition$", "", name or "", flags=re.IGNORECASE).strip(" ,")
    if inverted := re.fullmatch(r"([^,]+),\s*([^,]+?)\.?", name):
        name = f"{inverted[2]} {inverted[1]}"
    if name == "Anonymous":
        return name
    name = cleaner.clean_author_name(name)
    return None if not cleaner.name_tokens(name) or _NOT_A_WRITER.search(name) else name


def _authors(book, doc: dict | None, editions: list | None) -> tuple[list[dict] | None, str]:
    if not book.authors:
        keys, names = (doc or {}).get("author_key") or [], (doc or {}).get("author_name") or []
        found = [{"key": f"/authors/{k}", "name": name} for k, n in zip(keys, names) if k and (name := credible_author(n))][:1]
        return (found, "from_open_library") if found else (None, "no_author_known")
    if len(book.authors) < 2 or editions is None:
        return None, "one_author" if len(book.authors) == 1 else "not_checked"
    verdict = book_rules.uncredited_authors(editions, doc, book.authors)
    if verdict.drop:
        return [{"id": a["id"]} for a in verdict.keep], ",".join(sorted({why for _, why in verdict.drop}))
    return None, "review" if verdict.review else "credited"


def _wrote(famous: str, name: str | None) -> bool:
    """The famous book's author, not a namesake: John Milton's Paradise Lost is not Giles Milton's, nor H. G. Wells the G. G. Wells of a school edition."""
    want, have = cleaner.name_tokens(famous), cleaner.name_tokens(name or "")
    if not want or want[-1] not in have:
        return False
    have.remove(want[-1])
    return len(want) < 2 or not have or want[0][0] in {token[0] for token in have}


def plan_corrections(books, docs: dict, editions: dict, hand: dict[str, list[dict]], golden: list[dict] = ()) -> dict:
    """{"corrections": [changes in the form `catalogue_cleanup._write_many` takes], "unchanged": counts, "review": [...]}. Pure."""
    changes, review, unchanged = [], [], Counter()
    famous = {}
    for row in golden:
        famous.setdefault(book_rules._article_free(row["title"]), []).append(row)
    used: set[tuple] = set()
    shown = {int(line["value"]) for lines in hand.values() for line in lines if line["field"] == "adopt"}
    shown |= {b.id for b in books if any(line["field"] == "relist" for line in hand.get(b.source_id or "", []))}     # hidden today, listed after this

    def add(book, field, old, new, why):
        if old != new:
            changes.append({"book_id": book.id, "field": field, "old": old, "new": new, "bits": book.bits or 0, "title": book.title,
                            "authors": "; ".join(a["name"] for a in book.authors), "why": why})

    for book in books:
        doc, eds = docs.get(book.source_id), editions.get(book.source_id)
        lines = hand.get(book.source_id or "", [])
        by = defaultdict(list)
        for line in lines:
            by[line["field"]].append(line["value"])
            used.add((line["source_id"], line["field"], line["value"]))
        if by["delete"]:
            continue

        # title
        title = by["title"][0] if by["title"] else None
        if title:
            add(book, "title", book.title, title, "by_hand")
        else:
            title, why = _title(book, doc, eds)
            if title:
                add(book, "title", book.title, title, why)
            else:
                unchanged[f"title:{why}"] += 1
        title = title or _shown_title(book)

        # authors
        if by["drop_author"] or by["add_author"]:
            keep = [{"id": a["id"]} for a in book.authors if a["key"] not in by["drop_author"] and a["name"] not in by["drop_author"]]
            held = {a["key"] for a in book.authors}
            names = dict(zip((f"/authors/{k}" for k in (doc or {}).get("author_key") or []), (doc or {}).get("author_name") or []))
            keep += [{"key": k, "name": names.get(k, k)} for k in by["add_author"] if k not in held]
            if {a.get("key") or a["id"] for a in keep} != {a["id"] for a in book.authors}:        # "add" a held author: the rules leave them
                add(book, "authors", sorted(a["id"] for a in book.authors), keep, "by_hand")
        else:
            keep, why = _authors(book, doc, eds)
            if keep:
                add(book, "authors", sorted(a["id"] for a in book.authors), keep, why)
            else:
                unchanged[f"authors:{why}"] += 1
                if why == "review":
                    review.append({"book_id": book.id, "title": book.title, "field": "authors", "ours": [a["name"] for a in book.authors],
                                   "why": "credits_unclear"})

        # the famous books checked one by one (golden list) and the hand corrections: years, lengths, genres
        row = next((g for g in famous.get(book_rules._article_free(title), ())
                    if any(_wrote(g["author"], a["name"]) for a in book.authors)), None) if book.listed or book.id in shown else None
        year = int(by["published_year"][0]) if by["published_year"] else int(row["first_year"]) if row and row["first_year"] else None
        if year is not None and (by["published_year"] or book.published_year is None or abs(year - book.published_year) > 1):
            add(book, "published_year", book.published_year, year, "by_hand" if by["published_year"] else "famous_book_list")
        elif year is None and (real := book_rules.stray_year(book.published_year, eds, doc)):
            add(book, "published_year", book.published_year, real, "stray_first_date")
        elif year is None and book.published_year and doc and book.published_year % 100 == 0:
            fact = book_rules.work_year(None, eds, doc)             # "Breaking Dawn" 2000: Open Library itself has the year by now
            if fact.trusted and fact.reason == "corroborated":
                add(book, "published_year", book.published_year, fact.value, "corroborated")
        if by["page_count"]:
            add(book, "page_count", book.page_count, int(by["page_count"][0]), "by_hand")
        elif not book.page_count:
            pages = book_rules.work_pages(None, eds, doc, genres=book.genres)
            if pages.trusted and pages.value:
                add(book, "page_count", book.page_count, pages.value, pages.reason)
        genres = set(book.genres)
        if row:
            genres |= {row["genres_must"]} - {""}
            genres -= set(filter(None, row["genres_not"].split(";")))
        genres = (genres | set(by["add_genre"])) - set(by["drop_genre"])
        why = "famous_book_list" if row else "by_hand"
        if not genres and doc:
            genres, why = set(book_rules.genres(None, None, doc)), "from_subjects"
        if genres and genres != set(book.genres):
            add(book, "genres", sorted(book.genres), sorted(genres), why)

    missing = [line for key, lines in hand.items() for line in lines
               if line["field"] not in ("author_name", "adopt", "relist") and (line["source_id"], line["field"], line["value"]) not in used]
    return {"corrections": changes, "review": review, "unchanged": dict(unchanged), "hand_lines_without_a_book": missing}


def plan_author_names(authors: dict[int, dict], hand: dict[str, list[dict]]) -> list[dict]:
    """Author names corrected by hand, and control characters taken out of any name that still has letters without them."""
    changes = []
    for author_id, row in authors.items():
        line = next((x for x in hand.get(row["source_id"] or "", []) if x["field"] == "author_name"), None)
        new = line["value"] if line else " ".join("".join(c if c.isprintable() else " " for c in row["name"] or "").split())
        if new and new != row["name"] and cleaner.name_tokens(new):
            changes.append({"book_id": author_id, "field": "author_name", "old": row["name"], "new": new, "bits": 0, "title": "",
                            "authors": row["name"], "why": "by_hand" if line else "control_characters"})
    return changes


def plan_deletions(books, docs: dict, hand: dict[str, list[dict]], shelved: set[int], corrected: dict[int, dict] | None = None) -> dict[int, str]:
    """{book id: reason}: no reader anywhere, a knock-off summary of a famous book, or named by hand. A shelved book never appears, and a
    work Open Library could not tell us about (not in the cache) is never taken for unread."""
    corrected = corrected or {}
    out: dict[int, str] = {}
    same_title = defaultdict(list)
    for book in books:
        fix = corrected.get(book.id, {})
        same_title[book_rules._article_free(fix.get("title") or _shown_title(book))].append({
            "id": book.id, "title": fix.get("title") or _shown_title(book), "authors": [a["name"] for a in book.authors],
            "pages": fix.get("page_count") or book.page_count, "year": fix.get("published_year") or book.published_year,
            "popularity": fresh_popularity(docs.get(book.source_id)) or book.popularity, "fiction": bool(FICTION & set(book.genres))})
    for book in books:
        if book.id in shelved:
            continue
        if by_hand := next((line["value"] for line in hand.get(book.source_id or "", []) if line["field"] == "delete"), None):
            out[book.id] = by_hand
        elif book.popularity is None and docs.get(book.source_id) is not None and fresh_popularity(docs[book.source_id]) is None:
            out[book.id] = "no_readers"
    for group in same_title.values():
        for item in group if len(group) > 1 else ():
            if item["id"] not in shelved and item["id"] not in out and book_rules.is_knock_off(item, [g for g in group if g["id"] != item["id"]]):
                out[item["id"]] = "knock_off"
    return out


def plan_popularity(books, docs: dict) -> list[list]:
    """[[book id, today's score]] where it moved. A work that vanished from the answer keeps the score it has."""
    out = []
    for book in books:
        new = fresh_popularity(docs.get(book.source_id))
        if new is not None and (book.popularity is None or abs(new - book.popularity) > POPULARITY_STEP):
            out.append([book.id, new])
    return out


def plan_shown_again(books, docs: dict, hand: dict[str, list[dict]]) -> dict:
    """Books hidden by mistake, named by hand. "relist" (the work): the hidden record itself is fine. "adopt" (work, our book id): one of our
    oldest books, added before works were linked, gets its work, and with it a length and a score."""
    by_key, by_id = {b.source_id: b for b in books if b.source_id}, {b.id: b for b in books}
    relist, adopt = [], []
    for key, lines in hand.items():
        for line in lines:
            if line["field"] == "relist" and key in by_key and not by_key[key].listed:
                relist.append({"id": by_key[key].id, "source_id": key, "title": by_key[key].title, "why": "by_hand"})
            elif line["field"] == "adopt" and key not in by_key and (book := by_id.get(int(line["value"]))) and not book.source_id:
                adopt.append({"id": book.id, "source_id": key, "page_count": (docs.get(key) or {}).get("number_of_pages_median"),
                              "popularity": fresh_popularity(docs.get(key))})
    return {"relist": relist, "adopt": adopt}


def build(conn: Connection, cache: Cache, shelved: set[int], tag: str, hand: dict | None = None, descriptions: dict[str, dict] | None = None) -> tuple[dict, dict]:
    """(change file, report facts). `conn` is the copy: corrections are applied inside its transaction to work the merges out, and the
    caller rolls it back."""
    from sqlalchemy.orm import Session
    from data import catalogue_clean
    hand = read_corrections() if hand is None else hand
    with open(catalogue_audit.GOLDEN, encoding="utf-8", newline="") as handle:
        golden = list(csv.DictReader(handle))
    docs, editions = cache.docs(), cache.editions()
    books = conn.execute(BOOKS).all()
    authors = catalogue_clean.read_authors(conn)
    plan = plan_corrections(books, docs, editions, hand, golden)
    fixed: dict[int, dict] = defaultdict(dict)
    for c in plan["corrections"]:
        fixed[c["book_id"]][c["field"]] = c["new"]
    deletions = plan_deletions(books, docs, hand, shelved, fixed)
    corrections = [c for c in plan["corrections"] if c["book_id"] not in deletions] + plan_author_names(authors, hand)
    refresh = [p for p in plan_popularity(books, docs) if p[0] not in deletions]
    with Session(bind=conn) as db:
        catalogue_cleanup._write_many(db, corrections, tag)
        db.commit()
    conn.execute(text("UPDATE books b SET popularity = x.v FROM unnest(CAST(:i AS int[]), CAST(:v AS float8[])) AS x(i, v) WHERE b.id = x.i"),
                 {"i": [p[0] for p in refresh], "v": [p[1] for p in refresh]})
    aliases = dict(conn.execute(text("SELECT old_source_id, canonical_source_id FROM catalogue_source_aliases WHERE source_type <> 'deleted'")).all())
    rest = catalogue_clean.make_plan(catalogue_clean.read_books(conn), shelved, aliases, descriptions or {}, {}, None,
                                     catalogue_clean.read_authors(conn), skip_unlist=True, only_delete=deletions)
    shown = plan_shown_again(books, docs, hand)
    changes = rest.as_json() | {"tag": tag, "corrections": corrections, "popularity_refresh": refresh, "adopt": shown["adopt"]}
    changes["relist"] = changes["relist"] + shown["relist"]
    facts = {"books": len(books), "corrections": dict(Counter(c["field"] for c in corrections)), "why": dict(Counter(f"{c['field']}:{c['why']}" for c in corrections)),
             "deletions": dict(Counter(deletions.values())), "merges": rest.facts["merged_away"], "authors_merged": rest.facts["authors_merged_away"],
             "descriptions": len(rest.descriptions), "popularity": len(refresh), "shown_again": len(changes["relist"]) + len(shown["adopt"]), "unchanged": plan["unchanged"], "review": plan["review"],
             "textbooks_counted_only": len(rest.unlist_candidates), "hand_lines_without_a_book": plan["hand_lines_without_a_book"]}
    return changes, facts


def pack(changes: dict) -> bytes:
    """The change file as it goes into the (public) repository: ids, old and new values only. No list of the books that go, by name."""
    keep = {k: v for k, v in changes.items() if k != "facts"}
    keep["corrections"] = [{k: v for k, v in c.items() if k not in ("title", "authors")} for c in changes["corrections"]]
    keep["relist"] = [{"id": r["id"], "source_id": r["source_id"]} for r in changes.get("relist", [])]
    keep["deletes"] = [{"id": d["id"], "source_id": d["source_id"]} for d in changes["deletes"]]
    for group in ("merges", "author_merges"):
        keep[group] = [{"keep": m["keep"], "keep_source": m["keep_source"], "drops": [{"id": d["id"], "source_id": d["source_id"]} for d in m["drops"]]}
                       for m in changes[group]]
    return gzip.compress(json.dumps(keep, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), mtime=0)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("plan")
    for name in ("--db", "--cache", "--shelved", "--tag", "--out", "--report"):
        p.add_argument(name, required=True)
    p.add_argument("--pack", help="also write the file the load job applies (.json.gz)")
    p.add_argument("--descriptions", help='JSON: {work key: {"description": text}}')
    args = parser.parse_args()
    engine = create_engine(args.db)
    try:
        with engine.connect() as conn:
            descriptions = json.loads(Path(args.descriptions).read_text(encoding="utf-8")) if args.descriptions else None
            changes, facts = build(conn, Cache(args.cache), set(json.loads(Path(args.shelved).read_text())), args.tag, descriptions=descriptions)
            conn.rollback()                             # the copy stays as it was: planning again gives the same file
        Path(args.out).write_text(json.dumps(changes, ensure_ascii=False), encoding="utf-8")
        if args.pack:
            Path(args.pack).write_bytes(pack(changes))
        Path(args.report).write_text(json.dumps(facts, ensure_ascii=False, indent=1), encoding="utf-8")
        print(json.dumps({k: v if not isinstance(v, list) else len(v) for k, v in facts.items()}))
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
