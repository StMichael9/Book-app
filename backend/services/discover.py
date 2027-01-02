"""Personal Discover shelves and the "For you" row: one set of candidates, one score, one cache.

A reader's taste (services/taste.py) names a few top tags and authors. A small, popularity-ordered slice is then taken for each of them
from the catalogue index in memory (services/pick_index.py), and the rest happens in Python: every candidate is scored, the best go on
the shelves in a fixed order, and a book appears on one shelf only. Responses are cached per reader and taste version.

Score = sum of the weights of the reader's top tags the book has + 2 for a favourite author + 0.6 x log-popularity (0..1) + a jitter in
[0, 0.3) that is seeded by (reader, UTC date, book): the order is steady within a day and moves the next day.
"""
from __future__ import annotations

import datetime
import hashlib
import logging
import math
import threading
import time
from collections import Counter, deque
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from data.taxonomy import GENRE_KEYS, genre_label
from models import Author, Book
from schemas import BookCardSchema
from services import catalogue_cache, pick_index, taste as taste_service
from services.for_you import ForYouAuthor, ForYouBook, ForYouItem, ForYouReason, ForYouResult
from services.search import MIX_MODERN_PER_CLASSIC, MODERN_YEARS, interleave

log = logging.getLogger("bookvane.picks")

PER_PART = 60              # candidates read per part of the statement
TAG_PART = 100             # ... and per top tag: the genres are what a row runs short of first
SHELF_SIZE = 12
CAP_LIKE = 3               # at most this many For you items share the one "because you liked" book
CAP_REF = 4                # ... and this many share any other single reason (one genre, one author)
TOP_GENRES = 5
POPULAR_POOL = 2000        # the genre tab row counts tags over this many of the most popular books
FOR_YOU_FIRST = 6          # books the For you shelf claims before the specific shelves choose
MIN_SHELF = 1              # a shelf with fewer books than this is dropped
RECENT_YEARS = 3
CLASSIC_AGE = 50
SHORT_PAGES = (60, 220)
RESPONSE_TTL = 30 * 60
GUEST_TTL = 5 * 60
GUEST_KEPT = 7 * 24 * 3600
GUEST_KEY = ("discover", "guest")
SPARE = 10


def today() -> datetime.date:
    """The UTC date the jitter and the cache keys use (a function so a test can move the day)."""
    return datetime.datetime.now(datetime.timezone.utc).date()


def hot_floor(db: Session):
    """The popularity an older book needs to be shown (the 300th most popular older book)."""
    return pick_index.current(db).floor


@dataclass
class Candidate:
    id: int
    year: int | None
    pages: int | None
    popularity: float
    authors: list[dict]                 # {"id", "name"}; only the reader's favourite authors have their name filled in
    tag_ids: set[int]
    sources: set[str] = field(default_factory=set)
    score: float = 0.0
    assigned: tuple | None = None       # (kind, ref) the balanced row gave this book as its reason

    @property
    def author_ids(self) -> set[int]:
        return {a["id"] for a in self.authors}


# --- the candidates ---------------------------------------------------------------------------------------------------------

