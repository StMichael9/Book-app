import pytest
from sqlalchemy import delete, select, text


@pytest.fixture
def staged(db_session, app_modules):
    """One book added 'after the copy': with a keyed author, a keyless author, an edition with ISBNs and a genre tag."""
    m = app_modules["models"]
    from data import stage_batch
    conn = db_session.connection()
    mark = stage_batch.watermark(conn)
    tag = db_session.scalar(select(m.Tag).where(m.Tag.name == "stage_test_genre"))
    if tag is None:
        tag = m.Tag(name="stage_test_genre", type=m.TagType.genre)
        db_session.add(tag)
    keyed = m.Author(source_id="/authors/OL990001A", name="Keyed Author", source_managed_name=True)
    keyless = m.Author(name="No Key Author")
    book = m.Book(title="Staged Book", source_id="/works/OL990001W", cover_image_url="c", page_count=300,
                  published_year=2021, description="A real description.", popularity=7.5, added_via="gate")
    book.authors.extend([keyed, keyless])
    book.tags.append(tag) if hasattr(book, "tags") else None
    db_session.add(book)
    db_session.flush()
    if not hasattr(m.Book, "tags"):
        db_session.execute(m.book_tags.insert().values(book_id=book.id, tag_id=tag.id, source_managed=True))
    edition = m.Edition(book_id=book.id, source_id="/books/OL990001M", page_count=300, cover_image_url="c", languages=[], publishers=[])
    db_session.add(edition)
    db_session.flush()
    db_session.add_all([m.EditionISBN(edition_id=edition.id, isbn13="9780000990011"),
                        m.EditionISBN(edition_id=edition.id, isbn13="9780000990012")])
    book.preferred_edition_id = edition.id
    db_session.commit()
    records = stage_batch.export_batch(db_session.connection(), mark)
    yield records, mark
    db_session.rollback()
    db_session.execute(delete(m.Book).where(m.Book.source_id == "/works/OL990001W"))
    db_session.execute(delete(m.Author).where(m.Author.name.in_(["Keyed Author", "No Key Author"])))
    db_session.execute(delete(m.Tag).where(m.Tag.name == "stage_test_genre"))
    db_session.commit()


def _forget(db_session, m):
    """Act as production, which never had the staged rows."""
    db_session.execute(delete(m.Book).where(m.Book.source_id == "/works/OL990001W"))
    db_session.execute(delete(m.Author).where(m.Author.name.in_(["Keyed Author", "No Key Author"])))
    db_session.commit()


def test_export_carries_everything_a_book_needs(staged):
    records, _mark = staged
    [record] = records
    assert record["source_id"] == "/works/OL990001W" and record["published_year"] == 2021
    assert {a["name"] for a in record["authors"]} == {"Keyed Author", "No Key Author"}
    assert record["edition"]["source_id"] == "/books/OL990001M" and record["edition"]["isbns"] == ["9780000990011", "9780000990012"]
    assert ["stage_test_genre", "genre"] in record["tags"]


def test_load_inserts_the_batch_with_fresh_ids_and_skips_held_works(staged, db_session, app_modules):
    from data import stage_batch
    m = app_modules["models"]
    records, _mark = staged
    _forget(db_session, m)
    counts = stage_batch.load_batch(db_session.connection(), records, max_mb=10**9)
    db_session.commit()
    assert counts["books"] == 1 and counts["new_authors"] == 2 and counts["editions"] == 1 and counts["tag_links"] == 1
    book = db_session.scalar(select(m.Book).where(m.Book.source_id == "/works/OL990001W"))
    assert book.title == "Staged Book" and book.is_listed is not None
    assert {a.name for a in book.authors} == {"Keyed Author", "No Key Author"}
    isbns = db_session.scalars(select(m.EditionISBN.isbn13).where(m.EditionISBN.edition_id == book.preferred_edition_id)).all()
    assert sorted(isbns) == ["9780000990011", "9780000990012"]
    again = stage_batch.load_batch(db_session.connection(), records, max_mb=10**9)
    db_session.commit()
    assert again["skipped_already_held"] == 1 and again["books"] == 0


def test_load_refuses_to_pass_the_size_limit(staged, db_session, app_modules):
    from data import stage_batch
    m = app_modules["models"]
    records, _mark = staged
    _forget(db_session, m)
    with pytest.raises(RuntimeError, match="rolled back"):
        stage_batch.load_batch(db_session.connection(), records, max_mb=1)
    db_session.rollback()
    assert db_session.scalar(select(m.Book.id).where(m.Book.source_id == "/works/OL990001W")) is None


def test_the_report_names_counts_years_and_genres(staged):
    from data import stage_batch
    records, mark = staged
    md = stage_batch.report(records, mark, mark["bytes"] + 2 * 1048576, {"added": 1, "rejected_no_cover": 3})
    assert "Books in the batch: **1**" in md and "rejected_no_cover: 3" in md and "2020: 1" in md and "stage_test_genre: 1" in md
