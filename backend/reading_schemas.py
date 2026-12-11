"""Private reading-library contract 1. Public BookSchema remains unchanged."""
from datetime import date, datetime
from uuid import UUID, uuid4
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator

from loan_schemas import LoanBrief

LibraryFacet = Literal["all", "owned", "want", "reading", "paused", "finished", "dnf"]


class NextReadQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source: Literal["want", "catalogue"] = "want"
    owned_only: bool = False
    interest_id: int | None = Field(default=None, ge=1, le=2147483647)
    max_pages: int | None = Field(default=None, ge=1, le=100000)
    session_id: UUID = Field(default_factory=uuid4)
    rotation: int = Field(default=0, ge=0, le=10000)
    exclude: list[Annotated[str, Field(pattern=r"^(book|entry):[1-9][0-9]{0,9}$")]] = Field(default_factory=list, max_length=30)


class NextReadReason(BaseModel):
    code: Literal["want", "catalogue", "owned", "interest", "preferences", "pages"]
    value: str | int | None = None


class NextReadChoice(BaseModel):
    key: str
    entry_id: int | None
    version: int | None
    book: "LibraryBook | None"
    private_title: str | None
    private_author: str | None
    private_catalogue: dict | None = None
    is_owned: bool
    is_wanted: bool
    revisit: bool
    reasons: list[NextReadReason]


class NextReadResult(BaseModel):
    source: Literal["want", "catalogue"]
    session_id: UUID
    rotation: int
    items: list[NextReadChoice]
    eligible_count: int
    remaining_count: int
    interests: list[dict]
    known_page_count: int


class FlagUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    is_owned: StrictBool | None = None
    is_wanted: StrictBool | None = None
    expected_version: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def explicit_flags(self):
        flags = self.model_fields_set & {"is_owned", "is_wanted"}
        if not flags or any(getattr(self, key) is None for key in flags):
            raise ValueError("Supply at least one explicit Own or Want boolean")
        return self


class EntryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(strict=True, ge=1)
    is_owned: StrictBool | None = None
    is_wanted: StrictBool | None = None
    save_note: str | None = Field(default=None, max_length=500)

    @field_validator("save_note")
    @classmethod
    def empty_note(cls, value):
        return value if value and value.strip() else None

    @model_validator(mode="after")
    def explicit_changes(self):
        if not (self.model_fields_set - {"expected_version"}):
            raise ValueError("Supply a library change")
        if any(getattr(self, key) is None for key in self.model_fields_set & {"is_owned", "is_wanted"}):
            raise ValueError("Own and Want must be explicit booleans")
        return self


class LibraryLookup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    book_ids: list[Annotated[int, Field(strict=True, ge=1)]] = Field(max_length=50)

    @model_validator(mode="after")
    def valid_ids(self):
        self.book_ids = list(dict.fromkeys(self.book_ids))
        return self


