"""Free book clubs (T78A): private, invite-only groups with spoiler-safe discussion.

- Nothing here is public. A club, its members, its posts and its books are visible to its members only (anyone else gets a 404).
- Each plan has a member cap (PLAN_CAPS: free 10, Club Plus 100, Club Large none; services.entitlements.club_plan). The owner may pick a
  smaller size from the plan's SIZE_CHOICES (`member_limit`; NULL means "the plan's limit"). If a plan lapses or the size is lowered nobody
  is removed: new joins simply pause while the club is at or over its cap (`effective_cap`).
- Discussion is spoiler-safe: a post is anchored at the page or percent it is about (by default the poster's own progress) and a
  member who has not reached it sees only a locked stub ("Unlocks at p. 140"). Progress comes from the member's OWN readings of the
  book; nobody's progress is shown to others unless that member opted in.
- Reports: three different members hiding a post until a moderator (owner or admin) reviews it.
Statement counts do not grow with the number of members or posts: every list is one joined query plus at most one for badges
and one for the viewer's progress.
"""
from __future__ import annotations

import re
import secrets
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import String, and_, case, cast, func, literal, or_, select, text, union, update
from sqlalchemy.dialects.postgresql import aggregate_order_by, insert
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session, aliased

from database import settings
from models import (Author, Book, Club, ClubBook, ClubCheckpoint, ClubInvite, ClubMeeting, ClubMember, ClubPost, ClubReport, ClubSuggestion,
                    ReadingAttempt, User, UserBook, book_authors)
from services import billing, entitlements
from services.event_counts import record_event
from services.profile import initials, validate_display_name

FREE_CAP = 10
PLUS_CAP = 100
PLAN_CAPS = {"free": FREE_CAP, "plus": PLUS_CAP, "large": None}          # None: no limit
SIZE_CHOICES = {"free": (5, 10), "plus": (10, 25, 50, 100), "large": (10, 25, 50, 100, None)}     # Michael, 15 Dec
MAX_OWNED = 10
MAX_BOOKS = 50
MAX_CHECKPOINTS = 20
HIDE_AFTER_REPORTS = 3
DUE_SOON_DAYS = 3
MAX_VOTE_AHEAD = timedelta(days=60)
SEEN_EVERY = timedelta(minutes=1)
POST_PAGE = 30
INVITE_DAYS = 14
TOKEN = re.compile(r"^[A-Za-z0-9_-]{20,64}$")
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"        # no 0, O, 1, I or L: easy to read out and to type
CODE_LENGTH = 6
CODE_TRIES = 5
CODE_FORMAT = re.compile(r"^[A-Z0-9]{6}$")
MODS = ("owner", "admin")


def fail(status: int, code: str) -> HTTPException:
    return HTTPException(status, detail={"code": code})


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _count(db: Session, name: str) -> None:
    try:
        record_event(db, name)
    except SQLAlchemyError:
        db.rollback()


def _name(display_name: str | None) -> str:
    return display_name or "A member"


def _initials(name: str | None) -> str:
    """Initials of a shown name; a fallback `@handle` or `Member 3` is read without its @."""
    return initials((name or "").lstrip("@"), "member")


def require_name(db: Session, user: User, display_name: str | None = None) -> None:
    """Clubs need a name: 409 `name_required` when the reader has none. A `display_name` sent with the request is validated and set on
    the user (committed with the caller's transaction) so the app can ask once and retry; a reader who already has a name keeps it."""
    if user.display_name:
        return
    name = validate_display_name(display_name)
    if name is None:
        db.rollback()
        raise fail(409, "name_required")
    user.display_name = name


# --- membership -----------------------------------------------------------------------------------------------------------

def member_of(db: Session, club_id: int, user: User, *, lock: bool = False) -> ClubMember:
    """The reader's membership, or a 404 that does not reveal whether the club exists."""
    query = select(ClubMember).where(ClubMember.club_id == club_id, ClubMember.user_id == getattr(user, "id", user))
    row = db.scalar(query.with_for_update() if lock else query)
    if row is None:
        raise HTTPException(404, detail="Club not found")
    return row


def is_mod(db: Session, club_id: int, member: ClubMember, plan: str | None = None) -> bool:
    """Owner: always. Co-organizer (admin): only while the club is on a paid plan; on free their powers pause (the role is kept, so paying
    again brings them back with nothing rewritten). Only an admin costs a plan lookup."""
    if member.role == "owner":
        return True
    if member.role != "admin":
        return False
    return entitlements.is_paid(entitlements.club_plan(db, club_id) if plan is None else plan)


def acting_role(db: Session, club_id: int, member: ClubMember, plan: str | None = None) -> str:
    """The role a member acts with: a paused co-organizer acts as a member."""
    return "member" if member.role == "admin" and not is_mod(db, club_id, member, plan) else member.role


def moderator(db: Session, club_id: int, user: User) -> ClubMember:
    row = member_of(db, club_id, user)
    if not is_mod(db, club_id, row):
        raise fail(403, "moderators_only")
    return row


def _member_count(db: Session, club_id: int) -> int:
    return db.scalar(select(func.count()).select_from(ClubMember).where(ClubMember.club_id == club_id)) or 0


def effective_cap(db: Session, club: Club, plan: str | None = None) -> int | None:
    """How many members this club may have: the owner's size, capped by the plan (NULL size: the plan's cap). None means no limit (Club
    Large). This is the one place that decides it."""
    plan = entitlements.club_plan(db, club.id) if plan is None else plan
    cap = PLAN_CAPS[plan]
    if club.member_limit is None:
        return cap
    return club.member_limit if cap is None else min(club.member_limit, cap)


def shown_size(club: Club, plan: str) -> int | None:
    """The size the owner sees picked: their own size within the plan's cap, else the plan's cap (None: no limit)."""
    cap = PLAN_CAPS[plan]
    if club.member_limit is None:
        return cap
    return club.member_limit if cap is None else min(club.member_limit, cap)


def _full(db: Session, club: Club, count: int | None = None, plan: str | None = None) -> bool:
    count = _member_count(db, club.id) if count is None else count
    cap = effective_cap(db, club, plan)
    return cap is not None and count >= cap


# --- clubs ---------------------------------------------------------------------------------------------------------------

def create_club(db: Session, user: User, name: str, description: str | None, color: str | None, display_name: str | None = None) -> dict:
    require_name(db, user, display_name)
    owned = db.scalar(select(func.count()).select_from(Club).where(Club.owner_id == user.id)) or 0
    if owned >= MAX_OWNED:
        raise fail(409, "too_many_clubs")
    club = Club(name=name, description=description or None, owner_id=user.id, color=color)
    db.add(club)
    db.flush()
    db.add(ClubMember(club_id=club.id, user_id=user.id, role="owner"))
    db.commit()
    _count(db, "club_created")
    return {"id": club.id, "name": club.name, "description": club.description, "color": club.color, "role": "owner", "member_count": 1, "member_limit": FREE_CAP}


def _best_progress(rows) -> dict:
    """The furthest this reader has got in one book, from their own readings: {finished, pages, percent, total} (None where unknown)."""
    best = {"finished": False, "pages": None, "percent": None, "total": None}
    for state, unit, value, total in rows:
        if state == "finished":
            best["finished"] = True
        if unit is None or value is None:
            continue
        pages = value if unit == "pages" else (round(value * total / 100) if total else None)
        percent = value if unit == "percent" else (value * 100 / total if total else None)
        if pages is not None:
            best["pages"] = max(best["pages"] or 0, pages)
        if percent is not None:
            best["percent"] = max(best["percent"] or 0, percent)
        best["total"] = total or best["total"]
    return best


