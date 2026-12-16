"""Stripe Checkout, the billing portal and the webhook (T77A). Test mode until Michael switches it (see `Settings`).

Bookvane never sees card data: Checkout and the portal are Stripe's pages. All Stripe calls go through `gateway`, so tests replace it;
the webhook signature is verified by the Stripe SDK itself (`construct_event`). Counters are daily totals only.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import case, func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from database import settings
from models import BillingConsent, BillingCustomer, BillingEvent, Entitlement, User
from services import entitlements
from services.event_counts import record_event

log = logging.getLogger("bookvane.billing")

PRODUCTS = ("patron", "club_plus", "club_large")
CLUB_PRODUCTS = ("club_plus", "club_large")
INTERVALS = ("month", "year")
STATUS = {"active": "active", "trialing": "trialing", "past_due": "past_due", "unpaid": "past_due",
          "canceled": "canceled", "incomplete_expired": "canceled", "paused": "canceled"}       # 'incomplete' is not entitled yet


TRIAL_DAYS = 30                       # one 30-day trial per club, on its first plan, no card needed (Michael, 15 Dec)
FOUNDING_PATRONS = 50                 # $3.99 a month for life, monthly only
FOUNDING_CLUBS = 20                   # $48 a year, Club Plus yearly only, given when a club first pays
NAMES = {"patron": "Patron", "club_plus": "Club Plus", "club_large": "Club Large"}
CENTS = {("patron", "month"): 499, ("patron", "year"): 4900, ("club_plus", "month"): 800, ("club_plus", "year"): 7200,
         ("club_large", "month"): 1500, ("club_large", "year"): 14400}     # what the renewal line states; Stripe's prices must match
FOUNDING_CENTS = {("patron", "month"): 399, ("club_plus", "year"): 4800}


def fail(status: int, code: str) -> HTTPException:
    return HTTPException(status, detail={"code": code})


class StripeGateway:
    """The only code that talks to Stripe. Imported lazily so the app starts without the SDK being used."""

    def _key(self) -> str:
        return settings.stripe_secret_key.get_secret_value()

    def create_customer(self, *, email: str, user_id: str) -> str:
        import stripe
        return stripe.Customer.create(email=email, metadata={"user_id": user_id}, api_key=self._key())["id"]

    def create_checkout_session(self, **kwargs) -> str:
        import stripe
        return stripe.checkout.Session.create(mode="subscription", api_key=self._key(), **kwargs)["url"]

    def create_portal_session(self, *, customer: str, return_url: str, flow_data: dict | None = None) -> str:
        import stripe
        extra = {"flow_data": flow_data} if flow_data else {}
        return stripe.billing_portal.Session.create(customer=customer, return_url=return_url, api_key=self._key(), **extra)["url"]

    def switch_price(self, subscription_id: str, price: str) -> None:
        """Move a subscription to another price (Club Plus <-> Club Large): the same subscription, prorated, never a second one."""
        import stripe
        sub = stripe.Subscription.retrieve(subscription_id, api_key=self._key())
        stripe.Subscription.modify(subscription_id, items=[{"id": sub["items"]["data"][0]["id"], "price": price}],
                                   proration_behavior="create_prorations", api_key=self._key())

    def set_cancel_at_period_end(self, subscription_id: str, cancel: bool) -> None:
        """True: the plan runs to the end of the paid period, then ends. False: renew it again ("Renew plan")."""
        import stripe
        stripe.Subscription.modify(subscription_id, cancel_at_period_end=cancel, api_key=self._key())

    def paid_invoices(self, subscription_id: str) -> int:
        import stripe
        return sum(1 for inv in stripe.Invoice.list(subscription=subscription_id, status="paid", limit=5, api_key=self._key())["data"] if inv.get("amount_paid"))

    def add_founding_discount(self, invoice_id: str, subscription_id: str, coupon: str) -> None:
        """The founding club price on this (draft) invoice and on the subscription, so every renewal keeps it."""
        import stripe
        stripe.Invoice.modify(invoice_id, discounts=[{"coupon": coupon}], api_key=self._key())
        stripe.Subscription.modify(subscription_id, discounts=[{"coupon": coupon}], api_key=self._key())

    def cancel_and_refund(self, subscription_id: str) -> None:
        """Cancel at once and refund anything already paid (a purchase from outside the US)."""
        import stripe
        stripe.Subscription.cancel(subscription_id, api_key=self._key())
        for invoice in stripe.Invoice.list(subscription=subscription_id, limit=3, api_key=self._key())["data"]:
            intent = invoice.get("payment_intent")
            if invoice.get("amount_paid") and intent:
                stripe.Refund.create(payment_intent=intent if isinstance(intent, str) else intent["id"], api_key=self._key())

    def retrieve_subscription(self, subscription_id: str) -> dict:
        import stripe
        return json.loads(str(stripe.Subscription.retrieve(subscription_id, api_key=self._key())))

    def cancel_subscription(self, subscription_id: str) -> None:
        import stripe
        stripe.Subscription.cancel(subscription_id, api_key=self._key())

    def construct_event(self, payload: bytes, signature: str) -> dict:
        """Verify the Stripe-Signature header (HMAC and a 5-minute tolerance) and return the event as a plain dict."""
        import stripe
        stripe.Webhook.construct_event(payload, signature, settings.stripe_webhook_secret.get_secret_value())
        return json.loads(payload)


gateway = StripeGateway()


def configured() -> bool:
    return bool(settings.stripe_secret_key and settings.stripe_webhook_secret)


def is_admin(user: User) -> bool:
    return user.email.casefold() in {item.strip().casefold() for item in settings.admin_emails.split(",") if item.strip()}


def can_buy(user: User) -> bool:
    """Until go-live (BILLING_PUBLIC) only admins can buy or open billing; everyone else sees nothing (404)."""
    return settings.billing_public or is_admin(user)


def _gate(user: User) -> None:
    if not can_buy(user):
        raise HTTPException(404, detail="Not found")


def _dollars(cents: int) -> str:
    return f"${cents // 100}" if cents % 100 == 0 else f"${cents / 100:.2f}"


def renewal_line(product: str, interval: str, *, trial: bool = False, founding: bool = False) -> str:
    """The renewal terms shown next to the pay button (launch rules D2). Draft wording, for Michael's approval at Gate A."""
    cents = FOUNDING_CENTS[(product, interval)] if founding else CENTS[(product, interval)]
    terms = f"{NAMES[product]} renews every {interval} at {_dollars(cents)} USD plus tax until you cancel. Cancel any time in Settings."
    return f"Free for {TRIAL_DAYS} days, no card needed. If you add a card, {terms}" if trial else terms


