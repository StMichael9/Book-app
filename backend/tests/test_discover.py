"""GET /discover: personal shelves from a reader's taste, shared shelves for guests, one cache, no repeats."""
import datetime

import pytest
from sqlalchemy import event

from test_for_you import world, NOW  # noqa: F401
from test_taste import shelve


@pytest.fixture(autouse=True)
def fresh_cache():
    from services import catalogue_cache
    catalogue_cache.clear()
    yield
    catalogue_cache.clear()


@pytest.fixture(autouse=True)
def drop_optional_login(app_modules):
    yield
    from auth.dependencies import get_current_user_optional
    app_modules["main"].app.dependency_overrides.pop(get_current_user_optional, None)


def shelves(world, **params):
    r = world.client.get("/discover", params=params)
    assert r.status_code == 200, r.text
    return r


def keyed(response):
    return {s["key"]: s for s in response.json()["shelves"]}


def prefer(world, user, *tags):
    for tag in tags:
        world.db.add(world.models.UserPreference(user_id=user.id, tag_id=tag.id))
    world.db.commit()


def fill(world, tag, n, prefix, popularity=600_000, **kwargs):
    return [world.book(title=f"{prefix} {i}", tags=[tag], popularity=popularity - i, **kwargs) for i in range(n)]


def login(world, app_modules):
    from auth.dependencies import get_current_user_optional
    user = world.reader()
    app_modules["main"].app.dependency_overrides[get_current_user_optional] = lambda: user
    return user


def guest(world, app_modules):
    from auth.dependencies import get_current_user, get_current_user_optional
    for dep in (get_current_user, get_current_user_optional):
        app_modules["main"].app.dependency_overrides.pop(dep, None)


def test_two_readers_get_shelves_in_their_own_genres(world, app_modules):
    fantasy, ya, crime, history = world.tag("t88 fantasy"), world.tag("t88 ya"), world.tag("t88 crime"), world.tag("t88 history")
    mine = fill(world, fantasy, 14, "Dragon") + fill(world, ya, 6, "Teen", 500_000)
    theirs = fill(world, crime, 14, "Murder") + fill(world, history, 6, "Empire", 500_000)
    one = login(world, app_modules)
    prefer(world, one, fantasy, ya)
    a = shelves(world).json()
    two = login(world, app_modules)
    prefer(world, two, crime, history)
    b = shelves(world).json()
    assert a["personal"] is True and b["personal"] is True
    assert [s["key"] for s in a["shelves"]][0] == "for_you"
    ids = lambda r, key: [i["id"] for s in r["shelves"] if s["key"] == key for i in s["items"]]
    assert set(ids(a, "for_you")) & {x.id for x in mine}
    assert not set(ids(a, "for_you")) & {x.id for x in theirs}
    assert not set(ids(b, "for_you")) & {x.id for x in mine}
    labels = lambda r: {s["ref"]["tag"]["key"] for s in r["shelves"] if s["key"] == "genre"}
    assert labels(a) <= {"t88 fantasy", "t88 ya"} and labels(b) <= {"t88 crime", "t88 history"} and labels(a) and labels(b)


def test_a_settings_genre_change_shows_on_the_next_call(world, app_modules):
    user = login(world, app_modules)
    fantasy, crime = world.tag("t88 fantasy"), world.tag("t88 crime")
    fill(world, fantasy, 20, "Dragon")
    crime_books = fill(world, crime, 20, "Murder")
    prefer(world, user, fantasy)
    first = keyed(shelves(world))
    assert first["genre"]["ref"]["tag"]["key"] == "t88 fantasy"
    assert world.client.put("/me/preferences", json={"tag_ids": [crime.id]}).status_code == 200
    second = keyed(shelves(world))
    assert second["genre"]["ref"]["tag"]["key"] == "t88 crime"
    assert {i["id"] for i in second["for_you"]["items"]} & {b.id for b in crime_books}


def test_the_order_is_steady_within_a_day_and_moves_the_next_day(world, app_modules, monkeypatch):
    from services import discover
    user = login(world, app_modules)
    genre = world.tag("t88 steady")
    fill(world, genre, 30, "Same", popularity=400_000 - 0)   # near-equal popularity: the jitter decides
    for b in world.db.query(world.models.Book).filter(world.models.Book.title.like("Same %")):
        b.popularity = 400_000
    world.db.commit()
    prefer(world, user, genre)
    today = discover.today()
    first = [i["id"] for i in keyed(shelves(world))["for_you"]["items"]]
    assert first == [i["id"] for i in keyed(shelves(world))["for_you"]["items"]]
    monkeypatch.setattr(discover, "today", lambda: today + datetime.timedelta(days=1))
    assert [i["id"] for i in keyed(shelves(world))["for_you"]["items"]] != first


