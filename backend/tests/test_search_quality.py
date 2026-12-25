"""Search quality: /autocomplete/books and /books?book= share one matching and ranking, one copy of each book,
derivatives below the real thing, and no near-miss spellings once there are plenty of real matches."""
import uuid

import pytest
from sqlalchemy import delete, event


@pytest.fixture()
def shelf(db_session, app_modules):
    models = app_modules["models"]
    made = {"books": [], "authors": []}

    class S:
        pass

    s = S()
    s.models = models
    authors = {}

    def book(title, author="Zed Writer", popularity=None, year=1999, complete=True, quality=None):
        item = models.Book(title=title, description="d" if complete else None, page_count=200, published_year=year,
                           popularity=popularity, quality_score=quality,
                           cover_image_url=f"https://covers.example/{uuid.uuid4().hex[:6]}.jpg",
                           source_id=f"/works/OL8{uuid.uuid4().int % 10**6:06d}W")
        db_session.add(item)
        db_session.flush()
        if author:
            if author not in authors:
                row = models.Author(name=author, source_id=f"/authors/OL8{uuid.uuid4().int % 10**6:06d}A")
                db_session.add(row)
                db_session.flush()
                authors[author] = row
                made["authors"].append(row.id)
            item.authors.append(authors[author])
        db_session.commit()
        made["books"].append(item.id)
        return item

    s.book = book
    yield s
    db_session.rollback()
    db_session.execute(delete(models.Book).where(models.Book.id.in_(made["books"])))
    db_session.execute(delete(models.Author).where(models.Author.id.in_(made["authors"])))
    db_session.commit()


def suggest(client, q, **params):
    r = client.get("/autocomplete/books", params={"q": q, **params})
    assert r.status_code == 200, r.text
    return [(row["id"], row["title"]) for row in r.json()]


def listing(client, q, **params):
    r = client.get("/books", params={"book": q, **params})
    assert r.status_code == 200, r.text
    return r.json()


def both(client, q, limit=8):
    """The ids each endpoint returns for the same words, in order."""
    return [row[0] for row in suggest(client, q, limit=limit)], [item["id"] for item in listing(client, q, size=50)["items"]]


def test_an_exact_title_beats_better_known_prefix_and_contains_titles_on_both_endpoints(client, shelf):
    prefix = shelf.book("Quillborne Wing Rising", popularity=900)
    contains = shelf.book("The Last Quillborne Wing Left", popularity=800)
    exact = shelf.book("Quillborne Wing", popularity=5)
    for ids in both(client, "quillborne wing"):
        assert ids == [exact.id, prefix.id, contains.id]


def test_within_a_rank_the_better_known_book_comes_first(client, shelf):
    low = shelf.book("Quillborne Tales", popularity=5)
    high = shelf.book("Quillborne Stories", popularity=50)
    unknown = shelf.book("Quillborne Letters")
    for ids in both(client, "quillborne"):
        assert ids == [high.id, low.id, unknown.id]


def test_two_copies_of_one_book_by_the_same_author_show_once_keeping_the_best(client, shelf):
    thin = shelf.book("Quillborne Habits", author="Jane Quill", popularity=10)
    best = shelf.book("Quillborne Habits", author="Jane Quill", popularity=90)
    for ids in both(client, "quillborne habits"):
        assert ids == [best.id]
    assert thin.id != best.id


def test_a_tie_on_popularity_goes_to_complete_then_quality_then_lowest_id(client, shelf):
    shelf.book("Quillborne Ties", author="Tie Author", popularity=7, complete=False)
    complete = shelf.book("Quillborne Ties", author="Tie Author", popularity=7)
    shelf.book("Quillborne Ties", author="Tie Author", popularity=7, quality=70)  # complete and equal popularity: quality wins
    best = shelf.book("Quillborne Ties", author="Tie Author", popularity=7, quality=95)
    twin = shelf.book("Quillborne Ties", author="Tie Author", popularity=7, quality=95)
    assert best.id < twin.id and complete.id < best.id
    for ids in both(client, "quillborne ties"):
        assert ids == [best.id]


