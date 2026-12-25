"""Merge responsibilities for the bounded catalogue importer."""

from __future__ import annotations

import logging
from collections import Counter, defaultdict

from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from data import book_rules, clean, cleaner
from data.config import ImportConfig
from data.reporting import _check_storage, _issue
from data.staging import _existing_book_aliases, select_useful_editions
from models import (
    Author, Book, BookTitleAlias, CatalogueImportRun, CatalogueStageAuthor,
    CatalogueStageEdition, CatalogueStagePopularity, CatalogueStageWork, CatalogueStageWorkAuthor,
    Edition, EditionISBN, Tag, TagType, book_authors, book_tags,
)

log = logging.getLogger("bookvane.catalogue")
FIELD_TITLE, FIELD_DESCRIPTION, FIELD_YEAR, FIELD_COVER, FIELD_ISBN, FIELD_PAGES = (1, 2, 4, 8, 16, 32)
MAX_ALIASES_PER_BOOK = 3


def book_title(own: str, names: list[str], aliases: list[dict] | None) -> str:
    """The title a work is stored under: its own, unless that is messy or another language's and the English editions agree on one."""
    edition_titles = [item["title"] for item in (aliases or []) if item.get("english") for _ in range(min(item.get("count", 1), 20))]
    title = cleaner.clean_title(own, names) or own
    if edition_titles and (title != " ".join(own.split()) or cleaner.is_derivative(title)):
        # The work's own title is messy: the title most editions agree on is a better one.
        title = cleaner.clean_title(own, names, edition_titles) or title
    editions = [{"title": t, "languages": [{"key": "/languages/eng"}]} for t in edition_titles]
    return book_rules.tidy_title(book_rules.title_correction(title, editions)[0] or title)


def _blank(value: object) -> bool:
    return value is None or (isinstance(value, str) and not value.strip(" \t\r\n"))


def _ol_editions(editions: list[dict]) -> list[dict]:
    """The staged editions in the shape `data.book_rules` reads (Open Library's edition JSON)."""
    return [{"languages": [{"key": lang} for lang in item.get("languages") or []], "number_of_pages": item.get("page_count"),
             "publish_date": item.get("publication_date")} for item in editions]


def median_pages(editions: list[dict]) -> int | None:
    """The work's page count from its staged editions, by the one rulebook (English editions, abridged readers ignored)."""
    fact = book_rules.work_pages(None, _ol_editions(editions), None)
    return fact.value if fact.trusted else None


def work_year_for(book: Book, work, editions: list[dict]) -> int | None:
    """The first-publication year to write: the rulebook's trusted year (the dump's year is corroborated by the staged editions);
    for a book with no year yet, the dump's year when the evidence is only thin; otherwise None, which leaves the book unchanged."""
    ol = _ol_editions(editions)
    doc = {"first_publish_year": work.published_year}
    fact = book_rules.work_year(None, ol, doc)
    if fact.trusted:
        return fact.value
    return book_rules.new_book_year(None, ol, doc) if _blank(book.published_year) else None


def _set_work_value(session: Session, run: CatalogueImportRun, book: Book,
                    field_name: str, value: object, bit: int, source_id: str, fill_only: bool = False) -> None:
    if value is None:
        return
    old = getattr(book, field_name)
    if fill_only:
        # Existing books in a popular-growth run: only a missing (NULL or blank) value is ever written.
        if _blank(old):
            setattr(book, field_name, value)
            book.source_managed_fields |= bit
        return
    if old is None or book.source_managed_fields & bit:
        setattr(book, field_name, value)
        book.source_managed_fields |= bit
    elif old != value:
        _issue(session, run.id, "legacy_field_conflict", source_id,
               f"Preserved existing {field_name}; Open Library has a different value")


def _load_title_aliases(session: Session, works: list[CatalogueStageWork], book_for_work: dict[str, Book]) -> None:
    """Fill-only: an alias already present for the book (case-insensitively) is left as it is."""
    rows = []
    for work in works:
        book = book_for_work.get(work.source_id)
        if book is None:
            continue
        own = " ".join(book.title.split()).lower()
        for item in sorted(work.title_aliases or [], key=lambda entry: -entry["count"])[:MAX_ALIASES_PER_BOOK]:
            if " ".join(item["title"].split()).lower() != own:
                rows.append({"book_id": book.id, "title": item["title"], "source": "openlibrary_edition",
                             "language": "eng" if item["english"] else None})
    for start in range(0, len(rows), 500):
        session.execute(insert(BookTitleAlias).values(rows[start:start + 500]).on_conflict_do_nothing())


