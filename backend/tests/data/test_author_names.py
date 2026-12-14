"""Author names clean-up: N1 ("Surname, Given"), N2 (brackets), the skips, the merge into an existing author, the source_managed_name flip,
the undo round trip, a dry run that writes nothing, and the import-side cleaner."""
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker


# --- the rules (pure) -----------------------------------------------------------------------------------------------

@pytest.fixture()
def fix(app_modules):
    from data import cleaner
    return cleaner.fix_author_name


@pytest.mark.parametrize("raw,expected,rules", [
    ("Gazzaniga, Michael S.", "Michael S. Gazzaniga", ["N1"]),
    ("Wright, Tom", "Tom Wright", ["N1"]),
    ("O'Brien, Flann", "Flann O'Brien", ["N1"]),
    ("Michael Dobbs (historian)", "Michael Dobbs", ["N2"]),
    ("America's Test Kitchen (Firm)", "America's Test Kitchen", ["N2"]),
    ("Somebody Else (conflated)", "Somebody Else", ["N2"]),
    ("Jane Doe (Chef)", "Jane Doe", ["N2"]),
    ("Jane Doe (Editor)", "Jane Doe", ["N2"]),
    ("Foo Bar (Spirit)", "Foo Bar", ["N2"]),
    ("Foo Bar (1950- )", "Foo Bar", ["N2"]),
    ("Foo Bar (1906-1977)", "Foo Bar", ["N2"]),
    ("H. M. (Helen Mary) Hoover", "H. M. Hoover", ["N2"]),
    ("Haruki Murakami (村上 春樹)", "Haruki Murakami", ["N2"]),
    ("Campbell, John L. (Investigator)", "John L. Campbell", ["N2", "N1"]),     # N2 first, then N1
    ("Collin, Claude.", "Claude Collin", ["N1"]),                                # a trailing period on a name word goes ...
    ("Li, Bihua.", "Bihua Li", ["N1"]),
    ("Gazzaniga, John L.", "John L. Gazzaniga", ["N1"]),                         # ... an initial keeps its period
    ("Pope-Hennessy, James.", "James Pope-Hennessy", ["N1"]),                    # title words are whole tokens, not hyphen parts
    ("Alan L. (Lincoln) Ryave", "Alan L. Ryave", ["N2"]),                        # a one-word bracket between name tokens
    ("Patricia (Trish) A. Hatch", "Patricia A. Hatch", ["N2"]),
    ("Bob (Robert) Smith", "Bob Smith", ["N2"]),
    ("Carr, John Dickson (1906-1977)", "John Dickson Carr", ["N2", "N1"]),
])
def test_the_rules_rewrite_these_names(fix, raw, expected, rules):
    assert fix(raw) == (expected, rules, None)


@pytest.mark.parametrize("raw,reason", [
    ("Hubert Selby, Jr.", "suffix"),
    ("Smith, John Jr", "suffix"),
    ("Smith, John, Jr.", "more_than_one_comma"),
    ("Byron, Lord George", "title_word"),
    ("Doyle, Sir Arthur", "title_word"),
    ("Penguin, Inc.", "organisation"),
    ("Harvard, University Press", "organisation"),
    ("Smith & Jones, Bob", "list_of_people"),
    ("Smith, Anna and Bob", "list_of_people"),
    ("Smith, A B C D E", "given_part_length"),
    ("Dianne, Ph.D. Bradley", "degree"),
    ("M.S., Marcia H. Pimentel", "degree"),
    ("Doe, Jane RN", "degree"),
    ("Doe, Jane, LCSW", "degree"),
    ("Doe, Jane DDS", "degree"),
    ("Doe, Jane JD", "degree"),
    ("Doe, Jane Esq", "degree"),
    ("Doe, Jane B.A.", "degree"),
    ("Doe, Jane CMT", "degree"),
    ("Doe, Jane M.A.", "degree"),
    ("LFCS \u02bc97 (4th 1997 Yaroslavl\u02b9, Russia (City))", "brackets"),
    ("Jane Doe (historian", "brackets"),
    ("Jane Doe historian)", "brackets"),
    ("Smith, John MD", "degree"),
    ("Dr. Jane Roe", "degree"),
    ("Roe, Prof. Jane", "degree"),
    ("Roe, Priv.-Doz. Jane", "degree"),
    ("Jones, John MBA", "degree"),
    ("Smith, Pope John", "title_word"),
    ("International Conference, ITS", "organisation"),
    ("Workshop on Words, Ann", "organisation"),
    ("Acme, Symposium", "organisation"),
    ("Acme Congress, Ltd", "organisation"),
    ("Acme, Inc", "organisation"),
    ("Acme, LTD.", "organisation"),
    ("Convegno, Ann", "organisation"),
    ("Doyle, Arthur Conan (Sir)", "unknown_bracket"),
    ("(editor)", "empty_after_bracket"),
    ("X (editor)", "empty_after_bracket"),
])
def test_the_rules_leave_these_names_alone_and_say_why(fix, raw, reason):
    new, rules, skip = fix(raw)
    assert (new, rules, skip) == (raw, [], reason)


