"""Self-serve account deletion (`DELETE /me`). One request, one transaction: nothing is half-deleted.

- Patron is cancelled with the provider first (no charge, no refund). A club plan the reader pays for runs to the end of the period already
  paid for (the club keeps it until then; the row stays without a user). With billing unconfigured they are only marked here. Then everything the reader owns goes, most of it through the users foreign keys (ON DELETE CASCADE).
- Clubs the reader owns pass to the longest-serving admin, else the longest-serving member; a club with no one else is deleted with its
  books, checkpoints, posts and invites. The reader's own posts and the reports they filed are deleted, not anonymised, except a post that
  other members replied to: it stays as a bodiless, authorless deleted placeholder so those replies survive.
- Import history is removed before the entries so the import-removal triggers have nothing left to mark.
"""
from __future__ import annotations

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session, aliased

from library_import_models import ImportedLibraryRecord, ImportedReadLink, LibraryImportRun
from models import Club, ClubMember, ClubPost, EmailSignup, Entitlement, ReadingList, User, UserBook, UserTaste
from services import billing, clubs


def _cancel_subscriptions(db: Session, user_id) -> None:
    """Patron ends at once. A club plan runs to the end of the period already paid for, then ends: the club keeps it until then and the
    row stays without a user (entitlements.user_id is SET NULL)."""
    rows = db.scalars(select(Entitlement).where(Entitlement.user_id == user_id, Entitlement.status != "canceled")).all()
    for row in rows:
        if row.kind == "patron":
            if billing.configured():
                billing.gateway.cancel_subscription(row.stripe_subscription_id)
            row.status = "canceled"
        elif not row.cancel_at_period_end:
            if billing.configured():
                billing.gateway.set_cancel_at_period_end(row.stripe_subscription_id, True)
            row.cancel_at_period_end = True
    db.flush()


def _hand_over_clubs(db: Session, user_id) -> None:
    owned = db.scalars(select(Club).where(Club.owner_id == user_id).order_by(Club.id).with_for_update()).all()
    for club in owned:
        successor = db.scalar(
            select(ClubMember).where(ClubMember.club_id == club.id, ClubMember.user_id != user_id)
            .order_by((ClubMember.role != "admin"), ClubMember.joined_at, ClubMember.user_id).limit(1).with_for_update())
        if successor is None:
            billing.cancel_club_now(db, club.id)       # no one is left: the club goes, and its plan is cancelled at once
            db.delete(club)
            continue
        db.execute(delete(ClubMember).where(ClubMember.club_id == club.id, ClubMember.user_id == user_id))
        db.flush()
        clubs.pass_ownership(db, club, successor)
    db.flush()


def _detach_posts(db: Session, user_id) -> None:
    """A post other members replied to is kept as a deleted placeholder with no author; every other post of the reader is deleted."""
    reply = aliased(ClubPost)
    answered = select(reply.id).where(reply.parent_id == ClubPost.id, reply.deleted_at.is_(None), reply.user_id != user_id).exists()
    db.execute(update(ClubPost).where(ClubPost.user_id == user_id, ClubPost.parent_id.is_(None), answered)
               .values(user_id=None, body="", deleted_at=func.coalesce(ClubPost.deleted_at, func.now()), hidden_at=None, pinned_at=None, pinned_by=None),
               execution_options={"synchronize_session": False})
    db.execute(delete(ClubPost).where(ClubPost.user_id == user_id))
    db.flush()


def delete_account(db: Session, user: User) -> None:
    user_id, email = user.id, user.email
    try:
        db.execute(select(User.id).where(User.id == user_id).with_for_update())
        _cancel_subscriptions(db, user_id)
        _hand_over_clubs(db, user_id)
        _detach_posts(db, user_id)
        db.execute(delete(Entitlement).where(Entitlement.user_id == user_id, Entitlement.kind == "patron"))   # club plans stay, without a user
        db.execute(delete(ImportedReadLink).where(ImportedReadLink.user_id == user_id))
        db.execute(delete(ImportedLibraryRecord).where(ImportedLibraryRecord.user_id == user_id))
        db.execute(delete(LibraryImportRun).where(LibraryImportRun.user_id == user_id))
        db.execute(delete(UserBook).where(UserBook.user_id == user_id))
        db.execute(delete(UserTaste).where(UserTaste.user_id == user_id))
        db.execute(delete(ReadingList).where(ReadingList.user_id == user_id))
        db.execute(delete(EmailSignup).where(func.lower(EmailSignup.email) == email.lower()))
        db.expunge(user)
        db.execute(delete(User).where(User.id == user_id))
        db.commit()
    except Exception:
        db.rollback()
        raise
