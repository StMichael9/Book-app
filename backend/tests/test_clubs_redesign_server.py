"""T84: server work for the club page redesign. One level of replies, the progress density for big clubs, the atomic reading-plan save and the
author's role on posts."""
from datetime import date, timedelta

import pytest
from sqlalchemy import text

from test_club_meetings import team  # noqa: F401  (a club with an owner, an admin, two members and an outsider)
from test_clubs import counting, world  # noqa: F401
from test_clubs_free_uplift import checkpoint, feed, flag, pin, post
from test_clubs_free_uplift import seen_now as _seen_now


def reply(w, who, post_id, body="a reply", club_id=None):
    w.as_(who)
    return w.client.post(f"/clubs/{club_id or w.cid}/posts/{post_id}/replies", json={"body": body})


def replies(w, who, post_id, **params):
    w.as_(who)
    return w.client.get(f"/clubs/{w.cid}/posts/{post_id}/replies", params=params)


def seen_now(w, club_id, *users):
    """As the T82 helper, and the club's posts and checkpoints made so far are aged back too: only what is made after this is new."""
    w.db.execute(text("UPDATE club_posts SET created_at = now() - interval '1 day' WHERE club_book_id IN (SELECT id FROM club_books WHERE club_id = :c)"), {"c": club_id})
    w.db.execute(text("UPDATE club_checkpoints SET created_at = now() - interval '1 day' WHERE club_book_id IN (SELECT id FROM club_books WHERE club_id = :c)"), {"c": club_id})
    _seen_now(w, club_id, *users)


@pytest.fixture()
def book(team):
    team.cb = team.current_book(team.owner, team.cid, team.book(pages=300))
    return team


def item(w, who, club_book_id, post_id):
    return next(i for i in feed(w, who, club_book_id)["items"] if i["id"] == post_id)


# --- 1. replies ----------------------------------------------------------------------------------------------------------------

def test_a_reply_is_made_in_the_item_shape_without_an_anchor_of_its_own(book):
    top = post(book, book.m1, book.cb, "top")
    made = reply(book, book.m2, top, "  first reply ")
    assert made.status_code == 201, made.text
    body = made.json()
    assert body["body"] == "first reply" and body["mine"] is True and "anchor" not in body
    assert {"id", "author", "created_at", "edited_at"} <= set(body) and body["author"]["role"] == "member"
    assert book.db.scalar(text("SELECT parent_id FROM club_posts WHERE id = :i"), {"i": body["id"]}) == top


def test_a_reply_copies_the_parents_anchor_so_locks_and_counting_work_unchanged(book):
    top = post(book, book.owner, book.cb, "from page 200", anchor=None)
    book.db.execute(text("UPDATE club_posts SET anchor_unit = 'pages', anchor_value = 200 WHERE id = :i"), {"i": top})
    book.db.commit()
    book.read(book.m1, book.db.get(book.models.Book, book.db.get(book.models.ClubBook, book.cb).book_id), pages=250)
    made = reply(book, book.m1, top)
    assert made.status_code == 201
    row = book.db.execute(text("SELECT anchor_unit, anchor_value FROM club_posts WHERE id = :i"), {"i": made.json()["id"]}).one()
    assert tuple(row) == ("pages", 200)


def test_reply_input_and_targets_are_checked(book):
    top = post(book, book.m1, book.cb)
    for bad in ("", "   ", "x" * 2001):
        assert reply(book, book.m2, top, bad).status_code == 422, len(bad)
    assert reply(book, book.outsider, top).status_code == 404
    assert reply(book, book.m2, 999999).status_code == 404
    made = reply(book, book.m2, top).json()
    again = reply(book, book.m1, made["id"])
    assert again.status_code == 409 and again.json()["detail"]["code"] == "reply_to_reply"


