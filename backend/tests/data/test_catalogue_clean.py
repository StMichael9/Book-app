"""Catalogue clean-up batch: each rule on fixtures, a shelved book is never deleted, a merge keeps every reader entry."""
import importlib
import uuid

import pytest
from sqlalchemy import select, text

cc = None  # imported once the test database is configured: importing the app's models earlier would bind the wrong database


@pytest.fixture(autouse=True)
def _module(app_modules):
    global cc
    cc = importlib.import_module("data.catalogue_clean")


def book(id, title, *, popularity=None, quality=None, listed=True, complete=True, year=2000, author=1, source=None,
         description="d", aliases=()):
    return cc.Book(id=id, source_id=source or f"/works/OL{id}W", title=title, title_key=title.lower(), description=description,
                   popularity=popularity, quality_score=quality, is_listed=listed, is_complete=complete, published_year=year,
                   first_author=author, alias_keys=frozenset(a.lower() for a in aliases))


def plan_of(books, shelved=(), source_aliases=None, ol=None, popularity=None, describe=None):
    return cc.make_plan(books, set(shelved), source_aliases or {}, ol or {}, popularity or {}, describe)


def deleted(plan, reason=None):
    return {d["id"] for d in plan.deletes if reason is None or d["reason"] == reason}


# --- rule 1 -----------------------------------------------------------------------------------------------------------

def test_hidden_low_quality_and_derivative_books_are_deleted_and_the_rest_kept():
    books = [book(1, "Fine Book", popularity=5), book(2, "Hidden", listed=False), book(3, "Poor", quality=40, listed=False),
             book(4, "Atomic Habits Journal"), book(5, "Summary of Fine Book"), book(6, "Study Guide: Fine"), book(7, "Workbook for X")]
    plan = plan_of(books)
    assert deleted(plan, "hidden") == {2} and deleted(plan, "low_quality") == {3}
    assert deleted(plan, "derivative") == {4, 5, 6, 7} and 1 not in deleted(plan)


def test_a_shelved_book_is_never_deleted_by_any_rule():
    books = [book(1, "Hidden", listed=False), book(2, "Poor", quality=10, listed=False), book(3, "Atomic Habits Journal"),
             book(4, "No Description", description=None), book(5, "No Description Twin", description=" ", popularity=1)]
    plan = plan_of(books, shelved={1, 2, 3, 4, 5})
    assert plan.deletes == [] and plan.facts["shelved_but_would_have_been_deleted"] == 3


# --- rule 2 -----------------------------------------------------------------------------------------------------------

def test_no_description_unpopular_books_go_and_popular_ones_are_kept_and_filled():
    books = [book(i, f"Pop {i}", popularity=float(i)) for i in range(1, 6)]            # median 3
    books += [book(10, "Blank low", description=None, popularity=1.0), book(11, "Blank none", description=None),
              book(12, "Blank high", description=None, popularity=9.0), book(13, "Blank high two", description="  ", popularity=8.0)]
    plan = plan_of(books, ol={"/works/OL12W": {"description": " A good story. "}})
    assert deleted(plan, "no_description_unpopular") == {10, 11}
    assert [d["id"] for d in plan.descriptions] == [12] and plan.descriptions[0]["text"] == "A good story."
    assert plan.facts["descriptions_not_found"] == 1                                    # 13 is kept but nothing was found for it


def test_a_foreign_edition_of_a_work_we_hold_in_english_goes_even_if_popular():
    english = book(1, "The Little Prince", popularity=50, author=7)
    foreign = book(2, "Le Petit Prince", description=None, popularity=99, author=7, aliases=["The Little Prince"])
    other_author = book(3, "Le Petit Prince Two", description=None, popularity=99, author=8, aliases=["The Little Prince"])
    linked = book(4, "El Principito", description=None, popularity=99, author=7)
    plan = plan_of([english, foreign, other_author, linked], source_aliases={"/works/OL4W": "/works/OL1W"})
    assert deleted(plan, "foreign_edition_of_held_work") == {2, 4}                      # the same author, by alias or by work link
    assert 3 not in deleted(plan, "foreign_edition_of_held_work")                       # a different author is not the same work


def test_the_description_fallback_is_asked_only_for_kept_books():
    asked = []
    books = [book(1, "Pop", popularity=9), book(2, "Kept blank", description=None, popularity=9),
             book(3, "Dropped blank", description=None)]
    plan = plan_of(books, describe=lambda b: asked.append(b.id) or "from the api")
    assert asked == [2] and plan.descriptions[0]["text"] == "from the api"


# --- rule 3 -----------------------------------------------------------------------------------------------------------

def test_duplicates_with_the_same_title_key_and_first_author_merge_into_the_best():
    a = book(1, "Atomic Habits", popularity=1, author=5)
    b = book(2, "Atomic Habits", popularity=9, author=5, complete=False)
    c = book(3, "Atomic Habits", popularity=9, author=5)                                 # same popularity, complete: wins
    d = book(4, "Atomic Habits", popularity=99, author=6)                                # another author: separate
    plan = plan_of([a, b, c, d])
    assert len(plan.merges) == 1 and plan.merges[0]["keep"] == 3
    assert sorted(x["id"] for x in plan.merges[0]["drops"]) == [1, 2] and plan.facts["books_after"] == 2


