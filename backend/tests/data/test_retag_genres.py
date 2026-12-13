"""T57/T94: the genre clean-up removes only what rules R1-R5 target, never adds, keeps non-subject links; dry run, log and undo."""
import json

import pytest
from sqlalchemy import delete, insert, select, text
from sqlalchemy.orm import sessionmaker

from test_clean_catalogue import ENGLISH, shelf  # noqa: F401

MYSTERY = ["Detective and mystery stories", "Fiction", "Private investigators", "Investigation", "Murder", "Travel"]


@pytest.fixture()
def tool(shelf, app_modules):  # noqa: F811
    from data import retag_genres
    models = app_modules["models"]
    db = shelf.db
    from data import taxonomy
    db.execute(text("DELETE FROM tags WHERE lower(name) = ANY(:keys) AND type::text <> 'genre'"), {"keys": list(taxonomy.GENRE_KEYS)})
    for name in taxonomy.GENRE_KEYS:
        db.execute(text("INSERT INTO tags (name, type, visible_in_v2) VALUES (:n, 'genre', true) "
                        "ON CONFLICT (name, type) DO UPDATE SET visible_in_v2 = true"), {"n": name})
    db.commit()
    tag_ids = dict(db.execute(text("SELECT name, id FROM tags WHERE type = 'genre'")).all())

    def link(book, genre, managed=True):
        db.execute(insert(models.book_tags).values(book_id=book.id, tag_id=tag_ids[genre], source_managed=managed))
        db.commit()

    def genres_of(book):
        db.rollback()
        return {row[0]: row[1] for row in db.execute(text(
            "SELECT t.name, bt.source_managed FROM book_tags bt JOIN tags t ON t.id = bt.tag_id "
            "WHERE bt.book_id = :b AND t.type = 'genre'"), {"b": book.id})}

    shelf.link, shelf.genres_of, shelf.module = link, genres_of, retag_genres
    shelf.factory = sessionmaker(bind=app_modules["database"].engine)
    yield shelf
    db.rollback()
    db.execute(delete(models.CatalogueImportIssue).where(models.CatalogueImportIssue.code == "retag_genre"))
    db.commit()


def run(tool, rows, **kwargs):
    kwargs.setdefault("benchmark_titles", ())
    return tool.module.retag(tool.factory, rows, **kwargs)


def logs(tool):
    tool.db.rollback()
    return [json.loads(d) for d in tool.db.scalars(text("SELECT detail FROM catalogue_import_issues WHERE code = 'retag_genre' ORDER BY id"))]


YA = ["Young adult fiction", "Fantasy fiction", "Juvenile fiction"]


def test_it_only_removes_what_a_rule_targets_and_never_adds(tool):
    ya = tool.book("YA Book", ["A. Writer"])
    for genre in ("childrens", "young_adult", "fantasy"):
        tool.link(ya, genre)
    drift = tool.book("Drift Book", ["A. Christie"])                       # genres today's rules would not give: not a T94 rule, kept
    for genre in ("mystery_crime", "business_money", "humor"):
        tool.link(drift, genre)
    empty = tool.book("No Genres", ["B. Writer"])                           # nothing is ever added
    report = run(tool, [(ya.source_id, YA), (drift.source_id, MYSTERY), (empty.source_id, ["Fantasy fiction"])], apply=True)
    assert tool.genres_of(ya) == {"young_adult": True, "fantasy": True}     # R1
    assert set(tool.genres_of(drift)) == {"mystery_crime", "business_money", "humor"}
    assert tool.genres_of(empty) == {}
    assert report["links_removed"] == {"childrens": 1} and report["links_added"] == {}
    assert report["counts"]["books_changed"] == 1


def test_a_removed_genre_is_never_replaced_by_another(tool):
    book = tool.book("Fiction With History", ["C. Writer"])
    for genre in ("mystery_crime", "history"):
        tool.link(book, genre)
    run(tool, [(book.source_id, MYSTERY + ["History", "Humorous fiction", "Thriller"])], apply=True)
    assert tool.genres_of(book) == {"mystery_crime": True}                  # R3 took History; nothing filled the slot


