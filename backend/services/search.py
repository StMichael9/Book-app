import datetime
import re

from sqlalchemy import Integer, case, cast, func, literal, select, exists, or_, tuple_, union
from sqlalchemy.orm import Session, aliased
from models import Book, BookTitleAlias, Author, Tag, User, UserBook, UserBookStatus, UserPreference, book_authors, book_tags


FUZZY_FLOOR = 0.4
# Words that carry no meaning of their own in a title: a typo-tolerant match is not judged on them.
FUZZY_SKIP = frozenset({"the", "a", "an", "of", "and", "in", "on", "to", "for", "with", "at", "by", "or", "is", "it"})


def _fuzzy_words(book: str) -> list[str]:
    """The words of a search every one of which must be matched (give or take a typo) by a fuzzy result: "goblet of fire" must not
    return "Wings of Fire" or "The Golden Goblet", each of which has only one of its two words (F15)."""
    return list(dict.fromkeys(w for w in re.findall(r"[^\W_]+", book.casefold()) if len(w) >= 3 and w not in FUZZY_SKIP))


# Summaries, workbooks, journals, study guides, analyses and companions of a book: ranked below the real thing, never hidden.
DERIVATIVE_TITLE = r"(^|[^a-z0-9])(summary\s*(of|:|-)|summary$|workbook|journal|study guide|analysis of|companion)"


def derivative_rank():
    """1 for a title that reads like a summary, workbook, journal, study guide, analysis or companion, else 0."""
    return case((func.lower(Book.title).op("~")(DERIVATIVE_TITLE), 1), else_=0)


def _first_author(book):
    return select(func.min(book_authors.c.author_id)).where(book_authors.c.book_id == book.id).correlate(book).scalar_subquery()


def _best_copy_key(book):
    """Sorts higher for the copy to keep: popularity, then complete, then quality, then the lowest id."""
    return tuple_(func.coalesce(book.popularity, -1), case((book.is_complete.is_(True), 1), else_=0),
                  func.coalesce(book.quality_score, -1), -book.id)


def not_a_poorer_copy():
    """Keeps a book only when no better listed copy (same title key, same first author) exists; other authors stay separate."""
    other = aliased(Book)
    return ~exists(select(1).where(other.is_listed.is_(True), other.title_key == Book.title_key,
                                   other.id != Book.id,
                                   _first_author(other).is_not_distinct_from(_first_author(Book)),
                                   _best_copy_key(other) > _best_copy_key(Book)).correlate(Book))


MODERN_YEARS = 10   # "modern" in the guest mix: published in the last ten years
MIX_MODERN_PER_CLASSIC = 3


