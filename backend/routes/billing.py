from typing import Literal

from fastapi.concurrency import run_in_threadpool
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from auth.dependencies import get_current_user
from database import get_db
from models import User
from rate_limit import limiter
from services import billing

router = APIRouter(tags=["billing"])
MAX_WEBHOOK_BYTES = 1_000_000


class CheckoutRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    product: Literal["patron", "club_plus", "club_large"]
    interval: Literal["month", "year"]
    club_id: int | None = Field(default=None, ge=1)
    us_buyer: bool = False          # the buyer confirmed they are in the US (US only at launch); checkout refuses without it


class PortalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cancel: int | None = Field(default=None, ge=1)          # an entitlement id: open the portal straight at cancelling it
    update_card: bool = False                               # open the portal straight at the card form


class SwitchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    product: Literal["club_plus", "club_large"]
    interval: Literal["month", "year"]


@router.post("/me/billing/checkout")
@limiter.limit("10/minute")
def start_checkout(request: Request, data: CheckoutRequest, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The Stripe Checkout address for this product. Only a club's owner can buy Club Plus for it."""
    return billing.checkout(db, current_user, data.product, data.interval, data.club_id, data.us_buyer)


@router.post("/me/billing/portal")
@limiter.limit("10/minute")
def open_portal(request: Request, data: PortalRequest | None = None, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The Stripe billing portal (manage, cancel, update the card). Needs a Stripe customer, i.e. a first checkout."""
    return billing.portal(db, current_user, data.cancel if data else None, bool(data and data.update_card))


class ResumeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    entitlement: int = Field(ge=1)


@router.post("/me/billing/resume")
@limiter.limit("10/minute")
def resume_plan(request: Request, data: ResumeRequest, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """"Renew plan" on a plan set to cancel at the end of its period."""
    return billing.resume(db, current_user, data.entitlement)


@router.get("/patron/ideas")
@limiter.limit("60/minute")
def patron_ideas(request: Request, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """"What gets built next": Michael's list, in his order, with votes (Patrons and admins)."""
    from services import patron
    return patron.ideas(db, current_user)


@router.post("/patron/ideas/{idea_id}/vote")
@limiter.limit("60/minute")
def patron_vote(request: Request, idea_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Vote for an idea, or take the vote back (a second tap)."""
    from services import patron
    return patron.toggle_vote(db, current_user, idea_id)


@router.get("/me/billing/offer")
@limiter.limit("60/minute")
def plan_offer(request: Request, product: Literal["patron", "club_plus", "club_large"], interval: Literal["month", "year"],
               club_id: int | None = None, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """The price, trial, founding price and renewal line a buy flow shows before Checkout opens."""
    return billing.offer(db, current_user, product, interval, club_id)


@router.post("/me/billing/club/{club_id}/switch")
@limiter.limit("10/minute")
def switch_club_plan(request: Request, club_id: int, data: SwitchRequest, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Club Plus <-> Club Large on the club's own subscription (owner who pays only)."""
    return billing.switch_club_plan(db, current_user, club_id, data.product, data.interval)


@router.get("/me/billing")
@limiter.limit("60/minute")
def my_billing(request: Request, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return billing.summary(db, current_user)


@router.get("/billing/prices")
@limiter.limit("60/minute")
def public_prices(request: Request):
    """What each plan costs (cents) and the founding prices, for the Plans page: no account needed, nothing personal."""
    return {"prices": billing.prices(), "founding": {"club_plus_year": billing.FOUNDING_CENTS[("club_plus", "year")],
                                                     "patron_month": billing.FOUNDING_CENTS[("patron", "month")]}}


@router.post("/billing/webhook")
async def stripe_webhook(request: Request, db: Session = Depends(get_db)):
    """Stripe's event feed. The Stripe-Signature header is verified; each event id is handled once."""
    from fastapi import HTTPException
    payload = await request.body()
    if len(payload) > MAX_WEBHOOK_BYTES:
        raise HTTPException(status_code=413, detail={"code": "too_large"})
    # Database (and Stripe) work runs in the thread pool, never on the event loop, so a slow call can't stall other requests.
    return await run_in_threadpool(billing.process_webhook, db, payload, request.headers.get("stripe-signature", ""))
