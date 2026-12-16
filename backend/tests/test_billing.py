"""T77A: Stripe billing foundation. Mocked Stripe calls and webhook payloads signed exactly as Stripe signs them (verified by the SDK)."""
import hashlib
import hmac
import json
import time
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy import delete, event, select, text

WEBHOOK_SECRET = "whsec_test_fixture_secret"
PRICES = {"STRIPE_PRICE_PATRON_MONTH": "price_pm", "STRIPE_PRICE_PATRON_YEAR": "price_py",
          "STRIPE_PRICE_CLUBPLUS_MONTH": "price_cm", "STRIPE_PRICE_CLUBPLUS_YEAR": "price_cy",
          "STRIPE_PRICE_CLUBLARGE_MONTH": "price_lm", "STRIPE_PRICE_CLUBLARGE_YEAR": "price_ly"}
AMOUNTS = {"price_pm": ("month", 500), "price_py": ("year", 5000), "price_cm": ("month", 1000), "price_cy": ("year", 10000), "price_lm": ("month", 1500), "price_ly": ("year", 14400)}
NOW = datetime.now(timezone.utc)


class FakeStripe:
    """Stands in for the Stripe API; the signature check still uses the real SDK."""

    def __init__(self):
        self.calls, self.subscriptions, self.fail_retrieve, self.paid, self.coupon_gone = [], {}, False, {}, False

    def create_customer(self, *, email, user_id):
        self.calls.append(("customer", email, user_id))
        return f"cus_{user_id[:8]}"

    def create_checkout_session(self, **kwargs):
        self.calls.append(("checkout", kwargs))
        return "https://checkout.stripe.test/session"

    def create_portal_session(self, *, customer, return_url, flow_data=None):
        self.calls.append(("portal", customer, return_url, flow_data))
        return "https://billing.stripe.test/portal"

    def switch_price(self, subscription_id, price):
        self.calls.append(("switch", subscription_id, price))

    def cancel_subscription(self, subscription_id):
        self.calls.append(("cancel", subscription_id))

    def cancel_and_refund(self, subscription_id):
        self.calls.append(("cancel_and_refund", subscription_id))

    def set_cancel_at_period_end(self, subscription_id, cancel):
        self.calls.append(("cancel_at_period_end", subscription_id, cancel))

    def paid_invoices(self, subscription_id):
        return self.paid.get(subscription_id, 0)

    def add_founding_discount(self, invoice_id, subscription_id, coupon):
        if self.coupon_gone:
            raise RuntimeError("No such coupon: founding is used up")
        self.calls.append(("founding", invoice_id, subscription_id, coupon))

    def retrieve_subscription(self, subscription_id):
        if self.fail_retrieve:
            raise RuntimeError("stripe is down")
        return self.subscriptions[subscription_id]

    def construct_event(self, payload, signature):
        from services.billing import StripeGateway
        return StripeGateway().construct_event(payload, signature)


@pytest.fixture()
def billing(client, db_session, app_modules, monkeypatch):
    from auth.dependencies import get_current_user
    from rate_limit import limiter
    from services import billing as service, event_counts
    models, settings = app_modules["models"], app_modules["database"].settings
    limiter.reset()
    monkeypatch.setattr(settings, "stripe_secret_key", SecretStr("sk_test_fixture"))
    monkeypatch.setattr(settings, "stripe_webhook_secret", SecretStr(WEBHOOK_SECRET))
    monkeypatch.setattr(settings, "frontend_base_url", "https://bookvane.me")
    monkeypatch.setattr(settings, "billing_public", True)               # the admin-only gate has its own test
    for env, price in PRICES.items():
        monkeypatch.setattr(settings, env.lower(), price)
    fake = FakeStripe()
    monkeypatch.setattr(service, "gateway", fake)
    for table in ("billing_consents", "entitlements", "billing_events", "billing_customers", "event_counts"):
        db_session.execute(text(f"DELETE FROM {table}"))
    db_session.commit()
    event_counts.window.reset()

    class B:
        pass

    b = B()
    b.client, b.db, b.models, b.settings, b.fake, b.service = client, db_session, models, settings, fake, service
    b.users = []

    def user(prefix="pay"):
        item = models.User(email=f"{prefix}-{uuid.uuid4().hex[:8]}@billing-fixture.org", hashed_password="x")
        db_session.add(item)
        db_session.commit()
        b.users.append(item.id)
        return item

    def sign_in(item):
        app_modules["main"].app.dependency_overrides[get_current_user] = lambda: item

    b.user, b.sign_in = user, sign_in
    if db_session.scalar(text("SELECT to_regclass('clubs')")) is not None:        # clubs exist: the club ids these tests use must be real
        holder = user("clubholder")
        for club_id in (1, 2, 5, 6, 7, 8, 9, *range(100, 120)):
            db_session.execute(text("INSERT INTO clubs (id, name, owner_id) VALUES (:i, 'Billing fixture', :u)"), {"i": club_id, "u": holder.id})
        db_session.commit()
    yield b
    app_modules["main"].app.dependency_overrides.pop(get_current_user, None)
    limiter.reset()
    db_session.rollback()
    for table in ("billing_consents", "entitlements", "billing_events", "billing_customers", "event_counts"):
        db_session.execute(text(f"DELETE FROM {table}"))
    if db_session.scalar(text("SELECT to_regclass('clubs')")) is not None:
        db_session.execute(text("DELETE FROM clubs WHERE name = 'Billing fixture'"))
    db_session.execute(delete(models.User).where(models.User.id.in_(b.users)))
    db_session.commit()


def signed(payload: dict, *, secret=WEBHOOK_SECRET, when=None):
    body = json.dumps(payload, separators=(",", ":")).encode()
    stamp = int(when or time.time())
    mac = hmac.new(secret.encode(), f"{stamp}.".encode() + body, hashlib.sha256).hexdigest()
    return body, {"Stripe-Signature": f"t={stamp},v1={mac}", "Content-Type": "application/json"}


def subscription(sub_id, user, *, product="patron", price="price_pm", status="active", club_id=None, cancel=False, period_end=None, customer=None):
    interval, amount = AMOUNTS[price]
    meta = {"user_id": str(user.id), "product": product, **({"club_id": str(club_id)} if club_id else {})}
    return {"id": sub_id, "object": "subscription", "customer": customer or f"cus_{str(user.id)[:8]}", "status": status, "metadata": meta,
            "cancel_at_period_end": cancel, "current_period_end": int((period_end or NOW + timedelta(days=30)).timestamp()),
            "items": {"data": [{"price": {"id": price, "unit_amount": amount, "currency": "usd", "recurring": {"interval": interval}}}]}}