def test_the_feed_has_top_level_posts_with_a_reply_count_and_the_first_three_oldest_first(book):
    top, other = post(book, book.m1, book.cb, "top"), post(book, book.m1, book.cb, "other")
    ids = [reply(book, book.m2, top, f"r{n}").json()["id"] for n in range(5)]
    body = feed(book, book.admin, book.cb)
    assert [i["id"] for i in body["items"]] == [other, top]                             # replies are not in the feed
    shown = next(i for i in body["items"] if i["id"] == top)
    assert shown["reply_count"] == 5 and [r["id"] for r in shown["replies"]] == ids[:3] and "anchor" not in shown["replies"][0]
    quiet = next(i for i in body["items"] if i["id"] == other)
    assert quiet["reply_count"] == 0 and quiet["replies"] == []


def test_more_replies_page_oldest_first_after_a_given_reply(book):
    top = post(book, book.m1, book.cb)
    ids = [reply(book, book.m2, top, f"r{n}").json()["id"] for n in range(7)]
    first = replies(book, book.m1, top, limit=4).json()
    assert [r["id"] for r in first["items"]] == ids[:4] and first["next_after"] == ids[3]
    rest = replies(book, book.m1, top, after=ids[3], limit=4).json()
    assert [r["id"] for r in rest["items"]] == ids[4:] and rest["next_after"] is None
    assert replies(book, book.outsider, top).status_code == 404


def test_replies_follow_the_parents_lock_and_hide_rules(book):
    top = post(book, book.owner, book.cb, "spoiler")
    book.db.execute(text("UPDATE club_posts SET anchor_unit = 'pages', anchor_value = 200 WHERE id = :i"), {"i": top})
    book.db.commit()
    made = reply(book, book.owner, top, "owner reply")                                  # the owner may read it, so may reply
    assert made.status_code == 201
    behind = item(book, book.m2, book.cb, top)                                          # m2 has read nothing: locked, with no replies
    assert behind["locked"] is True and "replies" not in behind and "reply_count" not in behind
    assert reply(book, book.m2, top).status_code == 404 and replies(book, book.m2, top).status_code == 404
    book.db.execute(text("UPDATE club_posts SET hidden_at = now() WHERE id = :i"), {"i": top})
    book.db.commit()
    assert item(book, book.m2, book.cb, top) == {"id": top, "hidden": True}
    assert replies(book, book.m2, top).status_code == 404 and reply(book, book.m2, top).status_code == 404
    assert replies(book, book.admin, top).status_code == 200                            # a moderator reads a hidden post and its replies


def test_a_deleted_parent_keeps_its_replies_as_a_placeholder_and_a_bare_one_is_left_out(book):
    top, bare = post(book, book.m1, book.cb), post(book, book.m1, book.cb, "bare")
    made = reply(book, book.m2, top).json()["id"]
    book.as_(book.m1)
    assert book.client.delete(f"/clubs/{book.cid}/posts/{top}").status_code == 204
    assert book.client.delete(f"/clubs/{book.cid}/posts/{bare}").status_code == 204
    items = feed(book, book.m2, book.cb)["items"]
    assert [i["id"] for i in items] == [top] and items[0]["deleted"] is True and items[0]["reply_count"] == 1 and items[0]["replies"][0]["id"] == made
    assert "body" not in items[0] and "author" not in items[0]
    assert replies(book, book.m2, top).status_code == 200 and reply(book, book.m2, top).status_code == 404
    assert book.db.scalar(text("SELECT count(*) FROM club_posts WHERE id = :i"), {"i": made}) == 1


def test_a_reply_can_be_edited_deleted_and_reported_like_a_post(book):
    top = post(book, book.m1, book.cb)
    made = reply(book, book.m2, top, "mine").json()["id"]
    book.as_(book.m2)
    edited = book.client.patch(f"/clubs/{book.cid}/posts/{made}", json={"body": "changed"})
    assert edited.status_code == 200 and edited.json()["body"] == "changed"
    assert book.client.post(f"/clubs/{book.cid}/posts/{made}/report", json={}).status_code == 422      # not your own
    book.as_(book.m1)
    assert book.client.post(f"/clubs/{book.cid}/posts/{made}/report", json={"reason": "rude"}).json() == {"reported": True}
    for who in (book.m2,):
        book.as_(who)
        assert book.client.delete(f"/clubs/{book.cid}/posts/{made}").status_code == 204
    shown = item(book, book.m1, book.cb, top)
    assert shown["reply_count"] == 0 and shown["replies"] == []


