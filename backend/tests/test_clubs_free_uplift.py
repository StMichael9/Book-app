"""T82: clubs free backend uplift. Calendar alarms, repeat a meeting, past meetings, vote deadline (lazy close), "read to", the unread dot for new
members and plan changes, one pinned post per club book, and the organiser pulse. No job, no email: everything is worked out when a page is read."""
import threading
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import select, text

from test_club_meetings import meet, suggest, team, vote, when  # noqa: F401  (the team fixture and helpers)
from test_clubs import NOW, counting, world  # noqa: F401


def meeting_row(w, starts_at, club_id=None, **over):
    row = w.models.ClubMeeting(club_id=club_id or w.cid, starts_at=starts_at, created_by=w.owner.id, **over)
    w.db.add(row)
    w.db.commit()
    return row


def checkpoint(w, who, club_book_id, value, due_on=None, unit="pages"):
    w.as_(who)
    response = w.client.post(f"/clubs/{w.cid}/books/{club_book_id}/checkpoints", json={"unit": unit, "value": value, "due_on": due_on})
    assert response.status_code == 201, response.text
    return response.json()


def post(w, who, club_book_id, body="hello", anchor=None):
    w.as_(who)
    json = {"body": body, **({"anchor_unit": "pages", "anchor_value": anchor} if anchor else {})}
    response = w.client.post(f"/clubs/{w.cid}/books/{club_book_id}/posts", json=json)
    assert response.status_code == 201, response.text
    return response.json()["id"]


# --- 1. calendar alarms ------------------------------------------------------------------------------------------------------

def test_the_calendar_file_has_a_day_before_and_two_hours_before_alarm(team):
    mid = meet(team, team.owner, place="The Pub").json()["id"]
    team.as_(team.m1)
    response = team.client.get(f"/clubs/{team.cid}/meetings/{mid}.ics")
    assert response.status_code == 200
    text_ = response.text
    assert text_.endswith("\r\n") and text_.count("BEGIN:VALARM") == 2 and text_.count("END:VALARM") == 2
    event = text_.split("BEGIN:VEVENT\r\n")[1].split("END:VEVENT")[0]
    alarms = [block.split("END:VALARM")[0] for block in event.split("BEGIN:VALARM\r\n")[1:]]
    assert sorted(a.split("TRIGGER:")[1].split("\r\n")[0] for a in alarms) == ["-P1D", "-PT2H"]
    assert all("ACTION:DISPLAY\r\n" in a and "DESCRIPTION:Friday Readers" in a for a in alarms)
    assert event.rstrip("\r\n").endswith("END:VALARM")                      # the alarms sit inside the VEVENT, before END:VEVENT


def test_the_alarm_description_is_escaped_and_folded(team):
    team.db.execute(text("UPDATE clubs SET name = :n WHERE id = :c"), {"n": "Tea, Cake; and a very long club name " * 2, "c": team.cid})
    team.db.commit()
    mid = meet(team, team.owner).json()["id"]
    team.as_(team.m1)
    body = team.client.get(f"/clubs/{team.cid}/meetings/{mid}.ics").text
    assert "Tea\\, Cake\\; and" in body.replace("\r\n ", "")
    assert all(len(line.encode()) <= 75 for line in body.split("\r\n"))


# --- 2. repeat a meeting -----------------------------------------------------------------------------------------------------

def freeze(monkeypatch, moment):
    from services import clubs
    monkeypatch.setattr(clubs, "_now", lambda: moment)


def repeat(w, who, meeting_id, tz="UTC", club_id=None):
    w.as_(who)
    return w.client.post(f"/clubs/{club_id or w.cid}/meetings/{meeting_id}/repeat", json={"tz": tz})