_counter = [0]


def stripe_event(kind, obj, *, created=None, event_id=None):
    _counter[0] += 1
    return {"id": event_id or f"evt_{uuid.uuid4().hex[:12]}", "object": "event", "type": kind, "created": int(created or time.time()) + _counter[0],
            "data": {"object": obj}}


def send(b, payload, **kwargs):
    body, headers = signed(payload, **kwargs)
    return b.client.post("/billing/webhook", content=body, headers=headers)


def entitlement_of(b, sub_id):
    b.db.expire_all()
    return b.db.execute(select(b.models.Entitlement).where(b.models.Entitlement.stripe_subscription_id == sub_id)).scalar_one_or_none()


def counted(b):
    b.db.expire_all()
    return {name: int(n) for name, n in b.db.execute(text("SELECT name, sum(count) FROM event_counts GROUP BY name"))}


def is_patron(b, user):
    from services import entitlements
    b.db.expire_all()
    return entitlements.is_patron(b.db, user)


# --- settings ----------------------------------------------------------------------------------------------------------------

def test_a_live_stripe_key_is_refused_unless_live_mode_is_switched_on(app_modules):
    from database import Settings
    base = dict(DATABASE_URL="postgresql://u:p@localhost/x", SECRET_KEY="x" * 40, IS_DEV=True, _env_file=None)
    assert Settings(STRIPE_SECRET_KEY="sk_test_abc", **base).stripe_secret_key.get_secret_value() == "sk_test_abc"
    assert Settings(STRIPE_SECRET_KEY="rk_test_abc", **base)
    for live in ("sk_live_abc", "rk_live_abc", "whatever"):
        with pytest.raises(ValidationError):
            Settings(STRIPE_SECRET_KEY=live, **base)
    assert Settings(STRIPE_SECRET_KEY="sk_live_abc", STRIPE_ALLOW_LIVE="true", **base)
    assert Settings(**base).stripe_secret_key is None                                           # unset: billing is simply off
    assert "sk_test_abc" not in repr(Settings(STRIPE_SECRET_KEY="sk_test_abc", **base))        # a SecretStr, never printed


# --- checkout and portal -----------------------------------------------------------------------------------------------------

def test_billing_is_off_when_stripe_is_not_configured(billing):
    billing.settings.stripe_secret_key = None
    billing.sign_in(billing.user())
    assert billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True}).status_code == 503
    assert billing.client.get("/me/billing").json() == {"enabled": False, "public": True, "can_buy": True, "us_only": True, "early_access": False, "patron_ideas": 0, "patron": False, "entitlements": []}
    assert billing.client.post("/billing/webhook", content=b"{}").status_code == 503


def test_patron_checkout_uses_the_right_price_creates_one_customer_and_counts_it(billing):
    person = billing.user()
    billing.sign_in(person)
    first = billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "year", "us_buyer": True})
    assert first.status_code == 200 and first.json()["url"] == "https://checkout.stripe.test/session" and first.json()["trial_days"] == 0
    billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True})
    sessions = [call[1] for call in billing.fake.calls if call[0] == "checkout"]
    assert sessions[0]["line_items"] == [{"price": "price_py", "quantity": 1}] and sessions[1]["line_items"][0]["price"] == "price_pm"
    assert sessions[0]["metadata"] == {"user_id": str(person.id), "product": "patron", "terms_version": "draft", "trial_days": "0", "founding": "0"}
    assert sessions[0]["subscription_data"]["metadata"] == sessions[0]["metadata"] and sessions[0]["billing_address_collection"] == "required"
    assert sessions[0]["custom_text"]["submit"]["message"] == "Patron renews every year at $49 USD plus tax until you cancel. Cancel any time in Settings."
    assert sessions[0]["allow_promotion_codes"] is True and "automatic_tax" not in sessions[0] and "consent_collection" not in sessions[0]
    assert sessions[0]["client_reference_id"] == str(person.id) and sessions[0]["success_url"].startswith("https://bookvane.me/")
    assert len([call for call in billing.fake.calls if call[0] == "customer"]) == 1                 # the customer is created once and reused
    assert counted(billing)["checkout_started"] == 2


def test_checkout_refuses_bad_requests_and_an_existing_patron(billing):
    person = billing.user()
    billing.sign_in(person)
    for bad in ({"product": "gold", "interval": "month"}, {"product": "patron", "interval": "week"}, {"product": "patron", "interval": "month", "extra": 1},
                {"product": "patron", "interval": "month", "club_id": 3}, {"product": "club_plus", "interval": "month"}):
        assert billing.client.post("/me/billing/checkout", json=bad).status_code == 422, bad
    billing.settings.stripe_price_patron_month = None
    assert billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True}).status_code == 503
    billing.settings.stripe_price_patron_month = "price_pm"
    billing.db.add(billing.models.Entitlement(user_id=person.id, kind="patron", stripe_subscription_id="sub_have", status="active"))
    billing.db.commit()
    again = billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True})
    assert again.status_code == 409 and again.json()["detail"]["code"] == "already_subscribed"


def test_club_plus_can_only_be_bought_by_the_clubs_owner_and_once(billing, monkeypatch):
    owner, other = billing.user("owner"), billing.user("other")
    monkeypatch.setattr(billing.service, "_owns_club", lambda db, user_id, club_id: club_id == 7 and user_id == owner.id)
    billing.sign_in(other)
    assert billing.client.post("/me/billing/checkout", json={"product": "club_plus", "interval": "month", "club_id": 7, "us_buyer": True}).status_code == 404
    billing.sign_in(owner)
    assert billing.client.post("/me/billing/checkout", json={"product": "club_plus", "interval": "month", "club_id": 8, "us_buyer": True}).status_code == 404
    ok = billing.client.post("/me/billing/checkout", json={"product": "club_plus", "interval": "year", "club_id": 7, "us_buyer": True})
    assert ok.status_code == 200
    session = [call[1] for call in billing.fake.calls if call[0] == "checkout"][-1]
    assert session["line_items"][0]["price"] == "price_cy" and session["metadata"]["club_id"] == "7" and session["metadata"]["product"] == "club_plus"
    billing.db.add(billing.models.Entitlement(user_id=owner.id, kind="club_plus", club_id=7, stripe_subscription_id="sub_plus", status="active"))
    billing.db.commit()
    assert billing.client.post("/me/billing/checkout", json={"product": "club_plus", "interval": "month", "club_id": 7, "us_buyer": True}).status_code == 409