def test_a_name_that_needs_no_rule_comes_back_unchanged_and_the_import_cleaner_keeps_it(app_modules):
    from data import cleaner
    assert cleaner.fix_author_name("Hubert Selby Jr.") == ("Hubert Selby Jr.", [], None)
    assert cleaner.clean_author_name("Hubert Selby, Jr.") == "Hubert Selby, Jr."         # a skipped name is stored as given
    assert cleaner.clean_author_name("Gazzaniga, Michael S.") == "Michael S. Gazzaniga"
    assert cleaner.clean_author_name("Michael Dobbs (historian)") == "Michael Dobbs"
    assert cleaner.clean_author_name(None) == "" and cleaner.clean_author_name("James Clear") == "James Clear"


# --- the script ------------------------------------------------------------------------------------------------------

@pytest.fixture()
def world(db_session, app_modules):
    from data import author_merge, author_names
    models = app_modules["models"]
    made = {"books": [], "authors": []}
    w = SimpleNamespace(db=db_session, models=models, module=author_names, merge_module=author_merge,
                        factory=sessionmaker(bind=app_modules["database"].engine))
    token = uuid.uuid4().hex[:8]

    def author(name, key=None, managed=False):
        item = models.Author(name=name, source_id=key, source_managed_name=managed)
        db_session.add(item)
        db_session.commit()
        made["authors"].append(item.id)
        return SimpleNamespace(id=item.id, name=name)

    def key():
        return f"/authors/OLN{uuid.uuid4().int % 10 ** 7}A"

    def book(title, authors):
        item = models.Book(title=f"{title} {token}", description="d", source_id=f"/works/OLN{uuid.uuid4().hex[:6]}W")
        item.authors = [db_session.get(models.Author, a.id) for a in authors]
        db_session.add(item)
        db_session.commit()
        made["books"].append(item.id)
        return item

    def go(**kwargs):
        """Limit a run to the authors this test made (the rest of the shared test database is not touched)."""
        return w.module.run(w.factory, author_ids=list(made["authors"]), **kwargs)

    def row(a):
        db_session.rollback()
        return db_session.execute(text("SELECT name, source_managed_name FROM authors WHERE id = :i"), {"i": a.id}).one_or_none()

    w.author, w.key, w.book, w.go, w.row = author, key, book, go, row
    w.links = lambda book_id: [r[0] for r in db_session.execute(text("SELECT author_id FROM book_authors WHERE book_id = :b ORDER BY author_id"), {"b": book_id})]
    yield w
    db_session.rollback()
    db_session.execute(text("DELETE FROM catalogue_import_issues WHERE code IN ('author_name', 'author_merge')"))
    for book_id in made["books"]:
        obj = db_session.get(models.Book, book_id)
        if obj is not None:
            db_session.delete(obj)
    db_session.commit()
    for author_id in made["authors"]:
        obj = db_session.get(models.Author, author_id)
        if obj is not None:
            db_session.delete(obj)
    db_session.commit()


def test_a_dry_run_reports_and_writes_nothing(world):
    a = world.author("Gazzaniga, Michael S.", world.key(), managed=True)
    b = world.author("Jane Doe (Chef)")
    report = world.go()
    assert report["applied"] is False and report["counts"]["renamed"] == 2
    assert report["counts"]["rules"] == {"N1": 1, "N2": 1}
    assert world.row(a) == ("Gazzaniga, Michael S.", True) and world.row(b) == ("Jane Doe (Chef)", False)
    assert world.db.scalar(text("SELECT count(*) FROM catalogue_import_issues WHERE code = 'author_name'")) == 0
    assert "Gazzaniga, Michael S. -> Michael S. Gazzaniga" in world.module.markdown(report)


def test_apply_renames_and_stops_the_open_library_import_putting_the_old_name_back(world):
    keyed = world.author("Gazzaniga, Michael S.", world.key(), managed=True)
    plain = world.author("Jane Doe (Chef)")
    both = world.author("Campbell, John L. (Investigator)")
    report = world.go(apply=True, tag="t-rename")
    assert report["renamed_now"] == 3 and report["merged_now"] == 0
    assert world.row(keyed) == ("Michael S. Gazzaniga", False)           # source_managed_name flipped to false
    assert world.row(plain) == ("Jane Doe", False) and world.row(both) == ("John L. Campbell", False)
    logged = world.db.scalar(text("SELECT count(*) FROM catalogue_import_issues WHERE code = 'author_name' AND detail LIKE '{\"tag\":\"t-rename\"%'"))
    assert logged == 3


