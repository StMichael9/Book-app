"""The admin page's problem list: counted per kind and place, never per reader; gone after 30 days, or 7 days after "looked into"."""
import json
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import delete, inspect, select

from test_event_counts import counters, signed_in  # noqa: F401

PHONE = {"user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1"}
NOW = datetime.now(timezone.utc)


@pytest.fixture()
def store(client, db_session, app_modules):
    from services import event_counts, problems
    models = app_modules["models"]
    db_session.execute(delete(models.Problem))
    db_session.commit()
    problems._held.clear()
    problems._try_after = 0.0
    event_counts.window.reset()
    yield problems
    problems._held.clear()
    db_session.rollback()
    db_session.execute(delete(models.Problem))
    db_session.commit()


@pytest.fixture()
def admin(signed_in, app_modules, monkeypatch):
    from database import settings
    monkeypatch.setattr(settings, "admin_emails", signed_in if isinstance(signed_in, str) else signed_in.email)
    return signed_in


def held(store):
    return {(kind, place): line[0] for (kind, place, _day), line in store._held.items()}


def report(client, kind="crash", place="club", headers=PHONE, **extra):
    return client.post("/events", content=json.dumps({"name": "problem", "kind": kind, "place": place, **extra}),
                       headers={"content-type": "text/plain", **headers})


def test_the_website_can_report_only_the_listed_kinds_and_places(client, store):
    assert report(client).status_code == 204
    for kind, place in (("crash", "/clubs/12"), ("server_error", "club"), ("search_empty", "search"), ("other", "club"), (["crash"], "club")):
        assert report(client, kind, place).status_code == 204
    assert held(store) == {("crash", "club"): 1}


def test_crawlers_are_not_counted(client, store):
    report(client, headers={"user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)"})
    assert held(store) == {}


def test_the_tables_hold_nothing_about_readers(store, app_modules):
    look = inspect(app_modules["database"].engine)
    assert {c["name"] for c in look.get_columns("problems")} == {"id", "kind", "place", "first_seen", "last_seen", "opened_at", "looked_at", "told_at"}
    assert {c["name"] for c in look.get_columns("problem_days")} == {"problem_id", "day", "count"}


def test_the_same_problem_is_one_line_with_a_count_per_day(db_session, store, app_modules):
    for days in (0, 0, 1):
        store.record("save_failed", "my_books", NOW - timedelta(days=days))
    assert store.save()
    store.record("save_failed", "my_books", NOW)
    found = store.listing(db_session)["open"]
    assert [(p["kind"], p["place"], p["count"]) for p in found] == [("save_failed", "my_books", 4)]
    days = db_session.scalars(select(app_modules["models"].ProblemDay.count)).all()
    assert sorted(days) == [1, 3]


def test_problems_wait_in_memory_while_the_database_is_away(db_session, store, app_modules, monkeypatch):
    import database
    store.record("slow", "home")
    real = database.SessionLocal

    class Away:
        @staticmethod
        def begin():
            raise RuntimeError("database away")

    monkeypatch.setattr(database, "SessionLocal", Away)
    assert store.save() is False and held(store) == {("slow", "home"): 1}
    store.record("slow", "home")
    monkeypatch.setattr(database, "SessionLocal", real)
    assert store.listing(db_session)["open"][0]["count"] == 2 and held(store) == {}


def test_a_failed_save_is_not_tried_again_at_once(store, monkeypatch):
    import time
    started = []
    monkeypatch.setattr(store, "_start", started.append)
    store._try_after = time.monotonic() + 60
    store.record("slow", "home")
    assert started == []
    store._try_after = 0.0
    store.save_soon()
    assert started == [store.save]


def test_nothing_is_kept_past_30_days_and_looked_into_goes_after_7(db_session, store, app_modules):
    Problem = app_modules["models"].Problem
    def add(place, last, looked=None):
        db_session.add(Problem(kind="slow", place=place, first_seen=last, last_seen=last, opened_at=last, looked_at=looked))
    add("home", NOW - timedelta(days=31))
    add("club", NOW - timedelta(days=29))
    add("book", NOW - timedelta(days=9), NOW - timedelta(days=8))
    add("author", NOW - timedelta(days=9), NOW - timedelta(days=6))
    db_session.commit()
    found = store.listing(db_session)
    assert [p["place"] for p in found["open"]] == ["club"]
    assert [p["place"] for p in found["looked_into"]] == ["author"]
    assert found["looked_into"][0]["deletes_at"] - NOW > timedelta(hours=23)
    assert len(db_session.scalars(select(Problem.id)).all()) == 2


