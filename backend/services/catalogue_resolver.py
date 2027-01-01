"""Find the catalogue book for an ISBN or a title and author: our own database first, then the Open Library API.

Only Open Library data (CC0) comes back as a candidate work. Nothing here writes to the database.
"""
from __future__ import annotations

import re
import threading
import time
import unicodedata
from dataclasses import dataclass

import requests
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from data import book_rules, clean
from database import settings
from models import Author, Book, CatalogueSourceAlias, Edition, EditionISBN, book_authors

OPEN_LIBRARY = "https://openlibrary.org"
TIMEOUT = 4
MAX_PER_SECOND = 3
MAX_CANDIDATES = 5
WORK_KEY = re.compile(r"^/works/OL[1-9][0-9]*W$")


class OpenLibraryUnavailable(Exception):
    """Open Library did not answer (timeout, 429 or 5xx): try the book again later."""


class _TokenBucket:
    def __init__(self, per_second: float):
        self.interval = 1.0 / per_second
        self.next_at = 0.0
        self.lock = threading.Lock()

    def take(self) -> None:
        with self.lock:
            now = time.monotonic()
            wait = max(0.0, self.next_at - now)
            self.next_at = max(now, self.next_at) + self.interval
        if wait:
            time.sleep(wait)


bucket = _TokenBucket(MAX_PER_SECOND)


def ol_get(path: str, params: dict | None = None, timeout: float | None = None) -> dict | None:
    """One polite Open Library GET: a Bookvane User-Agent, at most 3 requests a second across the process."""
    bucket.take()
    try:
        response = requests.get(OPEN_LIBRARY + path, params=params, timeout=timeout or TIMEOUT,
                                headers={"User-Agent": settings.catalogue_user_agent})
    except requests.RequestException as exc:
        raise OpenLibraryUnavailable(type(exc).__name__) from None
    if response.status_code == 429 or response.status_code >= 500:
        raise OpenLibraryUnavailable(str(response.status_code))
    if response.status_code != 200:
        return None
    try:
        data = response.json()
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


@dataclass
class Resolution:
    book_id: int | None = None
    work: dict | None = None
    ol_description: str | None = None
    confidence: str = "none"  # "isbn" | "title_author" | "none"


# A reader's "Orphan X- Hellbent": a series name glued to a dash, then a space, then the real title.
_SERIES_PREFIX = re.compile(r"^[^-]*?\S-\s+(?=\S)")


def norm_title(value: str) -> str:
    """Title for matching: series prefix, subtitle, series suffix and punctuation ignored."""
    text = _SERIES_PREFIX.sub("", unicodedata.normalize("NFKC", value or "").casefold())
    text = re.split(r"\s*[:(\[]|\s+-\s+|\s+--\s+", text)[0]
    return " ".join(re.findall(r"[^\W_]+", text))


def surname(value: str) -> str:
    text = unicodedata.normalize("NFKC", value or "").casefold()
    if "," in text:
        text = text.split(",", 1)[0]
    tokens = re.findall(r"[^\W_]+", text)
    return tokens[-1] if tokens else ""


def author_names_match(wanted: str, names: list[str]) -> bool:
    last = surname(wanted)
    return bool(last) and last in {surname(name) for name in names}


# --- our own database ----------------------------------------------------------------------------------------------

def book_for_work_key(db: Session, key: str) -> int | None:
    canonical = db.scalar(select(CatalogueSourceAlias.canonical_source_id).where(CatalogueSourceAlias.old_source_id == key))
    return db.scalar(select(Book.id).where(Book.source_id == (canonical or key)))


def book_for_isbn(db: Session, isbn: str) -> int | None:
    found = db.scalar(select(Book.id).where(Book.isbn13 == isbn).order_by(Book.id).limit(1))
    if found:
        return found
    return db.scalar(select(Edition.book_id).join(EditionISBN, EditionISBN.edition_id == Edition.id)
                     .where(EditionISBN.isbn13 == isbn).order_by(Edition.book_id).limit(1))


def edition_for_isbn(db: Session, isbn: str) -> tuple[int, int | None] | None:
    """(book_id, edition_id) for an ISBN-13 in our own catalogue, or None. An edition that carries the ISBN wins (the lowest
    edition id, as library_imports/matching ranks them); then a book whose own isbn13 it is (with its preferred edition)."""
    row = db.execute(select(Edition.book_id, Edition.id).join(EditionISBN, EditionISBN.edition_id == Edition.id)
                     .where(EditionISBN.isbn13 == isbn).order_by(Edition.id).limit(1)).first()
    if row:
        return row.book_id, row.id
    row = db.execute(select(Book.id, Book.preferred_edition_id).where(Book.isbn13 == isbn).order_by(Book.id).limit(1)).first()
    return (row.id, row.preferred_edition_id) if row else None


