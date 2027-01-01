from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, Query
from sqlalchemy import exists, select, func
from fastapi.encoders import jsonable_encoder
from sqlalchemy.orm import joinedload, Session

from database import get_db
from models import Book, User, UserBook, UserBookStatus
from schemas import BookSchema
from services import catalogue_cache, combined_search, event_counts, google_books, problems, real_visits, search
from rate_limit import limiter
from auth.dependencies import get_current_user_optional
from pydantic import BaseModel, ConfigDict

from fastapi_pagination import Page, Params

router = APIRouter()

PUBLIC_CACHE = "public, max-age=60, stale-while-revalidate=300"


def cache_if_anonymous(response: Response, current_user: User | None) -> None:
    # Signed-in responses are personalised (preference order, saved-book access), so only anonymous reads are shareable.
    if current_user is None:
        response.headers["Cache-Control"] = PUBLIC_CACHE
        response.headers["Vary"] = "Cookie"


def _with_details():
    # Authors, subjects and alternate titles come back in the same statement as the books themselves.
    return (joinedload(Book.authors), joinedload(Book.tags), joinedload(Book.title_aliases))


@router.get("/books", response_model=Page[BookSchema])
@limiter.limit("30/minute")
def get_books(
    request: Request,
    response: Response,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User | None = Depends(get_current_user_optional),
    book: str = None,
    author: str = None,
    tag: list[str] = Query(None),
    tags_match: Literal["any", "all"] = "all",
    exclude_owned: bool = False,
    shelf_status: UserBookStatus | None = None,
    sort: Literal["popular", "mix", "newest", "title"] | None = None,
    year_from: int | None = Query(None, ge=0, le=2200),
    year_to: int | None = Query(None, ge=0, le=2200),
    min_pages: int | None = Query(None, ge=0, le=100000),
    max_pages: int | None = Query(None, ge=0, le=100000),
    exclude_saved: bool = False,
    for_me: bool = False,
    params: Params = Depends(),
):
    if year_from is not None and year_to is not None and year_from > year_to:
        raise HTTPException(status_code=422, detail="year_from is after year_to")
    if min_pages is not None and max_pages is not None and min_pages > max_pages:
        raise HTTPException(status_code=422, detail="min_pages is above max_pages")
    cache_if_anonymous(response, current_user)
    # Anonymous pages are the same for everyone, so they are kept for a minute; signed-in pages are personalised.
    if sort is None and current_user is None and not (book or author or tag or exclude_owned or shelf_status):
        sort = "mix"  # guests browsing the catalogue get three modern books for every all-time favourite
    cache_key = ("list", tuple(sorted(request.query_params.multi_items()))) if current_user is None else None
    counted = (book or author) and params.page == 1

    def count_search(total: int) -> None:
        # Aggregate counters only: whether a typed search ran and whether it found nothing, never what was typed.
        if counted:
            background.add_task(event_counts.record_server_event, "search_run")
            if total == 0:
                background.add_task(event_counts.record_server_event, "search_empty")
                if real_visits.is_person(request.headers.get("user-agent"), request.client.host if request.client else None):
                    problems.record("search_empty", "search")

    if cache_key is not None and (hit := catalogue_cache.get(cache_key)) is not None:
        count_search(hit.get("total", 1) if isinstance(hit, dict) else 1)
        return hit
    service = search.SearchService(db)
    taste_tags = None
    if for_me and current_user is not None and sort in (None, "mix"):
        from services import taste   # imported here: the taste engine is a separate module
        profile = taste.get_profile(db, current_user.id)
        taste_tags = list(profile.top_tags) if profile.has_signal and profile.top_tags else None
    filters = dict(book=book, author=author, tags=tag, current_user=current_user, exclude_owned=exclude_owned,
                   shelf_status=shelf_status, sort=sort, year_from=year_from, year_to=year_to, min_pages=min_pages,
                   max_pages=max_pages, exclude_saved=exclude_saved, taste_tags=taste_tags, tags_match=tags_match)
    query = service.search_books(**filters)
    match_column = service.match
    matches = {}
    if sort == "mix" and not book and not taste_tags:
        # The mix pages each side (modern, older favourites) on its own, so no page sorts the whole catalogue. Its totals do not
        # depend on who asks, so they are shared by everyone; a filter that is personal keeps them out of the cache.
        totals_key = None if (exclude_owned or shelf_status or exclude_saved) else (
            tuple(sorted(tag or [])), tags_match, author, year_from, year_to, min_pages, max_pages)
        ids, total = search.mix_page(db, query, params.page, params.size, totals_key)
    else:
        # Page the ids first (with the total counted in the same statement), then load just those books. Selecting full
        # rows before OFFSET evaluates the correlated Own/Want counters for skipped rows on deep catalogue pages.
        columns = (Book.id, func.count().over().label("total"), *([match_column.label("match")] if match_column is not None else []))
        rows = db.execute(query.with_only_columns(*columns).limit(params.size).offset((params.page - 1) * params.size)).all()
        if not rows and book and params.page == 1:
            # Nothing matched the words themselves: try a typo-tolerant match once.
            query = service.search_books(**filters, fuzzy=True)
            rows = db.execute(query.with_only_columns(Book.id, func.count().over().label("total"), service.match.label("match"))
                              .limit(params.size).offset(0)).all()
        if rows:
            total = rows[0].total
        elif params.page == 1:
            total = 0
        else:  # a page past the end carries no rows to read the total from
            total = db.execute(select(func.count()).select_from(
                query.with_only_columns(Book.id).order_by(None).subquery())).scalar_one()
        ids = [row.id for row in rows]
        matches = {row.id: row.match for row in rows} if match_column is not None else {}
    if not ids:
        result = Page.create(items=[], total=total, params=params)
    else:
        books = db.execute(select(Book).where(Book.id.in_(ids)).options(*_with_details())).unique().scalars().all()
        by_id = {item.id: item for item in books}
        items = [BookSchema.model_validate(by_id[book_id]) for book_id in ids]
        for item in items:
            item.match = matches.get(item.id)
        result = Page.create(items=items, total=total, params=params)
    if cache_key is not None:
        catalogue_cache.put(cache_key, jsonable_encoder(result), catalogue_cache.LIST_TTL)
    count_search(total)
    return result