def mix_order(this_year: int | None = None):
    """Slot of each book in the guest mix: modern books (popularity order) take three slots in four, the all-time popular
    older books the fourth, so three modern interleave with every one classic."""
    modern = Book.published_year >= (this_year or datetime.date.today().year) - MODERN_YEARS
    rank = func.row_number().over(partition_by=modern, order_by=(Book.popularity.desc().nulls_last(), Book.id)) - 1
    step = MIX_MODERN_PER_CLASSIC
    return case((modern, (rank // step) * (step + 1) + rank % step), else_=rank * (step + 1) + step)


class SearchService:
    def __init__(self, db: Session):
        self.db = db

    def search_books(
        self,
        book: str = None,
        author: str = None,
        tags: list[str] = None,
        current_user: User | None = None,
        exclude_owned: bool = False,
        shelf_status: UserBookStatus | None = None,
        sort: str | None = None,
        fuzzy: bool = False,
    ):
        query = (
            select(Book)
            .where(Book.is_listed.is_(True))
            .order_by(Book.id)
        )
        title_rank = None
        if book is not None:
            # Titles, aliases and the reader's words are all folded by the same database function (bookvane_search_key), so
            # "1984", "Nineteen Eighty-Four" and "nineteen eighty four" meet. The key never contains % or _, so a LIKE built
            # from it cannot be turned into a wildcard by the reader.
            if not re.search(r"[^\W_]", book):
                # Nothing to fold ("%", "_"): match the characters themselves, with LIKE wildcards kept literal.
                pattern = "%" + book.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
                title_ids = select(Book.id).where(Book.title.ilike(pattern, escape="\\"))
                alias_ids = select(BookTitleAlias.book_id).where(BookTitleAlias.title.ilike(pattern, escape="\\"))
                query = query.where(Book.id.in_(union(title_ids, alias_ids)))
                title_rank = case((Book.title.ilike(pattern, escape="\\"), 0), else_=3)
            else:
                key = func.bookvane_search_key(book)
                if fuzzy:
                    # Typos ("hary poter"): only tried when the exact, prefix and substring matches found nothing.
                    words = [func.bookvane_search_key(word) for word in _fuzzy_words(book)]
                    title_ids = select(Book.id).where(func.word_similarity(key, Book.title_key) >= FUZZY_FLOOR,
                                                      *(func.word_similarity(word, Book.title_key) >= FUZZY_FLOOR for word in words))
                    alias_ids = select(BookTitleAlias.book_id).where(
                        func.word_similarity(key, BookTitleAlias.title_key) >= FUZZY_FLOOR,
                        *(func.word_similarity(word, BookTitleAlias.title_key) >= FUZZY_FLOOR for word in words))
                else:
                    title_ids = select(Book.id).where(or_(Book.title_key == key, Book.title_key.like(key.concat("%")),
                                                          Book.title_key.like(literal("%").concat(key).concat("%"))))
                    alias_ids = select(BookTitleAlias.book_id).where(or_(
                        BookTitleAlias.title_key == key, BookTitleAlias.title_key.like(key.concat("%")),
                        BookTitleAlias.title_key.like(literal("%").concat(key).concat("%"))))
                query = query.where(Book.id.in_(union(title_ids, alias_ids)))
                # A match on the book's own title ranks before one that only an alias gives.
                title_rank = case((Book.title_key == key, 0), (Book.title_key.like(key.concat("%")), 1),
                                  (Book.title_key.like(literal("%").concat(key).concat("%")), 2), else_=3)
            if title_rank is not None:
                query = query.where(not_a_poorer_copy())
            query = query.order_by(None).order_by(title_rank, Book.id)
        if author is not None:
            author_pattern = "%" + author.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            query = query.where(Book.authors.any(Author.name.ilike(author_pattern, escape="\\")))
        if tags:
            for tag in set(tags):
                if tag == "history":
                    query = query.where(Book.tags.any(or_(
                        Tag.name == "history", Tag.name == "historical_fiction"
                    )))
                else:
                    query = query.where(Book.tags.any(Tag.name == tag))

        if current_user is not None:
            if exclude_owned:
                owned_match = exists(
                    select(UserBook.id)
                    .where(UserBook.book_id == Book.id)
                    .where(UserBook.user_id == current_user.id)
                    .where(UserBook.is_owned.is_(True))
                )
                query = query.where(~owned_match)

            if shelf_status is not None:
                status_match = exists(
                    select(UserBook.id)
                    .where(UserBook.book_id == Book.id)
                    .where(UserBook.user_id == current_user.id)
                    .where((UserBook.is_owned if shelf_status == UserBookStatus.owned else UserBook.is_wanted).is_(True))
                )
                query = query.where(status_match)

            # The reader's subjects are matched inside the same statement; reading them first would cost a round trip.
            # A reader with no saved subjects matches nothing, so the order is simply by id as before.
            preference_match = exists(
                select(book_tags.c.book_id)
                .where(book_tags.c.book_id == Book.id)
                .where(book_tags.c.tag_id.in_(
                    select(UserPreference.tag_id).where(UserPreference.user_id == current_user.id)))
            )
            query = query.order_by(None).order_by(
                *([title_rank] if title_rank is not None else []), preference_match.desc(), Book.id)

        if (book is not None or author is not None) and sort is None:
            # A typed search puts the closest title first (exact, prefix, substring, typo), then the most popular.
            query = query.order_by(None).order_by(*([title_rank, derivative_rank()] if title_rank is not None else []),
                                                  Book.popularity.desc().nulls_last(), Book.id)
        if sort == "popular":
            # An explicit sort wins over the reader's subject order; a text match still ranks closest titles first.
            query = query.order_by(None).order_by(*([title_rank, derivative_rank()] if title_rank is not None else []),
                                                  Book.popularity.desc().nulls_last(), Book.id)
        if sort == "mix" and title_rank is None:
            # Complete, listed (so covered), no derivatives, one copy of each: then interleaved modern and classic.
            query = query.where(Book.is_complete.is_(True), derivative_rank() == 0, not_a_poorer_copy())
            query = query.order_by(None).order_by(mix_order(), Book.id)
        return query
