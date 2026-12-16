from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Body, Depends, Query, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator
from sqlalchemy.orm import Session

from auth.dependencies import get_current_user
from database import get_db
from models import User
from rate_limit import limiter
from services import club_meetings, clubs

router = APIRouter(tags=["clubs"])
STRICT = ConfigDict(extra="forbid", str_strip_whitespace=True)
COLOR = Field(default=None, max_length=12, pattern=r"^#?[A-Za-z0-9-]{1,11}$")


class ClubCreate(BaseModel):
    model_config = STRICT
    name: str = Field(min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=500)
    color: str | None = COLOR
    display_name: str | None = Field(default=None, max_length=200)    # saved when the reader has no name yet (validated in the service)


class ClubUpdate(BaseModel):
    model_config = STRICT
    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=500)
    color: str | None = COLOR
    member_limit: int | None = Field(default=None, ge=2, le=1000)     # one of the plan's sizes (409 size_not_in_plan); null = the plan's limit
    vote_closes_at: AwareDatetime | None = None             # null clears it; the range is checked by the service (422 invalid_vote_deadline)

    @model_validator(mode="after")
    def name_not_null(self):
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("A name is required")
        return self


class JoinRequest(BaseModel):
    model_config = STRICT
    token: str = Field(min_length=1, max_length=100)
    display_name: str | None = Field(default=None, max_length=200)


class InviteCreate(BaseModel):
    model_config = STRICT
    expires_in_days: int = Field(default=clubs.INVITE_DAYS, ge=1, le=60)
    max_uses: int | None = Field(default=None, ge=1, le=1000)


class RoleChange(BaseModel):
    model_config = STRICT
    role: Literal["admin", "member"]


class Sharing(BaseModel):
    model_config = STRICT
    share_progress: StrictBool


class BookCreate(BaseModel):
    model_config = STRICT
    book_id: int = Field(ge=1)
    status: Literal["current", "upcoming", "past"] = "upcoming"
    starts_on: date | None = None
    ends_on: date | None = None


class BookUpdate(BaseModel):
    model_config = STRICT
    status: Literal["current", "upcoming", "past"] | None = None
    starts_on: date | None = None
    ends_on: date | None = None


class BookAdvance(BaseModel):
    model_config = STRICT
    next_club_book_id: int | None = Field(default=None, ge=1)


class CheckpointCreate(BaseModel):
    model_config = STRICT
    unit: Literal["pages", "percent"]
    value: int = Field(ge=0, le=100000)
    due_on: date | None = None
    label: str | None = Field(default=None, max_length=80)

    @model_validator(mode="after")
    def percent_range(self):
        if self.unit == "percent" and self.value > 100:
            raise ValueError("A percent is 0 to 100")
        return self


class PlanSave(BaseModel):
    model_config = STRICT
    ends_on: date | None = None
    checkpoints: list[CheckpointCreate] = Field(default_factory=list, max_length=clubs.MAX_CHECKPOINTS)


class ReplyCreate(BaseModel):
    model_config = STRICT
    body: str = Field(min_length=1, max_length=2000)


class PostCreate(BaseModel):
    model_config = STRICT
    body: str = Field(min_length=1, max_length=2000)
    anchor_unit: Literal["pages", "percent"] | None = None
    anchor_value: int | None = Field(default=None, ge=0, le=100000)

    @model_validator(mode="after")
    def both_or_neither(self):
        if (self.anchor_unit is None) != (self.anchor_value is None):
            raise ValueError("Give both anchor_unit and anchor_value, or neither")
        if self.anchor_unit == "percent" and self.anchor_value > 100:
            raise ValueError("A percent is 0 to 100")
        return self


class PostEdit(BaseModel):
    model_config = STRICT
    body: str = Field(min_length=1, max_length=2000)


class ReportRequest(BaseModel):
    model_config = STRICT
    reason: str | None = Field(default=None, max_length=200)


class Review(BaseModel):
    model_config = STRICT
    action: Literal["restore", "delete"]


Question = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
HTTPS = r"^https://\S+$"