def books_for_title(db: Session, title: str, author: str) -> list[int]:
    key = func.lower(func.regexp_replace(func.btrim(Book.title), r"\s+", " ", "g"))
    rows = db.execute(select(Book.id, Author.name).join(book_authors, book_authors.c.book_id == Book.id)
                      .join(Author, Author.id == book_authors.c.author_id)
                      .where(key == " ".join(title.split()).lower())).all()
    return sorted({book_id for book_id, name in rows if surname(name) == surname(author)})


def book_for_title_and_author_name(db: Session, title: str, author_names: list[str]) -> int | None:
    """A held book with this title key and an author of the same normalised name (case, punctuation and spacing ignored), the
    most popular first: how a second Open Library work for a book we already hold is recognised."""
    from services.search import author_name_key
    wanted = {key for name in author_names if (key := " ".join(re.findall(r"[^\W_]+", (name or "").casefold())))}
    if not wanted or not title:
        return None
    return db.scalar(select(Book.id).join(book_authors, book_authors.c.book_id == Book.id).join(Author, Author.id == book_authors.c.author_id)
                     .where(Book.title_key == func.bookvane_search_key(title), author_name_key(Author).in_(wanted))
                     .order_by(Book.popularity.desc().nulls_last(), Book.id).limit(1))


def _from_neon(db: Session, isbn, title, author) -> Resolution | None:
    if isbn and (book_id := book_for_isbn(db, isbn)):
        return Resolution(book_id=book_id, confidence="isbn")
    if title and author:
        found = books_for_title(db, title, author)
        if len(found) == 1:
            return Resolution(book_id=found[0], confidence="title_author")
    return None


# --- Open Library -------------------------------------------------------------------------------------------------

def _work_description(work_json: dict | None) -> str | None:
    return clean.description(work_json.get("description")) if work_json else None


def _author_names(work_json: dict) -> tuple[list[str], list[str]]:
    names, keys = [], []
    for item in work_json.get("authors") or []:
        key = clean.author_key(item)
        if not key:
            continue
        data = ol_get(f"{key}.json")
        name = clean._text(data.get("name"), 225) if data else None
        if name:
            names.append(name)
            keys.append(key)
    return names, keys


def _by_isbn(db: Session, isbn: str, title, author) -> Resolution:
    edition = ol_get(f"/isbn/{isbn}.json")
    works = (edition or {}).get("works") or []
    key = clean.work_key(works[0].get("key")) if works and isinstance(works[0], dict) else None
    if not key:
        return Resolution()
    if book_id := book_for_work_key(db, key):
        return Resolution(book_id=book_id, confidence="isbn")
    work_json = ol_get(f"{key}.json")
    if not work_json:
        return Resolution()
    names, author_keys = _author_names(work_json)
    isbns = [valid for value in (edition.get("isbn_13") or []) if (valid := clean.isbn13(value))]
    isbns += [valid for value in (edition.get("isbn_10") or []) if (valid := clean.isbn10_to_13(value))]
    covers = work_json.get("covers") or edition.get("covers") or []
    title = clean._text(work_json.get("title"))
    # One search serves the typical length and edition years (one edition never decides them), the cover and the description.
    docs = _search_docs(title, names[0]) if title and names else []
    doc = next((item for item in docs if item["key"] == key), None)
    work = {"source_id": key, "title": clean._text(work_json.get("title")), "authors": names, "author_keys": author_keys,
            "description": _work_description(work_json),
            "cover_image_url": next((url for item in covers if (url := clean.cover_url(item))), None),
            "published_year": book_rules.new_book_year(work_json, [_scanned(edition)], doc),
            "page_count": _rule_pages(work_json, [_scanned(edition)], doc),
            "_fallback_year": book_rules.fallback_year(work_json, [_scanned(edition)], doc),
            "_fallback_pages": book_rules.fallback_pages([edition], doc),
            "isbns": list(dict.fromkeys([isbn, *isbns])), "edition_key": clean._text(edition.get("key")),
            "subjects": [s for s in (doc or work_json).get("subject" if doc else "subjects") or [] if isinstance(s, str)][:100]}
    if work["title"] and names:
        _fill_from_docs(work, docs, first=key)
        if not work["description"]:
            work["description"] = _description_from_siblings(work["title"], names[0], skip=key, docs=docs)
    _fall_back(work)
    return Resolution(work=settle_names(work), ol_description=work["description"], confidence="isbn")