def test_without_a_clubs_table_nobody_owns_a_club(billing):
    if billing.db.scalar(text("SELECT to_regclass('clubs')")) is not None:
        pytest.skip("the clubs table exists: ownership is checked against it")
    assert billing.service._owns_club(billing.db, uuid.uuid4(), 1) is False


def test_the_portal_needs_a_customer_and_returns_the_stripe_address(billing):
    person = billing.user()
    billing.sign_in(person)
    assert billing.client.post("/me/billing/portal").status_code == 409
    billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True})
    portal = billing.client.post("/me/billing/portal")
    assert portal.status_code == 200 and portal.json() == {"url": "https://billing.stripe.test/portal"}
    assert [call for call in billing.fake.calls if call[0] == "portal"][0][2:] == ("https://bookvane.me/settings/billing", None)


def test_the_billing_summary_shows_status_without_any_stripe_ids(billing):
    person = billing.user()
    billing.sign_in(person)
    billing.db.add(billing.models.Entitlement(user_id=person.id, kind="patron", stripe_subscription_id="sub_secret_id", status="active",
                                              interval="month", current_period_end=NOW + timedelta(days=9), cancel_at_period_end=True))
    billing.db.add(billing.models.BillingCustomer(user_id=person.id, stripe_customer_id="cus_secret_id"))
    billing.db.commit()
    response = billing.client.get("/me/billing")
    body = response.json()
    assert body["enabled"] is True and body["patron"] is True and len(body["entitlements"]) == 1
    row = body["entitlements"][0]
    assert (row["kind"], row["status"], row["active"], row["in_grace"], row["cancel_at_period_end"], row["interval"]) == ("patron", "active", True, False, True, "month")
    assert "sub_secret_id" not in response.text and "cus_secret_id" not in response.text
    assert {c.name for c in billing.models.BillingCustomer.__table__.columns} == {"user_id", "stripe_customer_id", "created_at"}   # no card data


# --- the webhook: signature, idempotency, lifecycle ----------------------------------------------------------------------------

def test_a_bad_signature_is_refused_and_nothing_is_recorded(billing):
    person = billing.user()
    payload = stripe_event("customer.subscription.created", subscription("sub_x", person))
    body, headers = signed(payload)
    assert billing.client.post("/billing/webhook", content=body, headers={"Content-Type": "application/json"}).status_code == 400          # no header
    assert billing.client.post("/billing/webhook", content=body, headers={**headers, "Stripe-Signature": "t=1,v1=bad"}).status_code == 400
    assert billing.client.post("/billing/webhook", content=body + b" ", headers=headers).status_code == 400                                  # tampered body
    wrong = signed(payload, secret="whsec_other")
    assert billing.client.post("/billing/webhook", content=wrong[0], headers=wrong[1]).status_code == 400
    stale = signed(payload, when=time.time() - 3600)
    assert billing.client.post("/billing/webhook", content=stale[0], headers=stale[1]).status_code == 400                                    # replayed an hour late
    assert billing.db.scalar(text("SELECT count(*) FROM billing_events")) == 0 and entitlement_of(billing, "sub_x") is None
    assert send(billing, payload).status_code == 200


def test_a_replayed_event_changes_nothing_and_counts_once(billing):
    person = billing.user()
    payload = stripe_event("customer.subscription.created", subscription("sub_once", person), event_id="evt_same")
    assert send(billing, payload).json() == {"status": "ok"}
    assert send(billing, payload).json() == {"status": "duplicate"}
    assert send(billing, payload).json() == {"status": "duplicate"}
    assert billing.db.scalar(text("SELECT count(*) FROM entitlements")) == 1 and billing.db.scalar(text("SELECT count(*) FROM billing_events")) == 1
    assert counted(billing) == {"patron_started": 1}


def test_the_whole_patron_lifecycle(billing):
    person = billing.user()
    sub_id = "sub_life"
    assert not is_patron(billing, person)
    # 1. checkout completes: the subscription is fetched from Stripe, whatever order the events arrive in
    billing.fake.subscriptions[sub_id] = subscription(sub_id, person)
    done = stripe_event("checkout.session.completed", {"mode": "subscription", "customer": f"cus_{str(person.id)[:8]}", "subscription": sub_id,
                                                       "client_reference_id": str(person.id), "metadata": {"user_id": str(person.id), "product": "patron"}})
    assert send(billing, done).status_code == 200
    row = entitlement_of(billing, sub_id)
    assert (row.kind, row.status, row.club_id, row.interval, row.unit_amount, row.currency) == ("patron", "active", None, "month", 500, "usd")
    assert billing.db.get(billing.models.BillingCustomer, person.id).stripe_customer_id.startswith("cus_") and is_patron(billing, person)
    assert counted(billing) == {"patron_started": 1}
    # the subscription's own "created" event (arriving after) changes nothing and does not count again
    assert send(billing, stripe_event("customer.subscription.created", subscription(sub_id, person))).status_code == 200
    assert counted(billing) == {"patron_started": 1}
    # 2. renewal moves the period end
    later = NOW + timedelta(days=60)
    send(billing, stripe_event("customer.subscription.updated", subscription(sub_id, person, period_end=later)))
    assert abs((entitlement_of(billing, sub_id).current_period_end - later).total_seconds()) < 2
    # 3. a failed payment starts the 7-day grace: still a Patron
    send(billing, stripe_event("invoice.payment_failed", {"subscription": sub_id}))
    row = entitlement_of(billing, sub_id)
    assert row.status == "past_due" and row.payment_failed_at is not None and is_patron(billing, person)
    # the grace runs out after 7 days
    billing.db.execute(text("UPDATE entitlements SET payment_failed_at = now() - interval '8 days' WHERE stripe_subscription_id = :s"), {"s": sub_id})
    billing.db.commit()
    assert not is_patron(billing, person)
    billing.db.execute(text("UPDATE entitlements SET payment_failed_at = now() - interval '6 days' WHERE stripe_subscription_id = :s"), {"s": sub_id})
    billing.db.commit()
    assert is_patron(billing, person)                                                           # day 6: still inside the grace
    # 4. the card is fixed: Stripe says active again and the grace marker clears
    send(billing, stripe_event("customer.subscription.updated", subscription(sub_id, person, status="active")))
    row = entitlement_of(billing, sub_id)
    assert row.status == "active" and row.payment_failed_at is None
    # 5. cancel at period end: still a Patron until Stripe deletes it
    send(billing, stripe_event("customer.subscription.updated", subscription(sub_id, person, cancel=True)))
    assert entitlement_of(billing, sub_id).cancel_at_period_end is True and is_patron(billing, person)
    assert "subscription_canceled" not in counted(billing)
    # 6. the subscription ends
    send(billing, stripe_event("customer.subscription.deleted", subscription(sub_id, person, status="canceled")))
    assert entitlement_of(billing, sub_id).status == "canceled" and not is_patron(billing, person)
    assert counted(billing)["subscription_canceled"] == 1
    # 7. resubscribing is a new subscription and a new start
    send(billing, stripe_event("customer.subscription.created", subscription("sub_again", person, price="price_py")))
    assert is_patron(billing, person) and counted(billing)["patron_started"] == 2 and entitlement_of(billing, "sub_again").interval == "year"


