"""Import quality: author keys in the stored form, genre tags, English editions with ISBNs, English-first titles, UTF-8 files.

Open Library is never called: search results are built by hand.
"""
import json
import sys

import pytest
from sqlalchemy import delete, select

from tests.test_stage_batch import _forget, staged  # noqa: F401  (the fixture and its clean-up)


@pytest.fixture(autouse=True)
def _bound_modules(app_modules):
    """Import the app's modules only after the test database is bound (importing them at collection binds the wrong one)."""


def doc(**over):
    base = {"key": "/works/OL9100W", "title": "Atomic Habits", "author_name": ["James Clear"], "author_key": ["OL9100A"],
            "cover_i": 1234, "first_publish_year": 2018, "number_of_pages_median": 320, "language": ["spa", "eng"],
            "subject": ["Habit", "Self-help", "Psychology", "Personal Growth", "Business"],
            "isbn": ["9789585000001"],
            "editions": {"docs": [
                {"key": "/books/OL9100M", "title": "Hábitos atómicos", "language": ["spa"], "isbn": ["9789585000001"]},
                {"key": "/books/OL9101M", "title": "Atomic Habits", "language": ["eng"],
                 "isbn": ["1847941834", "9781847941831"], "number_of_pages": 306}]}}
    base.update(over)
    return base


# --- defect 1: author keys --------------------------------------------------------------------------------------

def test_an_author_key_always_comes_out_in_the_stored_form():
    from data import clean
    assert clean.author_key("OL7422948A") == "/authors/OL7422948A"
    assert clean.author_key("/authors/OL7422948A") == "/authors/OL7422948A"
    assert clean.author_key({"author": {"key": "OL7A"}}) == "/authors/OL7A"
    assert clean.author_key("not a key") is None and clean.author_key("/works/OL1W") is None


def test_a_search_result_gives_stored_form_author_keys():
    from services import catalogue_resolver
    work = catalogue_resolver.work_from_doc(doc(), None)
    assert work["author_keys"] == ["/authors/OL9100A"]


@pytest.fixture()
def clean_up(db_session, app_modules):
    yield
    m = app_modules["models"]
    db_session.rollback()
    db_session.execute(delete(m.Book).where(m.Book.source_id.like("/works/OL91%W")))
    db_session.execute(delete(m.Author).where(m.Author.source_id.in_(["/authors/OL9100A", "OL9100A", "/authors/OL9102A", "OL9102A"])))
    db_session.commit()


def promoted(db, **over):
    from services import catalogue_gate, catalogue_resolver
    work = catalogue_resolver.work_from_doc(doc(**over), None)
    verdict = catalogue_gate.vet(db, work)
    assert isinstance(verdict, catalogue_gate.Accepted), verdict
    book_id = catalogue_gate.promote(db, verdict.work)
    db.commit()
    return book_id


def test_promote_reuses_an_author_held_under_the_stored_key(db_session, app_modules, clean_up):
    m = app_modules["models"]
    existing = m.Author(source_id="/authors/OL9100A", name="James Clear", source_managed_name=True)
    db_session.add(existing)
    db_session.commit()
    book_id = promoted(db_session)
    assert [a.id for a in db_session.get(m.Book, book_id).authors] == [existing.id]
    assert len(db_session.scalars(select(m.Author).where(m.Author.source_id.in_(["/authors/OL9100A", "OL9100A"]))).all()) == 1


def test_promote_reuses_an_author_held_under_a_bare_key(db_session, app_modules, clean_up):
    m = app_modules["models"]
    bare = m.Author(source_id="OL9100A", name="James Clear", source_managed_name=True)
    db_session.add(bare)
    db_session.commit()
    book_id = promoted(db_session)
    assert [a.id for a in db_session.get(m.Book, book_id).authors] == [bare.id]
    assert len(db_session.scalars(select(m.Author).where(m.Author.source_id.in_(["/authors/OL9100A", "OL9100A"]))).all()) == 1


def test_a_new_author_is_stored_with_the_stored_form_key(db_session, app_modules, clean_up):
    m = app_modules["models"]
    book_id = promoted(db_session)
    assert [a.source_id for a in db_session.get(m.Book, book_id).authors] == ["/authors/OL9100A"]


