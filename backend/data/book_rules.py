"""The one rulebook for what a book's facts are (catalogue clean-up plan, 14 Dec). Pure functions: no database, no network, no clock.

Every import path (bulk load, the gate, on-demand), the clean-up job and the weekly audit call these functions, so a rule is fixed once.
Inputs are what Open Library gives for one work: the work JSON (`/works/OLxxW.json`), its editions (`.../editions.json` entries) and its
search document (`/search.json` with `number_of_pages_median`, `first_publish_year`, `publish_year`, `subject`, `language`, ...).
Any of them may be missing ({} or []).

Uncertain means unchanged: a rule that is not sure returns an untrusted `Fact` (value None) with the reason, and the caller leaves the
book alone and puts it on a review list. Nothing here guesses.

    work_year   first publication, only when corroborated (the work record's own date is the reprint trap: Great Expectations "1950")
    work_pages  the work's typical length (Open Library's median over all editions), never one edition's
    genres      taxonomy's ranked genres with the play, comic, children's and nonfiction-on-fiction fixes, then Classics
    real_authors / author_links / contributors   the work's author list is the truth; introduction writers, translators and so on go
    is_non_book proceedings, box and gift sets, omnibus records, toy books, study aids
    foreign_duplicate_of / best_cover
    english_title / is_retelling   the English title a foreign-titled work goes by; a short retelling that borrows a famous title
"""
from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field
from statistics import median

from data import cleaner, taxonomy

CLASSICS_UP_TO = 1925           # a popular work first published in or before this year is a classic (once the year is trusted)
CLASSIC_POPULAR_EDITIONS = 30   # "popular": Open Library lists at least this many editions of the work ...
CLASSIC_POPULAR_RATINGS = 50    # ... or at least this many readers rated it
YEAR_WINDOW = 5                 # two editions this close to the year corroborate it
MIN_DATED_EDITIONS = 5          # fewer dated editions than this is too thin to trust a year
FIRST_YEAR, LAST_YEAR = 1400, 2100
MIN_FOREIGN_EDITIONS = 2        # with no English edition's page count, at least this many other editions must give one
ABRIDGED_SHARE = 0.30           # an edition under this share of the typical length is an abridged reader
PAGES_FLOOR, ADULT_FICTION_FLOOR, PAGES_CEILING = 16, 48, 3000
GRAPHIC_SHARE = 0.12            # a work is a comic only when this share of its subjects say so (adaptations carry a few)
NONFICTION_ON_FICTION_EXACT = 3  # a nonfiction genre stays on a novel only with this many exact subject aliases

_ADULT_FICTION = frozenset({"literary_fiction", "mystery_crime", "thriller", "romance", "fantasy", "science_fiction", "horror",
                            "historical_fiction", "classics", "fiction_adult"})
_SHORT_FORMS = frozenset({"childrens", "drama", "poetry", "short_stories", "graphic_novels", "humor"})
_CONFERENCE_WORDS = frozenset("conference workshop symposium congress seminar meeting colloquium convegno proceedings".split())
_BOX = re.compile(r"box(ed)?[ -]?sets?|gift[ -]?sets?|boxset|collector'?s set|gift (box|pack)|\bset of \d+\b|slipcase", re.IGNORECASE)
_OMNIBUS = re.compile(r"^works\s*\[|\bomnibus\b|\bcomplete works\b|\bcollected works\b|^works of\b|\bcomplete (novels|stories)\b|"
                      r"\([^()]+ / [^()]+\)$|\s/\s.*\s/\s", re.IGNORECASE)            # "Novels (Congo / Jurassic Park)", "A / B / C"
_TOY = re.compile(r"(finger|hand|glove|stick) puppets?|puppet book|\btoy book\b|\bbath book\b", re.IGNORECASE)
_STUDY = re.compile(r"sparknotes|cliffsnotes|cliffs notes|study guide|summary of|workbook for|\bgcse\b.*\bguide\b", re.IGNORECASE)
_PROCEEDINGS = re.compile(r"^proceedings\b|\bproceedings of the\b|\bconference proceedings\b", re.IGNORECASE)
_YEAR = re.compile(r"(?<!\d)(1[4-9]\d\d|20\d\d)(?!\d)")


@dataclass(frozen=True)
class Fact:
    """One rule's answer: `value` only when `trusted`; `reason` says why not; `suggestion` is a likely value for the review list."""
    value: int | None
    trusted: bool
    reason: str = ""
    source: str = ""
    suggestion: int | None = None


@dataclass(frozen=True)
class Author:
    key: str | None
    name: str | None


@dataclass
class AuthorVerdict:
    keep: list[dict] = field(default_factory=list)
    drop: list[tuple[dict, str]] = field(default_factory=list)
    review: bool = False


# --- helpers ----------------------------------------------------------------------------------------------------------------

def _int(value) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _is_english(edition: dict) -> bool:
    return any(isinstance(lang, dict) and str(lang.get("key", "")).endswith("/eng") for lang in edition.get("languages") or [])


def _edition_years(editions) -> list[int]:
    years = []
    for edition in editions or []:
        match = _YEAR.search(str(edition.get("publish_date") or ""))
        if match:
            years.append(int(match.group(1)))
    return years


