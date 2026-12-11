"""A reader's taste profile: what they like, what to leave out, and whether we know anything yet.

`get_profile(db, user_id)` is the one entry point every personal surface uses (Discover, For you, `/books?for_me=1`).
It costs one small statement for the version (counts and latest change times of everything that feeds it), and, only
when the version changed or the 30-minute entry expired, one statement for the profile itself. Any save, removal,
progress change or Settings change moves the version, so the next call sees it.

Weights (tag / author):
  chosen genres +3 / -          finished or loved/liked +2 / +3        reading, paused, saved +1 / +1
  onboarding taps +1 / +1       dnf or not_for_me -1 / author excluded  anything touched in the last 90 days x1.5
Only genre, mood, theme and form tags count (not audience or topic).
"""
from __future__ import annotations

from dataclasses import dataclass, field

from sqlalchemy import text
from sqlalchemy.orm import Session

from services import catalogue_cache

TOP_TAGS = 5
TOP_AUTHORS = 3
PROFILE_TTL = 30 * 60
TAG_TYPES = ("genre", "mood", "theme", "form")


@dataclass(frozen=True)
class Taste:
    top_tags: list[tuple[int, float]] = field(default_factory=list)     # (tag_id, weight), best first, at most 5
    exclude: set[int] = field(default_factory=set)                       # every book in My Books plus onboarding taps
    has_signal: bool = False                                             # false for a reader we know nothing about
    top_authors: list[tuple[int, float]] = field(default_factory=list)  # (author_id, weight), best first, at most 3
    last_finished: int | None = None                                     # book id of the latest finished book
    version: str = ""                                                    # what the profile was built from
    tag_info: dict[int, tuple[str, str]] = field(default_factory=dict)  # tag_id -> (name, type) of the top tags
    tag_sizes: dict[int, int] = field(default_factory=dict)             # tag_id -> how many books carry it (top tags)
    chosen: frozenset[int] = frozenset()                                 # tag ids the reader picked in Settings or onboarding
    has_preferences: bool = False                                        # chosen genres or onboarding taps exist
    last_finished_title: str | None = None
    finished_tags: list[int] = field(default_factory=list)      # the last finished book's genre and theme tag ids (for "like")
    finished_genres: list[int] = field(default_factory=list)    # ... its genre tag ids only
    finished_authors: list[int] = field(default_factory=list)   # ... and its author ids


_VERSION = text("""
SELECT concat_ws('|',
  (SELECT count(*) || ':' || coalesce(extract(epoch FROM max(created_at))::text, '') FROM user_preferences WHERE user_id = :u),
  (SELECT count(*) || ':' || coalesce(extract(epoch FROM max(created_at))::text, '') FROM user_taste WHERE user_id = :u),
  (SELECT count(*) || ':' || coalesce(extract(epoch FROM max(updated_at))::text, '') FROM user_books WHERE user_id = :u),
  (SELECT count(*) || ':' || coalesce(extract(epoch FROM max(ra.updated_at))::text, '')
     FROM reading_attempts ra JOIN user_books ub ON ub.id = ra.user_book_id WHERE ub.user_id = :u))
""")