def _progress_by_book(db: Session, user_id, book_ids) -> dict:
    """The reader's own progress in each of these books, in one statement however many books there are. Each entry is `_best_progress`
    plus `live`: the one reading the members list shows for them ({state, unit, value, total}: a finished reading first, then a live one, then the latest), or None."""
    ids = sorted({b for b in book_ids if b is not None})
    found: dict[int, list] = {}
    if ids:
        for book_id, state, unit, value, total, updated in db.execute(
                select(UserBook.book_id, ReadingAttempt.state, ReadingAttempt.progress_unit, ReadingAttempt.progress_value,
                       func.coalesce(ReadingAttempt.total_pages, Book.page_count), ReadingAttempt.updated_at)
                .join(UserBook, UserBook.id == ReadingAttempt.user_book_id).join(Book, Book.id == UserBook.book_id)
                .where(UserBook.user_id == user_id, UserBook.book_id.in_(ids))):
            found.setdefault(book_id, []).append((state, unit, value, total, updated))
    out = {}
    for book_id in ids:
        rows = found.get(book_id, [])
        out[book_id] = _best_progress([r[:4] for r in rows])
        live = min(rows, key=lambda r: (r[0] != "finished", r[0] not in ("reading", "paused"), -r[4].timestamp() if r[4] else 0), default=None)
        out[book_id]["live"] = {"state": live[0], "unit": live[1], "value": live[2], "total": live[3]} if live else None
    return out


def _new_post_groups(db: Session, user_id, club_id: int | None = None) -> list:
    """New posts since the reader last opened each club (or joined it), not their own, hidden or deleted, in ONE grouped statement across
    all their clubs: one row per (club, book, anchor). Whether a post is unlocked is decided afterwards by `reached`, so the count can
    never include a post the feed would show as locked."""
    since = func.coalesce(ClubMember.last_seen_at, ClubMember.joined_at)
    parent = aliased(ClubPost)
    query = (select(ClubBook.club_id, ClubBook.book_id, Book.page_count, ClubPost.anchor_unit, ClubPost.anchor_value, func.count().label("n"))
             .select_from(ClubMember).join(ClubBook, ClubBook.club_id == ClubMember.club_id).join(Book, Book.id == ClubBook.book_id)
             .join(ClubPost, ClubPost.club_book_id == ClubBook.id).outerjoin(parent, parent.id == ClubPost.parent_id)
             .where(ClubMember.user_id == user_id, ClubPost.created_at > since, ClubPost.user_id != user_id,
                    ClubPost.deleted_at.is_(None), ClubPost.hidden_at.is_(None),
                    or_(parent.id.is_(None), parent.hidden_at.is_(None)))      # a reply follows its post (a deleted post's replies stay)
             .group_by(ClubBook.club_id, ClubBook.book_id, Book.page_count, ClubPost.anchor_unit, ClubPost.anchor_value))
    if club_id is not None:
        query = query.where(ClubMember.club_id == club_id)
    return db.execute(query).all()


def _clubs_with_other_activity(db: Session, user_id) -> set[int]:
    """The reader's clubs where someone else, since the reader last opened the club (or joined it), made a meeting or changed its time,
    suggested a book, added a book or closed the vote, joined the club, or added a reading checkpoint: ONE statement across all their clubs. (New posts are counted separately,
    because whether a post is unlocked depends on the reader's progress.)"""
    me = ClubMember.user_id == user_id
    since = func.coalesce(ClubMember.last_seen_at, ClubMember.joined_at)
    base = lambda column: select(column.label("club_id")).select_from(ClubMember)      # noqa: E731
    meetings = base(ClubMeeting.club_id).join(ClubMeeting, ClubMeeting.club_id == ClubMember.club_id).where(
        me, or_(and_(ClubMeeting.created_at > since, ClubMeeting.created_by.is_distinct_from(user_id)),
                and_(ClubMeeting.updated_at > since, ClubMeeting.updated_by.is_distinct_from(user_id))))
    suggestions = base(ClubSuggestion.club_id).join(ClubSuggestion, ClubSuggestion.club_id == ClubMember.club_id).where(
        me, ClubSuggestion.created_at > since, ClubSuggestion.suggested_by != user_id)
    books = base(ClubBook.club_id).join(ClubBook, ClubBook.club_id == ClubMember.club_id).where(
        me, ClubBook.created_at > since, ClubBook.created_by.is_distinct_from(user_id))
    other = aliased(ClubMember)
    joiners = base(other.club_id).join(other, other.club_id == ClubMember.club_id).where(me, other.joined_at > since, other.user_id != user_id)
    plan = base(ClubBook.club_id).join(ClubBook, ClubBook.club_id == ClubMember.club_id).join(ClubCheckpoint, ClubCheckpoint.club_book_id == ClubBook.id).where(
        me, ClubCheckpoint.created_at > since, ClubCheckpoint.created_by.is_distinct_from(user_id))
    return set(db.scalars(union(meetings, suggestions, books, joiners, plan)))


def _unlocked_counts(groups, progress: dict) -> dict:
    counts: dict[int, int] = {}
    for row in groups:
        if reached(progress.get(row.book_id) or _best_progress([]), row.anchor_unit, row.anchor_value, row.page_count):
            counts[row.club_id] = counts.get(row.club_id, 0) + row.n
    return counts


def _next_unreached(checkpoints: list, progress: dict, page_count: int | None):
    """The first checkpoint (in due-date order) this reader has not reached."""
    return next((cp for cp in checkpoints if not reached(progress, cp["unit"], cp["value"], page_count)), None)


def _due_soon(checkpoint: dict | None, today: date) -> bool:
    """The next unreached checkpoint is due within three days, or is already overdue."""
    return bool(checkpoint and checkpoint["due_on"] is not None and checkpoint["due_on"] <= today + timedelta(days=DUE_SOON_DAYS))


def _my_progress(progress: dict) -> dict | None:
    if progress["finished"]:
        return {"unit": "percent", "value": 100}
    if progress["pages"] is not None:
        return {"unit": "pages", "value": int(progress["pages"])}
    if progress["percent"] is not None:
        return {"unit": "percent", "value": int(progress["percent"])}
    return None


def _checkpoints(db: Session, club_book_ids: list) -> dict[int, list]:
    """The checkpoints of these club books in due-date order, in one statement."""
    found: dict[int, list] = {}
    if club_book_ids:
        for cp in db.scalars(select(ClubCheckpoint).where(ClubCheckpoint.club_book_id.in_(club_book_ids)).order_by(ClubCheckpoint.due_on.nulls_last(), ClubCheckpoint.id)):
            found.setdefault(cp.club_book_id, []).append({"id": cp.id, "unit": cp.unit, "value": cp.value, "due_on": cp.due_on, "label": cp.label})
    return found


def my_clubs(db: Session, user: User) -> list[dict]:
    """The reader's clubs, each with its member count, current book, next checkpoint, own progress and what is new: a fixed number of
    statements (clubs, new posts, progress, checkpoints) however many clubs there are."""
    mine = select(ClubMember.club_id).where(ClubMember.user_id == user.id)
    members = (select(ClubMember.club_id, func.count().label("n")).where(ClubMember.club_id.in_(mine)).group_by(ClubMember.club_id).subquery())
    current = (select(ClubBook.club_id, ClubBook.id.label("club_book_id"), Book.title, Book.id.label("book_id"), Book.cover_image_url, Book.page_count)
               .join(Book, Book.id == ClubBook.book_id).where(ClubBook.status == "current", ClubBook.club_id.in_(mine)).subquery())
    rows = db.execute(select(Club.id, Club.name, Club.description, Club.color, ClubMember.role, members.c.n, current.c.club_book_id, current.c.title,
                             current.c.book_id, current.c.cover_image_url, current.c.page_count)
                      .join(ClubMember, and_(ClubMember.club_id == Club.id, ClubMember.user_id == user.id))
                      .join(members, members.c.club_id == Club.id).outerjoin(current, current.c.club_id == Club.id)
                      .order_by(Club.name, Club.id)).all()
    if not rows:
        return []
    groups = _new_post_groups(db, user.id)
    progress = _progress_by_book(db, user.id, {r.book_id for r in rows} | {g.book_id for g in groups})
    checkpoints = _checkpoints(db, [r.club_book_id for r in rows if r.club_book_id])
    new_posts = _unlocked_counts(groups, progress)
    other_activity = _clubs_with_other_activity(db, user.id)
    today = _now().date()
    meeting_at = club_meetings.next_meeting_at(db, [r.id for r in rows])
    covers = _recent_covers(db, [r.id for r in rows])
    items = []
    for r in rows:
        own = progress.get(r.book_id) if r.club_book_id else None
        next_cp = _next_unreached(checkpoints.get(r.club_book_id, []), own, r.page_count) if own is not None else None
        items.append({"id": r.id, "name": r.name, "description": r.description, "color": r.color, "role": r.role, "member_count": r.n,
                      "current_book": {"club_book_id": r.club_book_id, "book_id": r.book_id, "title": r.title, "cover": r.cover_image_url,
                                       "page_count": r.page_count} if r.club_book_id else None,
                      "next_checkpoint": {k: next_cp[k] for k in ("unit", "value", "due_on", "label")} if next_cp else None,
                      "my_progress": _my_progress(own) if own is not None else None,
                      "new_posts": new_posts.get(r.id, 0), "has_new": new_posts.get(r.id, 0) > 0 or r.id in other_activity,
                      "checkpoint_due_soon": _due_soon(next_cp, today), "next_meeting_at": meeting_at.get(r.id),
                      "recent_covers": covers.get(r.id, [])})
    return items


