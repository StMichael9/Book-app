"""Clean up author names that read badly (Michael approved 13 Dec). Dry run by default; every change is logged and undoable.

    python -m data.author_names --mode production --dry-run [--samples 40] [--report FILE]
    python -m data.author_names --mode production --apply   [--tag TAG] [--report FILE]
    python -m data.author_names --mode production --undo TAG

Reads CATALOGUE_DATABASE_URL. Two rules, from `cleaner.fix_author_name` (the same function the importers use, so new names come in clean):

- N2, brackets: drop a bracketed descriptor ("(historian)", "(Chef)", "(Firm)"), a date ("(1950- )"), a non-Latin original name, or the
  expansion of initials ("H. M. (Helen Mary) Hoover"). A bracket that is none of these is left alone and reported.
- N1, "Surname, Given" -> "Given Surname" for one comma and a 1-4 token given part. Suffixes (Jr, Sr, II-IV, PhD, MD, Esq), title words,
  organisations and lists of people are left alone and reported with the reason. N2 runs first.

A renamed author gets `source_managed_name = false`, so the next Open Library import cannot put the old spelling back.

Merge, not rename: when the cleaned name is the same person (`cleaner.same_person`) as another author on one of its books, the two are
merged by `data.author_merge`'s own step (one winner: the author with an Open Library key, else the one with more books; two keys is
skipped and reported). Two people with one name and no shared book stay apart.

One transaction per author. Rename log: `catalogue_import_issues`, code `author_name`; merge log: code `author_merge` (the same tag).
`--undo TAG` restores the merged authors first, then the old names (only where the name is still the one this run wrote).
A dry run writes nothing.
"""
from __future__ import annotations

import argparse
import json
import os
import random
from collections import Counter, defaultdict
from datetime import datetime, timezone

from sqlalchemy import create_engine, insert, select, text
from sqlalchemy.orm import Session, sessionmaker

from data import author_merge, cleaner
from models import CatalogueImportIssue

CODE = "author_name"
TAG = author_merge.TAG
CHUNK = 400

CANDIDATES = text("""
    SELECT a.id, a.name, a.source_id, a.source_managed_name,
           (SELECT count(*) FROM book_authors x WHERE x.author_id = a.id) AS books
    FROM authors a
    WHERE (a.name LIKE '%,%' OR a.name LIKE '%(%') AND (CAST(:ids AS int[]) IS NULL OR a.id = ANY(CAST(:ids AS int[])))
    ORDER BY a.id""")

SHARED = text("""
    SELECT ba.author_id AS a_id, b.id AS b_id, b.name AS b_name, b.source_id AS b_key,
           (SELECT count(*) FROM book_authors x WHERE x.author_id = b.id) AS b_books, count(*) AS shared
    FROM book_authors ba
    JOIN book_authors bb ON bb.book_id = ba.book_id AND bb.author_id <> ba.author_id
    JOIN authors b ON b.id = bb.author_id
    WHERE ba.author_id = ANY(:ids)
    GROUP BY ba.author_id, b.id, b.name, b.source_id""")


def _label(rules: list[str]) -> str:
    return "+".join(rules)


