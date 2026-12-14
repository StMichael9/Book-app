"""Profile "Your bookcase" (Part B): storage, order and pins, the hidden list, candidates, the public payload, the private card,
reading now, the noindex header, plain-text bios, export and deletion. The two rules that always hold are tested against the real
public payload."""
import json
import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import select, text

from test_profile import detail, finish, world  # noqa: F401  (the `world` fixture and helpers)

BOOK_KEYS = {"id", "title", "authors", "cover_image_url", "cover_color", "pinned"}


def reader(world, handle="shelf-owner", public=True, **fields):
    user = world.make_user(**fields)
    world.act_as(user)
    patch = {"handle": handle, "display_name": "Ada Lovelace", "bio": "Hello"}
    if public:
        patch["profile_public"] = True
    assert world.client.patch("/me/profile", json=patch).status_code == 200
    return user


def own(world, user, books):
    """Puts the books in the reader's library (an entry each) without adding them to the bookcase."""
    for book in books:
        if world.db.scalar(select(world.models.UserBook.id).where(world.models.UserBook.user_id == user.id,
                                                                  world.models.UserBook.book_id == book.id)) is None:
            world.db.add(world.models.UserBook(user_id=user.id, book_id=book.id, is_owned=True))
    world.db.commit()


def add(world, *books):
    r = world.client.post("/me/bookcase/books", json={"book_ids": [book.id for book in books]})
    assert r.status_code == 200, r.text
    return r.json()


def shelf_ids(world):
    return [b["id"] for b in world.client.get("/me/bookcase").json()["books"]]


def pin(world, book, pinned=True):
    return world.client.put(f"/me/bookcase/books/{book.id}/pin", json={"pinned": pinned})


# --- storage, order and pins ------------------------------------------------------------------------------------------

def test_the_bookcase_shows_pinned_first_then_the_newest_added_and_allows_three_pins(world):
    user = reader(world)
    a, b, c, d, e = world.books[:5]
    own(world, user, [a, b, c, d, e])
    for book in (a, b, c, d, e):                                    # added one at a time: a is the oldest
        add(world, book)
    assert shelf_ids(world) == [e.id, d.id, c.id, b.id, a.id]
    assert pin(world, c).status_code == 200 and pin(world, a).status_code == 200 and pin(world, d).status_code == 200
    page = world.client.get("/me/bookcase").json()
    assert [(x["id"], x["pinned"]) for x in page["books"]] == [(c.id, True), (a.id, True), (d.id, True), (e.id, False), (b.id, False)]
    assert page["total"] == 5 and all(set(x) == BOOK_KEYS for x in page["books"])
    refused = pin(world, e)
    assert refused.status_code == 409 and detail(refused) == "pin_limit"
    assert world.client.get(f"/me/bookcase?book_id={e.id}").json() == {"on": True, "pinned": False, "pins_left": 0}
    assert pin(world, a, False).status_code == 200                  # an unpinned book goes back to its place by when it was added
    assert shelf_ids(world) == [c.id, d.id, e.id, b.id, a.id]
    assert pin(world, e).status_code == 200 and shelf_ids(world)[:3] == [c.id, d.id, e.id]
    assert pin(world, a, "yes").status_code == 422


def test_status_pages_add_remove_and_the_book_menu_state(world):
    user = reader(world)
    a, b, c = world.books[:3]
    own(world, user, [a, b, c])
    assert world.client.get(f"/me/bookcase?book_id={a.id}").json() == {"on": False, "pinned": False, "pins_left": 3}
    assert world.client.get("/me/bookcase").json() == {"total": 0, "books": []}
    assert add(world, a, b, c, a) == {"added": 3, "total": 3}        # a duplicate in the request is one book
    assert add(world, a) == {"added": 0, "total": 3}                  # adding again is a no-op
    assert [x["id"] for x in world.client.get("/me/bookcase?limit=2").json()["books"]] == shelf_ids(world)[:2]
    assert [x["id"] for x in world.client.get("/me/bookcase?offset=2&limit=2").json()["books"]] == shelf_ids(world)[2:]
    assert world.client.delete(f"/me/bookcase/books/{b.id}").status_code == 204
    assert world.client.delete(f"/me/bookcase/books/{b.id}").status_code == 204      # removing a book that is not there is fine
    assert b.id not in shelf_ids(world) and world.client.get(f"/me/bookcase?book_id={b.id}").json()["on"] is False
    assert pin(world, b).status_code == 404                                           # only a book on the bookcase can be pinned
    assert world.client.post("/me/bookcase/books", json={"book_ids": ["x"]}).status_code == 422
    assert world.client.post("/me/bookcase/books", json={"book_ids": list(range(1, 102))}).status_code == 422


