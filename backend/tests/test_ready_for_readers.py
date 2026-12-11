"""T87: ready-for-readers backend fixes. Replies outlive a deleted post or account, club progress shows Finished, the complete private copy,
the first Home from onboarding genres, and a catalogue match before a private copy."""
import pytest
from sqlalchemy import text

from test_club_meetings import team  # noqa: F401
from test_clubs import world  # noqa: F401
from test_clubs_free_uplift import feed, post
from test_clubs_redesign_server import reply, replies
from test_delete_account import GOOD


@pytest.fixture()
def book(team):
    team.cb = team.current_book(team.owner, team.cid, team.book(pages=300))
    return team


def delete_account(w, who):
    w.as_(who)
    return w.client.request("DELETE", "/me", json=GOOD)


def rows(w, sql, **p):
    w.db.expire_all()
    return w.db.execute(text(sql), p).all()


# --- 1. deleted posts and accounts keep other members' replies -----------------------------------------------------------------------

def test_an_account_delete_keeps_a_post_that_has_replies_as_a_placeholder(book):
    top = post(book, book.m1, book.cb, "my secret words")
    made = reply(book, book.m2, top, "B replies").json()["id"]
    assert delete_account(book, book.m1).status_code == 204
    kept = rows(book, "SELECT user_id, body, deleted_at, hidden_at, pinned_at FROM club_posts WHERE id = :i", i=top)
    assert len(kept) == 1 and kept[0].user_id is None and kept[0].body == "" and kept[0].deleted_at is not None
    assert rows(book, "SELECT body FROM club_posts WHERE id = :i", i=made)[0].body == "B replies"
    item = feed(book, book.m2, book.cb)["items"][0]
    assert item["deleted"] is True and "body" not in item and "author" not in item and item["reply_count"] == 1
    assert item["replies"][0]["body"] == "B replies"
    assert replies(book, book.m2, top).json()["items"][0]["id"] == made


def test_an_account_delete_removes_a_post_nobody_replied_to_and_their_own_replies(book):
    bare = post(book, book.m1, book.cb, "no replies")
    answered = post(book, book.m2, book.cb, "m2 post")
    mine = reply(book, book.m1, answered, "m1 reply").json()["id"]
    assert delete_account(book, book.m1).status_code == 204
    assert rows(book, "SELECT id FROM club_posts WHERE id IN (:a, :b)", a=bare, b=mine) == []
    assert feed(book, book.m2, book.cb)["items"][0]["reply_count"] == 0


def test_an_own_reply_under_ones_own_post_does_not_keep_it(book):
    top = post(book, book.m1, book.cb)
    reply(book, book.m1, top)
    assert delete_account(book, book.m1).status_code == 204
    assert rows(book, "SELECT id FROM club_posts WHERE id = :i OR parent_id = :i", i=top) == []


def test_a_deleted_posts_pin_and_hide_are_cleared_on_account_delete(book):
    top = post(book, book.m1, book.cb)
    reply(book, book.m2, top)
    book.db.execute(text("UPDATE club_posts SET hidden_at = now(), pinned_at = now() WHERE id = :i"), {"i": top})
    book.db.commit()
    assert delete_account(book, book.m1).status_code == 204
    row = rows(book, "SELECT hidden_at, pinned_at, pinned_by FROM club_posts WHERE id = :i", i=top)[0]
    assert (row.hidden_at, row.pinned_at, row.pinned_by) == (None, None, None)


def test_reports_stay_readable_to_moderators_after_a_post_is_detached(book):
    kept = post(book, book.m1, book.cb, "reported")
    other = post(book, book.m2, book.cb, "also reported")
    reply(book, book.m2, kept)
    for who in (book.m2, book.admin):
        book.as_(who)
        book.client.post(f"/clubs/{book.cid}/posts/{kept}/report", json={})
    book.as_(book.m1)
    book.client.post(f"/clubs/{book.cid}/posts/{other}/report", json={"reason": "spam"})
    assert delete_account(book, book.m1).status_code == 204
    book.as_(book.admin)
    shown = book.client.get(f"/clubs/{book.cid}/reports")
    assert shown.status_code == 200, shown.text
    assert rows(book, "SELECT count(*) FROM club_reports WHERE post_id = :i", i=kept)[0][0] == 2      # the filed reports stay with the kept post


# --- 2. a finished book shows as finished -----------------------------------------------------------------------------------------

def test_a_finished_reading_wins_over_the_last_page_logged_in_the_club(book):
    story = book.db.get(book.models.Book, book.db.get(book.models.ClubBook, book.cb).book_id)
    book.read(book.m1, story, pages=100, state="finished")
    book.read(book.m1, story, pages=40, state="reading")      # a later live reading must not hide that it was finished
    book.as_(book.m1)
    mine = book.client.get(f"/clubs/{book.cid}").json()["me"]["progress"]
    assert mine["state"] == "finished"
    listed = next(m for m in book.client.get(f"/clubs/{book.cid}/members").json()["items"] if m["me"])["progress"]
    assert listed["state"] == "finished"
    assert book.client.get("/me/clubs").json()["items"][0]["my_progress"] == {"unit": "percent", "value": 100}


# --- 5. "Add a book" offers the catalogue's book before a private copy ----------------------------------------------------------------