def _dated_years(editions, doc) -> list[int]:
    """Every edition year Open Library knows: the search document's list covers all editions, the sample of editions only some."""
    listed = [y for y in (doc or {}).get("publish_year") or [] if isinstance(y, int) and FIRST_YEAR <= y <= LAST_YEAR]
    return sorted(listed or [y for y in _edition_years(editions) if FIRST_YEAR <= y <= LAST_YEAR])


def _median_up(values: list[int]) -> int:
    values = sorted(values)
    middle = len(values) // 2
    return values[middle] if len(values) % 2 else (values[middle - 1] + values[middle] + 1) // 2


def _earliest_cluster(years: list[int]) -> int | None:
    """The earliest year with at least two editions dated within YEAR_WINDOW years after it (itself included)."""
    for year in sorted(set(years)):
        if sum(1 for y in years if year <= y <= year + YEAR_WINDOW) >= 2:
            return year
    return None


# --- year -------------------------------------------------------------------------------------------------------------------

def work_year(work: dict | None, editions: list | None, doc: dict | None) -> Fact:
    """The work's first publication year, trusted only when the editions agree with it.

    The candidate is the search document's `first_publish_year`; the work record's `first_publish_date` is never used alone (it is
    often a reprint: Great Expectations "January 1950", Wuthering Heights "2000"). It is trusted when at least two editions are dated
    within five years of it, or it is the earliest edition date (and not a bare placeholder century such as 1800). With fewer than
    five dated editions the evidence is too thin. An earlier corroborated cluster than the candidate is a conflict, not a fix."""
    years = _dated_years(editions, doc)
    candidate = _int((doc or {}).get("first_publish_year"))
    cluster = _earliest_cluster(years)
    if candidate is None:
        return Fact(None, False, "no_year", suggestion=cluster) if cluster is None or len(years) < MIN_DATED_EDITIONS else \
            Fact(cluster, True, "editions_agree", source="editions")
    if not FIRST_YEAR <= candidate <= LAST_YEAR:
        return Fact(None, False, "implausible", suggestion=cluster)
    if len(years) < MIN_DATED_EDITIONS:
        return Fact(None, False, "thin_evidence")
    near = sum(1 for y in years if abs(y - candidate) <= YEAR_WINDOW)
    placeholder = candidate % 100 == 0
    if near >= 2 or (candidate == min(years) and not placeholder):
        if cluster is not None and cluster <= candidate - 3:
            return Fact(None, False, "earlier_cluster", suggestion=cluster)
        return Fact(candidate, True, "corroborated" if near >= 2 else "earliest_edition", source="search_doc")
    return Fact(None, False, "uncorroborated", suggestion=cluster)


LONE_RUN = 3                    # a lone first date gives way when this many editions appear within two years of the next one ...
LONE_RUN_OLD = 4                # ... or this many in the next year alone, for an older book: its one early edition is often the real one
LONE_GAP = 3                    # closer than this, either date may be right (measured against Wikidata): leave it
LONE_GAP_OLD = 10


ISBN_SINCE = 1967               # no book printed before this can carry an ISBN


def _full_record(edition: dict, year: int) -> bool:
    """A real first edition is catalogued with its language and its length or binding (Effective Python 2015, 256 pages); a stray date sits
    on a bare record (Sahara "1982-01-01"), or on one with an ISBN from before ISBNs existed."""
    if year < ISBN_SINCE and (edition.get("isbn_13") or edition.get("isbn_10")):
        return False
    return bool(edition.get("languages") and (edition.get("number_of_pages") or edition.get("physical_format")))


def lone_first_year(year: int | None, editions: list | None) -> int | None:
    """The year a book really appeared when only ONE edition carries `year` and the next date starts a run of editions (The Invisible Life of
    Addie LaRue: one "2015", then ten in 2020), else None. Needs the work's own editions. Two editions with the first date settle it as real,
    and so does a trickle after it (Pebble in the Sky: 1950, 1953, 1957). A lone bare decade (2000, 1920) gives way to any later date
    once three editions follow, five years on (ten for an older book). A first edition catalogued in full is believed whatever follows."""
    dated = Counter(y[0] for e in editions or [] if (y := _edition_years([e])) and FIRST_YEAR <= y[0] <= LAST_YEAR)
    later = sorted(y for y in dated if y > (year or 0))
    if not year or not later or dated[year] > 1 or any(y < year for y in dated):
        return None
    if any(_full_record(e, year) for e in editions or [] if _edition_years([e]) == [year]):
        return None
    following, gap = later[0], later[0] - year
    if year % 10 == 0 and (year % 100 == 0 or year < STRAY_SINCE) and gap >= (LONE_GAP_OLD if year < STRAY_SINCE and year % 100 else 5) and sum(dated[y] for y in later) >= LONE_RUN:
        return following
    if year >= STRAY_SINCE:
        run = sum(dated[y] for y in later if y <= following + 2)
        return following if gap >= LONE_GAP and dated[following] >= 2 and run >= LONE_RUN else None
    return following if gap >= LONE_GAP_OLD and dated[following] >= LONE_RUN_OLD else None


