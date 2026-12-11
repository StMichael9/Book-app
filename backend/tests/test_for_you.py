"""POST /me/taste (private onboarding taps) and GET /me/for-you (a row built from genres, authors and taps)."""
import datetime
import uuid

import pytest
from sqlalchemy import delete, event, func, select

NOW = datetime.date.today().year


@pytest.fixture()
def world(client, db_session, app_modules):
    from auth.dependencies import get_current_user
    from rate_limit import limiter
    models = app_modules["models"]
    limiter.reset()
    made = {"books": [], "authors": [], "tags": [], "users": []}

    class W:
        pass

    w = W()
    w.client, w.db, w.models = client, db_session, models

    def reader():
        user = models.User(email=f"fy-{uuid.uuid4().hex[:8]}@example.com", hashed_password="x")
        db_session.add(user)
        db_session.commit()
        made["users"].append(user.id)
        app_modules["main"].app.dependency_overrides[get_current_user] = lambda: user
        return user

    def tag(name=None):
        row = models.Tag(name=name or f"fytag {uuid.uuid4().hex[:6]}", type=models.TagType.genre)
        db_session.add(row)
        db_session.commit()
        made["tags"].append(row.id)
        return row

    def person(name=None):
        row = models.Author(name=name or f"Fy Person {uuid.uuid4().hex[:6]}", source_id=f"/authors/OL7{uuid.uuid4().int % 10**18:018d}A")
        db_session.add(row)
        db_session.commit()
        made["authors"].append(row.id)
        return row

    def book(title=None, year=NOW - 1, popularity=50, tags=(), authors=(), complete=True):
        item = models.Book(title=title or f"Fy Book {uuid.uuid4().hex[:6]}", description="d" if complete else None, page_count=250,
                           published_year=year, popularity=popularity, cover_image_url="https://covers.example/x.jpg",
                           source_id=f"/works/OL7{uuid.uuid4().int % 10**18:018d}W")
        item.authors = list(authors) or [person()]
        item.tags = list(tags)
        db_session.add(item)
        db_session.commit()
        made["books"].append(item.id)
        return item

    w.reader, w.tag, w.person, w.book = reader, tag, person, book
    yield w
    app_modules["main"].app.dependency_overrides.pop(get_current_user, None)
    db_session.rollback()
    db_session.execute(delete(models.User).where(models.User.id.in_(made["users"])))
    db_session.execute(delete(models.Book).where(models.Book.id.in_(made["books"])))
    db_session.execute(delete(models.Author).where(models.Author.id.in_(made["authors"])))
    db_session.execute(delete(models.Tag).where(models.Tag.id.in_(made["tags"])))
    db_session.commit()


def taste(world, ids):
    return world.client.post("/me/taste", json={"book_ids": ids})