def test_a_moderator_can_remove_anyones_reply_and_sees_hidden_ones_counted(book):
    top = post(book, book.m1, book.cb)
    made = reply(book, book.m2, top).json()["id"]
    book.db.execute(text("UPDATE club_posts SET hidden_at = now() WHERE id = :i"), {"i": made})
    book.db.commit()
    assert item(book, book.m1, book.cb, top)["reply_count"] == 0                        # members: hidden replies are not counted or listed
    shown = item(book, book.admin, book.cb, top)
    assert shown["reply_count"] == 1 and shown["replies"][0]["hidden"] is True and shown["replies"][0]["report_count"] == 0
    book.as_(book.admin)
    assert book.client.delete(f"/clubs/{book.cid}/posts/{made}").status_code == 204


def test_a_reply_cannot_be_pinned(book):
    top = post(book, book.m1, book.cb)
    made = reply(book, book.m2, top).json()["id"]
    refused = pin(book, book.owner, made)
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "post_unavailable"


def test_replies_count_as_new_posts_for_the_unread_dot(book):
    top = post(book, book.m1, book.cb)
    seen_now(book, book.cid, book.owner, book.admin, book.m1, book.m2)
    assert flag(book, book.m2, book.cid) is False
    reply(book, book.m1, top)
    book.as_(book.m2)
    mine = {c["id"]: c for c in book.client.get("/me/clubs").json()["items"]}[book.cid]
    assert mine["has_new"] is True and mine["new_posts"] == 1
    assert flag(book, book.m1, book.cid) is False                                       # the replier's own reply is not new to them


def test_the_replies_of_a_page_of_posts_take_one_statement(book, app_modules):
    tops = [post(book, book.m1, book.cb, f"t{n}") for n in range(2)]
    for top in tops:
        reply(book, book.m2, top)
    counting(book, app_modules, book.admin, f"/clubs/{book.cid}/books/{book.cb}/posts")      # settle the one-off writes
    few, _ = counting(book, app_modules, book.m2, f"/clubs/{book.cid}/books/{book.cb}/posts")
    for _ in range(6):
        top = post(book, book.m1, book.cb, "more")
        for _ in range(4):
            reply(book, book.m2, top)
    many, response = counting(book, app_modules, book.m2, f"/clubs/{book.cid}/books/{book.cb}/posts")
    assert many == few and len(response.json()["items"]) == 8


def test_a_quiet_feed_with_no_replies_still_has_the_reply_fields(book):
    top = post(book, book.m1, book.cb)
    shown = item(book, book.m2, book.cb, top)
    assert shown["reply_count"] == 0 and shown["replies"] == []


# --- 2. progress density -------------------------------------------------------------------------------------------------------

def share(w, member, on=True):
    w.as_(member)
    assert w.client.patch(f"/clubs/{w.cid}/me", json={"share_progress": on}).status_code == 200


def crowd(w, count):
    people = [w.person(f"Reader {n}") for n in range(count)]
    for person in people:
        w.add_member(w.cid, person)
        share(w, person)
    return people


def summary(w, who):
    w.as_(who)
    return w.client.get(f"/clubs/{w.cid}").json().get("progress_summary")


def test_there_is_no_summary_until_more_than_twelve_share(book):
    people = crowd(book, 12)
    assert summary(book, book.m1) is None and summary(book, book.owner) is None
    book.add_member(book.cid, extra := book.person("One more"))
    share(book, extra, False)
    assert summary(book, book.m1) is None                                               # a thirteenth member who does not share does not count


