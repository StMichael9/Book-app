"""T92: the genre tab row, tags_match, a balanced For you, English titles first."""
import pytest
from sqlalchemy import select

from test_discover import fill, keyed, login, prefer, shelves  # noqa: F401  (fixtures: fresh_cache, drop_optional_login)
from test_discover import drop_optional_login, fresh_cache  # noqa: F401
from test_for_you import NOW, world  # noqa: F401
from test_taste import shelve


# --- 4. English titles first -----------------------------------------------------------------------------------------------

def titled(title, alias=None):
    from models import Book, BookTitleAlias   # imported late: importing models first would bind the app database before the fixtures pick the test one
    return Book(id=1, title=title, title_aliases=[BookTitleAlias(title=alias, language="eng", source="openlibrary_edition")] if alias else [])


@pytest.mark.parametrize("title,alias,shown,under", [
    ("Анна Каренина", "Anna Karenina", "Anna Karenina", "Анна Каренина"),
    ("Der alte Mann und das Meer", "The Old Man and the Sea", "The Old Man and the Sea", "Der alte Mann und das Meer"),
    ("Great Gatsby", "The Great Gatsby", "Great Gatsby", None),
    ("Le Petit Prince", "The Little Prince", "The Little Prince", "Le Petit Prince"),
    ("Hunger Games", "The Hunger Games (Hunger Games, #1)", "Hunger Games", None),
    ("Dune", None, "Dune", None),
])
def test_the_english_title_leads_when_the_books_own_title_is_not_english(title, alias, shown, under, app_modules):
    from schemas import BookCardSchema, BookSchema
    for schema in (BookSchema, BookCardSchema):
        data = schema.model_validate(titled(title, alias)).model_dump()
        assert (data["display_title"], data["original_title"]) == (shown, under)


# --- 2. tags_match ---------------------------------------------------------------------------------------------------------

def get_tag(world, name):
    models = world.models
    row = world.db.scalar(select(models.Tag).where(models.Tag.name == name, models.Tag.type == models.TagType.genre))
    if row is None:
        row = models.Tag(name=name, type=models.TagType.genre)
        world.db.add(row)
        world.db.commit()
    return row


def test_any_takes_books_in_either_genre_and_all_needs_both(world, app_modules):
    a, b = world.tag("t92 a"), world.tag("t92 b")
    only_a, only_b, both = world.book(tags=[a]), world.book(tags=[b]), world.book(tags=[a, b])
    world.book(tags=[world.tag("t92 c")])
    ids = lambda **p: {i["id"] for i in world.client.get("/books", params={"tag": ["t92 a", "t92 b"], "size": 50, **p}).json()["items"]}
    assert ids() == {both.id}
    assert ids(tags_match="all") == {both.id}
    assert ids(tags_match="any") == {only_a.id, only_b.id, both.id}
    page = world.client.get("/books", params={"tag": ["t92 a", "t92 b"], "tags_match": "any", "size": 2}).json()
    assert page["total"] == 3 and len(page["items"]) == 2
    assert world.client.get("/books", params={"tags_match": "some"}).status_code == 422


def test_the_history_special_case_holds_under_any(world):
    history, fiction = get_tag(world, "history"), get_tag(world, "historical_fiction")
    a = world.tag("t92 other")
    one, two = world.book(tags=[history]), world.book(tags=[fiction])
    three = world.book(tags=[a])
    got = {i["id"] for i in world.client.get("/books", params={"tag": ["history", "t92 other"], "tags_match": "any", "size": 50}).json()["items"]}
    assert {one.id, two.id, three.id} <= got


# --- 1. genres for the tab row ---------------------------------------------------------------------------------------------

def test_a_guest_gets_the_most_popular_genres_and_a_reader_gets_their_own_first(world, app_modules):
    from auth.dependencies import get_current_user, get_current_user_optional
    keys = ["fantasy", "history", "classics", "drama", "art_music", "childrens"]
    tags = {k: get_tag(world, k) for k in keys}
    for n, key in enumerate(keys):                                     # fantasy has the most books, childrens the fewest
        fill(world, tags[key], 6 - n, f"T92 {key}", 400_000)
    user = login(world, app_modules)
    prefer(world, user, tags["childrens"])
    mine = shelves(world).json()["genres"]
    assert mine[0]["key"] == "childrens" and mine[0]["label"]
    assert len(mine) == 5 and len({g["key"] for g in mine}) == 5
    for dep in (get_current_user, get_current_user_optional):
        app_modules["main"].app.dependency_overrides.pop(dep, None)
    popular = shelves(world).json()["genres"]
    assert 1 <= len(popular) <= 5 and all({"key", "label"} == set(g) for g in popular)
    assert [g["key"] for g in popular][:3] == ["fantasy", "history", "classics"]


