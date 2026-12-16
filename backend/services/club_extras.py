"""Club extras (pricing build, steps 8-9; approved by Michael, 16 Dec).

- Export club data (free, the owner only): a zip of four CSV files: members, books, meetings and RSVPs, posts. Names and roles only, never
  email addresses, and no reading data beyond what members already share with the club (their posts).
- Past meetings (Club Plus and Club Large): every meeting that is over, newest first. A free club gets none; its owner is offered Club Plus.
  Past books ("Read together") stay free and are not here.
"""
from __future__ import annotations

import csv
import io
import re
import zipfile
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from models import Author, Book, Club, ClubBook, ClubMeeting, ClubMeetingRsvp, ClubMember, ClubPost, User, book_authors
from services import club_meetings, entitlements
from services.clubs import fail, member_of

PAST_LIMIT = 500


def _owner(db: Session, club_id: int, user: User) -> Club:
    if member_of(db, club_id, user).role != "owner":
        raise fail(403, "owner_only")
    return db.get(Club, club_id)


def _names(db: Session, club_id: int) -> dict:
    """Each member's name as the club shows it (name, else @handle, else Member N in join order); never an email address."""
    rows = db.execute(select(ClubMember.user_id, User.display_name, User.handle).join(User, User.id == ClubMember.user_id)
                      .where(ClubMember.club_id == club_id).order_by(ClubMember.joined_at, ClubMember.user_id)).all()
    return {uid: name or (f"@{handle}" if handle else f"Member {n}") for n, (uid, name, handle) in enumerate(rows, 1)}


def export_summary(db: Session, club_id: int, user: User) -> dict:
    """The counts the Export sheet shows next to each file."""
    _owner(db, club_id, user)
    count = lambda query: db.scalar(query) or 0
    return {"members": count(select(func.count()).select_from(ClubMember).where(ClubMember.club_id == club_id)),
            "books": count(select(func.count()).select_from(ClubBook).where(ClubBook.club_id == club_id)),
            "meetings": count(select(func.count()).select_from(ClubMeeting).where(ClubMeeting.club_id == club_id)),
            "posts": count(select(func.count()).select_from(ClubPost).join(ClubBook, ClubBook.id == ClubPost.club_book_id)
                           .where(ClubBook.club_id == club_id, ClubPost.deleted_at.is_(None), ClubPost.hidden_at.is_(None)))}


def _csv(header: list[str], rows) -> bytes:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(header)
    writer.writerows(rows)
    return ("﻿" + out.getvalue()).encode("utf-8")           # a BOM, so spreadsheet apps read the accents right


def _iso(value) -> str:
    return value.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC") if isinstance(value, datetime) else (value.isoformat() if value else "")


def export_filename(club: Club, today=None) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", club.name.lower()).strip("-")[:40] or "club"
    return f"{slug}-{(today or datetime.now(timezone.utc).date()).isoformat()}.zip"


def export_zip(db: Session, club_id: int, user: User) -> tuple[str, bytes]:
    club = _owner(db, club_id, user)
    names = _names(db, club_id)
    members = db.execute(select(ClubMember.user_id, ClubMember.role, ClubMember.joined_at).where(ClubMember.club_id == club_id)
                         .order_by(ClubMember.joined_at, ClubMember.user_id)).all()
    roles = {"owner": "Owner", "admin": "Co-organizer", "member": "Member"}
    authors = (select(func.coalesce(func.string_agg(Author.name, "; "), "")).select_from(book_authors.join(Author))
               .where(book_authors.c.book_id == Book.id).correlate(Book).scalar_subquery())
    books = db.execute(select(Book.title, authors, ClubBook.status, ClubBook.starts_on, ClubBook.ends_on).join(Book, Book.id == ClubBook.book_id)
                       .where(ClubBook.club_id == club_id).order_by(ClubBook.starts_on.nulls_last(), ClubBook.id)).all()
    meetings = db.execute(select(ClubMeeting.id, ClubMeeting.starts_at, ClubMeeting.place, ClubMeeting.link).where(ClubMeeting.club_id == club_id)
                          .order_by(ClubMeeting.starts_at)).all()
    rsvps: dict = {}
    for meeting_id, uid, status in db.execute(select(ClubMeetingRsvp.meeting_id, ClubMeetingRsvp.user_id, ClubMeetingRsvp.status)
                                              .join(ClubMeeting, ClubMeeting.id == ClubMeetingRsvp.meeting_id).where(ClubMeeting.club_id == club_id)):
        rsvps.setdefault(meeting_id, {}).setdefault(status, []).append(names.get(uid, "A former member"))
    parent = aliased(ClubPost)
    posts = db.execute(select(ClubPost.id, ClubPost.created_at, ClubPost.user_id, Book.title, ClubPost.anchor_unit, ClubPost.anchor_value, ClubPost.body,
                              ClubPost.parent_id).join(ClubBook, ClubBook.id == ClubPost.club_book_id).join(Book, Book.id == ClubBook.book_id)
                       .where(ClubBook.club_id == club_id, ClubPost.deleted_at.is_(None), ClubPost.hidden_at.is_(None)).order_by(ClubPost.created_at, ClubPost.id)).all()
    files = {
        "members.csv": _csv(["name", "role", "joined"], [(names[m.user_id], roles.get(m.role, m.role), _iso(m.joined_at)) for m in members]),
        "books.csv": _csv(["title", "authors", "status", "starts_on", "ends_on"], [(b[0], b[1], b[2], _iso(b[3]), _iso(b[4])) for b in books]),
        "meetings.csv": _csv(["starts_at", "place", "link", "going", "maybe", "not_going"],
                             [(_iso(m.starts_at), m.place or "", m.link or "", "; ".join(rsvps.get(m.id, {}).get("going", [])),
                               "; ".join(rsvps.get(m.id, {}).get("maybe", [])), "; ".join(rsvps.get(m.id, {}).get("no", []))) for m in meetings]),
        "posts.csv": _csv(["id", "posted_at", "author", "book", "about", "text", "reply_to"],
                          [(p.id, _iso(p.created_at), names.get(p.user_id, "A former member"), p.title,
                            (f"p. {p.anchor_value}" if p.anchor_unit == "pages" else f"{p.anchor_value}%") if p.anchor_value is not None else "",
                            p.body, p.parent_id or "") for p in posts]),
    }
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return export_filename(club), buffer.getvalue()


def past_meetings(db: Session, club_id: int, user: User) -> dict:
    """Every meeting that is over, newest first, for Club Plus and Club Large. On free: none (the record is kept, only hidden)."""
    member_of(db, club_id, user)
    plan = entitlements.club_plan(db, club_id)
    if not entitlements.is_paid(plan):
        return {"plan": plan, "items": []}
    return {"plan": plan, "items": club_meetings.past_meetings(db, club_id, user, limit=PAST_LIMIT, checked=True)}

