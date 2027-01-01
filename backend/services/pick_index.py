"""The catalogue facts Discover and "For you" choose from, held in memory: no titles, no covers, nothing about any reader.

Choosing books in SQL read thousands of database pages. Right after the database woke, none of them were in its memory and the answer
took 7 to 8 seconds. The facts a choice needs (popularity, year, length, tags, authors) are a few MB for the whole catalogue, so they
are read once and every choice is made here. Only the books that are shown are then looked up by id.

The index is built when the server starts. A request that arrives first waits for it. After MAX_AGE it is rebuilt in the background,
and only because a reader is there: no timer ever wakes the database. If a rebuild fails the old index stays in use.
"""
from __future__ import annotations

import logging
import threading
import time
from array import array
from dataclasses import dataclass, field

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from data.taxonomy import GENRE_KEYS
from models import Book, Tag, TagType, book_authors, book_tags
from services.search import DERIVATIVE_TITLE, classic_floor

MAX_AGE = 24 * 3600
RETRY_AFTER = 10 * 60      # a failed background rebuild is not tried again sooner than this
BATCH = 5000

log = logging.getLogger("bookvane.picks")


@dataclass
class PickIndex:
    """Parallel lists in popularity order (most popular first, then the lower id): a book is its position in them."""
    ids: array = field(default_factory=lambda: array("i"))
    popularity: array = field(default_factory=lambda: array("d"))     # -1 when unknown
    years: array = field(default_factory=lambda: array("i"))          # -1 when unknown
    pages: array = field(default_factory=lambda: array("i"))          # -1 when unknown
    shown: bytearray = field(default_factory=bytearray)               # 0 for a summary or workbook, or a poorer copy of another book
    tags: list[tuple[int, ...]] = field(default_factory=list)
    authors: list[tuple[int, ...]] = field(default_factory=list)
    by_tag: dict[int, array] = field(default_factory=dict)            # tag id -> positions, most popular first
    by_author: dict[int, array] = field(default_factory=dict)
    genres: dict[int, str] = field(default_factory=dict)              # genre tag id -> key
    floor: float | None = None                                        # the popularity an older book needs to be shown
    built: float = 0.0

    def __len__(self) -> int:
        return len(self.ids)


# The same rule as search.not_a_poorer_copy (a listed copy with the same title key, a shared author by normalised name and a higher
# rank), asked once for the whole catalogue: only books whose title key appears twice are compared.
_POORER_COPIES = text("""
WITH twice AS (
  SELECT title_key FROM books WHERE is_listed AND title_key IS NOT NULL GROUP BY title_key HAVING count(*) > 1
), copy AS (
  SELECT b.id, b.title_key,
         ARRAY(SELECT btrim(regexp_replace(lower(a.name), '[^[:alnum:]]+', ' ', 'g'))
                 FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = b.id) AS names,
         coalesce(b.popularity, -1) AS p, CASE WHEN b.is_complete THEN 1 ELSE 0 END AS c, coalesce(b.quality_score, -1) AS q
    FROM books b JOIN twice USING (title_key) WHERE b.is_listed
)
SELECT DISTINCT x.id FROM copy x JOIN copy y ON y.title_key = x.title_key AND y.id <> x.id
   AND array_remove(y.names, '') && array_remove(x.names, '') AND (y.p, y.c, y.q, -y.id) > (x.p, x.c, x.q, -x.id)
""")


def build(db: Session) -> PickIndex:
    """Reads the eligible books (listed, complete, with an author) and their tags and authors."""
    index = PickIndex(floor=db.scalar(select(classic_floor())))
    hidden = {row[0] for row in db.execute(_POORER_COPIES)}
    hidden |= set(db.scalars(select(Book.id).where(Book.is_listed.is_(True), func.lower(Book.title).op("~")(DERIVATIVE_TITLE))))
    streamed = {"yield_per": BATCH}
    authors: dict[int, list[int]] = {}
    for book_id, author_id in db.execute(select(book_authors.c.book_id, book_authors.c.author_id), execution_options=streamed):
        authors.setdefault(book_id, []).append(author_id)
    at: dict[int, int] = {}
    same: dict[tuple, tuple] = {}                  # most books share their tags with others: one tuple for all of them
    rows = db.execute(select(Book.id, Book.popularity, Book.published_year, Book.page_count)
                      .where(Book.is_listed.is_(True), Book.is_complete.is_(True))
                      .order_by(Book.popularity.desc().nulls_last(), Book.id), execution_options=streamed)
    for book_id, popularity, year, pages in rows:
        people = authors.pop(book_id, None)
        if people is None:
            continue
        at[book_id] = position = len(index.ids)
        index.ids.append(book_id)
        index.popularity.append(-1.0 if popularity is None else popularity)
        index.years.append(-1 if year is None else year)
        index.pages.append(-1 if pages is None else pages)
        index.shown.append(0 if book_id in hidden else 1)
        people = tuple(sorted(people))
        index.authors.append(same.setdefault(people, people))
        for author_id in people:
            index.by_author.setdefault(author_id, array("i")).append(position)
    found: list[list[int] | None] = [None] * len(index.ids)
    for book_id, tag_id in db.execute(select(book_tags.c.book_id, book_tags.c.tag_id), execution_options=streamed):
        position = at.get(book_id)
        if position is not None:
            if found[position] is None:
                found[position] = []
            found[position].append(tag_id)
    for position, tag_ids in enumerate(found):
        key = tuple(sorted(tag_ids)) if tag_ids else ()
        index.tags.append(same.setdefault(key, key))
        for tag_id in key:
            index.by_tag.setdefault(tag_id, array("i")).append(position)
    index.genres = {tag_id: name for tag_id, name in db.execute(
        select(Tag.id, Tag.name).where(Tag.type == TagType.genre, Tag.name.in_(GENRE_KEYS)))}
    index.built = time.monotonic()
    return index


_building = threading.Lock()
_current: PickIndex | None = None
_refreshing = False
_retry_at = 0.0


def current(db: Session) -> PickIndex:
    """The index to choose from. The first caller builds it (others wait for that one build); an old one is used while it is replaced."""
    global _current
    found = _current
    if found is None:
        with _building:
            if _current is None:
                _current = build(db)
            return _current
    if time.monotonic() - found.built > MAX_AGE:
        refresh_in_background()
    return found


def refresh_in_background() -> None:
    """Builds a new index on its own session, one at a time. Never raises; the index in use stays until the new one is ready."""
    global _refreshing
    if _refreshing or time.monotonic() < _retry_at:
        return
    _refreshing = True
    threading.Thread(target=_rebuild, name="pick-index", daemon=True).start()


def _rebuild() -> None:
    global _current, _refreshing, _retry_at
    from database import SessionLocal
    started = time.monotonic()
    try:
        with _building:
            if _current is not None and started - _current.built <= MAX_AGE:
                return                                     # a reader was first and built it while this thread waited
            with SessionLocal() as session:
                _current = build(session)
        log.info("pick index: %d books in %.1f s", len(_current), time.monotonic() - started)
    except Exception as error:  # noqa: BLE001 - the old index, or the first reader's own build, covers a failure
        _retry_at = time.monotonic() + RETRY_AFTER
        log.warning("pick index not rebuilt: %s", type(error).__name__)
    finally:
        _refreshing = False


def reset() -> None:
    """Forgets the index (tests, which add books between requests)."""
    global _current, _retry_at
    with _building:
        _current, _retry_at = None, 0.0