def price_for(product: str, interval: str) -> str | None:
    return {("patron", "month"): settings.stripe_price_patron_month, ("patron", "year"): settings.stripe_price_patron_year,
            ("club_plus", "month"): settings.stripe_price_clubplus_month, ("club_plus", "year"): settings.stripe_price_clubplus_year,
            ("club_large", "month"): settings.stripe_price_clublarge_month, ("club_large", "year"): settings.stripe_price_clublarge_year}[(product, interval)]


def _product_by_price(price_id: str | None) -> str | None:
    for product in PRODUCTS:
        for interval in INTERVALS:
            if price_id and price_for(product, interval) == price_id:
                return product
    return None


def _count(db: Session, name: str) -> None:
    try:
        record_event(db, name)
    except SQLAlchemyError:
        db.rollback()


def _site() -> str:
    return (settings.frontend_base_url or "https://bookvane.me").rstrip("/")


def _club_exists(db: Session, club_id: int) -> bool:
    if db.scalar(text("SELECT to_regclass('clubs')")) is None:
        return True            # before the clubs table exists nothing can be checked (and nothing references it)
    return db.scalar(text("SELECT 1 FROM clubs WHERE id = :c"), {"c": club_id}) is not None


def _owns_club(db: Session, user_id, club_id: int) -> bool:
    """Only a club's owner may buy Club Plus for it. Answers False until the clubs table exists."""
    if db.scalar(text("SELECT to_regclass('clubs')")) is None:
        return False
    return db.scalar(text("SELECT 1 FROM clubs WHERE id = :c AND owner_id = :u"), {"c": club_id, "u": user_id}) is not None


# --- reader endpoints -------------------------------------------------------------------------------------------------

def _customer(db: Session, user: User) -> str:
    row = db.get(BillingCustomer, user.id)
    if row is not None:
        return row.stripe_customer_id
    created = gateway.create_customer(email=user.email, user_id=str(user.id))
    db.execute(insert(BillingCustomer).values(user_id=user.id, stripe_customer_id=created).on_conflict_do_nothing(index_elements=["user_id"]))
    db.commit()
    return db.get(BillingCustomer, user.id).stripe_customer_id


