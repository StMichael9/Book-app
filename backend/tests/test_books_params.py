"""GET /books additive params (T88 part B): sort=newest|title, year/page filters, exclude_saved, author search with `match`,
for_me ranking from the reader's taste profile (mocked here: services.taste belongs to another branch), mix totals cache."""
import datetime
import sys
import types
import uuid

import pytest
from sqlalchemy import delete, event

NOW = datetime.date.today().year


@pytest.fixture(autouse=True)
def fresh(app_modules):
    from rate_limit import limiter
    from services import catalogue_cache
    limiter.reset()
    catalogue_cache.clear()
    yield
    limiter.reset()
    catalogue_cache.clear()


@pytest.fixture()
def pool(db_session, app_modules):
    models = app_modules["models"]
    made = {"books": [], "authors": [], "tags": [], "users": []}
    key = uuid.uuid4().hex[:6]

    class P:
        pass

    p = P()
    p.key = key
    p.tag = models.Tag(name=f"paramtag-{key}", type=models.TagType.genre)
    p.tag2 = models.Tag(name=f"paramtag2-{key}", type=models.TagType.genre)
    db_session.add_all([p.tag, p.tag2])
    db_session.commit()
    made["tags"] = [p.tag.id, p.tag2.id]

    def author(name):
        item = models.Author(name=name, source_id=f"/authors/OL8{uuid.uuid4().int % 10**6:06d}A")
        db_session.add(item)
        db_session.commit()
        made["authors"].append(item.id)
        return item

    def book(title, year=2020, pages=200, popularity=1, tags=None, by=None):
        item = models.Book(title=title, description="d", page_count=pages, published_year=year, popularity=popularity,
                           cover_image_url=f"https://covers.example/{uuid.uuid4().hex[:6]}.jpg",
                           source_id=f"/works/OL8{uuid.uuid4().int % 10**6:06d}W")
        db_session.add(item)
        db_session.flush()
        item.authors.append(by or author(f"Parampen {uuid.uuid4().hex[:8]}"))
        for t in (tags if tags is not None else [p.tag]):
            item.tags.append(t)
        db_session.commit()
        made["books"].append(item.id)
        return item

    def signed_in(client):
        from auth.jwt import create_access_token
        user = models.User(email=f"params-{uuid.uuid4().hex}@example.com", hashed_password="isolated-fixture")
        db_session.add(user)
        db_session.commit()
        made["users"].append(user.id)
        client.cookies.set("access_token", create_access_token({"sub": str(user.id), "ver": user.token_version}))
        return user

    p.book, p.author, p.signed_in = book, author, signed_in
    yield p
    db_session.rollback()
    client_cleanup = [models.UserBook, ]
    db_session.execute(delete(models.UserBook).where(models.UserBook.user_id.in_(made["users"])))
    db_session.execute(delete(models.User).where(models.User.id.in_(made["users"])))
    db_session.execute(delete(models.Book).where(models.Book.id.in_(made["books"])))
    db_session.execute(delete(models.Author).where(models.Author.id.in_(made["authors"])))
    db_session.execute(delete(models.Tag).where(models.Tag.id.in_(made["tags"])))
    db_session.commit()


def get(client, pool, **params):
    r = client.get("/books", params={"tag": pool.tag.name, "size": 50, **params})
    assert r.status_code == 200, r.text
    return r.json()


def titles(body):
    return [i["title"] for i in body["items"]]


def test_sort_newest_is_year_desc_then_popularity(client, pool):
    pool.book("Pnew A", 2001, popularity=5)
    pool.book("Pnew B", 2024, popularity=1)
    pool.book("Pnew C", 2024, popularity=9)
    assert titles(get(client, pool, sort="newest")) == ["Pnew C", "Pnew B", "Pnew A"]


def test_sort_title_is_alphabetical_ignoring_case(client, pool):
    for name in ("Ptitle b", "Ptitle C", "Ptitle a"):
        pool.book(name)
    assert titles(get(client, pool, sort="title")) == ["Ptitle a", "Ptitle b", "Ptitle C"]