def test_the_same_title_by_different_authors_stays_separate(client, shelf):
    one = shelf.book("Quillborne Echo", author="First Author", popularity=3)
    two = shelf.book("Quillborne Echo", author="Second Author", popularity=2)
    for ids in both(client, "quillborne echo"):
        assert ids == [one.id, two.id]


def test_1984_and_nineteen_eighty_four_by_one_author_are_one_book(client, shelf):
    a = shelf.book("Quillborne Nineteen Eighty-Four", author="G Orwell", popularity=1)
    b = shelf.book("Quillborne 1984", author="G Orwell", popularity=8)
    shelf.book("Quillborne Nineteen Eighty-Four", author="G Orwell", popularity=2)
    for ids in both(client, "quillborne 1984"):
        assert ids == [b.id]
    assert a.id != b.id


def test_derivatives_rank_below_the_others_of_the_same_rank_but_are_not_hidden(client, shelf):
    plain = shelf.book("Atomic Quillborne: The Sequel", author="Real Author", popularity=2)
    journal = shelf.book("Atomic Quillborne Journal", author="Other One", popularity=999)
    workbook = shelf.book("Atomic Quillborne Workbook", author="Other Two", popularity=998)
    study = shelf.book("Atomic Quillborne Study Guide", author="Other Three", popularity=997)
    summary = shelf.book("Summary : Atomic Quillborne", author="Other Four", popularity=996)
    companion = shelf.book("Companion Workbook : Atomic Quillborne", author="Other Five", popularity=995)
    exact = shelf.book("Atomic Quillborne", author="Real Author", popularity=1)
    for ids in both(client, "atomic quillborne"):
        assert ids[:2] == [exact.id, plain.id]      # exact title first, then the real prefix match
        assert set(ids[2:]) == {journal.id, workbook.id, study.id, summary.id, companion.id}  # still there
    assert both(client, "atomic quillborne")[1][2:4] == [journal.id, workbook.id]  # prefix derivatives by popularity


def test_near_misses_are_dropped_when_there_are_five_real_matches(client, shelf):
    for n in range(5):
        shelf.book(f"Quillborne Real {n}", popularity=10 - n)
    shelf.book("Quillbourne Reel Xtra", popularity=999)  # a near miss
    titles = [t for _, t in suggest(client, "quillborne rea")]
    assert len(titles) == 5 and all(t.startswith("Quillborne Real") for t in titles)


def test_near_misses_still_fill_in_when_there_are_fewer_than_five(client, shelf):
    shelf.book("Quillborne Real 0", popularity=3)
    shelf.book("Zorbonic Quillborne Reel Tale")
    near = shelf.book("Quillbourne Reel", popularity=1)
    assert near.id in [i for i, _ in suggest(client, "quillborne reel")]


def test_pagination_counts_groups_not_copies(client, shelf):
    for n in range(3):
        shelf.book(f"Quillborne Pages {n}", author="Pager", popularity=10 - n)
        shelf.book(f"Quillborne Pages {n}", author="Pager", popularity=1)  # a poorer copy of each
    first = listing(client, "quillborne pages", size=2, page=1)
    second = listing(client, "quillborne pages", size=2, page=2)
    assert first["total"] == 3 and len(first["items"]) == 2 and len(second["items"]) == 1
    assert not {i["id"] for i in first["items"]} & {i["id"] for i in second["items"]}


def test_autocomplete_is_one_statement_and_keeps_its_shape(client, shelf, app_modules):
    book = shelf.book("Quillborne Shape", author="Ada Shape", popularity=1, year=2001)
    engine = app_modules["database"].engine
    seen = []
    watch = lambda conn, cursor, statement, *a: seen.append(statement)  # noqa: E731
    event.listen(engine, "before_cursor_execute", watch)
    try:
        rows = client.get("/autocomplete/books", params={"q": "quillborne shape"}).json()
    finally:
        event.remove(engine, "before_cursor_execute", watch)
    assert rows == [{"id": book.id, "title": "Quillborne Shape", "authors": ["Ada Shape"], "cover_url": book.cover_image_url, "year": 2001}]
    assert len([s for s in seen if s.lstrip().upper().startswith(("SELECT", "WITH", "SET"))]) == 1


# --- copies by a shared author, not by the lowest author id ---------------------------------------------------------------