def test_a_failed_payment_before_any_subscription_event_is_harmless_and_a_late_old_event_is_ignored(billing):
    person = billing.user()
    assert send(billing, stripe_event("invoice.payment_failed", {"subscription": "sub_nope"})).status_code == 200
    newer = stripe_event("customer.subscription.updated", subscription("sub_ord", person, status="active"), created=time.time() + 100)
    older = stripe_event("customer.subscription.updated", subscription("sub_ord", person, status="past_due"), created=time.time() - 100)
    send(billing, newer)
    send(billing, older)
    assert entitlement_of(billing, "sub_ord").status == "active"                                 # the stale event did not override the newer state
    gone = stripe_event("customer.subscription.deleted", subscription("sub_ord", person), created=time.time() + 200)
    send(billing, gone)
    late_active = stripe_event("customer.subscription.updated", subscription("sub_ord", person, status="active"), created=time.time() + 150)
    send(billing, late_active)
    assert entitlement_of(billing, "sub_ord").status == "canceled"                                # a delete is not undone by an older update


def test_club_plus_belongs_to_the_club_not_the_payer_and_patron_is_separate(billing):
    from services import entitlements
    owner = billing.user("owner")
    send(billing, stripe_event("customer.subscription.created", subscription("sub_club", owner, product="club_plus", price="price_cm", club_id=7)))
    row = entitlement_of(billing, "sub_club")
    assert (row.kind, row.club_id) == ("club_plus", 7) and counted(billing) == {"club_plus_started": 1}
    billing.db.expire_all()
    assert entitlements.club_plan(billing.db, 7) == "plus" and entitlements.club_plan(billing.db, 8) == "free" and not entitlements.is_patron(billing.db, owner)
    assert entitlements.club_plans(billing.db, [7, 8, 9]) == {7: "plus", 8: "free", 9: "free"}
    billing.db.execute(text("UPDATE entitlements SET status = 'past_due', payment_failed_at = now() - interval '9 days'"))
    billing.db.commit()
    billing.db.expire_all()
    assert entitlements.club_plan(billing.db, 7) == "free"                                             # lapsed: only the extras stop, nothing is deleted
    assert billing.db.scalar(text("SELECT count(*) FROM entitlements WHERE club_id = 7")) == 1


def test_a_switch_between_club_plus_and_club_large_follows_the_price_on_the_same_subscription(billing):
    from services import entitlements
    owner = billing.user("owner")
    send(billing, stripe_event("customer.subscription.created", subscription("sub_sw", owner, product="club_plus", price="price_cm", club_id=7), created=100))
    assert entitlement_of(billing, "sub_sw").kind == "club_plus"
    # the portal or the switch endpoint swaps the price; the metadata still says club_plus
    send(billing, stripe_event("customer.subscription.updated", subscription("sub_sw", owner, product="club_plus", price="price_ly", club_id=7), created=200))
    billing.db.expire_all()
    row = entitlement_of(billing, "sub_sw")
    assert (row.kind, row.club_id, row.interval, row.unit_amount) == ("club_large", 7, "year", 14400)
    assert entitlements.club_plan(billing.db, 7) == "large"
    send(billing, stripe_event("customer.subscription.updated", subscription("sub_sw", owner, product="club_plus", price="price_cm", club_id=7), created=300))
    billing.db.expire_all()
    assert entitlement_of(billing, "sub_sw").kind == "club_plus"
    assert billing.db.scalar(text("SELECT count(*) FROM entitlements")) == 1                       # never a second plan


def test_club_large_is_its_own_product_and_the_bigger_live_plan_wins(billing):
    from services import entitlements
    owner = billing.user("owner")
    send(billing, stripe_event("customer.subscription.created", subscription("sub_large", owner, product="club_large", price="price_lm", club_id=7)))
    assert entitlement_of(billing, "sub_large").kind == "club_large" and counted(billing) == {"club_large_started": 1}
    send(billing, stripe_event("customer.subscription.created", subscription("sub_plus2", owner, product="club_plus", price="price_cm", club_id=7)))
    billing.db.expire_all()
    assert entitlements.club_plan(billing.db, 7) == "large" and entitlements.club_plans(billing.db, [7]) == {7: "large"}


def test_a_club_plus_subscription_for_a_club_that_does_not_exist_is_ignored_not_retried_forever(billing):
    owner = billing.user("owner")
    assert send(billing, stripe_event("customer.subscription.created", subscription("sub_ghostclub", owner, product="club_plus", price="price_cm", club_id=424242))).status_code == 200
    assert billing.db.scalar(text("SELECT count(*) FROM entitlements")) == (0 if billing.db.scalar(text("SELECT to_regclass('clubs')")) is not None else 1)


def test_unknown_readers_products_and_events_are_acknowledged_and_ignored(billing):
    ghost = billing.models.User(id=uuid.uuid4(), email="ghost@billing-fixture.org", hashed_password="x")
    assert send(billing, stripe_event("customer.subscription.created", subscription("sub_ghost", ghost))).status_code == 200
    assert send(billing, stripe_event("charge.refunded", {"id": "ch_1"})).status_code == 200
    person = billing.user()
    odd = subscription("sub_odd", person, product="gold")
    assert send(billing, stripe_event("customer.subscription.created", odd)).status_code == 200
    incomplete = subscription("sub_inc", person, status="incomplete")
    assert send(billing, stripe_event("customer.subscription.created", incomplete)).status_code == 200
    assert billing.db.scalar(text("SELECT count(*) FROM entitlements")) == 0


