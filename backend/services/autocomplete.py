from sqlalchemy import func, literal, literal_column, select, union_all
from sqlalchemy.orm import Session
from models import Author, Book, Tag, book_authors
from services.search import SearchService


class AutocompleteService:
    def __init__(self, db: Session):
        self.db = db

    def suggest_authors(self, q: str, limit: int = 10):
        pattern = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        query = (
            select(Author)
            .where(Author.name.ilike(pattern, escape="\\"))
            .distinct(Author.name)
            .order_by(Author.name, Author.id)
            .limit(limit)
        )
        return self.db.execute(query).scalars().all()

    def suggest_tags(self, q: str, limit: int = 10):
        pattern = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        query = (
            select(Tag)
            .where(Tag.name.ilike(pattern, escape="\\"), Tag.visible_in_v2.is_(True))
            .order_by(Tag.name)
            .limit(limit)
        )
        return self.db.execute(query).scalars().all()

    def resolve_tags(self, names: list[str]):
        return self.db.execute(
            select(Tag).where(Tag.name.in_(names), Tag.visible_in_v2.is_(True)).order_by(Tag.name)
        ).scalars().all()


MIN_TITLE_CHARS = 2
MAX_TITLE_SUGGESTIONS = 8
FUZZY_MIN_CHARS = 4  # two or three letters are too short for a typo match to mean anything
STRONG_MATCHES = 5   # with this many exact, prefix or contains matches, typo-tolerant ones are not added


def _first_author_name():
    return (select(Author.name).join(book_authors, book_authors.c.author_id == Author.id).where(book_authors.c.book_id == Book.id)
            .order_by(Author.id).limit(1).correlate(Book).scalar_subquery())


def _columns():
    return (Book.id, Book.title, Book.cover_image_url, Book.published_year, _first_author_name().label("author"))


def suggest_books(db: Session, q: str, limit: int = 6) -> list[dict]:
    """Title type-ahead: the books GET /books?book= would list first, once each, in ONE statement. Close misspellings only
    fill in when there are fewer than five real matches (the statement counts the real ones itself)."""
    q = " ".join((q or "").split())
    limit = max(1, min(limit, MAX_TITLE_SUGGESTIONS))
    if len(q) < MIN_TITLE_CHARS:
        return []
    service = SearchService(db)
    exact = service.search_books(book=q)
    # The same matching and ranking as GET /books?book=; the author name rides along, so a dropdown row costs no second lookup.
    strong = exact.with_only_columns(*_columns(), literal(0).label("tier"),
                                     func.row_number().over(order_by=list(exact._order_by_clauses)).label("pos")).limit(limit).cte("strong")
    parts = [select(strong)]
    if len(q) >= FUZZY_MIN_CHARS:
        close = service.search_books(book=q, fuzzy=True)
        fuzzy = (close.where(Book.id.not_in(select(strong.c.id)), select(func.count()).select_from(strong).scalar_subquery() < min(STRONG_MATCHES, limit))
                 .with_only_columns(*_columns(), literal(1).label("tier"),
                                    func.row_number().over(order_by=list(close._order_by_clauses)).label("pos")).limit(limit).cte("close"))
        parts.append(select(fuzzy))
    rows = db.execute(union_all(*parts).order_by(literal_column("tier"), literal_column("pos")).limit(limit)).all()
    return [{"id": row.id, "title": row.title, "authors": [row.author] if row.author else [],
             "cover_url": row.cover_image_url, "year": row.published_year} for row in rows]