def read_candidates(db: Session, taste: taste_service.Taste, user_id, *, personal: bool, floor, year: int) -> list[Candidate]:
    """Every part is `eligible books that satisfy a condition, most popular first, at most PER_PART`. Parts: one per top tag, the
    reader's authors, books that share two genre or theme tags with the last finished book (or one genre and an author), recent and
    short books in the top tags, and a global popular pool (the floor under everything). All of it is read from the index in memory
    (services/pick_index.py); the titles and covers are looked up later, only for the books that are shown."""
    index = pick_index.current(db)
    years, popularity, pages, tags, authors = index.years, index.popularity, index.pages, index.tags, index.authors
    left_out = taste.exclude if user_id is not None else ()
    top = frozenset(tag_id for tag_id, _ in taste.top_tags) if personal else frozenset()
    found: dict[int, Candidate] = {}

    def part(source: str, positions, where=None, limit: int = PER_PART) -> None:
        """The most popular `limit * 3 // 2` books that pass, then the ones among them that are no summary and no poorer copy."""
        room, taken = limit * 3 // 2, 0
        for i in positions:
            if floor is not None and years[i] < year - MODERN_YEARS and popularity[i] < floor:
                continue
            if index.ids[i] in left_out or (where is not None and not where(i)):
                continue
            room -= 1
            if index.shown[i]:
                item = found.get(i)
                if item is None:
                    item = found[i] = Candidate(id=index.ids[i], year=None if years[i] < 0 else years[i], pages=None if pages[i] < 0 else pages[i],
                                                popularity=max(popularity[i], 0), authors=[{"id": a, "name": ""} for a in authors[i]],
                                                tag_ids=set(top.intersection(tags[i])))
                item.sources.add(source)
                taken += 1
            if room == 0 or taken == limit:
                return

    everything = range(len(index))
    recent = lambda i: years[i] >= year - RECENT_YEARS
    short = lambda i: SHORT_PAGES[0] <= pages[i] <= SHORT_PAGES[1]
    if personal:
        for tag_id, _ in taste.top_tags:
            part("tag", index.by_tag.get(tag_id, ()), limit=TAG_PART)
        if taste.top_authors:
            part("author", sorted({i for a, _ in taste.top_authors for i in index.by_author.get(a, ())}))
        if taste.last_finished is not None and (taste.finished_tags or taste.finished_authors):
            # A "like" must share two genre or theme tags with the finished book, or one genre and an author; anything less is not
            # "because you liked it" and falls back to its own genre reason.
            finished, genres, people = frozenset(taste.finished_tags), frozenset(taste.finished_genres), frozenset(taste.finished_authors)
            part("like", everything, lambda i: index.ids[i] != taste.last_finished and (
                len(finished.intersection(tags[i])) >= 2 or (not people.isdisjoint(authors[i]) and not genres.isdisjoint(tags[i]))))
        if top:
            part("recent", everything, lambda i: recent(i) and not top.isdisjoint(tags[i]))
            part("short", everything, lambda i: short(i) and not top.isdisjoint(tags[i]))
        part("popular", everything)
    else:
        part("popular", everything)
        part("recent", everything, recent)
        part("short", everything, short)
        part("classic", everything, lambda i: 0 <= years[i] <= year - CLASSIC_AGE)
    if taste.top_authors and personal:                     # the only names a reason or a shelf heading uses
        names = dict(db.execute(select(Author.id, Author.name).where(Author.id.in_([a for a, _ in taste.top_authors]))).all())
        for item in found.values():
            for author in item.authors:
                author["name"] = names.get(author["id"], "")
    return list(found.values())


# --- score and reasons -----------------------------------------------------------------------------------------------------

def _jitter(user_id, day: datetime.date, book_id: int) -> float:
    digest = hashlib.blake2b(f"{user_id}|{day.isoformat()}|{book_id}".encode(), digest_size=8).digest()
    return int.from_bytes(digest, "big") / 2**64 * 0.3


def score(candidates: list[Candidate], taste: taste_service.Taste, user_id, day: datetime.date) -> list[Candidate]:
    """Fills `score` and returns the candidates best first (ties: lower id)."""
    weights = dict(taste.top_tags)
    liked_authors = {a for a, _ in taste.top_authors}
    top = max((c.popularity for c in candidates), default=0)
    scale = math.log1p(top) or 1.0
    for c in candidates:
        c.score = (sum(weights.get(t, 0.0) for t in c.tag_ids) + (2.0 if c.author_ids & liked_authors else 0.0)
                   + 0.6 * math.log1p(c.popularity) / scale + _jitter(user_id, day, c.id))
    return sorted(candidates, key=lambda c: (-c.score, c.id))


def reason_options(c: Candidate, taste: taste_service.Taste) -> list[tuple[str, int]]:
    """Every reason a book could carry, best first: a favourite author, the liked book, then each top tag it has (heaviest first)."""
    options: list[tuple[str, int]] = []
    liked = {a for a, _ in taste.top_authors}
    match = next((a for a in c.authors if a["id"] in liked), None)
    if match:
        options.append(("author", match["id"]))
    if "like" in c.sources and taste.last_finished is not None:
        options.append(("like", taste.last_finished))
    weights = dict(taste.top_tags)
    options += [("genre", t) for t in sorted((t for t in c.tag_ids if t in taste.tag_info), key=lambda t: (-weights.get(t, 0), t))]
    return options


