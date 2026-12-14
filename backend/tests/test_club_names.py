"""T89: a name is required for clubs (409 name_required, or a display_name in the body), one validation rule, and a fallback name
(display name, then @handle, then Member N) with no email in any response."""
import pytest
from fastapi import HTTPException

from services.profile import validate_display_name
from test_clubs import world  # noqa: F401


def unnamed(world, handle=None):
    user = world.person(None)
    if handle:
        user.handle = handle
        world.db.commit()
    return user


# --- validation ---------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("value,expected", [("  Ada   Lovelace ", "Ada Lovelace"), ("Zoë O'Neil-Smith Jr.", "Zoë O'Neil-Smith Jr."), ("Мария", "Мария"),
                                            ("田中 太郎", "田中 太郎"), ("A" * 40, "A" * 40), ("Reader 7", "Reader 7"), ("", None), ("   ", None), (None, None)])
def test_valid_names_are_trimmed_and_collapsed(value, expected):
    assert validate_display_name(value) == expected


@pytest.mark.parametrize("value,code", [("A" * 41, "display_name_invalid"), ("@ada", "display_name_invalid"), ("a/b", "display_name_invalid"),
                                        ("see https://x.io", "display_name_invalid"), ("ada@x.io", "display_name_invalid"), ("Ada 🙂", "display_name_invalid"),
                                        (5, "display_name_invalid"), ("Admin", "display_name_reserved"), ("BOOKVANE", "display_name_reserved"),
                                        ("The Bookvane Team", "display_name_reserved"), ("Official-Support", "display_name_reserved"), ("mod", "display_name_reserved")])
def test_invalid_and_reserved_names_are_refused(value, code):
    with pytest.raises(HTTPException) as caught:
        validate_display_name(value)
    assert caught.value.detail == {"code": code}


def test_a_word_that_only_contains_a_reserved_word_is_fine():
    assert validate_display_name("Modesty Adminton") == "Modesty Adminton"


def test_the_profile_endpoint_uses_the_same_rule(world):
    user = unnamed(world)
    world.as_(user)
    assert world.client.patch("/me/profile", json={"display_name": "Bookvane Staff"}).status_code == 422
    ok = world.client.patch("/me/profile", json={"display_name": "  Sam   Reader "})
    assert ok.status_code == 200 and ok.json()["display_name"] == "Sam Reader"


# --- 409 name_required --------------------------------------------------------------------------------------------------------

def test_creating_a_club_needs_a_name_and_accepts_one_in_the_body(world):
    user = unnamed(world)
    world.as_(user)
    refused = world.client.post("/me/clubs", json={"name": "No Name Club"})
    assert refused.status_code == 409 and refused.json()["detail"] == {"code": "name_required"}
    assert world.client.post("/me/clubs", json={"name": "No Name Club", "display_name": "Bookvane"}).status_code == 422
    made = world.client.post("/me/clubs", json={"name": "Named Club", "display_name": " Pat  Lee "})
    assert made.status_code == 201
    world.db.refresh(user)
    assert user.display_name == "Pat Lee"


def test_joining_needs_a_name_and_the_failed_try_saves_nothing(world):
    owner = world.person("Owner One")
    club_id = world.club(owner)
    token = world.invite(owner, club_id)
    joiner = unnamed(world)
    refused = world.join(joiner, token)
    assert refused.status_code == 409 and refused.json()["detail"] == {"code": "name_required"}
    assert world.client.post("/me/clubs/join", json={"token": token, "display_name": "x@y.z"}).status_code == 422
    world.db.refresh(joiner)
    assert joiner.display_name is None
    from sqlalchemy import text
    assert world.db.scalar(text("SELECT count(*) FROM club_members WHERE club_id = :c"), {"c": club_id}) == 1
    joined = world.client.post("/me/clubs/join", json={"token": token, "display_name": "Jo Joiner"})
    assert joined.status_code == 200 and joined.json()["joined"] is True
    world.db.refresh(joiner)
    assert joiner.display_name == "Jo Joiner"


def test_a_reader_with_a_name_keeps_it_when_a_body_name_is_sent(world):
    owner = world.person("Owner Two")
    token = world.invite(owner, world.club(owner))
    joiner = world.person("Keeps Name")
    world.as_(joiner)
    assert world.client.post("/me/clubs/join", json={"token": token, "display_name": "Other Name"}).status_code == 200
    world.db.refresh(joiner)
    assert joiner.display_name == "Keeps Name"


def test_posting_and_replying_need_a_name(world):
    owner = world.person("Owner Three")
    club_id = world.club(owner)
    cbid = world.current_book(owner, club_id, world.book())
    ghost = unnamed(world)
    world.add_member(club_id, ghost)
    world.as_(owner)
    parent = world.client.post(f"/clubs/{club_id}/books/{cbid}/posts", json={"body": "First"}).json()
    world.as_(ghost)
    post = world.client.post(f"/clubs/{club_id}/books/{cbid}/posts", json={"body": "Hello"})
    assert post.status_code == 409 and post.json()["detail"] == {"code": "name_required"}
    reply = world.client.post(f"/clubs/{club_id}/posts/{parent['id']}/replies", json={"body": "Hi"})
    assert reply.status_code == 409 and reply.json()["detail"] == {"code": "name_required"}
    ghost.display_name = "Gus Ghost"
    world.db.commit()
    assert world.client.post(f"/clubs/{club_id}/books/{cbid}/posts", json={"body": "Hello"}).status_code == 201


# --- the fallback name --------------------------------------------------------------------------------------------------------

def test_legacy_members_show_name_then_handle_then_member_n_and_never_the_email(world):
    owner = world.person("Olive Owner")
    club_id = world.club(owner)
    cbid = world.current_book(owner, club_id, world.book())
    handled, plain_a, plain_b = unnamed(world, handle="handled-reader"), unnamed(world), unnamed(world)
    for member in (handled, plain_a, plain_b):
        world.add_member(club_id, member)
    world.as_(owner)
    listed = world.client.get(f"/clubs/{club_id}/members").json()["items"]
    names = {m["user_id"]: m["name"] for m in listed}
    names = {uid: names[str(uid)] for uid in (owner.id, handled.id, plain_a.id, plain_b.id)}
    assert names[owner.id] == "Olive Owner" and names[handled.id] == "@handled-reader"
    assert names[plain_a.id] != names[plain_b.id] and {names[plain_a.id], names[plain_b.id]} == {"Member 3", "Member 4"}
    assert all(m["initials"] for m in listed)
    # the same labels on posts and replies (legacy rows written before names were required)
    for member in (handled, plain_a):
        world.db.add(world.models.ClubPost(club_book_id=cbid, user_id=member.id, body=f"post by {member.id}"))
    world.db.commit()
    feed = world.client.get(f"/clubs/{club_id}/books/{cbid}/posts").json()
    by_body = {i["body"]: i["author"]["name"] for i in feed["items"]}
    assert by_body[f"post by {handled.id}"] == "@handled-reader" and by_body[f"post by {plain_a.id}"] == names[plain_a.id]
    blob = world.client.get(f"/clubs/{club_id}/members").text + world.client.get(f"/clubs/{club_id}/books/{cbid}/posts").text
    assert "club-fixture.org" not in blob