def test_links_that_are_not_subject_derived_are_never_removed(tool):
    book = tool.book("Hand Tagged", ["C. Author"])
    tool.link(book, "history", managed=False)
    tool.link(book, "mystery_crime")
    report = run(tool, [(book.source_id, MYSTERY)], apply=True)
    assert tool.genres_of(book) == {"history": False, "mystery_crime": True}
    assert report["counts"]["non_subject_links_kept"] >= 1


def fiction_with_history(tool, title="Orient Test"):
    book = tool.book(title, ["A. Christie"])
    for genre in ("mystery_crime", "history"):
        tool.link(book, genre)
    return book


def test_the_dry_run_writes_nothing(tool):
    book = fiction_with_history(tool)
    before = tool.genres_of(book)
    report = run(tool, [(book.source_id, MYSTERY)])
    assert tool.genres_of(book) == before and logs(tool) == []
    assert report["applied"] is False and report["counts"]["books_changed"] == 1
    assert report["db"]["links_removed"] == 0 and report["db"]["links_added"] == 0
    assert any(v["book_id"] == book.id for v in report["samples"])


def test_a_book_whose_work_is_not_in_the_dump_is_left_alone_and_counted(tool):
    book = fiction_with_history(tool)
    report = run(tool, [], apply=True)
    assert len(tool.genres_of(book)) == 2
    assert report["counts"]["books_not_in_dump_with_genres"] >= 1


def test_books_that_would_lose_every_genre_are_reported_and_can_be_skipped(tool):
    book = tool.book("Loses All", ["D. Author"])
    tool.link(book, "history")
    rows = [(book.source_id, MYSTERY)]
    dry = run(tool, rows)
    assert dry["counts"]["would_lose_all"] == 1 and dry["would_lose_by_genre"] == {"history": 1}
    assert dry["lose_all_samples"][0]["book_id"] == book.id
    kept = run(tool, rows, apply=True, skip_empty=True)
    assert tool.genres_of(book) == {"history": True} and kept["counts"]["skipped_lose_all"] == 1
    run(tool, rows, apply=True)
    assert tool.genres_of(book) == {}


def test_log_and_undo_round_trip(tool):
    book = tool.book("Undo Me", ["E. Author"])
    for genre in ("childrens", "young_adult", "fantasy"):
        tool.link(book, genre)
    before = tool.genres_of(book)
    run(tool, [(book.source_id, YA)], apply=True, tag="t94-test")
    entry = logs(tool)[0]
    assert entry["tag"] == "t94-test" and entry["book_id"] == book.id
    assert entry["removed"] == ["childrens"] and entry["added"] == []
    result = tool.module.undo(tool.factory, "t94-test")
    assert result["links_restored"] == 1 and tool.genres_of(book) == before
    assert tool.module.undo(tool.factory, "t94-test")["links_restored"] == 0      # a second undo changes nothing
    assert tool.module.undo(tool.factory, "t94Xtest")["books"] == 0              # an exact tag only


def test_bad_tags_are_refused(tool):
    book = tool.book("Bad Tag", ["F. Author"])
    with pytest.raises(ValueError):
        run(tool, [(book.source_id, ["Fantasy fiction"])], apply=True, tag="no spaces; drop")
    with pytest.raises(ValueError):
        tool.module.undo(tool.factory, "x y")


def test_a_chunk_is_a_few_write_statements_not_one_per_book(tool, app_modules):
    from sqlalchemy import event
    books = [fiction_with_history(tool, f"Chunk {n}") for n in range(5)]
    seen = []
    engine = app_modules["database"].engine
    watch = lambda conn, cursor, statement, *a: seen.append(statement.split()[0].upper())  # noqa: E731
    event.listen(engine, "before_cursor_execute", watch)
    try:
        run(tool, [(b.source_id, MYSTERY) for b in books], apply=True)
    finally:
        event.remove(engine, "before_cursor_execute", watch)
    assert seen.count("DELETE") == 1 and seen.count("INSERT") <= 3


# --- T94 ---------------------------------------------------------------------------------------------------------------------

CLASSIC = ["Classic literature", "Fiction", "English fiction -- 19th century"]


def adventure_tag(tool):
    tool.db.execute(text("INSERT INTO tags (name, type, visible_in_v2) VALUES ('adventure', 'genre', true) ON CONFLICT (name, type) DO NOTHING"))
    tool.db.commit()
    return tool.db.scalar(text("SELECT id FROM tags WHERE name = 'adventure' AND type = 'genre'"))