STRAY_GAP = 5                   # no edition for this many years after the first date, then ...
STRAY_LATER = 3                 # ... editions in this many different years: the first date may be a misdated record
STRAY_SINCE = 1990              # a lone early edition of an older book is often the real first one


def stray_suspect(year: int | None, doc: dict | None) -> bool:
    """A first date with a long gap after it and then a run of editions: worth a look at the editions themselves."""
    later = sorted({y for y in _dated_years(None, doc) if y > (year or 0)})
    return bool(year) and (year % 100 == 0 or year >= STRAY_SINCE) and len(later) >= STRAY_LATER and later[0] - year >= STRAY_GAP


def _believable(edition: dict) -> bool:
    """An edition whose date can stand for the book's: it has a length, and is not one of the Turkish shop records that carry a made-up
    date (Fifty Shades of Grey "Oct 17, 2000", The Deal "2000-01-01")."""
    isbns = [str(i).replace("-", "") for i in [*(edition.get("isbn_13") or []), *(edition.get("isbn_10") or [])]]
    return bool(_int(edition.get("number_of_pages"))) and not any(i.startswith(("978605", "978975", "605", "975")) for i in isbns)


def stray_year(year: int | None, editions: list | None, doc: dict | None) -> int | None:
    """The year a book really appeared when `year` is only a stray date before it, else None. An old bare century (The Source "1900",
    then 1965 on) gives way to the next dated edition. A recent date gives way only when we have seen the editions that carry it and none
    is believable (Girl in Pieces "2000"); Feminism Is for Everybody really is from 2000."""
    if not stray_suspect(year, doc):
        return None
    later = sorted({y for y in _dated_years(None, doc) if y > year})
    if year < STRAY_SINCE:
        return later[0] if year >= 1800 else None
    dated = [(e, y[0]) for e in editions or [] if (y := _edition_years([e]))]
    carrying = [e for e, y in dated if y == year]
    if not carrying or any(_believable(e) for e in carrying):
        return None
    real = [y for e, y in dated if y > year and _believable(e)]
    return min(real) if real else next((a for a, b in zip(later, later[1:]) if b - a <= 1), later[0])


def new_book_year(work: dict | None, editions: list | None, doc: dict | None) -> int | None:
    """The year for a book we do not hold yet (nothing to leave unchanged): the trusted year; else, when the evidence is only thin
    (a recent book with few editions), the search document's `first_publish_year` if plausible; never the work record's own date."""
    fact = work_year(work, editions, doc)
    candidate = _int((doc or {}).get("first_publish_year"))
    if real := lone_first_year(candidate, editions):
        return real
    if editions and stray_suspect(candidate, doc):
        if real := stray_year(candidate, editions, doc):
            return real
        if any(_believable(e) and _edition_years([e]) == [candidate] for e in editions):
            return candidate
    if fact.trusted:
        return fact.value
    if fact.reason == "thin_evidence" and candidate and FIRST_YEAR <= candidate <= LAST_YEAR:
        return candidate
    if candidate is None and not (doc or {}) and not _dated_years(editions, doc):
        # No search document and no edition dates at all: the work record's own date is all there is for a new book.
        match = _YEAR.search(str((work or {}).get("first_publish_date") or ""))
        if match and FIRST_YEAR <= int(match.group(1)) <= LAST_YEAR:
            return int(match.group(1))
    return None


def fallback_year(work: dict | None, editions: list | None, doc: dict | None) -> int | None:
    """A year for a reader's book when `new_book_year` could not trust one (a reader's book is never refused): where the editions
    cluster, else the earliest edition's date, else Open Library's own year unless it is a bare placeholder century (1800, 1900).
    The caller marks the value for review."""
    fact = work_year(work, editions, doc)
    if fact.suggestion:
        return fact.suggestion
    years = _edition_years(editions)
    if years:
        return min(years)
    raw = _int((doc or {}).get("first_publish_year"))
    return raw if raw and FIRST_YEAR <= raw <= LAST_YEAR and raw % 100 else None


def fallback_pages(editions: list | None, doc: dict | None) -> int | None:
    """A page count for a reader's book when `work_pages` could not trust one: the scanned edition's own count, else Open Library's
    typical length. The caller marks the value for review."""
    for edition in editions or []:
        pages = _int((edition or {}).get("number_of_pages"))
        if pages and pages > 0:
            return pages
    pages = _int((doc or {}).get("number_of_pages_median"))
    return pages if pages and pages > 0 else None


# --- pages ------------------------------------------------------------------------------------------------------------------