class MeetingCreate(BaseModel):
    model_config = STRICT
    starts_at: AwareDatetime
    place: str | None = Field(default=None, max_length=200)
    link: str | None = Field(default=None, max_length=500, pattern=HTTPS)
    questions: list[Question] = Field(default_factory=list, max_length=5)


class MeetingUpdate(BaseModel):
    model_config = STRICT
    starts_at: AwareDatetime | None = None
    place: str | None = Field(default=None, max_length=200)
    link: str | None = Field(default=None, max_length=500, pattern=HTTPS)
    questions: list[Question] | None = Field(default=None, max_length=5)

    @model_validator(mode="after")
    def start_not_null(self):
        if "starts_at" in self.model_fields_set and self.starts_at is None:
            raise ValueError("A start time is required")
        return self


class LeaveRequest(BaseModel):
    model_config = STRICT
    successor_user_id: UUID | None = None


class TransferRequest(BaseModel):
    model_config = STRICT
    user_id: UUID


class RsvpRequest(BaseModel):
    model_config = STRICT
    status: Literal["going", "maybe", "no"]


class SuggestionCreate(BaseModel):
    model_config = STRICT
    book_id: int = Field(ge=1)
    note: str | None = Field(default=None, max_length=200)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Robots-Tag"] = "noindex, nofollow"


# --- clubs and joining ---------------------------------------------------------------------------------------------------------

