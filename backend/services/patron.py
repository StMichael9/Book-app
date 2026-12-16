"""Patron ideas (pricing build, step 9; approved by Michael, 16 Dec): "What gets built next".

Patrons (and admins, to preview) see Michael's list in his order (never re-sorted by votes) with each idea's vote count and their own vote.
Upvote only, one vote per idea; a second tap takes the vote back. `early_access` says whether a reader sees new features first.
"""
from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from models import PatronIdea, PatronVote, User
from services import billing, entitlements


def can_vote(db: Session, user: User) -> bool:
    return entitlements.is_patron(db, user) or billing.is_admin(user)


def early_access(db: Session, user: User) -> bool:
    """New features first: live Patrons, and admins."""
    return can_vote(db, user)


def ideas(db: Session, user: User) -> dict:
    if not can_vote(db, user):
        raise HTTPException(403, detail={"code": "not_patron"})
    votes = select(PatronVote.idea_id, func.count().label("n")).group_by(PatronVote.idea_id).subquery()
    mine = set(db.scalars(select(PatronVote.idea_id).where(PatronVote.user_id == user.id)))
    rows = db.execute(select(PatronIdea.id, PatronIdea.title, func.coalesce(votes.c.n, 0)).outerjoin(votes, votes.c.idea_id == PatronIdea.id)
                      .where(PatronIdea.active.is_(True)).order_by(PatronIdea.position, PatronIdea.id)).all()
    return {"ideas": [{"id": idea_id, "title": title, "votes": int(n), "mine": idea_id in mine} for idea_id, title, n in rows]}


def toggle_vote(db: Session, user: User, idea_id: int) -> dict:
    if not can_vote(db, user):
        raise HTTPException(403, detail={"code": "not_patron"})
    if db.scalar(select(PatronIdea.id).where(PatronIdea.id == idea_id, PatronIdea.active.is_(True))) is None:
        raise HTTPException(404, detail="Idea not found")
    removed = db.execute(delete(PatronVote).where(PatronVote.idea_id == idea_id, PatronVote.user_id == user.id)).rowcount
    if not removed:
        db.execute(insert(PatronVote).values(idea_id=idea_id, user_id=user.id).on_conflict_do_nothing())
    db.commit()
    votes = db.scalar(select(func.count()).select_from(PatronVote).where(PatronVote.idea_id == idea_id)) or 0
    return {"id": idea_id, "votes": votes, "mine": not removed}
