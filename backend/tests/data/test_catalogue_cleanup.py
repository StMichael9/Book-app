"""The catalogue clean-up, step facts: only trusted, material changes; the breakers stop before writing; a rerun changes nothing;
undo puts the old values back; the golden list is checked with the plan applied; no network (Open Library is a fake)."""
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker


def _doc(key, year, years, pages=None):
    doc = {"key": key, "first_publish_year": year, "publish_year": years, "edition_count": len(years)}
    if pages is not None:
        doc["number_of_pages_median"] = pages
    return doc


@pytest.fixture()
def world(db_session, app_modules, tmp_path):
    from data import catalogue_cleanup
    models = app_modules["models"]
    token = uuid.uuid4().hex[:8]
    made = []
    w = SimpleNamespace(db=db_session, models=models, cleanup=catalogue_cleanup, docs={}, calls=[],
                        factory=sessionmaker(bind=app_modules["database"].engine), tmp=tmp_path)

    def book(title, year, pages, doc=None, bits=63):
        key = f"/works/OL{uuid.uuid4().int % 10**9}W"
        item = models.Book(title=f"{title} {token}", description="d", source_id=key, published_year=year, page_count=pages,
                           cover_image_url="https://covers.example/x.jpg", popularity=1e12, source_managed_fields=bits)
        author = models.Author(name=f"Pat Writer {token}")
        item.authors.append(author)
        db_session.add(item)
        db_session.commit()
        made.append((item.id, author.id))
        w.docs[key] = doc(key) if doc else None
        return item

    def fetch(keys):
        w.calls.append(list(keys))
        return {k: w.docs.get(k) for k in keys}

    def run(**kw):
        ids = kw.pop("ids", None) or [i for i, _ in made]
        return catalogue_cleanup.run(w.factory, golden=kw.pop("golden", None), fetch=fetch, book_ids=ids,
                                     cache=kw.pop("cache", catalogue_cleanup.DocCache()), **kw)

    def fresh(item):
        db_session.expire_all()
        return db_session.get(models.Book, item.id)

    w.book, w.run, w.fresh = book, run, fresh
    yield w
    db_session.rollback()
    db_session.execute(text("DELETE FROM catalogue_import_issues WHERE code = 'cleanup_fact' AND source_id = ANY(:ids)"),
                       {"ids": [str(i) for i, _ in made]})
    for book_id, author_id in made:
        db_session.execute(text("DELETE FROM book_authors WHERE book_id = :b"), {"b": book_id})
        db_session.execute(text("DELETE FROM books WHERE id = :b"), {"b": book_id})
        db_session.execute(text("DELETE FROM authors WHERE id = :a"), {"a": author_id})
    db_session.commit()


DICKENS = lambda key: _doc(key, 1861, [1861, 1862, 1863, 1881, 1907, 1950, 1990, 2003], pages=482)


def test_a_dry_run_plans_trusted_changes_and_writes_nothing(world):
    wrong = world.book("Great Expectations", 1950, 72, DICKENS)
    report = world.run()
    assert report["changes"] == {"published_year": 1, "page_count": 1} and report["written"] == 0
    assert (world.fresh(wrong).published_year, world.fresh(wrong).page_count) == (1950, 72)


def test_small_differences_and_unsure_rules_change_nothing(world):
    close = world.book("Close Enough", 1862, 470, DICKENS)                                      # one year, 12 pages off
    thin = world.book("Thin Evidence", 1999, 300, lambda k: _doc(k, 1950, [1950, 1951], pages=310))   # too few editions
    lost = world.book("Not In Open Library", 2001, 200)
    report = world.run()
    assert report["total_changes"] == 0 and report["fetched"] == 2
    assert report["unchanged"]["not_in_open_library"] == 1 and report["unchanged"]["published_year:thin_evidence"] == 1


def test_apply_writes_logs_and_unmanages_then_a_rerun_changes_nothing(world):
    wrong = world.book("Great Expectations", 1950, 72, DICKENS)
    report = world.run(apply=True, tag="t-facts", expect=2, max_share=1.0)
    book = world.fresh(wrong)
    assert report["written"] == 2 and (book.published_year, book.page_count) == (1861, 482)
    assert book.source_managed_fields & 4 == 0 and book.source_managed_fields & 32 == 0
    assert world.run(apply=True, tag="t-facts", expect=0, max_share=1.0)["total_changes"] == 0


def test_undo_restores_the_old_values_and_flags(world):
    wrong = world.book("Great Expectations", 1950, 72, DICKENS)
    world.run(apply=True, tag="t-undo", expect=2, max_share=1.0)
    assert world.cleanup.undo(world.factory, "t-undo") == {"tag": "t-undo", "restored": 2, "left_as_edited": 0}
    book = world.fresh(wrong)
    assert (book.published_year, book.page_count, book.source_managed_fields) == (1950, 72, 63)


def test_undo_leaves_a_book_edited_since(world):
    wrong = world.book("Great Expectations", 1950, 72, DICKENS)
    world.run(apply=True, tag="t-edit", expect=2, max_share=1.0)
    world.db.execute(text("UPDATE books SET page_count = 500 WHERE id = :i"), {"i": wrong.id})
    world.db.commit()
    assert world.cleanup.undo(world.factory, "t-edit")["left_as_edited"] == 1
    assert (world.fresh(wrong).published_year, world.fresh(wrong).page_count) == (1950, 500)


def test_breakers_stop_before_anything_is_written(world):
    wrong = world.book("Great Expectations", 1950, 72, DICKENS)
    with pytest.raises(world.cleanup.Stopped, match="more than the 1"):
        world.run(apply=True, tag="t-expect", expect=1)
    with pytest.raises(world.cleanup.Stopped, match="cap"):
        world.run(apply=True, tag="t-share", expect=5, max_share=0.5)
    assert world.fresh(wrong).published_year == 1950