def _trial_eligible(db: Session, club_id: int) -> bool:
    """One trial per club, ever, whichever plan it starts on: only a club that has never had a plan row."""
    return db.scalar(select(Entitlement.id).where(Entitlement.club_id == club_id).limit(1)) is None


def _founding_patron(db: Session, user: User, interval: str) -> str | None:
    coupon = settings.stripe_coupon_founding_patron
    if not coupon or interval != "month":
        return None
    if db.scalar(select(Entitlement.id).where(Entitlement.user_id == user.id, Entitlement.kind == "patron").limit(1)) is not None:
        return None                                                   # a returning Patron pays the normal price
    taken = db.scalar(select(func.count()).select_from(Entitlement).where(Entitlement.kind == "patron", Entitlement.founding.is_(True))) or 0
    return coupon if taken < FOUNDING_PATRONS else None


def prices() -> dict:
    """What each plan costs (cents), for the screens: they never type a price in. The same table the renewal line uses."""
    out: dict = {}
    for (product, interval), cents in CENTS.items():
        out.setdefault(product, {})[interval] = cents
    return out


def founding_patrons_left(db: Session) -> int | None:
    if not settings.stripe_coupon_founding_patron:
        return None
    taken = db.scalar(select(func.count()).select_from(Entitlement).where(Entitlement.kind == "patron", Entitlement.founding.is_(True))) or 0
    return max(0, FOUNDING_PATRONS - taken)


def offer(db: Session, user: User, product: str, interval: str, club_id: int | None) -> dict:
    """What a buy flow shows before Checkout opens: the price, the trial, a founding price, and the exact renewal line Checkout will carry
    (so the app and Stripe always say the same)."""
    _gate(user)
    trial, coupon = False, None
    if product == "patron":
        coupon = _founding_patron(db, user, interval)
    elif club_id is not None and _owns_club(db, user.id, club_id):
        trial = _trial_eligible(db, club_id)
    else:
        raise HTTPException(404, detail="Club not found")
    cents = FOUNDING_CENTS[(product, interval)] if coupon else CENTS[(product, interval)]
    return {"product": product, "interval": interval, "cents": cents, "trial_days": TRIAL_DAYS if trial else 0, "founding": bool(coupon),
            "renewal_line": renewal_line(product, interval, trial=trial, founding=bool(coupon)), "prices": prices(),
            "founding_patrons_left": founding_patrons_left(db) if product == "patron" else None}


def resume(db: Session, user: User, entitlement_id: int) -> dict:
    """"Renew plan": a plan set to cancel at the end of its period renews again after all."""
    _gate(user)
    if not configured():
        raise fail(503, "billing_not_configured")
    row = db.scalar(select(Entitlement).where(Entitlement.id == entitlement_id, Entitlement.user_id == user.id, Entitlement.status != "canceled"))
    if row is None:
        raise HTTPException(404, detail="Plan not found")
    if not row.cancel_at_period_end:
        raise fail(409, "not_cancelling")
    gateway.set_cancel_at_period_end(row.stripe_subscription_id, False)
    row.cancel_at_period_end = False                     # the webhook confirms it
    db.commit()
    return {"status": "renewing"}