def _scanned(edition: dict) -> dict:
    """The edition the reader scanned, for the rulebook: assumed English when it names no language (the catalogue is English-first;
    the work's typical length from the search document wins whenever we have it)."""
    return edition if edition.get("languages") else {**edition, "languages": [{"key": "/languages/eng"}]}


def _rule_pages(work_json: dict | None, editions: list | None, doc: dict | None) -> int | None:
    """The work's typical page count through the rulebook, or None when it is not trusted."""
    fact = book_rules.work_pages(work_json, editions, doc)
    return fact.value if fact.trusted else None


def _fall_back(work: dict) -> None:
    """A reader's book is never refused because the rulebook is unsure. A year or page count the rules could not trust falls back to
    Open Library's own value (the scanned edition's, else the work's search result), and `review_facts` names the fields, so the gate
    logs them for the clean-up and the weekly audit. Values the rules trusted are kept as they are."""
    review = []
    for field, fallback in (("published_year", "_fallback_year"), ("page_count", "_fallback_pages")):
        value = work.pop(fallback, None)
        if work.get(field) is None and value is not None:
            work[field] = value
            review.append(field)
    if review:
        work["review_facts"] = review


def _fill_from_docs(work: dict, docs: list[dict], first: str | None = None) -> None:
    """Fill a missing page count, cover or year from the matching search results: the work's own result first, then
    its sibling works (same title and author). Open Library often records pages on only one of several works."""
    for doc in sorted(docs, key=lambda item: item["key"] != first):
        work["page_count"] = work["page_count"] or _rule_pages(None, None, doc)
        work["cover_image_url"] = work["cover_image_url"] or clean.cover_url(doc.get("cover_i"))
        work["published_year"] = work["published_year"] or book_rules.new_book_year(None, None, doc)


def search_title(value: str) -> str:
    """The title as Open Library knows it: the part before a series or subtitle suffix, original casing kept.
    Goodreads writes "Death on the Nile (Hercule Poirot, #18)"; searching that whole string finds nothing."""
    head = re.split(r"\s*[:(\[]|\s+-\s+|\s+--\s+", _SERIES_PREFIX.sub("", value or ""))[0].strip()
    return head or (value or "").strip()


def _search_docs(title: str, author: str) -> list[dict]:
    # Open Library spells one author several ways ("Greg Hurwitz", "Gregg Andrew Hurwitz"); the surname finds them all and
    # author_names_match below still decides which results count.
    data = ol_get("/search.json", {"title": search_title(title), "author": surname(author) or author, "limit": 10,
                                   "fields": "key,title,author_name,author_key,first_publish_year,cover_i,"
                                             "number_of_pages_median,isbn,subject,publish_year,edition_count,language"})
    wanted = norm_title(title)
    return [doc for doc in (data or {}).get("docs", [])
            if isinstance(doc, dict) and clean.work_key(doc.get("key")) and norm_title(doc.get("title") or "") == wanted
            and author_names_match(author, doc.get("author_name") or [])][:MAX_CANDIDATES]


def _description_from_siblings(title: str, author: str, skip: str | None = None, docs: list | None = None) -> str | None:
    """Open Library often keeps the description on only one of several works for the same book."""
    for doc in _search_docs(title, author) if docs is None else docs:
        if doc["key"] == skip:
            continue
        if text := _work_description(ol_get(f"{doc['key']}.json")):
            return text
    return None


def _by_search(db: Session, title: str, author: str) -> Resolution:
    docs = _search_docs(title, author)
    if not docs:
        return Resolution()
    for doc in docs:
        if book_id := book_for_work_key(db, doc["key"]):
            return Resolution(book_id=book_id, confidence="title_author")
    best = docs[0]
    description = None
    for doc in docs:  # every candidate work is checked: take the first description found
        description = _work_description(ol_get(f"{doc['key']}.json"))
        if description:
            break
    isbns = [valid for value in (best.get("isbn") or [])[:40] if (valid := clean.isbn13(value))][:5]
    work = {"source_id": best["key"], "title": clean._text(best.get("title")),
            "authors": [name for name in best.get("author_name") or [] if isinstance(name, str)],
            "author_keys": [key for k in best.get("author_key") or [] if (key := clean.author_key(k))],
            "description": description, "cover_image_url": clean.cover_url(best.get("cover_i")),
            "published_year": book_rules.new_book_year(None, None, best),
            "page_count": _rule_pages(None, None, best), "isbns": isbns, "edition_key": None,
            "_fallback_year": book_rules.fallback_year(None, None, best),
            "_fallback_pages": book_rules.fallback_pages(None, best),
            "subjects": [s for s in best.get("subject") or [] if isinstance(s, str)][:100],
            "languages": [v for v in best.get("language") or [] if isinstance(v, str)]}
    _fill_from_docs(work, docs, first=best["key"])
    _fall_back(work)
    return Resolution(work=settle_names(work), ol_description=description, confidence="title_author")