def reason_from(c: Candidate, taste: taste_service.Taste, kind: str, ref: int | None) -> tuple[dict, int | None]:
    """(the reason object, the tag id it names or None) for one of `reason_options`. Data only, never wording."""
    if kind == "genre" and ref in taste.tag_info:
        name = taste.tag_info[ref][0]
        return {"kind": "genre", "ref": {"key": name.casefold(), "label": genre_label(name) or name}}, ref
    if kind == "author":
        match = next((a for a in c.authors if a["id"] == ref), None)
        if match:
            return {"kind": "author", "ref": {"id": match["id"], "name": match["name"]}}, None
    if kind == "like" and taste.last_finished is not None:
        return {"kind": "like", "ref": {"id": taste.last_finished, "title": taste.last_finished_title or ""}}, None
    return {"kind": "popular"}, None


def reason_for(c: Candidate, taste: taste_service.Taste, prefer: tuple | None = None) -> tuple[dict, int | None]:
    """The reason a book shows: the one a shelf asks for (`prefer`), else the one the balanced row gave it, else its best."""
    if prefer and prefer[0] in ("genre", "author", "like"):
        return reason_from(c, taste, prefer[0], prefer[1] if len(prefer) > 1 else None)
    if c.assigned is not None:
        return reason_from(c, taste, *c.assigned)
    options = reason_options(c, taste)
    return reason_from(c, taste, *options[0]) if options else ({"kind": "popular"}, None)


# --- a balanced row ---------------------------------------------------------------------------------------------------------

def balanced_order(lean: list[Candidate], taste: taste_service.Taste, n: int) -> list[Candidate]:
    """The row's order, and the reason each book carries (`Candidate.assigned`).
    The reason kinds (genre, author, like) take turns, best head first, so a row never reads as one reason. At most CAP_LIKE books carry
    the one liked book and CAP_REF any other single genre or author: a book over its first cap takes its next reason (a liked book
    that is also in a top genre counts toward that genre). Only a book with no reason left under a cap is overflow: it follows in its
    old order, and takes the best reason that is not "liked" when it has one."""
    position = {c.id: i for i, c in enumerate(lean)}
    options = {c.id: reason_options(c, taste) for c in lean}
    queues: dict[str, deque] = {}
    for c in lean:
        queues.setdefault(options[c.id][0][0] if options[c.id] else "popular", deque()).append(c)
    counts: Counter = Counter()
    chosen: list[Candidate] = []
    skipped: list[Candidate] = []
    while len(chosen) < n and any(queues.values()):
        for kind in sorted((k for k, q in queues.items() if q), key=lambda k: position[queues[k][0].id]):
            queue = queues[kind]
            while queue:
                c = queue.popleft()
                if not options[c.id]:
                    c.assigned = ("popular", None)
                    chosen.append(c)
                    break
                free = next(((k, r) for k, r in options[c.id] if counts[(k, r)] < (CAP_LIKE if k == "like" else CAP_REF)), None)
                if free is None:
                    skipped.append(c)
                    continue
                counts[free] += 1
                c.assigned = free
                chosen.append(c)
                break
            if len(chosen) >= n:
                break
    rest = sorted(skipped + [c for q in queues.values() for c in q], key=lambda c: position[c.id])
    for c in rest:
        found = options[c.id]
        c.assigned = next((o for o in found if o[0] != "like"), found[0] if found else ("popular", None))
    return chosen + rest


# --- the For you row -------------------------------------------------------------------------------------------------------

def _lean(ranked: list[Candidate], year: int) -> list[Candidate]:
    """Five modern books for every older one, each side in score order."""
    modern = [c for c in ranked if c.year is not None and c.year >= year - MODERN_YEARS]
    older = [c for c in ranked if not (c.year is not None and c.year >= year - MODERN_YEARS)]
    return interleave(modern, older, step=MIX_MODERN_PER_CLASSIC)