def test_a_batch_with_bare_keys_loads_onto_the_existing_author(staged, db_session, app_modules):  # noqa: F811
    from data import stage_batch
    m = app_modules["models"]
    records, _mark = staged
    _forget(db_session, m)
    for record in records:
        for author in record["authors"]:
            if author["key"]:
                author["key"] = author["key"].removeprefix("/authors/")          # the bare form a batch can carry
    held = m.Author(source_id="/authors/OL990001A", name="Keyed Author", source_managed_name=True)
    db_session.add(held)
    db_session.commit()
    counts = stage_batch.load_batch(db_session.connection(), records, max_mb=10**9)
    db_session.commit()
    assert counts["books"] == 1 and counts["new_authors"] == 1          # only the keyless author is new
    book = db_session.scalar(select(m.Book).where(m.Book.source_id == "/works/OL990001W"))
    assert held.id in {a.id for a in book.authors}
    assert db_session.scalars(select(m.Author).where(m.Author.source_id.in_(["/authors/OL990001A", "OL990001A"]))).all() == [held]


def test_a_batch_bare_key_is_stored_in_the_stored_form(staged, db_session, app_modules):  # noqa: F811
    from data import stage_batch
    m = app_modules["models"]
    records, _mark = staged
    _forget(db_session, m)
    for record in records:
        for author in record["authors"]:
            if author["key"]:
                author["key"] = author["key"].removeprefix("/authors/")
    stage_batch.load_batch(db_session.connection(), records, max_mb=10**9)
    db_session.commit()
    assert db_session.scalar(select(m.Author.source_id).where(m.Author.name == "Keyed Author")) == "/authors/OL990001A"


# --- defect 2: genre tags ---------------------------------------------------------------------------------------

def test_a_book_from_a_search_result_gets_genre_tags(db_session, app_modules, clean_up):
    m = app_modules["models"]
    book_id = promoted(db_session, subject=["Fantasy fiction", "Horror tales"])      # author_key is bare, as Open Library sends it
    assert "fantasy" in {t.name for t in db_session.get(m.Book, book_id).tags}


def test_tags_do_not_depend_on_the_author_key(db_session, app_modules, clean_up):
    m = app_modules["models"]
    book_id = promoted(db_session, key="/works/OL9103W", author_key=[], subject=["Fantasy fiction", "Horror tales"])
    assert "fantasy" in {t.name for t in db_session.get(m.Book, book_id).tags}


# --- defect 3: editions and ISBNs ---------------------------------------------------------------------------------

def test_the_english_edition_supplies_the_isbns_and_the_edition_key():
    from services import catalogue_resolver
    work = catalogue_resolver.work_from_doc(doc(), None)
    assert work["edition_key"] == "/books/OL9101M" and work["isbns"] == ["9781847941831"]
    assert work["english"] is True and work["edition_languages"] == ["eng"]


def test_an_english_edition_without_an_isbn_does_not_borrow_another_editions(db_session):
    from services import catalogue_resolver
    d = doc()
    d["editions"]["docs"] = [{"key": "/books/OL9101M", "title": "Atomic Habits", "language": ["eng"]}]
    work = catalogue_resolver.work_from_doc(d, None)
    assert work["edition_key"] == "/books/OL9101M" and work["isbns"] == []


def test_an_english_edition_with_an_isbn_wins_over_one_without(db_session):
    from services import catalogue_resolver
    d = doc()
    d["editions"]["docs"].insert(0, {"key": "/books/OL9109M", "title": "Atomic Habits", "language": ["eng"]})
    assert catalogue_resolver.work_from_doc(d, None)["edition_key"] == "/books/OL9101M"


def test_promote_creates_the_edition_and_its_isbns(db_session, app_modules, clean_up):
    m = app_modules["models"]
    book_id = promoted(db_session)
    book = db_session.get(m.Book, book_id)
    assert book.preferred_edition_id is not None and book.isbn13 == "9781847941831"
    edition = db_session.get(m.Edition, book.preferred_edition_id)
    assert edition.source_id == "/books/OL9101M" and edition.languages == ["eng"]
    assert db_session.scalars(select(m.EditionISBN.isbn13).where(m.EditionISBN.edition_id == edition.id)).all() == ["9781847941831"]
    from services import catalogue_resolver
    assert catalogue_resolver.book_for_isbn(db_session, "9781847941831") == book_id        # a barcode scan finds it


# --- defect 4: English first -------------------------------------------------------------------------------------

def test_the_english_edition_title_replaces_a_foreign_work_title(db_session, app_modules, clean_up):
    m = app_modules["models"]
    book_id = promoted(db_session, title="Hábitos atómicos")
    assert db_session.get(m.Book, book_id).title == "Atomic Habits"