def parsed(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def test_repeat_steps_one_month_keeping_the_local_time_across_a_clocks_change(team, monkeypatch):
    freeze(monkeypatch, datetime(2026, 10, 4, 9, 0, tzinfo=timezone.utc))
    source = meeting_row(team, datetime(2026, 10, 3, 18, 0, tzinfo=timezone.utc), place="The Pub", link="https://meet.example.com/x", questions=["Q?"])
    response = repeat(team, team.owner, source.id, "Europe/London")                    # 19:00 BST on 3 Oct -> 19:00 GMT on 3 Nov
    assert response.status_code == 201, response.text
    body = response.json()
    assert parsed(body["starts_at"]) == datetime(2026, 11, 3, 19, 0, tzinfo=timezone.utc)
    assert body["place"] == "The Pub" and body["link"] == "https://meet.example.com/x" and body["questions"] == []
    assert body["counts"] == {"going": 0, "maybe": 0, "no": 0} and body["id"] != source.id


def test_repeat_clamps_the_day_to_the_end_of_the_month(team, monkeypatch):
    freeze(monkeypatch, datetime(2026, 1, 31, 23, 0, tzinfo=timezone.utc))
    source = meeting_row(team, datetime(2026, 1, 31, 20, 0, tzinfo=timezone.utc))
    assert parsed(repeat(team, team.admin, source.id).json()["starts_at"]) == datetime(2026, 2, 28, 20, 0, tzinfo=timezone.utc)
    team.db.execute(text("DELETE FROM club_meetings WHERE club_id = :c AND id != :s"), {"c": team.cid, "s": source.id})
    team.db.commit()
    freeze(monkeypatch, datetime(2028, 1, 31, 23, 0, tzinfo=timezone.utc))
    team.db.execute(text("UPDATE club_meetings SET starts_at = :t WHERE id = :s"), {"t": datetime(2028, 1, 31, 20, 0, tzinfo=timezone.utc), "s": source.id})
    team.db.commit()
    assert parsed(repeat(team, team.owner, source.id).json()["starts_at"]) == datetime(2028, 2, 29, 20, 0, tzinfo=timezone.utc)      # a leap year


def test_repeat_uses_the_local_calendar_day_not_the_utc_day(team, monkeypatch):
    freeze(monkeypatch, datetime(2026, 5, 1, 0, 0, tzinfo=timezone.utc))
    source = meeting_row(team, datetime(2026, 4, 30, 23, 30, tzinfo=timezone.utc))      # 01:30 on 1 May in Berlin (CEST)
    assert parsed(repeat(team, team.owner, source.id, "Europe/Berlin").json()["starts_at"]) == datetime(2026, 5, 31, 23, 30, tzinfo=timezone.utc)      # 01:30 on 1 June


def test_repeat_refuses_a_meeting_that_has_not_started_or_when_another_is_coming(team, monkeypatch):
    freeze(monkeypatch, datetime(2026, 10, 4, 9, 0, tzinfo=timezone.utc))
    later = meeting_row(team, datetime(2026, 10, 6, 18, 0, tzinfo=timezone.utc))
    refused = repeat(team, team.owner, later.id)
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "meeting_not_started"
    done = meeting_row(team, datetime(2026, 10, 3, 18, 0, tzinfo=timezone.utc))
    clash = repeat(team, team.owner, done.id)                                          # `later` is still to come
    assert clash.status_code == 409 and clash.json()["detail"]["code"] == "meeting_exists"
    assert team.db.scalar(text("SELECT count(*) FROM club_meetings WHERE club_id = :c"), {"c": team.cid}) == 2


def test_the_source_inside_its_grace_does_not_block_its_own_repeat(team, monkeypatch):
    freeze(monkeypatch, datetime(2026, 10, 3, 19, 0, tzinfo=timezone.utc))
    source = meeting_row(team, datetime(2026, 10, 3, 18, 0, tzinfo=timezone.utc))      # started an hour ago, still on the page
    assert repeat(team, team.owner, source.id).status_code == 201


def test_repeat_is_for_moderators_with_a_valid_zone_and_a_real_meeting(team, monkeypatch):
    freeze(monkeypatch, datetime(2026, 10, 4, 9, 0, tzinfo=timezone.utc))
    source = meeting_row(team, datetime(2026, 10, 3, 18, 0, tzinfo=timezone.utc))
    assert repeat(team, team.m1, source.id).status_code == 403
    assert repeat(team, team.outsider, source.id).status_code == 404
    for bad in ("Mars/Olympus", "", "../../etc/passwd"):
        response = repeat(team, team.owner, source.id, bad)
        assert response.status_code == 422, bad
    team.as_(team.owner)
    assert team.client.post(f"/clubs/{team.cid}/meetings/{source.id}/repeat", json={}).status_code == 422
    assert repeat(team, team.owner, 999999).status_code == 404
    assert team.db.scalar(text("SELECT count(*) FROM club_meetings WHERE club_id = :c"), {"c": team.cid}) == 1


def test_a_bad_zone_says_invalid_tz(team, monkeypatch):
    freeze(monkeypatch, datetime(2026, 10, 4, 9, 0, tzinfo=timezone.utc))
    source = meeting_row(team, datetime(2026, 10, 3, 18, 0, tzinfo=timezone.utc))
    assert repeat(team, team.owner, source.id, "Mars/Olympus").json()["detail"]["code"] == "invalid_tz"


# --- 3. past meetings --------------------------------------------------------------------------------------------------------

def past(w, who, club_id=None, when_="past"):
    w.as_(who)
    return w.client.get(f"/clubs/{club_id or w.cid}/meetings", params={"when": when_} if when_ else {})


def test_past_meetings_on_a_paid_club_are_all_of_them_newest_first_and_leave_out_upcoming_and_in_grace(team):
    now = datetime.now(timezone.utc)
    for n in range(14):
        meeting_row(team, now - timedelta(days=10 + n))
    meeting_row(team, now - timedelta(hours=1))                                         # still inside its three hours
    meeting_row(team, now + timedelta(days=2))
    body = past(team, team.m1).json()
    starts = [parsed(m["starts_at"]) for m in body["items"]]
    assert len(starts) == 14 and starts == sorted(starts, reverse=True)                    # paid (the team has a co-organizer): every one
    assert all(s < now - timedelta(hours=3) for s in starts) and starts[0] > now - timedelta(days=11)
    assert {"id", "starts_at", "place", "link", "questions", "counts", "my_rsvp", "book_title"} <= set(body["items"][0])


def test_past_meetings_name_the_book_that_was_current_then(team):
    first, second = team.book("First Book"), team.book("Second Book")
    for book, (start, end) in ((first, (date(2026, 1, 1), date(2026, 1, 31))), (second, (date(2026, 2, 1), None))):
        team.as_(team.owner)
        assert team.client.post(f"/clubs/{team.cid}/books", json={"book_id": book.id, "status": "past", "starts_on": start.isoformat(),
                                                                  **({"ends_on": end.isoformat()} if end else {})}).status_code == 201
    in_first = meeting_row(team, datetime(2026, 1, 20, 19, 0, tzinfo=timezone.utc))
    in_second = meeting_row(team, datetime(2026, 3, 5, 19, 0, tzinfo=timezone.utc))
    before_any = meeting_row(team, datetime(2025, 6, 5, 19, 0, tzinfo=timezone.utc))
    titles = {m["id"]: m["book_title"] for m in past(team, team.m1).json()["items"]}
    assert titles == {in_first.id: first.title, in_second.id: second.title, before_any.id: None}


def test_past_meetings_need_when_past_and_members_only(team):
    assert past(team, team.m1, when_=None).status_code == 422
    assert past(team, team.m1, when_="upcoming").status_code == 422
    assert past(team, team.outsider).status_code == 404


def test_past_meetings_are_one_statement_however_many(team, app_modules):
    for n in range(8):
        meeting_row(team, datetime.now(timezone.utc) - timedelta(days=10 + n))
    first, _ = counting(team, app_modules, team.m1, f"/clubs/{team.cid}/meetings", params={"when": "past"})
    for n in range(8, 12):
        meeting_row(team, datetime.now(timezone.utc) - timedelta(days=10 + n))
    second, response = counting(team, app_modules, team.m1, f"/clubs/{team.cid}/meetings", params={"when": "past"})
    assert len(response.json()["items"]) == 12 and second == first and first <= 4      # the auth lookup, the membership check, the plan, the list


# --- 4. vote deadline --------------------------------------------------------------------------------------------------------

def set_deadline(w, who, value, club_id=None):
    w.as_(who)
    return w.client.patch(f"/clubs/{club_id or w.cid}", json={"vote_closes_at": value})


def expire(w):
    w.db.execute(text("UPDATE clubs SET vote_closes_at = now() - interval '1 minute' WHERE id = :c"), {"c": w.cid})
    w.db.commit()


def shelf(w):
    return w.db.execute(text("SELECT status, book_id, created_by FROM club_books WHERE club_id = :c ORDER BY id"), {"c": w.cid}).all()


def test_only_moderators_set_a_deadline_inside_the_next_sixty_days(team):
    soon = when(days=7)
    assert set_deadline(team, team.m1, soon).status_code == 403
    assert set_deadline(team, team.outsider, soon).status_code == 404
    for bad in (when(days=-1), when(days=61), "tomorrow", "2030-01-01T10:00:00"):
        assert set_deadline(team, team.owner, bad).status_code == 422, bad
    assert set_deadline(team, team.owner, when(days=-1)).json()["detail"]["code"] == "invalid_vote_deadline"
    assert set_deadline(team, team.admin, soon).status_code == 200
    assert parsed(team.client.get(f"/clubs/{team.cid}").json()["vote_closes_at"]) == parsed(soon)
    assert set_deadline(team, team.owner, None).status_code == 200
    assert team.client.get(f"/clubs/{team.cid}").json()["vote_closes_at"] is None


def test_a_deadline_in_the_past_closes_the_vote_on_the_next_view(team):
    book, other = team.book("Winner"), team.book("Runner Up")
    top = suggest(team, team.m1, book).json()
    low = suggest(team, team.m2, other).json()
    vote(team, team.owner, top["id"])
    vote(team, team.admin, top["id"])
    assert set_deadline(team, team.owner, when(days=1)).status_code == 200
    expire(team)
    body = team.client.get(f"/clubs/{team.cid}").json()
    assert body["vote_closes_at"] is None
    assert [(b["book_id"], b["status"]) for b in body["books"]] == [(book.id, "current")]
    assert shelf(team) == [("current", book.id, None)]                                  # nobody pressed the button
    left = team.client.get(f"/clubs/{team.cid}/suggestions").json()["items"]
    assert [s["id"] for s in left] == [low["id"]] and left[0]["votes"] == 0


def test_the_suggestions_list_also_closes_an_expired_vote(team):
    book = team.book("Winner")
    suggest(team, team.m1, book)
    set_deadline(team, team.owner, when(days=1))
    expire(team)
    team.as_(team.m2)
    assert team.client.get(f"/clubs/{team.cid}/suggestions").json()["items"] == []
    assert shelf(team) == [("current", book.id, None)]
    assert team.db.scalar(text("SELECT vote_closes_at FROM clubs WHERE id = :c"), {"c": team.cid}) is None


def test_an_expired_deadline_with_no_suggestions_is_just_cleared(team):
    set_deadline(team, team.owner, when(days=1))
    expire(team)
    assert team.client.get(f"/clubs/{team.cid}").status_code == 200
    assert shelf(team) == [] and team.db.scalar(text("SELECT vote_closes_at FROM clubs WHERE id = :c"), {"c": team.cid}) is None


def test_an_expired_deadline_with_a_full_shelf_is_cleared_and_adds_nothing(team, monkeypatch):
    from services import club_meetings
    monkeypatch.setattr(club_meetings, "MAX_BOOKS", 1)
    team.current_book(team.owner, team.cid, team.book("On The Shelf"))
    suggest(team, team.m1, team.book("No Room"))
    set_deadline(team, team.owner, when(days=1))
    expire(team)
    assert team.client.get(f"/clubs/{team.cid}").status_code == 200
    assert len(shelf(team)) == 1 and team.db.scalar(text("SELECT vote_closes_at FROM clubs WHERE id = :c"), {"c": team.cid}) is None


def test_a_future_deadline_closes_nothing(team):
    suggest(team, team.m1, team.book())
    set_deadline(team, team.owner, when(days=3))
    assert team.client.get(f"/clubs/{team.cid}").json()["books"] == []
    assert len(team.client.get(f"/clubs/{team.cid}/suggestions").json()["items"]) == 1


def test_two_viewers_at_once_close_the_vote_only_once(team, app_modules):
    for n in range(2):
        suggest(team, [team.m1, team.m2][n], team.book(f"Pick {n}"))
    set_deadline(team, team.owner, when(days=1))
    expire(team)
    from services import club_meetings
    Session = app_modules["database"].SessionLocal
    gate, errors = threading.Barrier(2), []

    def view():
        db = Session()
        try:
            gate.wait(5)
            club_meetings.close_if_due(db, team.cid)
        except Exception as exc:                                                       # noqa: BLE001
            errors.append(exc)
        finally:
            db.close()

    threads = [threading.Thread(target=view) for _ in range(2)]
    [t.start() for t in threads]
    [t.join(20) for t in threads]
    assert not errors
    team.db.expire_all()
    assert len(shelf(team)) == 1


# --- 5. read to --------------------------------------------------------------------------------------------------------------

def read_to(w, who):
    w.as_(who)
    return w.client.get(f"/clubs/{w.cid}").json()["next_meeting"]["read_to"]


def test_read_to_is_the_furthest_checkpoint_due_by_the_meeting(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    meeting = meeting_row(team, datetime.now(timezone.utc) + timedelta(days=10)).id
    today = date.today()
    checkpoint(team, team.owner, club_book, 100, (today + timedelta(days=3)).isoformat())
    checkpoint(team, team.owner, club_book, 200, (today + timedelta(days=10)).isoformat())
    checkpoint(team, team.owner, club_book, 300, (today + timedelta(days=30)).isoformat())
    assert meeting
    assert read_to(team, team.m1) == {"unit": "pages", "value": 200, "label": None}


def test_read_to_with_a_label_and_no_dates_uses_the_final_checkpoint(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    meeting_row(team, datetime.now(timezone.utc) + timedelta(days=4))
    team.as_(team.owner)
    for value, label in ((50, "Part one"), (150, "The end")):
        assert team.client.post(f"/clubs/{team.cid}/books/{club_book}/checkpoints", json={"unit": "pages", "value": value, "label": label}).status_code == 201
    assert read_to(team, team.m1) == {"unit": "pages", "value": 150, "label": "The end"}


def test_read_to_is_null_when_every_dated_checkpoint_is_after_the_meeting_or_there_is_none(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    meeting_row(team, datetime.now(timezone.utc) + timedelta(days=2))
    assert read_to(team, team.m1) is None                                               # no checkpoints
    checkpoint(team, team.owner, club_book, 100, (date.today() + timedelta(days=20)).isoformat())
    assert read_to(team, team.m1) is None                                               # dated, but all after the meeting


def test_read_to_is_null_without_a_current_book_and_strangers_never_get_it(team):
    meeting_row(team, datetime.now(timezone.utc) + timedelta(days=2))
    assert read_to(team, team.m1) is None
    club_book = team.current_book(team.owner, team.cid, team.book())
    checkpoint(team, team.owner, club_book, 100)
    assert read_to(team, team.m1)["value"] == 100
    team.as_(team.m1)
    assert "read_to" not in str(clubs_preview(team))


def clubs_preview(w):
    from services import club_meetings
    return club_meetings.next_meeting_preview(w.db, w.cid)


def test_read_to_adds_no_statement_to_the_club_page(team, app_modules):
    club_book = team.current_book(team.owner, team.cid, team.book())
    meeting_row(team, datetime.now(timezone.utc) + timedelta(days=4))
    counting(team, app_modules, team.m1, f"/clubs/{team.cid}")                         # the first look also records that the member opened the club
    before, _ = counting(team, app_modules, team.m1, f"/clubs/{team.cid}")
    checkpoint(team, team.owner, club_book, 100)
    after, response = counting(team, app_modules, team.m1, f"/clubs/{team.cid}")
    assert response.json()["next_meeting"]["read_to"]["value"] == 100 and after == before


# --- 6. the unread dot: new members and plan changes -------------------------------------------------------------------------

def seen_long_ago(w, club_id, user):
    w.db.execute(text("UPDATE club_members SET last_seen_at = :t WHERE club_id = :c AND user_id = :u"), {"t": NOW - timedelta(days=3), "c": club_id, "u": user.id})
    w.db.commit()


def seen_now(w, club_id, *users):
    """Everything made so far counts as seen (the club's books are aged back), as of five minutes ago: later changes are new."""
    w.db.execute(text("UPDATE club_books SET created_at = now() - interval '1 day' WHERE club_id = :c"), {"c": club_id})
    w.db.execute(text("UPDATE club_members SET joined_at = now() - interval '1 day' WHERE club_id = :c"), {"c": club_id})
    w.db.execute(text("UPDATE club_members SET last_seen_at = now() - interval '5 minutes' WHERE club_id = :c AND user_id = ANY(:u)"), {"c": club_id, "u": [u.id for u in users]})
    w.db.commit()


def flag(w, reader, club_id):
    w.as_(reader)
    return {i["id"]: i for i in w.client.get("/me/clubs").json()["items"]}[club_id]["has_new"]


def test_a_new_member_lights_the_dot_for_others_and_not_for_themselves(team):
    for who in (team.owner, team.m1):
        seen_long_ago(team, team.cid, who)
    newcomer = team.person("Newcomer")
    team.add_member(team.cid, newcomer)
    assert flag(team, team.owner, team.cid) is True and flag(team, team.m1, team.cid) is True
    assert flag(team, newcomer, team.cid) is False
    team.as_(team.m1)
    assert team.client.get(f"/clubs/{team.cid}").status_code == 200                   # opening the club clears it
    assert flag(team, team.m1, team.cid) is False and flag(team, team.owner, team.cid) is True


def test_a_checkpoint_by_someone_else_lights_the_dot_and_the_authors_own_does_not(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    seen_now(team, team.cid, team.owner, team.admin, team.m1)
    checkpoint(team, team.admin, club_book, 120, "2030-01-01")
    assert team.db.scalar(text("SELECT created_by FROM club_checkpoints WHERE club_book_id = :b"), {"b": club_book}) == team.admin.id
    assert flag(team, team.m1, team.cid) is True and flag(team, team.owner, team.cid) is True
    assert flag(team, team.admin, team.cid) is False
    team.as_(team.m1)
    team.client.get(f"/clubs/{team.cid}")
    assert flag(team, team.m1, team.cid) is False


def test_checkpoints_from_before_the_change_never_light_the_dot(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    team.db.execute(text("INSERT INTO club_checkpoints (club_book_id, unit, value, created_at, created_by) VALUES (:b, 'pages', 50, NULL, NULL)"), {"b": club_book})
    team.db.commit()
    seen_now(team, team.cid, team.m1)
    assert flag(team, team.m1, team.cid) is False


def test_the_dot_for_members_and_checkpoints_stays_one_statement_across_clubs(team, app_modules):
    ids = [team.club(team.owner, f"Extra {n}") for n in range(3)]
    for cid in ids:
        team.add_member(cid, team.m1)
    before, _ = counting(team, app_modules, team.m1, "/me/clubs")
    for cid in ids:
        team.add_member(cid, team.person())
        team.db.execute(text("UPDATE club_members SET last_seen_at = :t WHERE club_id = :c"), {"t": NOW - timedelta(days=3), "c": cid})
    team.db.commit()
    after, response = counting(team, app_modules, team.m1, "/me/clubs")
    assert after == before and all(i["has_new"] for i in response.json()["items"] if i["id"] in ids)


# --- 7. pin one post per club book -------------------------------------------------------------------------------------------

def pin(w, who, post_id, method="post", club_id=None):
    w.as_(who)
    return getattr(w.client, method)(f"/clubs/{club_id or w.cid}/posts/{post_id}/pin")


def feed(w, who, club_book_id):
    w.as_(who)
    return w.client.get(f"/clubs/{w.cid}/books/{club_book_id}/posts").json()


def test_pin_and_replace_and_unpin(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    first, second = post(team, team.m1, club_book, "first"), post(team, team.m2, club_book, "second")
    assert feed(team, team.m1, club_book)["pinned"] is None
    assert pin(team, team.owner, first).status_code in (200, 204)
    assert feed(team, team.m2, club_book)["pinned"]["id"] == first
    assert pin(team, team.admin, second).status_code in (200, 204)                      # replaces the first in the same transaction
    body = feed(team, team.m1, club_book)
    assert body["pinned"]["id"] == second and body["pinned"]["body"] == "second" and {i["id"] for i in body["items"]} == {first, second}
    assert team.db.scalar(text("SELECT count(*) FROM club_posts WHERE club_book_id = :b AND pinned_at IS NOT NULL"), {"b": club_book}) == 1
    assert pin(team, team.owner, second, "delete").status_code in (200, 204)
    assert feed(team, team.m1, club_book)["pinned"] is None
    assert pin(team, team.owner, second, "delete").status_code in (200, 204)           # unpinning twice changes nothing


def test_only_moderators_pin_and_outsiders_see_nothing(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    target = post(team, team.m1, club_book)
    assert pin(team, team.m1, target).status_code == 403 and pin(team, team.m2, target, "delete").status_code == 403
    assert pin(team, team.outsider, target).status_code == 404
    assert pin(team, team.owner, 999999).status_code == 404


def test_a_deleted_or_hidden_post_cannot_be_pinned(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    gone, hidden = post(team, team.m1, club_book), post(team, team.m1, club_book)
    team.as_(team.m1)
    assert team.client.delete(f"/clubs/{team.cid}/posts/{gone}").status_code == 204
    team.db.execute(text("UPDATE club_posts SET hidden_at = now() WHERE id = :p"), {"p": hidden})
    team.db.commit()
    assert pin(team, team.owner, gone).status_code in (404, 409)
    response = pin(team, team.owner, hidden)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "post_unavailable"


def test_a_pinned_post_the_reader_has_not_reached_is_a_locked_stub(team):
    book = team.book(pages=300)
    club_book = team.current_book(team.owner, team.cid, book)
    team.read(team.owner, book, pages=250)
    ahead = post(team, team.owner, club_book, "a spoiler from page 200", anchor=200)
    pin(team, team.owner, ahead)
    behind = feed(team, team.m1, club_book)["pinned"]                                  # m1 has not read anything
    assert behind["locked"] is True and behind["unlocks_at"] == {"unit": "pages", "value": 200} and "body" not in behind and "spoiler" not in str(behind)
    assert feed(team, team.owner, club_book)["pinned"]["body"] == "a spoiler from page 200"


def test_a_deleted_pin_comes_back_as_null_and_a_hidden_pin_as_the_hidden_stub(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    target = post(team, team.m1, club_book)
    pin(team, team.owner, target)
    team.db.execute(text("UPDATE club_posts SET hidden_at = now() WHERE id = :p"), {"p": target})
    team.db.commit()
    assert feed(team, team.m2, club_book)["pinned"] == {"id": target, "hidden": True}
    assert feed(team, team.owner, club_book)["pinned"]["id"] == target                 # moderators see it, as in the feed
    team.as_(team.m1)
    assert team.client.delete(f"/clubs/{team.cid}/posts/{target}").status_code == 204
    assert feed(team, team.m2, club_book)["pinned"] is None


def test_the_pin_is_on_the_first_page_only_and_the_post_stays_in_the_feed(team):
    club_book = team.current_book(team.owner, team.cid, team.book())
    ids = [post(team, team.m1, club_book, f"p{n}") for n in range(3)]
    pin(team, team.owner, ids[0])
    team.as_(team.m2)
    first = team.client.get(f"/clubs/{team.cid}/books/{club_book}/posts", params={"limit": 2}).json()
    assert first["pinned"]["id"] == ids[0]
    later = team.client.get(f"/clubs/{team.cid}/books/{club_book}/posts", params={"limit": 2, "before": first["next_before"]}).json()
    assert "pinned" not in later and ids[0] in [i["id"] for i in later["items"]]


# --- 8. club pulse -----------------------------------------------------------------------------------------------------------

def detail(w, who):
    w.as_(who)
    return w.client.get(f"/clubs/{w.cid}").json()


def test_the_pulse_is_for_organisers_only(team):
    assert "pulse" not in detail(team, team.m1) and "pulse" not in detail(team, team.m2)
    assert detail(team, team.owner)["pulse"] == detail(team, team.admin)["pulse"]
    assert set(detail(team, team.owner)["pulse"]) == {"answered", "members", "sharing", "sharing_reached_next"}


def test_the_pulse_counts_answers_sharers_and_those_who_reached_the_next_checkpoint(team):
    book = team.book(pages=300)
    club_book = team.current_book(team.owner, team.cid, book)
    assert detail(team, team.owner)["pulse"] == {"answered": 0, "members": 4, "sharing": 0, "sharing_reached_next": None}
    meeting = meeting_row(team, datetime.now(timezone.utc) + timedelta(days=4)).id
    for who, status in ((team.m1, "going"), (team.m2, "maybe")):
        team.as_(who)
        assert team.client.put(f"/clubs/{team.cid}/meetings/{meeting}/rsvp", json={"status": status}).status_code == 200
    checkpoint(team, team.owner, club_book, 100, "2030-01-01")
    for who in (team.m1, team.m2):
        team.as_(who)
        team.client.patch(f"/clubs/{team.cid}/me", json={"share_progress": True})
    team.read(team.m1, book, pages=150)
    team.read(team.m2, book, pages=20)
    team.read(team.admin, book, pages=250)                                              # reached it, but does not share
    assert detail(team, team.owner)["pulse"] == {"answered": 2, "members": 4, "sharing": 2, "sharing_reached_next": 1}


def test_the_pulse_never_returns_names_or_ids_and_costs_at_most_two_statements(team, app_modules):
    book = team.book()
    club_book = team.current_book(team.owner, team.cid, book)
    checkpoint(team, team.owner, club_book, 100)
    meeting_row(team, datetime.now(timezone.utc) + timedelta(days=4))
    members, as_member = counting(team, app_modules, team.m1, f"/clubs/{team.cid}")
    organiser, response = counting(team, app_modules, team.owner, f"/clubs/{team.cid}")
    assert organiser - members <= 2
    assert all(isinstance(v, (int, type(None))) for v in response.json()["pulse"].values())
    assert str(team.m1.id) not in str(response.json()["pulse"])