def test_only_books_in_the_readers_library_are_added_and_other_readers_cannot_touch_the_bookcase(world):
    user = reader(world)
    a, b = world.books[:2]
    own(world, user, [a])
    assert add(world, a, b) == {"added": 1, "total": 1}               # b is not in the library: ignored
    assert shelf_ids(world) == [a.id]
    other = world.make_user()
    world.act_as(other)
    assert world.client.get("/me/bookcase").json() == {"total": 0, "books": []}
    assert world.client.delete(f"/me/bookcase/books/{a.id}").status_code == 204
    assert pin(world, a).status_code == 404
    world.act_as(user)
    assert shelf_ids(world) == [a.id]
    assert world.db.scalar(text("SELECT count(*) FROM reading_lists WHERE kind = 'bookcase'")) >= 1


def test_there_is_one_bookcase_per_reader(world):
    user = reader(world)
    a = world.books[0]
    own(world, user, [a])
    add(world, a)
    add(world, a)
    assert world.db.scalar(text("SELECT count(*) FROM reading_lists WHERE user_id = :u AND kind = 'bookcase'"), {"u": user.id}) == 1
    with pytest.raises(Exception):                                     # the partial unique index
        world.db.execute(text("INSERT INTO reading_lists (user_id, name, kind) VALUES (:u, 'again', 'bookcase')"), {"u": user.id})
        world.db.commit()
    world.db.rollback()


# --- hidden from every list surface -----------------------------------------------------------------------------------

def test_the_bookcase_never_shows_as_a_list(world, monkeypatch):
    from services import profile
    user = reader(world)
    a, b = world.books[:2]
    own(world, user, [a, b])
    add(world, a, b)
    case_id = world.db.scalar(text("SELECT id FROM reading_lists WHERE user_id = :u AND kind = 'bookcase'"), {"u": user.id})
    assert world.client.get("/me/lists").json() == []
    assert world.client.get(f"/me/lists?book_id={a.id}").json() == []
    assert world.client.get("/me/profile").json()["list_count"] == 0
    for call in (world.client.get(f"/me/lists/{case_id}"), world.client.patch(f"/me/lists/{case_id}", json={"name": "x"}),
                 world.client.post(f"/me/lists/{case_id}/books", json={"book_id": a.id}),
                 world.client.put(f"/me/lists/{case_id}/order", json={"book_ids": [a.id, b.id]})):
        assert call.status_code == 404
    assert world.client.delete(f"/me/lists/{case_id}").status_code == 404
    assert shelf_ids(world)                                            # still there
    world.db.execute(text("UPDATE reading_lists SET is_public = true WHERE id = :i"), {"i": case_id})
    world.db.commit()
    world.anonymous()
    page = world.client.get("/u/shelf-owner").json()
    assert page["lists"] == [] and page["counts"]["lists"] == 0
    assert world.client.get(f"/u/shelf-owner/lists/{case_id}").status_code == 404
    world.act_as(user)
    monkeypatch.setattr(profile, "MAX_LISTS", 2)                       # the cap of lists does not count the bookcase
    assert [world.client.post("/me/lists", json={"name": f"L{n}"}).status_code for n in range(3)] == [201, 201, 422]
    assert world.client.get("/me/profile").json()["list_count"] == 2


def test_a_bookcase_book_does_not_pull_a_hidden_library_entry_into_my_books(world):
    user = reader(world)
    a = world.books[0]
    world.db.add(world.models.UserBook(user_id=user.id, book_id=a.id))          # in the library table, but with nothing that shows it
    world.db.commit()
    before = world.client.get("/me/library").text
    add(world, a)
    assert world.client.get("/me/library").text == before


# --- candidates -------------------------------------------------------------------------------------------------------

def test_candidates_are_library_books_not_on_the_bookcase_finished_first_then_reading_then_the_rest(world):
    user = reader(world)
    a, b, c, d, e = world.books[:5]
    own(world, user, [a, b, c, d])                                     # e is not in the library
    finish(world, user, b, date.today() - timedelta(days=30))
    finish(world, user, c, date.today() - timedelta(days=2))
    world.db.add(world.models.ReadingAttempt(id=uuid.uuid4(), user_book_id=world.db.scalar(select(world.models.UserBook.id).where(
        world.models.UserBook.user_id == user.id, world.models.UserBook.book_id == d.id)), state="reading",
        creation_fingerprint=uuid.uuid4().hex))
    world.db.commit()
    page = world.client.get("/me/bookcase/candidates").json()
    assert [x["id"] for x in page["books"]] == [c.id, b.id, d.id, a.id] and page["total"] == 4
    assert all(set(x) == BOOK_KEYS and x["pinned"] is False for x in page["books"])
    add(world, c)
    assert [x["id"] for x in world.client.get("/me/bookcase/candidates").json()["books"]] == [b.id, d.id, a.id]
    assert [x["id"] for x in world.client.get("/me/bookcase/candidates?offset=1&limit=1").json()["books"]] == [d.id]
    add(world, a, b, d)
    assert world.client.get("/me/bookcase/candidates").json() == {"total": 0, "books": []}


