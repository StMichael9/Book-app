import datetime
import re

from sqlalchemy import Integer, and_, case, literal_column, cast, func, literal, select, exists, or_, tuple_, union
from sqlalchemy.orm import Session, aliased
from models import Book, BookTitleAlias, Author, Tag, User, UserBook, UserBookStatus, book_authors, book_tags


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


def _best_copy_key(book):
    """Sorts higher for the copy to keep: popularity, then complete, then quality, then the lowest id."""
    return tuple_(func.coalesce(book.popularity, -1), case((book.is_complete.is_(True), 1), else_=0),
                  func.coalesce(book.quality_score, -1), -book.id)


def author_name_key(author):
    """An author's name for matching: lower case, punctuation stripped, spaces collapsed ("Orwell, George" is not George Orwell,
    but "G. Orwell" and "g orwell" are the same)."""
    return func.btrim(func.regexp_replace(func.lower(author.name), r"[^[:alnum:]]+", " ", "g"))


def shares_an_author(first, second):
    """True when the two books have an author with the same normalised name (an editor or co-author alone is not enough to
    hide a book: every other author is still compared). A book with no author is never a copy of another."""
    one, two = aliased(book_authors), aliased(book_authors)
    name_one, name_two = aliased(Author), aliased(Author)
    shared = exists(select(1).select_from(one).join(name_one, name_one.id == one.c.author_id)
                    .join(two, two.c.book_id == second.id).join(name_two, name_two.id == two.c.author_id)
                    .where(one.c.book_id == first.id, author_name_key(name_one) == author_name_key(name_two),
                           author_name_key(name_one) != "").correlate(first, second))
    return shared


def not_a_poorer_copy():
    """Keeps a book only when no better listed copy exists: the same title key and a shared author by normalised name (the
    same person can have several author rows, and a book can list an editor first); other authors stay separate."""
    other = aliased(Book)
    return ~exists(select(1).where(other.is_listed.is_(True), other.title_key == Book.title_key,
                                   other.id != Book.id, shares_an_author(other, Book),
                                   _best_copy_key(other) > _best_copy_key(Book)).correlate(Book))


MODERN_YEARS = 10   # "modern" in the guest mix: published in the last ten years
MIX_MODERN_PER_CLASSIC = 5
CLASSIC_POOL = 300        # the classic slot draws only from the most popular older books: the Austens, Christies and Orwells
MIX_TOTALS_TTL = 600


def _is_modern(this_year: int | None = None):
    return Book.published_year >= (this_year or datetime.date.today().year) - MODERN_YEARS


def classic_floor():
    """A subquery for the popularity of the CLASSIC_POOL-th most popular older book (complete, listed): classics below it are not
    shown in the mix. It is read inside the statement that uses it (one index walk of a few hundred rows, no extra round trip);
    NULL while there are fewer older books than that, which the callers treat as no floor."""
    old = Book.published_year < datetime.date.today().year - MODERN_YEARS
    return (select(Book.popularity).where(Book.is_listed.is_(True), Book.is_complete.is_(True), old, Book.popularity.is_not(None))
            .order_by(Book.popularity.desc()).offset(CLASSIC_POOL - 1).limit(1).scalar_subquery())