def plan(db: Session, author_ids: list[int] | None = None) -> dict:
    """Everything a run would do, from reads only: renames, merges and skips (with the reason)."""
    rows = db.execute(CANDIDATES, {"ids": author_ids}).all()
    renames, skipped = [], []
    for row in rows:
        new, rules, skip = cleaner.fix_author_name(row.name)
        if skip:
            skipped.append({"reason": skip, "id": row.id, "name": row.name})
        elif rules and new != row.name:
            renames.append({"id": row.id, "old": row.name, "new": new, "rules": rules, "key": row.source_id,
                            "managed": row.source_managed_name, "books": row.books})
    final = {r["id"]: r["new"] for r in renames}
    by_id = {r["id"]: r for r in renames}
    matches: dict[int, list[dict]] = defaultdict(list)
    ids = list(by_id)
    for start in range(0, len(ids), CHUNK):
        for row in db.execute(SHARED, {"ids": ids[start:start + CHUNK]}):
            new = by_id[row.a_id]["new"]
            if row.b_id in by_id:
                other = final[row.b_id]
                same = cleaner.same_person(new, other) or cleaner.same_person(other, new)
            else:
                same = cleaner.same_person(new, row.b_name) or cleaner.same_person(row.b_name, new)
            if same:
                matches[row.a_id].append({"id": row.b_id, "name": row.b_name, "key": row.b_key, "books": row.b_books,
                                          "shared": row.shared, "renamed": row.b_id in by_id})
    merges, consumed = [], set()
    for rename in renames:
        found = matches.get(rename["id"])
        if not found:
            continue
        item = {"id": rename["id"], "old": rename["old"], "new": rename["new"]}
        if len(found) > 1:
            skipped.append({**item, "reason": "several_matches", "matches": [m["name"] for m in found]})
            rename["skip_merge"] = True
            continue
        other = found[0]
        if other["renamed"]:
            skipped.append({**item, "reason": "both_renamed", "matches": [other["name"]]})
            rename["skip_merge"] = True
            continue
        a_keyed, b_keyed = bool(rename["key"]), bool(other["key"])
        if a_keyed and b_keyed:
            skipped.append({**item, "reason": "both_keyed", "matches": [other["name"]]})
            rename["skip_merge"] = True
            continue
        if rename["id"] in consumed or other["id"] in consumed:
            skipped.append({**item, "reason": "already_merged_elsewhere", "matches": [other["name"]]})
            rename["skip_merge"] = True
            continue
        a = (rename["id"], rename["old"], rename["key"])
        b = (other["id"], other["name"], other["key"])
        if a_keyed or (not b_keyed and (rename["books"], -rename["id"]) > (other["books"], -other["id"])):
            winner, loser, a_wins = a, b, True
        else:
            winner, loser, a_wins = b, a, False
        consumed.add(loser[0])
        merges.append({"keyless": loser, "keyed": winner, "links": author_merge._links(db, loser[0], winner[0]), "author": rename["id"],
                       "winner_is_renamed": a_wins, "shared": other["shared"], "new": rename["new"]})
        if not a_wins:
            rename["deleted"] = True            # the renamed author disappears into the other one: nothing to rename
    return {"renames": [r for r in renames if not r.get("deleted")], "merges": merges, "skipped": skipped, "examined": len(rows)}


def _rename_one(db: Session, rename: dict, tag: str) -> None:
    done = db.execute(text("UPDATE authors SET name = :n, source_managed_name = false WHERE id = :i AND name = :o"),
                      {"n": rename["new"], "i": rename["id"], "o": rename["old"]}).rowcount
    if done != 1:
        raise RuntimeError(f"author {rename['id']} changed since the plan was made")
    log = {"tag": tag, "author_id": rename["id"], "old_name": rename["old"], "old_managed": rename["managed"],
           "new_name": rename["new"], "rules": rename["rules"]}
    db.execute(insert(CatalogueImportIssue), [{"run_id": None, "code": CODE, "source_id": rename["key"],
                                               "detail": json.dumps(log, separators=(",", ":"), default=str)}])


def run(factory: sessionmaker, *, apply: bool = False, tag: str | None = None, samples: int = 40, seed: int = 2026,
        author_ids: list[int] | None = None) -> dict:
    tag = tag or datetime.now(timezone.utc).strftime("%Y%m%d-%H%M")
    if not TAG.fullmatch(tag):
        raise ValueError("tag must be 1-40 letters, digits, dot, dash or underscore")
    with factory() as db:
        result = plan(db, author_ids)
        db.rollback()
    renames, merges = result["renames"], result["merges"]
    by_author = {m["author"]: m for m in merges}
    done = merged = 0
    if apply:
        every = {r["id"] for r in renames} | set(by_author)
        order = sorted(every)
        rename_by_id = {r["id"]: r for r in renames}
        for author_id in order:
            with factory() as db:                       # one transaction per author
                if author_id in rename_by_id:
                    _rename_one(db, rename_by_id[author_id], tag)
                    done += 1
                if author_id in by_author:
                    author_merge._apply_one(db, by_author[author_id], tag)
                    merged += 1
                db.commit()
    rules = Counter(_label(r["rules"]) for r in renames)
    reasons = Counter(s["reason"] for s in result["skipped"])
    rng = random.Random(seed)
    groups = {label: [r for r in renames if _label(r["rules"]) == label] for label in ("N1", "N2", "N2+N1")}
    sample = {label: [(r["old"], r["new"]) for r in rng.sample(items, min(samples, len(items)))] for label, items in groups.items()}
    counts = {"examined": result["examined"], "renamed": len(renames), "rules": dict(rules), "merges": len(merges),
              "skipped": len(result["skipped"]), "skip_reasons": dict(reasons),
              "links_moved": sum(1 for m in merges for l in m["links"] if not l["has_keyed"]),
              "links_removed": sum(1 for m in merges for l in m["links"] if l["has_keyed"]),
              "books": len({l["book_id"] for m in merges for l in m["links"]}),
              "order_may_change": sum(1 for m in merges for l in m["links"] if not l["has_keyed"] and l["reorders"])}
    return {"applied": apply, "tag": tag if apply else None, "counts": counts, "renamed_now": done, "merged_now": merged,
            "samples": sample, "merges": merges, "skipped": result["skipped"]}