# --- the public payload: rule 1 and rule 2 ----------------------------------------------------------------------------

def test_the_public_payload_has_exactly_the_approved_keys_and_only_books_the_reader_added(world):
    user = reader(world)
    a, b, c = world.books[:3]
    own(world, user, [a, b, c])
    finish(world, user, b, date.today())
    entry = world.db.scalar(select(world.models.UserBook).where(world.models.UserBook.user_id == user.id, world.models.UserBook.book_id == b.id))
    entry.save_note = "SECRET-SAVE-NOTE"
    attempt = world.db.scalar(select(world.models.ReadingAttempt).where(world.models.ReadingAttempt.user_book_id == entry.id))
    attempt.note, attempt.reaction = "SECRET-ATTEMPT-NOTE", "loved"
    world.db.commit()
    world.db.add(world.models.UserBook(user_id=user.id, book_id=None, private_title="SECRET-PRIVATE-ENTRY", is_wanted=True))
    world.db.commit()
    add(world, a)                                                       # only a is added: b (finished) and c (owned) are not
    assert pin(world, a).status_code == 200
    world.client.post("/me/lists", json={"name": "SECRET-PRIVATE-LIST"})
    shared = world.client.post("/me/lists", json={"name": "Shared one", "is_public": True}).json()["id"]
    world.client.post(f"/me/lists/{shared}/books", json={"book_id": a.id})
    world.anonymous()
    page = world.client.get("/u/shelf-owner")
    assert page.status_code == 200
    body = page.json()
    assert set(body) == {"display_name", "handle", "initials", "bio", "avatar_icon", "avatar_color", "counts", "lists", "bookcase",
                         "reading_now"}
    assert set(body["counts"]) == {"books", "lists", "books_finished", "year"}
    assert body["counts"] == {"books": 1, "lists": 1, "books_finished": 1, "year": date.today().year}
    assert set(body["bookcase"]) == {"total", "books"} and body["bookcase"]["total"] == 1
    assert [set(x) for x in body["bookcase"]["books"]] == [BOOK_KEYS] and body["bookcase"]["books"][0]["id"] == a.id
    assert body["bookcase"]["books"][0]["pinned"] is True
    assert [set(x) for x in body["lists"]] == [{"id", "name", "description", "book_count", "covers", "previews"}]
    blob = json.dumps(body)
    for needle in ("SECRET", "loved", b.title, c.title, str(date.today()), user.email, "example.test"):
        assert needle not in blob
    assert "stats" not in body and "reading_since" not in body          # the year stats left the public page; only the count stays
    from test_profile import SECRET_KEYS, all_keys
    assert not SECRET_KEYS & set(all_keys(body))


def test_the_public_page_shows_what_the_owner_sees_and_pages_by_thirty(world):
    user = reader(world)
    books = []
    for n in range(32):
        book = world.models.Book(title=f"Shelf Book {n:02d}", description="x", published_year=2000)
        world.db.add(book)
        books.append(book)
    world.db.commit()
    own(world, user, books)
    add(world, *books)
    owner = world.client.get("/me/bookcase?limit=100").json()
    world.anonymous()
    page = world.client.get("/u/shelf-owner").json()["bookcase"]
    assert page["total"] == 32 and len(page["books"]) == 30
    more = world.client.get("/u/shelf-owner/bookcase?offset=30")
    assert more.status_code == 200 and "public" in more.headers["Cache-Control"]
    assert page["books"] + more.json()["books"] == owner["books"] and more.json()["total"] == 32       # the same books, same order, same fields
    world.act_as(user)
    world.db.execute(text("DELETE FROM reading_list_items WHERE book_id = ANY(:ids)"), {"ids": [book.id for book in books]})
    world.db.execute(text("DELETE FROM user_books WHERE book_id = ANY(:ids)"), {"ids": [book.id for book in books]})
    world.db.commit()
    for book in books:
        world.db.delete(book)
    world.db.commit()