def work_pages(work: dict | None, editions: list | None, doc: dict | None, *, genres=()) -> Fact:
    """The work's typical page count. Open Library's `number_of_pages_median` over all editions; else the median over the English
    editions (all editions if none is English), ignoring editions under 30% of that median (abridged readers). With no English edition's count, two other editions are needed. Never below 16 pages,
    never below 48 for adult fiction (unless the genres say a picture book, play, poem, short story, comic or humour), never over 3000."""
    median_value = _int((doc or {}).get("number_of_pages_median"))
    source = "search_median"
    if median_value is None:
        pool = [e for e in editions or [] if _int(e.get("number_of_pages"))]
        english = [e for e in pool if _is_english(e)]
        pages = [e["number_of_pages"] for e in (english or pool)]
        if not pages:
            return Fact(None, False, "no_pages")
        if not english and len(pages) < MIN_FOREIGN_EDITIONS:
            return Fact(None, False, "no_english_pages")     # one or two non-English editions are not the work's length
        typical = _median_up(pages)
        kept = [p for p in pages if p >= typical * ABRIDGED_SHARE]
        median_value, source = _median_up(kept), "english_editions" if english else "editions"
    wanted = set(genres or ())
    floor = ADULT_FICTION_FLOOR if wanted & _ADULT_FICTION and not wanted & _SHORT_FORMS else PAGES_FLOOR
    if median_value < floor:
        return Fact(None, False, "below_floor", source=source)
    if median_value > PAGES_CEILING:
        return Fact(None, False, "above_ceiling", source=source)
    return Fact(median_value, True, "typical_length", source=source)


# --- genres -----------------------------------------------------------------------------------------------------------------

def _subjects(work: dict | None, doc: dict | None) -> list[str]:
    items = (doc or {}).get("subject") or (work or {}).get("subjects") or []
    return [s for s in items if isinstance(s, str)]


def genres(work: dict | None, editions: list | None, doc: dict | None, *, year: Fact | None = None) -> list[str]:
    """The book's genres (at most three), best first. taxonomy's ranking with these fixes:

    - drama needs a play signal (a subject that says plays, tragedies, comedies, drama texts); a bare "Drama" next to novel subjects
      is a stage adaptation, not the book;
    - graphic_novels only when the subjects mostly say so (a novel with a comic-book adaptation is not a comic);
    - childrens does not come from "children of ..." (Maus);
    - on a fiction work a nonfiction genre needs three exact aliases (a psychological novel is not psychology, a fable about animals
      is not science);
    - Classics for a popular work first published in or before 1925, when that year is trusted.
    """
    subjects = _subjects(work, doc)
    if not subjects:
        return []
    keys = list(dict.fromkeys(taxonomy._subject_key(s) for s in subjects))
    year = year if year is not None else work_year(work, editions, doc)
    ranked = taxonomy.rank_genres(subjects, first_year=year.value if year.trusted else None)
    fiction = taxonomy.is_fiction_work(keys)
    out = []
    for genre in ranked:
        if genre == "drama" and not taxonomy.drama_is_real(keys):
            continue
        if genre == "graphic_novels" and sum(1 for key in keys if genre in _hits(key)) < GRAPHIC_SHARE * len(keys):
            continue
        if genre == "childrens" and not any("childrens" in _hits(key) and not re.search(r"\bchildren of\b", key) for key in keys):
            continue
        if genre in taxonomy._NONFICTION and fiction and sum(1 for key in keys if taxonomy.STRONG_MAP.get(key) == genre) < NONFICTION_ON_FICTION_EXACT:
            continue
        out.append(genre)
    if year.trusted and year.value <= CLASSICS_UP_TO and _is_popular(doc) and (fiction or "drama" in out):
        rest = [genre for genre in out if genre != "classics"]
        out = rest[:taxonomy.MAX_GENRES_PER_BOOK - 1] + ["classics"] + rest[taxonomy.MAX_GENRES_PER_BOOK - 1:]
    return out[:taxonomy.MAX_GENRES_PER_BOOK]


def _hits(key: str) -> set[str]:
    """The genres one normalised subject points at, exact alias or keyword."""
    found = set(taxonomy._partial_genres(key))
    if key in taxonomy.STRONG_MAP:
        found.add(taxonomy.STRONG_MAP[key])
    return found


def _is_popular(doc: dict | None) -> bool:
    doc = doc or {}
    return (_int(doc.get("edition_count")) or 0) >= CLASSIC_POPULAR_EDITIONS or (_int(doc.get("ratings_count")) or 0) >= CLASSIC_POPULAR_RATINGS


# --- authors ----------------------------------------------------------------------------------------------------------------

def _author_key(value) -> str | None:
    key = value.get("author", value) if isinstance(value, dict) else None
    key = key.get("key") if isinstance(key, dict) else key
    if not isinstance(key, str) or not key:
        return None
    return key if key.startswith("/authors/") else "/authors/" + key.removeprefix("/authors/")


def real_authors(work: dict | None, editions: list | None, doc: dict | None) -> list[Author]:
    """The work's own author list (Open Library's work record), with names from the search document where it gives them."""
    names = {}
    for key, name in zip((doc or {}).get("author_key") or [], (doc or {}).get("author_name") or []):
        names[_author_key({"key": key})] = name
    out, seen = [], set()
    for item in (work or {}).get("authors") or []:
        key = _author_key(item)
        if key and key not in seen:
            seen.add(key)
            out.append(Author(key, names.get(key)))
    return out


_ROLE_PATTERNS = (
    ("introduction", re.compile(r"(?:introduction|foreword|preface|afterword|commentary|notes)\s+by\s+(.+)", re.IGNORECASE)),
    ("translator", re.compile(r"translat(?:ed|ion)\s+(?:from [^;]*? )?by\s+(.+)", re.IGNORECASE)),
    ("illustrator", re.compile(r"illustrat(?:ed|ions)\s+by\s+(.+)", re.IGNORECASE)),
    ("narrator", re.compile(r"(?:read|narrated|performed)\s+by\s+(.+)", re.IGNORECASE)),
    ("editor", re.compile(r"edited\s+by\s+(.+)", re.IGNORECASE)),
)
_CONTRIBUTION = re.compile(r"^(.*?)\s*\((editor|translator|illustrator|narrator|introduction|foreword|reader)\)\s*$", re.IGNORECASE)


