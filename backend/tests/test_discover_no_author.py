"""T93: a book with no author never appears on a Discover shelf or in For you."""
from test_discover import drop_optional_login, fill, fresh_cache, login, prefer  # noqa: F401
from test_for_you import world  # noqa: F401


def authorless(world, **kw):
    book = world.book(**kw)
    book.authors = []
    world.db.commit()
    return book


def test_an_authorless_book_is_never_a_candidate(world, app_modules):
    from services import discover, taste
    user = login(world, app_modules)
    genre = world.tag("t93 genre")
    fill(world, genre, 6, "Signed", 500_000)
    ghost = authorless(world, title="T93 Ghost", tags=[genre], popularity=900_000)
    prefer(world, user, genre)
    year = discover.today().year
    personal = discover.read_candidates(world.db, taste.get_profile(world.db, user.id), user.id, personal=True, floor=None, year=year)
    guest = discover.read_candidates(world.db, taste.Taste(), None, personal=False, floor=None, year=year)
    assert ghost.id not in {c.id for c in personal} and len({c.id for c in personal}) >= 6
    assert ghost.id not in {c.id for c in guest}


def test_an_authorless_book_is_on_no_shelf_and_not_in_for_you(world, app_modules):
    from services import discover
    user = login(world, app_modules)
    genre = world.tag("t93 shelves")
    fill(world, genre, 8, "Signed", 500_000)
    ghost = authorless(world, title="T93 Ghost Two", tags=[genre], popularity=900_000)
    prefer(world, user, genre)
    answer, _ = discover.discover(world.db, user.id)
    on_shelves = {b["id"] for shelf in answer["shelves"] for b in shelf["items"]}
    assert ghost.id not in on_shelves and on_shelves
    assert ghost.id not in {i.book.id for i in discover.for_you_row(world.db, user.id).items}