def test_the_density_has_48_bins_that_sum_to_the_members_with_progress(book):
    people = crowd(book, 13)
    story = book.db.get(book.models.Book, book.db.get(book.models.ClubBook, book.cb).book_id)
                                                                                         # people[0] has not started: counted as sharing, not binned
    book.read(people[1], story, pages=1)                                                # the very start: bin 0
    book.read(people[2], story, pages=150)                                              # half way: bin 24
    book.read(people[3], story, pages=299)                                              # nearly done: bin 47
    book.read(people[4], story, percent=50)                                             # percent counts the same way
    book.read(people[5], story, state="finished")                                       # finished goes to the last bin
    result = summary(book, book.m1)
    assert result["sharing"] == 13 and len(result["bins"]) == 48 and all(isinstance(n, int) for n in result["bins"])
    assert sum(result["bins"]) == 5 and result["bins"][0] == 1 and result["bins"][24] == 2 and result["bins"][47] == 2
    assert summary(book, book.owner) == result                                          # the same for everyone who may open the club


def test_the_summary_never_counts_a_member_who_does_not_share(book):
    people = crowd(book, 13)
    story = book.db.get(book.models.Book, book.db.get(book.models.ClubBook, book.cb).book_id)
    book.read(book.m1, story, pages=100)                                                # reads, but never opted in
    for person in people[:3]:
        book.read(person, story, pages=100)
    result = summary(book, book.m2)
    assert result["sharing"] == 13 and sum(result["bins"]) == 3


def test_the_summary_adds_no_statement_per_member(book, app_modules):
    people = crowd(book, 13)
    story = book.db.get(book.models.Book, book.db.get(book.models.ClubBook, book.cb).book_id)
    book.read(people[0], story, pages=10)
    first, _ = counting(book, app_modules, book.m2, f"/clubs/{book.cid}")
    for person in crowd(book, 8):
        book.read(person, story, pages=20)
    counting(book, app_modules, book.m2, f"/clubs/{book.cid}")
    second, response = counting(book, app_modules, book.m2, f"/clubs/{book.cid}")
    assert second <= first and response.json()["progress_summary"]["sharing"] == 21


# --- 3. the reading plan -------------------------------------------------------------------------------------------------------

def plan(w, who, ends_on=None, checkpoints=(), club_book=None, club_id=None):
    w.as_(who)
    return w.client.put(f"/clubs/{club_id or w.cid}/books/{club_book or w.cb}/plan", json={"ends_on": ends_on, "checkpoints": list(checkpoints)})


def stored(w):
    return w.db.execute(text("SELECT unit, value, due_on, label, created_by FROM club_checkpoints WHERE club_book_id = :b ORDER BY value, id"), {"b": w.cb}).all()


def cp(value, due=None, label=None, unit="pages"):
    return {"unit": unit, "value": value, "due_on": due, "label": label}


def test_the_plan_replaces_every_checkpoint_and_the_end_date_in_one_save(book):
    checkpoint(book, book.owner, book.cb, 50)
    checkpoint(book, book.owner, book.cb, 90)
    end = (date.today() + timedelta(days=30)).isoformat()
    response = plan(book, book.admin, end, [cp(100, "2031-01-01", "Part one"), cp(200, None, None), cp(50, unit="percent")])
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["id"] == book.cb and body["ends_on"] == end and body["status"] == "current"
    assert {"book_id", "title", "cover_image_url", "page_count", "authors", "starts_on", "checkpoints"} <= set(body)
    assert [(c["unit"], c["value"], c["due_on"], c["label"]) for c in body["checkpoints"]] == [("pages", 100, "2031-01-01", "Part one"), ("pages", 200, None, None), ("percent", 50, None, None)]
    assert [(r.unit, r.value) for r in stored(book)] == [("percent", 50), ("pages", 100), ("pages", 200)]
    assert all(r.created_by == book.admin.id for r in stored(book))
    assert plan(book, book.owner, None, []).json()["checkpoints"] == [] and stored(book) == []


def test_an_invalid_plan_changes_nothing(book):
    checkpoint(book, book.owner, book.cb, 50)
    bad_plans = [[cp(10), cp(101, unit="percent")], [cp(-1)], [cp(5, label="x" * 81)], [cp(5, unit="chapters")], [cp(1)] * 21]
    for bad in bad_plans:
        response = plan(book, book.owner, None, bad)
        assert response.status_code in (409, 422), bad
    book.db.execute(text("UPDATE club_books SET starts_on = :d WHERE id = :b"), {"d": date.today(), "b": book.cb})
    book.db.commit()
    early = plan(book, book.owner, (date.today() - timedelta(days=2)).isoformat(), [cp(70)])
    assert early.status_code == 422
    assert [(r.value) for r in stored(book)] == [50]
    assert book.db.scalar(text("SELECT ends_on FROM club_books WHERE id = :b"), {"b": book.cb}) is None


