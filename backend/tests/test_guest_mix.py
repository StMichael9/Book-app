"""GET /books?sort=mix: five modern books for every one of the hottest classics, interleaved; listed, complete, no derivatives,
each book once. It is also the default for an anonymous, unfiltered browse."""
import datetime
import uuid

import pytest
from sqlalchemy import delete

NOW = datetime.date.today().year


@pytest.fixture()
def pool(db_session, app_modules):
    models = app_modules["models"]
    tag_name = f"mixtag-{uuid.uuid4().hex[:6]}"
    made = {"books": [], "authors": [], "tag": None}
    authors = {}

    class P:
        pass

    p = P()
    p.tag = tag_name

    def book(title, year, popularity, author=None, complete=True, cover=True, listed=True):
        item = models.Book(title=title, description="d" if complete else None, page_count=200, published_year=year,
                           popularity=popularity, quality_score=None if listed else 10,
                           cover_image_url=f"https://covers.example/{uuid.uuid4().hex[:6]}.jpg" if cover else None,
                           source_id=f"/works/OL9{uuid.uuid4().int % 10**6:06d}W")
        db_session.add(item)
        db_session.flush()
        name = author or f"Author {uuid.uuid4().hex[:6]}"
        if name not in authors:
            authors[name] = models.Author(name=name, source_id=f"/authors/OL9{uuid.uuid4().int % 10**6:06d}A")
            db_session.add(authors[name])
            db_session.flush()
            made["authors"].append(authors[name].id)
        if made["tag"] is None:
            tag = models.Tag(name=tag_name, type=models.TagType.genre)
            db_session.add(tag)
            db_session.flush()
            made["tag"] = tag.id
        item.authors.append(authors[name])
        item.tags.append(db_session.get(models.Tag, made["tag"]))
        db_session.commit()
        made["books"].append(item.id)
        return item

    p.book = book
    yield p
    db_session.rollback()
    db_session.execute(delete(models.Book).where(models.Book.id.in_(made["books"])))
    db_session.execute(delete(models.Author).where(models.Author.id.in_(made["authors"])))
    db_session.execute(delete(models.Tag).where(models.Tag.id == made["tag"]))
    db_session.commit()


def mixed(client, pool, **params):
    r = client.get("/books", params={"sort": "mix", "tag": pool.tag, "size": 50, **params})
    assert r.status_code == 200, r.text
    return r.json()


def test_five_modern_for_every_classic_each_by_popularity(client, pool):
    modern = [pool.book(f"Mixmodern {n:02d}", NOW - 2, popularity=100 - n) for n in range(15)]
    classic = [pool.book(f"Mixclassic {n}", 1950, popularity=1000 - n) for n in range(3)]
    ids = [i["id"] for i in mixed(client, pool)["items"]]
    m = [b.id for b in modern]
    c = [b.id for b in classic]
    assert ids == m[0:5] + [c[0]] + m[5:10] + [c[1]] + m[10:15] + [c[2]]


def test_only_the_hottest_classics_appear_not_obscure_old_titles(client, pool, monkeypatch):
    from services import catalogue_cache, search
    monkeypatch.setattr(search, "CLASSIC_POOL", 2)           # the pool is the 2 most popular older books
    catalogue_cache.clear()
    top = [pool.book(f"Mixhot {n}", 1950, popularity=9_000_000 - n) for n in range(2)]
    obscure = pool.book("Mixobscure", 1850, popularity=8_000_000)
    modern = pool.book("Mixrecent", NOW - 1, popularity=5)
    try:
        ids = [i["id"] for i in mixed(client, pool)["items"]]
    finally:
        catalogue_cache.clear()
    assert set(ids) == {top[0].id, top[1].id, modern.id} and obscure.id not in ids


def test_with_fewer_older_books_than_the_pool_there_is_no_floor(client, pool):
    from services import catalogue_cache
    catalogue_cache.clear()
    old = pool.book("Mixanyold", 1850, popularity=1)
    assert old.id in [i["id"] for i in mixed(client, pool)["items"]]