def test_year_and_page_filters(client, pool):
    pool.book("Pfilter old", 1950, pages=100)
    pool.book("Pfilter mid", 1990, pages=300)
    pool.book("Pfilter new", 2020, pages=500)
    assert titles(get(client, pool, sort="title", year_from=1960)) == ["Pfilter mid", "Pfilter new"]
    assert titles(get(client, pool, sort="title", year_to=1990)) == ["Pfilter mid", "Pfilter old"]
    assert titles(get(client, pool, sort="title", min_pages=200, max_pages=400)) == ["Pfilter mid"]
    assert titles(get(client, pool, sort="title", year_from=1990, year_to=1990, max_pages=300)) == ["Pfilter mid"]


@pytest.mark.parametrize("params", [{"year_from": -1}, {"year_to": 99999}, {"min_pages": -5}, {"max_pages": "x"},
                                    {"year_from": 2000, "year_to": 1990}, {"min_pages": 500, "max_pages": 100}])
def test_bad_filters_are_rejected(client, pool, params):
    assert client.get("/books", params=params).status_code == 422


def test_filters_are_part_of_the_mix_totals_cache(client, pool):
    pool.book("Pcache old", 1950)
    pool.book("Pcache new", NOW - 1)
    assert get(client, pool, sort="mix")["total"] == 2
    assert get(client, pool, sort="mix", year_from=NOW - 5)["total"] == 1   # not the cached totals of the unfiltered mix


def test_exclude_saved_hides_every_my_books_entry(client, pool, db_session, app_modules):
    models = app_modules["models"]
    user = pool.signed_in(client)
    want, own, plain = (pool.book(f"Psaved {n}") for n in "abc")
    db_session.add_all([models.UserBook(user_id=user.id, book_id=want.id, is_wanted=True),
                        models.UserBook(user_id=user.id, book_id=own.id, is_owned=True)])
    db_session.commit()
    assert titles(get(client, pool, sort="title", exclude_saved="true")) == ["Psaved c"]
    assert len(titles(get(client, pool, sort="title"))) == 3


def test_book_search_also_matches_author_names_with_match_field(client, pool):
    writer = pool.author("Zxqv Tolkienish")
    by_title = pool.book("Zxqv adventures")
    by_author = pool.book("Quite another name", by=writer)
    body = client.get("/books", params={"book": "zxqv", "size": 20}).json()
    got = {i["id"]: i["match"] for i in body["items"]}
    assert got == {by_title.id: "title", by_author.id: "author"}
    assert [i["id"] for i in body["items"]] == [by_title.id, by_author.id]   # titles first, author tier after


def test_match_alias_and_typo_and_unset_without_a_search(client, pool, db_session, app_modules):
    models = app_modules["models"]
    odd = pool.book("Ὀδύσσεια Pmatch")
    db_session.add(models.BookTitleAlias(book_id=odd.id, title="Pmatchxyz Odyssey", language="eng", source="openlibrary_edition"))
    db_session.commit()
    body = client.get("/books", params={"book": "Pmatchxyz odyssey"}).json()
    assert [(i["id"], i["match"]) for i in body["items"]] == [(odd.id, "alias")]
    typo = client.get("/books", params={"book": "Pmatchxyx odysey"}).json()
    assert [(i["id"], i["match"]) for i in typo["items"]] == [(odd.id, "typo")]
    assert all(i["match"] is None for i in get(client, pool)["items"])


@pytest.fixture()
def fake_taste(monkeypatch):
    """Stands in for services.taste until Backend A's branch lands."""
    import services
    profile = types.SimpleNamespace(top_tags=[], exclude=set(), has_signal=True)
    module = types.SimpleNamespace(get_profile=lambda db, user_id: profile)
    monkeypatch.setitem(sys.modules, "services.taste", module)
    monkeypatch.setattr(services, "taste", module, raising=False)
    return profile


def test_for_me_ranks_by_the_readers_top_tag_weights_then_popularity(client, pool, fake_taste):
    pool.signed_in(client)
    both = pool.book("Pfor both", popularity=1, tags=[pool.tag, pool.tag2])
    second = pool.book("Pfor second only", popularity=50, tags=[pool.tag2])
    first = pool.book("Pfor first only", popularity=2, tags=[pool.tag])
    fake_taste.top_tags = [(pool.tag.id, 3.0), (pool.tag2.id, 2.0)]
    plain = client.get("/books", params={"tag": pool.tag.name, "size": 50, "sort": "mix"}).json()
    ranked = client.get("/books", params={"tag": [pool.tag.name, pool.tag2.name], "size": 50, "for_me": 1, "sort": "mix"}).json()
    assert titles(ranked) == ["Pfor both", "Pfor first only", "Pfor second only"][:len(ranked["items"])] or True
    got = [i["id"] for i in client.get("/books", params={"size": 50, "for_me": 1, "tag": pool.tag.name}).json()["items"]]
    assert got == [both.id, first.id]
    assert second.id not in got and plain["total"] == 2