def test_only_moderators_save_a_plan(book):
    assert plan(book, book.m1, None, [cp(10)]).status_code == 403
    assert plan(book, book.outsider, None, [cp(10)]).status_code == 404
    assert plan(book, book.owner, None, [cp(10)], club_book=999999).status_code == 404
    assert stored(book) == []


def test_saving_an_unchanged_plan_writes_nothing_and_keeps_the_dot_off(book):
    end = (date.today() + timedelta(days=20)).isoformat()
    plan(book, book.owner, end, [cp(100, "2031-01-01", "One"), cp(200)])
    ids = book.db.scalars(text("SELECT id FROM club_checkpoints WHERE club_book_id = :b ORDER BY id"), {"b": book.cb}).all()
    seen_now(book, book.cid, book.owner, book.admin, book.m1)
    again = plan(book, book.admin, end, [cp(200), cp(100, "2031-01-01", "One")])      # the same set, in another order
    assert again.status_code == 200 and again.json()["ends_on"] == end
    assert book.db.scalars(text("SELECT id FROM club_checkpoints WHERE club_book_id = :b ORDER BY id"), {"b": book.cb}).all() == ids
    assert flag(book, book.m1, book.cid) is False and flag(book, book.owner, book.cid) is False


def test_a_changed_plan_keeps_unchanged_rows_and_lights_the_dot_for_others_only(book):
    plan(book, book.owner, None, [cp(100), cp(200)])
    old = book.db.scalar(text("SELECT id FROM club_checkpoints WHERE club_book_id = :b AND value = 100"), {"b": book.cb})
    seen_now(book, book.cid, book.owner, book.admin, book.m1)
    plan(book, book.admin, None, [cp(100), cp(250)])
    assert book.db.scalar(text("SELECT id FROM club_checkpoints WHERE club_book_id = :b AND value = 100"), {"b": book.cb}) == old
    assert [r.value for r in stored(book)] == [100, 250]
    assert flag(book, book.m1, book.cid) is True and flag(book, book.admin, book.cid) is False


def test_the_old_checkpoint_endpoints_still_work(book):
    made = checkpoint(book, book.owner, book.cb, 30)
    book.as_(book.owner)
    assert book.client.delete(f"/clubs/{book.cid}/books/{book.cb}/checkpoints/{made['id']}").status_code == 204


# --- 4. the author's role --------------------------------------------------------------------------------------------------------

def test_every_readable_post_and_reply_says_whether_its_author_is_owner_admin_or_member(book):
    mine, theirs, admin_post = post(book, book.owner, book.cb, "o"), post(book, book.m1, book.cb, "m"), post(book, book.admin, book.cb, "a")
    reply_id = reply(book, book.admin, theirs).json()
    assert reply_id["author"]["role"] == "admin"
    roles = {i["id"]: i["author"]["role"] for i in feed(book, book.m2, book.cb)["items"]}
    assert roles == {mine: "owner", theirs: "member", admin_post: "admin"}
    nested = next(i for i in feed(book, book.m2, book.cb)["items"] if i["id"] == theirs)
    assert nested["replies"][0]["author"]["role"] == "admin"
    pin(book, book.owner, admin_post)
    assert feed(book, book.m2, book.cb)["pinned"]["author"]["role"] == "admin"


def test_a_member_who_left_has_a_null_role_and_a_locked_stub_has_none(book):
    leaver = book.person("Leaver")
    book.add_member(book.cid, leaver)
    gone = post(book, leaver, book.cb, "from a leaver")
    book.as_(leaver)
    assert book.client.post(f"/clubs/{book.cid}/leave").status_code in (200, 204)
    assert item(book, book.m1, book.cb, gone)["author"]["role"] is None
    book.db.execute(text("UPDATE club_posts SET anchor_unit = 'pages', anchor_value = 200 WHERE id = :i"), {"i": gone})
    book.db.commit()
    assert "role" not in item(book, book.m1, book.cb, gone)["author"]                   # a locked stub shows only a name


