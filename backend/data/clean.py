"""Streaming Open Library dump reader and catalogue normalizers.

Run ``python -m data.load`` to import. Importing this module never fetches data.
The category map is curated to avoid filling Bookvane with raw subject noise.
"""
from __future__ import annotations

import re
import unicodedata
import requests  # Retained for callers that patch the shared requests client.

from data.sources import DumpRow, stream_dump
from data.taxonomy import (SUBJECT_ALIASES, CATEGORY_TYPES, MOOD_THEME_ALIASES, SUBJECT_MAP, MOOD_THEME_MAP, _subject_key, subject_map,
                           genres_for_subjects)


# Existing fifteen labels stay intact. Edit this map to expand the catalogue.


def _text(value: object, limit: int | None = None) -> str | None:
    if not isinstance(value, str):
        return None
    result = " ".join(unicodedata.normalize("NFKC", value).split())
    if not result or (limit is not None and len(result) > limit):
        return None
    return result


def work_key(value: object) -> str | None:
    if isinstance(value, str) and re.fullmatch(r"/works/OL[0-9]+W", value):
        return value
    return None


def author_key(value: object) -> str | None:
    if isinstance(value, dict):
        nested = value.get("author", value)
        value = nested.get("key") if isinstance(nested, dict) else None
    if isinstance(value, str) and re.fullmatch(r"(?:/authors/)?OL[0-9]+A", value):
        # Open Library's search gives "OL7422948A"; production stores "/authors/OL7422948A". Always the stored form.
        return value if value.startswith("/authors/") else "/authors/" + value
    return None


def year(value: object) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool):
        candidate = value
    elif isinstance(value, str):
        match = re.search(r"\b([1-9][0-9]{2,3}|20[0-9]{2})\b", value)
        candidate = int(match.group(1)) if match else None
    else:
        candidate = None
    return candidate if candidate is not None and 1 <= candidate <= 2100 else None


def _body(value: object) -> str | None:
    """Like `_text` but keeps line breaks (T58): whitespace inside a line is normalised, runs of blank lines become one."""
    if not isinstance(value, str):
        return None
    text = unicodedata.normalize("NFKC", value).replace("\r\n", "\n").replace("\r", "\n")
    result = re.sub(r"\n{3,}", "\n\n", "\n".join(" ".join(line.split()) for line in text.split("\n"))).strip()
    return result or None


def description(value: object) -> str | None:
    result = _body(value.get("value") if isinstance(value, dict) else value)
    # Outlier records are reported and omitted, never silently truncated.
    return result if result is None or len(result.encode("utf-8")) <= 262144 else None


def cover_url(cover_id: object) -> str | None:
    if isinstance(cover_id, int) and not isinstance(cover_id, bool) and cover_id > 0:
        return f"https://covers.openlibrary.org/b/id/{cover_id}-L.jpg"
    return None