def test_a_failure_while_handling_gives_stripe_a_retry_and_forgets_the_event_id(billing):
    person = billing.user()
    sub_id = "sub_retry"
    billing.fake.subscriptions[sub_id] = subscription(sub_id, person)
    billing.fake.fail_retrieve = True
    done = stripe_event("checkout.session.completed", {"mode": "subscription", "customer": "cus_x", "subscription": sub_id,
                                                       "metadata": {"user_id": str(person.id), "product": "patron"}}, event_id="evt_retry")
    assert send(billing, done).status_code == 500                                                # a 500 makes Stripe retry
    billing.db.rollback()
    assert billing.db.scalar(text("SELECT count(*) FROM billing_events WHERE id = 'evt_retry'")) == 0
    billing.fake.fail_retrieve = False
    assert send(billing, done).json() == {"status": "ok"} and is_patron(billing, person)


def test_a_database_error_is_a_500_and_leaves_no_event_id(billing, monkeypatch):
    person = billing.user()
    payload = stripe_event("customer.subscription.created", subscription("sub_dberr", person), event_id="evt_dberr")
    original = billing.service.handle_event

    def broken(db, event, counts):
        db.execute(text("INSERT INTO entitlements (user_id, kind, stripe_subscription_id, status) VALUES (:u, 'nope', 'x', 'active')"), {"u": person.id})

    monkeypatch.setattr(billing.service, "handle_event", broken)
    assert send(billing, payload).status_code == 500
    monkeypatch.setattr(billing.service, "handle_event", original)
    assert billing.db.scalar(text("SELECT count(*) FROM billing_events WHERE id = 'evt_dberr'")) == 0
    assert send(billing, payload).json() == {"status": "ok"}


# --- entitlements and metrics -----------------------------------------------------------------------------------------------------

def test_patron_ids_answers_for_many_readers_in_one_statement(billing, app_modules):
    from services import entitlements
    engine = app_modules["database"].engine
    people = [billing.user() for _ in range(6)]
    ids = [person.id for person in people]
    for person in people[:3]:
        billing.db.add(billing.models.Entitlement(user_id=person.id, kind="patron", stripe_subscription_id=f"sub_{person.id.hex}", status="active"))
    billing.db.commit()
    seen = []
    listener = lambda conn, cursor, statement, *a: seen.append(statement)
    event.listen(engine, "before_cursor_execute", listener)
    try:
        found = entitlements.patron_ids(billing.db, ids)
        found_more = entitlements.patron_ids(billing.db, ids * 3)
    finally:
        event.remove(engine, "before_cursor_execute", listener)
    assert found == set(ids[:3]) == found_more and len(seen) == 2
    assert entitlements.patron_ids(billing.db, []) == set()


def test_admin_metrics_report_active_subscriptions_and_mrr(billing, monkeypatch):
    boss = billing.user("boss")
    monkeypatch.setattr(billing.settings, "admin_emails", boss.email)
    billing.sign_in(boss)
    people = [billing.user() for _ in range(5)]
    rows = [("patron", None, "active", "month", 500, False), ("patron", None, "trialing", "year", 5000, True), ("club_plus", 1, "active", "month", 1000, False),
            ("club_plus", 2, "active", "year", 10000, False), ("patron", None, "past_due", "month", 500, False)]
    for index, (person, (kind, club, status, interval, amount, cancel)) in enumerate(zip(people, rows)):
        billing.db.add(billing.models.Entitlement(user_id=person.id, kind=kind, club_id=club, stripe_subscription_id=f"sub_m{index}", status=status,
                                                  interval=interval, unit_amount=amount, currency="usd", cancel_at_period_end=cancel))
    billing.db.add(billing.models.Entitlement(user_id=people[0].id, kind="patron", stripe_subscription_id="sub_gone", status="canceled", interval="month", unit_amount=500, currency="usd"))
    billing.db.commit()
    report = billing.client.get("/admin/metrics").json()["billing"]
    assert report["active_subscriptions"] == {"patron": 2, "club_plus": 2, "club_large": 0} and report["past_due"] == 1 and report["cancelling"] == 1
    assert report["mrr_minor_units"] == {"usd": 500 + round(5000 / 12) + 1000 + round(10000 / 12)}


def test_the_billing_events_are_not_accepted_from_the_browser(billing):
    for name in ("checkout_started", "patron_started", "club_plus_started", "subscription_canceled"):
        assert billing.client.post("/events", json={"name": name}).status_code == 204
    assert counted(billing) == {}


# --- the pricing build: gate, trial, founding, consent, US only, switching, cancelling (15 Dec) ------------------------------------

def _sessions(billing):
    return [call[1] for call in billing.fake.calls if call[0] == "checkout"]


def test_until_go_live_only_admins_can_buy_or_open_billing(billing, monkeypatch):
    person, boss = billing.user("reader"), billing.user("boss")
    monkeypatch.setattr(billing.settings, "billing_public", False)
    monkeypatch.setattr(billing.settings, "admin_emails", boss.email)
    billing.sign_in(person)
    assert billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True}).status_code == 404
    assert billing.client.post("/me/billing/portal").status_code == 404
    assert billing.client.post("/me/billing/club/7/switch", json={"product": "club_large", "interval": "month"}).status_code == 404
    summary = billing.client.get("/me/billing").json()
    assert (summary["public"], summary["can_buy"]) == (False, False)
    billing.sign_in(boss)
    assert billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True}).status_code == 200
    assert billing.client.get("/me/billing").json()["can_buy"] is True


def test_checkout_is_for_us_buyers_only(billing):
    billing.sign_in(billing.user())
    refused = billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month"})
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "us_only" and _sessions(billing) == []