RECENT_COVERS = 2


def _recent_covers(db: Session, club_ids: list[int]) -> dict[int, list[str]]:
    """The covers of each club's last few finished books (newest first), for the fan behind the club's card: one statement."""
    if not club_ids:
        return {}
    ranked = (select(ClubBook.club_id, Book.cover_image_url,
                     func.row_number().over(partition_by=ClubBook.club_id,
                                            order_by=(ClubBook.ends_on.desc().nulls_last(), ClubBook.id.desc())).label("n"))
              .join(Book, Book.id == ClubBook.book_id)
              .where(ClubBook.club_id.in_(club_ids), ClubBook.status == "past", Book.cover_image_url.is_not(None)).subquery())
    out: dict[int, list[str]] = {}
    for club_id, cover, _ in db.execute(select(ranked).where(ranked.c.n <= RECENT_COVERS).order_by(ranked.c.club_id, ranked.c.n)):
        out.setdefault(club_id, []).append(cover)
    return out


def detail(db: Session, club_id: int, user: User, touch: bool = True) -> dict:
    me = member_of(db, club_id, user)
    club = db.get(Club, club_id)
    club_meetings.close_if_due(db, club_id, club.vote_closes_at)           # a vote whose deadline has passed closes on the first look
    count = _member_count(db, club_id)
    plan = entitlements.club_plan(db, club_id)
    cap = effective_cap(db, club, plan)
    authors = (select(func.coalesce(func.array_agg(aggregate_order_by(Author.name, book_authors.c.author_id)), text("ARRAY[]::text[]")))
               .select_from(book_authors.join(Author)).where(book_authors.c.book_id == Book.id).correlate(Book).scalar_subquery())
    books = db.execute(select(ClubBook, Book.title, Book.cover_image_url, Book.page_count, authors).join(Book, Book.id == ClubBook.book_id)
                       .where(ClubBook.club_id == club_id).order_by(ClubBook.status != "current", ClubBook.starts_on.nulls_last(), ClubBook.id)).all()
    checkpoints = _checkpoints(db, [row[0].id for row in books])
    current = next(((cb, pages) for cb, _, _, pages, _ in books if cb.status == "current"), None)
    groups = _new_post_groups(db, user.id, club_id)
    progress = _progress_by_book(db, user.id, ({current[0].book_id} if current else set()) | {g.book_id for g in groups})
    next_cp = _next_unreached(checkpoints.get(current[0].id, []), progress[current[0].book_id], current[1]) if current else None
    result = {"id": club.id, "name": club.name, "description": club.description, "color": club.color, "created_at": club.created_at,
              "me": {"role": acting_role(db, club_id, me, plan), "role_paused": me.role == "admin" and not entitlements.is_paid(plan),
                     "share_progress": me.share_progress,
                     "progress": progress[current[0].book_id]["live"] if current else None},
              "member_count": count, "club_plus": entitlements.is_paid(plan), "plan": plan, "plan_cap": PLAN_CAPS[plan],
              "billing": {"can_buy": billing.can_buy(user), "plan": billing.club_plan_detail(db, club_id) if me.role == "owner" and entitlements.is_paid(plan) else None},
              "past_meetings": club_meetings.past_meeting_total(db, club_id) if entitlements.is_paid(plan) else None,
              "member_limit": shown_size(club, plan), "size_choices": list(SIZE_CHOICES[plan]), "effective_cap": cap,
              "cap": {"free_limit": FREE_CAP, "full": cap is not None and count >= cap},
              "new_posts": _unlocked_counts(groups, progress).get(club_id, 0), "checkpoint_due_soon": _due_soon(next_cp, _now().date()),
              "vote_closes_at": club.vote_closes_at,
              "next_meeting": club_meetings.next_meeting(db, club_id, user.id, checkpoints.get(current[0].id) if current else None),
              "books": [{"id": cb.id, "book_id": cb.book_id, "title": title, "cover_image_url": cover, "page_count": pages, "status": cb.status,
                         "authors": list(names or []), "starts_on": cb.starts_on, "ends_on": cb.ends_on, "checkpoints": checkpoints.get(cb.id, [])}
                        for cb, title, cover, pages, names in books]}
    sharing = list(db.scalars(select(ClubMember.user_id).where(ClubMember.club_id == club_id, ClubMember.share_progress.is_(True))))
    target = _club_next_checkpoint(checkpoints.get(current[0].id, []), _now().date()) if current else None
    big = current is not None and len(sharing) > DENSITY_FROM
    found = _sharing_attempts(db, sharing, current[0].book_id) if current and sharing and (big or (target is not None and is_mod(db, club_id, me, plan))) else {}
    if big:
        result["progress_summary"] = _progress_summary(found, sharing, current[1], target)
    if is_mod(db, club_id, me, plan):
        result["pulse"] = _pulse(count, result["next_meeting"], current, sharing, found, target)
    now = _now()
    if touch and (me.last_seen_at is None or me.last_seen_at <= now - SEEN_EVERY):      # opening the club is the one write, at most once a minute
        db.execute(update(ClubMember).where(ClubMember.club_id == club_id, ClubMember.user_id == user.id,
                                            or_(ClubMember.last_seen_at.is_(None), ClubMember.last_seen_at <= now - SEEN_EVERY)).values(last_seen_at=now))
        db.commit()
    return result


def _club_next_checkpoint(checkpoints: list, today: date) -> dict | None:
    """The checkpoint the club is heading for: the first due today or later (undated ones after the dated), else the last one."""
    return next((cp for cp in checkpoints if cp["due_on"] is None or cp["due_on"] >= today), checkpoints[-1] if checkpoints else None)


DENSITY_FROM = 12
DENSITY_BINS = 48


def _sharing_attempts(db: Session, sharing: list, book_id: int) -> dict:
    """The readings of the club book by the members who share progress, in one statement however many: {user_id: [(state, unit, value, total)]}."""
    found: dict = {}
    for user_id, state, unit, value, total in db.execute(
            select(UserBook.user_id, ReadingAttempt.state, ReadingAttempt.progress_unit, ReadingAttempt.progress_value,
                   func.coalesce(ReadingAttempt.total_pages, Book.page_count))
            .join(UserBook, UserBook.id == ReadingAttempt.user_book_id).join(Book, Book.id == UserBook.book_id)
            .where(UserBook.user_id.in_(sharing), UserBook.book_id == book_id)):
        found.setdefault(user_id, []).append((state, unit, value, total))
    return found


def _progress_summary(found: dict, sharing: list, page_count: int | None, target: dict | None = None) -> dict:
    """How far along the members who share are, as counts in 48 equal bins (finished is the last): for clubs too big to draw one dot each.
    `past_target` is how many of them are at or past the club's current target (None when there is no target)."""
    bins = [0] * DENSITY_BINS
    for user_id in sharing:
        best = _best_progress(found.get(user_id, []))
        if best["finished"]:
            fraction = 1.0
        elif best["percent"] is not None:
            fraction = best["percent"] / 100
        elif best["pages"] is not None and page_count:
            fraction = best["pages"] / page_count
        else:
            continue
        bins[min(DENSITY_BINS - 1, int(max(0.0, min(1.0, fraction)) * DENSITY_BINS))] += 1
    past = None if target is None else sum(reached(_best_progress(found.get(u, [])), target["unit"], target["value"], page_count) for u in sharing)
    return {"sharing": len(sharing), "bins": bins, "past_target": past}