def test_modern_means_the_last_ten_years(client, pool):
    edge = pool.book("Mixedge new", NOW - 10, popularity=5)
    old = pool.book("Mixedge old", NOW - 11, popularity=500)
    ids = [i["id"] for i in mixed(client, pool)["items"]]
    assert ids == [edge.id, old.id]  # the modern book first, then the classic


def test_each_book_once_with_no_derivatives_and_only_complete_listed_covered_books(client, pool):
    good = pool.book("Mixgood Habits", NOW - 1, popularity=9, author="Same Writer")
    pool.book("Mixgood Habits", NOW - 1, popularity=2, author="Same Writer")          # a poorer copy
    pool.book("Mixgood Habits Journal", NOW - 1, popularity=99)
    pool.book("Summary of Mixgood", NOW - 1, popularity=98)
    pool.book("Mixgood Workbook", 1950, popularity=97)
    pool.book("Mixgood no description", NOW - 1, popularity=96, complete=False)
    pool.book("Mixgood no cover", NOW - 1, popularity=95, cover=False, listed=False)
    pool.book("Mixgood hidden", NOW - 1, popularity=94, listed=False)
    body = mixed(client, pool)
    assert [i["id"] for i in body["items"]] == [good.id] and body["total"] == 1


def test_paging_never_repeats_a_book_and_counts_the_whole_mix(client, pool):
    for n in range(6):
        pool.book(f"Mixpage new {n}", NOW - 1, popularity=50 - n)
    for n in range(2):
        pool.book(f"Mixpage old {n}", 1900, popularity=70 - n)
    one = mixed(client, pool, size=3, page=1)
    two = mixed(client, pool, size=3, page=2)
    three = mixed(client, pool, size=3, page=3)
    seen = [i["id"] for page in (one, two, three) for i in page["items"]]
    assert one["total"] == 8 and len(seen) == 8 and len(set(seen)) == 8


def test_anonymous_unfiltered_browse_defaults_to_the_mix_and_other_requests_do_not(client, pool):
    for n in range(4):
        pool.book(f"Mixdefault new {n}", NOW - 1, popularity=10 + n)
    pool.book("Mixdefault old", 1900, popularity=1)
    plain = client.get("/books", params={"size": 50}).json()["items"]
    explicit = client.get("/books", params={"size": 50, "sort": "mix"}).json()["items"]
    assert [i["id"] for i in plain] == [i["id"] for i in explicit]
    by_id = client.get("/books", params={"size": 50, "tag": pool.tag}).json()["items"]
    assert [i["id"] for i in by_id] == sorted(i["id"] for i in by_id)   # a filtered browse keeps its order


def test_unknown_sort_is_still_rejected(client, pool):
    assert client.get("/books?sort=newest").status_code == 422


def test_when_one_side_runs_out_the_other_fills_the_page(client, pool):
    modern = [pool.book(f"Mixfill new {n}", NOW - 1, popularity=50 - n) for n in range(2)]
    classic = [pool.book(f"Mixfill old {n}", 1900, popularity=90 - n) for n in range(6)]
    first = [i["id"] for i in mixed(client, pool, size=4, page=1)["items"]]
    second = [i["id"] for i in mixed(client, pool, size=4, page=2)["items"]]
    assert first == [modern[0].id, modern[1].id, classic[0].id, classic[1].id]   # 5 modern wanted, only 2 exist
    assert second == [c.id for c in classic[2:6]]
    assert mixed(client, pool, size=4, page=3)["items"] == []


def test_a_page_reads_each_side_on_its_own_with_no_window_over_the_catalogue(client, pool, app_modules):
    from sqlalchemy import event
    for n in range(4):
        pool.book(f"Mixsql new {n}", NOW - 1, popularity=9 - n)
    seen = []
    engine = app_modules["database"].engine
    watch = lambda conn, cursor, statement, *a: seen.append(statement)  # noqa: E731
    event.listen(engine, "before_cursor_execute", watch)
    try:
        mixed(client, pool, size=8, page=2)
    finally:
        event.remove(engine, "before_cursor_execute", watch)
    assert not [s for s in seen if "row_number" in s.lower() or "count(*) OVER" in s]