def test_a_deleted_book_is_not_also_merged():
    plan = plan_of([book(1, "Same", popularity=1), book(2, "Same", popularity=5, listed=False)])
    assert deleted(plan) == {2} and plan.merges == []


# --- rules 4 and 5 ----------------------------------------------------------------------------------------------------

def test_the_first_publication_year_replaces_a_later_year_only():
    books = [book(1, "Fourth Grade", year=1984), book(2, "Older Already", year=1900), book(3, "No Year Known", year=None)]
    plan = plan_of(books, ol={"/works/OL1W": {"first_publish_year": 1972}, "/works/OL2W": {"first_publish_year": 1950},
                              "/works/OL3W": {"first_publish_year": 1999}})
    assert {(y["id"], y["from"], y["to"]) for y in plan.years} == {(1, 1984, 1972), (3, None, 1999)}


def test_missing_popularity_is_filled_and_an_existing_score_is_not_replaced():
    books = [book(1, "A"), book(2, "B", popularity=3.0)]
    plan = plan_of(books, popularity={"/works/OL1W": 7.5, "/works/OL2W": 99.0})
    assert [(p["id"], p["value"]) for p in plan.popularity] == [(1, 7.5)]


def test_the_report_has_counts_samples_and_the_source_aliases_answer():
    plan = plan_of([book(1, "Fine", popularity=1), book(2, "Hidden One", listed=False)])
    text_ = cc.report(plan, 300.0, {"rows": 5, "mb": 72})
    assert "Books before: **2**" in text_ and "Hidden One" in text_ and "NOT safe to delete" in text_ and "72 MB" in text_


# --- apply, on the real test database ---------------------------------------------------------------------------------

@pytest.fixture()
def world(db_session, app_modules):
    models = app_modules["models"]

    class W:
        pass

    w = W()
    w.models, w.db = models, db_session

    def make(title, *, author=None, popularity=None, source=None, year=1999, description="d"):
        item = models.Book(title=title, description=description, page_count=100, published_year=year, popularity=popularity,
                           cover_image_url="https://covers.example/x.jpg", source_id=source or f"/works/OL6{uuid.uuid4().int % 10**6:06d}W")
        if author is not None:
            item.authors.append(author)
        db_session.add(item)
        db_session.commit()
        return item

    w.make = make
    w.author = models.Author(name="Clean Author", source_id=f"/authors/OL6{uuid.uuid4().int % 10**6:06d}A")
    db_session.add(w.author)
    db_session.commit()
    w.reader = lambda: _reader(db_session, models)
    return w


def _reader(db, models):
    user = models.User(email=f"cl-{uuid.uuid4().hex[:8]}@example.test", hashed_password="x")
    db.add(user)
    db.commit()
    return user


def changes(**parts):
    return {"version": cc.CHANGES_VERSION, "deletes": [], "merges": [], "years": [], "popularity": [], "descriptions": [], **parts}


def delete_entry(item, reason="hidden"):
    return {"id": item.id, "source_id": item.source_id, "title": item.title, "reason": reason}


def run(db, data, **kw):
    result = cc.apply_changes(db.connection(), data, **kw)
    db.commit()
    return result


def test_apply_deletes_with_cascades_and_never_a_book_a_reader_holds(world):
    models, db = world.models, world.db
    gone, held = world.make("Gone"), world.make("Held")
    gone_id, held_id = gone.id, held.id
    db.add(models.Edition(book_id=gone.id, source_id="/books/OL6E"))
    db.add(models.BookTitleAlias(book_id=gone.id, title="Alias", language="eng", source="openlibrary_edition"))
    db.add(models.UserBook(user_id=world.reader().id, book_id=held.id, is_owned=True))
    db.commit()
    result = run(db, changes(deletes=[delete_entry(gone), delete_entry(held)]))
    assert result["deleted"] == 1 and result["delete_kept_because_held_or_changed"] == 1
    db.expire_all()
    assert db.get(models.Book, gone_id) is None and db.get(models.Book, held_id) is not None
    assert db.scalar(select(models.Edition.id).where(models.Edition.book_id == gone_id)) is None      # cascades
    assert db.scalar(select(models.BookTitleAlias.id).where(models.BookTitleAlias.book_id == gone_id)) is None


def test_apply_is_idempotent(world):
    models, db = world.models, world.db
    doomed = world.make("Doomed")
    late = world.make("Late Year", year=1984)
    blank = world.make("Blank", description=None)
    data = changes(deletes=[delete_entry(doomed)], years=[{"id": late.id, "to": 1972}],
                   popularity=[{"id": late.id, "value": 4.0}], descriptions=[{"id": blank.id, "text": "Filled."}])
    first = run(db, data)
    second = run(db, data)
    assert first["deleted"] == 1 and first["years_set"] == 1 and first["popularity_set"] == 1 and first["descriptions_set"] == 1
    assert second.get("deleted", 0) == 0 and second["delete_already_gone"] == 1
    assert second.get("years_set", 0) == second.get("popularity_set", 0) == second.get("descriptions_set", 0) == 0
    db.expire_all()
    assert db.get(models.Book, late.id).published_year == 1972 and db.get(models.Book, blank.id).description == "Filled."


