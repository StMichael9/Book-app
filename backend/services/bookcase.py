"""The profile's "Your bookcase": the books a reader chose to show, up to three pinned first, plus the counts and "reading now".

The bookcase is one hidden `reading_lists` row per reader (`kind = 'bookcase'`, made lazily), so it never shows as a list. Two rules
always hold (and have tests): only books the reader added are ever shown, and the public page shows what the owner's page shows.
Everything that reaches a public page is built from an explicit short list of fields here, never from a whole row.
"""
from __future__ import annotations

from datetime import date, datetime, timezone

from sqlalchemy import Date, case, cast, delete, exists, func, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from models import Author, Book, ReadingAttempt, ReadingList, ReadingListItem, User, UserBook, book_authors
from services import profile as base

KIND = "bookcase"
MAX_PINS = 3
PAGE = 30
MAX_PAGE = 100
MAX_ADD = 100            # books in one "add" request
READING_NOW_LIMIT = 20


def _shelf(db: Session, user_id, create: bool = False) -> ReadingList | None:
    """The reader's bookcase row. With `create`, makes it (a partial unique index allows only one, so a race re-reads it)."""
    row = db.scalar(select(ReadingList).where(ReadingList.user_id == user_id, ReadingList.kind == KIND))
    if row is None and create:
        row = ReadingList(user_id=user_id, name="Bookcase", is_public=False, kind=KIND)
        try:
            with db.begin_nested():
                db.add(row)
                db.flush()
        except IntegrityError:
            row = db.scalar(select(ReadingList).where(ReadingList.user_id == user_id, ReadingList.kind == KIND))
    return row


def _authors():
    return (select(func.coalesce(func.array_agg(aggregate_order_by(Author.name, Author.id)), []))
            .select_from(book_authors.join(Author, Author.id == book_authors.c.author_id))
            .where(book_authors.c.book_id == Book.id).correlate(Book).scalar_subquery().label("authors"))


def _shape(row, pinned: bool) -> dict:
    return {"id": row.id, "title": row.title, "authors": list(row.authors or []),
            "cover_image_url": row.cover_image_url, "cover_color": row.cover_color, "pinned": pinned}


def _page_args(offset, limit) -> tuple[int, int]:
    return max(0, int(offset or 0)), min(MAX_PAGE, max(1, int(limit or PAGE)))


def books(db: Session, user_id, offset: int = 0, limit: int = PAGE) -> dict:
    """One page of the bookcase: pinned first (the order they were pinned), then the most recently added."""
    offset, limit = _page_args(offset, limit)
    shelf = _shelf(db, user_id)
    if shelf is None:
        return {"total": 0, "books": []}
    item = ReadingListItem
    total = db.scalar(select(func.count()).select_from(item).where(item.list_id == shelf.id)) or 0
    rows = db.execute(
        select(Book.id, Book.title, Book.cover_image_url, Book.cover_color, _authors(), item.pinned)
        .select_from(item).join(Book, Book.id == item.book_id).where(item.list_id == shelf.id)
        .order_by(item.pinned.desc(), item.pinned_at.asc().nulls_last(), item.position.desc(), Book.id)
        .offset(offset).limit(limit)).all()
    return {"total": total, "books": [_shape(row, row.pinned) for row in rows]}


def status(db: Session, user_id, book_id: int) -> dict:
    """For the book page and reading page menus: is it on the bookcase, is it pinned, and how many pins are left."""
    shelf = _shelf(db, user_id)
    if shelf is None:
        return {"on": False, "pinned": False, "pins_left": MAX_PINS}
    row = db.execute(select(ReadingListItem.pinned).where(ReadingListItem.list_id == shelf.id,
                                                          ReadingListItem.book_id == book_id)).first()
    pins = db.scalar(select(func.count()).select_from(ReadingListItem).where(
        ReadingListItem.list_id == shelf.id, ReadingListItem.pinned.is_(True))) or 0
    return {"on": row is not None, "pinned": bool(row and row.pinned), "pins_left": max(0, MAX_PINS - pins)}


def add_books(db: Session, user: User, book_ids: list[int]) -> dict:
    """Adds books the reader has in their library; others are ignored and duplicates are a no-op."""
    if len(book_ids) > MAX_ADD:
        raise base.fail(422, "too_many_books")
    shelf = _shelf(db, user.id, create=True)
    db.execute(select(ReadingList.id).where(ReadingList.id == shelf.id).with_for_update())   # one writer at a time per bookcase
    wanted = list(dict.fromkeys(book_ids))
    owned = set(db.scalars(select(UserBook.book_id).where(UserBook.user_id == user.id, UserBook.book_id.in_(wanted))))
    have = set(db.scalars(select(ReadingListItem.book_id).where(ReadingListItem.list_id == shelf.id)))
    last = db.scalar(select(func.coalesce(func.max(ReadingListItem.position), 0)).where(ReadingListItem.list_id == shelf.id))
    added = 0
    for book_id in wanted:
        if book_id in owned and book_id not in have:
            added += 1
            db.add(ReadingListItem(list_id=shelf.id, book_id=book_id, position=last + added, pinned=False))
    db.commit()
    base.forget_public(user.handle)
    total = db.scalar(select(func.count()).select_from(ReadingListItem).where(ReadingListItem.list_id == shelf.id))
    return {"added": added, "total": total}


def remove_book(db: Session, user: User, book_id: int) -> None:
    shelf = _shelf(db, user.id)
    if shelf is not None:
        db.execute(delete(ReadingListItem).where(ReadingListItem.list_id == shelf.id, ReadingListItem.book_id == book_id))
        db.commit()
        base.forget_public(user.handle)