# --- 3. a balanced For you -------------------------------------------------------------------------------------------------

def setup_one_finished_book_and_three_genres(world, app_modules):
    user = login(world, app_modules)
    g1, g2, g3, g4, g5 = (world.tag(f"t92 g{i}") for i in range(1, 6))
    finished = world.book(tags=[g1, g2], popularity=1)
    shelve(world, user, finished, state="finished", reaction="loved")
    likes = [world.book(title=f"Twin {i}", tags=[g1, g2], popularity=900_000 - i) for i in range(20)]
    near = world.book(title="Regency", tags=[g1], popularity=950_000)         # one shared tag only: not a "like"
    for g in (g3, g4, g5):
        fill(world, g, 8, f"Genre {g.name}", 500_000)
    prefer(world, user, g3, g4, g5)
    return user, likes, near


def test_one_liked_book_cannot_fill_the_row(world, app_modules):
    setup_one_finished_book_and_three_genres(world, app_modules)
    items = keyed(shelves(world))["for_you"]["items"]
    assert len(items) == 12
    assert sum(1 for i in items if i["reason"]["kind"] == "like") <= 3
    assert len({i["reason"]["kind"] for i in items[:6]}) >= 2
    row = world.client.get("/me/for-you", params={"limit": 12}).json()["items"]
    assert len(row) == 12 and sum(1 for i in row if i["reason"]["kind"] == "taste") <= 3 + 4   # taste: like or unchosen-tag reasons
    assert sum(1 for i in items if i["reason"].get("ref") == items[0]["reason"].get("ref")) <= 4


def test_a_weak_overlap_is_not_a_like(world, app_modules):
    user, likes, near = setup_one_finished_book_and_three_genres(world, app_modules)
    every = [i for s in shelves(world).json()["shelves"] for i in s["items"]]
    weak = [i for i in every if i["id"] == near.id]
    assert all(i["reason"]["kind"] != "like" for i in weak)
    assert any(i["reason"]["kind"] == "like" for i in every)


def test_the_balanced_order_is_the_same_all_day(world, app_modules):
    setup_one_finished_book_and_three_genres(world, app_modules)
    first = [i["id"] for i in keyed(shelves(world))["for_you"]["items"]]
    from services import catalogue_cache
    catalogue_cache.drop_prefix(("discover",))
    assert first == [i["id"] for i in keyed(shelves(world))["for_you"]["items"]]


def test_a_big_unpopular_genre_loses_to_a_smaller_popular_one(world, app_modules, monkeypatch):
    from services import discover
    from auth.dependencies import get_current_user, get_current_user_optional
    big, small = get_tag(world, "politics_society"), get_tag(world, "fantasy")
    fill(world, big, 12, "T92 big", 100)                    # many books nobody reads
    fill(world, small, 4, "T92 small", 900_000)            # few books everybody reads
    monkeypatch.setattr(discover, "POPULAR_POOL", 6)
    login(world, app_modules)
    for dep in (get_current_user, get_current_user_optional):
        app_modules["main"].app.dependency_overrides.pop(dep, None)
    keys = [g["key"] for g in shelves(world).json()["genres"]]
    assert keys.index("fantasy") < keys.index("politics_society")


def test_overflow_never_refills_the_row_with_likes(world, app_modules):
    user = login(world, app_modules)
    g1, g2 = world.tag("t92 classics"), world.tag("t92 coming")
    shelve(world, user, world.book(tags=[g1, g2], popularity=1), state="finished", reaction="loved")
    for i in range(30):
        world.book(title=f"Twin {i}", tags=[g1, g2], popularity=900_000 - i)    # every one is a "like" and also in both chosen genres
    fill(world, g1, 10, "Only one", 300_000)
    fill(world, g2, 10, "Only two", 290_000)
    prefer(world, user, g1, g2)
    items = keyed(shelves(world))["for_you"]["items"]
    assert len(items) == 12
    assert sum(1 for i in items if i["reason"]["kind"] == "like") <= 3
    row = world.client.get("/me/for-you", params={"limit": 12}).json()["items"]
    assert len(row) == 12 and sum(1 for i in row if i["reason"]["kind"] == "taste") <= 3