def test_a_skipped_name_is_reported_and_not_changed(world):
    selby = world.author("Hubert Selby, Jr.")
    org = world.author("Acme Press, Inc.")
    odd = world.author("Pat Lee (Sir)")
    report = world.go(apply=True, tag="t-skip")
    assert report["counts"]["renamed"] == 0
    assert report["counts"]["skip_reasons"] == {"suffix": 1, "organisation": 1, "unknown_bracket": 1}
    assert [world.row(a)[0] for a in (selby, org, odd)] == ["Hubert Selby, Jr.", "Acme Press, Inc.", "Pat Lee (Sir)"]
    md = world.module.markdown(report)
    assert "### suffix (1)" in md and "Hubert Selby, Jr." in md


def test_the_renamed_author_merges_into_the_existing_one_when_they_share_a_book(world):
    clean = world.author("Michael Gazzaniga", world.key(), managed=True)       # the keyed, existing author
    messy = world.author("Gazzaniga, Michael")                                 # the old, keyless spelling
    shared = world.book("Shared", [clean, messy])
    only_messy = world.book("Only messy", [messy])
    report = world.go(apply=True, tag="t-merge")
    assert report["counts"]["merges"] == 1 and report["merged_now"] == 1 and report["renamed_now"] == 0   # no rename: it disappears
    assert world.row(messy) is None and world.row(clean) == ("Michael Gazzaniga", True)   # the keyed author keeps its managed name
    assert world.links(shared.id) == [clean.id] and world.links(only_messy.id) == [clean.id]
    assert "Every merge" in world.module.markdown(report)


def test_a_keyed_author_that_needs_the_rename_wins_the_merge_and_takes_the_clean_name(world):
    keyed = world.author("Gazzaniga, Michael", world.key(), managed=True)
    plain = world.author("Michael Gazzaniga")
    shared = world.book("Shared", [keyed, plain])
    world.go(apply=True, tag="t-keyed")
    assert world.row(plain) is None
    assert world.row(keyed) == ("Michael Gazzaniga", False) and world.links(shared.id) == [keyed.id]


def test_the_same_name_without_a_shared_book_is_a_different_person_and_stays_apart(world):
    first = world.author("Smith, John")
    second = world.author("John Smith")
    world.book("A", [first])
    world.book("B", [second])
    report = world.go(apply=True, tag="t-apart")
    assert report["counts"]["merges"] == 0 and world.row(first) == ("John Smith", False) and world.row(second) == ("John Smith", False)


def test_two_keys_are_never_merged(world):
    a = world.author("Gazzaniga, Michael", world.key(), managed=True)
    b = world.author("Michael Gazzaniga", world.key(), managed=True)
    world.book("Shared", [a, b])
    report = world.go(apply=True, tag="t-keys")
    assert report["counts"]["merges"] == 0 and report["counts"]["skip_reasons"] == {"both_keyed": 1}
    assert world.row(a) == ("Michael Gazzaniga", False) and world.row(b) == ("Michael Gazzaniga", True)   # renamed, not merged: reported


def test_undo_round_trip_restores_names_flags_and_merged_authors(world):
    keyed = world.author("Gazzaniga, Michael S.", world.key(), managed=True)
    plain = world.author("Jane Doe (Chef)")
    clean = world.author("Ada Lovelace", world.key(), managed=True)
    messy = world.author("Lovelace, Ada")
    solo = world.book("Solo", [keyed])
    shared = world.book("Lovelace book", [clean, messy])
    world.go(apply=True, tag="t-undo")
    assert world.row(messy) is None and world.row(keyed) == ("Michael S. Gazzaniga", False)
    result = world.module.undo(world.factory, "t-undo")
    assert result["authors_restored"] == 1 and result["names_restored"] == 2 and result["names_left_as_edited"] == 0
    assert world.row(keyed) == ("Gazzaniga, Michael S.", True) and world.row(plain) == ("Jane Doe (Chef)", False)
    assert world.row(messy) == ("Lovelace, Ada", False) and world.links(shared.id) == sorted([clean.id, messy.id])
    assert world.links(solo.id) == [keyed.id]
    assert world.db.scalar(text("SELECT count(*) FROM catalogue_import_issues WHERE code IN ('author_name', 'author_merge')")) == 0