def set_pin(db: Session, user: User, book_id: int, pinned) -> dict:
    """Pins or unpins a book already on the bookcase. A 4th pin is refused with 409 `pin_limit`."""
    if not isinstance(pinned, bool):
        raise base.fail(422, "pinned_invalid")
    shelf = _shelf(db, user.id)
    if shelf is None:
        raise base.not_found()
    db.execute(select(ReadingList.id).where(ReadingList.id == shelf.id).with_for_update())
    item = db.scalar(select(ReadingListItem).where(ReadingListItem.list_id == shelf.id, ReadingListItem.book_id == book_id))
    if item is None:
        raise base.not_found()
    if pinned != item.pinned:
        if pinned:
            pins = db.scalar(select(func.count()).select_from(ReadingListItem).where(
                ReadingListItem.list_id == shelf.id, ReadingListItem.pinned.is_(True)))
            if pins >= MAX_PINS:
                db.rollback()
                raise base.fail(409, "pin_limit")
        item.pinned, item.pinned_at = pinned, (datetime.now(timezone.utc) if pinned else None)
        db.commit()
        base.forget_public(user.handle)
    return status(db, user.id, book_id)


def candidates(db: Session, user_id, offset: int = 0, limit: int = PAGE) -> dict:
    """Library books not yet on the bookcase: finished first (newest finish first), then reading, then the rest."""
    offset, limit = _page_args(offset, limit)
    shelf = _shelf(db, user_id)
    finished_on = (select(func.max(func.coalesce(ReadingAttempt.ended_on, cast(ReadingAttempt.updated_at, Date))))
                   .where(ReadingAttempt.user_book_id == UserBook.id, ReadingAttempt.state == "finished")
                   .correlate(UserBook).scalar_subquery())
    reading = exists().where(ReadingAttempt.user_book_id == UserBook.id, ReadingAttempt.state == "reading").correlate(UserBook)
    rank = case((finished_on.is_not(None), 0), (reading, 1), else_=2)
    where = [UserBook.user_id == user_id, UserBook.book_id.is_not(None)]
    if shelf is not None:
        where.append(UserBook.book_id.not_in(select(ReadingListItem.book_id).where(ReadingListItem.list_id == shelf.id)))
    total = db.scalar(select(func.count()).select_from(UserBook).where(*where)) or 0
    rows = db.execute(
        select(Book.id, Book.title, Book.cover_image_url, Book.cover_color, _authors())
        .select_from(UserBook).join(Book, Book.id == UserBook.book_id).where(*where)
        .order_by(rank, finished_on.desc().nulls_last(), UserBook.id.desc()).offset(offset).limit(limit)).all()
    return {"total": total, "books": [_shape(row, False) for row in rows]}


# --- the counts and "reading now" the profile pages need ------------------------------------------------------------------

def book_count(db: Session, user_id) -> int:
    shelf = _shelf(db, user_id)
    return 0 if shelf is None else db.scalar(select(func.count()).select_from(ReadingListItem).where(ReadingListItem.list_id == shelf.id)) or 0


def list_count(db: Session, user_id, shared_only: bool) -> int:
    query = select(func.count()).select_from(ReadingList).where(ReadingList.user_id == user_id, ReadingList.kind == "list")
    if shared_only:
        query = query.where(ReadingList.is_public.is_(True))
    return db.scalar(query) or 0


def finished_in_year(db: Session, user_id, year: int) -> int:
    """Finished readings ending in the year (a reread counts again): the same figure as `year_stats(...)["books_finished"]`."""
    return db.scalar(select(func.count()).select_from(ReadingAttempt).join(UserBook, UserBook.id == ReadingAttempt.user_book_id).where(
        UserBook.user_id == user_id, ReadingAttempt.state == "finished",
        ReadingAttempt.ended_on >= date(year, 1, 1), ReadingAttempt.ended_on < date(year + 1, 1, 1))) or 0


def reading_now(db: Session, user_id, owner: bool) -> list[dict]:
    """The catalogue books being read now. Only the book itself: never progress, pages, dates or reactions."""
    rows = db.execute(
        select(UserBook.id.label("entry_id"), Book.id, Book.title, Book.cover_image_url, _authors())
        .select_from(ReadingAttempt).join(UserBook, UserBook.id == ReadingAttempt.user_book_id).join(Book, Book.id == UserBook.book_id)
        .where(UserBook.user_id == user_id, ReadingAttempt.state == "reading")
        .order_by(ReadingAttempt.started_on.desc().nulls_last(), ReadingAttempt.created_at.desc(), ReadingAttempt.id)
        .limit(READING_NOW_LIMIT)).all()
    if owner:
        return [{"entry_id": row.entry_id, "book_id": row.id, "title": row.title, "authors": list(row.authors or []),
                 "cover_image_url": row.cover_image_url} for row in rows]
    return [{"id": row.id, "title": row.title, "authors": list(row.authors or []), "cover_image_url": row.cover_image_url}
            for row in rows]


def summary(db: Session, user: User) -> dict:
    """What the owner's profile page adds to `GET /me/profile`."""
    year = datetime.now(timezone.utc).year
    return {"bookcase_total": book_count(db, user.id), "list_count": list_count(db, user.id, shared_only=False),
            "books_finished_year": finished_in_year(db, user.id, year), "year": year,
            "reading_now": reading_now(db, user.id, owner=True)}


def forget_reading_now(db: Session, user_id) -> None:
    """A reading started, finished or stopped: drop the public page if it shows what the reader is reading now."""
    row = db.execute(select(User.handle, User.profile_public, User.show_reading_now).where(User.id == user_id)).first()
    if row and row.handle and row.profile_public and row.show_reading_now:
        base.forget_public(row.handle)