def test_the_public_page_follows_bookcase_changes_at_once(world):
    user = reader(world)
    a, b = world.books[:2]
    own(world, user, [a, b])
    world.anonymous()
    assert world.client.get("/u/shelf-owner").json()["bookcase"] == {"total": 0, "books": []}
    world.act_as(user)
    add(world, a, b)
    world.anonymous()
    assert world.client.get("/u/shelf-owner").json()["counts"]["books"] == 2
    world.act_as(user)
    pin(world, b)
    world.anonymous()
    assert world.client.get("/u/shelf-owner/bookcase").json()["books"][0]["id"] == b.id
    world.act_as(user)
    world.client.delete(f"/me/bookcase/books/{b.id}")
    world.anonymous()
    assert [x["id"] for x in world.client.get("/u/shelf-owner/bookcase").json()["books"]] == [a.id]


# --- the private card -------------------------------------------------------------------------------------------------

def test_a_private_profile_with_a_handle_returns_only_the_private_card(world):
    user = reader(world, handle="closed-door", public=False)
    a = world.books[0]
    own(world, user, [a])
    add(world, a)
    world.anonymous()
    card = world.client.get("/u/closed-door")
    assert card.status_code == 200
    assert card.json() == {"private": True, "display_name": "Ada Lovelace", "handle": "closed-door", "initials": "AL",
                           "avatar_color": None, "avatar_icon": None}
    assert world.client.get("/u/closed-door/bookcase").status_code == 404
    assert world.client.get("/u/nobody-at-all").status_code == 404
    world.act_as(user)
    world.client.patch("/me/profile", json={"profile_public": True})
    world.anonymous()
    assert "private" not in world.client.get("/u/closed-door").json()


# --- reading now ------------------------------------------------------------------------------------------------------

@pytest.fixture()
def reading_on(app_modules, monkeypatch):
    monkeypatch.setattr(app_modules["database"].settings, "reading_v3_enabled", True)
    monkeypatch.setattr(app_modules["database"].settings, "reading_v3_user_ids", "")


def start_reading(world, user, book):
    own(world, user, [book])
    entry = world.db.scalar(select(world.models.UserBook).where(world.models.UserBook.user_id == user.id, world.models.UserBook.book_id == book.id))
    r = world.client.put(f"/me/reading-attempts/{uuid.uuid4()}", json={"entry_id": entry.id, "expected_version": entry.version, "state": "reading"})
    assert r.status_code in (200, 201), r.text
    return entry, r.json()["attempt"]["id"]


def test_reading_now_is_public_only_when_the_profile_is_public_and_the_switch_is_on(world, reading_on):
    user = reader(world)
    a = world.books[0]
    entry, _ = start_reading(world, user, a)
    mine = world.client.get("/me/profile").json()
    assert mine["show_reading_now"] is True
    assert mine["reading_now"] == [{"entry_id": entry.id, "book_id": a.id, "title": a.title, "authors": [x.name for x in a.authors],
                                    "cover_image_url": a.cover_image_url}]
    world.anonymous()
    public = world.client.get("/u/shelf-owner").json()["reading_now"]
    assert public == [{"id": a.id, "title": a.title, "authors": [x.name for x in a.authors], "cover_image_url": a.cover_image_url}]
    assert "entry_id" not in json.dumps(public)
    world.act_as(user)
    off = world.client.patch("/me/profile", json={"show_reading_now": False})
    assert off.status_code == 200 and off.json()["show_reading_now"] is False and off.json()["reading_now"]      # the owner still sees it
    world.anonymous()
    assert "reading_now" not in world.client.get("/u/shelf-owner").json()
    world.act_as(user)
    world.client.patch("/me/profile", json={"show_reading_now": True, "profile_public": False})
    world.anonymous()
    card = world.client.get("/u/shelf-owner").json()
    assert card["private"] is True and "reading_now" not in card
    world.act_as(user)
    assert world.client.patch("/me/profile", json={"show_reading_now": "no"}).status_code == 422