@router.post("/me/clubs", status_code=201)
@limiter.limit("10/minute")
def create_club(request: Request, response: Response, data: ClubCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return clubs.create_club(db, user, data.name, data.description, data.color, data.display_name)


@router.get("/me/clubs")
@limiter.limit("60/minute")
def my_clubs(request: Request, response: Response, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return {"items": clubs.my_clubs(db, user)}


@router.post("/me/clubs/join")
@limiter.limit("20/minute")
def join_club(request: Request, response: Response, data: JoinRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return clubs.join(db, user, data.token, data.display_name)


@router.get("/club-invites/{token}")
@limiter.limit("30/minute")
def invite_preview(request: Request, response: Response, token: str, db: Session = Depends(get_db)):
    """The join page before signing in: the club's name and size only. An invalid, expired or revoked link is a plain 404."""
    _no_store(response)
    return clubs.invite_preview(db, token)


@router.get("/club-invites/code/{code}")
@limiter.limit("10/minute")
def invite_preview_by_code(request: Request, response: Response, code: str, db: Session = Depends(get_db)):
    """The same preview from a short code (typed or scanned), plus the token. Rate-limited because six characters can be guessed; any code that
    is unknown, expired, used up or revoked is the same plain 404."""
    _no_store(response)
    return clubs.code_preview(db, code)


@router.get("/clubs/{club_id}")
@limiter.limit("90/minute")
def club_detail(request: Request, response: Response, club_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return clubs.detail(db, club_id, user)


@router.patch("/clubs/{club_id}")
@limiter.limit("30/minute")
def club_update(request: Request, club_id: int, data: ClubUpdate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return clubs.update_club(db, club_id, user, data.model_dump(exclude_unset=True))


@router.delete("/clubs/{club_id}", status_code=204)
@limiter.limit("10/minute")
def club_delete(request: Request, club_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    clubs.delete_club(db, club_id, user)
    return Response(status_code=204)


# --- members and invites ------------------------------------------------------------------------------------------------------------

@router.get("/clubs/{club_id}/members")
@limiter.limit("90/minute")
def club_members(request: Request, response: Response, club_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return {"items": clubs.members(db, club_id, user)}


@router.patch("/clubs/{club_id}/me")
@limiter.limit("30/minute")
def my_sharing(request: Request, club_id: int, data: Sharing, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Opt in or out of showing this club your progress on its current book. Off by default."""
    return clubs.set_my_sharing(db, club_id, user, data.share_progress)


@router.patch("/clubs/{club_id}/members/{user_id}")
@limiter.limit("30/minute")
def member_role(request: Request, club_id: int, user_id: UUID, data: RoleChange, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return clubs.change_role(db, club_id, user, user_id, data.role)


@router.delete("/clubs/{club_id}/members/{user_id}", status_code=204)
@limiter.limit("30/minute")
def member_remove(request: Request, club_id: int, user_id: UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    clubs.remove_member(db, club_id, user, user_id)
    return Response(status_code=204)


@router.post("/clubs/{club_id}/leave", status_code=204)
@limiter.limit("30/minute")
def club_leave(request: Request, club_id: int, data: LeaveRequest | None = Body(default=None), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Leave the club. The owner must name a current member as the new owner (`successor_user_id`); non-owners need no body."""
    clubs.leave(db, club_id, user, data.successor_user_id if data else None)
    return Response(status_code=204)


@router.post("/clubs/{club_id}/transfer")
@limiter.limit("10/minute")
def club_transfer(request: Request, response: Response, club_id: int, data: TransferRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The owner hands the club to a current member and becomes an admin. Returns the members."""
    _no_store(response)
    return {"items": clubs.transfer_owner(db, club_id, user, data.user_id)}


@router.post("/clubs/{club_id}/invites", status_code=201)
@limiter.limit("20/minute")
def invite_create(request: Request, response: Response, club_id: int, data: InviteCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return clubs.create_invite(db, club_id, user, data.expires_in_days, data.max_uses)


@router.get("/clubs/{club_id}/invites")
@limiter.limit("60/minute")
def invite_list(request: Request, response: Response, club_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return {"items": clubs.list_invites(db, club_id, user)}


@router.delete("/clubs/{club_id}/invites/{invite_id}", status_code=204)
@limiter.limit("30/minute")
def invite_revoke(request: Request, club_id: int, invite_id: UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    clubs.revoke_invite(db, club_id, user, invite_id)
    return Response(status_code=204)


# --- books, checkpoints, posts ----------------------------------------------------------------------------------------------------------

@router.post("/clubs/{club_id}/books", status_code=201)
@limiter.limit("30/minute")
def book_add(request: Request, club_id: int, data: BookCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return clubs.add_book(db, club_id, user, data.model_dump())


@router.patch("/clubs/{club_id}/books/{club_book_id}")
@limiter.limit("30/minute")
def book_update(request: Request, club_id: int, club_book_id: int, data: BookUpdate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return clubs.update_book(db, club_id, user, club_book_id, data.model_dump(exclude_unset=True))


@router.post("/clubs/{club_id}/books/{club_book_id}/advance")
@limiter.limit("30/minute")
def book_advance(request: Request, response: Response, club_id: int, club_book_id: int, data: BookAdvance | None = Body(default=None),
                 user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Finish this (current) book and, optionally, start an upcoming one, in one step. Owners and admins only."""
    _no_store(response)
    return clubs.advance_book(db, club_id, user, club_book_id, data.next_club_book_id if data else None)


@router.delete("/clubs/{club_id}/books/{club_book_id}", status_code=204)
@limiter.limit("30/minute")
def book_delete(request: Request, club_id: int, club_book_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    clubs.delete_book(db, club_id, user, club_book_id)
    return Response(status_code=204)


@router.post("/clubs/{club_id}/books/{club_book_id}/checkpoints", status_code=201)
@limiter.limit("30/minute")
def checkpoint_add(request: Request, club_id: int, club_book_id: int, data: CheckpointCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return clubs.add_checkpoint(db, club_id, user, club_book_id, data.model_dump())


@router.put("/clubs/{club_id}/books/{club_book_id}/plan")
@limiter.limit("30/minute")
def plan_save(request: Request, response: Response, club_id: int, club_book_id: int, data: PlanSave, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Owners and admins: replace the book's end date and all its checkpoints in one go (all or nothing)."""
    _no_store(response)
    return clubs.save_plan(db, club_id, user, club_book_id, data.model_dump())


@router.delete("/clubs/{club_id}/books/{club_book_id}/checkpoints/{checkpoint_id}", status_code=204)
@limiter.limit("30/minute")
def checkpoint_delete(request: Request, club_id: int, club_book_id: int, checkpoint_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    clubs.delete_checkpoint(db, club_id, user, club_book_id, checkpoint_id)
    return Response(status_code=204)


@router.get("/clubs/{club_id}/books/{club_book_id}/posts")
@limiter.limit("90/minute")
def posts_list(request: Request, response: Response, club_id: int, club_book_id: int, before: int | None = Query(None, ge=1),
               limit: int = Query(clubs.POST_PAGE, ge=1, le=100), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return clubs.list_posts(db, club_id, user, club_book_id, before, limit)


@router.post("/clubs/{club_id}/books/{club_book_id}/posts", status_code=201)
@limiter.limit("30/minute")
def post_create(request: Request, response: Response, club_id: int, club_book_id: int, data: PostCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return clubs.create_post(db, club_id, user, club_book_id, data.body, data.anchor_unit, data.anchor_value)


@router.patch("/clubs/{club_id}/posts/{post_id}")
@limiter.limit("30/minute")
def post_edit(request: Request, club_id: int, post_id: int, data: PostEdit, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return clubs.edit_post(db, club_id, user, post_id, data.body)


@router.get("/clubs/{club_id}/posts/{post_id}/replies")
@limiter.limit("90/minute")
def replies_list(request: Request, response: Response, club_id: int, post_id: int, after: int | None = Query(None, ge=1),
                 limit: int = Query(clubs.REPLY_PAGE, ge=1, le=100), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The replies of a post, oldest first; `after` is the id of the last one already shown."""
    _no_store(response)
    return clubs.list_replies(db, club_id, user, post_id, after, limit)


@router.post("/clubs/{club_id}/posts/{post_id}/replies", status_code=201)
@limiter.limit("30/minute")
def reply_create(request: Request, response: Response, club_id: int, post_id: int, data: ReplyCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return clubs.create_reply(db, club_id, user, post_id, data.body)


@router.post("/clubs/{club_id}/posts/{post_id}/pin")
@limiter.limit("30/minute")
def post_pin(request: Request, response: Response, club_id: int, post_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return clubs.pin_post(db, club_id, user, post_id)


@router.delete("/clubs/{club_id}/posts/{post_id}/pin", status_code=204)
@limiter.limit("30/minute")
def post_unpin(request: Request, club_id: int, post_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    clubs.unpin_post(db, club_id, user, post_id)
    return Response(status_code=204)


@router.delete("/clubs/{club_id}/posts/{post_id}", status_code=204)
@limiter.limit("30/minute")
def post_delete(request: Request, club_id: int, post_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    clubs.delete_post(db, club_id, user, post_id)
    return Response(status_code=204)


@router.post("/clubs/{club_id}/posts/{post_id}/report")
@limiter.limit("20/minute")
def post_report(request: Request, club_id: int, post_id: int, data: ReportRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return clubs.report_post(db, club_id, user, post_id, data.reason)


@router.get("/clubs/{club_id}/reports")
@limiter.limit("60/minute")
def reports_list(request: Request, response: Response, club_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return {"items": clubs.reports(db, club_id, user)}


@router.post("/clubs/{club_id}/posts/{post_id}/review")
@limiter.limit("30/minute")
def post_review(request: Request, club_id: int, post_id: int, data: Review, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return clubs.review_post(db, club_id, user, post_id, data.action)


# --- meetings and RSVPs -------------------------------------------------------------------------------------------------------------

class RepeatRequest(BaseModel):
    model_config = STRICT
    tz: str = Field(min_length=1, max_length=64)


@router.get("/clubs/{club_id}/meetings")
@limiter.limit("90/minute")
def meetings_list(request: Request, response: Response, club_id: int, when: Literal["past"] = Query(...), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Meetings that are over, newest first: every one on Club Plus and Club Large, none on free (the record is kept, only hidden).
    The upcoming one is `next_meeting` on the club."""
    _no_store(response)
    from services import club_extras
    return club_extras.past_meetings(db, club_id, user)


@router.get("/clubs/{club_id}/export/summary")
@limiter.limit("30/minute")
def export_summary(request: Request, response: Response, club_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """What the club export holds (the owner only): members, books, meetings and posts, as counts."""
    _no_store(response)
    from services import club_extras
    return club_extras.export_summary(db, club_id, user)


@router.get("/clubs/{club_id}/export")
@limiter.limit("6/minute")
def export_club(request: Request, club_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The club's data as a zip of four CSV files (the owner only; free for every club). Names and roles only, never email addresses."""
    from services import club_extras
    name, data = club_extras.export_zip(db, club_id, user)
    return Response(data, media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"})


@router.post("/clubs/{club_id}/meetings/{meeting_id}/repeat", status_code=201)
@limiter.limit("30/minute")
def meeting_repeat(request: Request, response: Response, club_id: int, meeting_id: int, data: RepeatRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Same time next month, in the given IANA zone. Owners and admins."""
    _no_store(response)
    return club_meetings.repeat_meeting(db, club_id, user, meeting_id, data.tz)


@router.post("/clubs/{club_id}/meetings", status_code=201)
@limiter.limit("30/minute")
def meeting_create(request: Request, response: Response, club_id: int, data: MeetingCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return club_meetings.create_meeting(db, club_id, user, data.model_dump())


@router.patch("/clubs/{club_id}/meetings/{meeting_id}")
@limiter.limit("30/minute")
def meeting_update(request: Request, response: Response, club_id: int, meeting_id: int, data: MeetingUpdate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return club_meetings.update_meeting(db, club_id, user, meeting_id, data.model_dump(exclude_unset=True))


@router.delete("/clubs/{club_id}/meetings/{meeting_id}", status_code=204)
@limiter.limit("30/minute")
def meeting_delete(request: Request, club_id: int, meeting_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    club_meetings.delete_meeting(db, club_id, user, meeting_id)
    return Response(status_code=204)


@router.put("/clubs/{club_id}/meetings/{meeting_id}/rsvp")
@limiter.limit("30/minute")
def meeting_rsvp(request: Request, response: Response, club_id: int, meeting_id: int, data: RsvpRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return club_meetings.set_rsvp(db, club_id, user, meeting_id, data.status)


@router.get("/clubs/{club_id}/meetings/{meeting_id}.ics")
@limiter.limit("30/minute")
def meeting_ics(request: Request, club_id: int, meeting_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """A one-off calendar file for members, not a subscription feed."""
    body = club_meetings.ics(db, club_id, user, meeting_id)
    return Response(content=body, media_type="text/calendar; charset=utf-8",
                    headers={"Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow", "Content-Disposition": 'attachment; filename="club-meeting.ics"'})


# --- suggestions and votes ----------------------------------------------------------------------------------------------------------

@router.get("/clubs/{club_id}/suggestions")
@limiter.limit("90/minute")
def suggestions_list(request: Request, response: Response, club_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return {"items": club_meetings.list_suggestions(db, club_id, user)}


@router.post("/clubs/{club_id}/suggestions", status_code=201)
@limiter.limit("30/minute")
def suggestion_create(request: Request, response: Response, club_id: int, data: SuggestionCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return club_meetings.create_suggestion(db, club_id, user, data.book_id, data.note)


@router.post("/clubs/{club_id}/suggestions/close")
@limiter.limit("30/minute")
def suggestions_close(request: Request, response: Response, club_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Owners and admins: the top suggestion becomes the club's upcoming (or current) book and every vote is cleared."""
    _no_store(response)
    return club_meetings.close_vote(db, club_id, user)


@router.delete("/clubs/{club_id}/suggestions/{suggestion_id}", status_code=204)
@limiter.limit("30/minute")
def suggestion_delete(request: Request, club_id: int, suggestion_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    club_meetings.delete_suggestion(db, club_id, user, suggestion_id)
    return Response(status_code=204)


@router.put("/clubs/{club_id}/suggestions/{suggestion_id}/vote")
@limiter.limit("30/minute")
def vote_add(request: Request, response: Response, club_id: int, suggestion_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return club_meetings.set_vote(db, club_id, user, suggestion_id, True)


@router.delete("/clubs/{club_id}/suggestions/{suggestion_id}/vote")
@limiter.limit("30/minute")
def vote_remove(request: Request, response: Response, club_id: int, suggestion_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _no_store(response)
    return club_meetings.set_vote(db, club_id, user, suggestion_id, False)