_PROFILE = text("""
WITH entry AS (
  SELECT ub.book_id,
         coalesce(bool_or(ra.reaction = 'not_for_me'), false) AS nfm,
         coalesce(bool_or(ra.state = 'dnf'), false) AS dnf,
         coalesce(bool_or(ra.state = 'finished' OR ra.reaction IN ('loved', 'liked')), false) AS liked,
         greatest(ub.updated_at, max(ra.updated_at)) >= now() - interval '90 days' AS recent,
         max(ra.ended_on) FILTER (WHERE ra.state = 'finished') AS finished_on,
         max(ra.updated_at) FILTER (WHERE ra.state = 'finished') AS finished_at
    FROM user_books ub LEFT JOIN reading_attempts ra ON ra.user_book_id = ub.id
   WHERE ub.user_id = :u AND ub.book_id IS NOT NULL
   GROUP BY ub.id
), lf AS (
  SELECT book_id FROM entry WHERE finished_at IS NOT NULL ORDER BY coalesce(finished_on::timestamptz, finished_at) DESC, book_id DESC LIMIT 1
), judged AS (
  SELECT *, (liked AND NOT nfm) AS pos, (nfm OR (dnf AND NOT liked)) AS neg FROM entry
), signal AS (
  SELECT book_id, CASE WHEN pos THEN 2 WHEN neg THEN -1 ELSE 1 END AS tw,
         CASE WHEN pos THEN 3 WHEN neg THEN 0 ELSE 1 END AS aw,
         CASE WHEN recent THEN 1.5 ELSE 1 END AS boost, neg AS dropped
    FROM judged
  UNION ALL
  SELECT book_id, 1, 1, CASE WHEN created_at >= now() - interval '90 days' THEN 1.5 ELSE 1 END, false
    FROM user_taste WHERE user_id = :u
), tag_weight AS (
  SELECT bt.tag_id, sum(s.tw * s.boost) AS w
    FROM signal s JOIN book_tags bt ON bt.book_id = s.book_id JOIN tags t ON t.id = bt.tag_id
   WHERE t.type IN ('genre', 'mood', 'theme', 'form') GROUP BY bt.tag_id
  UNION ALL
  SELECT tag_id, 3 FROM user_preferences WHERE user_id = :u
), top_t AS (
  SELECT tw.tag_id, sum(tw.w) AS w, t.name, t.type::text AS type, (SELECT count(*) FROM book_tags x WHERE x.tag_id = tw.tag_id) AS size
    FROM tag_weight tw JOIN tags t ON t.id = tw.tag_id
   GROUP BY tw.tag_id, t.name, t.type HAVING sum(tw.w) > 0 ORDER BY sum(tw.w) DESC, tw.tag_id LIMIT :tags
), dropped_author AS (
  SELECT DISTINCT ba.author_id FROM signal s JOIN book_authors ba ON ba.book_id = s.book_id WHERE s.dropped
), top_a AS (
  SELECT ba.author_id, sum(s.aw * s.boost) AS w
    FROM signal s JOIN book_authors ba ON ba.book_id = s.book_id
   WHERE s.aw > 0 AND ba.author_id NOT IN (SELECT author_id FROM dropped_author)
   GROUP BY ba.author_id ORDER BY sum(s.aw * s.boost) DESC, ba.author_id LIMIT :authors
)
SELECT
  coalesce((SELECT json_agg(json_build_array(tag_id, w, name, type, size) ORDER BY w DESC, tag_id) FROM top_t), '[]'::json) AS tags,
  coalesce((SELECT json_agg(json_build_array(author_id, w) ORDER BY w DESC, author_id) FROM top_a), '[]'::json) AS authors,
  (SELECT book_id FROM lf) AS last_finished,
  coalesce((SELECT json_agg(bt.tag_id) FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
             WHERE bt.book_id = (SELECT book_id FROM lf) AND t.type IN ('genre', 'theme')), '[]'::json) AS finished_tags,
  coalesce((SELECT json_agg(bt.tag_id) FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
             WHERE bt.book_id = (SELECT book_id FROM lf) AND t.type = 'genre'), '[]'::json) AS finished_genres,
  coalesce((SELECT json_agg(author_id) FROM book_authors WHERE book_id = (SELECT book_id FROM lf)), '[]'::json) AS finished_authors,
  (SELECT b.title FROM books b WHERE b.id = (SELECT book_id FROM lf)) AS last_finished_title,
  coalesce((SELECT json_agg(tag_id) FROM user_preferences WHERE user_id = :u), '[]'::json) AS chosen,
  (EXISTS (SELECT 1 FROM user_preferences WHERE user_id = :u) OR EXISTS (SELECT 1 FROM user_taste WHERE user_id = :u)) AS has_preferences,
  coalesce((SELECT json_agg(DISTINCT book_id) FROM signal), '[]'::json) AS exclude
""")


def version(db: Session, user_id) -> str:
    """Changes whenever anything the profile is built from is saved, removed or edited (one small statement)."""
    return db.scalar(_VERSION, {"u": user_id})


def get_profile(db: Session, user_id, *, taste_version: str | None = None) -> Taste:
    """The reader's profile, cached for 30 minutes per version. A hit costs one statement; a miss two."""
    stamp = taste_version if taste_version is not None else version(db, user_id)
    key = ("taste", str(user_id), stamp)
    cached = catalogue_cache.get(key)
    if cached is not None:
        return cached
    row = db.execute(_PROFILE, {"u": user_id, "tags": TOP_TAGS, "authors": TOP_AUTHORS}).one()
    tags = [(int(t), float(w)) for t, w, _name, _type, _size in row.tags]
    authors = [(int(a), float(w)) for a, w in row.authors]
    taste = Taste(top_tags=tags, exclude={int(b) for b in row.exclude}, has_signal=bool(tags or authors),
                  top_authors=authors, last_finished=row.last_finished, version=stamp,
                  tag_info={int(t): (name, kind) for t, _w, name, kind, _size in row.tags},
                  tag_sizes={int(t): int(size) for t, _w, _name, _kind, size in row.tags}, chosen=frozenset(int(t) for t in row.chosen),
                  has_preferences=bool(row.has_preferences), last_finished_title=row.last_finished_title,
                  finished_tags=[int(t) for t in row.finished_tags], finished_genres=[int(t) for t in row.finished_genres],
                  finished_authors=[int(a) for a in row.finished_authors])
    catalogue_cache.put(key, taste, PROFILE_TTL)
    return taste