def _pulse(count: int, meeting: dict | None, current, sharing: list, found: dict, target: dict | None) -> dict:
    """Group counts for the organisers, never anyone's name or id: how many answered the next meeting, how many share progress and how many of
    those have reached the next checkpoint (None when there is none)."""
    reached_next = None if target is None else sum(reached(_best_progress(found.get(u, [])), target["unit"], target["value"], current[1]) for u in sharing)
    return {"answered": sum(meeting["counts"].values()) if meeting else 0, "members": count, "sharing": len(sharing), "sharing_reached_next": reached_next}


def update_club(db: Session, club_id: int, user: User, changes: dict) -> dict:
    me = moderator(db, club_id, user)
    if "member_limit" in changes and me.role != "owner":
        raise fail(403, "owner_only")                   # only the owner sets the size; admins may edit the rest
    club = db.get(Club, club_id)
    if "member_limit" in changes:
        plan = entitlements.club_plan(db, club_id)
        if changes["member_limit"] not in SIZE_CHOICES[plan] and changes["member_limit"] is not None:
            raise fail(409, "size_not_in_plan")
        if changes["member_limit"] == PLAN_CAPS[plan]:
            changes = {**changes, "member_limit": None}         # the plan's top size is stored as "the plan's limit"
    deadline = changes.get("vote_closes_at")
    if deadline is not None and not _now() < deadline <= _now() + MAX_VOTE_AHEAD:
        raise fail(422, "invalid_vote_deadline")
    for key in ("name", "description", "color", "member_limit", "vote_closes_at"):
        if key in changes:
            setattr(club, key, changes[key] if key in ("name", "member_limit", "vote_closes_at") else (changes[key] or None))      # lowering the limit never removes anyone
    db.commit()
    plan = entitlements.club_plan(db, club_id)
    return {"id": club.id, "name": club.name, "description": club.description, "color": club.color, "member_limit": shown_size(club, plan),
            "plan": plan, "vote_closes_at": club.vote_closes_at}


def delete_club(db: Session, club_id: int, user: User) -> None:
    me = member_of(db, club_id, user)
    if me.role != "owner":
        raise fail(403, "owner_only")
    billing.cancel_club_now(db, club_id)            # the club is gone: its plan is cancelled at once; the record stays (club_id becomes NULL)
    try:
        db.delete(db.get(Club, club_id))
        db.commit()
    except IntegrityError:
        db.rollback()
        raise fail(409, "club_has_billing_history") from None


# --- members -----------------------------------------------------------------------------------------------------------------

def _progress_rows(db: Session, user_ids: list, book_id: int | None) -> dict:
    """For members who opted in: their reading of the current club book (a finished one first, then the live one), in one statement."""
    if not user_ids or book_id is None:
        return {}
    rows = db.execute(select(UserBook.user_id, ReadingAttempt.state, ReadingAttempt.progress_unit, ReadingAttempt.progress_value)
                      .join(UserBook, UserBook.id == ReadingAttempt.user_book_id)
                      .where(UserBook.user_id.in_(user_ids), UserBook.book_id == book_id)
                      .order_by(UserBook.user_id, case((ReadingAttempt.state == "finished", 0), (ReadingAttempt.state.in_(("reading", "paused")), 1), else_=2),
                                ReadingAttempt.updated_at.desc())).all()
    found: dict = {}
    for user_id, state, unit, value in rows:
        found.setdefault(user_id, {"state": state, "unit": unit, "value": value})
    return found


def members(db: Session, club_id: int, user: User) -> list[dict]:
    me = member_of(db, club_id, user)
    found = db.execute(select(ClubMember, User.display_name, User.handle).join(User, User.id == ClubMember.user_id)
                       .where(ClubMember.club_id == club_id).order_by(ClubMember.joined_at, ClubMember.user_id)).all()
    # a legacy member without a name shows as their @handle, else as `Member N` (N = join order in this club)
    rows = [(m, display_name or (f"@{handle}" if handle else f"Member {n}")) for n, (m, display_name, handle) in enumerate(found, 1)]
    book_id = db.scalar(select(ClubBook.book_id).where(ClubBook.club_id == club_id, ClubBook.status == "current"))
    sharing = [m.user_id for m, _ in rows if m.share_progress or m.user_id == user.id]
    progress = _progress_rows(db, sharing, book_id)
    patrons = entitlements.patron_ids(db, [m.user_id for m, _ in rows])
    rsvps = club_meetings.member_rsvps(db, club_id)
    paused = any(m.role == "admin" for m, _ in rows) and not entitlements.is_paid(entitlements.club_plan(db, club_id))
    return [{"user_id": m.user_id, "name": _name(display_name), "initials": _initials(display_name), "role": m.role,
             "role_paused": paused and m.role == "admin",
             "joined_at": m.joined_at, "patron": m.user_id in patrons, "me": m.user_id == user.id, "rsvp": rsvps.get(m.user_id),
             "shares_progress": m.share_progress,
             "progress": progress.get(m.user_id) if (m.share_progress or m.user_id == user.id) else None} for m, display_name in rows]


def set_my_sharing(db: Session, club_id: int, user: User, share: bool) -> dict:
    me = member_of(db, club_id, user, lock=True)
    me.share_progress = share
    db.commit()
    return {"share_progress": me.share_progress}


def change_role(db: Session, club_id: int, user: User, target_id, role: str) -> dict:
    me = member_of(db, club_id, user)
    if me.role != "owner":
        raise fail(403, "owner_only")
    target = member_of(db, club_id, target_id)
    if target.role == "owner":
        raise fail(409, "owner_role_fixed")
    if role == "admin" and target.role != "admin" and not entitlements.is_paid(entitlements.club_plan(db, club_id)):
        raise fail(409, "plan_required")                # co-organizers come with Club Plus and Club Large; making one a member is always allowed
    target.role = role
    db.commit()
    return {"role": target.role}


def remove_member(db: Session, club_id: int, user: User, target_id) -> None:
    me = moderator(db, club_id, user)
    target = member_of(db, club_id, target_id)
    if target.user_id == user.id:
        raise fail(409, "use_leave")
    if target.role == "owner" or (target.role == "admin" and me.role != "owner"):
        raise fail(403, "not_allowed")
    club_meetings.drop_member_activity(db, club_id, target.user_id)
    db.delete(target)
    db.commit()


def pass_ownership(db: Session, club: Club, successor: ClubMember) -> None:
    """Make `successor` the owner. The one place that does it (leave, hand-over and Delete account). The previous owner's membership must
    already be removed or demoted and flushed first: a club has exactly one owner."""
    successor.role = "owner"
    club.owner_id = successor.user_id


def _lock_members(db: Session, club_id: int, user_ids: list) -> dict:
    """The club row, then these members' rows, locked in that fixed order and freshly read, so two hand-overs cannot both succeed."""
    club = db.scalar(select(Club).where(Club.id == club_id).with_for_update().execution_options(populate_existing=True))
    rows = db.scalars(select(ClubMember).where(ClubMember.club_id == club_id, ClubMember.user_id.in_(user_ids)).order_by(ClubMember.user_id)
                      .with_for_update().execution_options(populate_existing=True)).all()
    return {"club": club, **{m.user_id: m for m in rows}}


def transfer_owner(db: Session, club_id: int, user: User, target_id) -> list[dict]:
    """The owner hands the club to a current member; the old owner stays on as an admin."""
    if member_of(db, club_id, user).role != "owner":
        raise fail(403, "owner_only")
    locked = _lock_members(db, club_id, [user.id, target_id])
    me, target = locked.get(user.id), locked.get(target_id)
    if me is None or me.role != "owner":
        db.rollback()
        raise fail(403, "owner_only")
    if target is None:
        db.rollback()
        raise fail(409, "not_a_member")
    if target.user_id == user.id:
        db.rollback()
        raise fail(409, "already_owner")
    me.role = "admin"
    db.flush()                                      # one owner at a time: demote before promoting
    pass_ownership(db, locked["club"], target)
    billing.end_at_period_end(db, club_id, user.id)  # the old owner stops paying after the period they paid for; the new owner may take it over
    db.commit()
    return members(db, club_id, user)


