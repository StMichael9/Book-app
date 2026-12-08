"""T83: a reader never sees a stored genre key ("science_fiction"): every response that shows a tag also carries its readable label. The key stays
in `name`/`key`/`value` for filtering. Topics and the like are shown with a capital letter and spaces instead of underscores."""
import re
import uuid

import pytest
from sqlalchemy import select, text

from data.taxonomy import GENRES, genre_label, tag_label
from test_for_you import prefer, row, world  # noqa: F401  (the For you fixture)

UNDERSCORE_KEY = re.compile(r"^[a-z]+(?:_[a-z]+)+$")


def test_genre_label_is_the_taxonomy_label_for_every_genre_and_none_otherwise():
    assert {key: genre_label(key) for key, _, _ in GENRES} == {key: label for key, label, _ in GENRES}
    assert genre_label("science_fiction") == "Science fiction" and genre_label("mystery_crime") == "Mystery & crime"
    assert genre_label("sports") is None and genre_label("") is None and genre_label(None) is None


def test_tag_label_uses_the_genre_label_else_makes_the_stored_name_readable():
    assert tag_label("science_fiction") == "Science fiction"
    assert [tag_label(n) for n in ("sports", "education", "true_crime", "Already Fine", "")] == ["Sports", "Education", "True crime", "Already Fine", ""]
    assert not any(UNDERSCORE_KEY.match(tag_label(key)) for key, _, _ in GENRES)


@pytest.fixture(autouse=True)
def _remove_made_genre_tags(request):
    """Genre tags this test had to create (the seed has only a few) go again, with whatever pointed at them, so other tests see the same tags."""
    yield
    if "world" not in request.fixturenames:
        return
    w = request.getfixturevalue("world")
    ids = getattr(w, "made_tags", [])
    if ids:
        w.db.rollback()
        for table in ("book_tags", "user_preferences"):
            w.db.execute(text(f"DELETE FROM {table} WHERE tag_id = ANY(:ids)"), {"ids": ids})
        w.db.execute(text("DELETE FROM tags WHERE id = ANY(:ids)"), {"ids": ids})
        w.db.commit()


def genre_tag(world, key):
    """The genre tag with this key (the migration seeds them), made if the test database lacks it."""
    models = world.models
    row_ = world.db.scalar(select(models.Tag).where(models.Tag.name == key))
    if row_ is None:
        row_ = models.Tag(name=key, type=models.TagType.genre)
        world.db.add(row_)
        world.db.commit()
        world.made_tags = getattr(world, "made_tags", []) + [row_.id]
    return row_


def test_for_you_says_science_fiction_not_the_stored_key(world):
    user = world.reader()
    tag = genre_tag(world, "science_fiction")
    mine = world.book(tags=[tag], popularity=950_000)
    prefer(world, user, tag)
    first = row(world)["items"][0]
    assert first["book"]["id"] == mine.id
    assert first["reason"]["tag"] == {"key": "science_fiction", "label": "Science fiction"}


def test_a_tag_that_is_not_a_genre_keeps_its_own_name_in_for_you(world):
    user = world.reader()
    tag = world.tag("fytag plain")
    world.book(tags=[tag], popularity=950_000)
    prefer(world, user, tag)
    assert row(world)["items"][0]["reason"]["tag"] == {"key": "fytag plain", "label": "fytag plain"}


def test_books_carry_a_label_on_every_tag_and_keep_the_name_as_the_key(world):
    models = world.models
    genre = genre_tag(world, "science_fiction")
    topic = models.Tag(name=f"true_crime_{uuid.uuid4().hex[:4]}", type=models.TagType.topic)
    world.db.add(topic)
    world.db.commit()
    book = world.book(tags=[genre, topic])
    body = world.client.get(f"/books/{book.id}").json()
    tags = {t["name"]: t for t in body["tags"]}
    assert tags["science_fiction"]["label"] == "Science fiction"
    assert tags[topic.name]["label"].startswith("True crime ") and "_" not in tags[topic.name]["label"]
    listed = next(b for b in world.client.get("/books", params={"book": book.title}).json()["items"] if b["id"] == book.id)
    assert {t["name"]: t["label"] for t in listed["tags"]}["science_fiction"] == "Science fiction"
    world.db.delete(topic)
    world.db.commit()


def test_tag_autocomplete_and_batch_resolution_carry_labels(world):
    genre_tag(world, "science_fiction")
    suggested = world.client.get("/autocomplete/tags", params={"q": "science_fiction"}).json()
    assert {t["name"]: t["label"] for t in suggested}["science_fiction"] == "Science fiction"
    resolved = world.client.get("/autocomplete/tags/batch", params=[("name", "science_fiction")]).json()
    assert [(t["name"], t["label"]) for t in resolved] == [("science_fiction", "Science fiction")]


def test_no_display_label_in_these_responses_is_an_underscore_key(world):
    user = world.reader()
    labels = []
    for key, _, _ in GENRES[:6]:
        tag = genre_tag(world, key)
        prefer(world, user, tag)
        world.book(tags=[tag], popularity=900_000)
    for item in row(world, limit=12)["items"]:
        labels.append(item["reason"]["tag"]["label"] if item["reason"]["kind"] == "genre" else "")
    book = world.book(tags=[genre_tag(world, key) for key, _, _ in GENRES[:3]])
    labels += [t["label"] for t in world.client.get(f"/books/{book.id}").json()["tags"]]
    labels += [t["label"] for t in world.client.get("/autocomplete/tags", params={"q": "_"}).json()]
    assert labels and not [label for label in labels if UNDERSCORE_KEY.match(label)]