class ReadingRemoval(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(strict=True, ge=1)
    confirmed: StrictBool

    @field_validator("confirmed")
    @classmethod
    def require_confirmation(cls, value):
        if not value:
            raise ValueError("Confirm this removal explicitly")
        return value


class LibraryBook(BaseModel):
    id: int
    title: str
    cover_image_url: str | None
    cover_color: str | None = None
    authors: list[dict[str, str | int]]
    page_count: int | None
    isbn13: str | None = None
    english_title: str | None = None


class LibraryEntry(BaseModel):
    id: int
    book_id: int | None
    book: LibraryBook | None
    private_title: str | None
    private_author: str | None
    private_description: str | None = None
    private_catalogue: dict | None = None
    is_owned: bool
    is_wanted: bool
    version: int
    reading_state: str | None
    created_at: datetime
    updated_at: datetime
    finished_on: str | None = None     # newest dated finish (ISO date); only filled by the My Books list
    loan: LoanBrief | None = None      # the open loan (lent first), from the entry's own statement
    loans: list[LoanBrief] = []        # every open loan: at most one lent and one borrowed


class LibraryPage(BaseModel):
    items: list[LibraryEntry]
    counts: dict[str, int]
    total: int
    next_cursor: str | None
    facets: dict | None = None
    index: dict[str, int] | None = None


class EntryDetail(LibraryEntry):
    save_note: str | None


class PrivateEntryCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: UUID
    title: str = Field(min_length=1, max_length=500)
    author: str | None = Field(default=None, max_length=500)
    is_owned: StrictBool = False
    is_wanted: StrictBool = False
    isbn: str | None = Field(default=None, max_length=20)     # a scanned or typed ISBN: queues a catalogue lookup (T67)
    confirm_private: StrictBool = False                       # create the private copy even though the catalogue has this book (T87)

    @field_validator("isbn")
    @classmethod
    def _valid_isbn(cls, value):
        if value is None or not value.strip():
            return None
        from data.clean import isbn10_to_13, isbn13
        found = isbn13(value) or isbn10_to_13(value)
        if not found:
            raise ValueError("Enter a valid ISBN.")
        return found


class AttemptValues(BaseModel):
    model_config = ConfigDict(extra="forbid")
    state: Literal["reading", "paused", "finished", "dnf"] | None = None
    started_on: date | None = None
    ended_on: date | None = None
    progress_unit: Literal["pages", "percent"] | None = None
    progress_value: int | None = Field(default=None, strict=True, ge=0)
    total_pages: int | None = Field(default=None, strict=True, ge=1)
    # The reader's local date for a progress save (history only; never stored on the attempt). Used within one day of
    # the server's UTC date, otherwise ignored.
    on: date | None = None


class AttemptCreate(AttemptValues):
    entry_id: int = Field(strict=True, ge=1)
    expected_version: int = Field(strict=True, ge=1)
    state: Literal["reading", "finished", "dnf"] = "reading"
    edition_id: int | None = Field(default=None, strict=True, ge=1)
    started_via: Literal["library", "discovery", "next_read"] | None = None


class AttemptUpdate(AttemptValues):
    expected_version: int = Field(strict=True, ge=1)
    note: str | None = Field(default=None, max_length=2000)
    reaction: Literal["loved", "liked", "not_for_me"] | None = None

    @field_validator("note")
    @classmethod
    def empty_note(cls, value):
        return value if value and value.strip() else None

    @model_validator(mode="after")
    def has_changes(self):
        if not (self.model_fields_set - {"expected_version", "on"}):
            raise ValueError("Supply a reading change")
        if "state" in self.model_fields_set and self.state is None:
            raise ValueError("Reading state cannot be empty")
        return self


class AttemptView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    state: str
    origin: Literal["native", "import"] = "native"
    started_on: date | None
    ended_on: date | None
    progress_unit: str | None
    progress_value: int | None
    total_pages: int | None
    edition_id: int | None
    edition_source_id: str | None
    edition_format: str | None
    created_at: datetime
    updated_at: datetime


NOTE_JOINER = chr(10) * 2      # notes are joined (and the legacy text split) on a blank line


class NoteView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    text: str
    written_at: datetime | None
    edited_at: datetime | None
    progress_unit: str | None
    progress_value: int | None


class NoteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: UUID
    text: str = Field(min_length=1, max_length=2000)


class NoteUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=2000)


class AttemptDetail(AttemptView):
    note: str | None = None       # compatibility for the old frontend: the notes joined with a blank line, or null
    notes: list[NoteView] = []
    reaction: str | None

    @model_validator(mode="after")
    def _joined_note(self):
        self.note = NOTE_JOINER.join(item.text for item in self.notes) or None
        return self


class ReadingResult(BaseModel):
    entry: EntryDetail
    attempt: AttemptDetail


class ProgressDay(BaseModel):
    day: date
    unit: Literal["pages", "percent"]
    first_value: int
    last_value: int


class ReadingWorkspace(BaseModel):
    entry: EntryDetail
    current_attempt: AttemptDetail | None
    editions: list[dict]
    imported_sources_count: int = 0
    # Owner-only: the current reading's saved progress by day, newest first, at most 366.
    progress_days: list[ProgressDay] = []


class AttemptPage(BaseModel):
    items: list[AttemptView]
    next_cursor: UUID | None
