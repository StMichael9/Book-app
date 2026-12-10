from datetime import date
from uuid import UUID
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.background import BackgroundTask
from sqlalchemy import select
from sqlalchemy.orm import Session

from database import engine, get_db
from models import User, UserBook
from rate_limit import limiter
from reading_schemas import AttemptCreate, AttemptPage, AttemptUpdate, EntryDetail, NextReadQuery, NoteCreate, NoteUpdate, NoteView, NextReadResult, PrivateEntryCreate, ReadingRemoval, ReadingResult, ReadingWorkspace
from routes.library import reading_user, writing_user
from services.reading import ReadingService
from services.next_read import NextReadService

router = APIRouter(prefix="/me")


@router.get("/next-read", response_model=NextReadResult)
@limiter.limit("60/minute")
def next_read(request: Request, query: Annotated[NextReadQuery, Query()],
              current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    return NextReadService(db).choices(current_user.id, query)


@router.get("/reading-export")
@limiter.limit("3/minute")
def reading_export(request: Request, current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    from services.reading_export import stream_reading_export
    user_id = current_user.id
    # Authentication only read data. Release its connection before opening the
    # bounded export snapshot so each download needs just one connection.
    db.rollback()
    stream = stream_reading_export(engine, user_id)
    return StreamingResponse(stream, media_type="application/x-ndjson", background=BackgroundTask(stream.close),
        headers={"Content-Disposition": f'attachment; filename="bookvane-export-{date.today().isoformat()}.jsonl"',
                 "X-Content-Type-Options": "nosniff"})


@router.get("/home")
@limiter.limit("60/minute")
def reading_home(request: Request, current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    return ReadingService(db).home(current_user.id)


@router.post("/library/private", response_model=EntryDetail)
@limiter.limit("30/minute")
def private_entry(request: Request, data: PrivateEntryCreate,
                  current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    service = ReadingService(db)
    if not data.confirm_private and not data.isbn:          # a typed title: offer the catalogue's book before making a private copy
        taken = db.scalar(select(UserBook.id).where(UserBook.user_id == current_user.id, UserBook.create_request_id == data.request_id))
        matches = [] if taken else service.catalogue_matches(data.title, data.author)
        if matches:
            return JSONResponse(status_code=409, content={"detail": {"code": "catalogue_match", "matches": matches}}, headers={"Cache-Control": "private, no-store"})
    return service.create_private(current_user.id, data)


@router.get("/library/{entry_id}/reading", response_model=ReadingWorkspace)
@limiter.limit("90/minute")
def reading_workspace(request: Request, entry_id: int,
                      current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    return ReadingService(db).workspace(current_user.id, entry_id)


@router.get("/library/{entry_id}/attempts", response_model=AttemptPage)
@limiter.limit("60/minute")
def reading_history(request: Request, entry_id: int, limit: int = Query(default=25, ge=1, le=100),
                    cursor: UUID | None = None, current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    return ReadingService(db).history(current_user.id, entry_id, limit=limit, cursor=cursor)


@router.put("/reading-attempts/{attempt_id}", response_model=ReadingResult)
@limiter.limit("60/minute")
def create_attempt(request: Request, attempt_id: UUID, data: AttemptCreate,
                   current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    return ReadingService(db).create_attempt(current_user.id, attempt_id, data)


@router.get("/reading-attempts/{attempt_id}", response_model=ReadingResult)
@limiter.limit("60/minute")
def reading_detail(request: Request, attempt_id: UUID,
                   current_user: User = Depends(reading_user), db: Session = Depends(get_db)):
    return ReadingService(db).attempt_detail(current_user.id, attempt_id)


@router.patch("/reading-attempts/{attempt_id}", response_model=ReadingResult)
@limiter.limit("60/minute")
def change_attempt(request: Request, attempt_id: UUID, data: AttemptUpdate,
                   current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    return ReadingService(db).update_attempt(current_user.id, attempt_id, data)


@router.post("/reading-attempts/{attempt_id}/notes", response_model=NoteView)
@limiter.limit("60/minute")
def add_note(request: Request, attempt_id: UUID, data: NoteCreate,
             current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    return ReadingService(db).create_note(current_user.id, attempt_id, data)


@router.patch("/reading-notes/{note_id}", response_model=NoteView)
@limiter.limit("60/minute")
def change_note(request: Request, note_id: int, data: NoteUpdate,
                current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    return ReadingService(db).update_note(current_user.id, note_id, data)


@router.delete("/reading-notes/{note_id}", status_code=204)
@limiter.limit("60/minute")
def remove_note(request: Request, note_id: int,
                current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    ReadingService(db).delete_note(current_user.id, note_id)


@router.delete("/reading-attempts/{attempt_id}", response_model=EntryDetail)
@limiter.limit("60/minute")
def remove_attempt(request: Request, attempt_id: UUID, data: ReadingRemoval,
                   current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    return ReadingService(db).remove_attempt(current_user.id, attempt_id, data)


@router.delete("/library/{entry_id}", status_code=204)
@limiter.limit("30/minute")
def forget_entry(request: Request, entry_id: int, data: ReadingRemoval,
                 current_user: User = Depends(writing_user), db: Session = Depends(get_db)):
    ReadingService(db).forget_entry(current_user.id, entry_id, data)
    return Response(status_code=204)