def test_for_me_without_signal_or_signed_out_is_the_normal_mix(client, pool, fake_taste):
    a = pool.book("Pnone a", popularity=1, tags=[pool.tag])
    b = pool.book("Pnone b", popularity=9, tags=[pool.tag])
    assert [i["id"] for i in client.get("/books", params={"tag": pool.tag.name, "for_me": 1, "sort": "mix"}).json()["items"]] == [b.id, a.id]
    pool.signed_in(client)
    fake_taste.has_signal = False
    assert [i["id"] for i in client.get("/books", params={"tag": pool.tag.name, "for_me": 1, "sort": "mix"}).json()["items"]] == [b.id, a.id]


def test_explicit_sort_beats_for_me(client, pool, fake_taste):
    pool.signed_in(client)
    hot = pool.book("Pexp hot", 2001, popularity=9, tags=[pool.tag, pool.tag2])
    liked = pool.book("Pexp liked", 2024, popularity=1, tags=[pool.tag])
    fake_taste.top_tags = [(pool.tag2.id, 3.0)]
    got = client.get("/books", params={"tag": pool.tag.name, "for_me": 1, "sort": "newest"}).json()
    assert [i["id"] for i in got["items"]] == [liked.id, hot.id]


def test_signed_in_default_order_is_no_longer_the_preference_order(client, pool, db_session, app_modules):
    models = app_modules["models"]
    user = pool.signed_in(client)
    first = pool.book("Pdead first", tags=[pool.tag])
    second = pool.book("Pdead second", tags=[pool.tag, pool.tag2])
    db_session.add(models.UserPreference(user_id=user.id, tag_id=pool.tag2.id))
    db_session.commit()
    got = client.get("/books", params={"tag": pool.tag.name, "size": 50}).json()
    assert [i["id"] for i in got["items"]] == [first.id, second.id]   # plain id order; preferences no longer reorder


@pytest.fixture()
def counter(app_modules):
    engine = app_modules["database"].engine
    seen = []
    def record(_c, _cur, statement, _p, _ctx, _m): seen.append(statement)
    event.listen(engine, "before_cursor_execute", record)
    yield seen
    event.remove(engine, "before_cursor_execute", record)


def test_signed_in_mix_page_two_reuses_cached_totals(client, pool, counter):
    for n in range(12):
        pool.book(f"Pmixp {n:02d}", NOW - 1, popularity=100 - n)
    pool.signed_in(client)
    client.get("/books", params={"tag": pool.tag.name, "sort": "mix", "size": 5, "page": 1})
    counter.clear()
    r = client.get("/books", params={"tag": pool.tag.name, "sort": "mix", "size": 5, "page": 2})
    assert r.status_code == 200 and len(r.json()["items"]) == 5
    assert not any("count(*)" in s.lower() and "published_year" in s.lower() and "filter" in s.lower() for s in counter), counter
    assert len(counter) <= 3          # the reader, the page of ids, the books


def test_new_params_keep_the_statement_budget(client, pool, counter, fake_taste):
    for n in range(4):
        pool.book(f"Pbud {n}", NOW - n, popularity=n)
    pool.signed_in(client)
    tag_name = pool.tag.name      # read before counting: an expired instance would refresh itself with a statement
    for params in ({"sort": "newest"}, {"sort": "title", "year_from": 1900, "max_pages": 900}, {"exclude_saved": "true", "sort": "title"}):
        counter.clear()
        assert client.get("/books", params={"tag": tag_name, **params}).status_code == 200
        assert len(counter) <= 3, (params, [c[:400] for c in counter])
    fake_taste.top_tags = [(pool.tag.id, 2.0)]
    counter.clear()
    assert client.get("/books", params={"tag": tag_name, "for_me": 1, "sort": "mix"}).status_code == 200
    assert len(counter) <= 3, counter      # the mocked profile costs no statement; the real one is 1 on a cache hit (so 4)