def contributors(editions: list | None) -> dict[str, str]:
    """People the editions credit as something other than author, from `by_statement` ("... ; with an introduction by X") and
    `contributions` ("X (Editor)"): {name: role}. The first role seen for a name wins."""
    found: dict[str, str] = {}
    for edition in editions or []:
        for part in re.split(r"\s*;\s*", str(edition.get("by_statement") or "")):
            for role, pattern in _ROLE_PATTERNS:
                match = pattern.search(part)
                if match:
                    name = " ".join(match.group(1).split()).strip(" .,")
                    if name:
                        found.setdefault(name, role)
                    break
        for item in edition.get("contributions") or []:
            match = _CONTRIBUTION.match(str(item))
            if match:
                role = match.group(2).lower()
                found.setdefault(match.group(1).strip(), {"reader": "narrator", "foreword": "introduction"}.get(role, role))
    return found


def author_links(work: dict | None, editions: list | None, doc: dict | None, linked: list[dict]) -> AuthorVerdict:
    """Sort the authors a book is linked to ({"key", "name"}) into keep and drop. The work's authors are kept. Someone the editions
    credit as introduction writer, translator, illustrator or narrator (and who is not on the work) is dropped with that role.
    Anyone else is kept and the book goes to review. A book never ends with no author."""
    real = real_authors(work, editions, doc)
    real_keys = {a.key for a in real}
    real_names = [a.name for a in real if a.name]
    roles = contributors(editions)
    verdict = AuthorVerdict()
    for link in linked:
        name = link.get("name") or ""
        if (link.get("key") and link["key"] in real_keys) or any(cleaner.same_person(name, other) or cleaner.same_person(other, name) for other in real_names):
            verdict.keep.append(link)
            continue
        role = next((r for who, r in roles.items() if cleaner.same_person(name, who) or cleaner.same_person(who, name)), None)
        if role:
            verdict.drop.append((link, role))
        else:
            verdict.keep.append(link)
            verdict.review = True
    if not verdict.keep:                      # everything would go: change nothing
        verdict.keep = [link for link, _ in verdict.drop]
        verdict.drop, verdict.review = [], True
    elif not real:
        verdict.review = verdict.review or bool(verdict.drop)
    return verdict


CREDIT_MIN = 3                  # English editions that name their authors, before their silence about someone means anything
CREDIT_LEAD = 0.5               # ... and the leading author must be named on at least this share of them (else the credits are patchy)
_PICTURES = re.compile(r"comic|graphic novel|picture book|pictorial|illustrat|juvenile|children|cartoon|manga|board book", re.IGNORECASE)


def _named_as_author(name: str, key: str, editions: list, contributions: bool = True) -> bool:
    """Signs of a real co-author that the author field of the English editions left out: the title-page statement or the contributions name
    them, or translations into two languages credit them (a translator works in one)."""
    tokens = set(cleaner.name_tokens(name))
    languages = {str(lang.get("key")) for e in editions if any(_author_key(a) == key for a in e.get("authors") or [])
                 for lang in e.get("languages") or [] if isinstance(lang, dict)}
    if len(languages) >= 2:
        return True
    for edition in editions:
        said = [edition.get("by_statement"), edition.get("subtitle"), *((edition.get("contributions") or []) if contributions else [])]
        if tokens and any(tokens <= set(cleaner.name_tokens(x)) for x in said if isinstance(x, str)):
            return True
    return False


