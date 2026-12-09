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
         description="d", aliases=(), authors=None, key=None):
    return cc.Book(id=id, source_id=source or f"/works/OL{id}W", title=title, title_key=(key or title).lower(), description=description,
                   popularity=popularity, quality_score=quality, is_listed=listed, is_complete=complete, published_year=year,
                   first_author=author, alias_keys=frozenset(a.lower() for a in aliases),
                   authors=frozenset(authors or ()))


def plan_of(books, shelved=(), source_aliases=None, ol=None, popularity=None, describe=None, authors=None, **options):
    return cc.make_plan(books, set(shelved), source_aliases or {}, ol or {}, popularity or {}, describe, authors, **options)


def deleted(plan, reason=None):
    return {d["id"] for d in plan.deletes if reason is None or d["reason"] == reason}


# --- rule 1 -----------------------------------------------------------------------------------------------------------

def test_hidden_low_quality_and_derivative_books_are_deleted_and_the_rest_kept():
    books = [book(1, "Fine Book", popularity=5), book(2, "Hidden", listed=False, author=None), book(3, "Poor", quality=40, listed=False, author=None),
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
    plan = plan_of([book(1, "Fine", popularity=1), book(2, "Hidden One", listed=False, author=None)])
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
    return {"version": cc.CHANGES_VERSION, "deletes": [], "merges": [], "years": [], "popularity": [], "descriptions": [],
            "author_merges": [], "unlist": [], "relist": [], **parts}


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


# --- rule 7: one person, several author rows ----------------------------------------------------------------------------

PEOPLE = {1: {"source_id": "/authors/OL1A", "name": "George Orwell"}, 2: {"source_id": "/authors/OL2A", "name": "george  ORWELL."},
          3: {"source_id": "/authors/OL3A", "name": "Irving Howe"}, 4: {"source_id": "/authors/OL4A", "name": "George Orwell"}}


def test_two_rows_for_one_person_with_a_book_in_common_merge_into_the_row_with_more_books():
    books = [book(1, "Nineteen Eighty Four", author=1, authors=[1], popularity=1), book(2, "Animal Farm", author=1, authors=[1]),
             book(3, "Nineteen Eighty Four", author=3, authors=[3, 2], popularity=9)]          # an editor first, then Orwell's second row
    plan = plan_of(books, authors=PEOPLE)
    assert [(m["keep"], [d["id"] for d in m["drops"]]) for m in plan.author_merges] == [(1, [2])]
    assert plan.author_merges[0]["drops"][0]["source_id"] == "/authors/OL2A"
    assert [(m["keep"], [d["id"] for d in m["drops"]]) for m in plan.merges] == [(3, [1])]       # and the copies are found despite the editor


def test_same_name_without_a_book_in_common_is_two_people_and_different_names_never_merge():
    books = [book(1, "First Book", authors=[1]), book(2, "Other Book", authors=[4]), book(3, "Shared Title", authors=[1]),
             book(4, "Shared Title", authors=[3])]
    plan = plan_of(books, authors=PEOPLE)
    assert plan.author_merges == [] and plan.merges == []


def test_the_author_merge_is_optional_and_off_without_author_rows():
    books = [book(1, "Same", author=1, authors=[1]), book(2, "Same", author=2, authors=[2])]
    assert plan_of(books).author_merges == []


def test_a_book_that_lists_the_same_person_twice_stays_one_book():
    books = [book(1, "Twice", authors=[1, 4], popularity=3), book(2, "Twice", authors=[4], popularity=1)]
    plan = plan_of(books, authors=PEOPLE)
    assert len(plan.author_merges) == 1 and [(m["keep"], [d["id"] for d in m["drops"]]) for m in plan.merges] == [(1, [2])]


# --- rule 8: textbooks and reference books ---------------------------------------------------------------------------------

def test_textbooks_and_reference_books_are_flagged_but_never_shelved_or_ordinary_books():
    books = [book(1, "Principles of Anatomy and Physiology"), book(2, "A Good Novel", description="A textbook example of a thriller."),
             book(3, "The Hobbit"), book(4, "Gray's Anatomy Textbook"), book(5, "Anatomy of a Murder")]
    plan = plan_of(books, shelved={4})
    assert {u["id"] for u in plan.unlist} == {1, 2}
    assert 3 not in {u["id"] for u in plan.unlist} and 4 not in {u["id"] for u in plan.unlist} and 5 not in {u["id"] for u in plan.unlist}
    assert plan.facts["unlist_candidates"] == len(plan.unlist)


def test_the_report_names_the_author_merges_and_the_unlist_candidates():
    books = [book(1, "Nineteen Eighty Four", authors=[1]), book(2, "Nineteen Eighty Four", authors=[2]),
             book(3, "Principles of Anatomy and Physiology")]
    text_ = cc.report(plan_of(books, authors=PEOPLE), 100.0)
    assert "## 7. Author rows merged: 1 people" in text_ and "## 8. Textbook and reference books to unlist: 1" in text_
    assert "Principles of Anatomy and Physiology (title)" in text_


def test_apply_merges_author_rows_repoints_every_link_and_keeps_the_old_key(world):
    models, db = world.models, world.db
    keep = models.Author(name="Merge Person", source_id="/authors/OL6001A")
    dup = models.Author(name="merge person", source_id="/authors/OL6002A")
    db.add_all([keep, dup])
    db.commit()
    only_dup = world.make("Only Dup Title", author=dup)
    both = world.make("Both Title", author=keep)
    both.authors.append(dup)
    db.commit()
    keep_id, dup_id, only_id, both_id = keep.id, dup.id, only_dup.id, both.id
    data = changes(author_merges=[{"keep": keep_id, "keep_source": "/authors/OL6001A", "keep_name": "Merge Person",
                                   "drops": [{"id": dup_id, "source_id": "/authors/OL6002A", "name": "merge person"}]}])
    first = run(db, data)
    second = run(db, data)
    db.expire_all()
    assert first["authors_merged_away"] == 1 and second["author_merge_already_done"] == 1 and second.get("authors_merged_away", 0) == 0
    assert db.get(models.Author, dup_id) is None
    assert [a.id for a in db.get(models.Book, only_id).authors] == [keep_id]
    assert [a.id for a in db.get(models.Book, both_id).authors] == [keep_id]
    alias = db.get(models.CatalogueSourceAlias, "/authors/OL6002A")
    assert alias.canonical_source_id == "/authors/OL6001A" and alias.source_type == "merged_author"


def test_apply_skips_an_author_merge_when_the_kept_row_changed(world):
    models, db = world.models, world.db
    keep = models.Author(name="Moved Person", source_id="/authors/OL6003A")
    dup = models.Author(name="Moved Person", source_id="/authors/OL6004A")
    db.add_all([keep, dup])
    db.commit()
    result = run(db, changes(author_merges=[{"keep": keep.id, "keep_source": "/authors/OL9999A", "keep_name": "x",
                                             "drops": [{"id": dup.id, "source_id": "/authors/OL6004A", "name": "x"}]}]))
    assert result["author_merge_skipped_keep_missing"] == 1 and db.get(models.Author, dup.id) is not None


def test_apply_unlists_by_quality_score_and_never_a_book_a_reader_holds(world):
    models, db = world.models, world.db
    reference, held = world.make("Reference Book"), world.make("Held Reference")
    db.add(models.UserBook(user_id=world.reader().id, book_id=held.id))
    db.commit()
    ids = (reference.id, held.id)
    entries = [{"id": b.id, "source_id": b.source_id, "title": b.title, "why": "title"} for b in (reference, held)]
    first = run(db, changes(unlist=entries))
    run(db, changes(unlist=entries))
    db.expire_all()
    assert first["unlisted"] == 1
    assert db.get(models.Book, ids[0]).is_listed is False and db.get(models.Book, ids[0]).quality_score == 59
    assert db.get(models.Book, ids[1]).is_listed is True


# --- T86: exclusions -----------------------------------------------------------------------------------------------------------

def test_a_protected_book_is_never_deleted_but_is_still_filled_and_an_older_one_goes():
    pop = [book(i, f"Pop {i}", popularity=float(i)) for i in range(1, 6)]               # median 3
    new = book(900, "New Blank", description=None, popularity=1.0, source="/works/OL900W")
    old = book(10, "Old Blank", description=None, popularity=1.0, source="/works/OL10W", author=2)
    plan = plan_of(pop + [new, old], ol={"/works/OL900W": {"description": "Found it."}}, protect_from_id=900)
    assert deleted(plan) == {10}
    assert [d["id"] for d in plan.descriptions] == [900] and plan.facts["protected_saved"] == 1
    assert "Protected (id ≥ 900): 1 books that would otherwise have been deleted" in cc.report(plan, 1.0)


def test_a_protected_hidden_low_quality_or_derivative_book_stays_and_protection_is_off_by_default():
    books = [book(5, "Hidden", listed=False, author=None), book(950, "Hidden New", listed=False, author=None), book(951, "Poor New", quality=10, listed=False, author=None),
             book(952, "Summary of Something", popularity=9)]
    assert deleted(plan_of(books, protect_from_id=900)) == {5}
    assert deleted(plan_of(books)) == {5, 950, 951, 952}


def test_a_protected_copy_can_be_kept_in_a_merge_but_is_never_folded_away():
    kept = book(1, "Twin", popularity=9)
    new_twin = book(901, "Twin", popularity=1)
    old_twin = book(2, "Twin", popularity=2)
    plan = plan_of([kept, new_twin, old_twin], protect_from_id=900)
    assert [(m["keep"], [d["id"] for d in m["drops"]]) for m in plan.merges] == [(1, [2])]
    better_new = book(902, "Other", popularity=9)
    plan = plan_of([better_new, book(3, "Other", popularity=1)], protect_from_id=900)
    assert [(m["keep"], [d["id"] for d in m["drops"]]) for m in plan.merges] == [(902, [3])]


def test_the_last_copy_of_a_popular_work_is_kept_and_relisted_and_the_other_copy_goes():
    median_makers = [book(i, f"Pop {i}", popularity=float(i), author=5) for i in range(1, 6)]    # median 3
    books = median_makers + [book(20, "Jane Eyre", listed=False, popularity=50, author=9), book(21, "Jane Eyre", listed=False, popularity=7, author=9)]
    plan = plan_of(books)
    assert deleted(plan) == {21} and [r["id"] for r in plan.relist] == [20] and plan.relist[0]["why"] == "last_copy"
    assert plan.facts["last_copy_kept"] == 1 and plan.facts["last_copy_relisted"] == 1 and plan.facts["delete_reasons"]["hidden"] == 1
    text_ = cc.report(plan, 1.0)
    assert "Kept as last copy of a work (not deleted): 1 (relisted: 1)" in text_ and "relisted: Jane Eyre (id 20)" in text_


def test_an_unpopular_last_copy_is_kept_unlisted_and_a_hidden_low_quality_one_too():
    makers = [book(i, f"Pop {i}", popularity=float(i), author=5) for i in range(1, 6)]
    books = makers + [book(30, "Obscure", listed=False, popularity=1, author=9, description=None),
                      book(31, "Poor Work", listed=False, quality=20, popularity=None, author=9)]
    plan = plan_of(books)
    assert deleted(plan) == set() and plan.relist == [] and plan.facts["last_copy_kept"] == 2
    assert 30 not in {d["id"] for d in plan.deletes}                                    # not removed by the no-description rule either


def test_a_work_with_a_listed_copy_or_a_shelved_copy_or_a_derivative_copy_is_unchanged():
    makers = [book(i, f"Pop {i}", popularity=float(i), author=5) for i in range(1, 6)]
    listed = [book(40, "Has Listed", author=9), book(41, "Has Listed", listed=False, author=9)]
    assert deleted(plan_of(makers + listed)) == {41}
    shelved = [book(50, "Shelf", listed=False, author=9), book(51, "Shelf", listed=False, author=9)]
    assert deleted(plan_of(makers + shelved, shelved={50})) == {51}
    new = [book(60, "Fresh", listed=False, author=9), book(901, "Fresh", listed=False, author=9)]
    assert deleted(plan_of(makers + new, protect_from_id=900)) == {60}                   # a protected copy is still there: nothing special
    assert plan_of(makers + new, protect_from_id=900).relist == []


def test_a_last_copy_without_the_cover_pages_or_year_is_not_relisted():
    makers = [book(i, f"Pop {i}", popularity=float(i), author=5) for i in range(1, 6)]
    bare = book(70, "Bare", listed=False, popularity=50, author=9)
    bare.listable = False
    plan = plan_of(makers + [bare])
    assert plan.relist == [] and deleted(plan) == set() and plan.facts["last_copy_kept"] == 1


def test_skipping_the_unlisting_still_reports_the_candidates():
    books = [book(1, "Principles of Anatomy and Physiology"), book(2, "The Hobbit")]
    plan = plan_of(books)
    assert [u["id"] for u in plan.unlist] == [1]                                        # off by default in the function
    skipped = cc.make_plan(books, set(), {}, {}, {}, skip_unlist=True)
    assert skipped.as_json()["unlist"] == [] and [u["id"] for u in skipped.unlist_candidates] == [1]
    assert skipped.facts["unlist_candidates"] == 1
    text_ = cc.report(skipped, 1.0)
    assert "Not applied: textbook/reference candidates for review: 1" in text_ and "Principles of Anatomy and Physiology (title)" in text_


def test_apply_relists_a_hidden_low_quality_copy_in_the_one_transaction_and_a_dry_run_rolls_back(world):
    models, db = world.models, world.db
    hidden = world.make("Last Copy", popularity=40)
    hidden.quality_score = 20
    bare = world.make("No Cover")
    bare.quality_score, bare.cover_image_url = 20, None
    db.commit()
    entries = [{"id": b.id, "source_id": b.source_id, "title": b.title, "why": "last_copy"} for b in (hidden, bare)]
    assert db.get(models.Book, hidden.id).is_listed is False
    with pytest.raises(RuntimeError):                                                    # a failure after the relist rolls it back
        cc.apply_changes(db.connection(), changes(relist=entries), max_mb=1)
    db.rollback()
    db.expire_all()
    assert db.get(models.Book, hidden.id).is_listed is False
    first = run(db, changes(relist=entries))
    again = run(db, changes(relist=entries))
    db.expire_all()
    assert first["relisted"] == 1 and again.get("relisted", 0) == 0                      # the copy with no cover cannot be listed
    assert db.get(models.Book, hidden.id).is_listed is True and db.get(models.Book, bare.id).is_listed is False


def test_a_change_file_without_a_relist_list_still_applies(world):
    old = {k: v for k, v in changes().items() if k != "unlist"}
    assert run(world.db, old)["database_mb_after"] > 0