def row(world, **params):
    r = world.client.get("/me/for-you", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def prefer(world, user, tag):
    world.db.add(world.models.UserPreference(user_id=user.id, tag_id=tag.id))
    world.db.commit()


# --- POST /me/taste ----------------------------------------------------------------------------------------------

def test_taps_are_saved_and_saving_again_is_idempotent(world):
    world.reader()
    a, b, c = world.book(), world.book(), world.book()
    assert taste(world, [a.id, b.id]).json() == {"saved": 2, "total": 2}
    assert taste(world, [a.id, b.id]).json() == {"saved": 0, "total": 2}            # adds, never replaces
    assert taste(world, [b.id, c.id, c.id]).json() == {"saved": 1, "total": 3}


def test_an_unknown_book_is_a_422_and_saves_nothing(world):
    user = world.reader()
    a = world.book()
    r = taste(world, [a.id, 2_000_000_000])
    assert r.status_code == 422 and r.json()["detail"]["code"] == "unknown_book"
    assert world.db.scalar(select(func.count()).select_from(world.models.UserTaste).where(world.models.UserTaste.user_id == user.id)) == 0


@pytest.mark.parametrize("ids", [[], list(range(1, 52))])
def test_at_most_fifty_ids_and_at_least_one(world, ids):
    world.reader()
    assert taste(world, ids).status_code == 422


def test_taps_are_never_a_shelf_entry(world):
    user = world.reader()
    a = world.book()
    taste(world, [a.id])
    assert world.db.scalar(select(func.count()).select_from(world.models.UserBook).where(world.models.UserBook.user_id == user.id)) == 0


def test_deleting_the_account_removes_the_taps(world):
    from services import account
    user = world.reader()
    a = world.book()
    taste(world, [a.id])
    account.delete_account(world.db, user)
    assert world.db.scalar(select(func.count()).select_from(world.models.UserTaste).where(world.models.UserTaste.user_id == user.id)) == 0


# --- GET /me/for-you ---------------------------------------------------------------------------------------------

def test_a_reader_with_no_signal_gets_popular_books_and_no_preferences(world):
    world.reader()
    world.book(popularity=900_000)
    result = row(world)
    assert result["has_preferences"] is False and result["items"]
    assert {i["reason"]["kind"] for i in result["items"]} == {"popular"}


def test_chosen_genres_give_books_in_them_with_a_genre_reason(world):
    user = world.reader()
    fantasy, other = world.tag("fytag fantasy"), world.tag()
    mine = world.book(tags=[fantasy], popularity=800_000)
    world.book(tags=[other], popularity=900_000)
    prefer(world, user, fantasy)
    result = row(world)
    assert result["has_preferences"] is True
    first = result["items"][0]
    assert first["book"]["id"] == mine.id and first["reason"] == {"kind": "genre", "tag": {"key": "fytag fantasy", "label": "fytag fantasy"},
                                                                  "author": None}
    assert {"id", "title", "authors", "cover_url", "published_year", "page_count"} == set(first["book"])


def test_more_by_an_author_the_reader_shelved(world):
    user = world.reader()
    loved = world.person("Rebecca Fyyarros")
    shelved = world.book(authors=[loved], popularity=10)
    more = world.book(authors=[loved], popularity=700_000)
    world.db.add(world.models.UserBook(user_id=user.id, book_id=shelved.id, status=world.models.UserBookStatus.finished
                                       if hasattr(world.models.UserBookStatus, "finished") else None))
    world.db.commit()
    item = next(i for i in row(world)["items"] if i["book"]["id"] == more.id)
    assert item["reason"]["kind"] == "author" and item["reason"]["author"] == {"id": loved.id, "name": "Rebecca Fyyarros"}


def test_a_tapped_book_leads_to_books_in_its_genre_and_to_its_author(world):
    world.reader()
    mystery = world.tag("fytag mystery")
    tapped = world.book(tags=[mystery], popularity=5)
    same_genre = world.book(tags=[mystery], popularity=600_000)
    taste(world, [tapped.id])
    result = row(world)
    assert result["has_preferences"] is True
    kinds = {i["book"]["id"]: i["reason"]["kind"] for i in result["items"]}
    assert kinds[same_genre.id] == "taste" and tapped.id not in kinds


def test_books_already_in_the_library_derivatives_and_poorer_copies_are_left_out(world):
    user = world.reader()
    genre = world.tag()
    prefer(world, user, genre)
    owned = world.book(tags=[genre], popularity=900_000)
    world.db.add(world.models.UserBook(user_id=user.id, book_id=owned.id))
    world.db.commit()
    derivative = world.book(title="Summary of Something Fy", tags=[genre], popularity=800_000)
    writer = world.person()
    best = world.book(title="Fy Twin", tags=[genre], authors=[writer], popularity=700_000)
    poorer = world.book(title="Fy Twin", tags=[genre], authors=[writer], popularity=1)
    ids = [i["book"]["id"] for i in row(world)["items"]]
    assert best.id in ids and not ({owned.id, derivative.id, poorer.id} & set(ids))


def test_the_row_leans_modern_five_to_one_and_respects_the_limit(world):
    user = world.reader()
    genre = world.tag()
    prefer(world, user, genre)
    modern = [world.book(tags=[genre], year=NOW - 1, popularity=500_000 - n) for n in range(10)]
    classic = [world.book(tags=[genre], year=1950, popularity=900_000 - n) for n in range(3)]
    ids = [i["book"]["id"] for i in row(world, limit=12)["items"]]
    assert len(ids) == 12
    assert [i in {b.id for b in classic} for i in ids][5] is True        # the sixth is the first classic
    assert sum(1 for i in ids[:5] if i in {b.id for b in modern}) == 5


def test_the_limit_is_validated_and_the_row_needs_a_signed_in_reader(world, app_modules):
    world.reader()
    assert world.client.get("/me/for-you", params={"limit": 0}).status_code == 422
    assert world.client.get("/me/for-you", params={"limit": 41}).status_code == 422
    from auth.dependencies import get_current_user
    app_modules["main"].app.dependency_overrides.pop(get_current_user, None)
    assert world.client.get("/me/for-you").status_code in (401, 403)


def test_the_row_is_read_in_at_most_two_statements(world, app_modules):
    user = world.reader()
    genre = world.tag()
    prefer(world, user, genre)
    for n in range(8):
        world.book(tags=[genre], popularity=400_000 - n)
    row(world)                       # the first call may read the classics cutoff once; it is cached after that
    statements = []
    engine = app_modules["database"].engine

    def count(_connection, _cursor, statement, _parameters, _context, _many):
        statements.append(statement)

    for target in {engine, app_modules["database"].read_engine}:
        event.listen(target, "before_cursor_execute", count)
    try:
        row(world)
    finally:
        for target in {engine, app_modules["database"].read_engine}:
            event.remove(target, "before_cursor_execute", count)
    assert len([s for s in statements if "user_taste" in s or "FROM books" in s or "pool" in s]) <= 2, statements


def test_preferences_can_be_saved_with_put_and_post_and_change_the_row(world):
    world.reader()
    one, two = world.tag("fytag one"), world.tag("fytag two")
    book_one, book_two = world.book(tags=[one], popularity=700_000), world.book(tags=[two], popularity=600_000)
    assert world.client.put("/me/preferences", json={"tag_ids": [one.id]}).status_code == 200
    assert row(world)["items"][0]["book"]["id"] == book_one.id
    assert world.client.post("/me/preferences", json={"tag_ids": [two.id]}).status_code == 200      # replaces, not adds
    assert row(world)["items"][0]["book"]["id"] == book_two.id
    assert [p["tag_id"] for p in world.client.get("/me/preferences").json()] == [two.id]


def test_a_two_genre_reader_with_no_shelf_and_no_taps_gets_a_full_row_from_those_genres(world):
    """T87: the first Home reads this row for a reader who only answered onboarding."""
    user = world.reader()
    fantasy, young, other = world.tag("fytag fantasy"), world.tag("fytag young adult"), world.tag()
    mine = [world.book(tags=[fantasy if n % 2 else young], year=NOW - 1 - (n % 3), popularity=700_000 - n) for n in range(24)]
    world.book(tags=[other], popularity=999_999)
    prefer(world, user, fantasy)
    prefer(world, user, young)
    result = row(world, limit=20)
    assert result["has_preferences"] is True and len(result["items"]) == 20
    assert {i["book"]["id"] for i in result["items"]} <= {b.id for b in mine}
    assert {i["reason"]["kind"] for i in result["items"]} == {"genre"}
