"""T96: the candidate statement is one statement, and its two ways of reading a tag (rare and common) give the same books."""
from sqlalchemy import event

from test_discover import drop_optional_login, fill, fresh_cache, login, prefer  # noqa: F401
from test_for_you import world  # noqa: F401
from test_taste import shelve


def candidates(world, app_modules, user, monkeypatch=None, small=None):
    from services import discover, taste
    if small is not None:
        monkeypatch.setattr(discover, "SMALL_TAG", small)
    t = taste.get_profile(world.db, user.id)
    return discover.read_candidates(world.db, t, user.id, personal=True, floor=None, year=discover.today().year)


def test_the_rare_and_common_tag_paths_return_the_same_books_in_one_statement(world, app_modules, monkeypatch):
    user = login(world, app_modules)
    g1, g2, g3 = world.tag("t96 one"), world.tag("t96 two"), world.tag("t96 three")
    fill(world, g1, 30, "Rare", 500_000)
    fill(world, g2, 25, "Mid", 400_000)
    shelve(world, user, world.book(tags=[g1, g2, g3], popularity=1), state="finished", reaction="loved")
    for n in range(8):
        world.book(title=f"Twin {n}", tags=[g1, g2, g3], popularity=300_000 - n)
    prefer(world, user, g1, g2)
    seen = []
    engine = app_modules["database"].engine
    listener = lambda *a: seen.append(a[2])
    for target in {engine, app_modules["database"].read_engine}:
        event.listen(target, "before_cursor_execute", listener)
    try:
        by_rare_path = candidates(world, app_modules, user)                 # every test tag is small: the read-first path
        statements = [s for s in seen if "pool" in s]
        by_walk_path = candidates(world, app_modules, user, monkeypatch, small=0)   # the popularity-walk path for every tag
    finally:
        for target in {engine, app_modules["database"].read_engine}:
            event.remove(target, "before_cursor_execute", listener)
    assert len(statements) == 1
    one = {c.id: sorted(c.sources) for c in by_rare_path}
    two = {c.id: sorted(c.sources) for c in by_walk_path}
    assert one == two and len(one) >= 30
    assert any("like" in v for v in one.values())


def test_the_costly_checks_only_see_the_books_the_cheap_filters_picked(world, app_modules):
    user = login(world, app_modules)
    genre = world.tag("t96 checks")
    fill(world, genre, 6, "Plain", 500_000)
    world.book(title="Summary of Plain", tags=[genre], popularity=900_000)       # a derivative: out, however popular
    prefer(world, user, genre)
    found = candidates(world, app_modules, user)
    assert "Summary of Plain" not in {c.title for c in found} and len({c.id for c in found}) >= 6
