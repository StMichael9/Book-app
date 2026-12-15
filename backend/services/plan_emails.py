"""Plan emails (pricing build, step 7; Michael's launch-rules checklist D3, D5, D6, and paid clubs' reminders).

- Purchase confirmation (D3): after a plan starts, once per subscription. The plan, the price, when it renews (or when the trial ends) and
  the cancel link. Also sent right after the webhook (best effort); the daily run sends any that failed.
- Yearly renewal notice (D5): 15 to 30 days before a yearly plan renews (inside California's 15-45 day window), once per period.
- Yearly reminder (D6): once a year for each monthly subscription, on its anniversary (a yearly plan's renewal notice already counts).
- Club reminders (Club Plus and Club Large only, while the plan is live): the day before a meeting, and the day before a checkpoint is due,
  to each member who has not turned them off (one-click opt-out in each).

The billing emails are transactional (about a plan the reader pays for): they have no opt-out, only the cancel link. Every email is logged
in `email_log` under a key that names its occasion, so nothing is sent twice. A run sends at most MAX_PER_RUN (Resend's free plan stops at
100 a day). The wording is a DRAFT for Michael's approval before go-live (launch-rules Gate B).
"""
from __future__ import annotations

import hashlib
import hmac
import html
import uuid
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import and_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from database import settings
from models import Club, ClubBook, ClubCheckpoint, ClubMeeting, ClubMember, EmailLog, Entitlement, User
from services import billing, entitlements, welcome

MAX_PER_RUN = 90
CONFIRM_WITHIN = timedelta(days=7)            # a confirmation not sent within a week of the plan starting is passed by
RENEWAL_NOTICE = (15, 30)                     # days before a yearly renewal: sent at 30, or as soon after as the run gets to it
NAMES = billing.NAMES


def _site() -> str:
    return (settings.frontend_base_url or "https://bookvane.me").rstrip("/")


def _money(row: Entitlement) -> str:
    cents = billing.FOUNDING_CENTS.get((row.kind, row.interval)) if row.founding else None
    cents = cents or row.unit_amount or billing.CENTS.get((row.kind, row.interval or "month"), 0)
    return billing._dollars(cents)


def _day(value: datetime | date | None) -> str:
    if value is None:
        return "your next billing date"
    if isinstance(value, datetime):
        value = value.astimezone(timezone.utc)              # one calendar for every reader (Stripe's dates are UTC too)
    return f"{value.day} {value:%B %Y}"


def _parts(subject: str, lines: list[str], link: tuple[str, str], footer: str, unsubscribe: str | None = None) -> dict:
    label, url = link
    plain = "\n\n".join(lines) + f"\n\n{label}: {url}\n\n{footer}\n"
    page = "".join(f"<p>{html.escape(line)}</p>" for line in lines)
    page += f"<p><a href=\"{html.escape(url, quote=True)}\">{html.escape(label)}</a></p><p style=\"color:#666;font-size:13px\">{html.escape(footer)}"
    if unsubscribe:
        plain = plain.rstrip("\n") + f" Stop them with one click: {unsubscribe}\n"
        page += f" <a href=\"{html.escape(unsubscribe, quote=True)}\">Stop them with one click</a>."
    parts = {"subject": subject, "text": plain, "html": page + "</p>"}
    if unsubscribe:
        parts["headers"] = {"List-Unsubscribe": f"<{unsubscribe}>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"}
    return parts


BILLING_FOOTER = "You get this because you pay for a Bookvane plan. Questions? Reply to this email or write to support@bookvane.me."
NO_REFUNDS = "No partial refunds: if you cancel, your plan stays active until the end of the period you paid for."


# --- the emails (DRAFT wording) ----------------------------------------------------------------------------------------------------

def confirmation(row: Entitlement) -> dict:
    name, every = NAMES[row.kind], row.interval or "month"
    if row.status == "trialing":
        lines = [f"Your free {billing.TRIAL_DAYS}-day {name} trial has started. It ends on {_day(row.current_period_end)}.",
                 f"If you add a card before then, {name} renews every {every} at {_money(row)} USD plus tax until you cancel. "
                 "If you don't, your club simply goes back to the free plan; nobody is removed."]
    else:
        lines = [f"Thank you for choosing {name}. You pay {_money(row)} USD plus tax every {every}, and it renews on "
                 f"{_day(row.current_period_end)} and every {every} after that until you cancel."]
    lines.append(f"Cancel any time in Settings, in a click or two. {NO_REFUNDS}")
    return _parts(f"Your {name} plan", lines, ("Manage or cancel", f"{_site()}/settings/billing"), BILLING_FOOTER)