def uncredited_authors(editions: list | None, doc: dict | None, linked: list[dict]) -> AuthorVerdict:
    """Sort a book's linked authors by who its English editions credit. Open Library's work record lists translators beside the author
    (Normal People: Sally Rooney, Katia Benovich), but only the translated editions name them. Dropped: someone no English edition names
    and a translation does, or whom the editions credit in another role. Someone no edition names at all stays, for review: Andrew Grant
    really wrote No Plan B with Lee Child. A co-author is named on English editions; a picture book's illustrator, or the author's name in another script, stays."""
    verdict = AuthorVerdict(keep=list(linked))
    credits = [(_is_english(e), {_author_key(a) for a in e["authors"]}) for e in editions or [] if e.get("authors")]
    english = [keys for is_eng, keys in credits if is_eng]
    if len(linked) < 2:
        return verdict
    if len(english) < CREDIT_MIN:
        verdict.review = True
        return verdict
    count = {id(link): sum(link.get("key") in keys for keys in english) for link in linked}
    lead = max(linked, key=lambda link: count[id(link)])
    share = count[id(lead)] / len(english)
    if share < CREDIT_LEAD:
        verdict.review = True
        return verdict
    lead_name, roles = lead.get("name") or "", contributors(editions)
    latin = lambda name: any(c.isascii() and c.isalpha() for c in name)
    subjects = " | ".join(x for x in (doc or {}).get("subject") or [] if isinstance(x, str))
    comics = bool(re.search(r"comic|graphic novel|manga", subjects, re.IGNORECASE))
    pictures = bool(_PICTURES.search(subjects))
    first = next((_author_key({"key": k}) for k in (doc or {}).get("author_key") or []), None)    # the work's first-listed author always stays
    keep = []
    for link in linked:
        name = link.get("name") or ""
        if link is lead or count[id(link)] or not link.get("key") or link["key"] == first:
            keep.append(link)
            continue
        if cleaner.same_person(name, lead_name) or cleaner.same_person(lead_name, name) or (latin(name) and not latin(lead_name)):
            keep.append(link)                                       # one person under two records: the author merge's business
            verdict.review = True
            continue
        role = next((r for who, r in roles.items() if cleaner.same_person(name, who) or cleaner.same_person(who, name)), None)
        translated = any(link["key"] in keys for is_eng, keys in credits if not is_eng)
        if role in (None, "narrator") and _named_as_author(name, link["key"], editions or [], contributions=role is None):
            keep.append(link)                                       # Bruce Sterling on The Difference Engine: patchy author fields, not a translator
            verdict.review = True
            continue
        if role == "illustrator" and pictures:
            keep.append(link)
        elif translated and not role and comics:                    # a comic's artist is a co-author, and often badly credited
            keep.append(link)
            verdict.review = True
        elif role:
            verdict.drop.append((link, role))
        elif translated:
            verdict.drop.append((link, "translation_only"))
        else:
            keep.append(link)
            verdict.review = True
    verdict.keep = keep
    return verdict


# --- non-books --------------------------------------------------------------------------------------------------------------

def is_non_book(title: str | None, authors: list[str] | None = None, subjects: list[str] | None = None) -> str | None:
    """The reason a record is not a book (conference, box_set, omnibus, toy_book, study_aid), else None."""
    title = " ".join((title or "").split())
    for author in authors or []:
        if any(token in _CONFERENCE_WORDS for token in cleaner._whole_tokens(author)):
            return "conference"
    if _PROCEEDINGS.search(title):
        return "conference"
    if _BOX.search(title):
        return "box_set"
    if _OMNIBUS.search(title):
        return "omnibus"
    if _TOY.search(title):
        return "toy_book"
    if _STUDY.search(title):
        return "study_aid"
    return None


# --- foreign duplicates and covers --------------------------------------------------------------------------------------------

def foreign_duplicate_of(candidate: dict, held: list[dict]) -> dict | None:
    """The held English work a non-English record duplicates, or None. A record counts only when its languages are known and none is
    English; the held work must share an author key and either an ISBN or the same first year. Titles are never compared: a German
    title and its English one share nothing but the rest of the evidence."""
    languages = [str(lang) for lang in candidate.get("languages") or []]
    if not languages or "eng" in languages:
        return None
    authors, isbns, year = set(candidate.get("author_keys") or []), set(candidate.get("isbns") or []), candidate.get("year")
    for item in held:
        if item.get("language") != "eng" or not authors & set(item.get("author_keys") or []):
            continue
        if isbns & set(item.get("isbns") or []) or (year and year == item.get("year")):
            return item
    return None


def best_cover(work: dict | None, editions: list | None, doc: dict | None) -> int | None:
    """An Open Library cover id from an English edition, the search document's when it is one of them; never another language's."""
    english = [c for e in editions or [] if _is_english(e) for c in e.get("covers") or [] if isinstance(c, int) and c > 0]
    if not english:
        return None
    wanted = _int((doc or {}).get("cover_i"))
    return wanted if wanted in english else english[0]


# --- titles and retellings ----------------------------------------------------------------------------------------------------

_FOREIGN_WORDS = frozenset("los las el la le les die der das drei tres des du un une et y und di il lo gli dos em os do van het een "
                           "von zu mit sur sous au aux".split())
_EDITION_NOISE = re.compile(r"\([^)]*\)|\[[^\]]*\]|\s*[:;-]\s*(large print|illustrated|annotated|unabridged|abridged|complete).*$", re.IGNORECASE)
_RETELLING_WORDS = re.compile(r"retold|retelling|adapted|adaptation|abridged|juvenile|children's|young readers|easy reader|graded reader",
                              re.IGNORECASE)
RETELLING_MAX_PAGES = 150       # a same-title book this short by another author is a retelling (with a children's or retelling subject)
RETELLING_SHARE = 0.35          # ... or this share of the famous work's length, whatever the subjects say


_ARTICLE = re.compile(r"(the|a|an)\s", re.IGNORECASE)


def _article_free(title: str) -> str:
    words = cleaner.name_tokens(re.sub(r",\s*(the|a|an)\s*$", "", title or "", flags=re.IGNORECASE))
    return " ".join(words[1:] if words and words[0] in ("the", "a", "an") else words)


