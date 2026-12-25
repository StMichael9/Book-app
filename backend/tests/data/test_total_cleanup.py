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


# --- the plan (pure: rows, Open Library answers and hand lines in; changes out) ---------------------------------------------------------

def _row(id, title, *names, year=2001, pages=300, pop=5.0, genres=("romance",), english=None, listed=True):
    return SimpleNamespace(id=id, title=title, source_id=f"/works/OL{id}W", published_year=year, page_count=pages, bits=63, quality_score=80,
                           popularity=pop, listed=listed, english=english, genres=list(genres),
                           authors=[{"id": id * 10 + i, "key": f"/authors/OL{id}{i}A", "name": n} for i, n in enumerate(names)])


def _line(id, field, value, was=""):
    return {"source_id": f"/works/OL{id}W", "field": field, "value": str(value), "was": was}


def _editions(title, n=4, keys=(), lang="eng"):
    return [{"title": title, "languages": [{"key": f"/languages/{lang}"}], "authors": [{"key": k} for k in keys]} for _ in range(n)]


@pytest.fixture()
def total(app_modules):
    from data import total_cleanup
    return total_cleanup


def _found(plan):
    return {(c["book_id"], c["field"]): (c["old"], c["new"], c["why"]) for c in plan["corrections"]}


def test_a_hand_correction_beats_the_rule_and_a_rule_needs_editions(total):
    books = [_row(1, "Alchemik", "Paulo Coelho"), _row(2, "Alchemik Dwa", "Paulo Coelho"), _row(3, "Nie Wiem", "Paulo Coelho")]
    editions = {"/works/OL1W": _editions("The Alchemist"), "/works/OL2W": _editions("The Alchemist Two")}
    plan = total.plan_corrections(books, {}, editions, {"/works/OL1W": [_line(1, "title", "The Alchemist: By Hand"), _line(1, "published_year", 1988)]})
    assert _found(plan) == {(1, "title"): ("Alchemik", "The Alchemist: By Hand", "by_hand"), (1, "published_year"): (2001, 1988, "by_hand"),
                            (2, "title"): ("Alchemik Dwa", "The Alchemist Two", "english_editions")}


def test_a_book_already_shown_in_english_keeps_its_own_title(total):
    book = _row(1, "Преступление и наказание", "Fyodor Dostoevsky", english="Crime and Punishment")
    plan = total.plan_corrections([book], {}, {"/works/OL1W": _editions("Crime and Punishment")}, {})
    assert not plan["corrections"] and plan["unchanged"]["title:shown_in_english"] == 1


def test_authors_a_translator_goes_and_a_missing_author_is_filled(total):
    keys = ["/authors/OL10A", "/authors/OL11A"]
    books = [_row(1, "Normal People", "Sally Rooney", "Katia Benovich"), _row(2, "Nobody Named")]
    editions = {"/works/OL1W": _editions("Normal People", keys=keys[:1]) + _editions("Gente normal", 1, keys, "spa")}
    docs = {"/works/OL1W": {"author_key": ["OL10A", "OL11A"]}, "/works/OL2W": {"author_key": ["OL99A"], "author_name": ["Jane Found"]}}
    found = _found(total.plan_corrections(books, docs, editions, {}))
    assert found[(1, "authors")] == ([10, 11], [{"id": 10}], "translation_only")
    assert found[(2, "authors")] == ([], [{"key": "/authors/OL99A", "name": "Jane Found"}], "from_open_library")


def test_an_unknown_field_in_the_corrections_file_stops_the_run(total, tmp_path):
    path = tmp_path / "c.csv"
    path.write_text("source_id,field,value,was\n/works/OL1W,titel,X,Y\n", encoding="utf-8")
    with pytest.raises(ValueError):
        total.read_corrections(path)


def test_the_corrections_in_the_repository_are_well_formed(total):
    lines = [line for rows in total.read_corrections().values() for line in rows]
    assert len(lines) > 100
    for line in lines:
        assert line["source_id"].startswith(("/works/OL", "/authors/OL")) and line["value"].strip() == line["value"] != ""
        assert (line["field"] == "author_name") == line["source_id"].startswith("/authors/")
        if line["field"] in ("published_year", "page_count"):
            assert 0 < int(line["value"]) < 3000
    single = [(x["source_id"], x["field"]) for x in lines if x["field"] in ("title", "published_year", "page_count", "author_name", "delete")]
    assert len(single) == len(set(single))