def test_no_book_repeats_across_shelves_and_cards_carry_reasons_not_counts(world, app_modules):
    user = login(world, app_modules)
    genre, other = world.tag("t88 one"), world.tag("t88 two")
    writer = world.person("T88 Writer")
    fill(world, genre, 20, "Alpha")
    fill(world, other, 10, "Beta", 300_000)
    for i in range(8):
        world.book(title=f"Own {i}", tags=[genre], authors=[writer], popularity=200_000 - i, year=NOW - 1)
    for i in range(14):
        world.book(title=f"Twin {i}", tags=[genre, other], popularity=250_000 - i, year=NOW - 1)
    prefer(world, user, genre, other)
    shelve(world, user, world.book(tags=[genre, other], authors=[writer], popularity=1), state="finished", reaction="loved")
    response = shelves(world).json()
    seen = [i["id"] for s in response["shelves"] for i in s["items"]]
    assert len(seen) == len(set(seen)) and seen
    for s in response["shelves"]:
        for item in s["items"]:
            assert item["reason"]["kind"] in {"genre", "author", "like", "popular"}
            assert not ({"owned_count", "want_count", "description"} & set(item))
            assert {"id", "title", "authors", "cover_image_url", "tags"} <= set(item)
    assert any(s["key"] == "more_by" and s["ref"]["author"]["id"] == writer.id for s in response["shelves"]), [(s["key"], len(s["items"])) for s in response["shelves"]]
    assert any(s["key"] == "because_finished" for s in response["shelves"])


def test_the_guest_response_is_shared_cacheable_and_has_no_counts_or_reasons(world, app_modules):
    login(world, app_modules)
    genre = world.tag("t88 guest")
    fill(world, genre, 6, "Popular")
    fill(world, genre, 3, "Newer", year=NOW)
    fill(world, genre, 3, "Old", year=1950, popularity=900_000)
    guest(world, app_modules)
    one, two = shelves(world), shelves(world)
    assert one.json() == two.json() and one.json()["personal"] is False
    assert one.headers["cache-control"] == "public, max-age=300"
    assert [s["key"] for s in one.json()["shelves"]][0] == "widely_read"
    for s in one.json()["shelves"]:
        for item in s["items"]:
            assert not ({"owned_count", "want_count", "description", "reason"} & set(item))


def test_a_reader_with_no_signal_gets_popular_first_then_the_guest_shelves(world, app_modules):
    login(world, app_modules)
    fill(world, world.tag("t88 none"), 5, "Anybody")
    r = shelves(world)
    body = r.json()
    assert r.headers["cache-control"] == "private, no-store" and body["personal"] is False
    assert body["shelves"][0]["key"] == "for_you" and {i["reason"]["kind"] for i in body["shelves"][0]["items"]} == {"popular"}


def test_a_shelf_query_works_in_books(world, app_modules):
    user = login(world, app_modules)
    genre = world.tag("t88 round")
    books = fill(world, genre, 8, "Round")
    prefer(world, user, genre)
    for shelf in shelves(world).json()["shelves"]:
        params = {k: v for k, v in shelf["query"].items()}
        if "tag" in params:
            params["tag"] = [params["tag"]]
        r = world.client.get("/books", params={**params, "size": 100})
        assert r.status_code == 200, (shelf["key"], r.text)
        if shelf["key"] == "genre":
            assert {i["id"] for i in shelf["items"]} <= {i["id"] for i in r.json()["items"]}


def test_statement_counts(world, app_modules):
    user = login(world, app_modules)
    genre = world.tag("t88 count")
    fill(world, genre, 8, "Counted")
    prefer(world, user, genre)
    shelves(world)                      # warms the classics cutoff
    from services import catalogue_cache
    catalogue_cache.drop_prefix(("discover",))
    engine = app_modules["database"].engine
    seen = []
    listener = lambda *a: seen.append(a[2])
    targets = {engine, app_modules["database"].read_engine}
    for t in targets:
        event.listen(t, "before_cursor_execute", listener)
    try:
        shelves(world)                                     # a miss: the profile is still cached
        miss = len(seen)
        seen.clear()
        shelves(world)                                     # a hit: only the version
        hit = len(seen)
    finally:
        for t in targets:
            event.remove(t, "before_cursor_execute", listener)
    assert hit == 1 and miss <= 3, (hit, miss)


def test_reader_says_whether_the_answer_was_made_for_a_signed_in_account(world, app_modules):
    # A signed-in reader with no signal gets personal:false shelves but reader:true, so the page never asks twice for them;
    # an expired token reads as no account and comes back reader:false, which is what the page re-asks on.
    login(world, app_modules)
    fill(world, world.tag("t88 reader flag"), 6, "Flag")
    signed_in = shelves(world).json()
    assert signed_in["reader"] is True and signed_in["personal"] is False
    guest(world, app_modules)
    assert shelves(world).json()["reader"] is False