def checkout(db: Session, user: User, product: str, interval: str, club_id: int | None, us_buyer: bool = False) -> dict:
    _gate(user)
    if not configured():
        raise fail(503, "billing_not_configured")
    if not us_buyer:
        raise fail(422, "us_only")                                    # US buyers only at launch (launch rules B2)
    price = price_for(product, interval)
    if not price:
        raise fail(503, "price_not_configured")
    trial, takeover = False, None
    if product == "patron":
        if club_id is not None:
            raise fail(422, "club_id_not_allowed")
        if entitlements.is_patron(db, user):
            raise fail(409, "already_subscribed")
        coupon = _founding_patron(db, user, interval)
    else:
        if club_id is None:
            raise fail(422, "club_id_required")
        if not _owns_club(db, user.id, club_id):
            raise HTTPException(404, detail="Club not found")
        takeover = takeover_from(db, club_id, user.id) if entitlements.is_paid(entitlements.club_plan(db, club_id)) else None
        if entitlements.is_paid(entitlements.club_plan(db, club_id)) and takeover is None:
            raise fail(409, "already_subscribed")          # one live club plan per club; Plus <-> Large is a switch, not a second plan
        trial = _trial_eligible(db, club_id)
        coupon = None                                      # the founding club price is given at the first payment (invoice.created)
    customer = _customer(db, user)
    meta = {"user_id": str(user.id), "product": product, **({"club_id": str(club_id)} if club_id is not None else {}),
            "terms_version": settings.terms_version, "trial_days": str(TRIAL_DAYS if trial else 0), "founding": "1" if coupon else "0"}
    subscription_data: dict = {"metadata": meta}
    extra: dict = {}
    takeover_end = takeover if product in CLUB_PRODUCTS else None
    if takeover_end is not None and takeover_end > datetime.now(timezone.utc) + timedelta(hours=49):
        subscription_data["trial_end"] = int(takeover_end.timestamp())   # billing starts when the old plan ends (Stripe needs 48h ahead)
        meta["takeover"] = "1"
    if trial:
        subscription_data |= {"trial_period_days": TRIAL_DAYS, "trial_settings": {"end_behavior": {"missing_payment_method": "cancel"}}}
        extra["payment_method_collection"] = "if_required"
    extra |= {"discounts": [{"coupon": coupon}]} if coupon else {"allow_promotion_codes": True}      # Stripe takes one or the other
    if settings.stripe_tax_enabled:
        extra |= {"automatic_tax": {"enabled": True}, "customer_update": {"address": "auto", "name": "auto"}}
    if settings.stripe_terms_consent:
        extra["consent_collection"] = {"terms_of_service": "required"}
    line = renewal_line(product, interval, trial=trial, founding=bool(coupon))
    session = dict(customer=customer, line_items=[{"price": price, "quantity": 1}], client_reference_id=str(user.id), metadata=meta,
                   subscription_data=subscription_data, billing_address_collection="required", custom_text={"submit": {"message": line}},
                   success_url=f"{_site()}/settings/billing?checkout=success", cancel_url=f"{_site()}/settings/billing?checkout=cancelled", **extra)
    try:
        url = gateway.create_checkout_session(**session)
    except Exception as exc:  # noqa: BLE001 - a founding coupon used up at Stripe: retry once at the normal price
        if not coupon or "coupon" not in str(exc).lower():
            raise
        meta["founding"] = "0"
        session.pop("discounts")
        session |= {"allow_promotion_codes": True, "custom_text": {"submit": {"message": renewal_line(product, interval)}}}
        url = gateway.create_checkout_session(**session)
    _count(db, "checkout_started")
    return {"url": url, "renewal_line": line, "trial_days": TRIAL_DAYS if trial else 0}


def portal(db: Session, user: User, cancel_entitlement: int | None = None, update_card: bool = False) -> dict:
    """Stripe's billing portal. With `cancel_entitlement` it opens straight at cancelling that plan (launch rules D7: cancel online in a
    click or two, no save offers)."""
    _gate(user)
    if not configured():
        raise fail(503, "billing_not_configured")
    row = db.get(BillingCustomer, user.id)
    if row is None:
        raise fail(409, "no_customer")
    flow = None
    if cancel_entitlement is not None:
        ent = db.scalar(select(Entitlement).where(Entitlement.id == cancel_entitlement, Entitlement.user_id == user.id, Entitlement.status != "canceled"))
        if ent is None:
            raise HTTPException(404, detail="Plan not found")
        flow = {"type": "subscription_cancel", "subscription_cancel": {"subscription": ent.stripe_subscription_id},
                "after_completion": {"type": "redirect", "redirect": {"return_url": f"{_site()}/settings/billing?cancelled=1"}}}
    if update_card and flow is None:                     # "Add a card" in a trial, "Payment failed": straight to the card form
        flow = {"type": "payment_method_update"}
    return {"url": gateway.create_portal_session(customer=row.stripe_customer_id, return_url=f"{_site()}/settings/billing", flow_data=flow)}


def switch_club_plan(db: Session, user: User, club_id: int, product: str, interval: str) -> dict:
    """Club Plus <-> Club Large on the club's own subscription (the offer at 100 members). The webhook then updates the plan's kind."""
    _gate(user)
    if not configured():
        raise fail(503, "billing_not_configured")
    if product not in CLUB_PRODUCTS:
        raise fail(422, "club_plan_required")
    if not _owns_club(db, user.id, club_id):
        raise HTTPException(404, detail="Club not found")
    now = datetime.now(timezone.utc)
    rows = db.scalars(select(Entitlement).where(Entitlement.club_id == club_id, Entitlement.user_id == user.id,
                                                Entitlement.kind.in_(CLUB_PRODUCTS))).all()
    row = next((r for r in rows if entitlements.is_live(r, now)), None)
    if row is None:
        raise fail(409, "no_club_plan")
    price = price_for(product, interval)
    if not price:
        raise fail(503, "price_not_configured")
    if row.kind == product and row.interval == interval:
        raise fail(409, "already_on_plan")
    gateway.switch_price(row.stripe_subscription_id, price)
    _count(db, "club_plan_switched")
    return {"status": "switching", "product": product, "interval": interval}