def renewal_notice(row: Entitlement) -> dict:
    name = NAMES[row.kind]
    lines = [f"Your yearly {name} plan renews on {_day(row.current_period_end)} for {_money(row)} USD plus tax.",
             f"Nothing to do if you'd like to keep it. To stop it renewing, cancel in Settings before that date. {NO_REFUNDS}"]
    return _parts(f"Your {name} plan renews on {_day(row.current_period_end)}", lines, ("Manage or cancel", f"{_site()}/settings/billing"),
                  BILLING_FOOTER)


def yearly_reminder(row: Entitlement) -> dict:
    name = NAMES[row.kind]
    lines = [f"A yearly reminder: you're subscribed to {name} at {_money(row)} USD plus tax every month. It renews every month until you "
             f"cancel; the next charge is on {_day(row.current_period_end)}.", f"Cancel any time in Settings. {NO_REFUNDS}"]
    return _parts(f"Your {name} plan: a yearly reminder", lines, ("Manage or cancel", f"{_site()}/settings/billing"), BILLING_FOOTER)


def meeting_reminder(club_name: str, club_id: int, starts_at: datetime, user_id: uuid.UUID) -> dict:
    lines = [f"{club_name} meets tomorrow ({_day(starts_at)}). The time and place are on the club page."]
    return _parts(f"{club_name}: meeting tomorrow", lines, ("Open the club", f"{_site()}/clubs/{club_id}"),
                  "You get these because your club uses reminders.", unsubscribe_url(user_id))


def checkpoint_reminder(club_name: str, club_id: int, target: str, due_on: date, user_id: uuid.UUID) -> dict:
    lines = [f"{club_name} is reading to {target} by tomorrow ({_day(due_on)})."]
    return _parts(f"{club_name}: {target} by tomorrow", lines, ("Open the club", f"{_site()}/clubs/{club_id}"),
                  "You get these because your club uses reminders.", unsubscribe_url(user_id))


# --- club reminder opt-out --------------------------------------------------------------------------------------------------------

def _signature(user_id: uuid.UUID) -> str:
    return hmac.new(settings.secret_key.encode("utf-8"), f"club-reminders-unsubscribe:{user_id}".encode("utf-8"), hashlib.sha256).hexdigest()[:40]


def unsubscribe_token(user_id: uuid.UUID) -> str:
    return f"{user_id.hex}.{_signature(user_id)}"


def read_unsubscribe_token(token: str) -> uuid.UUID | None:
    head, _, sig = (token or "").partition(".")
    try:
        user_id = uuid.UUID(hex=head)
    except ValueError:
        return None
    return user_id if hmac.compare_digest(sig, _signature(user_id)) else None


def unsubscribe_url(user_id: uuid.UUID) -> str:
    return f"{settings.public_api_base_url.rstrip('/')}/email/club-reminders/unsubscribe?t={unsubscribe_token(user_id)}"


# --- who is due -------------------------------------------------------------------------------------------------------------------

def _claim(db: Session, kind: str, key: str, user_id) -> bool:
    """Log the email before sending it; False when it was already logged (sent before, or by a parallel run)."""
    done = db.execute(insert(EmailLog).values(kind=kind, key=key, user_id=user_id).on_conflict_do_nothing(index_elements=["key"])
                      .returning(EmailLog.id)).scalar()
    db.commit()
    return done is not None


def _unclaim(db: Session, key: str) -> None:
    db.execute(text("DELETE FROM email_log WHERE key = :k"), {"k": key})
    db.commit()


def _billing_due(db: Session, now: datetime) -> list[tuple[str, str, Entitlement, str]]:
    """(kind, key, entitlement, email) for every billing email due now."""
    rows = db.execute(select(Entitlement, User.email).join(User, User.id == Entitlement.user_id)
                      .where(Entitlement.status.in_(("active", "trialing")))).all()
    due = []
    for row, email in rows:
        if row.created_at and now - row.created_at <= CONFIRM_WITHIN:
            due.append(("confirm", f"confirm:{row.stripe_subscription_id}", row, email))
        end = row.current_period_end
        if row.status == "active" and row.interval == "year" and end and not row.cancel_at_period_end \
                and RENEWAL_NOTICE[0] <= (end - now).days <= RENEWAL_NOTICE[1]:
            due.append(("renewal", f"renew:{row.stripe_subscription_id}:{end.date().isoformat()}", row, email))
        if row.status == "active" and row.interval == "month" and row.created_at and not row.cancel_at_period_end:
            years = (now - row.created_at).days // 365
            if years >= 1:
                due.append(("yearly", f"yearly:{row.stripe_subscription_id}:{years}", row, email))
    return due