def test_a_work_with_no_english_edition_is_rejected(db_session):
    from services import catalogue_gate, catalogue_resolver
    work = catalogue_resolver.work_from_doc(doc(title="Psicología oscura", language=["spa"], editions={"docs": []}), None)
    assert work["english"] is False
    verdict = catalogue_gate.vet(db_session, work)
    assert isinstance(verdict, catalogue_gate.Rejected) and verdict.reason == "not_english"


def test_a_result_without_language_information_is_not_judged():
    from services import catalogue_resolver
    d = doc()
    del d["language"], d["editions"]
    assert catalogue_resolver.work_from_doc(d, None)["english"] is None


def test_the_searches_ask_for_english_editions():
    from data import modern_import, top_up
    from services import catalogue_resolver
    seen = []
    original = catalogue_resolver.ol_get
    catalogue_resolver.ol_get = lambda path, params=None, timeout=None: seen.append(params) or {"docs": []}
    try:
        next(iter(modern_import.modern_batches(2016, overall_pages=1)))
        next(iter(top_up.genre_docs(5)))
    finally:
        catalogue_resolver.ol_get = original
    assert seen and all("language:eng" in p["q"] and "editions.isbn" in p["fields"] for p in seen)


# --- UTF-8 -------------------------------------------------------------------------------------------------------

def test_the_exported_batch_and_report_keep_accents(staged, db_session, app_modules, tmp_path, monkeypatch):  # noqa: F811
    from data import stage_batch
    m = app_modules["models"]
    records, mark = staged
    book = db_session.scalar(select(m.Book).where(m.Book.source_id == "/works/OL990001W"))
    book.title = "Psicología oscura — «ñandú»"
    db_session.commit()
    mark_file, batch_file, report_file = tmp_path / "mark.json", tmp_path / "batch.json", tmp_path / "report.md"
    mark_file.write_text(json.dumps(mark), encoding="utf-8")
    url = db_session.get_bind().url.render_as_string(hide_password=False)
    monkeypatch.setattr(sys, "argv", ["stage_batch", "export", "--db", url, "--watermark", str(mark_file),
                                      "--out", str(batch_file), "--report", str(report_file)])
    stage_batch.main()
    raw = batch_file.read_bytes().decode("utf-8")
    assert "Psicología oscura — «ñandú»" in raw and "\\u00" not in raw
    assert "Psicología oscura — «ñandú»" in report_file.read_text(encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["stage_batch", "load", "--db", url, "--batch", str(batch_file), "--dry-run"])
    stage_batch.main()          # reads the accented file back without error


# --- a second Open Library work for a book we already hold --------------------------------------------------------------

def test_a_second_work_for_the_same_book_and_author_is_a_duplicate_of_the_one_held(db_session, app_modules, clean_up):
    from services import catalogue_gate, catalogue_resolver
    first_id = promoted(db_session, key="/works/OL9110W", title="Atomic Habits", popularity=None)
    other = catalogue_resolver.work_from_doc(doc(key="/works/OL9111W", title="Atomic Habits", author_key=["OL9102A"],
                                                 author_name=["james  CLEAR"], isbn=[], editions={"docs": []}), None)
    verdict = catalogue_gate.vet(db_session, other)
    assert isinstance(verdict, catalogue_gate.Duplicate) and verdict.book_id == first_id


def test_the_same_title_by_another_author_is_not_a_duplicate(db_session, app_modules, clean_up):
    from services import catalogue_gate, catalogue_resolver
    promoted(db_session, key="/works/OL9112W", title="Atomic Habits")
    other = catalogue_resolver.work_from_doc(doc(key="/works/OL9113W", title="Atomic Habits", author_key=["OL9102A"],
                                                 author_name=["Someone Else"], isbn=[], editions={"docs": []}), None)
    assert isinstance(catalogue_gate.vet(db_session, other), catalogue_gate.Accepted)


def test_with_two_copies_held_the_more_popular_is_the_one_reported(db_session, app_modules, clean_up):
    m = app_modules["models"]
    from services import catalogue_resolver
    author = m.Author(name="James Clear", source_id="/authors/OL9102A")
    db_session.add(author)
    for number, popularity in ((9116, 1.0), (9117, 9.0)):
        book = m.Book(title="Verity Twin", description="d", page_count=100, published_year=2020, popularity=popularity,
                      cover_image_url="https://covers.example/x.jpg", source_id=f"/works/OL{number}W")
        book.authors.append(author)
        db_session.add(book)
    db_session.commit()
    best = db_session.scalar(m.Book.__table__.select().with_only_columns(m.Book.id).where(m.Book.source_id == "/works/OL9117W"))
    assert catalogue_resolver.book_for_title_and_author_name(db_session, "Verity Twin", ["James Clear"]) == best