def leave(db: Session, club_id: int, user: User, successor_id=None) -> None:
    """A member leaves. The owner may leave only by naming a current member as the new owner; alone, they cannot (delete the club instead)."""
    me = member_of(db, club_id, user)
    if me.role == "owner":
        count = _member_count(db, club_id)
        if count < 2:
            raise fail(409, "only_member")
        if successor_id is None:
            raise fail(422, "successor_required")
        locked = _lock_members(db, club_id, [user.id, successor_id])
        me, successor = locked.get(user.id), locked.get(successor_id)
        if me is None or me.role != "owner":
            db.rollback()
            raise fail(403, "owner_only")
        if successor is None or successor.user_id == user.id:
            db.rollback()
            raise fail(409, "not_a_member")
        club_meetings.drop_member_activity(db, club_id, me.user_id)
        db.delete(me)
        db.flush()
        pass_ownership(db, locked["club"], successor)
        billing.end_at_period_end(db, club_id, user.id)   # the plan runs to the end of the period already paid for, then ends
        db.commit()
        return
    club_meetings.drop_member_activity(db, club_id, me.user_id)
    db.delete(me)
    db.commit()


# --- invites ---------------------------------------------------------------------------------------------------------------------

def _invite_state(invite: ClubInvite, now: datetime) -> str:
    if invite.revoked_at is not None:
        return "revoked"
    if invite.expires_at <= now:
        return "expired"
    if invite.max_uses is not None and invite.uses >= invite.max_uses:
        return "used_up"
    return "active"


def _new_code() -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))


def _fill_missing_codes(db: Session, club_id: int) -> None:
    """Gives each live invite of this club that has no code a random one (invites made before codes existed). Always random from `secrets`, never
    worked out from anything a reader of the repo could recompute. A collision with another live code retries; if every try collides the invite
    simply stays without a code until the next time."""
    missing = db.scalars(select(ClubInvite).where(ClubInvite.club_id == club_id, ClubInvite.code.is_(None), ClubInvite.revoked_at.is_(None),
                                                  ClubInvite.expires_at > _now()).order_by(ClubInvite.created_at, ClubInvite.id).with_for_update()).all()
    for invite in missing:
        for _ in range(CODE_TRIES):
            try:
                with db.begin_nested():
                    invite.code = _new_code()
                    db.flush()
                break
            except IntegrityError:
                continue
    if missing:
        db.commit()


def create_invite(db: Session, club_id: int, user: User, expires_in_days: int, max_uses: int | None) -> dict:
    moderator(db, club_id, user)
    _fill_missing_codes(db, club_id)
    token = secrets.token_urlsafe(32)
    for _ in range(CODE_TRIES):
        invite = ClubInvite(token=token, code=_new_code(), club_id=club_id, created_by=user.id, expires_at=_now() + timedelta(days=expires_in_days), max_uses=max_uses)
        try:
            with db.begin_nested():                 # a collision with another live code undoes only this attempt
                db.add(invite)
                db.flush()
            break
        except IntegrityError:
            continue
    else:
        db.rollback()
        raise fail(503, "try_again")
    db.commit()
    base = (settings.frontend_base_url or "https://bookvane.me").rstrip("/")
    return {"id": invite.id, "url": f"{base}/c/{token}?ref=club", "code": invite.code, "expires_at": invite.expires_at, "max_uses": invite.max_uses}


def list_invites(db: Session, club_id: int, user: User) -> list[dict]:
    moderator(db, club_id, user)
    _fill_missing_codes(db, club_id)
    now = _now()
    return [{"id": i.id, "code": i.code, "created_at": i.created_at, "expires_at": i.expires_at, "max_uses": i.max_uses, "uses": i.uses, "state": _invite_state(i, now)}
            for i in db.scalars(select(ClubInvite).where(ClubInvite.club_id == club_id).order_by(ClubInvite.created_at.desc()).limit(50))]


def revoke_invite(db: Session, club_id: int, user: User, invite_id) -> None:
    moderator(db, club_id, user)
    invite = db.scalar(select(ClubInvite).where(ClubInvite.id == invite_id, ClubInvite.club_id == club_id))
    if invite is None:
        raise HTTPException(404, detail="Invite not found")
    invite.revoked_at = invite.revoked_at or _now()
    db.commit()


def _valid_invite(db: Session, token: str, *, lock: bool = False) -> ClubInvite:
    if not TOKEN.match(token or ""):
        raise HTTPException(404, detail="Not found")
    query = select(ClubInvite).where(ClubInvite.token == token)
    invite = db.scalar(query.with_for_update() if lock else query)
    if invite is None or _invite_state(invite, _now()) != "active":
        raise HTTPException(404, detail="Not found")
    return invite


def invite_preview(db: Session, token: str) -> dict:
    """What the invite page may show before joining: the club's name, description, colour, the owner's display name and the current
    book, never its members, emails or discussion."""
    return _preview(db, _valid_invite(db, token))


def code_preview(db: Session, code: str) -> dict:
    """The same preview from a short code, plus the token so the page can go on to the normal join. Case, dashes and spaces are ignored; anything
    that does not lead to a live invite is the same plain 404, whatever the reason."""
    normal = re.sub(r"[\s-]", "", code or "").upper()
    invite = db.scalar(select(ClubInvite).where(ClubInvite.code == normal, ClubInvite.revoked_at.is_(None))) if CODE_FORMAT.match(normal) else None
    if invite is None or _invite_state(invite, _now()) != "active":
        raise HTTPException(404, detail="Not found")
    return {**_preview(db, invite), "token": invite.token}


def _preview(db: Session, invite: ClubInvite) -> dict:
    club = db.get(Club, invite.club_id)
    count = _member_count(db, club.id)
    owner_name = db.scalar(select(User.display_name).where(User.id == club.owner_id))
    authors = (select(func.coalesce(func.array_agg(aggregate_order_by(Author.name, book_authors.c.author_id)), text("ARRAY[]::text[]")))
               .select_from(book_authors.join(Author)).where(book_authors.c.book_id == Book.id).correlate(Book).scalar_subquery())
    current = db.execute(select(Book.id, Book.title, Book.cover_image_url, authors).join(ClubBook, ClubBook.book_id == Book.id)
                         .where(ClubBook.club_id == club.id, ClubBook.status == "current").order_by(ClubBook.id).limit(1)).first()
    plan = entitlements.club_plan(db, club.id)
    return {"name": club.name, "description": club.description, "color": club.color, "member_count": count, "full": _full(db, club, count, plan),
            "member_limit": shown_size(club, plan), "effective_cap": effective_cap(db, club, plan), "owner_name": owner_name or "A reader",
            "current_book": {"book_id": current[0], "title": current[1], "cover_image_url": current[2], "authors": list(current[3] or [])} if current else None,
            "next_meeting": club_meetings.next_meeting_preview(db, club.id)}


def join(db: Session, user: User, token: str, display_name: str | None = None) -> dict:
    invite = _valid_invite(db, token, lock=True)
    club = db.scalar(select(Club).where(Club.id == invite.club_id).with_for_update())     # one join at a time per club: the cap holds
    existing = db.get(ClubMember, (club.id, user.id))
    if existing is not None:
        db.rollback()
        return {"id": club.id, "name": club.name, "joined": False}
    require_name(db, user, display_name)
    if _full(db, club):
        db.rollback()
        raise fail(409, "club_full")
    db.add(ClubMember(club_id=club.id, user_id=user.id, role="member"))
    invite.uses += 1
    db.commit()
    _count(db, "club_joined")
    return {"id": club.id, "name": club.name, "joined": True}


# --- books and checkpoints ---------------------------------------------------------------------------------------------------------

def _club_book(db: Session, club_id: int, club_book_id: int) -> ClubBook:
    row = db.scalar(select(ClubBook).where(ClubBook.id == club_book_id, ClubBook.club_id == club_id).with_for_update())
    if row is None:
        raise HTTPException(404, detail="Club book not found")
    return row


def _make_current(db: Session, club_id: int, except_id: int | None) -> None:
    query = update(ClubBook).where(ClubBook.club_id == club_id, ClubBook.status == "current")
    if except_id is not None:
        query = query.where(ClubBook.id != except_id)
    db.execute(query.values(status="past"))