def for_you_row(db: Session, user_id, limit: int = 20) -> ForYouResult:
    """`GET /me/for-you`: the same profile, candidates, score and cache as Discover (response shape unchanged)."""
    stamp = taste_service.version(db, user_id)
    day = today()
    key = ("foryou", str(user_id), stamp, limit, day.isoformat())
    cached = catalogue_cache.get(key)
    if cached is not None:
        return cached
    taste = taste_service.get_profile(db, user_id, taste_version=stamp)
    year = day.year
    found = read_candidates(db, taste, user_id, personal=taste.has_signal, floor=hot_floor(db), year=year)
    if taste.has_signal:
        primary = [c for c in found if c.sources - {"popular"}]
        filler = [c for c in found if c.sources == {"popular"}]
    else:                                                  # a reader we know nothing about gets what is popular
        primary, filler = [c for c in found if "popular" in c.sources], []
    ranked = _lean(score(primary, taste, user_id, day), year)
    ranked = balanced_order(ranked, taste, limit) if taste.has_signal else ranked
    if len(ranked) < limit:                                # too few matches: the popular pool fills the rest
        ranked += _lean(score(filler, taste, user_id, day), year)
    items = []
    chosen = ranked[:limit + SPARE]                        # a few spare: a book hidden since the index was built is skipped
    books = _books(db, [c.id for c in chosen])
    for c in chosen:
        book = books.get(c.id)
        if book is None:
            continue
        if len(items) == limit:
            break
        reason, tag_id = reason_for(c, taste)
        if reason["kind"] == "author":
            public = ForYouReason(kind="author", author=ForYouAuthor(**reason["ref"]))
        elif reason["kind"] == "genre":
            public = (ForYouReason(kind="genre", tag=reason["ref"]) if tag_id in taste.chosen else ForYouReason(kind="taste"))
        elif reason["kind"] == "like":
            public = ForYouReason(kind="taste")
        else:
            public = ForYouReason(kind="popular")
        items.append(ForYouItem(reason=public, book=ForYouBook(id=book.id, title=book.title, cover_url=book.cover_image_url,
                                                               authors=[ForYouAuthor(id=a.id, name=a.name) for a in book.authors],
                                                               published_year=book.published_year, page_count=book.page_count)))
    result = ForYouResult(items=items, has_preferences=taste.has_preferences)
    catalogue_cache.put(key, result, RESPONSE_TTL)
    return result


# --- Discover --------------------------------------------------------------------------------------------------------------

def _books(db: Session, ids: list[int], *details) -> dict[int, Book]:
    """The chosen books by id, with their authors. One that was hidden or removed since the index was built is missing."""
    if not ids:
        return {}
    books = db.execute(select(Book).where(Book.id.in_(ids), Book.is_listed.is_(True), Book.is_complete.is_(True))
                       .options(joinedload(Book.authors), *details)).unique().scalars().all()
    return {b.id: b for b in books}


def _cards(db: Session, ordered_ids: list[int]) -> dict[int, BookCardSchema]:
    books = _books(db, ordered_ids, joinedload(Book.tags), joinedload(Book.title_aliases))
    return {book_id: BookCardSchema.model_validate(book) for book_id, book in books.items()}


def _render(db: Session, shelves: list[dict], personal: bool, genres: list[dict]) -> dict:
    """Turns shelves of (candidate, reason) pairs into the response, loading all the cards in one statement."""
    cards = _cards(db, [c.id for shelf in shelves for c, _ in shelf["items"]])
    out = []
    for shelf in shelves:
        items = []
        for c, reason in shelf["items"]:
            card = cards.get(c.id)
            if card is None:
                continue
            data = card.model_dump(exclude={"reason"})
            if reason is not None:
                data["reason"] = reason
            items.append(data)
        if len(items) >= MIN_SHELF:
            entry = {"key": shelf["key"], "items": items, "query": shelf["query"]}
            if shelf.get("ref") is not None:
                entry["ref"] = shelf["ref"]
            out.append(entry)
    return {"shelves": out, "personal": personal, "genres": genres}