def test_a_clubs_first_plan_starts_a_30_day_no_card_trial_and_only_once(billing, monkeypatch):
    owner = billing.user("owner")
    monkeypatch.setattr(billing.service, "_owns_club", lambda db, user_id, club_id: user_id == owner.id)
    billing.sign_in(owner)
    first = billing.client.post("/me/billing/checkout", json={"product": "club_large", "interval": "month", "club_id": 7, "us_buyer": True}).json()
    session = _sessions(billing)[-1]
    assert first["trial_days"] == 30 and session["payment_method_collection"] == "if_required"
    assert session["subscription_data"]["trial_period_days"] == 30
    assert session["subscription_data"]["trial_settings"] == {"end_behavior": {"missing_payment_method": "cancel"}}
    assert session["custom_text"]["submit"]["message"].startswith("Free for 30 days, no card needed. If you add a card, Club Large renews every month at $15 USD plus tax until you cancel.")
    assert "Club Large renews every month at $15 USD plus tax until you cancel." in session["custom_text"]["submit"]["message"]
    # the trial ends with no card: Stripe cancels, the club is free again, and it never gets a second trial on any plan
    billing.db.add(billing.models.Entitlement(user_id=owner.id, kind="club_large", club_id=7, stripe_subscription_id="sub_trial", status="canceled"))
    billing.db.commit()
    again = billing.client.post("/me/billing/checkout", json={"product": "club_plus", "interval": "year", "club_id": 7, "us_buyer": True}).json()
    session = _sessions(billing)[-1]
    assert again["trial_days"] == 0 and "payment_method_collection" not in session and "trial_period_days" not in session["subscription_data"]
    assert session["custom_text"]["submit"]["message"] == "Club Plus renews every year at $72 USD plus tax until you cancel. Cancel any time in Settings."


def test_tax_and_terms_consent_switch_on_with_their_settings(billing, monkeypatch):
    monkeypatch.setattr(billing.settings, "stripe_tax_enabled", True)
    monkeypatch.setattr(billing.settings, "stripe_terms_consent", True)
    monkeypatch.setattr(billing.settings, "terms_version", "2026-12-20")
    billing.sign_in(billing.user())
    billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "year", "us_buyer": True})
    session = _sessions(billing)[-1]
    assert session["automatic_tax"] == {"enabled": True} and session["customer_update"] == {"address": "auto", "name": "auto"}
    assert session["consent_collection"] == {"terms_of_service": "required"} and session["metadata"]["terms_version"] == "2026-12-20"


def test_the_first_50_monthly_patrons_get_the_founding_price_and_a_returning_patron_does_not(billing, monkeypatch):
    monkeypatch.setattr(billing.settings, "stripe_coupon_founding_patron", "coupon_fp")
    person = billing.user()
    billing.sign_in(person)
    out = billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True}).json()
    session = _sessions(billing)[-1]
    assert session["discounts"] == [{"coupon": "coupon_fp"}] and "allow_promotion_codes" not in session and session["metadata"]["founding"] == "1"
    assert out["renewal_line"] == "Patron renews every month at $3.99 USD plus tax until you cancel. Cancel any time in Settings."
    billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "year", "us_buyer": True})
    assert "discounts" not in _sessions(billing)[-1]                                                  # monthly only
    others = [billing.user("f") for _ in range(50)]
    for n, other in enumerate(others):
        billing.db.add(billing.models.Entitlement(user_id=other.id, kind="patron", stripe_subscription_id=f"sub_f{n}", status="active", founding=True))
    billing.db.commit()
    billing.sign_in(billing.user())
    billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True})
    assert "discounts" not in _sessions(billing)[-1]                                                  # the 51st pays $4.99


def test_a_used_up_founding_coupon_falls_back_to_the_normal_price(billing, monkeypatch):
    monkeypatch.setattr(billing.settings, "stripe_coupon_founding_patron", "coupon_fp")
    real = billing.fake.create_checkout_session

    def picky(**kwargs):
        if kwargs.get("discounts"):
            raise RuntimeError("No such coupon: coupon_fp has reached its max redemptions")
        return real(**kwargs)
    monkeypatch.setattr(billing.fake, "create_checkout_session", picky)
    billing.sign_in(billing.user())
    out = billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True})
    session = _sessions(billing)[-1]
    assert out.status_code == 200 and "discounts" not in session and session["metadata"]["founding"] == "0" and session["allow_promotion_codes"] is True


def _complete(billing, person, sub_id, *, meta, country="US", consent="accepted", price="price_pm"):
    billing.fake.subscriptions[sub_id] = subscription(sub_id, person, product=meta["product"], price=price, club_id=int(meta["club_id"]) if "club_id" in meta else None)
    return send(billing, stripe_event("checkout.session.completed", {
        "mode": "subscription", "customer": f"cus_{str(person.id)[:8]}", "subscription": sub_id, "client_reference_id": str(person.id),
        "metadata": {"user_id": str(person.id), **meta}, "consent": {"terms_of_service": consent},
        "customer_details": {"address": {"country": country}}}))


def test_a_completed_checkout_keeps_proof_of_consent_and_marks_a_founding_price(billing):
    person = billing.user()
    assert _complete(billing, person, "sub_c1", meta={"product": "patron", "terms_version": "2026-12-20", "trial_days": "0", "founding": "1"}).status_code == 200
    consent = billing.db.execute(select(billing.models.BillingConsent).where(billing.models.BillingConsent.stripe_subscription_id == "sub_c1")).scalar_one()
    assert (consent.user_id, consent.product, consent.interval, consent.amount, consent.currency, consent.founding, consent.terms_version,
            consent.terms_accepted, consent.trial_days) == (person.id, "patron", "month", 399, "usd", True, "2026-12-20", True, 0)
    assert entitlement_of(billing, "sub_c1").founding is True
    billing.db.execute(text("DELETE FROM users WHERE id = :u"), {"u": person.id})                 # the proof outlives the account
    billing.db.commit()
    billing.db.expire_all()
    assert billing.db.scalar(text("SELECT user_id IS NULL FROM billing_consents WHERE stripe_subscription_id = 'sub_c1'")) is True


def test_a_buyer_outside_the_us_is_cancelled_and_refunded_at_once(billing):
    person = billing.user()
    _complete(billing, person, "sub_uk", meta={"product": "patron", "terms_version": "draft", "trial_days": "0", "founding": "0"}, country="GB")
    assert ("cancel_and_refund", "sub_uk") in billing.fake.calls
    assert entitlement_of(billing, "sub_uk").status == "canceled" and not is_patron(billing, person)
    assert counted(billing)["non_us_refused"] == 1


def _first_invoice(sub_id, *, status="draft", amount=7200):
    return {"id": f"in_{sub_id}", "object": "invoice", "status": status, "amount_due": amount, "subscription": sub_id, "billing_reason": "subscription_cycle"}


