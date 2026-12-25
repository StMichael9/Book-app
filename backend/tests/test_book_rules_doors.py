"""Phase 2: every way a book comes in goes through the one rulebook (`data.book_rules`).

The saved Open Library works under tests/data/fixtures/ol drive the on-demand door (no network); the gate, the bulk merge and the
taxonomy are checked with small hand-made records. A last test fails when a door stops calling the rulebook."""
import inspect
import json
import uuid
from pathlib import Path

import pytest
from sqlalchemy import text

FIXTURES = Path(__file__).parent / "data" / "fixtures" / "ol"


def fixture(slug):
    return json.loads((FIXTURES / f"{slug}.json").read_text(encoding="utf-8"))


@pytest.fixture(autouse=True)
def _bound_modules(app_modules):
    """Import the app's modules only after the test database is bound."""


# --- taxonomy: the drama fix every importer inherits -----------------------------------------------------------------------

def test_a_bare_drama_next_to_novel_subjects_is_not_a_genre(app_modules):
    from data.taxonomy import genres_for_subjects
    assert "drama" not in genres_for_subjects(["Fiction", "Drama", "English drama", "Plays", "Social classes -- Fiction"])
    assert "drama" not in genres_for_subjects(["Novels", "Drama", "Drama (dramatic works by one author)"])


def test_a_play_keeps_drama(app_modules):
    from data.taxonomy import genres_for_subjects
    assert "drama" in genres_for_subjects(["Tragedies", "Plays", "English drama (Tragedy)", "Drama", "Shakespeare plays"])
    assert "drama" in genres_for_subjects(["Drama", "Plays"])             # no fiction subject at all: a play


def test_the_catalogue_importers_use_the_fixed_genres(app_modules):
    from data import clean, taxonomy
    assert clean.genres_for_subjects is taxonomy.genres_for_subjects          # bulk, gate and on-demand imports share one mapping


# --- the on-demand door: one edition never decides the year or the length ----------------------------------------------------

def run_isbn_door(db, monkeypatch, slug, edition):
    from services import catalogue_resolver as resolver
    data = fixture(slug)
    key = data["work"]["key"]
    author_key = data["work"]["authors"][0]["author"]["key"]
    routes = {"/isbn/9780000000002.json": {**edition, "works": [{"key": key}]}, f"{key}.json": data["work"],
              f"{author_key}.json": {"name": data["doc"]["author_name"][0]}, "/search.json": {"docs": [data["doc"]]}}
    monkeypatch.setattr(resolver, "ol_get", lambda path, params=None, **kw: routes.get(path))
    return resolver._by_isbn(db, "9780000000002", data["work"]["title"], data["doc"]["author_name"][0]).work


def test_great_expectations_by_isbn_is_1861_and_its_typical_length_not_one_editions(db_session, monkeypatch):
    work = run_isbn_door(db_session, monkeypatch, "great-expectations",
                         {"key": "/books/OL1M", "number_of_pages": 72, "publish_date": "1950", "isbn_13": ["9780000000002"]})
    assert work["published_year"] == 1861 and work["page_count"] == 482      # not the 1950 reprint, not the 72-page reader
    assert "drama" not in __import__("data.taxonomy", fromlist=["x"]).genres_for_subjects(work["subjects"])


def test_the_time_machine_by_isbn_is_not_2_pages(db_session, monkeypatch):
    work = run_isbn_door(db_session, monkeypatch, "the-time-machine", {"key": "/books/OL2M", "number_of_pages": 2, "publish_date": "2005"})
    assert 90 <= work["page_count"] <= 170 and work["published_year"] == 1895


def test_the_search_result_door_uses_the_same_rules(app_modules):
    from services import catalogue_resolver as resolver
    for slug, year, low, high in (("great-expectations", 1861, 400, 560), ("animal-farm", 1945, 100, 170), ("moby-dick", 1851, 400, 520)):
        data = fixture(slug)
        work = resolver.work_from_doc(data["doc"], data["work"])
        assert work["published_year"] == year and low <= work["page_count"] <= high, slug