def english_title(work: dict | None, editions: list | None, doc: dict | None) -> str | None:
    """The title the work goes by in English: the commonest title (edition noise and casing folded) among the editions Open Library marks
    English, ignoring titles that are plainly another language. None unless at least two English editions agree (uncertain means
    unchanged). Les trois Mousquetaires -> The Three Musketeers."""
    groups: dict[str, list[str]] = {}
    for edition in editions or []:
        title = " ".join(str(edition.get("title") or "").split())
        if not _is_english(edition) or not title:
            continue
        clean_title = _EDITION_NOISE.sub("", title).strip(" ,;:")
        words = cleaner.name_tokens(clean_title)
        if not words or any(w in _FOREIGN_WORDS for w in words) or not all(c.isascii() for c in clean_title):
            continue
        groups.setdefault(_article_free(clean_title), []).append(clean_title)
    if not groups:
        return None
    key, titles = max(groups.items(), key=lambda item: (len(item[1]), -len(item[0])))
    if len(titles) < 2:
        return None
    # "Count of Monte Cristo" 11 times and "The Count of Monte Cristo" twice are one title: the full form is the real one.
    whole = [t for t in titles if _ARTICLE.match(t)]
    if len(whole) >= 2:
        titles = whole
    shown = max(set(titles), key=lambda t: (titles.count(t), t != t.upper(), t))
    return re.sub(r"^(.*),\s*(The|A|An)$", r"\2 \1", shown)


TITLE_USED = 3                  # this many English editions with our title ...
TITLE_USED_SHARE = 0.15         # ... or this share of the leading title's count, and ours is a title the book really goes by
TITLE_MIN = 3                   # fewer English editions than this under the leading title are too thin to rename a book on
ARTICLE_SHARE = 0.3             # "The" is added to our title when this share of the editions print it, or Open Library's own title has it
_IN_LANGUAGE = re.compile(r"\s+in\s+[A-Z][a-z]+(\s*\([^)]*\))?\s*$")            # "The Fault in Our Stars in Vietnamese (Khi loi ...)"
_SMALL_WORDS = frozenset("a an and as at but by for from in into nor of on or per the to upon via vs with de du la van von".split())


_PLAIN_ENGLISH = frozenset("the of and to how book for with my is you your".split())


def title_case(title: str) -> str:
    """Library-style lower case ("The brothers Karamazov") as a book cover prints it. Only first letters are raised, never lowered."""
    words = title.split(" ")
    return " ".join(w if not w[:1].islower() or (0 < i < len(words) - 1 and w.strip(",;:").lower() in _SMALL_WORDS and not words[i - 1].endswith(":"))
                    else w[0].upper() + w[1:] for i, w in enumerate(words))


# What a shop, a printer or a library adds to a title, never part of the name.
_PACKAGING = [re.compile(p, re.IGNORECASE) for p in (
    r"\s*[-,]?\s*\d+[- ]copy\b.*(?:display|dump|dumpbin|pack|floor|counter).*$", r"\s+sneak peek$", r"\s*[-(]\s*signed(?:\s*/.*)?\)?(?:\s*copy)?$",
    r"\s+cloth signed$", r"\s*\((?:arc|b format|exclusive only)\)\s*", r"\s*-?\s*special launch edition$", r"\s+\w+ haven signature edition$",
    r"\s*\[(?:paperback|hardcover|spiral-bound)\].*$", r"\s*\[movie tie-in\]$", r"\s*\((?:unabridged|abridged) audio[^)]*\)$", r"\s*:?\s*kindle ebook edition$",
    r"\s*\((?:steeple hill|harlequin|silhouette)\b[^)]*\)$", r"\s*\[\d+ (?:stories|tales|plays|poems|novels|works)\b[^\]]*\]$", r"^\(tm\)\s*",
    r"\s*:\s*trim size\b.*$", r"\s*:\s*a novel$")]


def tidy_title(title: str | None) -> str:
    """The title without packaging and library notes ("9-Copy Floor Display", "[12 stories]"), with single spaces and no space before a
    colon. A title that would be left with nothing but "Works" or "Stories" stays as it is."""
    plain = " ".join((title or "").split())
    for pattern in _PACKAGING:
        plain = pattern.sub("", plain).strip()
    plain = re.sub(r"^(the) the\b", r"\1", re.sub(r"\s+:\s+", ": ", plain), flags=re.IGNORECASE)
    words = cleaner.name_tokens(plain)
    return plain if words and words not in (["works"], ["stories"], ["short", "stories"]) else " ".join((title or "").split())


_SERIES_NUMBER = re.compile(r"#\s*\d|\b(?:book|volume|vol\.?|part)\s+\d+\W*$", re.IGNORECASE)