def _club_due(db: Session, now: datetime) -> list[tuple[str, str, uuid.UUID, str, dict]]:
    """(kind, key, user id, email, parts) for meeting and checkpoint reminders due tomorrow in paid clubs."""
    tomorrow = (now + timedelta(days=1)).date()
    meetings = db.execute(select(ClubMeeting.id, ClubMeeting.club_id, ClubMeeting.starts_at)
                          .where(ClubMeeting.starts_at >= now, ClubMeeting.starts_at < now + timedelta(days=2))).all()
    meetings = [m for m in meetings if m.starts_at.date() == tomorrow]
    checkpoints = db.execute(select(ClubCheckpoint.id, ClubBook.club_id, ClubCheckpoint.unit, ClubCheckpoint.value, ClubCheckpoint.due_on)
                             .join(ClubBook, ClubBook.id == ClubCheckpoint.club_book_id)
                             .where(ClubBook.status == "current", ClubCheckpoint.due_on == tomorrow)).all()
    club_ids = {m.club_id for m in meetings} | {c.club_id for c in checkpoints}
    if not club_ids:
        return []
    plans = entitlements.club_plans(db, club_ids)
    paid = {cid for cid, plan in plans.items() if entitlements.is_paid(plan)}
    if not paid:
        return []
    names = dict(db.execute(select(Club.id, Club.name).where(Club.id.in_(paid))).all())
    people: dict[int, list] = {}
    for club_id, user_id, email in db.execute(select(ClubMember.club_id, User.id, User.email).join(User, User.id == ClubMember.user_id)
                                              .where(ClubMember.club_id.in_(paid), User.club_reminder_emails.is_(True))):
        people.setdefault(club_id, []).append((user_id, email))
    due = []
    for m in meetings:
        for user_id, email in people.get(m.club_id, []) if m.club_id in paid else []:
            due.append(("meeting", f"meet:{m.id}:{user_id}", user_id, email, meeting_reminder(names[m.club_id], m.club_id, m.starts_at, user_id)))
    for c in checkpoints:
        target = f"p. {c.value}" if c.unit == "pages" else f"{c.value}%"
        for user_id, email in people.get(c.club_id, []) if c.club_id in paid else []:
            due.append(("checkpoint", f"cp:{c.id}:{user_id}", user_id, email, checkpoint_reminder(names[c.club_id], c.club_id, target, c.due_on, user_id)))
    return due


BUILDERS = {"confirm": confirmation, "renewal": renewal_notice, "yearly": yearly_reminder}


def send_due(db: Session, *, now: datetime | None = None, send=welcome.send_email, limit: int = MAX_PER_RUN, only: str | None = None) -> dict:
    """Send every plan email due now (billing first, then club reminders), each once, at most `limit`. A failed send is un-logged, so the
    next run tries again."""
    now = now or datetime.now(timezone.utc)
    counts = {"confirm": 0, "renewal": 0, "yearly": 0, "meeting": 0, "checkpoint": 0, "failed": 0, "already_sent": 0}
    jobs = [(kind, key, row.user_id, email, lambda row=row, kind=kind: BUILDERS[kind](row)) for kind, key, row, email in _billing_due(db, now)]
    if only != "billing":
        jobs += [(kind, key, user_id, email, lambda parts=parts: parts) for kind, key, user_id, email, parts in _club_due(db, now)]
    sent = 0
    for kind, key, user_id, email, build in jobs:
        if sent >= limit:
            break
        if not email or not _claim(db, kind, key, user_id):
            counts["already_sent"] += 1
            continue
        try:
            send(email, build())
        except Exception:  # noqa: BLE001 - not configured, Resend down, a bad address: un-log it so the next run tries again
            _unclaim(db, key)
            counts["failed"] += 1
            continue
        counts[kind] += 1
        sent += 1
    return counts