# --- plan endings (step 10) -------------------------------------------------------------------------------------------------

def _live_club_rows(db: Session, club_id: int, user_id=None) -> list:
    now = datetime.now(timezone.utc)
    query = select(Entitlement).where(Entitlement.club_id == club_id, Entitlement.kind.in_(CLUB_PRODUCTS)).with_for_update()
    if user_id is not None:
        query = query.where(Entitlement.user_id == user_id)
    return [row for row in db.scalars(query) if entitlements.is_live(row, now)]


def end_at_period_end(db: Session, club_id: int, user_id) -> int:
    """The payer leaves the club, hands it over or deletes their account: their plan for it runs to the end of the period already paid
    for, then ends (no proration, no refund). Nothing changes for the club until then. Returns how many plans were set to end."""
    rows = _live_club_rows(db, club_id, user_id)
    for row in rows:
        if not row.cancel_at_period_end:
            if configured():
                gateway.set_cancel_at_period_end(row.stripe_subscription_id, True)
            row.cancel_at_period_end = True
    db.flush()
    return len(rows)


def cancel_club_now(db: Session, club_id: int) -> None:
    """The club is deleted: its plan is cancelled at once (the club is gone, there is nothing left to pay for). The record is kept."""
    for row in _live_club_rows(db, club_id):
        if configured():
            gateway.cancel_subscription(row.stripe_subscription_id)
        row.status = "canceled"
    db.flush()


def takeover_from(db: Session, club_id: int, user_id) -> datetime | None:
    """A club whose plan is running out (its payer left or handed it over) can be taken over by the new owner: their own plan starts when
    the old one ends (no new trial, the normal price). Returns that end, or None when the club's live plans aren't all ending."""
    rows = _live_club_rows(db, club_id)
    if not rows or any(not row.cancel_at_period_end or row.user_id == user_id for row in rows):
        return None
    return max((row.current_period_end for row in rows if row.current_period_end), default=None)


def club_plan_detail(db: Session, club_id: int) -> dict | None:
    """The club's live plan for its owner's Club plan sheet: status (trialing / active / past_due), when it renews or the trial ends, the
    price, and whether it is set to cancel. None on free."""
    now = datetime.now(timezone.utc)
    rows = db.scalars(select(Entitlement).where(Entitlement.club_id == club_id, Entitlement.kind.in_(CLUB_PRODUCTS))
                      .order_by(Entitlement.id.desc())).all()
    row = next((r for r in rows if entitlements.is_live(r, now)), None)
    if row is None:
        return None
    return {"entitlement_id": row.id, "kind": row.kind, "status": row.status, "interval": row.interval, "price_cents": _price_cents(row),
            "payer_id": str(row.user_id) if row.user_id else None,
            "current_period_end": row.current_period_end.isoformat() if row.current_period_end else None,
            "cancel_at_period_end": row.cancel_at_period_end, "founding": row.founding}


def _price_cents(row: Entitlement) -> int | None:
    founding = FOUNDING_CENTS.get((row.kind, row.interval)) if row.founding else None
    return founding or row.unit_amount or CENTS.get((row.kind, row.interval or "month"))


def summary(db: Session, user: User) -> dict:
    now = datetime.now(timezone.utc)
    rows = db.scalars(select(Entitlement).where(Entitlement.user_id == user.id).order_by(Entitlement.id)).all()
    club_ids = [row.club_id for row in rows if row.club_id]
    names = dict(db.execute(text("SELECT id, name FROM clubs WHERE id = ANY(:ids)"), {"ids": club_ids}).all()) if club_ids else {}
    items = [{"id": row.id, "kind": row.kind, "club_id": row.club_id, "club_name": names.get(row.club_id), "status": row.status,
              "active": entitlements.is_live(row, now), "founding": row.founding, "price_cents": _price_cents(row),
              "grace_ends": (row.payment_failed_at + timedelta(days=entitlements.GRACE_DAYS)).astimezone(timezone.utc).isoformat() if row.payment_failed_at else None,
              "in_grace": entitlements.in_grace(row, now), "current_period_end": row.current_period_end.isoformat() if row.current_period_end else None,
              "cancel_at_period_end": row.cancel_at_period_end, "interval": row.interval} for row in rows]
    return {"enabled": configured(), "public": settings.billing_public, "can_buy": can_buy(user), "us_only": True,
            "early_access": is_admin(user) or entitlements.is_patron(db, user, now),
            "patron_ideas": db.scalar(text("SELECT count(*) FROM patron_ideas WHERE active")) or 0,     # the Settings row shows once Michael adds some
            "patron": any(item["kind"] == "patron" and item["active"] for item in items), "entitlements": items}


