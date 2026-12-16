"""Club extras (pricing build, steps 8-9; approved by Michael, 16 Dec): the club export (free, owner only, names never emails), past meetings
(paid clubs only; past books stay free), and Patron ideas ("What gets built next": Patrons only, Michael's order, upvote and take back)."""
import csv
import io
import zipfile
from datetime import datetime, timedelta, timezone

from sqlalchemy import text

from test_clubs import world  # noqa: F401


def _meeting(world, club_id, days):
    world.db.add(world.models.ClubMeeting(club_id=club_id, starts_at=datetime.now(timezone.utc) + timedelta(days=days), place="The library"))
    world.db.commit()


def test_the_owner_exports_four_csv_files_with_names_and_never_emails(world):
    owner, ann = world.person("Rae"), world.person("Ann")
    club_id = world.club(owner, "Tuesday Readers")
    world.add_member(club_id, ann)
    _meeting(world, club_id, -10)
    world.as_(owner)
    summary = world.client.get(f"/clubs/{club_id}/export/summary").json()
    assert summary == {"members": 2, "books": 0, "meetings": 1, "posts": 0}
    response = world.client.get(f"/clubs/{club_id}/export")
    assert response.status_code == 200 and response.headers["content-type"] == "application/zip"
    assert response.headers["content-disposition"].startswith('attachment; filename="tuesday-readers-')
    archive = zipfile.ZipFile(io.BytesIO(response.content))
    assert sorted(archive.namelist()) == ["books.csv", "meetings.csv", "members.csv", "posts.csv"]
    members = list(csv.reader(io.StringIO(archive.read("members.csv").decode("utf-8-sig"))))
    assert members[0] == ["name", "role", "joined"] and {row[0] for row in members[1:]} == {"Rae", "Ann"} and members[1][1] == "Owner"
    everything = b"".join(archive.read(name) for name in archive.namelist()).decode("utf-8-sig")
    assert all(person.email not in everything for person in (owner, ann))
    world.as_(ann)
    assert world.client.get(f"/clubs/{club_id}/export").status_code == 403
    assert world.client.get(f"/clubs/{club_id}/export/summary").json()["detail"]["code"] == "owner_only"


def test_past_meetings_are_for_paid_clubs_and_the_record_comes_back_when_the_club_pays(world):
    owner = world.person()
    club_id = world.club(owner)
    for days in (-30, -20, -10, 5):
        _meeting(world, club_id, days)
    world.as_(owner)
    free = world.client.get(f"/clubs/{club_id}/meetings?when=past").json()
    assert free == {"plan": "free", "items": []} and world.client.get(f"/clubs/{club_id}").json()["past_meetings"] is None
    world.paid(club_id)
    paid = world.client.get(f"/clubs/{club_id}/meetings?when=past").json()
    assert paid["plan"] == "plus" and len(paid["items"]) == 3
    assert paid["items"][0]["starts_at"] > paid["items"][-1]["starts_at"]                         # newest first
    assert world.client.get(f"/clubs/{club_id}").json()["past_meetings"] == 3


def test_patron_ideas_are_for_patrons_in_michaels_order_and_a_second_tap_takes_the_vote_back(world):
    reader, patron = world.person(), world.person()
    world.db.execute(text("DELETE FROM patron_votes"))
    world.db.execute(text("DELETE FROM patron_ideas"))
    for position, title in ((2, "Second idea"), (1, "First idea"), (3, "Retired idea")):
        world.db.add(world.models.PatronIdea(title=title, position=position, active=title != "Retired idea"))
    world.db.add(world.models.Entitlement(user_id=patron.id, kind="patron", stripe_subscription_id="sub_patron_ideas", status="active"))
    world.db.commit()
    world.as_(reader)
    assert world.client.get("/patron/ideas").json()["detail"]["code"] == "not_patron"
    world.as_(patron)
    ideas = world.client.get("/patron/ideas").json()["ideas"]
    assert [idea["title"] for idea in ideas] == ["First idea", "Second idea"] and all(idea["votes"] == 0 for idea in ideas)
    second = ideas[1]["id"]
    assert world.client.post(f"/patron/ideas/{second}/vote").json() == {"id": second, "votes": 1, "mine": True}
    ideas = world.client.get("/patron/ideas").json()["ideas"]
    assert [idea["title"] for idea in ideas] == ["First idea", "Second idea"] and ideas[1]["mine"] is True   # never re-sorted by votes
    assert world.client.post(f"/patron/ideas/{second}/vote").json() == {"id": second, "votes": 0, "mine": False}
    world.as_(reader)
    assert world.client.post(f"/patron/ideas/{second}/vote").status_code == 403
    world.db.execute(text("DELETE FROM patron_ideas"))
    world.db.commit()