def add_book(db: Session, club_id: int, user: User, data: dict) -> dict:
    moderator(db, club_id, user)
    if db.get(Book, data["book_id"]) is None:
        raise HTTPException(404, detail="Book not found")
    if (db.scalar(select(func.count()).select_from(ClubBook).where(ClubBook.club_id == club_id)) or 0) >= MAX_BOOKS:
        raise fail(409, "too_many_books")
    if data["status"] == "current":
        _make_current(db, club_id, None)
        db.flush()
    row = ClubBook(club_id=club_id, book_id=data["book_id"], status=data["status"], starts_on=data.get("starts_on"), ends_on=data.get("ends_on"),
               created_by=user.id)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise fail(422, "invalid_dates") from None
    return {"id": row.id, "book_id": row.book_id, "status": row.status, "starts_on": row.starts_on, "ends_on": row.ends_on}


def update_book(db: Session, club_id: int, user: User, club_book_id: int, changes: dict) -> dict:
    moderator(db, club_id, user)
    row = _club_book(db, club_id, club_book_id)
    if changes.get("status") == "current":
        _make_current(db, club_id, row.id)
        db.flush()
    for key in ("status", "starts_on", "ends_on"):
        if key in changes:
            setattr(row, key, changes[key])
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise fail(422, "invalid_dates") from None
    return {"id": row.id, "status": row.status, "starts_on": row.starts_on, "ends_on": row.ends_on}


def advance_book(db: Session, club_id: int, user: User, club_book_id: int, next_id: int | None) -> dict:
    """Finish the current book and, if asked, start the next one, in one transaction (a moderator only). A retry of the same call is safe:
    it changes nothing and returns the club as it now stands; any other advance of a book that is not current is a 409."""
    moderator(db, club_id, user)
    ids = sorted({club_book_id} | ({next_id} if next_id is not None else set()))
    rows = {cb.id: cb for cb in db.scalars(select(ClubBook).where(ClubBook.club_id == club_id, ClubBook.id.in_(ids)).order_by(ClubBook.id).with_for_update())}
    row, following = rows.get(club_book_id), (rows.get(next_id) if next_id is not None else None)
    if row is None or (next_id is not None and following is None):
        raise HTTPException(404, detail="Club book not found")
    if row.status != "current":
        if row.status == "past" and following is not None and following.status == "current":
            db.rollback()
            return detail(db, club_id, user, touch=False)
        raise fail(409, "not_current")
    if following is not None and following.status != "upcoming":
        raise fail(409, "next_not_upcoming")
    today = _now().date()
    row.status = "past"
    row.ends_on = row.ends_on or (max(today, row.starts_on) if row.starts_on else today)
    if following is not None:
        db.flush()                                      # retire the old book first: a club has one current book
        following.status = "current"
        following.starts_on = following.starts_on or (min(today, following.ends_on) if following.ends_on else today)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise fail(422, "invalid_dates") from None
    return detail(db, club_id, user, touch=False)


def delete_book(db: Session, club_id: int, user: User, club_book_id: int) -> None:
    moderator(db, club_id, user)
    db.delete(_club_book(db, club_id, club_book_id))
    db.commit()


def add_checkpoint(db: Session, club_id: int, user: User, club_book_id: int, data: dict) -> dict:
    moderator(db, club_id, user)
    _club_book(db, club_id, club_book_id)
    if (db.scalar(select(func.count()).select_from(ClubCheckpoint).where(ClubCheckpoint.club_book_id == club_book_id)) or 0) >= MAX_CHECKPOINTS:
        raise fail(409, "too_many_checkpoints")
    row = ClubCheckpoint(club_book_id=club_book_id, created_by=user.id, **data)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise fail(422, "invalid_checkpoint") from None
    return {"id": row.id, "unit": row.unit, "value": row.value, "due_on": row.due_on, "label": row.label}


def delete_checkpoint(db: Session, club_id: int, user: User, club_book_id: int, checkpoint_id: int) -> None:
    moderator(db, club_id, user)
    _club_book(db, club_id, club_book_id)
    row = db.scalar(select(ClubCheckpoint).where(ClubCheckpoint.id == checkpoint_id, ClubCheckpoint.club_book_id == club_book_id))
    if row is None:
        raise HTTPException(404, detail="Checkpoint not found")
    db.delete(row)
    db.commit()


def _book_item(db: Session, club_book_id: int) -> dict:
    """One club book in the shape `detail` lists it, checkpoints included."""
    authors = (select(func.coalesce(func.array_agg(aggregate_order_by(Author.name, book_authors.c.author_id)), text("ARRAY[]::text[]")))
               .select_from(book_authors.join(Author)).where(book_authors.c.book_id == Book.id).correlate(Book).scalar_subquery())
    cb, title, cover, pages, names = db.execute(select(ClubBook, Book.title, Book.cover_image_url, Book.page_count, authors)
                                                 .join(Book, Book.id == ClubBook.book_id).where(ClubBook.id == club_book_id)).one()
    return {"id": cb.id, "book_id": cb.book_id, "title": title, "cover_image_url": cover, "page_count": pages, "status": cb.status, "authors": list(names or []),
            "starts_on": cb.starts_on, "ends_on": cb.ends_on, "checkpoints": _checkpoints(db, [cb.id]).get(cb.id, [])}


def save_plan(db: Session, club_id: int, user: User, club_book_id: int, data: dict) -> dict:
    """Replace a club book's whole reading plan (checkpoints and end date) in one transaction under a lock on the book. Any invalid part changes
    nothing. Saving the plan as it already is writes nothing, so it never lights anyone's "something new" dot; rows that are unchanged are kept."""
    moderator(db, club_id, user)
    row = _club_book(db, club_id, club_book_id)
    wanted = [(c["unit"], c["value"], c["due_on"], c["label"]) for c in data["checkpoints"]]
    if len(wanted) > MAX_CHECKPOINTS:
        db.rollback()
        raise fail(409, "too_many_checkpoints")
    ends_on = data.get("ends_on")
    if ends_on is not None and row.starts_on is not None and ends_on < row.starts_on:
        db.rollback()
        raise fail(422, "invalid_dates")
    have = {}
    for cp in db.scalars(select(ClubCheckpoint).where(ClubCheckpoint.club_book_id == club_book_id).order_by(ClubCheckpoint.id)):
        have.setdefault((cp.unit, cp.value, cp.due_on, cp.label), []).append(cp)
    keep = dict.fromkeys(have, 0)
    to_add = []
    for key in wanted:
        if keep.get(key, 0) < len(have.get(key, [])):
            keep[key] += 1
        else:
            to_add.append(key)
    to_drop = [cp for key, rows in have.items() for cp in rows[keep[key]:]]
    if not to_add and not to_drop and ends_on == row.ends_on:
        db.rollback()                                       # nothing to write: release the lock and say so
        return _book_item(db, club_book_id)
    for cp in to_drop:
        db.delete(cp)
    db.flush()
    db.add_all(ClubCheckpoint(club_book_id=club_book_id, unit=u, value=v, due_on=d, label=l, created_by=user.id) for u, v, d, l in to_add)
    row.ends_on = ends_on
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise fail(422, "invalid_checkpoint") from None
    return _book_item(db, club_book_id)


# --- spoiler-safe discussion ------------------------------------------------------------------------------------------------------------

def viewer_progress(db: Session, user_id, book_id: int) -> dict:
    """How far this reader is in the book, from their own readings: {finished, pages, percent} (None where unknown). One statement."""
    rows = db.execute(select(ReadingAttempt.state, ReadingAttempt.progress_unit, ReadingAttempt.progress_value,
                             func.coalesce(ReadingAttempt.total_pages, Book.page_count))
                      .join(UserBook, UserBook.id == ReadingAttempt.user_book_id).join(Book, Book.id == UserBook.book_id)
                      .where(UserBook.user_id == user_id, UserBook.book_id == book_id)).all()
    return _best_progress(rows)


def reached(progress: dict, unit: str | None, value: int | None, page_count: int | None = None) -> bool:
    """Has the reader got to this anchor? No anchor (or the very start) is open to everyone; a finished reader sees everything."""
    if unit is None or not value:
        return True
    if progress["finished"]:
        return True
    if unit == "pages":
        have = progress["pages"]
        if have is None and progress["percent"] is not None and page_count:
            have = progress["percent"] * page_count / 100
        return have is not None and have >= value
    have = progress["percent"]
    if have is None and progress["pages"] is not None and page_count:
        have = progress["pages"] * 100 / page_count
    return have is not None and have >= value