# --- the webhook -------------------------------------------------------------------------------------------------------

def _seconds(value) -> datetime | None:
    return datetime.fromtimestamp(int(value), tz=timezone.utc) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def apply_subscription(db: Session, sub: dict, created: int, counts: list[str], *, session_meta: dict | None = None) -> None:
    """Create or update the entitlement for a Stripe subscription object. Older events than the last applied one are ignored."""
    status = STATUS.get(sub.get("status"))
    if status is None:
        return
    meta = {**(session_meta or {}), **(sub.get("metadata") or {})}
    items = (sub.get("items") or {}).get("data") or [{}]
    item = items[0]
    price = item.get("price") or {}
    by_price = _product_by_price(price.get("id"))
    # A club plan's kind follows its price, so a switch between Club Plus and Club Large (same subscription, new price) shows; the
    # checkout's metadata is the fallback for a price we do not know.
    product = by_price if by_price in CLUB_PRODUCTS and meta.get("product") in CLUB_PRODUCTS else (meta.get("product") or by_price)
    user_id = meta.get("user_id")
    if user_id is None and sub.get("customer"):
        user_id = db.scalar(select(BillingCustomer.user_id).where(BillingCustomer.stripe_customer_id == sub["customer"]))
    known = db.scalar(select(Entitlement.id).where(Entitlement.stripe_subscription_id == sub.get("id")))
    # A subscription we already hold is updated even when its payer deleted their account or its club was deleted (the plan runs to the
    # end of its period, and the record stays); a new one needs a reader and, for a club plan, a club.
    if product not in PRODUCTS or (known is None and (not user_id or db.get(User, user_id) is None)):
        log.warning("Subscription %s has no known reader or product; ignored", sub.get("id"))
        return
    club_id = int(meta["club_id"]) if product in CLUB_PRODUCTS and str(meta.get("club_id", "")).isdigit() else None
    if known is None and product in CLUB_PRODUCTS and (club_id is None or not _club_exists(db, club_id)):
        log.warning("Subscription %s is for a club that does not exist; ignored", sub.get("id"))
        return
    recurring = price.get("recurring") or {}
    existing = db.scalar(select(Entitlement).where(Entitlement.stripe_subscription_id == sub["id"]).with_for_update())
    if existing is not None and existing.stripe_event_created > created:
        return
    period_end = _seconds(sub.get("current_period_end") or item.get("current_period_end"))
    values = dict(status=status, current_period_end=period_end, cancel_at_period_end=bool(sub.get("cancel_at_period_end")),
                  interval=recurring.get("interval") if recurring.get("interval") in INTERVALS else None, unit_amount=price.get("unit_amount"),
                  currency=(price.get("currency") or "")[:3] or None, stripe_event_created=created)
    now = datetime.now(timezone.utc)
    if existing is None:
        db.add(Entitlement(user_id=user_id, kind=product, club_id=club_id, stripe_subscription_id=sub["id"],
                           payment_failed_at=now if status == "past_due" else None, **values))
        if status in ("active", "trialing"):
            counts.append(f"{product}_started")
    else:
        if existing.kind != product and existing.kind in CLUB_PRODUCTS and product in CLUB_PRODUCTS:
            existing.kind = product                                                   # switched between Club Plus and Club Large
        previous = existing.status
        for key, value in values.items():
            setattr(existing, key, value)
        if status == "past_due":
            existing.payment_failed_at = existing.payment_failed_at or now
        else:
            existing.payment_failed_at = None
        if status == "canceled" and previous != "canceled":
            counts.append("subscription_canceled")
        if status in ("active", "trialing") and previous == "canceled":
            counts.append(f"{product}_started")      # the same subscription came back