# The search fields that name an English edition of each work (ask for these with `language:eng` in the query).
EDITION_FIELDS = "editions,editions.key,editions.title,editions.language,editions.isbn,editions.number_of_pages"
EDITION_KEY = re.compile(r"^/books/OL[0-9]+M$")


def english_edition(doc: dict) -> dict | None:
    """The English edition a search result offers, preferring one with an ISBN-13 and then one with a page count:
    {"key", "title", "isbns", "page_count"}. None when the result lists no English edition."""
    best = None
    for edition in ((doc.get("editions") or {}).get("docs") or []) if isinstance(doc.get("editions"), dict) else []:
        if not isinstance(edition, dict) or not EDITION_KEY.match(edition.get("key") or ""):
            continue
        if "eng" not in (edition.get("language") or []):
            continue
        values = [v for v in edition.get("isbn") or [] if isinstance(v, str)]
        isbns = list(dict.fromkeys([valid for v in values if (valid := clean.isbn13(v))]
                                   + [valid for v in values if (valid := clean.isbn10_to_13(v))]))[:5]
        found = {"key": edition["key"], "title": clean._text(edition.get("title")), "isbns": isbns,
                 "page_count": clean.page_count(edition.get("number_of_pages"))}
        if best is None or (bool(isbns), bool(found["page_count"])) > (bool(best["isbns"]), bool(best["page_count"])):
            best = found
    return best


def work_from_doc(doc: dict, record: dict | None) -> dict:
    """The work a search result describes, with the work record's description when we have it.

    When the result lists an English edition, that edition supplies the title, ISBNs and edition key (so the book can be found
    by barcode and is English-first); `english` is True. With no editions in the result nothing is claimed (`english` is None)
    unless its language list says there is no English edition at all (False)."""
    from data.popularity import popularity_score
    isbns = [valid for value in (doc.get("isbn") or [])[:40] if (valid := clean.isbn13(value))][:5]
    edition = english_edition(doc)
    languages = [v for v in doc.get("language") or [] if isinstance(v, str)]
    english = True if edition else (None if not languages else "eng" in languages)

    def count(value):
        return value if isinstance(value, int) and not isinstance(value, bool) else 0

    work = {"source_id": doc["key"], "title": clean._text(doc.get("title")),
            "authors": [name for name in doc.get("author_name") or [] if isinstance(name, str)],
            "author_keys": [key for k in doc.get("author_key") or [] if (key := clean.author_key(k))],
            "description": _work_description(record), "cover_image_url": clean.cover_url(doc.get("cover_i")),
            "published_year": book_rules.new_book_year(None, None, doc),
            "page_count": _rule_pages(None, None, doc),
            "_fallback_year": book_rules.fallback_year(None, None, doc),
            "_fallback_pages": (edition or {}).get("page_count") or book_rules.fallback_pages(None, doc),
            "isbns": edition["isbns"] if edition else isbns, "edition_key": edition["key"] if edition else None,
            "english": english, "edition_titles": [edition["title"]] if edition and edition["title"] else [],
            "edition_languages": ["eng"] if edition else [], "languages": languages,
            "subjects": [s for s in doc.get("subject") or [] if isinstance(s, str)][:100],
            "popularity": round(popularity_score(count(doc.get("readinglog_count")), count(doc.get("ratings_count"))), 4)}
    _fall_back(work)
    if book_rules.stray_suspect(count(doc.get("first_publish_year")), doc):
        work["_dates"] = doc                                # `settle_names` looks at the editions before that date is believed
    return work


def search_doc(key: str, timeout: float | None = None) -> dict | None:
    data = ol_get("/search.json", {"q": f"key:{key}", "limit": 1, "fields":
                                   "key,title,author_name,author_key,first_publish_year,cover_i,number_of_pages_median,"
                                   "isbn,subject,readinglog_count,ratings_count,publish_year,edition_count,language"},
                  **({"timeout": timeout} if timeout else {}))
    return next((doc for doc in (data or {}).get("docs", []) if isinstance(doc, dict) and doc.get("key") == key), None)


