"""The list of problems on the admin page: one line per kind and place, with a count per day. Nothing about who had it is ever kept:
no reader, address, device, search words or book titles.

`record` only adds to a small list in memory, so it can never slow or break a request; the list is saved on its own thread. While the
database is away it waits in memory and is saved with the next problem, the next request after a pause, or the next look at the page.
A problem goes RETAIN_DAYS after it last happened, or LOOKED_DAYS after it was marked "looked into". If it happens again before that,
it opens again. Clean-up runs when something is saved or the page is opened: no timer ever wakes the database.
"""
from __future__ import annotations

import logging
import threading
import time
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, or_, select, text, update

from models import Problem, ProblemDay
from services import growth_metrics

KINDS = frozenset({"crash", "save_failed", "slow", "server_error", "search_empty"})
CLIENT_KINDS = frozenset({"crash", "save_failed", "slow"})            # what the website may report; the rest are seen here
PLACES = frozenset({"home", "discover", "search", "my_books", "book", "author", "clubs", "club", "profile", "reading", "reading_life",
                    "import", "settings", "sign_in", "landing", "plans", "admin", "other"})
RETAIN_DAYS = 30
LOOKED_DAYS = 7
MAX_HELD = 500              # different (kind, place, day) lines kept in memory; more are dropped
WAIT_AFTER_FAILURE = 60     # seconds before the database is tried again

log = logging.getLogger("bookvane.problems")
_lock = threading.Lock()
_saving = threading.Lock()
_held: dict[tuple, list] = {}        # (kind, place, day) -> [count, first, last]
_try_after = 0.0

# First part of an address on this server (after /me) -> the place a reader was in.
_ROUTES = {"home": "home", "stats": "home", "up-next": "home", "for-you": "home", "next-read": "home", "discover": "discover", "books": "book",
           "autocomplete": "search", "library": "my_books", "loans": "my_books", "reading-attempts": "reading", "reading-notes": "reading",
           "authors": "author", "clubs": "club", "club-invites": "club", "profile": "profile", "bookcase": "profile", "u": "profile",
           "lists": "profile", "preferences": "settings", "taste": "settings", "reading-export": "settings", "auth": "sign_in",
           "billing": "plans", "patron": "plans", "library-imports": "import", "admin": "admin"}


def place_of(path: str) -> str:
    """The place a server route belongs to, from its first part only; no id can come through."""
    parts = [part for part in path.split("/") if part]
    if parts == ["books"]:
        return "search"
    if parts[:2] == ["me", "books"]:
        return "my_books"
    if parts and parts[0] == "me":
        parts = parts[1:]
    return _ROUTES.get(parts[0], "other") if parts else "other"


def parse(body) -> tuple[str, str] | None:
    """The (kind, place) of a report from the website, or None when either is not on the lists."""
    if not isinstance(body, dict) or body.get("name") != "problem":
        return None
    kind, place = body.get("kind"), body.get("place")
    if not (isinstance(kind, str) and isinstance(place, str)) or kind not in CLIENT_KINDS or place not in PLACES:
        return None
    return kind, place


def _start(work) -> None:
    threading.Thread(target=work, name="problems-save", daemon=True).start()


def record(kind: str, place: str, now: datetime | None = None) -> None:
    """Counts one problem. Never raises and never waits for the database."""
    if kind not in KINDS or place not in PLACES:
        return
    now = now or datetime.now(timezone.utc)
    key = (kind, place, now.date())
    with _lock:
        line = _held.get(key)
        if line is not None:
            line[0] += 1
            line[2] = max(line[2], now)
        elif len(_held) < MAX_HELD:
            _held[key] = [1, now, now]
    save_soon()


def save_soon() -> None:
    """Saves what is held on its own thread, unless there is nothing, a save is running or the database has just failed."""
    if _held and time.monotonic() >= _try_after and not _saving.locked():
        _start(save)


def save() -> bool:
    """Writes the held problems. On a failure they go back to memory."""
    global _try_after
    from database import SessionLocal
    if not _saving.acquire(blocking=False):
        return False
    taken: dict[tuple, list] = {}
    try:
        with _lock:
            taken = dict(_held)
            _held.clear()
        if taken:
            with SessionLocal.begin() as session:
                for (kind, place, day), (count, first, last) in sorted(taken.items()):
                    _write(session, kind, place, day, count, first, last)
                _prune(session, datetime.now(timezone.utc))
        return True
    except Exception as error:  # noqa: BLE001 - a counter must never affect a reader
        with _lock:
            for key, (count, first, last) in taken.items():
                line = _held.setdefault(key, [0, first, last])
                line[0] += count
                line[1], line[2] = min(line[1], first), max(line[2], last)
        _try_after = time.monotonic() + WAIT_AFTER_FAILURE
        log.warning("problems not saved: %s", type(error).__name__)
        return False
    finally:
        _saving.release()