def isbn13(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    digits = re.sub(r"[-\s]", "", value)
    if not re.fullmatch(r"(?:978|979)[0-9]{10}", digits):
        return None
    total = sum(int(digit) * (1 if index % 2 == 0 else 3) for index, digit in enumerate(digits[:12]))
    return digits if (10 - total % 10) % 10 == int(digits[12]) else None


def isbn10_to_13(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    digits = re.sub(r"[-\s]", "", value).upper()
    if not re.fullmatch(r"[0-9]{9}[0-9X]", digits):
        return None
    checksum = sum((10 - i) * int(char) for i, char in enumerate(digits[:9]))
    checksum += 10 if digits[9] == "X" else int(digits[9])
    if checksum % 11:
        return None
    stem = "978" + digits[:9]
    total = sum(int(char) * (1 if i % 2 == 0 else 3) for i, char in enumerate(stem))
    return stem + str((10 - total % 10) % 10)


def page_count(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= 20000 else None


def normalize_work(data: dict, mapped_subjects: dict[str, str] | None = None) -> dict | None:
    key = work_key(data.get("key"))
    title = _text(data.get("title"))
    if not key or not title:
        return None
    subjects = data.get("subjects")
    if not isinstance(subjects, list):
        subjects = []
    # One genre list for every entry point (data.taxonomy): one exact alias or two partial hits per genre.
    categories = genres_for_subjects(subjects, mapped_subjects)
    if not categories:
        return None
    tags = {(name, CATEGORY_TYPES[name]) for name in categories}
    tags.update(MOOD_THEME_MAP[subject_key] for item in subjects if isinstance(item, str)
                if (subject_key := _subject_key(item)) in MOOD_THEME_MAP)
    authors = data.get("authors")
    if not isinstance(authors, list):
        authors = []
    author_keys = list(dict.fromkeys(filter(None, (author_key(item) for item in authors))))
    if not author_keys:
        return None
    covers = data.get("covers")
    if not isinstance(covers, list):
        covers = []
    cover = next((valid for item in covers if (valid := cover_url(item))), None)
    description_value = description(data.get("description"))
    year_value = year(data.get("first_publish_year")) or year(data.get("first_publish_date"))
    return {
        "source_id": key,
        "title": title,
        "description": description_value,
        "published_year": year_value,
        "cover_image_url": cover,
        "author_keys": author_keys,
        "tags": [{"name": name, "type": tag_type} for name, tag_type in sorted(tags)],
        "categories": categories,
        "quality": sum(bool(value) for value in (description_value, cover, year_value)),
    }


BIO_LIMIT = 600
_BIO_TRAILER = re.compile(r"(?m)^\s*(?:-{3,}|\*{3,}|_{3,}|={3,})\s*$|\(?\s*\[?source\]?\s*[:\]]", re.I)
_BIO_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_BIO_SENTENCE_END = re.compile(r"[.!?][\"')\]]*(?=\s|$)")


def author_bio(value: object) -> str | None:
    """A short plain-text bio from an Open Library author record: a string or {"value": ...}. Markdown and links are stripped,
    text after a rule or a "Source:" credit is dropped, whitespace is collapsed, and a longer text is cut at the last sentence
    end within 600 characters. None when nothing usable is left (a first sentence longer than 600 is not cut mid-sentence)."""
    raw = value.get("value") if isinstance(value, dict) else value
    if not isinstance(raw, str):
        return None
    text = chr(10).join(unicodedata.normalize("NFKC", raw).splitlines())
    cut = _BIO_TRAILER.search(text)
    if cut:
        text = text[:cut.start()]
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", text)  # [label](url) -> label
    text = re.sub(r"\[([^\]]*)\]\[[^\]]*\]", r"\1", text)  # [label][ref] -> label
    text = re.sub(r"(?m)^\s*\[[^\]]+\]:\s*\S+.*$", " ", text)         # reference definitions
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"https?://\S+|www\.\S+", " ", text)
    text = re.sub(r"(?m)^\s{0,3}(?:#{1,6}|>|[-*+])\s+", "", text)
    text = re.sub(r"(\*{1,3})(?=\S)(.+?)(?<=\S)\1", r"\2", text)
    text = re.sub(r"(?<!\w)(_{1,3})(?=\S)(.+?)(?<=\S)\1(?!\w)", r"\2", text)
    text = text.replace("*", "").replace("`", "")
    text = " ".join(text.split())
    if not text or _BIO_EMAIL.search(text):
        return None
    if len(text) <= BIO_LIMIT:
        return text
    ends = [m.end() for m in _BIO_SENTENCE_END.finditer(text[:BIO_LIMIT])]
    return text[:ends[-1]].strip() if ends else None


def author_photo(value: object) -> int | None:
    """The first positive photo id; Open Library uses -1 for a removed photo."""
    if not isinstance(value, list):
        return None
    return next((item for item in value if isinstance(item, int) and not isinstance(item, bool) and 0 < item <= 2_147_483_647), None)


def normalize_author(data: dict) -> dict | None:
    key = author_key(data.get("key"))
    name = _text(data.get("name"), 225)
    if not (key and name):
        return None
    return {"source_id": key, "name": name, "bio": author_bio(data.get("bio")), "photo_id": author_photo(data.get("photos"))}


def normalize_edition(data: dict) -> list[dict]:
    key = data.get("key")
    if not isinstance(key, str) or not re.fullmatch(r"/books/OL[0-9]+M", key):
        return []
    raw_isbns = data.get("isbn_13")
    if not isinstance(raw_isbns, list):
        raw_isbns = []
    isbns = {valid: False for item in raw_isbns if (valid := isbn13(item))}
    raw_isbn10 = data.get("isbn_10")
    if isinstance(raw_isbn10, list):
        for item in raw_isbn10:
            valid = isbn10_to_13(item)
            if valid and valid not in isbns:
                isbns[valid] = True
    pages = page_count(data.get("number_of_pages"))
    languages = data.get("languages")
    if not isinstance(languages, list):
        languages = []
    language_keys = sorted({item["key"] for item in languages
                            if isinstance(item, dict) and isinstance(item.get("key"), str)
                            and item["key"].startswith("/languages/")})
    english = "/languages/eng" in language_keys
    if not isbns and not pages:
        return []
    # English takes priority; completeness and stable key break the rest.
    rank = 100 * english + 10 * bool(isbns) + 5 * bool(pages)
    publishers = data.get("publishers")
    publisher_names = list(dict.fromkeys(filter(None, (_text(item, 225) for item in publishers)))) if isinstance(publishers, list) else []
    covers = data.get("covers")
    edition_cover = next((url for item in covers if (url := cover_url(item))), None) if isinstance(covers, list) else None
    works = data.get("works")
    if not isinstance(works, list):
        works = []
    result = []
    for item in works:
        source_id = work_key(item.get("key")) if isinstance(item, dict) else None
        if source_id:
            result.append({"source_id": source_id, "edition_key": key,
                           "quality": rank, "isbns": [
                               {"isbn13": isbn, "derived_from_isbn10": derived}
                               for isbn, derived in sorted(isbns.items())
                           ], "page_count": pages, "languages": language_keys,
                           "publication_date": _text(data.get("publish_date"), 100),
                           "publishers": publisher_names[:20],
                           "physical_format": _text(data.get("physical_format"), 100),
                           "cover_image_url": edition_cover})
    return result


def normalize_redirect(data: dict) -> tuple[str, str] | None:
    old, new = work_key(data.get("key")), work_key(data.get("location"))
    return (old, new) if old and new and old != new else None


def normalize_delete(data: dict) -> str | None:
    return work_key(data.get("key"))