def _post_view(post: ClubPost, name: str | None, user_id, patrons: set, count: int | None = None, role: str | None = None) -> dict:
    """A readable post, or (when it has a parent) a reply: the same shape, but a reply has no anchor of its own. `role` is the author's role in the
    club, None once they have left."""
    return {"id": post.id, "body": post.body,
            "author": {"name": _name(name), "initials": _initials(name), "patron": post.user_id in patrons, "role": role},
            "mine": post.user_id == user_id, **({} if post.parent_id is not None else {"anchor": {"unit": post.anchor_unit, "value": post.anchor_value} if post.anchor_unit else None}),
            "created_at": post.created_at, "edited_at": post.edited_at, **({"report_count": count, "hidden": post.hidden_at is not None} if count is not None else {})}


REPLIES_SHOWN = 3
REPLY_PAGE = 30


def _author_rows(club_id: int, count_reports: bool = True):
    """The columns every post list reads: the post, its author's name, its reports and the author's role in this club (NULL once they left)."""
    numbered = (select(ClubMember.user_id.label("user_id"), func.row_number().over(order_by=(ClubMember.joined_at, ClubMember.user_id)).label("n"))
                .where(ClubMember.club_id == club_id).subquery())      # join order, for `Member N`, in this same statement
    shown = func.coalesce(func.nullif(User.display_name, ""), case((User.handle.is_not(None), literal("@") + User.handle)),
                          case((numbered.c.n.is_not(None), literal("Member ") + cast(numbered.c.n, String)))).label("display_name")
    return (select(ClubPost, shown, func.count(ClubReport.post_id).label("reports"), ClubMember.role)
            .outerjoin(User, User.id == ClubPost.user_id).outerjoin(ClubReport, ClubReport.post_id == ClubPost.id)
            .outerjoin(ClubMember, and_(ClubMember.club_id == club_id, ClubMember.user_id == ClubPost.user_id))
            .outerjoin(numbered, numbered.c.user_id == ClubPost.user_id)
            .group_by(ClubPost.id, User.display_name, User.handle, numbered.c.n, ClubMember.role))


def _readable(post: ClubPost, viewer_id, mod: bool, progress: dict, page_count: int | None) -> bool:
    """May this viewer read the post (and so its replies)? Moderators and the author always; others only when it is not hidden and they have reached it."""
    if mod or post.user_id == viewer_id:
        return True
    return post.hidden_at is None and reached(progress, post.anchor_unit, post.anchor_value, page_count)


def _first_replies(db: Session, club_id: int, parent_ids: list, mod: bool) -> dict:
    """The first three replies (oldest first) of each of these posts and how many each has, in ONE statement however many posts."""
    if not parent_ids:
        return {}
    visible = [ClubPost.parent_id.in_(parent_ids), ClubPost.deleted_at.is_(None)] + ([] if mod else [ClubPost.hidden_at.is_(None)])
    ranked = _author_rows(club_id).where(*visible).add_columns(
        func.row_number().over(partition_by=ClubPost.parent_id, order_by=ClubPost.id).label("n"),
        func.count().over(partition_by=ClubPost.parent_id).label("total")).subquery()
    found: dict = {}
    for row in db.execute(select(ranked).where(ranked.c.n <= REPLIES_SHOWN).order_by(ranked.c.parent_id, ranked.c.n)).mappings():
        found.setdefault(row["parent_id"], {"total": row["total"], "rows": []})["rows"].append(row)
    return found


def list_posts(db: Session, club_id: int, user: User, club_book_id: int, before: int | None = None, limit: int = POST_PAGE) -> dict:
    me = member_of(db, club_id, user)
    cb = db.execute(select(ClubBook.book_id, Book.page_count).join(Book, Book.id == ClubBook.book_id)
                    .where(ClubBook.id == club_book_id, ClubBook.club_id == club_id)).first()
    if cb is None:
        raise HTTPException(404, detail="Club book not found")
    mod = is_mod(db, club_id, me)
    reply = aliased(ClubPost)
    live_reply = select(reply.id).where(reply.parent_id == ClubPost.id, reply.deleted_at.is_(None), *([] if mod else [reply.hidden_at.is_(None)])).exists()
    query = (_author_rows(club_id).where(ClubPost.club_book_id == club_book_id, ClubPost.parent_id.is_(None), or_(ClubPost.deleted_at.is_(None), live_reply))
             .order_by(ClubPost.id.desc()).limit(limit + 1))
    if before is not None:
        query = query.where(ClubPost.id < before)
    rows = db.execute(query).all()
    page, more = rows[:limit], len(rows) > limit
    pinned = db.execute(query.where(ClubPost.pinned_at.is_not(None)).order_by(None).limit(1)).first() if before is None else None
    progress = viewer_progress(db, user.id, cb.book_id)
    readable = [row[0].id for row in page if _readable(row[0], user.id, mod, progress, cb.page_count)]
    replies = _first_replies(db, club_id, readable, mod)
    patrons = entitlements.patron_ids(db, {post.user_id for post, *_ in page + ([pinned] if pinned else []) if post.user_id}
                                      | {r["user_id"] for found in replies.values() for r in found["rows"]})

    def show(post, name, reports, role, with_replies=False):       # the one rule for the feed and for the pinned post: hidden, locked, or readable
        if post.hidden_at is not None and not mod:
            return {"id": post.id, "hidden": True}
        if post.user_id != user.id and not mod and not reached(progress, post.anchor_unit, post.anchor_value, cb.page_count):
            return {"id": post.id, "locked": True, "unlocks_at": {"unit": post.anchor_unit, "value": post.anchor_value}, "created_at": post.created_at,
                    **({"deleted": True} if post.deleted_at is not None else {"author": {"name": _name(name)}})}
        view = _post_view(post, name, user.id, patrons, reports if mod else None, role)
        if post.deleted_at is not None:      # a placeholder that keeps its replies in place: no body, no author, only the flag
            view = {"id": post.id, "deleted": True, "mine": False, "anchor": view["anchor"], "created_at": post.created_at}
        if with_replies:
            found = replies.get(post.id, {"total": 0, "rows": []})
            view["reply_count"] = found["total"]
            view["replies"] = [_post_view(ClubPost(**{k: r[k] for k in ("id", "user_id", "body", "parent_id", "created_at", "edited_at", "hidden_at")}),
                                          r["display_name"], user.id, patrons, r["reports"] if mod else None, r["role"]) for r in found["rows"]]
        return view

    result = {"items": [show(*row, with_replies=True) for row in page], "next_before": page[-1][0].id if more and page else None}
    if before is None:
        result["pinned"] = show(*pinned, with_replies=True) if pinned else None
    return result


def _readable_parent(db: Session, club_id: int, user: User, post_id: int, *, lock: bool = False, allow_deleted: bool = False):
    """The top-level post a reply belongs to, and whether this viewer may read it: 404 when they may not, or it is deleted (unless `allow_deleted`: its
    replies may still be read), or it is not in this club."""
    me = member_of(db, club_id, user)
    query = (select(ClubPost, ClubBook.book_id, Book.page_count).join(ClubBook, ClubBook.id == ClubPost.club_book_id).join(Book, Book.id == ClubBook.book_id)
             .where(ClubPost.id == post_id, ClubBook.club_id == club_id, *([] if allow_deleted else [ClubPost.deleted_at.is_(None)])))
    row = db.execute(query.with_for_update(of=ClubPost) if lock else query).first()
    if row is None:
        raise HTTPException(404, detail="Post not found")
    post, book_id, page_count = row
    if not _readable(post, user.id, is_mod(db, club_id, me), viewer_progress(db, user.id, book_id), page_count):
        raise HTTPException(404, detail="Post not found")
    return post, me