# A problem that was looked into and happens again opens again: `opened_at` is when it last became new.
_UPSERT = text("""
INSERT INTO problems (kind, place, first_seen, last_seen, opened_at) VALUES (:kind, :place, :first, :last, :first)
ON CONFLICT (kind, place) DO UPDATE SET
  last_seen = greatest(problems.last_seen, excluded.last_seen),
  opened_at = CASE WHEN problems.looked_at < excluded.last_seen THEN excluded.last_seen ELSE problems.opened_at END,
  looked_at = CASE WHEN problems.looked_at < excluded.last_seen THEN NULL ELSE problems.looked_at END
RETURNING id
""")
_COUNT = text("""
INSERT INTO problem_days (problem_id, day, count) VALUES (:id, :day, :count)
ON CONFLICT (problem_id, day) DO UPDATE SET count = problem_days.count + excluded.count
""")


def _write(session, kind, place, day, count, first, last) -> None:
    found = session.scalar(_UPSERT, {"kind": kind, "place": place, "first": first, "last": last})
    session.execute(_COUNT, {"id": found, "day": day, "count": count})


def _prune(session, now: datetime) -> None:
    session.execute(delete(Problem).where(or_(Problem.last_seen < now - timedelta(days=RETAIN_DAYS),
                                              Problem.looked_at < now - timedelta(days=LOOKED_DAYS))))
    session.execute(delete(ProblemDay).where(ProblemDay.day <= (now - timedelta(days=RETAIN_DAYS)).date()))


_FIRST_BOOKS = text("""
WITH first AS (
  SELECT min(b.created_at) AS at FROM user_books b JOIN users u ON u.id = b.user_id
   WHERE lower(u.email) <> ALL(:admins)
     AND lower(u.email) NOT LIKE '%@example.%' AND lower(u.email) NOT LIKE '%.test' AND lower(u.email) NOT LIKE '%.invalid'
   GROUP BY b.user_id)
SELECT count(*) FILTER (WHERE (at AT TIME ZONE 'America/Los_Angeles')::date = (CAST(:now AS timestamptz) AT TIME ZONE 'America/Los_Angeles')::date) AS today,
       count(*) AS week
  FROM first WHERE at > CAST(:now AS timestamptz) - interval '7 days'
""")


def listing(db, now: datetime | None = None) -> dict:
    """What the admin page shows. Saves what is held and cleans up first."""
    now = now or datetime.now(timezone.utc)
    save()
    _prune(db, now)
    db.commit()
    rows = db.execute(select(Problem, func.coalesce(func.sum(ProblemDay.count), 0)).outerjoin(ProblemDay, ProblemDay.problem_id == Problem.id)
                      .group_by(Problem.id).order_by(Problem.last_seen.desc(), Problem.id)).all()
    first = db.execute(_FIRST_BOOKS, {"admins": growth_metrics._admins(), "now": now}).one()
    lines = {"open": [], "looked_into": []}
    for problem, count in rows:
        line = {"id": problem.id, "kind": problem.kind, "place": problem.place, "count": int(count), "last_seen": problem.last_seen}
        if problem.looked_at is None:
            lines["open"].append(line)
        else:
            lines["looked_into"].append({**line, "deletes_at": problem.looked_at + timedelta(days=LOOKED_DAYS)})
    return {**lines, "first_books": {"today": first.today, "last_7_days": first.week}}


def look_into(db, problem_id: int) -> bool:
    """Marks one problem as looked into. False when it is no longer there."""
    done = db.execute(update(Problem).where(Problem.id == problem_id).values(looked_at=func.coalesce(Problem.looked_at, func.now())))
    db.commit()
    return done.rowcount == 1


KIND_WORDS = {"crash": "Page crashed", "save_failed": "Save failed", "slow": "Opened slowly", "server_error": "Server error",
              "search_empty": "Search found nothing"}


def morning(db, send) -> dict:
    """Once a day: emails the problems that are new or open again since the last email. Sends nothing when there are none."""
    save()
    _prune(db, datetime.now(timezone.utc))
    new = db.execute(select(Problem).where(Problem.looked_at.is_(None), or_(Problem.told_at.is_(None), Problem.told_at < Problem.opened_at))
                     .order_by(Problem.last_seen.desc()).with_for_update()).scalars().all()
    lines = [KIND_WORDS[p.kind] if p.kind == "search_empty" else f"{KIND_WORDS[p.kind]}: {p.place.replace('_', ' ')}" for p in new]
    sent = bool(lines) and send(lines[:9] + ([f"and {len(lines) - 9} more"] if len(lines) > 9 else []))
    if sent:
        for problem in new:
            problem.told_at = datetime.now(timezone.utc)
    db.commit()
    return {"new": len(new), "sent": sent}