def test_apply_needs_the_dry_runs_count(world):
    with pytest.raises(ValueError, match="--expect"):
        world.run(apply=True, tag="t-none")


def test_a_golden_book_that_would_stop_passing_stops_the_run(world, tmp_path):
    good = world.book("Golden Novel", 1861, 480, lambda k: _doc(k, 1901, [1901, 1902, 1903, 1904, 1905, 1906], pages=480))
    golden = tmp_path / "golden.csv"
    golden.write_text("title,author,first_year,pages_min,pages_max,genres_must,genres_not,single_copy,source\n"
                      f"{good.title},Pat Writer,1861,400,600,,,1,wikidata\n", encoding="utf-8")
    report = world.run(golden=golden)
    assert report["golden"]["lost"] and report["stops"]
    with pytest.raises(world.cleanup.Stopped, match="golden"):
        world.run(apply=True, tag="t-gold", expect=5, golden=golden)
    assert world.fresh(good).published_year == 1861


def test_documents_are_fetched_once_in_batches_and_cached(world, tmp_path):
    for n in range(3):
        world.book(f"Batch {n}", 1950, 72, DICKENS)
    cache = world.cleanup.DocCache(str(tmp_path / "cache.sqlite"))
    world.run(cache=cache)
    world.run(cache=world.cleanup.DocCache(str(tmp_path / "cache.sqlite")))
    assert len(world.calls) == 1 and len(world.calls[0]) == 3


def test_the_screen_output_carries_no_titles(world):
    world.book("Secret Title", 1950, 72, DICKENS)
    report = world.run()
    assert "Secret Title" not in str(world.cleanup.counts(report)) and "Secret Title" in world.cleanup.markdown(report)


def _novel(key):
    return {**DICKENS(key), "subject": ["Fiction", "Orphans -- Fiction", "Drama", "Bildungsromans", "Fiction, general"]}


def test_genres_drop_a_nonfiction_genre_from_a_novel_never_add_and_undo_puts_the_links_back(world):
    models = world.models
    def tag(name):
        found = world.db.query(models.Tag).filter_by(name=name, type=models.TagType.genre).first()
        if found is None:
            found = models.Tag(name=name, type=models.TagType.genre)
            world.db.add(found)
            world.db.flush()
        return found
    for name in ("drama", "literary_fiction", "classics", "science_nature"):
        tag(name)
    novel = world.book("Stage Novel", 1861, 482, _novel)
    item = world.db.get(models.Book, novel.id)
    item.tags = [tag("drama"), tag("science_nature")]
    world.db.commit()
    report = world.run(step="genres", apply=True, tag="t-genres", expect=1, max_share=1.0)
    assert report["changes"] == {"genres": 1}
    names = lambda: sorted(t.name for t in world.fresh(novel).tags)
    assert names() == ["drama"]
    assert world.cleanup.undo(world.factory, "t-genres")["restored"] == 1
    assert names() == ["drama", "science_nature"]


def test_a_stray_early_edition_does_not_replace_our_year(world):
    stray = world.book("Stray Edition", 1969, 205, lambda k: _doc(k, 1956, [1956, 1968, 1969, 1970, 1971, 1972], pages=200))
    report = world.run()
    assert report["total_changes"] == 0 and report["review"][0]["why"] in ("stray_first_edition", "earliest_edition_alone")


def test_hide_takes_non_books_and_foreign_copies_but_never_a_readers_book(world):
    english = lambda k: {**DICKENS(k), "language": ["eng"], "author_key": ["OL1A"]}
    german = lambda k: {**DICKENS(k), "language": ["ger"], "author_key": ["OL1A"]}
    keep = world.book("Real Novel", 1861, 482, english)
    copy = world.book("Grosse Erwartungen", 1861, 482, german)
    box = world.book("Harry Potter Box Set", 2007, 3000, lambda k: {**DICKENS(k), "language": ["eng"], "author_key": ["OL2A"]})
    owned = world.book("Another Gift Set", 2007, 900, lambda k: {**DICKENS(k), "language": ["eng"], "author_key": ["OL3A"]})
    user = world.models.User(email=f"r{uuid.uuid4().hex[:8]}@example.com", hashed_password="x")
    world.db.add(user)
    world.db.flush()
    world.db.execute(text("INSERT INTO user_books (user_id, book_id, status) VALUES (:u, :b, 'want')"), {"u": user.id, "b": owned.id})
    world.db.commit()
    try:
        report = world.run(step="hide", apply=True, tag="t-hide", expect=2, max_share=1.0)
        hidden = {c["book_id"] for c in report["samples"]["hidden"]}
        assert hidden == {copy.id, box.id}
        assert world.fresh(copy).is_listed is False and world.fresh(keep).is_listed and world.fresh(owned).is_listed
        assert world.cleanup.undo(world.factory, "t-hide")["restored"] == 2 and world.fresh(box).is_listed
    finally:
        world.db.execute(text("DELETE FROM user_books WHERE user_id = :u"), {"u": user.id})
        world.db.execute(text("DELETE FROM users WHERE id = :u"), {"u": user.id})
        world.db.commit()


def test_a_lone_earliest_edition_does_not_replace_our_year(world):
    world.book("Lone Edition", 1997, 300, lambda k: _doc(k, 1661, [1661, 1968, 1975, 1980, 1985, 1997], pages=300))
    report = world.run()
    assert report["total_changes"] == 0 and report["unchanged"]["published_year:earliest_edition_alone"] == 1