def test_r5_the_stray_adventure_genre_is_removed_and_undo_puts_it_back(tool, app_modules):
    models = app_modules["models"]
    tag_id = adventure_tag(tool)
    book = tool.book("Stray Adventure", ["A. Writer"])
    kept = tool.book("Hand Adventure", ["B. Writer"])
    tool.link(book, "mystery_crime")
    for item, managed in ((book, True), (kept, False)):
        tool.db.execute(models.book_tags.insert().values(book_id=item.id, tag_id=tag_id, source_managed=managed))
    tool.db.commit()
    report = run(tool, [(book.source_id, MYSTERY), (kept.source_id, MYSTERY)], apply=True, tag="t94r5")
    assert tool.genres_of(book) == {"mystery_crime": True}                       # the managed adventure link is gone
    assert tool.genres_of(kept).get("adventure") is False                        # a hand-made one is left alone
    assert report["links_removed"].get("adventure") == 1
    assert run(tool, [(book.source_id, MYSTERY)], tag="t94r5b")["counts"].get("books_changed", 0) == 0     # nothing left to change
    tool.module.undo(tool.factory, "t94r5")
    assert tool.genres_of(book).get("adventure") is True


def test_r4_is_off_so_classics_is_never_taken_away(tool, app_modules):
    models = app_modules["models"]
    modern, old, edition_year, unknown = (tool.book(f"Classic {n}", ["C. Writer"]) for n in "ABCD")
    tool.db.add(models.Edition(book_id=edition_year.id, source_id="/books/OL94001M", publication_date="March 2015"))
    tool.db.add(models.Edition(book_id=edition_year.id, source_id="/books/OL94002M", publication_date="2019"))
    tool.db.commit()
    for book in (modern, old, edition_year, unknown):
        tool.link(book, "classics")
    run(tool, [(modern.source_id, CLASSIC, 2017), (old.source_id, CLASSIC, 1847), (edition_year.source_id, CLASSIC),
               (unknown.source_id, CLASSIC)], apply=True, tag="t94r4")
    assert "classics" in tool.genres_of(modern) and "classics" in tool.genres_of(old)    # R4 off: Open Library years are unreliable
    assert "classics" in tool.genres_of(edition_year)                             # a modern edition says nothing of the work's age
    assert "classics" in tool.genres_of(unknown)                                  # no first-publish year: Classics stays


def test_the_report_has_coverage_rule_samples_and_the_top_books_with_no_genre(tool):
    novel, odyssey, bare, low = (tool.book(t, ["D. Writer"], popularity=p) for t, p in
                                 (("Novel", 100), ("Odyssey Retold", 90), ("Bare Book", 80), ("Low Book", 1)))
    for genre in ("history", "mystery_crime"):
        tool.link(novel, genre)
    tool.link(odyssey, "childrens")
    tool.link(low, "history")
    rows = [(novel.source_id, MYSTERY + ["History"]), (odyssey.source_id, ["Odyssey", "Juvenile literature"]),
            (low.source_id, ["History", "World War, 1939-1945"])]
    report = run(tool, rows, top_n=3, rule_samples=5)
    assert report["top_n"] == 3 and report["counts"]["top_would_lose_all"] == 1
    history, childrens, mystery = (report["coverage"][g] for g in ("history", "childrens", "mystery_crime"))
    assert (history["listed_before"], history["listed_after"], history["top_before"], history["top_after"]) == (2, 1, 1, 0)   # the low book is outside the top
    assert (childrens["listed_before"], childrens["listed_after"]) == (1, 0) and mystery["listed_after"] == 1
    assert report["rule_counts"]["R3 no History on fiction"] == 1 and report["rule_counts"]["R2 juvenile is weak for Children's"] == 1
    assert [v["book_id"] for v in report["rule_samples"]["R3 no History on fiction"]] == [novel.id]
    assert {v["book_id"] for v in report["top_no_genre"]} == {odyssey.id, bare.id}      # bare was never in the dump: no genre before or after
    text_ = tool.module.markdown(report)
    assert "Books per genre, before and after" in text_ and "Odyssey Retold" in text_
