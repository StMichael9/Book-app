"""The catalogue index in memory that Discover and "For you" choose from: same rules as the SQL ones, loaded once, never in the way."""
import threading
import time

import pytest
from sqlalchemy import event, select

from test_discover import drop_optional_login, fill, fresh_cache, guest, login, prefer  # noqa: F401
from test_for_you import world  # noqa: F401
from test_taste import shelve


@pytest.fixture()
def picks(app_modules):
    from services import pick_index
    pick_index.reset()
    yield pick_index
    for _ in range(100):                     # a background build must not outlive its test
        if not pick_index._refreshing:
            break
        time.sleep(0.05)
    pick_index.reset()


def candidates(world, user):
    from services import discover, taste
    return discover.read_candidates(world.db, taste.get_profile(world.db, user.id), user.id, personal=True, floor=None, year=discover.today().year)


def test_the_index_holds_the_books_the_sql_rules_allow(world, picks):
    from models import Book
    from services.search import derivative_rank, not_a_poorer_copy
    genre, person = world.tag("t97 rules"), world.person("T97 Author")
    best = world.book(title="Twice Told", tags=[genre], authors=[person], popularity=900)
    copy = world.book(title="Twice Told", tags=[genre], authors=[person], popularity=10)
    namesake = world.book(title="Twice Told", tags=[genre], popularity=5)                  # another author: another book
    summary = world.book(title="Summary of Twice Told", tags=[genre], popularity=800)
    bare = world.book(title="No Facts Yet", tags=[genre], complete=False)
    index = picks.build(world.db)
    shown = {index.ids[i] for i in range(len(index)) if index.shown[i]}
    allowed = set(world.db.scalars(select(Book.id).where(Book.is_listed.is_(True), Book.is_complete.is_(True), Book.authors.any(),
                                                          derivative_rank() == 0, not_a_poorer_copy())))
    assert shown == allowed
    assert {best.id, namesake.id} <= shown and not {copy.id, summary.id, bare.id} & shown
    assert [index.ids[i] for i in index.by_tag[genre.id]] == [best.id, summary.id, copy.id, namesake.id]


def test_choosing_books_reads_no_book_rows(world, app_modules, picks):
    user = login(world, app_modules)
    genre = world.tag("t97 quiet")
    fill(world, genre, 8, "Quiet", 500_000)
    shelve(world, user, world.book(tags=[genre], popularity=1), state="finished", reaction="loved")
    prefer(world, user, genre)
    candidates(world, user)                                                                # loads the index
    seen = []
    listener = lambda *a: seen.append(a[2])
    engines = {app_modules["database"].engine, app_modules["database"].read_engine}
    for target in engines:
        event.listen(target, "before_cursor_execute", listener)
    try:
        from services import discover, taste
        profile = taste.get_profile(world.db, user.id)
        seen.clear()
        found = discover.read_candidates(world.db, profile, user.id, personal=True, floor=None, year=discover.today().year)
    finally:
        for target in engines:
            event.remove(target, "before_cursor_execute", listener)
    assert len(found) >= 8
    assert not [s for s in seen if "FROM books" in s] and len(seen) <= 1                   # at most the favourite authors' names


def test_a_book_hidden_after_the_index_was_built_is_not_shown(world, app_modules, picks):
    from models import Book
    from services import discover
    user = login(world, app_modules)
    genre = world.tag("t97 hidden")
    books = fill(world, genre, 8, "Seen", 500_000)
    prefer(world, user, genre)
    picks.current(world.db)
    with app_modules["database"].SessionLocal.begin() as other:                            # a clean-up job, outside this server
        other.get(Book, books[0].id).quality_score = 10            # below the listing bar
    world.db.expire_all()
    row = {i.book.id for i in discover.for_you_row(world.db, user.id).items}
    answer, _ = discover.discover(world.db, user.id)
    on_shelves = {b["id"] for shelf in answer["shelves"] for b in shelf["items"]}
    assert books[0].id not in row | on_shelves and books[1].id in row & on_shelves


def test_readers_who_arrive_together_share_one_build(world, app_modules, picks, monkeypatch):
    real, builds = picks.build, []

    def slow(db):
        builds.append(1)
        time.sleep(0.3)
        return real(db)

    monkeypatch.setattr(picks, "build", slow)
    got = []

    def reader():
        with app_modules["database"].SessionLocal() as session:
            got.append(picks.current(session))

    threads = [threading.Thread(target=reader) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(builds) == 1 and len(got) == 4 and len({id(g) for g in got}) == 1


def test_an_old_index_is_used_while_it_is_replaced_and_kept_when_that_fails(world, picks, monkeypatch):
    first = picks.current(world.db)
    first.built -= picks.MAX_AGE + 1
    real, tries = picks.build, []

    def broken(db):
        tries.append(1)
        raise RuntimeError("database away")

    monkeypatch.setattr(picks, "build", broken)
    assert picks.current(world.db) is first
    for _ in range(100):
        if tries and not picks._refreshing:
            break
        time.sleep(0.05)
    assert picks.current(world.db) is first and len(tries) == 1                            # and not tried again straight away
    monkeypatch.setattr(picks, "build", real)
    monkeypatch.setattr(picks, "_retry_at", 0.0)
    assert picks.current(world.db) is first
    for _ in range(100):
        if picks.current(world.db) is not first:
            break
        time.sleep(0.05)
    assert picks.current(world.db) is not first


def test_a_guest_sees_the_last_answer_while_a_new_one_is_made(world, app_modules, picks, monkeypatch):
    from services import catalogue_cache, discover
    guest(world, app_modules)
    fill(world, world.tag("t97 guests"), 6, "Shared", 900_000)
    first, _ = discover.discover(world.db, None)
    made, response = catalogue_cache.get(discover.GUEST_KEY)
    catalogue_cache.put(discover.GUEST_KEY, (made - discover.GUEST_TTL - 1, response), 60)
    calls, go = [], threading.Event()

    def remake(db):
        calls.append(1)
        go.wait(5)

    monkeypatch.setattr(discover, "guest_response", remake)
    assert discover.discover(world.db, None)[0] is response and discover.discover(world.db, None)[0] is response
    go.set()
    for _ in range(100):
        if not discover._guest_refresh.locked():
            break
        time.sleep(0.05)
    assert first is response and len(calls) == 1


def test_a_derivative_is_out_however_popular(world, app_modules, picks):
    user = login(world, app_modules)
    genre = world.tag("t97 checks")
    fill(world, genre, 6, "Plain", 500_000)
    summary = world.book(title="Summary of Plain", tags=[genre], popularity=900_000)
    prefer(world, user, genre)
    found = {c.id for c in candidates(world, user)}
    assert summary.id not in found and len(found) >= 6
