"""Pricing build step 7: the plan emails (launch rules D3, D5, D6) and paid clubs' reminders. Each sent once; a failure is retried; club
reminders only for paid clubs and members who have not opted out. No network: a mailbox stands in for Resend."""
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from pydantic import SecretStr
from sqlalchemy import text

NOW = datetime(2027, 3, 10, 15, 0, tzinfo=timezone.utc)


class Mailbox:
    def __init__(self):
        self.sent = []

    def __call__(self, to, parts):
        self.sent.append((to, parts))

    def subjects(self):
        return [parts["subject"] for _, parts in self.sent]


@pytest.fixture()
def mail(db_session, app_modules, monkeypatch):
    from services import plan_emails
    models, settings = app_modules["models"], app_modules["database"].settings
    monkeypatch.setattr(settings, "frontend_base_url", "https://bookvane.me")
    for table in ("email_log", "entitlements"):
        db_session.execute(text(f"DELETE FROM {table}"))
    db_session.commit()
    made = {"users": [], "clubs": []}

    class M:
        pass

    m = M()
    m.db, m.models, m.service, m.box, m.settings = db_session, models, plan_emails, Mailbox(), settings

    def user(prefix="mail", reminders=True):
        item = models.User(email=f"{prefix}-{uuid.uuid4().hex[:8]}@mail-fixture.org", hashed_password="x", club_reminder_emails=reminders)
        db_session.add(item)
        db_session.commit()
        made["users"].append(item.id)
        return item

    def plan(owner, kind="patron", *, interval="month", status="active", created=NOW - timedelta(days=1), period_end=NOW + timedelta(days=29),
             club_id=None, founding=False, cancel=False, amount=None):
        row = models.Entitlement(user_id=owner.id, kind=kind, club_id=club_id, stripe_subscription_id=f"sub_{uuid.uuid4().hex[:10]}", status=status,
                                 interval=interval, current_period_end=period_end, founding=founding, cancel_at_period_end=cancel, unit_amount=amount)
        db_session.add(row)
        db_session.commit()
        db_session.execute(text("UPDATE entitlements SET created_at = :c WHERE id = :i"), {"c": created, "i": row.id})
        db_session.commit()
        return row

    def club(owner, members=()):
        item = models.Club(name="Tuesday Readers", owner_id=owner.id)
        db_session.add(item)
        db_session.flush()
        db_session.add(models.ClubMember(club_id=item.id, user_id=owner.id, role="owner"))
        for member in members:
            db_session.add(models.ClubMember(club_id=item.id, user_id=member.id, role="member"))
        db_session.commit()
        made["clubs"].append(item.id)
        return item

    m.user, m.plan, m.club = user, plan, club
    m.run = lambda **kw: plan_emails.send_due(db_session, now=kw.pop("now", NOW), send=kw.pop("send", m.box), **kw)
    yield m
    db_session.rollback()
    db_session.execute(text("DELETE FROM email_log"))
    db_session.execute(text("DELETE FROM entitlements"))
    db_session.execute(text("DELETE FROM clubs WHERE id = ANY(:c)"), {"c": made["clubs"]})
    db_session.execute(text("DELETE FROM users WHERE id = ANY(:u)"), {"u": made["users"]})
    db_session.commit()


def test_a_new_plan_gets_one_confirmation_with_price_renewal_date_and_cancel_link(mail):
    person = mail.user()
    mail.plan(person, "patron", interval="month", founding=True, period_end=datetime(2027, 4, 9, tzinfo=timezone.utc))
    assert mail.run()["confirm"] == 1
    to, parts = mail.box.sent[0]
    assert to == person.email and parts["subject"] == "Your Patron plan"
    assert "$3.99 USD plus tax every month" in parts["text"] and "renews on 9 April 2027" in parts["text"]
    assert "https://bookvane.me/settings/billing" in parts["text"] and "No partial refunds" in parts["text"]
    assert "headers" not in parts                                                      # transactional: no opt-out, only the cancel link
    assert mail.run()["confirm"] == 0 and len(mail.box.sent) == 1                      # never twice


def test_a_trial_confirmation_says_when_it_ends_and_that_the_club_goes_back_to_free(mail):
    owner = mail.user()
    club = mail.club(owner)
    mail.plan(owner, "club_plus", status="trialing", club_id=club.id, period_end=datetime(2027, 4, 8, tzinfo=timezone.utc))
    mail.run()
    text_ = mail.box.sent[0][1]["text"]
    assert "trial has started. It ends on 8 April 2027" in text_ and "goes back to the free plan" in text_ and "$8 USD plus tax" in text_