def test_the_founding_club_price_goes_to_the_first_20_clubs_that_pay_after_their_trial(billing, monkeypatch):
    monkeypatch.setattr(billing.settings, "stripe_coupon_founding_club", "coupon_fc")
    owner = billing.user("owner")
    billing.db.add(billing.models.Entitlement(user_id=owner.id, kind="club_plus", club_id=7, stripe_subscription_id="sub_fc", status="trialing", interval="year"))
    billing.db.commit()
    assert send(billing, stripe_event("invoice.created", _first_invoice("sub_fc", amount=0))).status_code == 200      # the $0 trial invoice: nothing
    assert entitlement_of(billing, "sub_fc").founding is False
    send(billing, stripe_event("invoice.created", _first_invoice("sub_fc")))
    assert ("founding", "in_sub_fc", "sub_fc", "coupon_fc") in billing.fake.calls and entitlement_of(billing, "sub_fc").founding is True
    assert counted(billing)["founding_club_given"] == 1


def test_no_founding_price_for_the_21st_club_a_returning_club_monthly_plans_or_a_renewal(billing, monkeypatch):
    monkeypatch.setattr(billing.settings, "stripe_coupon_founding_club", "coupon_fc")
    owner = billing.user("owner")
    Ent = billing.models.Entitlement
    billing.db.add(Ent(user_id=owner.id, kind="club_plus", club_id=8, stripe_subscription_id="sub_old", status="canceled", interval="year"))
    billing.db.add(Ent(user_id=owner.id, kind="club_plus", club_id=8, stripe_subscription_id="sub_back", status="active", interval="year"))      # returning
    billing.db.add(Ent(user_id=owner.id, kind="club_plus", club_id=7, stripe_subscription_id="sub_month", status="active", interval="month"))    # monthly
    billing.db.add(Ent(user_id=owner.id, kind="club_large", club_id=6, stripe_subscription_id="sub_large", status="active", interval="year"))   # Large
    billing.db.commit()
    for sub_id in ("sub_back", "sub_month", "sub_large"):
        send(billing, stripe_event("invoice.created", _first_invoice(sub_id)))
    assert not [call for call in billing.fake.calls if call[0] == "founding"]
    billing.db.execute(text("DELETE FROM entitlements"))
    billing.db.add(Ent(user_id=owner.id, kind="club_plus", club_id=9, stripe_subscription_id="sub_renew", status="active", interval="year"))
    billing.db.commit()
    billing.fake.paid["sub_renew"] = 1                                                                   # already paid once: a renewal
    send(billing, stripe_event("invoice.created", _first_invoice("sub_renew")))
    assert not [call for call in billing.fake.calls if call[0] == "founding"]
    billing.db.execute(text("DELETE FROM entitlements"))
    for n in range(20):
        billing.db.add(Ent(user_id=owner.id, kind="club_plus", club_id=100 + n, stripe_subscription_id=f"sub_taken{n}", status="active", interval="year", founding=True))
    billing.db.add(Ent(user_id=owner.id, kind="club_plus", club_id=5, stripe_subscription_id="sub_21", status="trialing", interval="year"))
    billing.db.commit()
    send(billing, stripe_event("invoice.created", _first_invoice("sub_21")))
    assert not [call for call in billing.fake.calls if call[0] == "founding"] and entitlement_of(billing, "sub_21").founding is False


def test_a_used_up_founding_club_coupon_leaves_the_normal_price(billing, monkeypatch):
    monkeypatch.setattr(billing.settings, "stripe_coupon_founding_club", "coupon_fc")
    owner = billing.user("owner")
    billing.db.add(billing.models.Entitlement(user_id=owner.id, kind="club_plus", club_id=7, stripe_subscription_id="sub_gone", status="trialing", interval="year"))
    billing.db.commit()
    billing.fake.coupon_gone = True
    assert send(billing, stripe_event("invoice.created", _first_invoice("sub_gone"))).status_code == 200
    assert entitlement_of(billing, "sub_gone").founding is False


def test_switching_between_club_plus_and_club_large_moves_the_same_subscription(billing, monkeypatch):
    owner, other = billing.user("owner"), billing.user("other")
    monkeypatch.setattr(billing.service, "_owns_club", lambda db, user_id, club_id: user_id == owner.id)
    billing.sign_in(owner)
    assert billing.client.post("/me/billing/club/7/switch", json={"product": "club_large", "interval": "month"}).json()["detail"]["code"] == "no_club_plan"
    billing.db.add(billing.models.Entitlement(user_id=owner.id, kind="club_plus", club_id=7, stripe_subscription_id="sub_sw2", status="active", interval="month"))
    billing.db.commit()
    assert billing.client.post("/me/billing/club/7/switch", json={"product": "club_plus", "interval": "month"}).json()["detail"]["code"] == "already_on_plan"
    ok = billing.client.post("/me/billing/club/7/switch", json={"product": "club_large", "interval": "month"})
    assert ok.status_code == 200 and ("switch", "sub_sw2", "price_lm") in billing.fake.calls
    assert billing.client.post("/me/billing/club/7/switch", json={"product": "patron", "interval": "month"}).status_code == 422
    billing.sign_in(other)
    assert billing.client.post("/me/billing/club/7/switch", json={"product": "club_large", "interval": "year"}).status_code == 404


def test_cancel_opens_the_portal_straight_at_cancelling_that_plan(billing):
    person, other = billing.user(), billing.user("other")
    billing.db.add(billing.models.BillingCustomer(user_id=person.id, stripe_customer_id="cus_cancel"))
    mine = billing.models.Entitlement(user_id=person.id, kind="patron", stripe_subscription_id="sub_mine", status="active")
    theirs = billing.models.Entitlement(user_id=other.id, kind="patron", stripe_subscription_id="sub_theirs", status="active")
    billing.db.add_all([mine, theirs])
    billing.db.commit()
    billing.sign_in(person)
    assert billing.client.post("/me/billing/portal", json={"cancel": theirs.id}).status_code == 404
    assert billing.client.post("/me/billing/portal", json={"cancel": mine.id}).status_code == 200
    flow = [call for call in billing.fake.calls if call[0] == "portal"][-1][3]
    assert flow["type"] == "subscription_cancel" and flow["subscription_cancel"] == {"subscription": "sub_mine"}