def _invoice_subscription(invoice: dict) -> str | None:
    found = invoice.get("subscription") or ((invoice.get("parent") or {}).get("subscription_details") or {}).get("subscription")
    return found if isinstance(found, str) else (found or {}).get("id")


def _after_checkout(db: Session, session: dict, sub: dict, meta: dict, user_id, created: int, counts: list[str]) -> None:
    """Keep the proof of consent (launch rules D9), mark a founding price, and refuse a buyer outside the US (B2): cancelled at once and
    refunded if anything was paid."""
    sub_id = session["subscription"]
    row = db.scalar(select(Entitlement).where(Entitlement.stripe_subscription_id == sub_id).with_for_update())
    if row is not None and meta.get("founding") == "1":
        row.founding = True
    price = (((sub.get("items") or {}).get("data") or [{}])[0].get("price") or {})
    product = meta.get("product") if meta.get("product") in PRODUCTS else (row.kind if row is not None else None)
    if product is not None:
        known = user_id if user_id and db.get(User, user_id) is not None else None
        db.execute(insert(BillingConsent).values(
            user_id=known, stripe_subscription_id=sub_id, product=product, interval=(price.get("recurring") or {}).get("interval"),
            amount=FOUNDING_CENTS.get((product, (price.get("recurring") or {}).get("interval"))) if meta.get("founding") == "1" else price.get("unit_amount"),
            currency=(price.get("currency") or "")[:3] or None, trial_days=int(meta.get("trial_days") or 0) if str(meta.get("trial_days", "0")).isdigit() else 0,
            founding=meta.get("founding") == "1", terms_version=str(meta.get("terms_version") or settings.terms_version)[:40],
            terms_accepted=((session.get("consent") or {}).get("terms_of_service") == "accepted"),
            consented_at=datetime.fromtimestamp(created or session.get("created") or 0, timezone.utc)).on_conflict_do_nothing(index_elements=["stripe_subscription_id"]))
    country = (((session.get("customer_details") or {}).get("address") or {}).get("country") or "").upper()
    if country and country != "US":
        gateway.cancel_and_refund(sub_id)
        if row is not None:
            row.status = "canceled"
        counts.append("non_us_refused")


FOUNDING_LOCK = 770_020          # pg_advisory_xact_lock key: two first payments cannot both take the 20th founding place


def _founding_club_on_first_payment(db: Session, invoice: dict, counts: list[str]) -> None:
    """The founding club price goes to the first 20 clubs that PAY (Michael, 15 Dec): when the first real invoice of a club's first plan
    (Club Plus yearly, after its free trial) is drafted, the discount is put on it and on the subscription, while places remain. A club that
    had a plan before (a returning club) never gets it."""
    coupon = settings.stripe_coupon_founding_club
    sub_id = _invoice_subscription(invoice)
    if not coupon or not sub_id or invoice.get("status") != "draft" or not invoice.get("amount_due"):
        return
    row = db.scalar(select(Entitlement).where(Entitlement.stripe_subscription_id == sub_id).with_for_update())
    if row is None or row.kind != "club_plus" or row.interval != "year" or row.founding or row.club_id is None:
        return
    if db.scalar(select(Entitlement.id).where(Entitlement.club_id == row.club_id, Entitlement.id != row.id).limit(1)) is not None:
        return
    db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": FOUNDING_LOCK})
    taken = db.scalar(select(func.count()).select_from(Entitlement).where(Entitlement.kind == "club_plus", Entitlement.founding.is_(True))) or 0
    if taken >= FOUNDING_CLUBS:
        return
    try:
        if gateway.paid_invoices(sub_id):
            return                                                    # not the first payment: founding is only ever given at the start
        gateway.add_founding_discount(invoice["id"], sub_id, coupon)
    except Exception:  # noqa: BLE001 - a coupon used up at Stripe, or the invoice already final: the normal price stands
        log.warning("Founding price not added to %s", sub_id)
        return
    row.founding = True
    counts.append("founding_club_given")