def title_correction(ours: str | None, editions: list | None, work_title: str | None = None) -> tuple[str | None, str]:
    """(the title a held book should carry, why), or (None, why it stays). Ours stays when English editions really use it, when it is the
    leading title with or without a subtitle, and whenever the editions do not agree on one (uncertain means unchanged).
    `work_title`: Open Library's own title for the work, which settles a missing "The"."""
    ours = " ".join((ours or "").split())
    leading = " ".join((english_title(None, editions, None) or "").split())
    leading = re.sub(r"(?<=[^\W\d_]{4})\.$", "", leading)                         # a library's full stop, not "Dr." or "..."
    if not leading:
        return None, "no_english_title"
    if _SERIES_NUMBER.search(leading):
        return None, "series_number"                                            # "Gilded Ones #2" for The Merciless Ones
    if ours.count(" / ") > 1:
        return None, "omnibus"
    titles = [_EDITION_NOISE.sub("", " ".join(str(e.get("title") or "").split())).strip(" ,;:.") for e in editions or [] if _is_english(e)]
    used = Counter(map(_article_free, titles))
    lead_key, our_key = _article_free(leading), _article_free(_EDITION_NOISE.sub("", ours))
    if our_key.replace(" ", "") == lead_key.replace(" ", ""):                   # "Case-Book" and "Casebook" are one title
        if not _ARTICLE.match(leading) or _ARTICLE.match(ours) or re.search(r"\b(the|a|an)\s*$", ours, re.IGNORECASE):
            return None, "agrees"
        share = sum(bool(_ARTICLE.match(t)) for t in titles if _article_free(t) == lead_key) / max(1, used[lead_key])
        known = _article_free(work_title or "") == lead_key and bool(_ARTICLE.match(work_title or ""))
        if known or (share >= ARTICLE_SHARE and " " in lead_key):               # "The Physics", "The Utopia": not for a one-word title
            return title_case(leading), "missing_article"
        return None, "agrees"
    if used[lead_key] < TITLE_MIN:
        return None, "thin_evidence"
    if _article_free(_IN_LANGUAGE.sub("", ours)) == lead_key:
        return title_case(leading), "translation_label"
    if (our_key + " ").startswith(lead_key + " ") or (lead_key + " ").startswith(our_key + " ") and our_key:
        return None, "subtitle"
    if used[our_key] >= TITLE_USED or used[our_key] >= max(2, TITLE_USED_SHARE * used[lead_key]):
        return None, "also_used"
    if our_key and sum(f" {our_key} " in f" {_article_free(t)} " for t in titles) >= 2:
        return None, "also_used"                                                # "Batman: The Dark Knight Returns" holds our title
    if " " not in lead_key and _article_free(work_title or "") != lead_key and _PLAIN_ENGLISH & set(cleaner.name_tokens(ours)):
        return None, "one_word_title"                                           # "Trump" for How to Get Rich: the brand, not the book
    if ours.startswith("The ") and not _ARTICLE.match(leading) and our_key.split()[:1] == lead_key.split()[:1]:
        leading = f"The {leading}"
    return title_case(leading), "english_editions"


def is_retelling(candidate: dict, famous: list[dict]) -> dict | None:
    """The famous work a record only retells, or None. Same title as a famous work, a different author, and either a short or
    children's length with a retelling subject (retold, adapted, abridged, juvenile) or well under the famous work's length.
    candidate: {title, authors, pages, subjects}; famous: [{title, authors, pages}]."""
    key = _article_free(candidate.get("title") or "")
    pages, subjects = candidate.get("pages"), " | ".join(s for s in candidate.get("subjects") or [] if isinstance(s, str))
    for work in famous:
        if _article_free(work.get("title") or "") != key or not key:
            continue
        if any(cleaner.same_person(a, b) or cleaner.same_person(b, a) for a in candidate.get("authors") or [] for b in work.get("authors") or []):
            continue
        short = bool(pages) and pages <= RETELLING_MAX_PAGES and bool(_RETELLING_WORDS.search(subjects))
        small = bool(pages) and bool(work.get("pages")) and pages <= work["pages"] * RETELLING_SHARE
        if short or small:
            return work
    return None


KNOCK_OFF_PAGES = 130           # a summary sold under the book's own name is this short at most ...
KNOCK_OFF_SHARE = 0.5           # ... and at most this share of the real book's length
KNOCK_OFF_YEARS = 10            # it follows the real book's success, not a namesake from another generation
KNOCK_OFF_HIT = 8.0             # and the real book is a hit
KNOCK_OFF_FAME = 3.0            # the real book scores this much more (`popularity_score` is a log scale: about 20 times the readers)


def is_knock_off(candidate: dict, same_title: list[dict]) -> dict | None:
    """The famous nonfiction book a short summary is sold under the name of ("Atomic Habits" by someone else, 90 pages), or None.
    Each: {title, authors, pages, year, popularity, fiction}. A story is never judged here (see `is_retelling`)."""
    pages, year = candidate.get("pages"), candidate.get("year")
    if not pages or pages > KNOCK_OFF_PAGES or not year or candidate.get("fiction"):
        return None
    if len(_article_free(candidate.get("title") or "").split()) < 2:
        return None                                 # "Music", "Castle", "Islam": plain titles that many real books share
    for work in sorted(same_title, key=lambda w: -(w.get("popularity") or 0)):
        if work.get("fiction") or not work.get("pages") or not work.get("year") or not 0 <= year - work["year"] <= KNOCK_OFF_YEARS:
            continue
        if (work.get("popularity") or 0) < KNOCK_OFF_HIT:
            continue
        if _article_free(work.get("title") or "") != _article_free(candidate.get("title") or ""):
            continue
        if any(cleaner.same_person(a, b) or cleaner.same_person(b, a) for a in candidate.get("authors") or [] for b in work.get("authors") or []):
            continue
        if pages <= work["pages"] * KNOCK_OFF_SHARE and (work.get("popularity") or 0) >= KNOCK_OFF_FAME + (candidate.get("popularity") or 0):
            return work
    return None