def test_an_untrusted_year_never_refuses_the_book_and_is_flagged_for_review(app_modules):
    from services import catalogue_resolver as resolver
    data = fixture("middlemarch")                      # Open Library says 1800, a placeholder nothing corroborates
    work = resolver.work_from_doc(data["doc"], data["work"])
    assert work["published_year"] == 1871 and work["review_facts"] == ["published_year"]   # the rulebook's suggestion, never 1800
    assert "_fallback_year" not in work and "_fallback_pages" not in work


def test_a_readers_scan_with_untrusted_pages_still_adds_the_book_and_logs_it(db_session, monkeypatch):
    from models import Book, CatalogueImportIssue
    from services import catalogue_gate as gate
    work = run_isbn_door(db_session, monkeypatch, "the-little-prince",          # its length is not trusted by the rules
                         {"key": "/books/OL3M", "number_of_pages": 96, "publish_date": "2000", "isbn_13": ["9780000000002"]})
    assert work["page_count"] == 96 and "page_count" in work["review_facts"]
    accepted = gate.vet(db_session, work)
    assert isinstance(accepted, gate.Accepted), accepted
    book_id = gate.promote(db_session, accepted.work)
    assert db_session.get(Book, book_id).page_count == 96
    logged = db_session.query(CatalogueImportIssue).filter_by(code="review_facts").all()
    assert [row.detail for row in logged] and "page_count" in logged[-1].detail


def test_trusted_facts_are_not_flagged(db_session, monkeypatch):
    work = run_isbn_door(db_session, monkeypatch, "great-expectations",
                         {"key": "/books/OL1M", "number_of_pages": 72, "publish_date": "1950", "isbn_13": ["9780000000002"]})
    assert "review_facts" not in work


# --- the gate: held, logged with a reason, never promoted ----------------------------------------------------------------------

def good_work(**over):
    work = {"source_id": "/works/OL9001W", "title": "A Zxqv Fresh Book", "authors": ["Ann Author"], "author_keys": ["/authors/OL90009A"],
            "description": "Plain text.", "cover_image_url": "https://covers.openlibrary.org/b/id/1-L.jpg", "published_year": 2010,
            "page_count": 321, "isbns": ["9780306406157"], "edition_key": "/books/OL9001M", "english": True}
    work.update(over)
    return work


def test_the_gate_accepts_a_normal_work_and_holds_non_books(db_session):
    from services import catalogue_gate as gate
    assert isinstance(gate.vet(db_session, good_work()), gate.Accepted)
    for over, reason in (({"title": "Zxqv Proceedings of the Fourth Workshop", "authors": ["International Conference, ITS"]}, "non_book_conference"),
                         ({"title": "Zxqv Harry Potter Gift Set"}, "non_book_box_set"),
                         ({"title": "Zxqv Finger Puppet Book"}, "non_book_toy_book"),
                         ({"title": "Works [..] Zxqv", "authors": ["Charles Dickens"]}, "non_book_omnibus")):
        verdict = gate.vet(db_session, good_work(**over))
        assert isinstance(verdict, gate.Rejected) and verdict.reason == reason, (over, verdict)


def test_a_foreign_copy_of_a_work_we_hold_is_a_duplicate_not_just_foreign(db_session, app_modules):
    from services import catalogue_gate as gate
    models = app_modules["models"]
    key = f"/authors/OL{9100000 + uuid.uuid4().int % 10 ** 5}A"
    author = models.Author(name="Franz Kafkaesque", source_id=key)
    held = models.Book(title="Held English Work", source_id=f"/works/OLF{uuid.uuid4().hex[:6]}W", published_year=1915, page_count=100,
                       cover_image_url="c", authors=[author])
    db_session.add_all([author, held])
    db_session.commit()
    try:
        foreign = good_work(title="Die Verwandlung Zxqv", authors=["Franz Kafkaesque"], author_keys=[key], published_year=1915,
                            english=False, languages=["ger"], source_id="/works/OL9002W")
        assert gate.vet(db_session, foreign).reason == "foreign_duplicate"
        other_year = {**foreign, "published_year": 1999}
        assert gate.vet(db_session, other_year).reason == "not_english"
    finally:
        db_session.rollback()
        db_session.delete(db_session.get(models.Book, held.id))
        db_session.delete(db_session.get(models.Author, author.id))
        db_session.commit()


