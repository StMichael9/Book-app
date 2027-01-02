"""Extract English edition titles for known works from an Open Library editions dump. No network access.

python -m data.extract_title_aliases --editions-dump ol_dump_editions.txt.gz --works-file works.txt --output aliases.jsonl

--works-file has one /works/OL...W key per line, optionally followed by a tab and the work's own title
(titles equal to it are skipped). Output is JSONL: {"work": ..., "title": ..., "language": "eng" | null}.

With --language ger it collects the titles of German editions instead ({"language": "ger"}), so a reader who types a German title
finds the book. They are for search only: a card shows an alias only when its language is "eng".
"""
from __future__ import annotations

import argparse
import gzip
import json
import re
import sys
import unicodedata
from pathlib import Path

from data import clean

MAX_PER_WORK = 3
MAX_TITLE_CHARS = 500
LANGUAGES = ("eng", "ger")
# What publishers add to a German title that nobody types: "(German Edition)", "[Taschenbuch]", ": Roman".
_GERMAN_TAIL = re.compile(r"\s*(?:[(\[][^)\]]*(?:edition|ausgabe|auflage|taschenbuch|hardcover|gebunden|roman|band|bd\.)[^)\]]*[)\]]|[:.,-]\s*(?:(?:ein\s+)?roman|sonderausgabe))[.\s]*$", re.I)
# A book about the book, or a collection with it inside, not the book.
_GERMAN_DERIVATIVE = re.compile(r"\b(?:zusammenfassung|lektüreschlüssel|königs erläuterungen|interpretationen?|erläuterungen|unterrichtsmaterial|arbeitsheft|lehrerheft|hörbuch|(?:gesammelte|sämtliche|ausgewählte)\s+\w+|gesamtausgabe|sammelband)\b", re.I)


def _read_works(path: Path) -> dict[str, str | None]:
    works: dict[str, str | None] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        key, _, title = line.partition("\t")
        key = clean.work_key(key.strip())
        if key:
            works[key] = " ".join(title.split()).lower() or None
    return works


def parse_dump_line(line: str) -> dict | None:
    """Return the JSON object in the last tab-separated column of an Open Library dump line, else None."""
    fields = line.rstrip("\n").split("\t")
    if len(fields) < 5:
        return None
    try:
        data = json.loads(fields[-1])
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _edition(data: dict | None) -> tuple[str, str, bool] | None:
    """Return (work key, normalised title, english) for a usable edition record, else None."""
    if data is None or not isinstance(data.get("title"), str):
        return None
    works = data.get("works")
    key = clean.work_key(works[0].get("key")) if isinstance(works, list) and works and isinstance(works[0], dict) else None
    title = " ".join(data["title"].split())
    if not key or not title or len(title) > MAX_TITLE_CHARS:
        return None
    languages = data.get("languages")
    codes = {item.get("key") for item in languages if isinstance(item, dict)} if isinstance(languages, list) else set()
    if "/languages/eng" in codes:
        return key, title, True
    if not codes and title.isascii():
        return key, title, False
    return None


def folded(title: str) -> str:
    """A title without case, accents and punctuation: two titles that fold alike are the same words to search."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", title.casefold()) if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^\w]+", " ", plain).split())


def _german_edition(data: dict | None) -> tuple[str, str] | None:
    """Return (work key, title) for an edition marked German and nothing else, with the publisher's extras cut off, else None."""
    if data is None or not isinstance(data.get("title"), str) or not isinstance(data.get("languages"), list):
        return None
    if {item.get("key") for item in data["languages"] if isinstance(item, dict)} != {"/languages/ger"}:
        return None
    works = data.get("works")
    # An edition of two works or more is a collection: its title is no name for any one of them.
    key = clean.work_key(works[0].get("key")) if isinstance(works, list) and len(works) == 1 and isinstance(works[0], dict) else None
    title = " ".join(data["title"].split())
    while (shorter := _GERMAN_TAIL.sub("", title)) != title:
        title = shorter
    if not key or len(folded(title)) < 2 or len(title) > MAX_TITLE_CHARS or _GERMAN_DERIVATIVE.search(title):
        return None
    return key, title


class GermanCollector:
    """Up to MAX_PER_WORK German titles per work, most frequent first, without the ones that fold to the work's own title."""

    def __init__(self, work_titles: dict[str, str | None]):
        self.own = {key: folded(title) if title else None for key, title in work_titles.items()}
        self.found: dict[str, dict[str, dict]] = {}

    def add(self, data: dict | None) -> None:
        edition = _german_edition(data)
        if edition is None or edition[0] not in self.own:
            return
        key, title = edition
        same = folded(title)
        if same == self.own[key]:
            return
        entry = self.found.setdefault(key, {}).setdefault(same, {"title": title, "count": 0})
        entry["count"] += 1

    def rows(self):
        for key in sorted(self.found):
            for item in sorted(self.found[key].values(), key=lambda entry: -entry["count"])[:MAX_PER_WORK]:
                yield {"work": key, "title": item["title"], "language": "ger"}


class AliasCollector:
    """Accumulates alias candidates edition by edition, so one pass over the dump can feed several tools."""

    def __init__(self, work_titles: dict[str, str | None]):
        self.work_titles = work_titles  # requested work key -> its own lower-cased title, if known
        self.found: dict[str, dict[str, dict]] = {}

    def add(self, data: dict | None) -> None:
        edition = _edition(data)
        if edition is None or edition[0] not in self.work_titles:
            return
        key, title, english = edition
        lowered = title.lower()
        if lowered == self.work_titles[key]:
            return
        seen = self.found.setdefault(key, {})
        entry = seen.setdefault(lowered, {"title": title, "english": False, "count": 0})
        entry["count"] += 1
        entry["english"] = entry["english"] or english

    def rows(self):
        for key in sorted(self.found):
            # dicts keep first-seen order and sort is stable, so ties go to the earliest edition
            ranked = sorted(self.found[key].values(), key=lambda item: -item["count"])[:MAX_PER_WORK]
            for item in ranked:
                yield {"work": key, "title": item["title"], "language": "eng" if item["english"] else None}


def extract(editions_dump: Path, works_file: Path, language: str = "eng"):
    collector = (GermanCollector if language == "ger" else AliasCollector)(_read_works(works_file))
    with gzip.open(editions_dump, "rt", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            if language == "ger" and "/languages/ger" not in line:      # cheap: most of the 50 million lines stop here
                continue
            collector.add(parse_dump_line(line))
    yield from collector.rows()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--editions-dump", type=Path, required=True)
    parser.add_argument("--works-file", type=Path, required=True)
    parser.add_argument("--language", choices=LANGUAGES, default="eng", help="Which editions' titles to collect")
    parser.add_argument("--output", type=Path, help="JSONL file to write; defaults to standard output")
    args = parser.parse_args(argv)
    output = args.output.open("w", encoding="utf-8", newline="\n") if args.output else sys.stdout
    try:
        for row in extract(args.editions_dump, args.works_file, args.language):
            output.write(json.dumps(row, ensure_ascii=False) + "\n")
    finally:
        if args.output:
            output.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