def test_a_yearly_plan_gets_its_renewal_notice_15_to_30_days_ahead_once_per_period(mail):
    owner = mail.user()
    old = NOW - timedelta(days=300)
    mail.plan(owner, "patron", interval="year", created=old, period_end=NOW + timedelta(days=40), amount=4900)
    assert mail.run()["renewal"] == 0                                                   # 40 days out: not yet
    assert mail.run(now=NOW + timedelta(days=10))["renewal"] == 1                       # 30 days out
    assert "renews on" in mail.box.sent[-1][1]["subject"] and "$49 USD plus tax" in mail.box.sent[-1][1]["text"]
    assert mail.run(now=NOW + timedelta(days=12))["renewal"] == 0                       # once per period


def test_no_renewal_notice_for_a_plan_set_to_cancel(mail):
    mail.plan(mail.user(), "patron", interval="year", created=NOW - timedelta(days=300), period_end=NOW + timedelta(days=20), cancel=True)
    assert mail.run()["renewal"] == 0


def test_a_monthly_subscriber_gets_one_reminder_a_year(mail):
    mail.plan(mail.user(), "patron", interval="month", created=NOW - timedelta(days=400), amount=499)
    counts = mail.run()
    assert counts["yearly"] == 1 and mail.box.subjects() == ["Your Patron plan: a yearly reminder"]
    assert mail.run(now=NOW + timedelta(days=30))["yearly"] == 0
    assert mail.run(now=NOW + timedelta(days=340))["yearly"] == 1                      # the next year


def test_a_failed_send_is_tried_again_next_run(mail):
    mail.plan(mail.user(), "patron")

    def down(to, parts):
        raise RuntimeError("resend is down")
    assert mail.run(send=down)["failed"] == 1
    assert mail.run()["confirm"] == 1


def test_club_reminders_go_to_paid_clubs_members_the_day_before_except_who_opted_out(mail):
    owner, ann, quiet = mail.user("owner"), mail.user("ann"), mail.user("quiet", reminders=False)
    free_owner, free_member = mail.user("free"), mail.user("freemember")
    paid = mail.club(owner, [ann, quiet])
    free = mail.club(free_owner, [free_member])
    mail.plan(owner, "club_plus", club_id=paid.id, created=NOW - timedelta(days=60))
    for club in (paid, free):
        mail.db.add(mail.models.ClubMeeting(club_id=club.id, starts_at=NOW + timedelta(hours=26)))
        book = mail.db.execute(text("SELECT id FROM books ORDER BY id LIMIT 1")).scalar()
        if book:
            cb = mail.models.ClubBook(club_id=club.id, book_id=book, status="current")
            mail.db.add(cb)
            mail.db.flush()
            mail.db.add(mail.models.ClubCheckpoint(club_book_id=cb.id, unit="pages", value=120, due_on=(NOW + timedelta(days=1)).date()))
    mail.db.commit()
    counts = mail.run()
    to = {address for address, _ in mail.box.sent}
    assert counts["meeting"] == 2 and to == {owner.email, ann.email}                     # not the opted-out member, not the free club
    meeting = next(parts for _, parts in mail.box.sent if parts["subject"] == "Tuesday Readers: meeting tomorrow")
    assert "/email/club-reminders/unsubscribe?t=" in meeting["text"] and "List-Unsubscribe" in meeting["headers"]
    if counts["checkpoint"]:
        assert counts["checkpoint"] == 2 and "Tuesday Readers: p. 120 by tomorrow" in mail.box.subjects()
    assert mail.run()["meeting"] == 0                                                   # once


def test_the_opt_out_link_turns_club_reminders_off(mail, client):
    person = mail.user()
    token = mail.service.unsubscribe_token(person.id)
    assert client.get(f"/email/club-reminders/unsubscribe?t={token}x").status_code == 400
    assert client.get(f"/email/club-reminders/unsubscribe?t={token}").status_code == 200
    mail.db.expire_all()
    assert mail.db.scalar(text("SELECT club_reminder_emails FROM users WHERE id = :u"), {"u": person.id}) is False


def test_the_daily_endpoint_needs_the_service_key(mail, client, monkeypatch):
    monkeypatch.setattr(mail.settings, "admin_api_key", SecretStr("service-key-xyz"))
    monkeypatch.setattr(mail.settings, "resend_api_key", "re_test")
    monkeypatch.setattr(mail.settings, "password_reset_from", "Bookvane <hello@bookvane.me>")
    monkeypatch.setattr(mail.service, "send_due", lambda db, limit: {"confirm": 0})
    assert client.post("/admin/send-plan-emails").status_code == 401
    assert client.post("/admin/send-plan-emails", headers={"X-Admin-Key": "service-key-xyz"}).json() == {"confirm": 0}