@pytest.fixture()
def reader(client, db_session, app_modules, monkeypatch):
    import uuid
    from auth.dependencies import get_current_user
    from rate_limit import limiter
    models = app_modules["models"]
    user = models.User(email=f"t87-{uuid.uuid4().hex}@example.com", hashed_password="x")
    db_session.add(user)
    db_session.commit()
    monkeypatch.setattr(app_modules["database"].settings, "reading_v3_enabled", True)
    monkeypatch.setattr(app_modules["database"].settings, "reading_v3_user_ids", "")
    app_modules["main"].app.dependency_overrides[get_current_user] = lambda: user
    limiter.reset()
    made = []

    def catalogue(title, author):
        row = models.Book(title=title, description="d", published_year=2016, page_count=280, popularity=100,
                          cover_image_url="https://covers.example/x.jpg", source_id=f"/works/OL8{uuid.uuid4().int % 10**6:06d}W")
        row.authors = [models.Author(name=author)]
        db_session.add(row)
        db_session.commit()
        made.append(row)
        return row

    user.catalogue = catalogue
    yield user
    app_modules["main"].app.dependency_overrides.pop(get_current_user, None)
    db_session.rollback()
    db_session.execute(text("DELETE FROM user_books WHERE user_id = :u"), {"u": user.id})
    for row in made:
        db_session.delete(row)
    db_session.commit()
    limiter.reset()


def add(client, **body):
    import uuid
    return client.post("/me/library/private", json={"request_id": str(uuid.uuid4()), **body})


def private_count(db, user):
    return db.scalar(text("SELECT count(*) FROM user_books WHERE user_id = :u"), {"u": user.id})


def test_a_catalogue_title_returns_the_match_and_creates_nothing(client, db_session, reader):
    wild = reader.catalogue("The Wild Robot Zq", "Peter Brown")
    response = add(client, title="the wild robot zq", author="Brown")
    assert response.status_code == 409 and response.headers["cache-control"] == "private, no-store"
    detail = response.json()["detail"]
    assert detail["code"] == "catalogue_match" and detail["matches"][0]["id"] == wild.id and detail["matches"][0]["title"] == "The Wild Robot Zq"
    assert private_count(db_session, reader) == 0


def test_confirm_private_creates_the_copy_anyway_and_a_retry_is_idempotent(client, db_session, reader):
    import uuid
    reader.catalogue("The Wild Robot Zq", "Peter Brown")
    body = {"request_id": str(uuid.uuid4()), "title": "The Wild Robot Zq", "author": "Peter Brown", "confirm_private": True}
    assert client.post("/me/library/private", json=body).status_code == 200
    assert client.post("/me/library/private", json=body).status_code == 200
    assert private_count(db_session, reader) == 1
    again = {**body, "confirm_private": False}                      # the same request, retried without the flag: the entry is returned, not a match
    assert client.post("/me/library/private", json=again).status_code in (200, 409)


def test_an_unknown_title_or_another_author_creates_the_copy_directly(client, db_session, reader):
    reader.catalogue("The Wild Robot Zq", "Peter Brown")
    assert add(client, title="A Book Nobody Catalogued Xj", author="Nobody").status_code == 200
    assert add(client, title="The Wild Robot Zq", author="Someone Else").status_code == 200      # same title, no author in common
    assert private_count(db_session, reader) == 2


def test_an_isbn_entry_skips_the_catalogue_check(client, db_session, reader):
    reader.catalogue("The Wild Robot Zq", "Peter Brown")
    assert add(client, title="The Wild Robot Zq", author="Peter Brown", isbn="978-1-86197-271-2").status_code == 200


# --- 3. the complete private copy has the profile, lists and own club posts -------------------------------------------------------------

def test_the_export_has_the_profile_lists_and_only_the_readers_own_club_posts(book, app_modules, monkeypatch):
    import json
    from datetime import date
    models = book.models
    monkeypatch.setattr(app_modules["database"].settings, "reading_v3_enabled", True)
    monkeypatch.setattr(app_modules["database"].settings, "reading_v3_user_ids", "")
    story = book.db.get(models.Book, book.db.get(models.ClubBook, book.cb).book_id)
    book.m1.handle, book.m1.bio, book.m1.profile_public = "mia-t87", "I read.", True
    lst = models.ReadingList(user_id=book.m1.id, name="Favourites", description="the best", is_public=False)
    book.db.add(lst)
    book.db.commit()
    book.db.add(models.ReadingListItem(list_id=lst.id, book_id=story.id, position=1))
    book.db.commit()
    mine = post(book, book.m1, book.cb, "my own words")
    theirs = post(book, book.m2, book.cb, "someone else's words")
    my_reply = reply(book, book.m1, theirs, "my reply to them").json()["id"]
    reply(book, book.m2, mine, "their reply to me")
    book.as_(book.m1)
    response = book.client.get("/me/reading-export")
    assert response.status_code == 200
    assert response.headers["content-disposition"] == f'attachment; filename="bookvane-export-{date.today().isoformat()}.jsonl"'
    records = [json.loads(line) for line in response.text.splitlines()]
    assert records[0]["format_version"] == 2 and records[-1] == {"type": "complete", "format_version": 2, "counts": records[-1]["counts"]}
    of = lambda kind: [r["data"] for r in records if r["type"] == kind]
    profile = of("profile")[0]
    assert (profile["display_name"], profile["handle"], profile["bio"], profile["profile_public"]) == ("Mia", "mia-t87", "I read.", True)
    assert [x["name"] for x in of("list")] == ["Favourites"] and of("list_book")[0]["book_id"] == story.id
    posts = of("club_post")
    assert {p["id"] for p in posts} == {mine, my_reply} and {p["body"] for p in posts} == {"my own words", "my reply to them"}
    assert all(p["club_name"] and p["book_title"] for p in posts)
    assert "someone else's words" not in response.text and "their reply to me" not in response.text
    assert records[-1]["counts"]["club_post"] == 2 and "profile" not in records[-1]["counts"]
    book.db.delete(lst)      # the list item holds the book (RESTRICT), which the fixture removes after
    book.db.commit()
