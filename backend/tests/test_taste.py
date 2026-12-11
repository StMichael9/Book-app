"""Taste profile (services/taste.py): weights, exclusions, cache by version."""
import uuid

from sqlalchemy import event

from test_for_you import world  # noqa: F401


def shelve(world, user, book, state=None, reaction=None, want=False):
    m = world.models
    entry = m.UserBook(user_id=user.id, book_id=book.id, status=m.UserBookStatus.want if want else None)
    world.db.add(entry)
    world.db.commit()
    if state:
        world.db.add(m.ReadingAttempt(id=uuid.uuid4(), user_book_id=entry.id, state=state, reaction=reaction,
                                      creation_fingerprint=uuid.uuid4().hex))
        world.db.commit()
    return entry


def profile(world, user):
    from services import taste
    return taste.get_profile(world.db, user.id)


def test_a_new_reader_has_no_signal(world):
    user = world.reader()
    t = profile(world, user)
    assert t.has_signal is False and t.top_tags == [] and t.top_authors == [] and t.exclude == set() and t.last_finished is None


def test_chosen_genres_weigh_three_and_a_finished_book_outweighs_a_want(world):
    user = world.reader()
    crime, fantasy, history = world.tag(), world.tag(), world.tag()
    world.db.add(world.models.UserPreference(user_id=user.id, tag_id=history.id))
    world.db.commit()
    shelve(world, user, world.book(tags=[fantasy]), state="finished")
    shelve(world, user, world.book(tags=[crime]), want=True)
    tags = dict(profile(world, user).top_tags)
    assert tags[fantasy.id] > tags[crime.id]
    assert tags[history.id] == 3


def test_authors_of_finished_books_lead_and_dnf_authors_are_never_listed_and_their_tags_lose_weight(world):
    user = world.reader()
    good, bad = world.person(), world.person()
    t1, t2 = world.tag(), world.tag()
    liked = world.book(tags=[t1], authors=[good])
    shelve(world, user, liked, state="finished", reaction="loved")
    shelve(world, user, world.book(tags=[t2], authors=[bad]), state="dnf")
    shelve(world, user, world.book(tags=[t2], authors=[good]), want=True)   # the good author on a second, saved book
    t = profile(world, user)
    assert [a for a, _ in t.top_authors] == [good.id]
    assert bad.id not in [a for a, _ in t.top_authors]
    assert t2.id not in [tag for tag, _ in t.top_tags]          # -1 + 1 (want) = 0, no longer positive
    assert t.last_finished == liked.id


def test_not_for_me_reaction_excludes_the_author(world):
    user = world.reader()
    bad = world.person()
    shelve(world, user, world.book(authors=[bad]), state="finished", reaction="not_for_me")
    assert bad.id not in [a for a, _ in profile(world, user).top_authors]


def test_the_exclusion_set_is_my_books_plus_taps(world):
    user = world.reader()
    a, b, c, other = world.book(), world.book(), world.book(), world.book()
    shelve(world, user, a, want=True)
    shelve(world, user, b, state="reading")
    world.db.add(world.models.UserTaste(user_id=user.id, book_id=c.id))
    world.db.commit()
    t = profile(world, user)
    assert t.exclude == {a.id, b.id, c.id} and other.id not in t.exclude and t.has_signal is True


def test_a_change_moves_the_version_and_a_hit_costs_one_statement(world):
    from services import taste
    user = world.reader()
    t1 = profile(world, user)
    assert t1.has_signal is False
    tag = world.tag()
    world.db.add(world.models.UserPreference(user_id=user.id, tag_id=tag.id))
    world.db.commit()
    t2 = profile(world, user)
    assert t2.version != t1.version and [x for x, _ in t2.top_tags] == [tag.id]
    seen = []
    engine = world.db.get_bind()
    listener = lambda *a: seen.append(1)
    event.listen(engine, "before_cursor_execute", listener)
    try:
        assert taste.get_profile(world.db, user.id) is t2
    finally:
        event.remove(engine, "before_cursor_execute", listener)
    assert len(seen) == 1