def popular_genres(db: Session) -> list[dict]:
    """The genres with the most POPULAR books (the tab row for guests and for readers with no signal): tags are counted only over the
    POPULAR_POOL most popular eligible books, so a huge genre of little-read books loses to a smaller, well-read one."""
    index = pick_index.current(db)
    counts = Counter(index.genres[t] for tag_ids in index.tags[:POPULAR_POOL] for t in tag_ids if t in index.genres)
    names = sorted(counts, key=lambda name: (-counts[name], name))[:TOP_GENRES]
    return [{"key": name, "label": genre_label(name) or name} for name in names]


def your_genres(db: Session, taste: taste_service.Taste | None) -> list[dict]:
    """At most five genres for the tab row: the reader's own top genres by taste weight, padded with the popular ones."""
    mine = [taste.tag_info[t][0] for t, _w in (taste.top_tags if taste is not None else []) if t in taste.tag_info
            and taste.tag_info[t][1] == "genre" and taste.tag_info[t][0] in GENRE_KEYS]
    keys = list(dict.fromkeys(mine))[:TOP_GENRES]
    out = [{"key": k, "label": genre_label(k) or k} for k in keys]
    if len(out) < TOP_GENRES:
        out += [g for g in popular_genres(db) if g["key"] not in keys][:TOP_GENRES - len(out)]
    return out


def _guest_shelves(ranked: list[Candidate], used: set[int], year: int) -> list[dict]:
    def pick(source: str, size: int = SHELF_SIZE, key=lambda c: (-c.popularity, c.id)):
        chosen = [c for c in sorted((c for c in ranked if source in c.sources), key=key) if c.id not in used][:size]
        used.update(c.id for c in chosen)
        return chosen
    popular = pick("popular")
    rows = [("widely_read", popular, {"sort": "popular"}),
            ("recent", pick("recent"), {"year_from": year - RECENT_YEARS, "sort": "newest"}),
            ("short", pick("short"), {"min_pages": SHORT_PAGES[0], "max_pages": SHORT_PAGES[1]}),
            ("classics", pick("classic"), {"year_to": year - CLASSIC_AGE, "sort": "popular"})]
    return [{"key": key, "items": [(c, None) for c in chosen], "query": query} for key, chosen, query in rows]


def guest_response(db: Session) -> dict:
    year = today().year
    found = read_candidates(db, taste_service.Taste(), None, personal=False, floor=hot_floor(db), year=year)
    response = _render(db, _guest_shelves(found, set(), year), personal=False, genres=popular_genres(db))
    catalogue_cache.put(GUEST_KEY, (time.monotonic(), response), GUEST_KEPT)
    return response


_guest_refresh = threading.Lock()


def _refresh_guest_response() -> None:
    """Makes the guests' answer again in the background, one at a time. A failure leaves the old one in use."""
    def work():
        from database import SessionLocal
        try:
            with SessionLocal() as session:
                guest_response(session)
        except Exception as error:  # noqa: BLE001
            log.warning("guest shelves not refreshed: %s", type(error).__name__)
        finally:
            _guest_refresh.release()
    if _guest_refresh.acquire(blocking=False):
        threading.Thread(target=work, name="guest-shelves", daemon=True).start()