def test_undo_leaves_a_name_someone_edited_since(world):
    a = world.author("Wright, Tom")
    world.go(apply=True, tag="t-edited")
    world.db.execute(text("UPDATE authors SET name = 'Tom Wright II' WHERE id = :i"), {"i": a.id})
    world.db.commit()
    result = world.module.undo(world.factory, "t-edited")
    assert result["names_restored"] == 0 and result["names_left_as_edited"] == 1 and world.row(a)[0] == "Tom Wright II"


def test_a_bad_tag_is_refused(world):
    with pytest.raises(ValueError):
        world.module.run(world.factory, apply=True, tag="no spaces allowed")
    with pytest.raises(ValueError):
        world.module.undo(world.factory, "bad tag")


# --- import side: new names come in clean ----------------------------------------------------------------------------

def test_the_gate_cleans_author_names_before_it_vets_a_work(db_session, app_modules):
    from services import catalogue_gate
    work = {"source_id": "/works/OL9001W", "title": "A Zxqv Test Of Names", "authors": ["Gazzaniga, Michael S.", "Jane Doe (Chef)"],
            "author_keys": ["/authors/OL90011A", "/authors/OL90012A"], "description": "Plain text.",
            "cover_image_url": "https://covers.openlibrary.org/b/id/1-L.jpg", "published_year": 2010, "page_count": 321,
            "isbns": ["9780306406157"], "edition_key": "/books/OL9001M", "author_support": {"Gazzaniga, Michael S.": 1.0, "Jane Doe (Chef)": 1.0}}
    verdict = catalogue_gate.vet(db_session, work)
    assert isinstance(verdict, catalogue_gate.Accepted)
    assert verdict.work["authors"] == ["Michael S. Gazzaniga", "Jane Doe"]


def test_a_staged_batch_loads_clean_author_names(db_session, app_modules):
    from data import stage_batch
    m = app_modules["models"]
    db_session.execute(text("DELETE FROM books WHERE source_id = '/works/OL990077W'"))
    db_session.execute(text("DELETE FROM authors WHERE name IN ('Ada Quill', 'Quill, Ada', 'Ben Rowe')"))
    db_session.commit()
    record = {"source_id": "/works/OL990077W", "title": "Clean Names", "subtitle": None, "description": "d", "published_year": 2020,
              "cover_image_url": None, "page_count": 100, "isbn13": None, "source_managed_fields": 0, "popularity": None,
              "quality_score": None, "added_via": "test", "added_at": "2026-01-01T00:00:00+00:00",
              "authors": [{"key": None, "name": "Quill, Ada"}, {"key": None, "name": "Ben Rowe (historian)"}], "tags": [], "edition": None}
    try:
        stage_batch.load_batch(db_session.connection(), [record], max_mb=10**9)
        db_session.commit()
        book = db_session.query(m.Book).filter(m.Book.source_id == "/works/OL990077W").one()
        assert sorted(a.name for a in book.authors) == ["Ada Quill", "Ben Rowe"]
    finally:
        db_session.rollback()
        db_session.execute(text("DELETE FROM books WHERE source_id = '/works/OL990077W'"))
        db_session.execute(text("DELETE FROM authors WHERE name IN ('Ada Quill', 'Ben Rowe')"))
        db_session.commit()


def test_a_conference_with_a_bracket_is_never_reordered_and_the_script_leaves_it_alone(fix, world):
    raw = "International Conference, ITS (4th 1998)"
    new, rules, skip = fix(raw)
    assert skip == "organisation" and new == "International Conference, ITS" and "N1" not in rules     # at most the bracket goes
    a = world.author(raw)
    report = world.go(apply=True, tag="t-conf")
    assert report["counts"]["renamed"] == 0 and report["counts"]["skip_reasons"] == {"organisation": 1} and world.row(a)[0] == raw


def test_a_bracket_followed_by_a_full_stop_leaves_no_stray_space(fix):
    assert fix("Computer Digital Forensics (2005 Orlando, Fla.).") == ("Computer Digital Forensics.", ["N2"], None)
    assert fix("Jane Doe (Chef) .")[0] == "Jane Doe."


def test_the_final_guard_refuses_a_rewrite_that_would_be_unsafe(fix):
    # N1 of this would leave an unbalanced quote and a leading comma in the result
    assert fix('Doe, Jane "Jay') == ('Doe, Jane "Jay', [], "unsafe_result")
    from data import cleaner
    assert not cleaner._safe_result("Jane (Doe)") and not cleaner._safe_result("Jane Doe,") and not cleaner._safe_result(", Jane")
    assert not cleaner._safe_result('Jane "Doe') and not cleaner._safe_result("Jane Doe MD") and cleaner._safe_result("John L. Campbell")
