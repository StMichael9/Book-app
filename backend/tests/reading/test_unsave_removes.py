"""Unsaving a book removes its entry when nothing else of the reader's hangs on it; with history the entry stays."""
import uuid

import pytest
from sqlalchemy import func, select

from tests.reading.test_library import reader  # noqa: F401  (the signed-in reader fixture)


def entries(db, models, user):
    return db.scalar(select(func.count()).select_from(models.UserBook).where(models.UserBook.user_id == user.id))


@pytest.fixture()
def book(db_session, app_modules, seeded_books):
    return next(iter(seeded_books.values()))


def save(client, book, **flags):
    r = client.put(f"/me/library/books/{book.id}", json=flags)
    assert r.status_code == 200, r.text
    return r.json()


def test_saving_then_unsaving_removes_the_entry(client, reader, book, db_session, app_modules):
    models = app_modules["models"]
    saved = save(client, book, is_wanted=True)
    assert saved["is_wanted"] is True and entries(db_session, models, reader) == 1
    gone = save(client, book, is_wanted=False, expected_version=saved["version"])
    assert gone == {"id": None, "entry_id": None, "book_id": book.id, "is_owned": False, "is_wanted": False, "version": None,
                    "reading_state": None, "removed": True}
    assert entries(db_session, models, reader) == 0
    assert client.get("/me/library").json()["total"] == 0
    looked = client.post("/me/library/lookup", json={"book_ids": [book.id]}).json()["items"][0]
    assert looked["entry_id"] is None and looked["is_wanted"] is False


def test_unsaving_one_flag_keeps_the_entry_while_the_other_is_set(client, reader, book, db_session, app_modules):
    saved = save(client, book, is_wanted=True, is_owned=True)
    still = save(client, book, is_wanted=False, expected_version=saved["version"])
    assert still["is_owned"] is True and still["id"] is not None and entries(db_session, app_modules["models"], reader) == 1


def test_a_book_that_can_be_saved_again_after_removal(client, reader, book):
    saved = save(client, book, is_wanted=True)
    save(client, book, is_wanted=False, expected_version=saved["version"])
    again = save(client, book, is_wanted=True)
    assert again["is_wanted"] is True and again["version"] == 1


def test_a_stale_version_is_still_a_409_and_removes_nothing(client, reader, book, db_session, app_modules):
    saved = save(client, book, is_wanted=True)
    r = client.put(f"/me/library/books/{book.id}", json={"is_wanted": False, "expected_version": saved["version"] + 5})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "entry_changed"
    assert entries(db_session, app_modules["models"], reader) == 1


def test_a_flagless_entry_created_by_the_call_is_kept_so_next_read_can_start_a_reading_on_it(client, reader, book, db_session, app_modules):
    made = save(client, book, is_wanted=False)
    assert made.get("removed") is None and made["id"] is not None and entries(db_session, app_modules["models"], reader) == 1
    assert client.get("/me/library").json()["total"] == 0         # but it is not listed: it holds nothing yet


@pytest.mark.parametrize("what", ["attempt", "note", "pin", "loan", "list"])
def test_an_entry_with_history_stays_when_unsaved(client, reader, book, db_session, app_modules, what):
    models = app_modules["models"]
    made = {}
    saved = save(client, book, is_wanted=True)
    entry = db_session.get(models.UserBook, saved["id"])
    if what == "attempt":
        db_session.add(models.ReadingAttempt(id=uuid.uuid4(), user_book_id=entry.id, state="finished", creation_fingerprint="x" * 64))
    elif what == "note":
        entry.save_note = "Remember this"
    elif what == "pin":
        entry.up_next_position = 1
    elif what == "loan":
        db_session.add(models.Loan(user_book_id=entry.id, direction="lent", person_name="Sam", request_id=uuid.uuid4()))
    else:
        reading_list = models.ReadingList(user_id=reader.id, name="Mine")
        made["list"] = reading_list
        db_session.add(reading_list)
        db_session.flush()
        db_session.add(models.ReadingListItem(list_id=reading_list.id, book_id=book.id, position=1))
    db_session.commit()
    current = client.get(f"/me/library/{saved['id']}").json()["version"]           # the database bumps it when the entry gets history
    kept = save(client, book, is_wanted=False, expected_version=current)
    assert kept.get("removed") is None and kept["id"] == saved["id"] and kept["is_wanted"] is False
    assert entries(db_session, models, reader) == 1
    if "list" in made:                       # its items hold the book: drop them so the catalogue can be cleaned up afterwards
        db_session.delete(made["list"])
        db_session.commit()


def test_a_private_entry_is_never_removed_by_unsaving(client, reader, db_session, app_modules):
    models = app_modules["models"]
    made = client.post("/me/library/private", json={"request_id": str(uuid.uuid4()), "title": "My own book", "is_wanted": True}).json()
    r = client.patch(f"/me/library/{made['id']}", json={"is_wanted": False, "expected_version": made["version"]})
    assert r.status_code == 200 and r.json()["id"] == made["id"] and entries(db_session, models, reader) == 1


def test_the_patch_path_removes_a_plain_entry_too(client, reader, book, db_session, app_modules):
    saved = save(client, book, is_owned=True)
    r = client.patch(f"/me/library/{saved['id']}", json={"is_owned": False, "expected_version": saved["version"]})
    assert r.status_code == 200 and r.json()["removed"] is True and entries(db_session, app_modules["models"], reader) == 0


def test_the_leftover_count_matches_what_unsaving_would_remove(client, reader, book, db_session, app_modules):
    from sqlalchemy import text
    from services.library import LEFTOVER_ENTRIES_SQL
    models = app_modules["models"]
    before = db_session.scalar(text(LEFTOVER_ENTRIES_SQL))
    db_session.add(models.UserBook(user_id=reader.id, book_id=book.id))           # a legacy flagless entry with nothing in it
    db_session.commit()
    assert db_session.scalar(text(LEFTOVER_ENTRIES_SQL)) == before + 1
    entry = db_session.scalar(select(models.UserBook).where(models.UserBook.user_id == reader.id))
    entry.save_note = "kept"
    db_session.commit()
    assert db_session.scalar(text(LEFTOVER_ENTRIES_SQL)) == before
