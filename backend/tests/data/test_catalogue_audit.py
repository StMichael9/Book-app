"""The catalogue audit: each check counts what it should, the golden list passes and fails for the right reasons, nothing is written, the
screen output carries no titles, and golden_books.csv is well formed."""
import csv
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker


@pytest.fixture()
def world(db_session, app_modules, tmp_path):
    from data import catalogue_audit
    models = app_modules["models"]
    token = uuid.uuid4().hex[:8]
    made = SimpleNamespace(books=[], authors=[])
    w = SimpleNamespace(db=db_session, models=models, audit=catalogue_audit, token=token,
                        factory=sessionmaker(bind=app_modules["database"].engine), tmp=tmp_path)

    def tag(name):
        found = db_session.query(models.Tag).filter_by(name=name, type=models.TagType.genre).first()
        if found is None:
            found = models.Tag(name=name, type=models.TagType.genre)
            db_session.add(found)
            db_session.flush()
        return found

    def book(title, authors=("Pat Writer",), year=1990, pages=300, genres=(), popularity=1e9, cover=True):
        item = models.Book(title=f"{title} {token}", description="d", source_id=f"/works/OLA{uuid.uuid4().hex[:6]}W", published_year=year,
                           page_count=pages, cover_image_url="https://covers.example/x.jpg" if cover else None, popularity=popularity)
        for name in authors:
            author = models.Author(name=f"{name} {token}" if "," not in name and "(" not in name else name)
            db_session.add(author)
            item.authors.append(author)
            made.authors.append(author)
        item.tags = [tag(g) for g in genres]
        db_session.add(item)
        db_session.commit()
        made.books.append(item)
        return item

    def ids(report, check):
        return {s["id"] for s in report["checks"][check]["samples"]}

    w.book, w.ids = book, ids
    w.run = lambda **kw: catalogue_audit.audit(w.factory, golden=kw.pop("golden", None), **kw)
    yield w
    db_session.rollback()
    for item in made.books:
        obj = db_session.get(models.Book, item.id)
        if obj is not None:
            db_session.delete(obj)
    db_session.commit()
    for author in made.authors:
        obj = db_session.get(models.Author, author.id)
        if obj is not None:
            db_session.delete(obj)
    db_session.commit()


def test_each_check_finds_its_own_kind_of_wrong_book(world):
    tiny = world.book("Tiny Novel", pages=12, genres=["literary_fiction"])
    picture = world.book("Picture Book", pages=12, genres=["childrens"])
    huge = world.book("Huge", pages=1800, genres=["fantasy"])
    drama = world.book("Novel Called Drama", genres=["literary_fiction", "drama"])
    play = world.book("A Real Play", genres=["drama", "classics"])
    many = world.book("Many Genres", genres=["fantasy", "romance", "thriller", "horror"])
    none = world.book("No Genre")
    late = world.book("Late Classic", year=2005, genres=["classics"])
    placeholder = world.book("Placeholder Year", year=1900)
    kids = world.book("Long Children", pages=600, genres=["childrens", "fantasy"])
    report = world.run()
    assert tiny.id in world.ids(report, "pages_tiny") and picture.id not in world.ids(report, "pages_tiny")
    assert huge.id in world.ids(report, "pages_huge")
    assert drama.id in world.ids(report, "drama_beside_novel_genre") and play.id not in world.ids(report, "drama_beside_novel_genre")
    assert many.id in world.ids(report, "genres_over_three") and none.id in world.ids(report, "genres_none")
    assert late.id in world.ids(report, "classics_after_1980") and placeholder.id in world.ids(report, "year_placeholder")
    assert kids.id in world.ids(report, "childrens_with_adult_length")
    assert all(report["checks"][name]["count"] >= 1 for name in ("pages_tiny", "pages_huge", "genres_over_three", "genres_none"))


def test_names_and_non_books_are_judged_by_the_rulebook(world):
    messy = world.book("Brain Book", authors=["Gazzaniga, Michael S."])
    clean = world.book("Fine Book", authors=["Michael Gazzaniga"])
    boxed = world.book("Harry Potter Boxed Set")
    proceedings = world.book("Papers", authors=["International Conference, ITS"])
    report = world.run()
    assert messy.id in world.ids(report, "author_names_need_cleaning") and clean.id not in world.ids(report, "author_names_need_cleaning")
    assert {boxed.id, proceedings.id} <= world.ids(report, "non_books") and clean.id not in world.ids(report, "non_books")
    assert report["checks"]["non_books"]["by_reason"]["box_set"] >= 1 and report["checks"]["non_books"]["by_reason"]["conference"] >= 1