# --- the bulk door ------------------------------------------------------------------------------------------------------------

def test_the_bulk_merge_takes_the_works_length_from_its_english_editions(app_modules):
    from data import merge
    editions = [{"page_count": 72, "languages": ["/languages/eng"]}, {"page_count": 480, "languages": ["/languages/eng"]},
                {"page_count": 456, "languages": ["/languages/eng"]}, {"page_count": 999, "languages": ["/languages/fre"]}]
    assert merge.median_pages(editions) == 468                             # the 72-page reader and the French edition do not count
    assert merge.median_pages([{"page_count": 999, "languages": ["/languages/fre"]}]) is None     # one foreign edition is not the work


def test_the_bulk_merge_never_replaces_a_year_it_cannot_corroborate(app_modules):
    from data import merge
    models = app_modules["models"]
    work = type("W", (), {"published_year": 1950})()
    existing = models.Book(title="x", published_year=1861)
    assert merge.work_year_for(existing, work, [{"page_count": 1, "languages": [], "publication_date": "1950"}]) is None
    fresh = models.Book(title="y")
    assert merge.work_year_for(fresh, work, []) == 1950                    # a new book with thin evidence takes the dump's year


def test_the_bulk_merge_skips_a_non_book(app_modules):
    from data import book_rules
    assert book_rules.is_non_book("Proceedings of the Fourth Workshop", ["Workshop on Words"]) == "conference"


# --- no private copies --------------------------------------------------------------------------------------------------------

def test_every_door_calls_the_one_rulebook(app_modules):
    from data import merge, taxonomy
    from services import catalogue_gate, catalogue_resolver
    expected = {catalogue_resolver: ("book_rules.new_book_year", "book_rules.work_pages"),
                catalogue_gate: ("book_rules.is_non_book", "book_rules.foreign_duplicate_of"),
                merge: ("book_rules.work_pages", "book_rules.work_year", "book_rules.is_non_book")}
    for module, calls in expected.items():
        source = inspect.getsource(module)
        for call in calls:
            assert call in source, f"{module.__name__} no longer calls {call}"
    assert "drama_is_real" in inspect.getsource(taxonomy.rank_genres)
    assert "book_rules.work_pages" in inspect.getsource(merge.median_pages)            # delegates, no private median


def test_the_old_private_rules_are_gone(app_modules):
    from data import merge
    from services import catalogue_resolver
    assert "sorted(" not in inspect.getsource(merge.median_pages)
    assert "number_of_pages_median" not in inspect.getsource(catalogue_resolver.work_from_doc).replace("search_doc", "")
    source = inspect.getsource(catalogue_resolver._by_isbn)
    assert 'edition.get("number_of_pages")' not in source and "first_publish_date" not in source


# --- names at the door (25 Dec): the title English readers know, and the real author -------------------------------------------------------

def _named_work(db, monkeypatch, slug, first_edition_title, editions=True):
    """What the top-up and the "more books" search store: the search result offers one English edition, whichever comes first."""
    from services import catalogue_resolver as resolver
    data = fixture(slug)
    key, asked = data["work"]["key"], []
    doc = {**data["doc"], "editions": {"docs": [{"key": "/books/OL1M", "title": first_edition_title, "language": ["eng"], "isbn": ["9780000000002"]}]}}

    def get(path, params=None, **kw):
        asked.append(path)
        if path == f"{key}/editions.json":
            if not editions:
                raise resolver.OpenLibraryUnavailable("503")
            return {"entries": data["editions"]}
        return data["work"] if path == f"{key}.json" else None

    monkeypatch.setattr(resolver, "ol_get", get)
    return resolver.work_by_key(db, key, doc=doc), asked, key