def test_the_offer_shows_the_price_trial_and_renewal_line_checkout_will_use(billing, monkeypatch):
    owner = billing.user("owner")
    monkeypatch.setattr(billing.service, "_owns_club", lambda db, user_id, club_id: user_id == owner.id)
    monkeypatch.setattr(billing.settings, "stripe_coupon_founding_patron", "coupon_fp")
    billing.sign_in(owner)
    club = billing.client.get("/me/billing/offer?product=club_plus&interval=month&club_id=7").json()
    assert (club["cents"], club["trial_days"], club["founding"]) == (800, 30, False)
    assert club["renewal_line"].startswith("Free for 30 days, no card needed.") and club["prices"]["club_large"] == {"month": 1500, "year": 14400}
    patron = billing.client.get("/me/billing/offer?product=patron&interval=month").json()
    assert (patron["cents"], patron["founding"], patron["founding_patrons_left"]) == (399, True, 50)
    billing.client.post("/me/billing/checkout", json={"product": "patron", "interval": "month", "us_buyer": True})
    assert _sessions(billing)[-1]["custom_text"]["submit"]["message"] == patron["renewal_line"]          # the app and Stripe agree
    assert billing.client.get("/me/billing/offer?product=club_plus&interval=month&club_id=8").status_code == 200
    billing.sign_in(billing.user("other"))
    assert billing.client.get("/me/billing/offer?product=club_plus&interval=month&club_id=7").status_code == 404


def test_renew_plan_undoes_a_cancel_and_update_card_opens_the_card_form(billing):
    person = billing.user()
    billing.db.add(billing.models.BillingCustomer(user_id=person.id, stripe_customer_id="cus_renew"))
    row = billing.models.Entitlement(user_id=person.id, kind="patron", stripe_subscription_id="sub_renew2", status="active", cancel_at_period_end=True)
    billing.db.add(row)
    billing.db.commit()
    billing.sign_in(person)
    assert billing.client.post("/me/billing/resume", json={"entitlement": row.id}).json() == {"status": "renewing"}
    assert ("cancel_at_period_end", "sub_renew2", False) in billing.fake.calls
    assert billing.client.post("/me/billing/resume", json={"entitlement": row.id}).json()["detail"]["code"] == "not_cancelling"
    billing.client.post("/me/billing/portal", json={"update_card": True})
    assert [call for call in billing.fake.calls if call[0] == "portal"][-1][3] == {"type": "payment_method_update"}


def test_the_billing_page_rows_carry_the_club_name_price_and_grace_end(billing):
    person = billing.user()
    billing.db.add(billing.models.Entitlement(user_id=person.id, kind="club_plus", club_id=7, stripe_subscription_id="sub_rows", status="past_due",
                                              interval="month", unit_amount=800, payment_failed_at=NOW))
    billing.db.commit()
    billing.sign_in(person)
    row = billing.client.get("/me/billing").json()["entitlements"][0]
    assert (row["club_name"], row["price_cents"], row["in_grace"]) == ("Billing fixture", 800, True) and row["grace_ends"].startswith((NOW + timedelta(days=7)).date().isoformat())


# --- plan endings (step 10) ---------------------------------------------------------------------------------------------------

def test_a_payer_who_leaves_or_hands_over_pays_to_the_end_of_the_period_then_stops(billing):
    owner = billing.user("owner")
    billing.db.add(billing.models.Entitlement(user_id=owner.id, kind="club_plus", club_id=7, stripe_subscription_id="sub_end", status="active"))
    billing.db.commit()
    assert billing.service.end_at_period_end(billing.db, 7, owner.id) == 1
    billing.db.commit()
    assert ("cancel_at_period_end", "sub_end", True) in billing.fake.calls and entitlement_of(billing, "sub_end").cancel_at_period_end is True
    assert entitlement_of(billing, "sub_end").status == "active"                                  # the club keeps it until then


def test_the_new_owner_takes_over_a_plan_that_is_running_out_starting_when_it_ends(billing, monkeypatch):
    old, new = billing.user("old"), billing.user("new")
    monkeypatch.setattr(billing.service, "_owns_club", lambda db, user_id, club_id: user_id == new.id)
    ends = NOW + timedelta(days=20)
    row = billing.models.Entitlement(user_id=old.id, kind="club_plus", club_id=7, stripe_subscription_id="sub_old_plan", status="active",
                                     interval="month", current_period_end=ends)
    billing.db.add(row)
    billing.db.commit()
    billing.sign_in(new)
    refused = billing.client.post("/me/billing/checkout", json={"product": "club_plus", "interval": "month", "club_id": 7, "us_buyer": True})
    assert refused.json()["detail"]["code"] == "already_subscribed"                               # not ending: one plan per club
    billing.db.execute(text("UPDATE entitlements SET cancel_at_period_end = true WHERE stripe_subscription_id = 'sub_old_plan'"))
    billing.db.commit()
    ok = billing.client.post("/me/billing/checkout", json={"product": "club_plus", "interval": "month", "club_id": 7, "us_buyer": True})
    session = _sessions(billing)[-1]
    assert ok.status_code == 200 and ok.json()["trial_days"] == 0 and "trial_period_days" not in session["subscription_data"]
    assert session["subscription_data"]["trial_end"] == int(ends.timestamp()) and session["metadata"]["takeover"] == "1"


def test_deleting_an_account_keeps_the_clubs_plan_to_the_end_of_its_period_and_ends_patron_now(billing):
    from services import account
    person = billing.user("leaver")
    billing.db.add(billing.models.Entitlement(user_id=person.id, kind="club_plus", club_id=7, stripe_subscription_id="sub_kept", status="active"))
    billing.db.add(billing.models.Entitlement(user_id=person.id, kind="patron", stripe_subscription_id="sub_gone", status="active"))
    billing.db.commit()
    account.delete_account(billing.db, billing.db.get(billing.models.User, person.id))
    billing.db.expire_all()
    kept = entitlement_of(billing, "sub_kept")
    assert (kept.user_id, kept.status, kept.cancel_at_period_end) == (None, "active", True)
    assert entitlement_of(billing, "sub_gone") is None and ("cancel_at_period_end", "sub_kept", True) in billing.fake.calls
    # Stripe's later events still reach the row without a user: the plan ends when its period does
    send(billing, stripe_event("customer.subscription.deleted", subscription("sub_kept", person, product="club_plus", price="price_cm", club_id=7)))
    assert entitlement_of(billing, "sub_kept").status == "canceled"


def test_the_plans_page_reads_prices_without_an_account(billing):
    from auth.dependencies import get_current_user
    body = billing.client.get("/billing/prices").json()
    assert body["prices"]["club_plus"] == {"month": 800, "year": 7200} and body["prices"]["patron"] == {"month": 499, "year": 4900}
    assert body["founding"] == {"club_plus_year": 4800, "patron_month": 399}