def test_duplicates_and_books_without_authors_are_found(world):
    first = world.book("Twin Title")
    second = world.book("Twin Title")
    orphan = world.book("Orphan Book", authors=())
    report = world.run()
    assert {first.id, second.id} <= world.ids(report, "duplicate_title") and orphan.id in world.ids(report, "authors_none")


def test_a_book_listed_with_no_cover_is_not_audited(world):
    hidden = world.book("Coverless Tiny", pages=5, cover=False)
    report = world.run()
    assert hidden.id not in world.ids(report, "pages_tiny")             # only listed books count


def test_the_audit_writes_nothing_and_the_session_is_read_only(world):
    before = world.db.scalar(text("SELECT count(*) FROM books")), world.db.scalar(text("SELECT count(*) FROM book_tags"))
    world.book("Whatever", pages=5)
    after = (before[0] + 1, before[1])
    world.run()
    world.db.rollback()
    assert (world.db.scalar(text("SELECT count(*) FROM books")), world.db.scalar(text("SELECT count(*) FROM book_tags"))) == after
    with world.factory() as db:
        db.execute(text("SET TRANSACTION READ ONLY"))
        with pytest.raises(Exception, match="read-only"):
            db.execute(text("DELETE FROM books WHERE id = -1"))


def golden_file(tmp, rows):
    path = tmp / "golden.csv"
    with open(path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["title", "author", "first_year", "pages_min", "pages_max", "genres_must", "genres_not", "single_copy", "source"])
        writer.writerows([[*r, "wikipedia"] if len(r) == 8 else r for r in rows])
    return path


def test_the_golden_list_passes_and_fails_for_the_right_reasons(world):
    t = world.token
    world.book("Golden Good", authors=["Goldie Smithson"], year=1861, pages=480, genres=["classics", "literary_fiction"])
    world.book("Golden Wrong Year", authors=["Goldie Smithson"], year=1950, pages=480, genres=["classics"])
    world.book("Golden Short", authors=["Goldie Smithson"], year=1900, pages=2, genres=["classics"])
    world.book("Golden Drama", authors=["Goldie Smithson"], year=1900, pages=300, genres=["classics", "drama"])
    world.book("Golden Twice", authors=["Goldie Smithson"], year=1900, pages=300, genres=["classics"])
    world.book("Golden Twice", authors=["Goldie Smithson"], year=1900, pages=300, genres=["classics"])
    world.book("Golden Unverified", authors=["Goldie Smithson"], year=1950, pages=300, genres=["classics"])
    rows = [[f"Golden Good {t}", f"Goldie Smithson {t}", 1861, 300, 700, "classics", "drama", 1],
            [f"Golden Wrong Year {t}", f"Goldie Smithson {t}", 1861, 300, 700, "classics", "drama", 1],
            [f"Golden Short {t}", f"Goldie Smithson {t}", 1900, 100, 700, "", "", 1],
            [f"Golden Drama {t}", f"Goldie Smithson {t}", 1900, 100, 700, "classics", "drama", 1],
            [f"Golden Twice {t}", f"Goldie Smithson {t}", 1900, 100, 700, "", "", 1],
            [f"Golden Missing {t}", f"Goldie Smithson {t}", 1900, 100, 700, "", "", 1],
            [f"Golden Unverified {t}", f"Goldie Smithson {t}", 1861, 100, 700, "", "", 1, "unverified"]]
    report = world.audit.audit(world.factory, golden=golden_file(world.tmp, rows))
    gold = report["golden"]
    assert gold["total"] == 6 and gold["passed"] == 1                      # the unverified row is not in the verified total
    assert gold["unverified"]["total"] == 1 and len(gold["unverified"]["failed"]) == 1 and gold["unverified"]["passed"] == 0
    why = {f["title"].removesuffix(f" {t}"): f["why"] for f in gold["failed"]}
    assert "Golden Unverified" not in why                                  # a disagreeing unverified row is never a failure
    assert "year 1950, expected 1861" in why["Golden Wrong Year"]
    assert any("pages" in p for p in why["Golden Short"])
    assert "has drama" in why["Golden Drama"] and "2 copies" in why["Golden Twice"] and why["Golden Missing"] == ["not found (missing)"]
    assert gold["not_found"]["missing"] == 1