def undo(factory: sessionmaker, tag: str) -> dict:
    """Give back the merged authors (data.author_merge's undo), then the old names where the name is still the one this run wrote."""
    if not TAG.fullmatch(tag):
        raise ValueError("tag must be 1-40 letters, digits, dot, dash or underscore")
    merged = author_merge.undo(factory, tag)
    restored = skipped = 0
    with factory() as db:
        logs = [(i, json.loads(d)) for i, d in db.execute(select(CatalogueImportIssue.id, CatalogueImportIssue.detail).where(
            CatalogueImportIssue.code == CODE, CatalogueImportIssue.detail.like(f'{{"tag":"{tag}"%')).order_by(CatalogueImportIssue.id))]
        for issue_id, item in logs:
            done = db.execute(text("UPDATE authors SET name = :o, source_managed_name = :m WHERE id = :i AND name = :n"),
                              {"o": item["old_name"], "m": item["old_managed"], "i": item["author_id"], "n": item["new_name"]}).rowcount
            if done:
                restored += 1
            else:
                skipped += 1                        # edited since (or already restored): left as it is
            db.execute(text("DELETE FROM catalogue_import_issues WHERE id = :i"), {"i": issue_id})
        db.commit()
    return {"tag": tag, "authors_restored": merged["authors_restored"], "names_restored": restored, "names_left_as_edited": skipped}


def markdown(report: dict) -> str:
    c = report["counts"]
    mode = "APPLY, tag " + report["tag"] if report["applied"] else "dry run, nothing written"
    lines = ["# Author names clean-up", "", f"Mode: {mode}", "",
             f"- Authors with a comma or a bracket: {c['examined']}",
             f"- Renamed: {c['renamed']} ({', '.join(f'{k}: {v}' for k, v in sorted(c['rules'].items())) or 'none'}; N2+N1 = both rules)",
             f"- Merged into an existing author instead: {c['merges']} (links moved {c['links_moved']}, duplicate links removed "
             f"{c['links_removed']}, {c['books']} books, order may change on {c['order_may_change']})",
             f"- Left alone: {c['skipped']} ({', '.join(f'{k}: {v}' for k, v in sorted(c['skip_reasons'].items())) or 'none'})", ""]
    if report["applied"]:
        lines += [f"- Renamed in this run: {report['renamed_now']}; merged in this run: {report['merged_now']}", ""]
    for label, title in (("N1", "N1, Surname, Given"), ("N2", "N2, brackets"), ("N2+N1", "Both (N2 then N1)")):
        lines += [f"## Samples: {title} (before -> after)", ""]
        lines += [f"- {old} -> {new}" for old, new in report["samples"].get(label, [])] or ["- none"]
        lines.append("")
    lines += ["## Every merge", ""]
    for m in report["merges"]:
        keyless, keyed = m["keyless"], m["keyed"]
        into = f"#{keyed[0]} {keyed[1]}" + (f" ({keyed[2]})" if keyed[2] else "")
        what = f"; the winner is renamed to {m['new']}" if m["winner_is_renamed"] else ""
        lines.append(f"- #{keyless[0]} {keyless[1]} into {into}: {sum(not l['has_keyed'] for l in m['links'])} moved, "
                     f"{sum(l['has_keyed'] for l in m['links'])} removed, {m['shared']} shared book(s){what}")
    if not report["merges"]:
        lines.append("- none")
    lines += ["", "## Left alone, by reason", ""]
    grouped: dict[str, list] = defaultdict(list)
    for s in report["skipped"]:
        grouped[s["reason"]].append(s)
    for reason, items in sorted(grouped.items(), key=lambda kv: -len(kv[1])):
        lines += [f"### {reason} ({len(items)})", ""]
        for s in items[:150]:
            extra = f" (matches {', '.join(s['matches'])})" if s.get("matches") else ""
            lines.append(f"- #{s['id']} {s['name'] if 'name' in s else s['old']}{extra}")
        if len(items) > 150:
            lines.append(f"- ... and {len(items) - 150} more")
        lines.append("")
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--undo", metavar="TAG")
    parser.add_argument("--mode", choices=("test", "production"), required=True)
    parser.add_argument("--tag")
    parser.add_argument("--samples", type=int, default=40)
    parser.add_argument("--report")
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
        body = markdown(run(factory, apply=args.apply, tag=args.tag, samples=args.samples))
        if args.report:
            with open(args.report, "w", encoding="utf-8") as handle:
                handle.write(body)
        print(body)
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
