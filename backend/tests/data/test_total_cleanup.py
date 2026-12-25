"""The total clean-up of 25 Dec: titles, authors, genres and facts corrected from one change file, in one transaction, with undo by tag;
hand corrections beat the rules; a book any reader chose is never deleted. No network."""
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker


@pytest.fixture()
def world(db_session, app_modules):
    from data import catalogue_cleanup
    models = app_modules["models"]
    token = uuid.uuid4().hex[:8]
    books, authors = [], []
    w = SimpleNamespace(db=db_session, models=models, cleanup=catalogue_cleanup, token=token, tag=f"t-{token}",
                        factory=sessionmaker(bind=app_modules["database"].engine))

    def author(name):
        row = models.Author(name=f"{name} {token}", source_id=f"/authors/OL{uuid.uuid4().int % 10**9}A", source_managed_name=True)
        db_session.add(row)
        db_session.commit()
        authors.append(row.id)
        return row

    def book(title, *people, year=2001, pages=300, bits=63):
        row = models.Book(title=title, description="d", source_id=f"/works/OL{uuid.uuid4().int % 10**9}W", published_year=year,
                          page_count=pages, cover_image_url="https://covers.example/x.jpg", popularity=5.0, source_managed_fields=bits)
        row.authors.extend(people)
        db_session.add(row)
        db_session.commit()
        books.append(row.id)
        return row

    def write(*changes):
        full = [{"bits": 63, "title": "", "authors": "", "why": "test", **c} for c in changes]
        with w.factory() as db:
            done = catalogue_cleanup._write_many(db, full, w.tag)
            db.commit()
        db_session.expire_all()
        return done

    def names(b):
        db_session.expire_all()
        return sorted(a.name.removesuffix(" " + token) for a in db_session.get(models.Book, b.id).authors)

    w.author, w.book, w.write, w.names = author, book, write, names
    w.fresh = lambda b: (db_session.expire_all(), db_session.get(models.Book, b.id))[1]
    w.aliases = lambda b: sorted(db_session.scalars(text("SELECT title FROM book_title_aliases WHERE book_id = :b"), {"b": b.id}))
    w.made_authors = authors
    yield w
    db_session.rollback()
    db_session.execute(text("DELETE FROM catalogue_import_issues WHERE detail LIKE :t"), {"t": f'%"{w.tag}"%'})
    db_session.execute(text("DELETE FROM books WHERE id = ANY(:b)"), {"b": books})
    db_session.execute(text("DELETE FROM authors WHERE id = ANY(:a) OR name LIKE :n"), {"a": authors, "n": f"%{token}"})
    db_session.commit()


def test_a_renamed_book_keeps_its_old_title_as_a_search_alias_and_undo_takes_both_back(world):
    book = world.book("Alchemik", world.author("Paulo Coelho"))
    assert world.write({"book_id": book.id, "field": "title", "old": "Alchemik", "new": "The Alchemist"}) == 1
    fresh = world.fresh(book)
    assert fresh.title == "The Alchemist" and not fresh.source_managed_fields & 1        # a later import cannot put the old one back
    assert world.aliases(book) == ["Alchemik"]
    assert world.cleanup.undo(world.factory, world.tag)["restored"] == 1
    fresh = world.fresh(book)
    assert fresh.title == "Alchemik" and fresh.source_managed_fields & 1 and world.aliases(book) == []


def test_a_title_changed_since_the_plan_is_left_alone(world):
    book = world.book("Edited Since", world.author("Pat Writer"))
    assert world.write({"book_id": book.id, "field": "title", "old": "What The Plan Saw", "new": "New"}) == 0
    assert world.fresh(book).title == "Edited Since" and world.aliases(book) == []


def test_a_translator_is_dropped_and_undo_puts_the_link_back(world):
    rooney, translator = world.author("Sally Rooney"), world.author("Katia Benovich")
    book = world.book("Normal People", rooney, translator)
    change = {"book_id": book.id, "field": "authors", "old": sorted([rooney.id, translator.id]), "new": [{"id": rooney.id}]}
    assert world.write(change) == 1
    assert world.names(book) == ["Sally Rooney"]
    assert world.write(change) == 0                                                      # done already: nothing to do
    assert world.cleanup.undo(world.factory, world.tag)["restored"] == 1
    assert world.names(book) == ["Katia Benovich", "Sally Rooney"]


def test_a_missing_author_is_linked_by_key_and_created_only_when_new(world):
    held = world.author("Held Writer")
    one, two = world.book("No Author One"), world.book("No Author Two")
    key = f"/authors/OL{uuid.uuid4().int % 10**9}A"
    new = {"key": key, "name": f"New Writer {world.token}"}
    assert world.write({"book_id": one.id, "field": "authors", "old": [], "new": [{"key": held.source_id, "name": "Other Spelling"}, new]},
                       {"book_id": two.id, "field": "authors", "old": [], "new": [new]}) == 2
    assert world.names(one) == ["Held Writer", "New Writer"] and world.names(two) == ["New Writer"]
    assert world.db.scalar(text("SELECT count(*) FROM authors WHERE source_id = :k"), {"k": key}) == 1


def test_a_book_is_never_left_without_an_author(world):
    book = world.book("Only One", world.author("Pat Writer"))
    with pytest.raises(ValueError):
        world.write({"book_id": book.id, "field": "authors", "old": [book.authors[0].id], "new": []})


def test_an_authors_garbled_or_foreign_script_name_is_corrected_everywhere(world):
    person = world.author("川口俊和")
    book = world.book("Before the Coffee Gets Cold", person)
    old = person.name
    assert world.write({"book_id": person.id, "field": "author_name", "old": old, "new": f"Toshikazu Kawaguchi {world.token}"}) == 1
    assert world.names(book) == ["Toshikazu Kawaguchi"]
    world.cleanup.undo(world.factory, world.tag)
    assert world.names(book) == ["川口俊和"]