def test_a_merge_keeps_every_user_books_row_and_moves_editions_tags_and_aliases(world):
    models, db = world.models, world.db
    keep = world.make("Same Book", author=world.author, popularity=9, source="/works/OL6900001W")
    dup = world.make("Same Book (Alt)", author=world.author, popularity=1, source="/works/OL6900002W")
    keep_id, dup_id = keep.id, dup.id
    tag = models.Tag(name=f"mergetag-{uuid.uuid4().hex[:5]}", type=models.TagType.genre)
    db.add_all([models.Edition(book_id=dup.id, source_id="/books/OL6900002M"), tag])
    db.commit()
    dup.tags.append(tag)
    db.add(models.BookTitleAlias(book_id=dup.id, title="Dup Alias", language="eng", source="openlibrary_edition"))
    r1, r2, r3 = world.reader(), world.reader(), world.reader()
    entries = [models.UserBook(user_id=r1.id, book_id=dup.id, is_owned=True), models.UserBook(user_id=r2.id, book_id=dup.id, is_wanted=True),
               models.UserBook(user_id=r3.id, book_id=keep.id, is_owned=True)]
    db.add_all(entries)
    db.commit()
    entry_ids = {e.id for e in entries}
    tag_id = tag.id
    merge = {"keep": keep.id, "keep_source": keep.source_id, "keep_title": keep.title,
             "drops": [{"id": dup.id, "source_id": dup.source_id, "title": dup.title}]}
    result = run(db, changes(merges=[merge]))
    db.expire_all()
    assert result["merged_away"] == 1 and db.get(models.Book, dup_id) is None
    rows = db.execute(select(models.UserBook.id, models.UserBook.book_id)).all()
    assert {r.id for r in rows if r.id in entry_ids} == entry_ids                    # every reader entry survives
    assert all(r.book_id == keep_id for r in rows if r.id in entry_ids)
    assert db.scalar(select(models.Edition.book_id).where(models.Edition.source_id == "/books/OL6900002M")) == keep_id
    assert tag_id in {t.id for t in db.get(models.Book, keep_id).tags}
    assert {a.title for a in db.get(models.Book, keep_id).title_aliases} >= {"Dup Alias", "Same Book (Alt)"}
    assert db.scalar(text("SELECT canonical_source_id FROM catalogue_source_aliases WHERE old_source_id = '/works/OL6900002W'")) == "/works/OL6900001W"
    assert run(db, changes(merges=[merge]))["merge_already_done"] == 1                # and again is a no-op


def test_a_reader_who_holds_both_copies_keeps_both_entries_and_the_copy_stays(world):
    models, db = world.models, world.db
    keep = world.make("Twin", author=world.author, popularity=9)
    dup = world.make("Twin", author=world.author, popularity=1)
    reader = world.reader()
    both = [models.UserBook(user_id=reader.id, book_id=keep.id, is_owned=True), models.UserBook(user_id=reader.id, book_id=dup.id, is_wanted=True)]
    db.add_all(both)
    db.commit()
    ids = [e.id for e in both]
    dup_id = dup.id
    result = run(db, changes(merges=[{"keep": keep.id, "keep_source": keep.source_id, "keep_title": keep.title,
                                      "drops": [{"id": dup.id, "source_id": dup.source_id, "title": dup.title}]}]))
    db.expire_all()
    assert result["merge_kept_copy_reader_holds_both"] == 1 and db.get(models.Book, dup_id) is not None
    assert len(db.scalars(select(models.UserBook.id).where(models.UserBook.id.in_(ids))).all()) == 2


def test_a_change_that_would_pass_the_size_limit_rolls_back(world):
    models, db = world.models, world.db
    blank = world.make("Blank Size", description=None)
    blank_id = blank.id
    with pytest.raises(RuntimeError):
        cc.apply_changes(db.connection(), changes(descriptions=[{"id": blank_id, "text": "x"}]), max_mb=1)
    db.rollback()
    assert db.get(models.Book, blank_id).description is None


def test_the_shelved_query_lists_every_referenced_book(world):
    models, db = world.models, world.db
    a, b = world.make("Shelf A"), world.make("Shelf B")
    db.add(models.UserBook(user_id=world.reader().id, book_id=a.id, is_owned=True))
    db.commit()
    ids = {row[0] for row in db.execute(text(cc.SHELVED_SQL))}
    assert a.id in ids and b.id not in ids


def test_read_books_gives_the_first_author_and_alias_keys(world):
    models, db = world.models, world.db
    item = world.make("Reading Back", author=world.author)
    db.add(models.BookTitleAlias(book_id=item.id, title="The Other Name", language="eng", source="openlibrary_edition"))
    db.commit()
    found = {b.id: b for b in cc.read_books(db.connection())}[item.id]
    assert found.first_author == world.author.id and found.alias_keys == frozenset({"other name"})