def _stored_title(work):
    from data import cleaner
    return cleaner.clean_title(work["title"], work["authors"], work["edition_titles"])       # exactly what the gate does


@pytest.mark.parametrize("slug,first_edition,wanted", [
    ("charlie-chocolate-factory", "Prentice Hall Library", "Charlie and the Chocolate Factory"),
    ("before-the-coffee-gets-cold", "Coffee Ga Samenai Uchi Ni", "Before the Coffee Gets Cold"),
    ("the-alchemist", "Alchemik", "The Alchemist"),
    ("mans-search-for-meaning", "Man's Search for Meaning", "Man's Search for Meaning"),
])
def test_one_odd_english_edition_does_not_name_the_book(db_session, monkeypatch, slug, first_edition, wanted):
    work, _, _ = _named_work(db_session, monkeypatch, slug, first_edition)
    assert _stored_title(work) == wanted


def test_a_translator_on_the_work_record_does_not_come_in_as_an_author(db_session, monkeypatch):
    work, _, _ = _named_work(db_session, monkeypatch, "normal-people", "Normal People")
    assert work["authors"] == ["Sally Rooney"] and len(work["author_keys"]) == 1
    work, _, _ = _named_work(db_session, monkeypatch, "good-omens", "Good Omens")
    assert work["authors"] == ["Terry Pratchett", "Neil Gaiman"]


def test_a_plain_book_costs_no_extra_request(db_session, monkeypatch):
    _, asked, key = _named_work(db_session, monkeypatch, "dune", "Dune")
    assert f"{key}/editions.json" not in asked


def test_when_the_editions_cannot_be_read_an_english_work_title_is_trusted_over_one_edition(db_session, monkeypatch):
    work, _, _ = _named_work(db_session, monkeypatch, "charlie-chocolate-factory", "Prentice Hall Library", editions=False)
    assert _stored_title(work) == "Charlie and the Chocolate Factory"


def test_the_bulk_merge_names_a_foreign_titled_work_in_english(app_modules):
    from data import merge
    aliases = [{"title": "The Alchemist", "english": True, "count": 27}, {"title": "El Alquimista", "english": False, "count": 9}]
    assert merge.book_title("O Alquimista", ["Paulo Coelho"], aliases) == "The Alchemist"
    assert merge.book_title("The Alchemist", ["Paulo Coelho"], aliases) == "The Alchemist"
    assert merge.book_title("O Alquimista", ["Paulo Coelho"], aliases[1:]) == "O Alquimista"           # no English edition: unchanged


def test_a_made_up_first_date_is_settled_by_the_editions_at_the_door(db_session, monkeypatch):
    from services import catalogue_resolver as resolver
    dates = [2000, 2015, 2016, 2018, 2021]
    doc = {"key": "/works/OL1W", "title": "The Deal", "author_name": ["Elle Kennedy"], "author_key": ["OL1A"], "first_publish_year": 2000,
           "publish_year": dates, "edition_count": 16, "number_of_pages_median": 342, "language": ["eng"], "cover_i": 1}
    entries = [{"title": "Anlasma", "publish_date": "2000-01-01", "number_of_pages": 448, "isbn_13": ["9786055016715"]},
               {"title": "The Deal", "publish_date": "Feb 24, 2015", "number_of_pages": 342, "languages": [{"key": "/languages/eng"}]}]
    monkeypatch.setattr(resolver, "ol_get", lambda path, params=None, **kw: {"entries": entries} if path.endswith("editions.json") else {})
    work = resolver.work_by_key(db_session, "/works/OL1W", doc=doc)
    assert work["published_year"] == 2015 and "_dates" not in work