def test_a_problem_that_happens_again_opens_again(client, db_session, store, admin):
    store.record("crash", "book", NOW - timedelta(hours=1))
    first = client.get("/admin/problems").json()["open"][0]
    assert client.post(f"/admin/problems/{first['id']}/looked-into").status_code == 204
    after = client.get("/admin/problems").json()
    assert after["open"] == [] and after["looked_into"][0]["id"] == first["id"]
    store.record("crash", "book", datetime.now(timezone.utc) + timedelta(seconds=1))
    again = client.get("/admin/problems").json()
    assert [p["id"] for p in again["open"]] == [first["id"]] and again["looked_into"] == []
    assert client.post("/admin/problems/999999999/looked-into").status_code == 404


def test_only_admins_see_or_mark_problems(client, store, signed_in, monkeypatch):
    from database import settings
    monkeypatch.setattr(settings, "admin_emails", "someone-else@example.com")
    assert client.get("/admin/problems").status_code == 403
    assert client.post("/admin/problems/1/looked-into").status_code == 403
    assert client.post("/admin/problems/morning").status_code == 401          # no service key and no account


def test_the_morning_email_names_a_problem_once_until_it_is_back(db_session, store):
    mails = []
    send = lambda lines: mails.append(lines) or True
    assert store.morning(db_session, send) == {"new": 0, "sent": False} and mails == []
    store.record("save_failed", "my_books", NOW - timedelta(hours=2))
    store.record("search_empty", "search", NOW - timedelta(hours=3))
    assert store.morning(db_session, send) == {"new": 2, "sent": True}
    assert mails == [["Save failed: my books", "Search found nothing"]]
    store.record("save_failed", "my_books", NOW - timedelta(hours=1))
    assert store.morning(db_session, send)["new"] == 0
    store.look_into(db_session, next(p["id"] for p in store.listing(db_session)["open"] if p["kind"] == "save_failed"))
    store.record("save_failed", "my_books", datetime.now(timezone.utc) + timedelta(seconds=5))
    store.save()
    assert store.morning(db_session, lambda lines: False) == {"new": 1, "sent": False}     # not sent: named again next time
    assert store.morning(db_session, send) == {"new": 1, "sent": True}


def test_a_server_error_is_counted_by_place_and_an_empty_search_without_its_words(client, store, app_modules, monkeypatch):
    from fastapi.testclient import TestClient
    import routes.discover as discover_route

    def broken(*_args):
        raise RuntimeError("boom")

    monkeypatch.setattr(discover_route.service, "discover", broken)
    quiet = TestClient(app_modules["main"].app, raise_server_exceptions=False)
    assert quiet.get("/discover", headers=PHONE).status_code == 500
    client.get("/books", params={"book": "zzqx no such book qqz"}, headers=PHONE)
    client.get("/books", params={"book": "zzqx no such book qqz"}, headers={"user-agent": "curl/8"})
    assert held(store) == {("server_error", "discover"): 1, ("search_empty", "search"): 1}


def test_health_checks_never_save_or_count(client, store, monkeypatch):
    started = []
    monkeypatch.setattr(store, "_start", started.append)
    store._held[("slow", "home", NOW.date())] = [1, NOW, NOW]
    client.get("/livez")
    assert started == []
    client.get("/genres")
    assert started == [store.save]


@pytest.mark.parametrize("path,place", [("/me/home", "home"), ("/books", "search"), ("/books/{id}", "book"), ("/me/books", "my_books"), ("/me/library/{id}", "my_books"),
                                        ("/clubs/{club_id}/posts", "club"), ("/me/library-imports/{id}", "import"), ("", "other"), ("/whatever/{x}", "other")])
def test_places_come_from_the_first_part_of_a_route(path, place, store):
    assert store.place_of(path) == place and place in store.PLACES


def test_first_books_count_readers_not_books(db_session, store, app_modules, signed_in):
    before = store.listing(db_session)["first_books"]
    models = app_modules["models"]
    user = models.User(email="first-book-reader@bookvane-check.org", hashed_password="x")
    db_session.add(user)
    db_session.flush()
    for book in db_session.scalars(select(models.Book).limit(2)).all():
        db_session.add(models.UserBook(user_id=user.id, book_id=book.id, is_owned=True))
    db_session.commit()
    try:
        after = store.listing(db_session)["first_books"]
        assert after == {"today": before["today"] + 1, "last_7_days": before["last_7_days"] + 1}
    finally:
        db_session.execute(delete(models.UserBook).where(models.UserBook.user_id == user.id))
        db_session.execute(delete(models.User).where(models.User.id == user.id))
        db_session.commit()
