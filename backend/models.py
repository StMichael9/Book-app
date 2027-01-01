import enum
import uuid
from sqlalchemy import String, Text, Integer, SmallInteger, BigInteger, Boolean, Float, Table, Column, ForeignKey, UniqueConstraint, CheckConstraint, Computed, UUID, Date, DateTime, Index, func, select, text
from sqlalchemy.orm import Mapped, mapped_column, relationship, column_property
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from database import Base
from datetime import date, datetime

# ASSOCIATION (JOIN) TABLES

book_authors = Table(
    "book_authors",
    Base.metadata,
    Column("book_id", Integer, ForeignKey("books.id", ondelete="CASCADE"), primary_key=True),
    Column("author_id", Integer, ForeignKey("authors.id", ondelete="CASCADE"), primary_key=True),
    Column("source_managed", Boolean, nullable=False, server_default="false"),
)

book_tags = Table(
    "book_tags",
    Base.metadata,
    Column("book_id", Integer, ForeignKey("books.id", ondelete="CASCADE"), primary_key=True),
    Column("tag_id", Integer, ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True),
    Column("source_managed", Boolean, nullable=False, server_default="false"),
)


# MODELS
class User(Base):
    __tablename__ = 'users'
    __table_args__ = (
        CheckConstraint("handle IS NULL OR handle ~ '^[a-z0-9-]{3,30}$'", name="ck_user_handle"),
        CheckConstraint("welcome_step BETWEEN 0 AND 3", name="ck_user_welcome_step"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(100), nullable=False, unique=True, index=True)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    token_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    display_name: Mapped[str | None] = mapped_column(String(40))
    bio: Mapped[str | None] = mapped_column(String(160))
    handle: Mapped[str | None] = mapped_column(String(30), unique=True)
    avatar_icon: Mapped[str | None] = mapped_column(String(20))
    avatar_color: Mapped[str | None] = mapped_column(String(12))
    profile_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    show_reading_now: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    profile_prompted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # T73 G4: the welcome emails. welcome_step is how many have been sent (0 to 3); email_tips is the reader's opt-in (off until they tick it).
    welcome_step: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    email_tips: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Pricing build: a paid club's meeting and checkpoint reminders; on until the member clicks the opt-out link in one.
    club_reminder_emails: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")

    # relationships
    refresh_tokens: Mapped[list["RefreshToken"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan"
    )
    password_reset_tokens: Mapped[list["PasswordResetToken"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    books: Mapped[list["UserBook"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan"
    )
    preferences: Mapped[list["UserPreference"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan"
    )

class UserTaste(Base):
    """A book a reader tapped in onboarding: a private signal for recommendations. Never a shelf entry, never shown to anyone."""
    __tablename__ = 'user_taste'

    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    book_id: Mapped[int] = mapped_column(Integer, ForeignKey("books.id", ondelete="CASCADE"), primary_key=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class UserPreference(Base):
    __tablename__ = 'user_preferences'
    __table_args__ = (UniqueConstraint('user_id', 'tag_id', name='uq_user_tag_pref'),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    tag_id: Mapped[int] = mapped_column(Integer, ForeignKey("tags.id", ondelete="CASCADE"), nullable=False, index=True)
    source_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    user: Mapped["User"] = relationship(back_populates="preferences")
    tag: Mapped["Tag"] = relationship(back_populates="user_preferences")

class RefreshToken(Base):
    __tablename__ = "refresh_tokens"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked: Mapped[bool] = mapped_column(nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    user: Mapped["User"] = relationship(back_populates="refresh_tokens")


class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    user: Mapped["User"] = relationship(back_populates="password_reset_tokens")


class EmailSignup(Base):
    __tablename__ = "email_signups"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    source: Mapped[str] = mapped_column(String(40), nullable=False, default="landing")
    consented_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())



# Blank means missing: trim spaces, tabs and line breaks (btrim alone strips only spaces).
_BLANK_CHARS = "chr(32) || chr(9) || chr(13) || chr(10)"
_LISTED_SQL = (f"cover_image_url IS NOT NULL AND btrim(cover_image_url, {_BLANK_CHARS}) <> '' "
               "AND page_count IS NOT NULL AND page_count > 0 AND published_year IS NOT NULL "
               "AND (quality_score IS NULL OR quality_score >= 60)")
_HAS_DESCRIPTION_SQL = f"description IS NOT NULL AND btrim(description, {_BLANK_CHARS}) <> ''"
IS_COMPLETE_SQL = (f"cover_image_url IS NOT NULL AND btrim(cover_image_url, {_BLANK_CHARS}) <> '' AND description IS NOT NULL "
                   f"AND btrim(description, {_BLANK_CHARS}) <> '' AND page_count IS NOT NULL AND page_count > 0 AND published_year IS NOT NULL")


class Book(Base):
    __tablename__ = 'books'
    __table_args__ = (CheckConstraint('quality_score IS NULL OR quality_score BETWEEN 0 AND 100', name='ck_books_quality_score'),
                      Index('ix_books_popularity', text('popularity DESC NULLS LAST'), 'id'),
                      # The indexes below are created by migrations (a1c4e8b27d56, b8e5f1c7d204, b2d5f9a31c68); declared here so
                      # `alembic check` sees the models and the database agree.
                      Index('ix_books_added_at', 'added_at', postgresql_where=text('added_at IS NOT NULL')),
                      Index('ix_books_listed', 'id', postgresql_include=['page_count', 'source_id'], postgresql_where=text('is_listed')),
                      Index('ix_books_title_key', 'title_key', postgresql_ops={'title_key': 'text_pattern_ops'}),
                      Index('ix_books_title_key_trgm', 'title_key', postgresql_using='gin', postgresql_ops={'title_key': 'gin_trgm_ops'}))

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    subtitle: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The title as matched by search (accents, punctuation, number words and a leading the/a/an folded); see bookvane_search_key.
    title_key: Mapped[str | None] = mapped_column(Text, Computed("bookvane_search_key(title)", persisted=True), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    published_year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cover_image_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The cover's main colour as "#rrggbb", worked out once by data/cover_colors.py; the book page tints its header with it.
    cover_color: Mapped[str | None] = mapped_column(String(7), nullable=True)
    source_id: Mapped[str | None] = mapped_column(String(100), nullable=True, unique=True, index=True)
    page_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    isbn13: Mapped[str | None] = mapped_column(String(13), nullable=True, index=True)
    source_managed_fields: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    preferred_edition_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("editions.id", ondelete="SET NULL", use_alter=True), nullable=True
    )
    # Derived by the database (PostgreSQL reports a generated column as nullable); discovery shows only complete books (authors are
    # guaranteed by the importer).
    is_complete: Mapped[bool] = mapped_column(Boolean, Computed(IS_COMPLETE_SQL, persisted=True), nullable=True)
    # Discovery and search show listed books (cover, year, pages); the description is optional and may be fetched later.
    is_listed: Mapped[bool] = mapped_column(Boolean, Computed(_LISTED_SQL, persisted=True), nullable=True)
    has_description: Mapped[bool] = mapped_column(Boolean, Computed(_HAS_DESCRIPTION_SQL, persisted=True), nullable=True)
    # Open Library reading-log and ratings activity (see data/popularity.py); NULL until the importer has a score.
    popularity: Mapped[float | None] = mapped_column(Float, nullable=True)
    # 0-100 from data.cleaner.quality_score; below 60 the book is unlisted (never deleted). NULL = not scored yet.
    quality_score: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    added_via: Mapped[str | None] = mapped_column(String(20))
    added_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Relationships
    authors: Mapped[list["Author"]] = relationship(
        secondary=book_authors,
        back_populates="books"
    )
    tags: Mapped[list["Tag"]] = relationship(
        secondary=book_tags,
        back_populates="books"
    )
    user_books: Mapped[list["UserBook"]] = relationship(
        back_populates="book",
        passive_deletes="all"
    )
    editions: Mapped[list["Edition"]] = relationship(
        back_populates="book", foreign_keys="Edition.book_id"
    )
    title_aliases: Mapped[list["BookTitleAlias"]] = relationship(
        lazy="selectin", order_by="BookTitleAlias.id", passive_deletes="all"
    )

    @property
    def english_title(self) -> str | None:
        from services.alias_display import clean_alias_title, fold
        own = fold(self.title)
        cleaned = (clean_alias_title(alias.title) for alias in self.title_aliases if alias.language == "eng")
        return next((title for title in cleaned if title and fold(title) != own), None)


class BookTitleAlias(Base):
    __tablename__ = 'book_title_aliases'
    __table_args__ = (
        CheckConstraint('char_length(btrim(title)) BETWEEN 1 AND 500', name='ck_book_title_aliases_title_length'),
        CheckConstraint("source IN ('openlibrary_edition')", name='ck_book_title_aliases_source'),
        Index('uq_book_title_alias', 'book_id', func.lower(text('title')), unique=True),
        Index('ix_book_title_aliases_book', 'book_id'),
        Index('ix_book_title_aliases_title_key', 'title_key', postgresql_ops={'title_key': 'text_pattern_ops'}),
        Index('ix_book_title_aliases_title_key_trgm', 'title_key', postgresql_using='gin', postgresql_ops={'title_key': 'gin_trgm_ops'}),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    book_id: Mapped[int] = mapped_column(Integer, ForeignKey('books.id', ondelete='CASCADE'), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    title_key: Mapped[str | None] = mapped_column(Text, Computed("bookvane_search_key(title)", persisted=True), nullable=True)
    language: Mapped[str | None] = mapped_column(String(8), nullable=True)
    source: Mapped[str] = mapped_column(String(20), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class UserBookStatus(str, enum.Enum):
    owned = "owned"
    want = "want"


class UserBook(Base):
    __tablename__ = 'user_books'
    __table_args__ = (
        UniqueConstraint('user_id', 'book_id', name='uq_user_book'),
        UniqueConstraint('id', 'user_id', name='uq_user_book_owner'),
        UniqueConstraint('user_id', 'create_request_id', name='uq_user_book_request'),
        Index('uq_private_catalogue_work', 'user_id', text("(private_catalogue ->> 'work_id')"), unique=True,
              postgresql_where=text('private_catalogue IS NOT NULL')),
        CheckConstraint("version >= 1", name="ck_user_book_version"),
        CheckConstraint("up_next_position IS NULL OR up_next_position BETWEEN 1 AND 5", name="ck_user_book_up_next"),
        Index('uq_user_book_up_next', 'user_id', 'up_next_position', unique=True,
              postgresql_where=text('up_next_position IS NOT NULL')),
        CheckConstraint("save_note IS NULL OR char_length(save_note) <= 500", name="ck_user_book_note"),
        CheckConstraint("book_id IS NOT NULL OR "
                        "(book_id IS NULL AND private_title IS NOT NULL AND char_length(btrim(private_title)) BETWEEN 1 AND 500)",
                        name="ck_user_book_identity"),
        CheckConstraint("private_author IS NULL OR char_length(private_author) <= 500", name="ck_user_book_author"),
        CheckConstraint("private_description IS NULL OR char_length(private_description) <= 5000", name="ck_user_book_description"),
        CheckConstraint("(create_request_id IS NULL) = (creation_fingerprint IS NULL)", name="ck_user_book_request"),
        CheckConstraint("status::text IS NOT DISTINCT FROM (CASE WHEN is_owned THEN 'owned' WHEN is_wanted THEN 'want' ELSE NULL END)",
                        name="ck_user_book_projection"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    book_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("books.id", ondelete="RESTRICT"), nullable=True, index=True)
    status: Mapped[UserBookStatus | None] = mapped_column(nullable=True)
    is_owned: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    is_wanted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    save_note: Mapped[str | None] = mapped_column(Text)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    private_title: Mapped[str | None] = mapped_column(Text)
    private_author: Mapped[str | None] = mapped_column(Text)
    private_description: Mapped[str | None] = mapped_column(Text)
    private_catalogue: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    # The reader's "Up next" pins: 1..5, in order; NULL when not pinned.
    up_next_position: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    create_request_id: Mapped[uuid.UUID | None] = mapped_column(UUID)
    creation_fingerprint: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())

    # relationships
    user: Mapped["User"] = relationship(back_populates="books")
    book: Mapped["Book | None"] = relationship(back_populates="user_books")
    attempts: Mapped[list["ReadingAttempt"]] = relationship(back_populates="entry", cascade="all, delete-orphan", passive_deletes=True)
    # T75: this entry's OPEN loans (at most one per direction), read-only; 'lent' sorts first. Loaded with the entry in one statement.
    open_loans: Mapped[list["Loan"]] = relationship("Loan", primaryjoin="and_(Loan.user_book_id == UserBook.id, Loan.ended_on.is_(None))",
                                                   order_by="Loan.direction.desc()", viewonly=True, lazy="select")

    def __init__(self, **kwargs):
        # Preserve legacy ORM construction while canonical writers set both flags.
        status = kwargs.get("status")
        kwargs.setdefault("is_owned", status == UserBookStatus.owned)
        kwargs.setdefault("is_wanted", status == UserBookStatus.want)
        if "status" not in kwargs:
            kwargs["status"] = UserBookStatus.owned if kwargs["is_owned"] else UserBookStatus.want if kwargs["is_wanted"] else None
        super().__init__(**kwargs)


class Loan(Base):
    """A book lent to or borrowed from someone (T75). The person's name is private to the reader; the optional share token gives the
    borrower a page with the one book and the lender's first name, nothing else."""
    __tablename__ = "loans"
    __table_args__ = (
        CheckConstraint("direction IN ('lent', 'borrowed')", name="ck_loan_direction"),
        CheckConstraint("char_length(btrim(person_name)) BETWEEN 1 AND 80", name="ck_loan_person"),
        CheckConstraint("due_on IS NULL OR due_on >= started_on", name="ck_loan_due"),
        CheckConstraint("ended_on IS NULL OR ended_on >= started_on", name="ck_loan_ended"),
        CheckConstraint("share_token IS NULL OR direction = 'lent'", name="ck_loan_share_lent"),
        UniqueConstraint("user_book_id", "request_id", name="uq_loan_request"),
        Index("uq_loan_open", "user_book_id", "direction", unique=True, postgresql_where=text("ended_on IS NULL")),
        Index("ix_loans_user_book_id", "user_book_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4, server_default=text("gen_random_uuid()"))
    user_book_id: Mapped[int] = mapped_column(Integer, ForeignKey("user_books.id", ondelete="CASCADE"), nullable=False)
    direction: Mapped[str] = mapped_column(String(10), nullable=False)
    person_name: Mapped[str] = mapped_column(Text, nullable=False)
    started_on: Mapped[date] = mapped_column(Date, nullable=False, server_default=func.current_date())
    due_on: Mapped[date | None] = mapped_column(Date)
    ended_on: Mapped[date | None] = mapped_column(Date)
    share_token: Mapped[str | None] = mapped_column(Text, unique=True)
    share_revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    borrower_said_back_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    request_id: Mapped[uuid.UUID] = mapped_column(UUID, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class Club(Base):
    """A private, invite-only book club (T78A). Free up to 25 members; Club Plus lifts the cap."""
    __tablename__ = "clubs"
    __table_args__ = (
        CheckConstraint("char_length(btrim(name)) BETWEEN 1 AND 80", name="ck_club_name"),
        CheckConstraint("description IS NULL OR char_length(description) <= 500", name="ck_club_description"),
        CheckConstraint("visibility = 'invite'", name="ck_club_visibility"),
        CheckConstraint("member_limit IS NULL OR member_limit BETWEEN 2 AND 1000", name="ck_club_member_limit"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str | None] = mapped_column(String(500))
    owner_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    visibility: Mapped[str] = mapped_column(String(10), nullable=False, default="invite", server_default="invite")
    color: Mapped[str | None] = mapped_column(String(12))
    member_limit: Mapped[int | None] = mapped_column(Integer, nullable=True)      # the owner's size (one of the plan's sizes); NULL = the plan's limit
    vote_closes_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))      # the book vote closes itself on the first view after this
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ClubMember(Base):
    __tablename__ = "club_members"
    __table_args__ = (
        CheckConstraint("role IN ('owner', 'admin', 'member')", name="ck_club_member_role"),
        Index("uq_club_one_owner", "club_id", unique=True, postgresql_where=text("role = 'owner'")),
        Index("ix_club_members_user_id", "user_id"),
    )

    club_id: Mapped[int] = mapped_column(Integer, ForeignKey("clubs.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    role: Mapped[str] = mapped_column(String(10), nullable=False, default="member", server_default="member")
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    share_progress: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))      # set when the member opens the club (at most once a minute)


class ClubInvite(Base):
    """A revocable invite link: 32 random bytes, an expiry and an optional use limit."""
    __tablename__ = "club_invites"
    __table_args__ = (
        CheckConstraint("max_uses IS NULL OR max_uses BETWEEN 1 AND 1000", name="ck_club_invite_uses"),
        Index("ix_club_invites_club_id", "club_id"),
        Index("uq_club_invites_code", "code", unique=True, postgresql_where=text("revoked_at IS NULL AND code IS NOT NULL")),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4, server_default=text("gen_random_uuid()"))
    token: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    code: Mapped[str | None] = mapped_column(String(6))      # short code to type or scan; unique among the invites that are not revoked
    club_id: Mapped[int] = mapped_column(Integer, ForeignKey("clubs.id", ondelete="CASCADE"), nullable=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    max_uses: Mapped[int | None] = mapped_column(Integer)
    uses: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ClubBook(Base):
    __tablename__ = "club_books"
    __table_args__ = (
        CheckConstraint("status IN ('current', 'upcoming', 'past')", name="ck_club_book_status"),
        CheckConstraint("starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on", name="ck_club_book_dates"),
        Index("uq_club_one_current_book", "club_id", unique=True, postgresql_where=text("status = 'current'")),
        Index("ix_club_books_club_id", "club_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    club_id: Mapped[int] = mapped_column(Integer, ForeignKey("clubs.id", ondelete="CASCADE"), nullable=False)
    book_id: Mapped[int] = mapped_column(Integer, ForeignKey("books.id", ondelete="RESTRICT"), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="upcoming", server_default="upcoming")
    starts_on: Mapped[date | None] = mapped_column(Date)
    ends_on: Mapped[date | None] = mapped_column(Date)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"))   # who added it or closed the vote


class ClubCheckpoint(Base):
    __tablename__ = "club_checkpoints"
    __table_args__ = (
        CheckConstraint("unit IN ('pages', 'percent')", name="ck_club_checkpoint_unit"),
        CheckConstraint("(unit = 'percent' AND value BETWEEN 0 AND 100) OR (unit = 'pages' AND value >= 0)", name="ck_club_checkpoint_value"),
        Index("ix_club_checkpoints_book", "club_book_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    club_book_id: Mapped[int] = mapped_column(Integer, ForeignKey("club_books.id", ondelete="CASCADE"), nullable=False)
    unit: Mapped[str] = mapped_column(String(10), nullable=False)
    value: Mapped[int] = mapped_column(Integer, nullable=False)
    due_on: Mapped[date | None] = mapped_column(Date)
    label: Mapped[str | None] = mapped_column(String(80))
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), server_default=func.now())      # NULL on rows from before this existed
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"))


class ClubPost(Base):
    """A discussion post, private to the club's members. Anchored at the page or percent it is about (none means the start)."""
    __tablename__ = "club_posts"
    __table_args__ = (
        CheckConstraint("char_length(btrim(body)) BETWEEN 1 AND 2000 OR deleted_at IS NOT NULL", name="ck_club_post_body"),
        CheckConstraint("(anchor_unit IS NULL AND anchor_value IS NULL) OR (anchor_unit IN ('pages', 'percent') AND anchor_value >= 0 "
                        "AND (anchor_unit = 'pages' OR anchor_value <= 100))", name="ck_club_post_anchor"),
        Index("ix_club_posts_book_id", "club_book_id", "id"),
        Index("uq_club_posts_one_pin", "club_book_id", unique=True, postgresql_where=text("pinned_at IS NOT NULL")),
        Index("ix_club_posts_parent", "parent_id", "id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    club_book_id: Mapped[int] = mapped_column(Integer, ForeignKey("club_books.id", ondelete="CASCADE"), nullable=False)
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"))      # NULL once the author's account is deleted (the post is then a deleted placeholder)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    anchor_unit: Mapped[str | None] = mapped_column(String(10))
    anchor_value: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    hidden_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))      # set when 3 members reported it, until a moderator reviews
    pinned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))      # one pinned post per club book
    pinned_by: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"))
    parent_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("club_posts.id", ondelete="CASCADE"))      # set on a reply (one level only)


class ClubReport(Base):
    __tablename__ = "club_reports"

    post_id: Mapped[int] = mapped_column(Integer, ForeignKey("club_posts.id", ondelete="CASCADE"), primary_key=True)
    reporter_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    reason: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ClubMeeting(Base):
    """A club's meeting: when, where (a place and/or an https link) and up to five questions. One upcoming at a time (enforced when created)."""
    __tablename__ = "club_meetings"
    __table_args__ = (
        CheckConstraint("place IS NULL OR char_length(place) <= 200", name="ck_club_meeting_place"),
        CheckConstraint("link IS NULL OR (link LIKE 'https://%' AND char_length(link) <= 500)", name="ck_club_meeting_link"),
        CheckConstraint("cardinality(questions) <= 5", name="ck_club_meeting_questions"),
        Index("ix_club_meetings_club_starts", "club_id", "starts_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    club_id: Mapped[int] = mapped_column(Integer, ForeignKey("clubs.id", ondelete="CASCADE"), nullable=False)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    place: Mapped[str | None] = mapped_column(String(200))
    link: Mapped[str | None] = mapped_column(String(500))
    questions: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False, default=list, server_default=text("'{}'"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))        # set when the meeting is edited (not on creation)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"))


class ClubMeetingRsvp(Base):
    __tablename__ = "club_meeting_rsvps"
    __table_args__ = (CheckConstraint("status IN ('going', 'maybe', 'no')", name="ck_club_rsvp_status"), Index("ix_club_meeting_rsvps_user", "user_id"))

    meeting_id: Mapped[int] = mapped_column(Integer, ForeignKey("club_meetings.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    status: Mapped[str] = mapped_column(String(5), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ClubSuggestion(Base):
    """A member's suggestion for the next book. Closing a vote deletes the winner, so (club, book) is plainly unique."""
    __tablename__ = "club_suggestions"
    __table_args__ = (
        UniqueConstraint("club_id", "book_id", name="uq_club_suggestion_book"),
        CheckConstraint("note IS NULL OR char_length(note) <= 200", name="ck_club_suggestion_note"),
        Index("ix_club_suggestions_club_id", "club_id"),
        Index("ix_club_suggestions_user", "suggested_by"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    club_id: Mapped[int] = mapped_column(Integer, ForeignKey("clubs.id", ondelete="CASCADE"), nullable=False)
    book_id: Mapped[int] = mapped_column(Integer, ForeignKey("books.id", ondelete="CASCADE"), nullable=False)
    suggested_by: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    note: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ClubVote(Base):
    __tablename__ = "club_votes"
    __table_args__ = (Index("ix_club_votes_user", "user_id"),)

    suggestion_id: Mapped[int] = mapped_column(Integer, ForeignKey("club_suggestions.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)


class BillingCustomer(Base):
    """The Stripe customer of a reader (T77A). Holds no card data: Stripe keeps that."""
    __tablename__ = "billing_customers"

    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    stripe_customer_id: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class Entitlement(Base):
    """What a paid subscription gives: 'patron' to the payer, or 'club_plus' / 'club_large' for one club (the organizer pays)."""
    __tablename__ = "entitlements"
    __table_args__ = (
        CheckConstraint("kind IN ('patron', 'club_plus', 'club_large')", name="ck_entitlement_kind"),
        CheckConstraint("status IN ('active', 'trialing', 'past_due', 'canceled')", name="ck_entitlement_status"),
        CheckConstraint("(kind = 'patron' AND club_id IS NULL) OR (kind IN ('club_plus', 'club_large') AND (club_id IS NOT NULL OR status = 'canceled'))",
                        name="ck_entitlement_club"),       # a cancelled club plan keeps its record after its club is deleted
        CheckConstraint("\"interval\" IS NULL OR \"interval\" IN ('month', 'year')", name="ck_entitlement_interval"),
        Index("ix_entitlements_user_id", "user_id"),
        Index("ix_entitlements_club_id", "club_id", postgresql_where=text("club_id IS NOT NULL")),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # SET NULL: a club's plan outlives its payer's account (it runs to the end of the period already paid for)
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    club_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("clubs.id", ondelete="SET NULL"), nullable=True)
    stripe_subscription_id: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False)
    current_period_end: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancel_at_period_end: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    interval: Mapped[str | None] = mapped_column("interval", String(5))
    unit_amount: Mapped[int | None] = mapped_column(Integer)                   # cents per interval, for MRR
    currency: Mapped[str | None] = mapped_column(String(3))
    payment_failed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))   # starts the 7-day grace
    founding: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")   # a founding price (first 20 clubs, first 50 Patrons)
    stripe_event_created: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")   # ignores stale events
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class BillingConsent(Base):
    """Proof that a buyer agreed to an auto-renewing plan (launch rules D9): what was shown and when. Kept at least three years, so it
    outlives the account (the user id becomes NULL); it holds no card or address data."""
    __tablename__ = "billing_consents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    stripe_subscription_id: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    product: Mapped[str] = mapped_column(String(10), nullable=False)
    interval: Mapped[str | None] = mapped_column("interval", String(5))
    amount: Mapped[int | None] = mapped_column(Integer)                # cents per interval, as charged after any trial
    currency: Mapped[str | None] = mapped_column(String(3))
    trial_days: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    founding: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    terms_version: Mapped[str] = mapped_column(String(40), nullable=False)
    terms_accepted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    consented_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class PatronIdea(Base):
    """An idea Patrons vote on ("What gets built next"). Michael writes them; `position` is his order, never re-sorted by votes."""
    __tablename__ = "patron_ideas"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(140), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class PatronVote(Base):
    """One Patron's vote for one idea (upvote only; a second tap takes it back)."""
    __tablename__ = "patron_votes"

    idea_id: Mapped[int] = mapped_column(Integer, ForeignKey("patron_ideas.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class EmailLog(Base):
    """Every plan email sent once: a purchase confirmation, a renewal notice, the yearly reminder, a club reminder. `key` names the one
    occasion (for example "renew:sub_x:2027-12-01"), so a rerun never sends it twice."""
    __tablename__ = "email_log"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    key: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class BillingEvent(Base):
    """Every Stripe webhook event id already handled, so a replay changes nothing."""
    __tablename__ = "billing_events"

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    type: Mapped[str] = mapped_column(Text, nullable=False)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ReadingAttempt(Base):
    __tablename__ = "reading_attempts"
    __table_args__ = (
        UniqueConstraint('id', 'user_book_id', name='uq_attempt_entry'),
        CheckConstraint("state IN ('reading','paused','finished','dnf')", name="ck_attempt_state"),
        CheckConstraint("origin IN ('native','import')", name="ck_attempt_origin"),
        CheckConstraint("started_via IS NULL OR started_via IN ('library','discovery','next_read')", name="ck_attempt_started_via"),
        CheckConstraint("started_on IS NULL OR ended_on IS NULL OR ended_on >= started_on", name="ck_attempt_dates"),
        CheckConstraint("ended_on IS NULL OR state IN ('finished','dnf')", name="ck_attempt_end_state"),
        CheckConstraint("note IS NULL OR char_length(note) <= 2000", name="ck_attempt_note"),
        CheckConstraint("reaction IS NULL OR reaction IN ('loved','liked','not_for_me')", name="ck_attempt_reaction"),
        CheckConstraint("total_pages IS NULL OR total_pages > 0", name="ck_attempt_total_pages"),
        CheckConstraint("(progress_unit IS NULL AND progress_value IS NULL) OR "
                        "(progress_unit IS NOT NULL AND progress_value IS NOT NULL AND "
                        "((progress_unit = 'percent' AND progress_value BETWEEN 0 AND 100) OR "
                        "(progress_unit = 'pages' AND progress_value >= 0 AND (total_pages IS NULL OR progress_value <= total_pages))))",
                        name="ck_attempt_progress"),
        Index("uq_attempt_active", "user_book_id", unique=True, postgresql_where=text("state IN ('reading','paused')")),
        Index("ix_attempt_entry_created", "user_book_id", "created_at", "id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True)
    user_book_id: Mapped[int] = mapped_column(ForeignKey("user_books.id", ondelete="CASCADE"), nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False)
    started_on: Mapped[date | None] = mapped_column(Date)
    ended_on: Mapped[date | None] = mapped_column(Date)
    progress_unit: Mapped[str | None] = mapped_column(String(10))
    progress_value: Mapped[int | None] = mapped_column(Integer)
    total_pages: Mapped[int | None] = mapped_column(Integer)
    edition_id: Mapped[int | None] = mapped_column(ForeignKey("editions.id", ondelete="SET NULL"))
    edition_source_id: Mapped[str | None] = mapped_column(String(100))
    edition_format: Mapped[str | None] = mapped_column(String(200))
    note: Mapped[str | None] = mapped_column(Text)
    reaction: Mapped[str | None] = mapped_column(String(16))
    creation_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    started_via: Mapped[str | None] = mapped_column(String(16))
    origin: Mapped[str] = mapped_column(String(10), nullable=False, default="native", server_default="native")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
    entry: Mapped["UserBook"] = relationship(back_populates="attempts")
    notes: Mapped[list["ReadingNote"]] = relationship(order_by="ReadingNote.id", lazy="select", viewonly=True)


class ReadingProgressDay(Base):
    """One row per attempt and reader-local day: the first and last progress value saved that day. Owner-only history."""
    __tablename__ = "reading_progress_days"
    __table_args__ = (
        CheckConstraint("unit IN ('pages','percent')", name="ck_progress_day_unit"),
        CheckConstraint("(unit = 'percent' AND first_value BETWEEN 0 AND 100 AND last_value BETWEEN 0 AND 100) OR "
                        "(unit = 'pages' AND first_value >= 0 AND last_value >= 0)", name="ck_progress_day_values"),
    )

    attempt_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("reading_attempts.id", ondelete="CASCADE"), primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    unit: Mapped[str] = mapped_column(String(10), nullable=False)
    first_value: Mapped[int] = mapped_column(Integer, nullable=False)
    last_value: Mapped[int] = mapped_column(Integer, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class ReadingNote(Base):
    """One note on a reading, with its own dates and a snapshot of the reading's progress when it was written (owner-only)."""
    __tablename__ = "reading_notes"
    __table_args__ = (
        UniqueConstraint("attempt_id", "request_id", name="uq_reading_note_request"),
        CheckConstraint("char_length(btrim(text)) BETWEEN 1 AND 2000", name="ck_reading_note_text"),
        CheckConstraint("(progress_unit IS NULL AND progress_value IS NULL) OR "
                        "(progress_unit IS NOT NULL AND progress_value IS NOT NULL AND "
                        "((progress_unit = 'percent' AND progress_value BETWEEN 0 AND 100) OR "
                        "(progress_unit = 'pages' AND progress_value >= 0)))", name="ck_reading_note_progress"),
        Index("ix_reading_notes_attempt_id_id", "attempt_id", "id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    attempt_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("reading_attempts.id", ondelete="CASCADE"), nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    written_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    progress_unit: Mapped[str | None] = mapped_column(String(10))
    progress_value: Mapped[int | None] = mapped_column(Integer)
    request_id: Mapped[uuid.UUID] = mapped_column(UUID, nullable=False)


class ReadingList(Base):
    __tablename__ = "reading_lists"
    # kind 'bookcase' is the hidden list behind the profile's "Your bookcase" (one per reader); it never shows as a list.
    __table_args__ = (CheckConstraint("kind IN ('list','bookcase')", name="ck_reading_list_kind"),
                      Index("uq_reading_list_bookcase", "user_id", unique=True, postgresql_where=text("kind = 'bookcase'")))

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str | None] = mapped_column(String(280))
    is_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="list", server_default="list")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class ReadingListItem(Base):
    __tablename__ = "reading_list_items"
    __table_args__ = (Index("ix_reading_list_items_order", "list_id", "position"),
                      CheckConstraint("pinned = (pinned_at IS NOT NULL)", name="ck_reading_list_item_pinned"))

    list_id: Mapped[int] = mapped_column(Integer, ForeignKey("reading_lists.id", ondelete="CASCADE"), primary_key=True)
    book_id: Mapped[int] = mapped_column(Integer, ForeignKey("books.id", ondelete="RESTRICT"), primary_key=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    pinned: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    pinned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Author(Base):
    __tablename__ = 'authors'
    __table_args__ = (CheckConstraint("bio IS NULL OR char_length(bio) <= 600", name="ck_author_bio_length"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(225), nullable=False, index=True)
    source_id: Mapped[str | None] = mapped_column(String(100), nullable=True, unique=True, index=True)
    source_managed_name: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # T71: a short plain-text bio and the Open Library photo id (the image is served by covers.openlibrary.org, never stored).
    bio: Mapped[str | None] = mapped_column(Text, nullable=True)
    photo_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    bio_source: Mapped[str | None] = mapped_column(String(20), nullable=True)

    # Relationships
    books: Mapped[list["Book"]] = relationship(
        secondary=book_authors,
        back_populates="authors"
    )

class TagType(str, enum.Enum):
    genre = "genre"
    mood = "mood"
    theme = "theme"
    topic = "topic"
    audience = "audience"
    form = "form"

class Tag(Base):
    __tablename__ = 'tags'
    __table_args__ = (UniqueConstraint('name', 'type', name='uq_tag_name_type'),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(225), nullable=False, index=True)
    type: Mapped[TagType] = mapped_column(nullable=False)
    visible_in_v2: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")

    # Relationships
    books: Mapped[list["Book"]] = relationship(
        secondary=book_tags,
        back_populates="tags"
    )
    user_preferences: Mapped[list["UserPreference"]] = relationship(
        back_populates="tag",
        cascade="all, delete-orphan"
    )


class Edition(Base):
    __tablename__ = "editions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    book_id: Mapped[int] = mapped_column(Integer, ForeignKey("books.id", ondelete="CASCADE"), nullable=False, index=True)
    source_id: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    page_count: Mapped[int | None] = mapped_column(Integer)
    languages: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    publication_date: Mapped[str | None] = mapped_column(Text)
    publishers: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    physical_format: Mapped[str | None] = mapped_column(Text)
    cover_image_url: Mapped[str | None] = mapped_column(Text)
    book: Mapped["Book"] = relationship(back_populates="editions", foreign_keys=[book_id])
    isbns: Mapped[list["EditionISBN"]] = relationship(back_populates="edition", cascade="all, delete-orphan")


class EditionISBN(Base):
    __tablename__ = "edition_isbns"

    edition_id: Mapped[int] = mapped_column(Integer, ForeignKey("editions.id", ondelete="CASCADE"), primary_key=True)
    isbn13: Mapped[str] = mapped_column(String(13), primary_key=True, index=True)
    derived_from_isbn10: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    edition: Mapped["Edition"] = relationship(back_populates="isbns")


class CatalogueSourceAlias(Base):
    __tablename__ = "catalogue_source_aliases"

    old_source_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    canonical_source_id: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    source_type: Mapped[str] = mapped_column(String(20), nullable=False)


# Catalogue import state is kept in PostgreSQL, never in local JSON files.
class CatalogueImportRun(Base):
    __tablename__ = "catalogue_import_runs"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    works_url: Mapped[str] = mapped_column(Text, nullable=False)
    authors_url: Mapped[str] = mapped_column(Text, nullable=False)
    editions_url: Mapped[str] = mapped_column(Text, nullable=False)
    redirects_url: Mapped[str] = mapped_column(Text, nullable=False, default="")
    deletes_url: Mapped[str] = mapped_column(Text, nullable=False, default="")
    snapshot_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    source_manifest: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    category_weights: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    max_database_mb: Mapped[int | None] = mapped_column(Integer, nullable=True)
    category_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    target_books: Mapped[int] = mapped_column(BigInteger, nullable=False)
    baseline_count: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    shortlist_factor: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    phase: Mapped[str] = mapped_column(String(20), nullable=False, default="works")
    checkpoint_line: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    merge_cursor: Mapped[str | None] = mapped_column(String(100), nullable=True)
    selected_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    merged_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    peak_database_mb: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    peak_staging_mb: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    category_seen_counts: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    report: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class CatalogueStageWork(Base):
    __tablename__ = "catalogue_stage_works"

    run_id: Mapped[str] = mapped_column(
        String(80), ForeignKey("catalogue_import_runs.id", ondelete="CASCADE"), primary_key=True
    )
    source_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    published_year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cover_image_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    tags: Mapped[list[str]] = mapped_column(JSONB, nullable=False)
    categories: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    quality: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    selected: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    forced: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    allocation_category: Mapped[str | None] = mapped_column(String(80))
    legacy_book_id: Mapped[int | None] = mapped_column(Integer)
    # English edition titles seen so far: [{"title", "english", "count"}], merged into book_title_aliases.
    title_aliases: Mapped[list[dict]] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")


class CatalogueStagePopularity(Base):
    """Allowlist of the most popular works (Open Library ratings and reading log), kept across pauses."""
    __tablename__ = "catalogue_stage_popularity"

    run_id: Mapped[str] = mapped_column(
        String(80), ForeignKey("catalogue_import_runs.id", ondelete="CASCADE"), primary_key=True
    )
    source_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    score: Mapped[float] = mapped_column(Float, nullable=False)


class CatalogueStageAuthorCount(Base):
    __tablename__ = "catalogue_stage_author_counts"

    run_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    author_key: Mapped[str] = mapped_column(String(100), primary_key=True)
    selected_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class CatalogueStageCandidate(Base):
    __tablename__ = "catalogue_stage_candidates"

    run_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    category: Mapped[str] = mapped_column(String(80), primary_key=True)
    source_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    quality: Mapped[int] = mapped_column(Integer, nullable=False)
    tie_hash: Mapped[str] = mapped_column(String(64), nullable=False)


class CatalogueStageWorkAuthor(Base):
    __tablename__ = "catalogue_stage_work_authors"
    __table_args__ = (Index("ix_catalogue_stage_work_authors_author", "run_id", "author_key"),)

    run_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    source_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    author_key: Mapped[str] = mapped_column(String(100), primary_key=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False)


class CatalogueStageAuthor(Base):
    __tablename__ = "catalogue_stage_authors"

    run_id: Mapped[str] = mapped_column(
        String(80), ForeignKey("catalogue_import_runs.id", ondelete="CASCADE"), primary_key=True
    )
    author_key: Mapped[str] = mapped_column(String(100), primary_key=True)
    name: Mapped[str] = mapped_column(String(225), nullable=False)
    bio: Mapped[str | None] = mapped_column(Text, nullable=True)
    photo_id: Mapped[int | None] = mapped_column(Integer, nullable=True)


class CatalogueStageEdition(Base):
    __tablename__ = "catalogue_stage_editions"

    run_id: Mapped[str] = mapped_column(
        String(80), ForeignKey("catalogue_import_runs.id", ondelete="CASCADE"), primary_key=True
    )
    source_id: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    edition_key: Mapped[str] = mapped_column(String(100), primary_key=True)
    quality: Mapped[int] = mapped_column(Integer, nullable=False)
    isbns: Mapped[list[dict]] = mapped_column(JSONB, nullable=False)
    page_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    languages: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    publication_date: Mapped[str | None] = mapped_column(Text)
    publishers: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    physical_format: Mapped[str | None] = mapped_column(Text)
    cover_image_url: Mapped[str | None] = mapped_column(Text)


class CatalogueImportIssue(Base):
    __tablename__ = "catalogue_import_issues"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    run_id: Mapped[str | None] = mapped_column(String(80), ForeignKey("catalogue_import_runs.id", ondelete="CASCADE"), nullable=True, index=True)
    code: Mapped[str] = mapped_column(String(50), nullable=False)
    source_id: Mapped[str | None] = mapped_column(String(100))
    detail: Mapped[str] = mapped_column(Text, nullable=False)


class CatalogueLookup(Base):
    """A book to find in Open Library once, then store for everyone. Holds no reader data."""
    __tablename__ = "catalogue_lookups"
    __table_args__ = (CheckConstraint("status IN ('queued','done','rejected','failed')", name="ck_lookup_status"),
                      Index("ix_catalogue_lookups_due", "next_try_at", postgresql_where=text("status IN ('queued','failed')")))

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(String(60), nullable=False, unique=True)
    isbn: Mapped[str | None] = mapped_column(String(13))
    title: Mapped[str | None] = mapped_column(Text)
    author: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="queued", server_default="queued")
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    next_try_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    result_book_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("books.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class CatalogueLookupWaiter(Base):
    __tablename__ = "catalogue_lookup_waiters"
    __table_args__ = (Index("ix_lookup_waiters_entry", "user_book_id"),)

    lookup_id: Mapped[int] = mapped_column(Integer, ForeignKey("catalogue_lookups.id", ondelete="CASCADE"), primary_key=True)
    user_book_id: Mapped[int] = mapped_column(Integer, ForeignKey("user_books.id", ondelete="CASCADE"), primary_key=True)


Index("uq_tags_lower_name", func.lower(Tag.name), unique=True)
Index("ix_catalogue_stage_candidates_rank", CatalogueStageCandidate.run_id,
      CatalogueStageCandidate.category, CatalogueStageCandidate.quality,
      CatalogueStageCandidate.tie_hash)
Index("ix_catalogue_stage_works_title_hash", func.md5(CatalogueStageWork.title))


# COMPUTED COLUMNS — must be defined after Book and UserBook exist, since they
# reference both classes directly (not by string name like the relationships above).

Book.owned_count = column_property(
    select(func.count(UserBook.id))
    .where(UserBook.book_id == Book.id, UserBook.is_owned.is_(True))
    .correlate_except(UserBook)
    .scalar_subquery()
)

Book.want_count = column_property(
    select(func.count(UserBook.id))
    .where(UserBook.book_id == Book.id, UserBook.is_wanted.is_(True))
    .correlate_except(UserBook)
    .scalar_subquery()
)

class EventCount(Base):
    """Anonymous daily counters (no user, address or user agent). See services/event_counts.py."""
    __tablename__ = 'event_counts'

    day: Mapped[date] = mapped_column(Date, primary_key=True)
    name: Mapped[str] = mapped_column(Text, primary_key=True)
    src: Mapped[str] = mapped_column(Text, primary_key=True, default="", server_default="")
    placement: Mapped[str] = mapped_column(Text, primary_key=True, default="", server_default="")
    ref: Mapped[str] = mapped_column(Text, primary_key=True, default="", server_default="")
    count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class Problem(Base):
    """One kind of problem in one place, never per reader. See services/problems.py."""
    __tablename__ = 'problems'
    __table_args__ = (UniqueConstraint('kind', 'place', name='uq_problem_kind_place'),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    place: Mapped[str] = mapped_column(String(20), nullable=False)
    first_seen: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_seen: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    opened_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)     # when it last became new
    looked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    told_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)  # when the morning email named it


class ProblemDay(Base):
    """How often a problem happened on one day."""
    __tablename__ = 'problem_days'

    problem_id: Mapped[int] = mapped_column(ForeignKey('problems.id', ondelete='CASCADE'), primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    count: Mapped[int] = mapped_column(Integer, nullable=False)


# Keep ORM metadata aligned with the search/index migration so fresh schema
# creation in disposable tests matches Alembic-managed environments.
Index("ix_books_title_trgm", Book.title, postgresql_using="gin", postgresql_ops={"title": "gin_trgm_ops"})
Index("ix_authors_name_trgm", Author.name, postgresql_using="gin", postgresql_ops={"name": "gin_trgm_ops"})
Index("ix_book_tags_tag_book", book_tags.c.tag_id, book_tags.c.book_id)
Index("ix_user_books_user_status", UserBook.user_id, UserBook.status)
Index("ix_user_books_user_id_page", UserBook.user_id, UserBook.id)

# Register the separate private-import responsibility with the shared metadata.
from library_import_models import ImportedLibraryRecord, ImportedReadLink, LibraryImportRow, LibraryImportRun  # noqa: E402,F401
