"""A batch of new books and the approved fixes that are laid over it before it is loaded."""
from __future__ import annotations

import gzip
import json

import pytest
from sqlalchemy import func, select, text

from test_load import import_env  # noqa: F401


def record(key, title, year, authors, bits=63):
    return {"source_id": f"/works/{key}", "title": title, "subtitle": None, "description": "A book.", "published_year": year,
            "cover_image_url": "https://covers.openlibrary.org/b/id/1-L.jpg", "page_count": 300, "isbn13": None, "source_managed_fields": bits,
            "popularity": 5.0, "quality_score": 90, "added_via": "import", "added_at": "2026-12-25T00:00:00+00:00",
            "authors": [{"key": f"/authors/{k}", "name": n} for k, n in authors], "tags": [], "edition": None}


BATCH = [record("OL901W", "The Invisible Life of Addie LaRue", 2015, [("OL901A", "V. E. Schwab")]),
         record("OL902W", "Das Glasperlenspiel", 1943, [("OL902A", "Hermann Hesse"), ("OL903A", "A Translator")]),
         record("OL903W", "Novels (Black House / Talisman)", 2002, [("OL904A", "Stephen King")])]
FIXES = {"skip": ["/works/OL903W"], "set": {"/works/OL901W": {"published_year": 2020},
         "/works/OL902W": {"title": "The Glass Bead Game", "authors": [{"key": "/authors/OL902A", "name": "Hermann Hesse"}]}}}


def test_fixes_correct_and_leave_out_books_and_open_library_no_longer_manages_what_was_fixed():
    from data.stage_batch import apply_fixes
    books, counts = apply_fixes(BATCH, FIXES)
    assert [(b["title"], b["published_year"], [a["name"] for a in b["authors"]]) for b in books] == [
        ("The Invisible Life of Addie LaRue", 2020, ["V. E. Schwab"]), ("The Glass Bead Game", 1943, ["Hermann Hesse"])]
    assert [b["source_managed_fields"] for b in books] == [63 - 4, 63 - 1]
    assert counts == {"skipped": 1, "fixed_published_year": 1, "fixed_title": 1, "fixed_authors": 1}
    assert BATCH[0]["published_year"] == 2015                                   # the batch itself is not touched


@pytest.mark.parametrize("fixes", [{"skip": ["/works/OL999W"]}, {"set": {"/works/OL999W": {"title": "x"}}}, {"set": {"/works/OL901W": {"popularity": 1}}},
                                   {"set": {"/works/OL901W": {"genres": ["religion"]}}}])
def test_fixes_that_do_not_belong_to_the_batch_stop_the_load(fixes):
    from data.stage_batch import apply_fixes
    with pytest.raises(ValueError):
        apply_fixes(BATCH, fixes)


def test_the_fixed_batch_loads_once_and_a_second_load_adds_nothing(import_env, tmp_path):
    from data.stage_batch import apply_fixes, load_batch, read_fixes
    models, factory, _importer, _config = import_env
    path = tmp_path / "fixes.json.gz"
    path.write_bytes(gzip.compress(json.dumps(FIXES).encode()))
    books, _ = apply_fixes(BATCH, read_fixes(str(path)))
    with factory.begin() as session:
        assert load_batch(session.connection(), books, 10_000)["books"] == 2
    with factory.begin() as session:
        again = load_batch(session.connection(), books, 10_000)
        assert (again["books"], again["skipped_already_held"]) == (0, 2)
    with factory() as session:
        assert dict(session.execute(select(models.Book.title, models.Book.published_year)).all()) == {
            "The Invisible Life of Addie LaRue": 2020, "The Glass Bead Game": 1943}
        assert session.scalar(select(func.count()).select_from(text("book_authors"))) == 2


def test_a_fixed_genre_replaces_the_genres_and_keeps_the_other_tags():
    from data.stage_batch import apply_fixes
    book = {**BATCH[0], "tags": [["romance", "genre"], ["dark", "mood"]]}
    books, counts = apply_fixes([book], {"set": {book["source_id"]: {"genres": ["fantasy"]}}})
    assert books[0]["tags"] == [["dark", "mood"], ["fantasy", "genre"]] and counts["fixed_genres"] == 1
    assert "genres" not in books[0]


def test_a_batch_is_sent_in_bulk_not_a_row_at_a_time(import_env):
    """12,683 books a row at a time held a transaction open for half an hour over the network."""
    from sqlalchemy import event
    from data.stage_batch import load_batch
    _models, factory, _importer, _config = import_env
    books = [{**BATCH[0], "source_id": f"/works/OL7{n:05d}W", "title": f'Book "{n}" é\\', "edition": None} for n in range(300)]
    seen = []
    with factory.begin() as session:
        conn = session.connection()
        event.listen(conn, "before_cursor_execute", lambda c, cur, sql, params, ctx, many: seen.append(len(params) if many else 1))
        assert load_batch(conn, books, 10_000)["books"] == 300
        assert session.execute(text("select title from books where source_id='/works/OL700007W'")).scalar() == 'Book "7" é\\'
    assert sum(seen) < 60