def list_replies(db: Session, club_id: int, user: User, post_id: int, after: int | None = None, limit: int = REPLY_PAGE) -> dict:
    """The replies of one post, oldest first, a page at a time (`after` is the id of the last one already seen)."""
    post, me = _readable_parent(db, club_id, user, post_id, allow_deleted=True)
    if post.parent_id is not None:
        raise HTTPException(404, detail="Post not found")
    mod = is_mod(db, club_id, me)
    query = _author_rows(club_id).where(ClubPost.parent_id == post_id, ClubPost.deleted_at.is_(None)).order_by(ClubPost.id).limit(limit + 1)
    if not mod:
        query = query.where(ClubPost.hidden_at.is_(None))
    if after is not None:
        query = query.where(ClubPost.id > after)
    rows = db.execute(query).all()
    page, more = rows[:limit], len(rows) > limit
    patrons = entitlements.patron_ids(db, {reply.user_id for reply, *_ in page})
    return {"items": [_post_view(reply, name, user.id, patrons, reports if mod else None, role) for reply, name, reports, role in page],
            "next_after": page[-1][0].id if more and page else None}


def create_reply(db: Session, club_id: int, user: User, post_id: int, body: str) -> dict:
    """A reply to a post the member can read. One level only; it takes the post's anchor, so locks and unread counts work as for posts."""
    parent, me = _readable_parent(db, club_id, user, post_id)
    require_name(db, user)
    if parent.parent_id is not None:
        raise fail(409, "reply_to_reply")
    reply = ClubPost(club_book_id=parent.club_book_id, user_id=user.id, body=body, anchor_unit=parent.anchor_unit, anchor_value=parent.anchor_value, parent_id=parent.id)
    db.add(reply)
    db.commit()
    db.refresh(reply)
    return _post_view(reply, user.display_name, user.id, entitlements.patron_ids(db, [user.id]), None, me.role)


def create_post(db: Session, club_id: int, user: User, club_book_id: int, body: str, unit: str | None, value: int | None) -> dict:
    me = member_of(db, club_id, user)
    require_name(db, user)
    cb = db.execute(select(ClubBook.book_id, Book.page_count).join(Book, Book.id == ClubBook.book_id)
                    .where(ClubBook.id == club_book_id, ClubBook.club_id == club_id)).first()
    if cb is None:
        raise HTTPException(404, detail="Club book not found")
    progress = viewer_progress(db, user.id, cb.book_id)
    if unit is None:                       # no anchor given: the post is about where the poster is now
        if progress["percent"] is not None and not progress["finished"]:
            unit, value = ("pages", progress["pages"]) if progress["pages"] is not None else ("percent", int(progress["percent"]))
    elif not reached(progress, unit, value, cb.page_count):
        raise fail(422, "anchor_ahead_of_progress")      # a post cannot claim to be about pages its author has not reached
    post = ClubPost(club_book_id=club_book_id, user_id=user.id, body=body, anchor_unit=unit if value else None, anchor_value=value if value else None)
    db.add(post)
    db.commit()
    db.refresh(post)
    return {**_post_view(post, user.display_name, user.id, entitlements.patron_ids(db, [user.id]), None, me.role), "reply_count": 0, "replies": []}


def _post(db: Session, club_id: int, post_id: int) -> ClubPost:
    post = db.scalar(select(ClubPost).join(ClubBook, ClubBook.id == ClubPost.club_book_id)
                     .where(ClubPost.id == post_id, ClubBook.club_id == club_id, ClubPost.deleted_at.is_(None)).with_for_update(of=ClubPost))
    if post is None:
        raise HTTPException(404, detail="Post not found")
    return post


def edit_post(db: Session, club_id: int, user: User, post_id: int, body: str) -> dict:
    member_of(db, club_id, user)
    post = _post(db, club_id, post_id)
    if post.user_id != user.id:
        raise fail(403, "not_allowed")
    post.body, post.edited_at = body, _now()
    db.commit()
    return {"id": post.id, "body": post.body, "edited_at": post.edited_at}


def _soft_delete(post: ClubPost) -> None:
    post.deleted_at, post.body, post.hidden_at, post.pinned_at, post.pinned_by = _now(), "", None, None, None


def delete_post(db: Session, club_id: int, user: User, post_id: int) -> None:
    me = member_of(db, club_id, user)
    post = _post(db, club_id, post_id)
    if post.user_id != user.id and not is_mod(db, club_id, me):
        raise fail(403, "not_allowed")
    _soft_delete(post)
    db.commit()


def pin_post(db: Session, club_id: int, user: User, post_id: int) -> dict:
    """An organiser pins a post to the top of its club book's discussion; the book's earlier pin is let go in the same transaction."""
    moderator(db, club_id, user)
    row = db.execute(select(ClubPost.club_book_id, ClubPost.deleted_at, ClubPost.hidden_at, ClubPost.pinned_at, ClubPost.parent_id).join(ClubBook, ClubBook.id == ClubPost.club_book_id)
                     .where(ClubPost.id == post_id, ClubBook.club_id == club_id)).first()
    if row is None:
        raise HTTPException(404, detail="Post not found")
    db.scalar(select(ClubBook.id).where(ClubBook.id == row.club_book_id).with_for_update())            # one pin change at a time per club book
    post = db.scalar(select(ClubPost).where(ClubPost.id == post_id).with_for_update().execution_options(populate_existing=True))
    if post.deleted_at is not None or post.hidden_at is not None or post.parent_id is not None:
        db.rollback()
        raise fail(409, "post_unavailable")
    if post.pinned_at is None:
        db.execute(update(ClubPost).where(ClubPost.club_book_id == post.club_book_id, ClubPost.pinned_at.is_not(None)).values(pinned_at=None, pinned_by=None))
        post.pinned_at, post.pinned_by = _now(), user.id
    db.commit()
    return {"id": post_id, "pinned": True}


def unpin_post(db: Session, club_id: int, user: User, post_id: int) -> None:
    moderator(db, club_id, user)
    done = db.execute(update(ClubPost).where(ClubPost.id == post_id, ClubPost.club_book_id.in_(select(ClubBook.id).where(ClubBook.club_id == club_id)))
                      .values(pinned_at=None, pinned_by=None))
    if done.rowcount == 0:
        db.rollback()
        raise HTTPException(404, detail="Post not found")
    db.commit()


def report_post(db: Session, club_id: int, user: User, post_id: int, reason: str | None) -> dict:
    member_of(db, club_id, user)
    post = _post(db, club_id, post_id)
    if post.user_id == user.id:
        raise fail(422, "cannot_report_own_post")
    db.execute(insert(ClubReport).values(post_id=post.id, reporter_id=user.id, reason=reason).on_conflict_do_nothing())
    count = db.scalar(select(func.count()).select_from(ClubReport).where(ClubReport.post_id == post.id)) or 0
    if count >= HIDE_AFTER_REPORTS and post.hidden_at is None:
        post.hidden_at = _now()
    db.commit()
    return {"reported": True}


def reports(db: Session, club_id: int, user: User) -> list[dict]:
    moderator(db, club_id, user)
    rows = db.execute(select(ClubPost, User.display_name, func.count(ClubReport.post_id), func.array_agg(ClubReport.reason).filter(ClubReport.reason.is_not(None)))
                      .join(ClubBook, ClubBook.id == ClubPost.club_book_id).join(User, User.id == ClubPost.user_id)
                      .join(ClubReport, ClubReport.post_id == ClubPost.id)
                      .where(ClubBook.club_id == club_id, ClubPost.deleted_at.is_(None)).group_by(ClubPost.id, User.display_name)
                      .order_by(ClubPost.hidden_at.is_(None), func.count(ClubReport.post_id).desc(), ClubPost.id).limit(100)).all()
    return [{"id": post.id, "body": post.body, "author": _name(name), "report_count": n, "reasons": (reasons or [])[:5], "hidden": post.hidden_at is not None,
             "created_at": post.created_at} for post, name, n, reasons in rows]


def review_post(db: Session, club_id: int, user: User, post_id: int, action: str) -> dict:
    moderator(db, club_id, user)
    post = _post(db, club_id, post_id)
    if action == "delete":
        _soft_delete(post)
    else:
        post.hidden_at = None
        db.execute(ClubReport.__table__.delete().where(ClubReport.post_id == post.id))      # a restored post starts clean
    db.commit()
    return {"action": action}


from services import club_meetings  # noqa: E402  (imported last: club_meetings uses this module's helpers, this one calls it only at run time)