def test_a_book_that_is_not_found_is_sorted_by_why(world):
    t = world.token
    world.book("Sorted Unlisted", authors=["Una Lister"], cover=False)
    foreign = world.book("Le Titre Etranger", authors=["Fay Foreign"])
    world.db.add(world.models.BookTitleAlias(book_id=foreign.id, title=f"Sorted Foreign {t}", source="openlibrary_edition"))
    world.db.commit()
    world.book("Sorted Retold", authors=["Rita Retell"])
    rows = [[f"Sorted Unlisted {t}", f"Una Lister {t}", 1900, 100, 700, "", "", 1],
            [f"Sorted Foreign {t}", f"Fay Foreign {t}", 1900, 100, 700, "", "", 1],
            [f"Sorted Retold {t}", "Real Author", 1900, 100, 700, "", "", 1],
            [f"Sorted Nowhere {t}", f"Nobody {t}", 1900, 100, 700, "", "", 1]]
    gold = world.audit.audit(world.factory, golden=golden_file(world.tmp, rows))["golden"]
    assert gold["not_found"] == {"found_unlisted": 1, "found_foreign_title": 1, "only_retellings": 1, "missing": 1}, gold["not_found"]
    world.db.rollback()
    world.db.execute(text("DELETE FROM book_title_aliases WHERE book_id = :i"), {"i": foreign.id})
    world.db.commit()


def test_the_screen_output_has_no_titles_and_a_baseline_comparison_flags_what_got_worse(world):
    world.book("Secret Title Tiny", pages=3, genres=["fantasy"])
    report = world.run()
    screen = world.audit.markdown(report, counts_only=True)
    assert "Secret Title Tiny" not in screen and "pages_tiny" in screen
    assert "Secret Title Tiny" in world.audit.markdown(report)
    now = world.audit.counts(report)
    better = {**now, "checks": {k: v + 5 for k, v in now["checks"].items()}}
    worse = {**now, "checks": {k: max(0, v - 1) for k, v in now["checks"].items()}}
    assert world.audit.compare(now, better) == {"rose": {}, "golden_fell": False}
    assert "pages_tiny" in world.audit.compare(now, worse)["rose"]


def test_golden_books_csv_is_well_formed(app_modules):
    from data import catalogue_audit, taxonomy
    with open(catalogue_audit.GOLDEN, encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) >= 300 and sum(r["source"] != "unverified" for r in rows) >= 50
    assert len({(r["title"], r["author"]) for r in rows}) == len(rows)
    for r in rows:
        assert r["title"] and r["author"] and 0 < int(r["pages_min"]) < int(r["pages_max"]) and r["single_copy"] in ("0", "1"), r
        assert r["source"] in ("wikidata", "wikipedia", "unverified"), r          # where the first year was checked, or that it was not
        if r["first_year"]:
            assert 1000 <= int(r["first_year"]) <= 2030, r
        assert not r["genres_must"] or r["genres_must"] in taxonomy.GENRE_KEYS, r
        assert all(g in taxonomy.GENRE_KEYS for g in filter(None, r["genres_not"].split(";"))), r
    famous = {r["title"] for r in rows}
    for title in ("Great Expectations", "The Time Machine", "Animal Farm", "Moby-Dick", "Wuthering Heights", "Hamlet",
                  "How to Win Friends and Influence People"):
        assert title in famous


def test_the_weekly_comparison_allows_a_little_growth_but_never_a_broken_famous_book(app_modules):
    from data import catalogue_audit
    side = lambda count, passed, loose: {"checks": {"x": count}, "golden": {"passed": passed, "unverified": {"passed": loose}}}
    assert catalogue_audit.compare(side(104, 5, 5), side(100, 5, 5), slack=5) == {"rose": {}, "golden_fell": False}
    assert catalogue_audit.compare(side(106, 5, 5), side(100, 5, 5), slack=5)["rose"] == {"x": (100, 106)}
    assert catalogue_audit.compare(side(5, 5, 5), side(0, 5, 5), slack=5)["rose"] == {}                 # a handful on a zero is noise
    assert catalogue_audit.compare(side(100, 5, 4), side(100, 5, 5), slack=5)["golden_fell"] is True
