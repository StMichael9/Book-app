"""Private taste and the "For you" row.

`save_taste` adds the books a reader tapped in onboarding (a private signal: never a shelf entry, never shown to anyone).
`for_you` is the row on Home: built by the Discover engine (services/discover.py) from the same taste profile, candidates, score and
cache as Discover. This module keeps the request and response models.
"""
from __future__ import annotations

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from models import Book, UserTaste

MAX_TASTE_IDS = 50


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


def for_you(db: Session, user_id, limit: int = 20) -> ForYouResult:
    """The row, built by the Discover engine (services/discover.py) from the reader's taste profile."""
    from services import discover   # imported here: discover imports this module's response models
    return discover.for_you_row(db, user_id, limit)