def test_only_books_nobody_reads_are_deleted_and_never_a_shelved_or_unknown_one(total):
    books = [_row(1, "Unread", "A B", pop=None), _row(2, "Unread But Shelved", "A B", pop=None), _row(3, "Read After All", "A B", pop=None),
             _row(4, "Unknown To Open Library", "A B", pop=None), _row(5, "Has A Score", "A B", pop=1.0)]
    docs = {"/works/OL1W": {"readinglog_count": 0}, "/works/OL2W": {}, "/works/OL3W": {"readinglog_count": 7}, "/works/OL4W": None, "/works/OL5W": {}}
    assert total.plan_deletions(books, docs, {}, {2}) == {1: "no_readers"}
    assert [p[0] for p in total.plan_popularity(books, docs)] == [3]


def test_a_knock_off_is_deleted_unless_shelved(total):
    books = [_row(1, "Atomic Habits", "James Clear", year=2018, pages=320, pop=12.0, genres=("self_help",)),
             _row(2, "Atomic Habits", "Phil Graham", year=2019, pages=90, pop=1.0, genres=("self_help",))]
    assert total.plan_deletions(books, {}, {}, set()) == {2: "knock_off"}
    assert total.plan_deletions(books, {}, {}, {2}) == {}


def test_a_garbled_author_name_loses_its_control_characters_but_never_becomes_empty(total):
    authors = {1: {"source_id": "/authors/OL1A", "name": "Jos\x1a Saramago"}, 2: {"source_id": "/authors/OL2A", "name": "\x1a\x1a \x1a"},
               3: {"source_id": "/authors/OL3A", "name": "老子"}, 4: {"source_id": None, "name": "Fine Name"}}
    hand = {"/authors/OL3A": [{"source_id": "/authors/OL3A", "field": "author_name", "value": "Lao Tzu", "was": "老子"}]}
    assert {c["book_id"]: c["new"] for c in total.plan_author_names(authors, hand)} == {1: "Jos Saramago", 3: "Lao Tzu"}


# --- applying the one file ----------------------------------------------------------------------------------------------------------------

def test_the_change_file_is_applied_whole_or_not_at_all(world, monkeypatch):
    from data import catalogue_clean
    keep, gone = world.book("Alchemik", world.author("Paulo Coelho")), world.book("Unread", world.author("Pat Writer"))
    changes = {"version": 1, "tag": world.tag, "merges": [], "years": [], "popularity": [], "descriptions": [], "popularity_refresh": [[keep.id, 9.5]],
               "corrections": [{"book_id": keep.id, "field": "title", "old": "Alchemik", "new": "The Alchemist", "bits": 63, "why": "t"}],
               "deletes": [{"id": gone.id, "source_id": gone.source_id, "title": "Unread", "reason": "no_readers"}]}
    keep_id, gone_id = keep.id, gone.id
    row = lambda i: world.db.execute(text("SELECT title, popularity FROM books WHERE id = :i"), {"i": i}).first()
    bad = lambda right: {"passed": 1, "failed": [] if right else [{"title": "Dune", "author": "Frank Herbert"}], "unverified": {"passed": 0, "failed": []}}
    engine = world.factory.kw["bind"]

    answers = iter([bad(True), bad(False)])                                     # a famous book would break: nothing at all is written
    monkeypatch.setattr(catalogue_clean, "_famous_books", lambda conn: next(answers))
    with pytest.raises(RuntimeError), engine.begin() as conn:
        catalogue_clean.apply_changes(conn, changes)
    world.db.rollback()
    assert tuple(row(keep_id)) == ("Alchemik", 5.0) and row(gone_id) is not None

    monkeypatch.setattr(catalogue_clean, "_famous_books", lambda conn: bad(True))
    with engine.begin() as conn:
        first = catalogue_clean.apply_changes(conn, changes)
    world.db.rollback()
    assert (first["corrected"], first["deleted"], first["popularity_refreshed"]) == (1, 1, 1)
    assert tuple(row(keep_id)) == ("The Alchemist", 9.5) and row(gone_id) is None
    with engine.begin() as conn:                                                # a second run changes nothing
        again = catalogue_clean.apply_changes(conn, changes)
    assert (again["corrected"], again.get("deleted", 0), again["popularity_refreshed"]) == (0, 0, 0)


@pytest.mark.parametrize("name,wanted", [
    ("MacDonald, Margaret Read.", "Margaret Read MacDonald"), ("Paul Davis (1981-)", "Paul Davis"), ("Knapp, Caroline, d.2002", "Caroline Knapp"),
    ("Peter S. Rose, 3rd edition", "Peter S. Rose"), ("Anonymous", "Anonymous"), ("John House", "John House"),
    ("ICVS 2001 (2001 Vancouver, B.C.)", None), ("International Conference, ITS (4th 1998 San Antonio, Tex.)", None), ("Various", None),
    ("DK Publishing", None), ("", None),
])
def test_only_a_person_or_a_real_body_becomes_the_missing_author(total, name, wanted):
    assert total.credible_author(name) == wanted