@pytest.fixture()
def people(db_session, app_modules):
    """Author rows made on demand, one per call (so one name can have several rows), removed afterwards."""
    models = app_modules["models"]
    made = []

    def person(name):
        row = models.Author(name=name, source_id=f"/authors/OL8{uuid.uuid4().int % 10**6:06d}A")
        db_session.add(row)
        db_session.commit()
        made.append(row.id)
        return row

    yield person
    db_session.rollback()
    db_session.execute(delete(models.Author).where(models.Author.id.in_(made)))
    db_session.commit()


def copy_by(db_session, shelf, title, popularity, *people_rows):
    book = shelf.book(title, author=None, popularity=popularity)
    for row in people_rows:
        book.authors.append(row)
    db_session.commit()
    return book


def test_two_author_rows_for_one_person_make_one_book_even_when_an_editor_is_listed_first(client, shelf, people, db_session):
    editor, first, second = people("Irving Howe Qx"), people("George Orwellq"), people("George Orwellq")
    low = copy_by(db_session, shelf, "Nineteen Eighty Qz Four", 5, editor, first)
    high = copy_by(db_session, shelf, "Nineteen Eighty Qz Four", 50, second)
    for ids in both(client, "nineteen eighty qz four"):
        assert ids == [high.id]
    assert low.id not in both(client, "nineteen eighty qz four")[1]


def test_names_match_without_case_punctuation_or_spacing(client, shelf, people, db_session):
    one, two = people("G. Orwellq  Jr"), people("g orwellq jr")
    a = copy_by(db_session, shelf, "Animal Qz Farm", 10, one)
    b = copy_by(db_session, shelf, "Animal Qz Farm", 20, two)
    assert both(client, "animal qz farm")[1] == [b.id]


def test_one_shared_co_author_is_enough_but_unrelated_authors_stay_apart(client, shelf, people, db_session):
    shared, other, third = people("Pat Sharedq"), people("Sam Otherq"), people("Lee Thirdq")
    a = copy_by(db_session, shelf, "Joint Qz Work", 10, shared, other)
    b = copy_by(db_session, shelf, "Joint Qz Work", 20, shared, third)
    c = copy_by(db_session, shelf, "Joint Qz Work", 30, people("Unrelated Personq"))
    assert set(both(client, "joint qz work")[1]) == {b.id, c.id}


def test_the_better_copy_is_kept_whichever_has_the_lower_author_id(client, shelf, people, db_session):
    first, second = people("Ida Namedq"), people("Ida Namedq")
    best = copy_by(db_session, shelf, "Mirror Qz Book", 90, second)
    poor = copy_by(db_session, shelf, "Mirror Qz Book", 1, first)
    assert both(client, "mirror qz book")[1] == [best.id]


def test_the_article_the_reader_typed_settles_near_equals(client, shelf):
    """"The Women" is Kristin Hannah's, though Bukowski's Women has more readers."""
    women = shelf.book("Women", "Charles Bukowski", popularity=7.5)
    the_women = shelf.book("The Women", "Kristin Hannah", popularity=5.7)
    assert [i for i, _ in suggest(client, "the women")][:2] == [the_women.id, women.id]
    assert [i for i, _ in suggest(client, "women")][:2] == [women.id, the_women.id]


def test_an_obscure_exact_title_does_not_beat_the_famous_book(client, shelf):
    famous = shelf.book("Great Gatsby", "F. Scott Fitzgerald", popularity=9.4)
    obscure = shelf.book("The Great Gatsby", "Nobody Known", popularity=3.0)
    assert [i for i, _ in suggest(client, "the great gatsby")][:2] == [famous.id, obscure.id]


def test_leaving_out_the_article_is_only_a_light_hint(client, shelf):
    king = shelf.book("The Outsider", "Stephen King", popularity=6.6)
    palmer = shelf.book("Outsider", "Diana Palmer", popularity=5.0)
    assert [i for i, _ in suggest(client, "outsider")][:2] == [king.id, palmer.id]
    romance = shelf.book("The Bride", "Julie Garwood", popularity=6.7)
    bride = shelf.book("Bride", "Ali Hazelwood", popularity=5.9)
    assert [i for i, _ in suggest(client, "bride")][:2] == [bride.id, romance.id]
