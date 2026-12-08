"""Private taste and the "For you" row.

`save_taste` adds the books a reader tapped in onboarding (a private signal: never a shelf entry, never shown to anyone).
`for_you` builds one row from four signals, best first: the reader's chosen genres, more by authors they shelved or tapped, books
that share a genre with the ones they tapped, and, with no signals at all, what is popular. It leans modern (5 modern for every
older book, older books from the hottest only), and leaves out books already in the library, tapped books, derivatives and poorer
duplicate copies. One statement reads the candidates (their authors included); the hot-classic cutoff is cached for a day.
"""
from __future__ import annotations

import datetime

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import Integer, and_, cast, exists, func, literal, null, or_, select, union_all
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from models import Author, Book, Tag, TagType, UserBook, UserPreference, UserTaste, book_authors, book_tags
from data.taxonomy import genre_label
from services import catalogue_cache
from services.search import MIX_MODERN_PER_CLASSIC, MODERN_YEARS, classic_floor, derivative_rank, interleave, not_a_poorer_copy

MAX_TASTE_IDS = 50
PER_SIGNAL = 3          # candidates read per signal = this many times the row size


class TasteRequest(BaseModel):
    book_ids: list[int] = Field(min_length=1, max_length=MAX_TASTE_IDS)


class TasteResult(BaseModel):
    saved: int
    total: int


class ForYouAuthor(BaseModel):
    id: int
    name: str


class ForYouBook(BaseModel):
    id: int
    title: str
    authors: list[ForYouAuthor]
    cover_url: str | None = None
    published_year: int | None = None
    page_count: int | None = None


class ForYouReason(BaseModel):
    kind: str
    tag: dict | None = None
    author: ForYouAuthor | None = None


class ForYouItem(BaseModel):
    book: ForYouBook
    reason: ForYouReason


class ForYouResult(BaseModel):
    items: list[ForYouItem]
    has_preferences: bool


def save_taste(db: Session, user_id, book_ids: list[int]) -> TasteResult:
    ids = list(dict.fromkeys(book_ids))
    found = set(db.scalars(select(Book.id).where(Book.id.in_(ids))))
    missing = [i for i in ids if i not in found]
    if missing:
        raise HTTPException(422, detail={"code": "unknown_book", "message": "Some of those books are not in the catalogue.",
                                         "book_ids": missing})
    saved = db.execute(pg_insert(UserTaste).values([{"user_id": user_id, "book_id": i} for i in ids])
                       .on_conflict_do_nothing().returning(UserTaste.book_id)).all()
    total = db.scalar(select(func.count()).select_from(UserTaste).where(UserTaste.user_id == user_id))
    db.commit()
    return TasteResult(saved=len(saved), total=total)


def _hot_floor(db: Session):
    """The popularity an older book needs to be shown (the 300th most popular older book), cached for a day."""
    cached = catalogue_cache.get(("classicfloor",))
    if cached is not None:
        return cached[0]
    value = db.scalar(select(classic_floor()))
    catalogue_cache.put(("classicfloor",), [value], 86400)
    return value