def test_the_packed_file_names_no_deleted_book_and_reads_back(total, tmp_path):
    from data import catalogue_clean
    changes = {"version": 1, "tag": "t", "facts": {"x": 1}, "years": [], "popularity": [], "descriptions": [], "popularity_refresh": [],
               "corrections": [{"book_id": 1, "field": "title", "old": "Alchemik", "new": "The Alchemist", "bits": 1, "title": "Alchemik", "authors": "P C", "why": "w"}],
               "deletes": [{"id": 9, "source_id": "/works/OL9W", "title": "Unread Book", "reason": "no_readers"}],
               "merges": [{"keep": 1, "keep_source": "/works/OL1W", "keep_title": "K", "drops": [{"id": 2, "source_id": "/works/OL2W", "title": "D"}]}],
               "author_merges": []}
    path = tmp_path / "c.json.gz"
    path.write_bytes(total.pack(changes))
    back = catalogue_clean.read_changes(str(path))
    assert "Unread Book" not in str(back) and back["deletes"] == [{"id": 9, "source_id": "/works/OL9W"}]
    assert back["corrections"][0]["new"] == "The Alchemist" and back["merges"][0]["drops"] == [{"id": 2, "source_id": "/works/OL2W"}]
    assert total.pack(changes) == path.read_bytes()                          # the same plan always gives the same file


def test_the_temporary_indexes_exist_during_the_run_and_never_after_it(world):
    from data import catalogue_clean
    engine = world.factory.kw["bind"]

    def there():
        with engine.connect() as conn:
            return len(conn.execute(text("SELECT 1 FROM pg_indexes WHERE indexname LIKE 'tmp_cleanup%'")).all())

    world.db.rollback()
    with pytest.raises(RuntimeError), catalogue_clean.temporary_indexes(engine):
        assert there() == 2
        raise RuntimeError("the apply failed")
    assert there() == 0


@pytest.mark.parametrize("famous,name,same", [("John Milton", "John Milton", True), ("John Milton", "Giles Milton", False), ("H. G. Wells", "G. G. Wells", False),
                                              ("Homer", "Homer", True), ("Jerome K. Jerome", "Jerome Klapka Jérôme", True), ("Leo Tolstoy", "Lev Tolstoy", True)])
def test_a_famous_book_s_facts_go_to_its_author_only(famous, name, same):
    from data import total_cleanup
    assert total_cleanup._wrote(famous, name) is same


def test_a_classic_hidden_by_mistake_comes_back(world, total, monkeypatch):
    from data import catalogue_clean
    old, hidden = world.book("Sense and Sensibility", world.author("Jane Austen")), world.book("The Very Hungry Caterpillar", world.author("Eric Carle"))
    old_id, hidden_id, key, hidden_key = old.id, hidden.id, f"/works/OL{old.id}999W", hidden.source_id
    world.db.execute(text("UPDATE books SET source_id = NULL, page_count = NULL, popularity = NULL WHERE id = :i"), {"i": old_id})
    world.db.execute(text("UPDATE books SET quality_score = 0 WHERE id = :i"), {"i": hidden_id})
    world.db.commit()
    engine = world.factory.kw["bind"]
    with engine.connect() as conn:
        books = [b for b in conn.execute(total.BOOKS).all() if b.id in (old_id, hidden_id)]
    line = lambda field, value="": [{"source_id": "", "field": field, "value": value, "was": ""}]
    shown = total.plan_shown_again(books, {key: {"number_of_pages_median": 352, "readinglog_count": 1369}}, {key: line("adopt", str(old_id)), hidden_key: line("relist")})
    monkeypatch.setattr(catalogue_clean, "_famous_books", lambda conn: {"passed": 1, "failed": [], "unverified": {"passed": 0, "failed": []}})
    changes = {"version": 1, "tag": world.tag, "deletes": [], "merges": [], "years": [], "popularity": [], "descriptions": []} | shown
    with engine.begin() as conn:
        first = catalogue_clean.apply_changes(conn, changes)
        listed = dict(conn.execute(text("SELECT id, is_listed FROM books WHERE id = ANY(:i)"), {"i": [old_id, hidden_id]}).all())
        again = catalogue_clean.apply_changes(conn, changes)
    assert (first["adopted"], first["relisted"]) == (1, 1) and listed == {old_id: True, hidden_id: True}
    assert (again["adopted"], again["relisted"]) == (0, 0)
