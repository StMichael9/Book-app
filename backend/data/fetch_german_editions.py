"""Ask Open Library's search which of our books have a German edition, and under what title. Reads and writes files only.

python -m data.fetch_german_editions --works-file works.txt --output german-editions.txt.gz

The output has the lines of an Open Library editions dump, so the next step is the same as for a dump, without its 12 GB:

python -m data.extract_title_aliases --language ger --editions-dump german-editions.txt.gz --works-file works.txt --output aliases.jsonl

One request for every 25 books, one at a time with a pause between (100 books at once made the service answer "busy"). Put the books
that matter most first. Run again with the same --output, it carries on where it stopped.
"""
from __future__ import annotations

import argparse
import gzip
import json
import time
from pathlib import Path

import requests

from data import clean

SEARCH_URL = "https://openlibrary.org/search.json"
PER_REQUEST = 25
PAUSE = 2.0
TRIES = 4


def work_keys(path: Path) -> list[str]:
    keys = (clean.work_key(line.partition("\t")[0].strip()) for line in path.read_text(encoding="utf-8").splitlines())
    return list(dict.fromkeys(key for key in keys if key))


def ask(session: requests.Session, keys: list[str], pause: float = PAUSE) -> list[dict]:
    """The German edition Open Library puts first for each of these works that has one, as editions-dump records."""
    params = {"q": f"key:({' OR '.join(keys)}) AND language:ger", "lang": "de", "limit": len(keys),
              "fields": "key,editions,editions.key,editions.title,editions.language"}
    for attempt in range(TRIES):
        try:
            answer = session.get(SEARCH_URL, params=params, timeout=60)
            answer.raise_for_status()
            docs = answer.json()["docs"]
            break
        except (requests.RequestException, ValueError, KeyError):
            if attempt == TRIES - 1:
                raise
            time.sleep(pause * 15 * 2 ** attempt)        # busy: half a minute, a minute, two
    asked = set(keys)
    return [{"key": edition.get("key"), "title": edition["title"], "works": [{"key": doc["key"]}],
             "languages": [{"key": f"/languages/{code}"} for code in edition.get("language") or []]}
            for doc in docs if doc.get("key") in asked
            for edition in (doc.get("editions") or {}).get("docs", []) if edition.get("title")]


def fetch(works_file: Path, output: Path, session: requests.Session, pause: float = PAUSE) -> int:
    """Appends to `output`; `output`.done holds how many books have been asked about. Returns how many editions were added."""
    keys, mark, added = work_keys(works_file), output.with_name(output.name + ".done"), 0
    start = int(mark.read_text()) if mark.exists() else 0
    for at in range(start, len(keys), PER_REQUEST):
        records = ask(session, keys[at:at + PER_REQUEST], pause)
        with gzip.open(output, "at", encoding="utf-8", newline="\n") as handle:
            for record in records:
                handle.write(f"/type/edition\t{record['key']}\t\t\t{json.dumps(record, ensure_ascii=False)}\n")
        mark.write_text(str(at + PER_REQUEST))
        added += len(records)
        time.sleep(pause)
    return added


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--works-file", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    with requests.Session() as session:
        session.headers["User-Agent"] = "catalogue-title-check/1.0"
        print(f"German editions added: {fetch(args.works_file, args.output, session)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