def for_you(db: Session, user_id, limit: int = 20) -> ForYouResult:
    year_line = datetime.date.today().year - MODERN_YEARS
    floor = _hot_floor(db)
    modern = Book.published_year >= year_line
    in_library = select(UserBook.book_id).where(UserBook.user_id == user_id, UserBook.book_id.is_not(None))
    tapped = select(UserTaste.book_id).where(UserTaste.user_id == user_id)
    chosen_tags = select(UserPreference.tag_id).where(UserPreference.user_id == user_id)
    # Authors of the books on the reader's shelves and of the books they tapped.
    liked_authors = select(book_authors.c.author_id).where(
        or_(book_authors.c.book_id.in_(in_library), book_authors.c.book_id.in_(tapped)))
    tapped_genres = select(book_tags.c.tag_id).join(Tag, Tag.id == book_tags.c.tag_id).where(
        book_tags.c.book_id.in_(tapped), Tag.type == TagType.genre)

    has_preferences = or_(exists(select(1).select_from(UserPreference).where(UserPreference.user_id == user_id)),
                          exists(select(1).select_from(UserTaste).where(UserTaste.user_id == user_id)))
    eligible = [Book.is_listed.is_(True), Book.is_complete.is_(True), derivative_rank() == 0, Book.id.not_in(in_library),
                Book.id.not_in(tapped), not_a_poorer_copy()]
    if floor is not None:
        eligible.append(or_(modern, Book.popularity >= floor))
    flag = has_preferences.label("has_preferences")

    def pick(kind, ref, condition, rank):
        query = select(Book.id.label("id"), literal(kind).label("kind"), ref.label("ref"), modern.label("modern"),
                       Book.popularity.label("popularity"), literal(rank).label("rank"), flag).where(*eligible, condition)
        return query.order_by(Book.popularity.desc().nulls_last(), Book.id).limit(limit * PER_SIGNAL).subquery().select()

    genre_ref = select(func.min(book_tags.c.tag_id)).where(
        book_tags.c.book_id == Book.id, book_tags.c.tag_id.in_(chosen_tags)).correlate(Book).scalar_subquery()
    author_ref = select(func.min(book_authors.c.author_id)).where(
        book_authors.c.book_id == Book.id, book_authors.c.author_id.in_(liked_authors)).correlate(Book).scalar_subquery()
    taste_ref = select(func.min(book_tags.c.tag_id)).where(
        book_tags.c.book_id == Book.id, book_tags.c.tag_id.in_(tapped_genres)).correlate(Book).scalar_subquery()
    # A signal the reader has no data for is switched off by a one-time condition, so it never scans the catalogue.
    has_prefs = exists(select(1).select_from(UserPreference).where(UserPreference.user_id == user_id))
    has_taps = exists(select(1).select_from(UserTaste).where(UserTaste.user_id == user_id))
    has_shelf = exists(select(1).select_from(UserBook).where(UserBook.user_id == user_id, UserBook.book_id.is_not(None)))
    # The author signal names its candidates as a set (`Book.id IN (...)`), so Postgres starts from the reader's few authors instead
    # of walking the catalogue by popularity and testing every book: a reader's authors are rare, so that walk read most of the
    # catalogue (6-9 s in production). Genres are broad, so for them the popularity walk stops early and stays the faster plan.
    by_author = Book.id.in_(select(book_authors.c.book_id).where(book_authors.c.author_id.in_(liked_authors)))
    parts = [pick("genre", genre_ref, and_(has_prefs, genre_ref.is_not(None)), 0),
             pick("author", author_ref, and_(or_(has_taps, has_shelf), by_author), 1),
             pick("taste", taste_ref, and_(has_taps, taste_ref.is_not(None)), 2),
             pick("popular", cast(null(), Integer), ~or_(has_prefs, has_taps, has_shelf), 3)]
    pool = union_all(*parts).subquery("pool")
    authors = select(func.coalesce(func.json_agg(func.json_build_object("id", Author.id, "name", Author.name)), "[]")).select_from(
        book_authors.join(Author, Author.id == book_authors.c.author_id)).where(book_authors.c.book_id == Book.id)\
        .correlate(Book).scalar_subquery()
    tag_name = select(Tag.name).where(Tag.id == pool.c.ref).correlate(pool).scalar_subquery()
    rows = db.execute(select(pool.c.id, pool.c.kind, pool.c.ref, pool.c.modern, pool.c.rank, pool.c.has_preferences, Book.title,
                             Book.cover_image_url, Book.published_year, Book.page_count, authors.label("authors"),
                             tag_name.label("tag_name"))
                      .join(Book, Book.id == pool.c.id).order_by(pool.c.rank, pool.c.popularity.desc().nulls_last(), pool.c.id)).all()
    flag_value = bool(rows[0].has_preferences) if rows else False
    # "popular" is only the fallback for a reader with no signal at all.
    signalled = [r for r in rows if r.kind != "popular"]
    use = signalled or [r for r in rows if r.kind == "popular"]
    by_kind: dict[str, list] = {}
    for r in use:
        by_kind.setdefault(r.kind, []).append(r)
    seen: set[int] = set()
    pools: dict[bool, list] = {True: [], False: []}
    queues = [list(items) for items in by_kind.values()]
    while any(queues):                     # one from each signal in turn, so no single signal fills the row
        for queue in queues:
            while queue:
                r = queue.pop(0)
                if r.id not in seen:
                    seen.add(r.id)
                    pools[bool(r.modern)].append(r)
                    break
    chosen = interleave(pools[True], pools[False], step=MIX_MODERN_PER_CLASSIC)[:limit]
    items = []
    for r in chosen:
        people = [ForYouAuthor(**a) for a in (r.authors or [])]
        if r.kind == "genre" and r.tag_name:
            reason = ForYouReason(kind="genre", tag={"key": r.tag_name.casefold(), "label": genre_label(r.tag_name) or r.tag_name})
        elif r.kind == "author" and r.ref is not None and any(p.id == r.ref for p in people):
            reason = ForYouReason(kind="author", author=next(p for p in people if p.id == r.ref))
        elif r.kind == "taste":
            reason = ForYouReason(kind="taste")
        else:
            reason = ForYouReason(kind="popular")
        items.append(ForYouItem(book=ForYouBook(id=r.id, title=r.title, authors=people, cover_url=r.cover_image_url,
                                                published_year=r.published_year, page_count=r.page_count), reason=reason))
    return ForYouResult(items=items, has_preferences=flag_value)