def test_the_public_page_follows_a_reading_that_starts_finishes_or_stops(world, reading_on):
    user = reader(world)
    a, b = world.books[:2]
    world.anonymous()
    assert world.client.get("/u/shelf-owner").json()["reading_now"] == []
    world.act_as(user)
    entry, attempt_id = start_reading(world, user, a)
    world.anonymous()
    assert [x["id"] for x in world.client.get("/u/shelf-owner").json()["reading_now"]] == [a.id]
    world.act_as(user)
    version = world.client.get(f"/me/reading-attempts/{attempt_id}").json()["entry"]["version"]
    done = world.client.patch(f"/me/reading-attempts/{attempt_id}", json={"expected_version": version, "state": "finished",
                                                                         "ended_on": date.today().isoformat()})
    assert done.status_code == 200, done.text
    world.anonymous()
    page = world.client.get("/u/shelf-owner").json()
    assert page["reading_now"] == [] and page["counts"]["books_finished"] == 1
    world.act_as(user)
    entry2, attempt2 = start_reading(world, user, b)
    world.anonymous()
    assert [x["id"] for x in world.client.get("/u/shelf-owner").json()["reading_now"]] == [b.id]
    world.act_as(user)
    version = world.client.get(f"/me/reading-attempts/{attempt2}").json()["entry"]["version"]
    assert world.client.request("DELETE", f"/me/reading-attempts/{attempt2}", json={"expected_version": version, "confirmed": True}).status_code == 200
    world.anonymous()
    assert world.client.get("/u/shelf-owner").json()["reading_now"] == []


# --- the noindex header -----------------------------------------------------------------------------------------------

def test_every_public_profile_response_says_noindex(world):
    user = reader(world)
    reader(world, handle="closed-too", public=False)
    world.anonymous()
    for path in ("/u/shelf-owner", "/u/closed-too", "/u/nobody-here", "/u/shelf-owner/bookcase", "/u/shelf-owner/lists/1"):
        assert world.client.get(path).headers["X-Robots-Tag"] == "noindex, nofollow", path
    assert "X-Robots-Tag" not in world.client.get("/health").headers if world.client.get("/health").status_code == 200 else True


def test_public_profiles_are_not_in_the_sitemaps(world, db_session):
    from services import seo
    reader(world)
    text_ = seo.sitemap_index_xml(db_session) + "".join(
        seo.sitemap_chunk_xml(db_session, n) or "" for n in range(1, seo.sitemap_count(db_session) + 1))
    assert "/u/" not in text_ and "shelf-owner" not in text_


# --- plain-text bios --------------------------------------------------------------------------------------------------

def test_a_bio_stays_plain_text_everywhere(world):
    reader(world)
    bio = 'Visit https://example.com or <a href="https://evil.test">me</a> **bold** [x](http://y.test)'[:160]
    assert world.client.patch("/me/profile", json={"bio": bio}).json()["bio"] == " ".join(bio.split())
    assert world.client.get("/me/profile").json()["bio"] == " ".join(bio.split())
    world.anonymous()
    page = world.client.get("/u/shelf-owner").json()
    assert page["bio"] == " ".join(bio.split())                          # verbatim: no link, no markup, no escaping added
    assert "<a href=\"https://evil.test\">" in page["bio"] and "href" not in {k for k in page}
    assert isinstance(page["bio"], str)


# --- export and deletion ----------------------------------------------------------------------------------------------

def test_the_export_includes_the_bookcase_and_the_reading_now_switch_but_not_as_a_list(world, reading_on):
    user = reader(world)
    a, b = world.books[:2]
    own(world, user, [a, b])
    add(world, a, b)
    pin(world, b)
    world.client.post("/me/lists", json={"name": "Real list"})
    world.client.patch("/me/profile", json={"show_reading_now": False})
    response = world.client.get("/me/reading-export")
    assert response.status_code == 200
    records = [json.loads(line) for line in response.text.splitlines()]
    of = lambda kind: [r["data"] for r in records if r["type"] == kind]
    assert of("profile")[0]["show_reading_now"] is False
    assert [x["name"] for x in of("list")] == ["Real list"] and of("list_book") == []
    books = of("bookcase_book")
    assert [(x["book_id"], x["catalogue_title"], x["pinned"]) for x in books] == [(b.id, b.title, True), (a.id, a.title, False)]
    assert records[-1]["counts"]["bookcase_book"] == 2


def test_deleting_the_account_removes_the_bookcase(world):
    user = reader(world)
    a = world.books[0]
    own(world, user, [a])
    add(world, a)
    pin(world, a)
    user_id = user.id
    world.db.execute(text("DELETE FROM user_books WHERE user_id = :u"), {"u": user_id})
    world.db.execute(text("DELETE FROM users WHERE id = :u"), {"u": user_id})
    world.db.commit()
    assert world.db.scalar(text("SELECT count(*) FROM reading_lists WHERE user_id = :u"), {"u": user_id}) == 0
    assert world.db.scalar(text("SELECT count(*) FROM reading_list_items i LEFT JOIN reading_lists l ON l.id = i.list_id WHERE l.id IS NULL")) == 0