# --- 5. detail extras (T85): past_target and the viewer's own progress -----------------------------------------------------------

def story_of(w):
    return w.db.get(w.models.Book, w.db.get(w.models.ClubBook, w.cb).book_id)


def detail(w, who):
    w.as_(who)
    return w.client.get(f"/clubs/{w.cid}").json()


def test_past_target_counts_sharing_members_at_or_past_the_target_for_everyone(book):
    people = crowd(book, 13)
    story = story_of(book)
    assert plan(book, book.owner, None, [cp(100)]).status_code == 200
    book.read(people[0], story, pages=99)                                               # one short of it
    book.read(people[1], story, pages=100)                                              # at it
    book.read(people[2], story, pages=250)                                              # past it
    book.read(people[3], story, state="finished")                                       # finished is past it
    book.read(book.m1, story, pages=200)                                                # past it, but never opted in
    assert detail(book, book.m2)["progress_summary"]["past_target"] == 3                # 100, 250 and finished
    assert detail(book, book.owner)["progress_summary"]["past_target"] == 3


def test_past_target_is_null_without_a_target_and_absent_without_a_summary(book):
    people = crowd(book, 13)
    book.read(people[0], story_of(book), pages=250)
    assert detail(book, book.m2)["progress_summary"]["past_target"] is None             # no checkpoint, so no target
    assert plan(book, book.owner, None, [cp(100)]).status_code == 200
    assert detail(book, book.m2)["progress_summary"]["past_target"] == 1


def test_past_target_is_not_in_a_small_clubs_detail(book):
    assert plan(book, book.owner, None, [cp(100)]).status_code == 200
    assert "progress_summary" not in detail(book, book.m1)


def test_my_progress_matches_the_members_list_entry_for_the_viewer(book):
    story = story_of(book)
    book.read(book.m1, story, pages=120)
    for who in (book.m1, book.m2):
        body = detail(book, who)                                                        # (as_ is set by detail)
        mine = next(m for m in book.client.get(f"/clubs/{book.cid}/members").json()["items"] if m["me"])
        listed = mine["progress"]
        if listed is None:
            assert body["me"]["progress"] is None
        else:
            assert {k: body["me"]["progress"][k] for k in ("state", "unit", "value")} == listed and "total" in body["me"]["progress"]
    mine = detail(book, book.m1)["me"]["progress"]
    assert (mine["value"], mine["unit"], mine["total"]) == (120, "pages", 300)


def test_my_progress_is_there_even_when_i_do_not_share_and_null_without_a_reading(book):
    book.read(book.m1, story_of(book), pages=40)
    assert detail(book, book.m1)["me"]["share_progress"] is False and detail(book, book.m1)["me"]["progress"]["value"] == 40
    assert detail(book, book.m2)["me"]["progress"] is None


def test_my_progress_is_null_with_no_current_book(team):
    assert detail(team, team.m1)["me"]["progress"] is None


def test_the_extras_add_no_statement(book, app_modules):
    people = crowd(book, 13)
    story = story_of(book)
    assert plan(book, book.owner, None, [cp(100)]).status_code == 200
    book.read(people[0], story, pages=120)
    book.read(book.m1, story, pages=10)
    counting(book, app_modules, book.m1, f"/clubs/{book.cid}")
    with_extras, response = counting(book, app_modules, book.m1, f"/clubs/{book.cid}")
    assert response.json()["me"]["progress"]["value"] == 10 and response.json()["progress_summary"]["past_target"] == 1
    # the same club with no target and nobody reading costs the same number of statements: the extras reuse what detail already loads
    assert plan(book, book.owner, None, []).status_code == 200
    counting(book, app_modules, book.m1, f"/clubs/{book.cid}")
    without, _ = counting(book, app_modules, book.m1, f"/clubs/{book.cid}")
    assert with_extras <= without