def handle_event(db: Session, event: dict, counts: list[str]) -> None:
    kind, obj, created = event.get("type"), (event.get("data") or {}).get("object") or {}, int(event.get("created") or 0)
    if kind == "checkout.session.completed":
        if obj.get("mode") != "subscription" or not obj.get("subscription"):
            return
        meta = obj.get("metadata") or {}
        user_id = meta.get("user_id") or obj.get("client_reference_id")
        if user_id and obj.get("customer") and db.get(User, user_id) is not None:
            db.execute(insert(BillingCustomer).values(user_id=user_id, stripe_customer_id=obj["customer"]).on_conflict_do_nothing(index_elements=["user_id"]))
        # The subscription's own events may arrive before or after this one; asking Stripe for it makes the order not matter.
        sub = gateway.retrieve_subscription(obj["subscription"])
        apply_subscription(db, sub, created, counts, session_meta=meta)
        _after_checkout(db, obj, sub, meta, user_id, created, counts)
    elif kind in ("customer.subscription.created", "customer.subscription.updated"):
        apply_subscription(db, obj, created, counts)
    elif kind == "customer.subscription.deleted":
        apply_subscription(db, {**obj, "status": "canceled"}, created, counts)
    elif kind == "invoice.created":
        _founding_club_on_first_payment(db, obj, counts)
    elif kind == "invoice.payment_failed":
        subscription_id = _invoice_subscription(obj)
        row = db.scalar(select(Entitlement).where(Entitlement.stripe_subscription_id == subscription_id).with_for_update()) if subscription_id else None
        if row is not None and row.stripe_event_created <= created and row.status != "canceled":
            row.status, row.stripe_event_created = "past_due", created
            row.payment_failed_at = row.payment_failed_at or datetime.now(timezone.utc)


def process_webhook(db: Session, payload: bytes, signature: str) -> dict:
    """Verify, record the event id once, apply it, count it. A replay is acknowledged and changes nothing; a failure rolls the
    event id back out so Stripe's retry is handled afresh."""
    if not configured():
        raise fail(503, "billing_not_configured")
    try:
        event = gateway.construct_event(payload, signature or "")
    except Exception:  # noqa: BLE001 - a bad signature, a bad body or a stale timestamp are all the same refusal
        raise fail(400, "invalid_signature") from None
    event_id, kind = event.get("id"), event.get("type")
    if not isinstance(event_id, str) or not isinstance(kind, str):
        raise fail(400, "invalid_event")
    counts: list[str] = []
    try:
        first = db.execute(insert(BillingEvent).values(id=event_id, type=kind).on_conflict_do_nothing(index_elements=["id"]).returning(BillingEvent.id)).scalar()
        if first is None:
            db.rollback()
            return {"status": "duplicate"}
        handle_event(db, event, counts)
        db.commit()
    except Exception:  # noqa: BLE001 - whatever went wrong, the event id is rolled back out and Stripe retries
        db.rollback()
        log.exception("Stripe event %s (%s) could not be handled", event_id, kind)
        raise fail(500, "webhook_failed") from None
    for name in counts:
        _count(db, name)
    if settings.resend_api_key and any(name.endswith("_started") for name in counts):
        try:                                   # the purchase confirmation (launch rules D3) right away; the daily run sends it if this fails
            from services import plan_emails
            plan_emails.send_due(db, only="billing", limit=5)
        except Exception:  # noqa: BLE001 - never fail the webhook over an email
            db.rollback()
            log.warning("Purchase confirmation not sent from the webhook; the daily run will send it")
    return {"status": "ok"}


# --- metrics -------------------------------------------------------------------------------------------------------------

def billing_block(db: Session) -> dict:
    """Active subscriptions and MRR for /admin/metrics, from the entitlements table in one statement."""
    monthly = case((Entitlement.interval == "month", Entitlement.unit_amount), (Entitlement.interval == "year", Entitlement.unit_amount / 12.0), else_=0)
    rows = db.execute(select(Entitlement.kind, Entitlement.status, Entitlement.cancel_at_period_end, func.coalesce(Entitlement.currency, "usd"),
                             func.count(), func.coalesce(func.sum(monthly), 0))
                      .where(Entitlement.status.in_(("active", "trialing", "past_due")))
                      .group_by(Entitlement.kind, Entitlement.status, Entitlement.cancel_at_period_end, func.coalesce(Entitlement.currency, "usd"))).all()
    active = {"patron": 0, "club_plus": 0, "club_large": 0}
    mrr: dict[str, int] = {}
    past_due = cancelling = 0
    for kind, status, cancel, currency, count, amount in rows:
        if status == "past_due":
            past_due += count
            continue
        active[kind] += count
        cancelling += count if cancel else 0
        mrr[currency] = mrr.get(currency, 0) + int(round(float(amount)))
    return {"active_subscriptions": active, "past_due": past_due, "cancelling": cancelling, "mrr_minor_units": mrr}