def work_by_key(db: Session, key: str, timeout: float | None = None, doc: dict | None = None) -> dict | None:
    """One work by its Open Library key. With the search result already in hand (the combined search keeps them) this is a
    single request for the description; without it, one search first. None when Open Library does not know the work.
    The description is optional: if its request fails the book is still stored and Google fills the text live."""
    doc = doc or search_doc(key, timeout)
    if doc is None:
        return None
    try:
        record = doc.pop("_record", None) or ol_get(f"{key}.json", timeout=timeout)         # a bulk import reads the records ahead
    except OpenLibraryUnavailable:
        record = None
    return settle_names(work_from_doc(doc, record), timeout)


def settle_names(work: dict, timeout: float | None = None) -> dict:
    """The title and authors English readers know, decided by the rulebook on the work's own editions. A search result names whichever
    English edition comes first ("Prentice Hall Library" for Charlie and the Chocolate Factory), and a work record lists translators beside
    the author. One extra request, only for a work whose names are in doubt: titles that differ, a title in another language, two or more
    authors. When the editions cannot be read, an English work title beats one edition's."""
    from services.alias_display import looks_non_english
    title, offered = work.get("title") or "", next(iter(work.get("edition_titles") or []), None)
    differs = bool(offered) and book_rules._article_free(offered) != book_rules._article_free(title)
    keys, names = work.get("author_keys") or [], work.get("authors") or []
    paired = len(keys) == len(names) > 1
    dates = work.pop("_dates", None)                                # set by `work_from_doc` when the first date looks like a stray one
    if not (differs or paired or dates or looks_non_english(title)):
        return work
    try:
        editions = (ol_get(f"{work['source_id']}/editions.json", {"limit": 100}, timeout=timeout) or {}).get("entries") or []
    except OpenLibraryUnavailable:
        editions = []
    if differs or looks_non_english(title):
        if better := book_rules.title_correction(title, editions, title)[0]:
            work["edition_titles"] = [better]
        elif not looks_non_english(title):
            work["edition_titles"] = []                             # the gate then keeps the work's own title
    if dates and editions:
        work["published_year"] = book_rules.new_book_year(None, editions, dates) or work.get("published_year")
    if paired:
        links = [{"key": key, "name": name} for key, name in zip(keys, names)]
        kept = book_rules.uncredited_authors(editions, {"author_key": keys, "subject": work.get("subjects")}, links).keep
        work["author_keys"], work["authors"] = [a["key"] for a in kept], [a["name"] for a in kept]
    return work


def _google_tier(db: Session, title: str, author: str) -> Resolution:
    """Tier 4: Google Books may know the ISBN; only that ISBN is used, and Open Library supplies the book."""
    from services import google_books
    isbn = google_books.isbn_for(title, author)
    if not isbn:
        return Resolution()
    if book_id := book_for_isbn(db, isbn):
        return Resolution(book_id=book_id, confidence="isbn")
    return _by_isbn(db, isbn, title, author)


def _by_google_title(db: Session, isbn: str) -> Resolution:
    """A barcode Open Library does not know (often a new or foreign edition). Google Books may name the book; that name is only used
    to find the same title and author in our catalogue, then in Open Library, which supplies everything we keep."""
    from services import google_books
    named = google_books.title_for(isbn)
    if not named:
        return Resolution()
    return _from_neon(db, None, *named) or _by_search(db, *named)


def resolve(db: Session, isbn: str | None = None, title: str | None = None, author: str | None = None) -> Resolution:
    """Neon first, then Open Library. An ISBN match is sure; title + author needs the same title and author surname."""
    isbn = clean.isbn13(isbn) if isbn else None
    if found := _from_neon(db, isbn, title, author):
        return found
    if isbn:
        found = _by_isbn(db, isbn, title, author)
        if found.book_id is None and found.work is None and title and author:
            found = _by_search(db, title, author)  # Open Library often does not know this particular edition
            if found.book_id is None and found.work is None:
                return _google_tier(db, title, author)
        elif found.book_id is None and found.work is None:
            return _by_google_title(db, isbn)
        return found
    if title and author:
        found = _by_search(db, title, author)
        if found.book_id is None and found.work is None:
            return _google_tier(db, title, author)
        return found
    return Resolution()