def discover(db: Session, user_id) -> tuple[dict, bool]:
    """`GET /discover`: (the response, shareable). Guests share one response, made again in the
    background once it is GUEST_TTL old; a reader's is cached by taste."""
    day = today()
    year = day.year
    if user_id is None:
        kept = catalogue_cache.get(GUEST_KEY)
        if kept is None:
            return guest_response(db), True
        made, response = kept
        if time.monotonic() - made > GUEST_TTL:            # a guest never waits for a new one, or for the database to wake
            _refresh_guest_response()
        return response, True
    stamp = taste_service.version(db, user_id)
    key = ("discover", str(user_id), stamp, day.isoformat())
    cached = catalogue_cache.get(key)
    if cached is not None:
        return cached, False
    taste = taste_service.get_profile(db, user_id, taste_version=stamp)
    found = read_candidates(db, taste, user_id, personal=taste.has_signal, floor=hot_floor(db), year=year)
    used: set[int] = set()
    if not taste.has_signal:
        # Someone we know nothing about: the popular books first, then the same shelves a guest sees.
        popular = sorted((c for c in found if "popular" in c.sources), key=lambda c: (-c.popularity, c.id))[:SHELF_SIZE]
        used.update(c.id for c in popular)
        shelves = [{"key": "for_you", "items": [(c, {"kind": "popular"}) for c in popular], "query": {"sort": "popular"}}]
        shelves += _guest_shelves(found, used, year)
        response = _render(db, shelves, personal=False, genres=popular_genres(db))
    else:
        response = _render(db, _personal_shelves(found, taste, user_id, day, used), personal=True, genres=your_genres(db, taste))
    catalogue_cache.put(key, response, RESPONSE_TTL)
    return response, False


def _personal_shelves(found: list[Candidate], taste: taste_service.Taste, user_id, day: datetime.date, used: set[int]) -> list[dict]:
    year = day.year
    ranked = score(found, taste, user_id, day)
    mine = {"for_me": 1, "exclude_saved": True}

    def take(pool: list[Candidate], pref=None, n: int = SHELF_SIZE) -> list[tuple[Candidate, dict]]:
        chosen = [c for c in pool if c.id not in used][:n]
        used.update(c.id for c in chosen)
        return [(c, reason_for(c, taste, pref)[0]) for c in chosen]

    shelves = []
    signalled = [c for c in ranked if c.sources - {"popular"}] or ranked
    # The headline shelf keeps its best books first, so the specific shelves below cannot empty it; it is topped up afterwards.
    lead = balanced_order(_lean(signalled, year), taste, SHELF_SIZE)
    for_you = take(lead, n=FOR_YOU_FIRST)
    shelves.append({"key": "for_you", "items": for_you, "query": dict(mine)})
    if taste.last_finished is not None:
        shelves.append({"key": "because_finished", "ref": {"book": {"id": taste.last_finished, "title": taste.last_finished_title}},
                        "items": take([c for c in ranked if "like" in c.sources], ("like",)), "query": dict(mine)})
    for author_id, _w in taste.top_authors:
        pool = [c for c in ranked if author_id in c.author_ids and c.id not in used]
        if len(pool) >= MIN_SHELF:
            name = next(a["name"] for a in pool[0].authors if a["id"] == author_id)
            shelves.append({"key": "more_by", "ref": {"author": {"id": author_id, "name": name}},
                            "items": take(pool, ("author", author_id)), "query": {**mine, "author": name}})
            break
    genres = [(t, taste.tag_info[t][0]) for t, _ in taste.top_tags if t in taste.tag_info and taste.tag_info[t][1] == "genre"][:2]
    for tag_id, name in genres:
        pool = [c for c in ranked if tag_id in c.tag_ids]
        shelves.append({"key": "genre", "ref": {"tag": {"key": name.casefold(), "label": genre_label(name) or name}},
                        "items": take(pool, ("genre", tag_id)), "query": {**mine, "tag": name, "tags_match": "any"}})
    for_you += take(lead, n=SHELF_SIZE - len(for_you))
    shelves.append({"key": "recent_for_you", "items": take([c for c in ranked if "recent" in c.sources]),
                    "query": {**mine, "year_from": year - RECENT_YEARS}})
    shelves.append({"key": "short_for_you", "items": take([c for c in ranked if "short" in c.sources]),
                    "query": {**mine, "min_pages": SHORT_PAGES[0], "max_pages": SHORT_PAGES[1]}})
    popular = sorted((c for c in found if "popular" in c.sources), key=lambda c: (-c.popularity, c.id))
    shelves.append({"key": "widely_read", "items": [(c, {"kind": "popular"}) for c in popular if c.id not in used][:SHELF_SIZE],
                    "query": {"sort": "popular", "exclude_saved": True}})
    return shelves
