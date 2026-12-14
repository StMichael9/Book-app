"""Owner-only JSONL export: one read-only snapshot, bounded server memory.

No archive or temporary file is retained. A missing final complete record means
an interrupted export; the browser must not offer that partial file as success.
"""
import json
from datetime import datetime, timezone
from time import monotonic

from sqlalchemy import func, literal, literal_column, select, text
from sqlalchemy.dialects.postgresql import aggregate_order_by

from models import (Author, Book, Club, ClubBook, ClubPost, ImportedLibraryRecord, ImportedReadLink, Loan, ReadingAttempt, ReadingList, ReadingListItem, ReadingNote,
                    ReadingProgressDay, Tag, User, UserBook, UserPreference, book_authors)


def _line(record):
    return json.dumps(record, ensure_ascii=False, default=str, separators=(",", ":")) + "\n"


def stream_reading_export(engine, user_id, *, batch_size=100):
    deadline = monotonic() + 120
    entry = UserBook.__table__
    attempt = ReadingAttempt.__table__
    preference = UserPreference.__table__
    progress = ReadingProgressDay.__table__
    # A correlated aggregate avoids one author lookup per personal book.
    authors = select(func.array_agg(Author.name)).select_from(book_authors.join(Author))\
        .where(book_authors.c.book_id == entry.c.book_id).correlate(entry).scalar_subquery()
    # Each reading's notes ride in the same statement: `note` (joined, as before) and `notes` (one object per note).
    note = ReadingNote.__table__
    note_text = select(func.string_agg(note.c.text, aggregate_order_by(literal(chr(10) * 2), note.c.id)))\
        .where(note.c.attempt_id == attempt.c.id).correlate(attempt).scalar_subquery()
    note_rows = select(func.jsonb_agg(aggregate_order_by(func.jsonb_build_object(
            literal_column("'id'"), note.c.id, literal_column("'text'"), note.c.text,
            literal_column("'written_at'"), note.c.written_at, literal_column("'edited_at'"), note.c.edited_at,
            literal_column("'progress_unit'"), note.c.progress_unit, literal_column("'progress_value'"), note.c.progress_value),
            note.c.id)))\
        .where(note.c.attempt_id == attempt.c.id).correlate(attempt).scalar_subquery()
    queries = (
        ("entry", select(entry.c.id, entry.c.book_id, entry.c.private_title, entry.c.private_author, entry.c.private_description, entry.c.private_catalogue,
            entry.c.is_owned, entry.c.is_wanted, entry.c.save_note, entry.c.version,
            entry.c.created_at, entry.c.updated_at, Book.title.label("catalogue_title"),
            Book.source_id.label("catalogue_source_id"), Book.isbn13.label("catalogue_isbn13"),
            authors.label("catalogue_authors")).select_from(entry.outerjoin(Book))
            .where(entry.c.user_id == user_id).order_by(entry.c.id)),
        # Explicit format-version allowlist: future internal columns must not
        # silently become downloadable merely because the ORM grows.
        ("reading", select(*(attempt.c[name] for name in (
            "id", "user_book_id", "state", "started_on", "ended_on", "progress_unit",
            "progress_value", "total_pages", "edition_id", "edition_source_id", "edition_format")),
            note_text.label("note"), note_rows.label("notes"),
            *(attempt.c[name] for name in ("reaction", "started_via", "origin", "created_at", "updated_at")))
            .join(entry, attempt.c.user_book_id == entry.c.id)
            .where(entry.c.user_id == user_id).order_by(attempt.c.user_book_id, attempt.c.id)),
        # Optional kind (only when the reader has any): the daily progress history of their readings.
        ("progress_day", select(*(progress.c[name] for name in ("attempt_id", "day", "unit", "first_value", "last_value", "updated_at")))
            .join(attempt, progress.c.attempt_id == attempt.c.id).join(entry, attempt.c.user_book_id == entry.c.id)
            .where(entry.c.user_id == user_id).order_by(progress.c.attempt_id, progress.c.day)),
        ("preference", select(preference.c.id, preference.c.tag_id, preference.c.source_text,
            preference.c.created_at, Tag.name, Tag.type).join(Tag)
            .where(preference.c.user_id == user_id).order_by(preference.c.id)),
        # Optional kind (only when the reader has any): their own loans, with the person's name (the lender's or the borrower's own record).
        ("loan", select(*(Loan.__table__.c[name] for name in ("id", "user_book_id", "direction", "person_name", "started_on", "due_on",
            "ended_on", "borrower_said_back_at", "created_at", "updated_at")),
            (Loan.__table__.c.share_token.is_not(None) & Loan.__table__.c.share_revoked_at.is_(None)).label("link_active"))
            .join(entry, Loan.__table__.c.user_book_id == entry.c.id)
            .where(entry.c.user_id == user_id).order_by(Loan.__table__.c.user_book_id, Loan.__table__.c.created_at)),
        # Format 2: the reader's own profile, lists (with their books) and club posts and replies. Never another member's text.
        ("profile", select(User.display_name, User.handle, User.bio, User.avatar_icon, User.avatar_color, User.profile_public, User.email_tips,
            User.show_reading_now, User.created_at).where(User.id == user_id)),
        ("list", select(ReadingList.id, ReadingList.name, ReadingList.description, ReadingList.is_public, ReadingList.created_at, ReadingList.updated_at)
            .where(ReadingList.user_id == user_id, ReadingList.kind == "list").order_by(ReadingList.id)),
        ("list_book", select(ReadingListItem.list_id, ReadingListItem.book_id, ReadingListItem.position, Book.title.label("catalogue_title"))
            .join(ReadingList, ReadingList.id == ReadingListItem.list_id).join(Book, Book.id == ReadingListItem.book_id)
            .where(ReadingList.user_id == user_id, ReadingList.kind == "list").order_by(ReadingListItem.list_id, ReadingListItem.position)),
        # The books on the profile's bookcase (the hidden list), in shown order: pinned first.
        ("bookcase_book", select(ReadingListItem.book_id, ReadingListItem.pinned, ReadingListItem.position, Book.title.label("catalogue_title"))
            .join(ReadingList, ReadingList.id == ReadingListItem.list_id).join(Book, Book.id == ReadingListItem.book_id)
            .where(ReadingList.user_id == user_id, ReadingList.kind == "bookcase")
            .order_by(ReadingListItem.pinned.desc(), ReadingListItem.pinned_at, ReadingListItem.position.desc())),
        ("club_post", select(ClubPost.id, ClubPost.parent_id, Club.name.label("club_name"), Book.title.label("book_title"), ClubPost.body,
            ClubPost.created_at, ClubPost.edited_at)
            .join(ClubBook, ClubBook.id == ClubPost.club_book_id).join(Club, Club.id == ClubBook.club_id).join(Book, Book.id == ClubBook.book_id)
            .where(ClubPost.user_id == user_id, ClubPost.deleted_at.is_(None)).order_by(ClubPost.id)),
        ("imported_source", select(ImportedLibraryRecord.id, ImportedLibraryRecord.user_book_id,
            ImportedLibraryRecord.source, ImportedLibraryRecord.scope, ImportedLibraryRecord.context,
            ImportedLibraryRecord.removed, ImportedLibraryRecord.created_at, ImportedLibraryRecord.updated_at)
            .where(ImportedLibraryRecord.user_id == user_id).order_by(ImportedLibraryRecord.id)),
        ("imported_read_link", select(ImportedReadLink.id, ImportedReadLink.record_id,
            ImportedReadLink.user_book_id, ImportedReadLink.attempt_id, ImportedReadLink.removed)
            .where(ImportedReadLink.user_id == user_id).order_by(ImportedReadLink.id)),
    )
    counts = {}
    with engine.connect().execution_options(isolation_level="REPEATABLE READ") as connection:
        with connection.begin():
            connection.execute(text("SET TRANSACTION READ ONLY"))
            connection.execute(text("SET LOCAL statement_timeout = '15s'"))
            connection.execute(text("SET LOCAL idle_in_transaction_session_timeout = '60s'"))
            # Establish the snapshot before yielding any response data.
            connection.execute(text("SELECT 1 FROM user_books WHERE user_id = :owner LIMIT 1"), {"owner": user_id})
            yield _line({"type": "metadata", "format_version": 2, "scope": "reading_library_and_preferences",
                "exported_at": datetime.now(timezone.utc).isoformat(), "consistency": "snapshot"})
            for kind, query in queries:
                count = 0
                with connection.execute(query.execution_options(yield_per=batch_size)) as rows:
                    for row in rows.mappings():
                        if monotonic() > deadline:
                            raise TimeoutError("Reading export exceeded its time budget")
                        values = dict(row)
                        if kind == "preference":
                            values["type"] = values["type"].value
                        yield _line({"type": kind, "data": values})
                        count += 1
                # Optional record kinds extend format 1 without changing the
                # original zero-source library export/count contract.
                if kind != "profile" and (count or kind in ("entry", "reading", "preference")):      # the profile is always there, so it is not counted
                    counts[kind] = count
            yield _line({"type": "complete", "format_version": 2, "counts": counts})