def mix_quota(page: int, size: int, modern_total: int, classic_total: int) -> tuple[int, int, int, int]:
    """(modern offset, modern count, classic offset, classic count) for a page of the mix: five modern for every classic
    (rounded up to modern); when one side runs out the other fills the page."""
    step = MIX_MODERN_PER_CLASSIC
    per_modern = -(-size * step // (step + 1))
    per_classic = size - per_modern
    used_modern = used_classic = 0
    for _ in range(page):
        left_modern, left_classic = modern_total - used_modern, classic_total - used_classic
        take_modern, take_classic = min(per_modern, left_modern), min(per_classic, left_classic)
        if take_modern < per_modern:
            take_classic = min(size - take_modern, left_classic)
        elif take_classic < per_classic:
            take_modern = min(size - take_classic, left_modern)
        offsets = (used_modern, used_classic)
        used_modern, used_classic = used_modern + take_modern, used_classic + take_classic
    return offsets[0], take_modern, offsets[1], take_classic


def interleave(modern: list, classic: list, step: int = MIX_MODERN_PER_CLASSIC) -> list:
    """modern x5, classic, ... ; whatever is left of either side follows."""
    out, m, c = [], 0, 0
    while m < len(modern) or c < len(classic):
        out += modern[m:m + step]
        m += step
        if c < len(classic):
            out.append(classic[c])
            c += 1
    return out


def mix_page(db: Session, base, page: int, size: int, cache_key=None) -> tuple[list[int], int]:
    """One page of the guest mix: ids and the total. `base` is search_books(sort="mix") (filtered, ordered by popularity).
    Each side is read with its own OFFSET/LIMIT through the popularity index, so a page never sorts the whole catalogue; the two
    totals are counted once and kept for ten minutes."""
    from services import catalogue_cache
    modern = _is_modern()
    totals = catalogue_cache.get(("mixtotals", cache_key)) if cache_key is not None else None
    if totals is None:
        sub = base.with_only_columns(Book.id, Book.published_year, Book.popularity).order_by(None).subquery()
        year = sub.c.published_year >= datetime.date.today().year - MODERN_YEARS
        floor = classic_floor()      # read with the totals, so the pages (and the cache) carry it as a plain number
        top = func.coalesce(sub.c.popularity >= floor, True)
        counts = db.execute(select(func.count().filter(year), func.count().filter(~year & top), floor).select_from(sub)).one()
        totals = [counts[0], counts[1], counts[2]]
        if cache_key is not None:
            catalogue_cache.put(("mixtotals", cache_key), totals, MIX_TOTALS_TTL)
    hot = Book.popularity >= totals[2] if totals[2] is not None else literal(True)
    m_off, m_n, c_off, c_n = mix_quota(page, size, totals[0], totals[1])
    sides = []
    for tier, (cond, off, n) in enumerate(((modern, m_off, m_n), (and_(~modern, hot), c_off, c_n))):
        if n > 0:
            sides.append(base.where(cond).with_only_columns(Book.id, Book.popularity, literal(tier).label("tier"))
                         .offset(off).limit(n).subquery().select())
    if not sides:
        return [], totals[0] + totals[1]
    # Both sides come back in one statement; each is already cut to its own page, so the final sort is of at most `size` rows.
    found = db.execute(sides[0].union_all(*sides[1:]).order_by(literal_column("tier"), literal_column("popularity").desc().nulls_last(),
                                                              literal_column("id"))).all()
    return interleave([r.id for r in found if r.tier == 0], [r.id for r in found if r.tier == 1]), totals[0] + totals[1]


TYPED_ARTICLE = re.compile(r"^(the|a|an)\s+\S", re.I)
ARTICLE_TYPED_BONUS = 2.5       # popularity is a logarithm: this is about twelve times the readers
ARTICLE_LEFT_OUT_BONUS = 1.0    # readers often leave "the" out, so its absence says little


def closeness(book: str):
    """Popularity, plus a bonus for the title exactly as typed. The search key drops a leading article, so "The Women" and "Women" tie on
    it; the reader's own words settle near-equals, and an obscure copy still can't pass a famous book."""
    typed = book.strip().lower()
    bonus = ARTICLE_TYPED_BONUS if TYPED_ARTICLE.match(typed) else ARTICLE_LEFT_OUT_BONUS
    return func.coalesce(Book.popularity, 0) + case((func.lower(Book.title) == typed, bonus), else_=0)


# Aliases a page may show (see Book.english_title) or that have no language; the German ones are for search only.
_SHOWN_LANGUAGE = BookTitleAlias.language.is_distinct_from("ger")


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
        year_from: int | None = None,
        year_to: int | None = None,
        min_pages: int | None = None,
        max_pages: int | None = None,
        exclude_saved: bool = False,
        taste_tags: list[tuple[int, float]] | None = None,
        tags_match: str = "all",
    ):
        """`self.match` is set to a SQL expression ("title" | "alias" | "author" | "typo") when `book` is given, else None."""
        self.match = None
        query = (
            select(Book)
            .where(Book.is_listed.is_(True))
            .order_by(Book.id)
        )
        title_rank = None
        if year_from is not None:
            query = query.where(Book.published_year >= year_from)
        if year_to is not None:
            query = query.where(Book.published_year <= year_to)
        if min_pages is not None:
            query = query.where(Book.page_count >= min_pages)
        if max_pages is not None:
            query = query.where(Book.page_count <= max_pages)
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
                self.match = case((Book.title.ilike(pattern, escape="\\"), "title"), else_="alias")
            else:
                key = func.bookvane_search_key(book)
                if fuzzy:
                    # Typos ("hary poter"): only tried when the exact, prefix and substring matches found nothing.
                    words = [func.bookvane_search_key(word) for word in _fuzzy_words(book)]
                    title_ids = select(Book.id).where(func.word_similarity(key, Book.title_key) >= FUZZY_FLOOR,
                                                      *(func.word_similarity(word, Book.title_key) >= FUZZY_FLOOR for word in words))
                    # German titles are left out here: they made English typos find the wrong book ("Veriy" is Verity).
                    alias_ids = select(BookTitleAlias.book_id).where(
                        _SHOWN_LANGUAGE, func.word_similarity(key, BookTitleAlias.title_key) >= FUZZY_FLOOR,
                        *(func.word_similarity(word, BookTitleAlias.title_key) >= FUZZY_FLOOR for word in words))
                else:
                    title_ids = select(Book.id).where(or_(Book.title_key == key, Book.title_key.like(key.concat("%")),
                                                          Book.title_key.like(literal("%").concat(key).concat("%"))))
                    alias_ids = select(BookTitleAlias.book_id).where(or_(
                        BookTitleAlias.title_key == key, BookTitleAlias.title_key.like(key.concat("%")),
                        BookTitleAlias.title_key.like(literal("%").concat(key).concat("%"))))
                found = union(title_ids, alias_ids)
                by_title = case((Book.title_key == key, 0), (Book.title_key.like(key.concat("%")), 1),
                                (Book.title_key.like(literal("%").concat(key).concat("%")), 2), else_=3)
                if fuzzy:
                    query = query.where(Book.id.in_(found))
                    title_rank, self.match = by_title, literal("typo")
                elif len(book.strip()) >= 3:
                    # The reader's words may also be an author ("tolkien", "agatha christie"): those rank after every title match.
                    pattern = "%" + book.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
                    author_ids = (select(book_authors.c.book_id).join(Author, Author.id == book_authors.c.author_id)
                                  .where(Author.name.ilike(pattern, escape="\\")))
                    query = query.where(Book.id.in_(union(title_ids, alias_ids, author_ids)))
                    # A match on the book's own title ranks before one that only an alias gives, then authors, then German titles:
                    # those must never push down what an English search or an author's name finds.
                    named_ids = alias_ids.where(_SHOWN_LANGUAGE)
                    title_rank = case((by_title < 3, by_title), (Book.id.in_(named_ids), 3), (Book.id.in_(author_ids), 4), else_=5)
                    self.match = case((by_title < 3, "title"), (Book.id.in_(named_ids), "alias"), (Book.id.in_(author_ids), "author"), else_="alias")
                else:
                    query = query.where(Book.id.in_(found))
                    title_rank = by_title
                if self.match is None:
                    self.match = case((by_title < 3, "title"), else_="alias")
            if title_rank is not None:
                query = query.where(not_a_poorer_copy())
            query = query.order_by(None).order_by(title_rank, Book.id)
        if author is not None:
            author_pattern = "%" + author.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            query = query.where(Book.authors.any(Author.name.ilike(author_pattern, escape="\\")))
        if tags and tags_match == "any":
            # Books in ANY of the genres: one EXISTS over the tag names ("history" also takes historical fiction).
            names = set(tags) | ({"historical_fiction"} if "history" in tags else set())
            query = query.where(Book.tags.any(Tag.name.in_(names)))
        elif tags:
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

            if exclude_saved:
                query = query.where(~exists(select(UserBook.id).where(UserBook.book_id == Book.id, UserBook.user_id == current_user.id)))

        # The reader's own taste (top tags and weights, from services.taste) ranks inside the same statement: the sum of the
        # weights of the tags a book carries. It leads only the default order; an explicit sort or a closest title still wins.
        taste = (sum((case((exists(select(book_tags.c.book_id).where(book_tags.c.book_id == Book.id, book_tags.c.tag_id == tag_id)),
                            float(weight)), else_=0.0) for tag_id, weight in taste_tags[:5]), literal(0.0))
                 if taste_tags and current_user is not None else None)
        lead = [taste.desc()] if taste is not None else []
        if taste is not None and sort in (None, "mix") and title_rank is None:
            query = query.where(Book.is_complete.is_(True), derivative_rank() == 0, not_a_poorer_copy())
            query = query.order_by(None).order_by(*lead, Book.popularity.desc().nulls_last(), Book.id)
            return query

        if (book is not None or author is not None) and sort is None:
            # A typed search puts the closest title first (exact, prefix, substring, typo), then the most popular.
            query = query.order_by(None).order_by(*([title_rank, derivative_rank()] if title_rank is not None else []),
                                                  *lead, *([closeness(book).desc()] if book is not None else []),
                                                  Book.popularity.desc().nulls_last(), Book.id)
        if sort == "popular":
            # An explicit sort wins over the reader's subject order; a text match still ranks closest titles first.
            query = query.order_by(None).order_by(*([title_rank, derivative_rank()] if title_rank is not None else []),
                                                  Book.popularity.desc().nulls_last(), Book.id)
        if sort == "mix" and title_rank is None:
            # Complete, listed (so covered), no derivatives, one copy of each: then interleaved modern and classic.
            query = query.where(Book.is_complete.is_(True), derivative_rank() == 0, not_a_poorer_copy())
            query = query.order_by(None).order_by(Book.popularity.desc().nulls_last(), Book.id)
        if sort in ("newest", "title"):
            if title_rank is None:   # browsing: the same clean list as the mix
                query = query.where(Book.is_complete.is_(True), derivative_rank() == 0, not_a_poorer_copy())
            order = ([Book.published_year.desc().nulls_last()] if sort == "newest" else [Book.title_key])
            query = query.order_by(None).order_by(*order, Book.popularity.desc().nulls_last(), Book.id)
        return query