@router.get("/books/more")
@limiter.limit("30/minute")
def books_more(request: Request, response: Response, db: Session = Depends(get_db), book: str | None = None,
               author: str | None = None):
    """Books beyond our own catalogue that match the same search, shaped like book cards (never an error)."""
    response.headers["Cache-Control"] = "private, no-store"
    return combined_search.more(db, book, author)


class ResolveBook(BaseModel):
    model_config = ConfigDict(extra="forbid")
    work_key: str


@router.post("/books/resolve")
@limiter.limit("30/minute")
def books_resolve(request: Request, data: ResolveBook, current_user: User | None = Depends(get_current_user_optional),
                  db: Session = Depends(get_db)):
    """Open to signed-out readers too (a sign-in wall on a search result would break "one search")."""
    ip = request.client.host if request.client else None
    return {"id": combined_search.resolve_key(db, current_user.id if current_user else None, data.work_key, ip)}


@router.get("/books/{book_id}/description")
def book_description(book_id: int, response: Response, db: Session = Depends(get_db)):
    """A catalogue book's description (Open Library data), separate so cards and lists stay light."""
    book = db.execute(select(Book).options(joinedload(Book.authors)).where(Book.id == book_id)).unique().scalar_one_or_none()
    if book is None:
        raise HTTPException(status_code=404, detail="Book not found")
    text = book.description.strip() if book.description and book.description.strip() else None
    if text is None and (google := google_books.description_for(
            book.isbn13, book.title, book.authors[0].name if book.authors else None, book_id=book.id)):
        response.headers["Cache-Control"] = "private, no-store"  # Google text is never cached beyond the server's memory
        return {"text": google["text"], "source": "google", "link": google["link"]}
    response.headers["Cache-Control"] = PUBLIC_CACHE
    return {"text": text, "source": "openlibrary" if text else None}


@router.get("/books/{book_id}", response_model=BookSchema)
@limiter.limit("30/minute")
def get_book(
    request: Request,
    response: Response,
    book_id: int,
    db: Session = Depends(get_db),
    current_user: User | None = Depends(get_current_user_optional),
):
    cache_key = ("book", book_id) if current_user is None else None
    if cache_key is not None and (hit := catalogue_cache.get(cache_key)) is not None:
        cache_if_anonymous(response, current_user)
        return hit
    book = db.execute(
        select(Book).where(Book.id == book_id).options(*_with_details())
    ).unique().scalar_one_or_none()

    # Discovery shows only complete books, but never break a reader's own saved book.
    if book and not book.is_listed and not (current_user and db.scalar(select(exists().where(
            UserBook.book_id == book.id, UserBook.user_id == current_user.id)))):
        book = None

    if not book:
        raise HTTPException(status_code=404, detail="Book not found")
    cache_if_anonymous(response, current_user)
    if cache_key is not None:
        catalogue_cache.put(cache_key, BookSchema.model_validate(book).model_dump(mode="json"), catalogue_cache.BOOK_TTL)
    return book
