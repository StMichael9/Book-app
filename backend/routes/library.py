import dataclasses
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask

from auth.dependencies import get_current_user
from database import engine, get_db, settings
from models import Author, Book, User, UserBook, book_authors
from rate_limit import limiter
from reading_schemas import EntryDetail, EntryUpdate, FlagUpdate, LibraryFacet, LibraryLookup, LibraryPage
from services import google_books
from services.library import LibraryService, library_needs_v3, reading_enabled, require_reading
from services.library_view import Filters
from services.reading import ReadingService

router = APIRouter(prefix="/me")


def reading_user(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    require_reading(current_user.id, db)
    return current_user


def writing_user(current_user: User = Depends(get_current_user)):
    require_reading(current_user.id, write=True)
    return current_user


@router.get("/reading-capabilities")
@limiter.limit("60/minute")
def capabilities(request: Request, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    writable = reading_enabled(current_user.id)
    enabled = writable or library_needs_v3(db, current_user.id)
    return {"enabled": enabled, "writable": writable, "contract_version": 1,
            "milestone": "M5", "features": {"library": True, "reading_actions": True,
            "private_context": True, "reading_export": True, "library_export": enabled, "privacy_controls": True, "next_read": True,
            "extended_catalogue": writable and settings.external_catalogue_enabled,
            "library_import": writable}}


def facet_filters(facet: LibraryFacet = "all",
                  label: str = Query(default="", max_length=120), owned: bool = False,
                    sort: Literal["added", "added_oldest", "title", "author", "finished", "updated"] = "added",
                    subject: list[int] = Query(default=[], max_length=50),
                    author: list[str] = Query(default=[], max_length=50),
                    year_finished: list[int] = Query(default=[], max_length=50),
                    length: list[Literal["short", "medium", "long"]] = Query(default=[], max_length=3),
                    source_label: list[str] = Query(default=[], max_length=50),
                    has_note: bool | None = None, imported_since: date | None = None) -> Filters:
    return Filters(facet=facet, label=label, owned=owned, sort=sort, subject=tuple(subject), author=tuple(author),
                   year_finished=tuple(year_finished), length=tuple(length), source_label=tuple(source_label),
                   has_note=has_note, imported_since=imported_since)


def library_filters(q: str = Query(default="", max_length=200), filters: Filters = Depends(facet_filters)) -> Filters:
    return dataclasses.replace(filters, q=q)


@router.get("/library", response_model=LibraryPage)
@limiter.limit("60/minute")
def library_page(request: Request, filters: Filters = Depends(library_filters),
                 limit: int = Query(default=25, ge=1, le=100),
                 cursor: str | None = Query(default=None, max_length=1024),
                 current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    return LibraryService(db).page(current_user.id, limit=limit, cursor=cursor, filters=filters)


@router.get("/library/facets/{group}")
@limiter.limit("90/minute")
def library_facet_search(request: Request, group: str, q: str = Query(default="", max_length=100),
                         filters: Filters = Depends(facet_filters),
                         current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    """Search inside one facet group (a library can have far more authors than the top 50 shown).

    `q` here is the facet text; the library's own text search is not applied to this endpoint."""
    if group not in ("author", "subject"):
        raise HTTPException(404, detail="Not found")
    return LibraryService(db).facet_search(current_user.id, group, q, filters)


@router.post("/library/lookup")
@limiter.limit("90/minute")
def lookup(request: Request, data: LibraryLookup, current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    return {"items": LibraryService(db).lookup(current_user.id, data.book_ids)}


@router.put("/library/books/{book_id}", response_model=EntryDetail)
@limiter.limit("60/minute")
def ensure_entry(request: Request, book_id: int, data: FlagUpdate,
                 current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    result = LibraryService(db).ensure(current_user.id, book_id, data)
    return JSONResponse(result) if isinstance(result, dict) else result       # an unsaved book: the book with no entry ("removed")


@router.get("/library/private-matches")
@limiter.limit("60/minute")
def private_matches(request: Request, title: str = Query(min_length=1, max_length=500),
                    current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    return {"items": ReadingService(db).private_matches(current_user.id, title)}


# Portability follows reading access, not the separately gated import pilot.
# Declared before /library/{entry_id} so the literal path is not parsed as an ID.
@router.get("/library/export.csv")
@limiter.limit("3/minute")
def library_csv(request: Request, current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    from services.library_imports.exports import CsvLibraryExport
    from services.library_imports.workflow import fail
    owner = current_user.id
    db.rollback()  # Release authentication's connection before the snapshot.
    try:
        export = CsvLibraryExport(engine, owner)
    except (OperationalError, TimeoutError):
        fail("import_temporarily_unavailable_retry", 503)
    return StreamingResponse(export.stream(), media_type="text/csv; charset=utf-8", background=BackgroundTask(export.close),
        headers={"Content-Disposition": 'attachment; filename="bookvane-library-v1.csv"',
            "Content-Length": str(export.length), "X-Content-Type-Options": "nosniff"})


@router.get("/library/{entry_id}/description")
@limiter.limit("90/minute")
def entry_description(request: Request, entry_id: int, current_user: User = Depends(reading_user),
                      db: Session = Depends(get_db)):
    """The text to show for a saved book: the catalogue's (Open Library) or, failing that, the reader's own."""
    row = db.execute(select(UserBook.private_description, Book.description, UserBook.private_title, UserBook.private_author,
                            Book.title, Book.isbn13, UserBook.book_id).outerjoin(Book, Book.id == UserBook.book_id)
                     .where(UserBook.id == entry_id, UserBook.user_id == current_user.id)).first()
    if row is None:
        raise HTTPException(status_code=404, detail="Not found")
    own, catalogue = (row[0] or "").strip(), (row[1] or "").strip()
    if not catalogue and not own:
        author = row[3] or (db.scalar(select(Author.name).join(book_authors, book_authors.c.author_id == Author.id)
                                      .where(book_authors.c.book_id == row[6]).order_by(Author.id).limit(1)) if row[6] else None)
        if google := google_books.description_for(row[5], row[4] or row[2], author):
            return JSONResponse({"text": google["text"], "source": "google", "link": google["link"]},
                                headers={"Cache-Control": "private, no-store"})
    return {"text": catalogue or own or None, "source": "openlibrary" if catalogue else None}


@router.get("/library/{entry_id}", response_model=EntryDetail)
@limiter.limit("90/minute")
def entry_detail(request: Request, entry_id: int, current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    return LibraryService(db).detail(current_user.id, entry_id)


@router.patch("/library/{entry_id}", response_model=EntryDetail)
@limiter.limit("60/minute")
def update_entry(request: Request, entry_id: int, data: EntryUpdate,
                 current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    result = LibraryService(db).update(current_user.id, entry_id, data)
    return JSONResponse(result) if isinstance(result, dict) else result