def _merge_batch(stage: Session, config: ImportConfig, neon: Session | None = None) -> int:
    """One batch. `stage` holds the run and the staged works (the runner's database); `neon` receives the books.
    With one database they are the same session."""
    session = neon if neon is not None else stage          # the catalogue: books, authors, tags, editions
    run = stage.get(CatalogueImportRun, config.run_id, with_for_update=True)
    _check_storage(stage, run, config, neon)
    query = select(CatalogueStageWork).where(
        CatalogueStageWork.run_id == run.id,
        or_(CatalogueStageWork.selected, CatalogueStageWork.forced),
    )
    if run.merge_cursor:
        query = query.where(CatalogueStageWork.source_id > run.merge_cursor)
    works = stage.execute(query.order_by(CatalogueStageWork.source_id).limit(config.batch_size)).scalars().all()
    if not works:
        run.phase = "cleanup"
        return 0
    source_ids = {work.source_id for work in works}
    scores = dict(stage.execute(select(CatalogueStagePopularity.source_id, CatalogueStagePopularity.score).where(
        CatalogueStagePopularity.run_id == run.id, CatalogueStagePopularity.source_id.in_(source_ids))).all())
    author_rows = stage.execute(select(
        CatalogueStageWorkAuthor.source_id, CatalogueStageWorkAuthor.author_key,
        CatalogueStageAuthor.name, CatalogueStageAuthor.bio, CatalogueStageAuthor.photo_id,
    ).order_by(CatalogueStageWorkAuthor.source_id, CatalogueStageWorkAuthor.position).outerjoin(CatalogueStageAuthor, and_(
        CatalogueStageAuthor.run_id == CatalogueStageWorkAuthor.run_id,
        CatalogueStageAuthor.author_key == CatalogueStageWorkAuthor.author_key,
    )).where(CatalogueStageWorkAuthor.run_id == run.id,
            CatalogueStageWorkAuthor.source_id.in_(source_ids))).all()
    authors_by_work: dict[str, list[tuple[str, str]]] = defaultdict(list)
    extras: dict[str, tuple[str | None, int | None]] = {}      # author key -> (bio, photo id) from the authors dump
    for source_id, author_key, name, bio, photo_id in author_rows:
        if name:
            authors_by_work[source_id].append((author_key, cleaner.clean_author_name(name)))   # N1/N2: new names come in clean
            extras[author_key] = (bio, photo_id)
    for source_id, pairs in list(authors_by_work.items()):
        # One cleaner for every entry point: first-listed author, variants folded, publisher names dropped, at most three.
        kept, seen, filtered = set(cleaner.clean_authors([name for _, name in pairs])), set(), []
        for key, name in pairs:
            tidy = cleaner.tidy_name(name)
            if tidy in kept and tidy not in seen:
                seen.add(tidy)
                filtered.append((key, name))
        authors_by_work[source_id] = filtered
    staged_editions = stage.execute(select(CatalogueStageEdition).where(
        CatalogueStageEdition.run_id == run.id,
        CatalogueStageEdition.source_id.in_(source_ids),
    )).scalars().all()
    editions_by_work: dict[str, list[dict]] = defaultdict(list)
    for edition in staged_editions:
        editions_by_work[edition.source_id].append({
            "edition_key": edition.edition_key, "quality": edition.quality,
            "isbns": edition.isbns, "page_count": edition.page_count,
            "languages": edition.languages, "publication_date": edition.publication_date,
            "publishers": edition.publishers, "physical_format": edition.physical_format,
            "cover_image_url": edition.cover_image_url,
        })
    aliases = list(_existing_book_aliases(stage, source_ids, neon).items())
    old_by_new: dict[str, list[str]] = defaultdict(list)
    for old, new in aliases:
        old_by_new[new].append(old)
    potential_sources = source_ids | {old for old, _ in aliases}
    existing_books = session.execute(select(Book).where(or_(
        Book.source_id.in_(potential_sources),
        Book.id.in_([work.legacy_book_id for work in works if work.legacy_book_id]),
    ))).scalars().all()
    books_by_source = {book.source_id: book for book in existing_books if book.source_id}
    books_by_id = {book.id: book for book in existing_books}
    book_for_work: dict[str, Book] = {}
    popular = config.popular
    new_sources: set[str] = set()
    for work in works:
        candidates = {book.id: book for source in [work.source_id, *old_by_new[work.source_id]]
                      if (book := books_by_source.get(source))}
        if work.legacy_book_id and work.legacy_book_id in books_by_id:
            candidates[work.legacy_book_id] = books_by_id[work.legacy_book_id]
        if len(candidates) > 1:
            _issue(stage, run.id, "redirect_book_conflict", work.source_id,
                   "Two existing Book IDs resolve to the same Open Library work; no merge was guessed")
            continue
        book = next(iter(candidates.values())) if candidates else None
        names = [name for _, name in authors_by_work[work.source_id]]
        title = book_title(work.title, names, work.title_aliases)
        description = cleaner.clean_description(work.description)
        if book is None and cleaner.is_derivative(title):
            _issue(stage, run.id, "derivative", work.source_id, "Derivative title (omnibus, collection, set); new Book skipped")
            continue
        if book is None and (reason := book_rules.is_non_book(title, names)):
            _issue(stage, run.id, "non_book", work.source_id, f"Not a book ({reason}); new Book skipped")
            continue
        if book is None and not authors_by_work[work.source_id]:
            _issue(stage, run.id, "missing_author", work.source_id, "No resolved author; new Book skipped")
            continue
        if book is None:
            book = Book(title=title, source_id=work.source_id,
                        source_managed_fields=FIELD_TITLE)
            session.add(book)
            new_sources.add(work.source_id)
        elif book.source_id != work.source_id:
            book.source_id = work.source_id
        fill_only = popular and work.source_id not in new_sources
        for field_name, value, bit in (
            ("title", title, FIELD_TITLE),
            ("description", description, FIELD_DESCRIPTION),
            ("published_year", work_year_for(book, work, editions_by_work[work.source_id]), FIELD_YEAR),
            ("cover_image_url", work.cover_image_url, FIELD_COVER),
        ):
            _set_work_value(stage, run, book, field_name, value, bit, work.source_id,
                            fill_only=fill_only and field_name != "title")
        if (score := scores.get(work.source_id)) is not None and book.popularity is None:
            book.popularity = score  # fill-only: an existing score is never overwritten
        book_for_work[work.source_id] = book
    session.flush()
    if not book_for_work:
        run.merge_cursor = works[-1].source_id
        return len(works)

    author_keys = {key for source_id in book_for_work for key, _ in authors_by_work[source_id]}
    existing_authors = {author.source_id: author for author in session.execute(
        select(Author).where(Author.source_id.in_(author_keys))
    ).scalars()}
    names_by_key = {key: name for source_id in book_for_work for key, name in authors_by_work[source_id]}
    for key in author_keys:
        if key not in existing_authors:
            bio, photo_id = extras.get(key, (None, None))
            author = Author(source_id=key, name=names_by_key[key], source_managed_name=True, bio=bio, photo_id=photo_id,
                            bio_source="open_library" if bio else None)
            session.add(author)
            existing_authors[key] = author
        elif existing_authors[key].source_managed_name:
            existing_authors[key].name = names_by_key[key]
            bio, photo_id = extras.get(key, (None, None))
            # Fill and refresh from the dump, but never replace a value with nothing and never touch a hand-set bio.
            if bio and existing_authors[key].bio_source in (None, "open_library"):
                existing_authors[key].bio, existing_authors[key].bio_source = bio, "open_library"
            if photo_id:
                existing_authors[key].photo_id = photo_id
    tag_specs = {(tag["name"].casefold(), tag["name"], tag["type"])
                 for work in works if work.source_id in book_for_work for tag in work.tags}
    tags_by_key = {tag.name.casefold(): tag for tag in session.execute(select(Tag).where(
        func.lower(Tag.name).in_({item[0] for item in tag_specs})
    )).scalars()}
    original = set(clean.SUBJECT_ALIASES)          # the 28 genres are all shown in the picker; moods and themes are not
    for key, name, tag_type in sorted(tag_specs):
        if key not in tags_by_key:
            tag = Tag(name=name, type=TagType(tag_type), visible_in_v2=name in original)
            session.add(tag)
            tags_by_key[key] = tag
        elif tags_by_key[key].type != TagType(tag_type):
            _issue(stage, run.id, "tag_type_conflict", None,
                   f"Existing tag {name} has type {tags_by_key[key].type}; import wanted {tag_type}")
    session.flush()

    book_ids = [book.id for book in book_for_work.values()]
    session.execute(delete(book_authors).where(book_authors.c.book_id.in_(book_ids),
                                             book_authors.c.source_managed.is_(True)))
    session.execute(delete(book_tags).where(book_tags.c.book_id.in_(book_ids),
                                          book_tags.c.source_managed.is_(True)))
    author_links = list({(book_for_work[source_id].id, existing_authors[key].id):
                         {"book_id": book_for_work[source_id].id, "author_id": existing_authors[key].id,
                          "source_managed": True}
                         for source_id in book_for_work for key, _ in authors_by_work[source_id]}.values())
    tag_links = list({(book_for_work[work.source_id].id, tags_by_key[tag["name"].casefold()].id):
                      {"book_id": book_for_work[work.source_id].id,
                       "tag_id": tags_by_key[tag["name"].casefold()].id, "source_managed": True}
                      for work in works if work.source_id in book_for_work for tag in work.tags
                      if tags_by_key[tag["name"].casefold()].type == TagType(tag["type"])}.values())
    for rows, table in ((author_links, book_authors), (tag_links, book_tags)):
        for start in range(0, len(rows), 500):
            session.execute(insert(table).values(rows[start:start + 500]).on_conflict_do_nothing())

    # Load, prune, and refresh all editions for this batch with set-based queries.
    old_editions = session.execute(select(Edition).where(Edition.book_id.in_(book_ids))).scalars().all()
    old_ids = [edition.id for edition in old_editions]
    from data.slim import protected_edition_ids
    protected = protected_edition_ids(session, old_ids)          # a user row or an import plan points at these: never dropped
    keep_for_work = {key: tuple(edition.source_id for edition in old_editions
                                if edition.id in protected and edition.book_id == book_for_work[key].id)
                     for key in book_for_work}
    selected_by_work = {key: select_useful_editions(editions_by_work[key], keep=keep_for_work[key]) for key in book_for_work}
    chosen_keys = {item["edition_key"] for items in selected_by_work.values() for item in items}
    for book in book_for_work.values():
        book.preferred_edition_id = None
    session.flush()
    reset_ids = [edition.id for edition in old_editions if edition.id not in protected or edition.source_id in chosen_keys]
    if reset_ids:                                    # a kept edition that is not staged this time keeps its ISBN rows
        session.execute(delete(EditionISBN).where(EditionISBN.edition_id.in_(reset_ids)))
    stale_ids = [edition.id for edition in old_editions if edition.source_id not in chosen_keys and edition.id not in protected]
    if stale_ids:
        session.execute(delete(Edition).where(Edition.id.in_(stale_ids)))
    persisted: dict[str, Edition] = {edition.source_id: edition for edition in old_editions
                                     if edition.source_id in chosen_keys}
    for source_id, items in selected_by_work.items():
        for item in items:
            edition = persisted.get(item["edition_key"])
            if edition is None:
                edition = Edition(book_id=book_for_work[source_id].id, source_id=item["edition_key"])
                session.add(edition)
            edition.page_count = item["page_count"]
            edition.languages = item["languages"]
            edition.publication_date = item["publication_date"]
            edition.publishers = item["publishers"]
            edition.physical_format = item["physical_format"]
            edition.cover_image_url = item["cover_image_url"]
            persisted[item["edition_key"]] = edition
    session.flush()
    isbn_rows = [{"edition_id": persisted[item["edition_key"]].id, **isbn}
                 for items in selected_by_work.values() for item in items for isbn in item["isbns"]]
    for start in range(0, len(isbn_rows), 500):
        session.execute(insert(EditionISBN).values(isbn_rows[start:start + 500]).on_conflict_do_nothing())
    for source_id, book in book_for_work.items():
        items = selected_by_work[source_id]
        if not items:
            continue
        fill_only = popular and source_id not in new_sources
        preferred = items[0]
        preferred_isbn = next((item["isbn13"] for item in preferred["isbns"]
                               if not item["derived_from_isbn10"]), None)
        preferred_isbn = preferred_isbn or next((item["isbn13"] for item in preferred["isbns"]), None)
        _set_work_value(stage, run, book, "isbn13", preferred_isbn, FIELD_ISBN, source_id, fill_only=fill_only)
        median_filled = False
        if popular:
            # One book-level page count for the whole work: the median of every staged edition, so a book is
            # complete even when its preferred edition has no page count.
            had_pages = book.page_count is not None
            _set_work_value(stage, run, book, "page_count", median_pages(editions_by_work[source_id]),
                            FIELD_PAGES, source_id, fill_only=True)
            median_filled = not had_pages and book.page_count is not None
        else:
            _set_work_value(stage, run, book, "page_count", median_pages(editions_by_work[source_id]), FIELD_PAGES, source_id)
        if _blank(book.cover_image_url):
            _set_work_value(stage, run, book, "cover_image_url",
                            preferred["cover_image_url"], FIELD_COVER, source_id, fill_only=fill_only)
        if book.isbn13 == preferred_isbn and (book.page_count == preferred["page_count"] or median_filled):
            book.preferred_edition_id = persisted[preferred["edition_key"]].id
        else:
            _issue(stage, run.id, "preferred_edition_conflict", source_id,
                   "Legacy ISBN/page values were preserved; preferred edition link remains pending")
    _load_title_aliases(session, works, book_for_work)
    genres = Counter(link["book_id"] for link in tag_links)
    for source_id, book in book_for_work.items():
        book.quality_score = cleaner.quality_score(
            title=book.title, authors=[name for _, name in authors_by_work[source_id]], description=book.description,
            cover=book.cover_image_url, pages=book.page_count, year=book.published_year, popularity=book.popularity,
            genres=genres.get(book.id, 0))
    run.merged_count += len(book_for_work)
    run.merge_cursor = works[-1].source_id
    _check_storage(stage, run, config, neon)
    log.info("merge cursor=%s books=%d", run.merge_cursor, run.merged_count)
    return len(works)
