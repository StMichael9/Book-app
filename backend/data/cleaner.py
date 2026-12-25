"""The book cleaner (T47): one set of pure rules for authors, titles and descriptions, and a 0-100 quality score.

Open Library merges many editions into one "work", and its author and description fields carry that mess (thirty "authors",
a Spanish publisher's blurb on an English book). Everything here is a pure function of the text it is given, so the same rules
serve the October merge, the gate that vets every new book, and the one-off re-clean of the books we already hold.
Nothing here reads or writes the database.
"""
from __future__ import annotations

import re
import unicodedata
from collections import Counter

MAX_AUTHORS = 3
LISTING_THRESHOLD = 60
CONSENSUS = 0.5

# Words that mark a name as a publisher, brand or account rather than a person.
PUBLISHER_WORDS = frozenset({
    "ink", "press", "books", "book", "publishing", "publishers", "publisher", "classics", "read", "reads", "reader", "library",
    "libraries", "editions", "edition", "creative", "writing", "studio", "studios", "media", "group", "company", "inc", "ltd",
    "llc", "gutenberg", "team", "www", "com", "org", "net", "pub", "house", "digital", "ebooks", "ebook", "audio", "audiobooks"})
PLACEHOLDER_NAMES = frozenset({"various", "unknown", "anonymous", "n/a", "na", "none", "et al", "others", "multiple authors"})

DERIVATIVE = re.compile(
    r"\b(box(ed)?\s?set|omnibus|anthology|collections?|collected\s+(works|stories|poems|novels|plays)|"
    r"complete\s+(works|novels|stories|poems|plays|collection|series|trilogy|set)|selected\s+(works|stories|poems|writings)|"
    r"novels\s+in\s+one|\d+\s+(books?|novels)\s+(in|set|collection|box)|trilogy(\s+(set|collection|boxed))?|bundle|"
    r"volumes?\s+\d|summary\s+of|study\s+guide|sparknotes|cliffsnotes|workbook\s+for)\b", re.IGNORECASE)
_EDITION_WORDS = re.compile(
    r"\s*[-:,–—]?\s*(?:\(\s*(?:annotated|illustrated|unabridged|abridged|deluxe|special|large\s+print|enhanced)\s*\)|"
    r"\b(?:annotated|illustrated|unabridged|abridged|deluxe|special|collector'?s|anniversary|centenary|large\s+print|enhanced|"
    r"complete\s+and\s+unabridged|new|revised|updated|classic|original|authorized)\s+edition)\s*$", re.IGNORECASE)
_OMNIBUS_TAIL = re.compile(r"\s+omnibus(\s+edition)?\s*$", re.IGNORECASE)
_TRAILING_PAREN = re.compile(r"\s*[\(\[][^)\]]*(edition|classics|library|series|book\s+\d+|#\d+|vol)[^)\]]*[\)\]]\s*$", re.IGNORECASE)
_POSSESSIVE = re.compile(r"^(?P<name>[^'’]{3,60})['’]s\s+(?P<rest>.+)$")

SELLER = re.compile(
    r"\b(e-?books?|kindle|paperback|hard\s?cover|hardback|this\s+(edition|ebook|version|volume|printing)|"
    r"this\s+book\s+is\s+a\s+reproduction|print[- ]on[- ]demand|printing|reprint(ed)?|all\s+rights\s+reserved|public\s+domain|"
    r"translat(ed|or|ion)\s+by|illustrated\s+by|foreword\s+by|introduction\s+by|with\s+an?\s+(introduction|foreword)|"
    r"includes?\s+an?\s+(introduction|foreword|biography)|isbn|buy\s+now|order\s+now|free\s+(shipping|download|sample)|"
    r"formatted\s+for|active\s+table\s+of\s+contents|table\s+of\s+contents|large\s+print|new\s+edition|first\s+published|"
    r"digital\s+edition|e-?reader|cover\s+design|typeset|proofread)\b", re.IGNORECASE)
_TRAILER = re.compile(r"\s--\s|\s*-{3,}|\[source\]|\(\[?source|\r?\n\s*----")
_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z\"“'‘(\[])")
_STOPWORDS = frozenset(
    "the of and a an to in is it that was for on with as his her he she they this by at from be are or but not had have which "
    "who their its into has were been one all when will would there what so up out if about can more than them then also".split())


# --- names ------------------------------------------------------------------------------------------------------------

def _strip_accents(value: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", value) if not unicodedata.combining(c))


def name_tokens(name: str) -> list[str]:
    return re.findall(r"[^\W_]+", _strip_accents(name).casefold())


def name_key(name: str) -> str:
    return " ".join(name_tokens(name))


def tidy_name(name: str) -> str:
    """One display form: single spaces, no trailing punctuation, proper case for ALL CAPS or all lowercase."""
    value = " ".join(unicodedata.normalize("NFKC", name or "").split()).strip(" ,;:.-_/\\")
    letters = [c for c in value if c.isalpha()]
    if letters and (all(c.isupper() for c in letters) or all(c.islower() for c in letters)):
        value = " ".join(part.capitalize() if len(part) > 1 or not part.isalpha() else part.upper() for part in value.split())
    return value


# --- author display names (N1 "Surname, Given", N2 brackets) -----------------------------------------------------------

_NAME_SUFFIXES = frozenset("jr sr ii iii iv v phd md esq dds dvm".split())
_NAME_TITLES = frozenset("baron baroness lord lady sir earl duke duchess count countess viscount mrs mr ms dr saint st pope prince "
                         "princess king queen emperor".split())
_NAME_ORGS = frozenset("institute inc ltd firm school society university press company association council committee department "
                       "foundation museum library college agency bureau corporation corp group club magazine editors staff "
                       "conference workshop symposium congress seminar meeting colloquium convegno".split())
_DEGREES = frozenset("phd md mba dr prof privdoz ms ma ba bs rn cmt lcsw msw dds jd esq".split())
_DESCRIPTORS = frozenset("""historian chef editor conflated firm spirit investigator author writer novelist poet illustrator translator
    photographer journalist professor physician physicist economist psychologist biographer playwright composer artist musician actor
    actress director producer politician columnist cartoonist critic lawyer attorney scientist engineer pseudonym pseud ed eds comp
    compiler adapter narrator reader speaker singer comedian screenwriter publisher cook baker
    fiction nonfiction children's childrens christian catholic jewish""".split())
_BRACKET = re.compile(r"\(([^()]*)\)")
_DATE_LIKE = re.compile(r"^[\s\d?.,;:/c\-\u2013\u2014a-z]*\d{3,4}[\s\d?.,;:/\-\u2013\u2014a-z]*$", re.IGNORECASE)
_NAME_TOKEN = re.compile(r"[^\W\d_][^\s,]*|\d+")
NAME_SKIPS = ("unknown_bracket", "empty_after_bracket", "suffix", "title_word", "organisation", "list_of_people",
              "given_part_length", "more_than_one_comma", "no_surname", "degree", "brackets", "unsafe_result")


def _has_word(tokens: list[str], words: frozenset[str]) -> bool:
    return any(t in words for t in tokens)


def _whole_tokens(text_: str) -> list[str]:
    """Space-separated tokens, casefolded, without surrounding punctuation: "Ltd." -> "ltd", but "Pope-Hennessy" stays one token."""
    return [t for t in (w.strip(".,;:()[]\"'").casefold() for w in text_.split()) if t]


def _degree_tokens(text_: str) -> list[str]:
    return [re.sub(r"[.\-]", "", t) for t in _whole_tokens(re.sub(r",", " ", text_))]


def _is_latin_free(text_: str) -> bool:
    letters = [c for c in text_ if c.isalpha()]
    return bool(letters) and not any(unicodedata.name(c, "").startswith("LATIN") for c in letters)


def _initials(words: list[str]) -> str:
    return "".join(w[0].casefold() for w in words if w)


def _strip_brackets(name: str) -> tuple[str, str | None]:
    """N2: (name without descriptor/expansion/date/non-Latin brackets, skip reason). A bracket nobody has classified is a skip."""
    for match in list(_BRACKET.finditer(name))[::-1]:
        inner = match.group(1).strip()
        before, after = name[:match.start()].strip(), name[match.end():].strip(" ,")
        words = re.findall(r"[^\W_]+", _strip_accents(inner).casefold())
        if not inner:
            drop = True
        elif _DATE_LIKE.match(inner) or _is_latin_free(inner):
            drop = True
        elif after:                                                       # in the middle: "H. M. (Helen Mary) Hoover"
            lead = re.findall(r"[^\W_]+", before)
            drop = bool(lead) and all(len(w) <= 2 for w in lead) and _initials(inner.split()).startswith(_initials(lead))
            if not drop and len(inner.split()) == 1 and lead and not _has_word(_whole_tokens(before + " " + after), _NAME_ORGS):
                drop = True                                               # "Alan L. (Lincoln) Ryave", "Patricia (Trish) A. Hatch"
        else:                                                             # at the end: "Michael Dobbs (historian)"
            drop = bool(words) and (all(w in _DESCRIPTORS for w in words) or inner == inner.lower())
        if not drop:
            return name, "unknown_bracket"
        name = f"{before} {after}".strip() if after else before
    value = re.sub(r"\s+([.,;])", r"\1", " ".join(name.split())).strip(" ,;")        # no space left before a . or , the bracket sat in front of
    if len(re.findall(r"[^\W\d_]", value)) < 2:
        return value, "empty_after_bracket"
    return value, None


def _given_surname(name: str) -> tuple[str, str | None]:
    """N1: "Surname, Given" -> "Given Surname" when it is plainly a person; otherwise (name, skip reason)."""
    if name.count(",") != 1:
        return name, "more_than_one_comma"
    surname, given = (part.strip() for part in name.split(","))
    if not surname or not given:
        return name, "no_surname"
    s_tokens, g_tokens = name_tokens(surname), name_tokens(given)
    whole = _whole_tokens(name)
    if _has_word(whole, _NAME_ORGS):
        return name, "organisation"            # a conference, press or firm is never reordered
    if _has_word(g_tokens, _NAME_SUFFIXES) or _has_word(s_tokens, _NAME_SUFFIXES):
        return name, "suffix"
    if _has_word(whole, _NAME_TITLES):         # whole space-separated tokens: "Pope-Hennessy" is not "Pope"
        return name, "title_word"
    if re.search(r"&|\band\b|;|/", name, re.IGNORECASE):
        return name, "list_of_people"
    if not 1 <= len(_NAME_TOKEN.findall(given)) <= 4:
        return name, "given_part_length"
    given = " ".join(t[:-1] if t.endswith(".") and sum(c.isalpha() for c in t) > 1 else t for t in given.split())   # "Claude." -> "Claude", "L." stays
    return " ".join(f"{given} {surname}".split()), None


def _balanced(name: str) -> bool:
    """False for nested or unbalanced brackets: "LFCS '97 (4th 1997 Yaroslavl, Russia (City))" is not a name to rewrite."""
    depth = 0
    for c in name:
        if c in "([{":
            depth += 1
            if depth > 1:
                return False
        elif c in ")]}":
            depth -= 1
            if depth < 0:
                return False
    return depth == 0


def _safe_result(value: str) -> bool:
    """The final guard: a rewrite must not leave a bracket, an unbalanced quote, a stray comma or period-space, or a degree."""
    if re.search(r"[()\[\]{}]", value) or value.count('"') % 2 or value.count("\u201c") != value.count("\u201d"):
        return False
    if re.match(r"[,.;]", value) or re.search(r"[,;]$|\s[.,;]", value) or "  " in value:
        return False
    return not _has_word(_degree_tokens(value), _DEGREES)


def fix_author_name(name: str | None) -> tuple[str, list[str], str | None]:
    """(clean name, rules applied, skip reason). N2 (brackets) runs before N1 ("Surname, Given"). A skip leaves the name as it was
    given (after N2 if only N1 was skipped). `rules` is [] when nothing changed. A rewrite that fails the final guard is not made
    (reason `unsafe_result`)."""
    original = " ".join(unicodedata.normalize("NFKC", name or "").split())
    new, rules, skip = _fix(original)
    if rules and skip is None and not _safe_result(new):
        return original, [], "unsafe_result"
    return new, rules, skip


def _fix(original: str) -> tuple[str, list[str], str | None]:
    if _has_word(_degree_tokens(original), _DEGREES):
        return original, [], "degree"           # "Dianne, Ph.D. Bradley": a degree or honorific anywhere, never touched
    if not _balanced(original):
        return original, [], "brackets"
    value, rules, skip = original, [], None
    if "(" in value:
        stripped, skip = _strip_brackets(value)
        if skip:
            return original, [], skip
        if stripped != value:
            value, rules = stripped, ["N2"]
    if "," in value:
        swapped, skip = _given_surname(value)
        if skip is None:
            return swapped, rules + ["N1"], None
        return value, rules, skip
    return value, rules, None


def clean_author_name(name: str | None) -> str:
    """The name an import should store: the fixed one, or the given one when no rule applies or a rule had to skip."""
    fixed, rules, _ = fix_author_name(name)
    return fixed if rules else (name or "")


def looks_like_publisher(name: str) -> bool:
    tokens = name_tokens(name)
    if not tokens or name_key(name) in PLACEHOLDER_NAMES:
        return True
    if any(token in PUBLISHER_WORDS for token in tokens):
        return True
    raw = (name or "").strip()
    if " " not in raw and re.search(r"[a-z][A-Z]", raw):                      # ClassyBookRead: CamelCase, no space
        return any(word in raw.casefold() for word in ("book", "read", "press", "pub", "ink", "media"))
    return bool(re.search(r"\d{2,}|@|https?:|\.com\b", raw))


def _initial_compatible(short: list[str], long: list[str]) -> bool:
    """"J Joyce" / "R L Stevenson" fold into "James Joyce" / "Robert Louis Stevenson": same surname, initials agree."""
    if not short or not long or short[-1] != long[-1] or len(short) > len(long):
        return False
    first_short, first_long = short[:-1], long[:-1]
    if not first_short:
        return False
    if all(len(t) == 1 for t in first_short):
        initials = "".join(t[0] for t in first_long)
        return initials.startswith("".join(first_short)) or "".join(first_short) in initials
    return first_short == first_long[:len(first_short)]


def _distance(a: str, b: str, limit: int = 2) -> int:
    if abs(len(a) - len(b)) > limit:
        return limit + 1
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        row = [i]
        for j, cb in enumerate(b, 1):
            row.append(min(previous[j] + 1, row[-1] + 1, previous[j - 1] + (ca != cb)))
        previous = row
    return previous[-1]


def same_person(a: str, b: str) -> bool:
    ta, tb = name_tokens(a), name_tokens(b)
    ka, kb = " ".join(ta), " ".join(tb)
    if not ka or not kb:
        return False
    if ka == kb:
        return True
    short, long = (ta, tb) if len(ta) <= len(tb) else (tb, ta)
    if _initial_compatible(short, long):
        return True
    return len(ka) >= 8 and len(kb) >= 8 and _distance(ka, kb) <= 2 and _distance(ta[-1], tb[-1]) <= 2


def clean_authors(names: list[str], support: dict[str, float] | None = None) -> list[str]:
    """The authors of one work: Open Library's first-listed author, plus co-authors only when they are really co-authors.

    `support` maps a name to the share of the work's editions that list it as an author (not translator or illustrator).
    Without it, a work with more than two distinct people after folding variants keeps only its first author.
    Variants fold into one person; publisher- and brand-like names are dropped; at most three are kept.
    """
    people: list[list[str]] = []                        # groups of variant spellings, first-listed group first
    for raw in names or []:
        name = tidy_name(raw)
        if not name or looks_like_publisher(name):
            continue
        for group in people:
            if any(same_person(name, member) for member in group):
                group.append(name)
                break
        else:
            people.append([name])
    if not people:
        return []
    primary, rest = people[0], people[1:]
    if support is not None:
        shared = {name_key(n): v for n, v in support.items()}
        rest = [g for g in rest if max(shared.get(name_key(n), 0.0) for n in g) >= CONSENSUS]
    elif len(people) > 2:
        rest = []                                         # no edition data: co-authors are only believed in pairs
    return [group[0] for group in [primary, *rest]][:MAX_AUTHORS]


# --- titles -----------------------------------------------------------------------------------------------------------

def is_derivative(title: str | None) -> bool:
    return bool(title and DERIVATIVE.search(title))


def clean_title(title: str | None, authors: list[str] | None = None, edition_titles: list[str] | None = None) -> str | None:
    """The title as readers know it: the most common edition title if given, without "Author's", edition words or series tags.

    An omnibus is only stripped of that word when it is "<Author>'s <Work> omnibus" (one work in a big edition); on its own it
    stays and is caught by `is_derivative`.
    """
    if edition_titles:
        counts = Counter(t for t in (clean_title(t, authors) for t in edition_titles) if t and not is_derivative(t))
        if counts:
            title = sorted(counts.items(), key=lambda item: (-item[1], len(item[0]), item[0]))[0][0]
    value = " ".join(unicodedata.normalize("NFKC", title or "").split())
    if not value:
        return None
    possessive = _POSSESSIVE.match(value)
    stripped_author = False
    if possessive and authors:
        owner = set(name_tokens(possessive.group("name")))
        if owner and any(owner <= set(name_tokens(a)) or set(name_tokens(a)) <= owner for a in authors if name_tokens(a)):
            value, stripped_author = possessive.group("rest").strip(), True
    previous = None
    while previous != value:
        previous = value
        value = _TRAILING_PAREN.sub("", value).strip()
        if stripped_author:
            value = _OMNIBUS_TAIL.sub("", value).strip()          # "<Author>'s <Work> omnibus": one work in a large edition
        if not DERIVATIVE.search(value):
            value = _EDITION_WORDS.sub("", value).strip()
        value = value.rstrip(" ,;:-–—")
    return value or None


# --- descriptions -----------------------------------------------------------------------------------------------------

def is_english(text: str) -> bool:
    """A stop-word ratio check (no dependency): English prose is about 40% stop-words, other languages far fewer."""
    words = re.findall(r"[A-Za-z']+", text.casefold())
    letters = sum(c.isalpha() for c in text)
    if letters == 0 or len(words) < 4:
        return False
    ascii_share = sum(c.isascii() for c in text if c.isalpha()) / letters
    return ascii_share >= 0.85 and sum(w in _STOPWORDS for w in words) / len(words) >= 0.2


# --- description: Markdown, paragraphs, sections, credits (T58) ------------------------------------------------------------

_LINK_DEFINITION = re.compile(r"(?m)^[ \t]*\[[^\]\n]+\]:[ \t]*\S+.*$")
_LINK_DEFINITION_TAIL = re.compile(r"\s*\[\w+\]:\s*https?://\S+")          # a definition left inside collapsed text
_OPEN_LIBRARY_URL = re.compile(r"https?://(?:www\.)?openlibrary\.org\S*", re.IGNORECASE)
_IMAGE = re.compile(r"!\[([^\]]*)\]\([^)]*\)")
_INLINE_LINK = re.compile(r"\[([^\]]+)\]\([^)\s]*(?:\s+\"[^\"]*\")?\)")
_REFERENCE_LINK = re.compile(r"\[([^\]]+)\]\[[^\]]*\]")
_STARS = re.compile(r"(\*{1,3})(?=\S)(.+?)(?<=\S)\1")
_UNDERSCORES = re.compile(r"(?<!\w)(_{1,3})(?=\S)(.+?)(?<=\S)\1(?!\w)")
_HEADING = re.compile(r"^\s{0,3}#{1,6}\s*(.*?)\s*#*\s*$")
_BOLD_LINE = re.compile(r"^\s*(?:\*{1,3}|_{1,3})\s*([^*_\n]{2,60}?)\s*:?\s*(?:\*{1,3}|_{1,3})\s*:?\s*$")
_LIST_ITEM = re.compile(r"^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*)$")
_SERIES_LINE = re.compile(r"^\s*(?:\*{1,3}|_{1,3})?\s*(?:followed|preceded)\s+by\b", re.IGNORECASE)

KEEP_SECTIONS = frozenset({"plot", "summary", "synopsis", "plot summary", "plot overview", "book summary", "story summary",
                           "about the book", "about this book"})
DROP_SECTIONS = frozenset({
    "characters", "key characters", "main characters", "major characters", "list of characters", "character list", "themes",
    "major themes", "awards", "awards and recognition", "awards and honors", "awards and honours", "awards and nominations",
    "reception", "critical reception", "adaptations", "adaptation", "film adaptation", "see also", "contents",
    "table of contents", "followed by", "preceded by", "series", "editions", "publication history", "references",
    "external links", "further reading", "sequels", "legacy", "notes"})

_CREDIT_HEAD = re.compile(
    r"^(?:(?:written|edited|translated|illustrated|retold|adapted|compiled|abridged|introduced|annotated|selected|narrated)"
    r"(?:\s*,\s*|\s+and\s+|\s*&\s*)?)+\s+(?:from\s+(?:the\s+)?[A-Z][\w-]*(?:\s+and\s+[A-Z][\w-]*)?\s+)?by\b(?P<rest>.*)$",
    re.IGNORECASE)
_CREDIT_NOTES = re.compile(
    r"^(?:with\s+)?(?:an?\s+)?(?:notes?|introduction|foreword|afterword|bibliography|commentary|glossary|chronology|illustrations?|revised|"
    r"appendi(?:x|ces)|index)\b(?P<rest>.*)$", re.IGNORECASE)
_TRANSLATION_OF = re.compile(r"^translation\s+(?:of|from)\b.{0,120}$", re.IGNORECASE)
_CREDIT_WORDS = frozenset(
    "and & with by the a an of de van von der den la le du da di del y e notes note introduction foreword afterword bibliography "
    "filmography discography commentary glossary chronology appendix appendices index illustrations essays criticism sources "
    "edited written translated illustrated revised in collaboration".split())


# --- text that is not a description (T59): a stranger's email, a reader's review, a contents list --------------------------

EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
REVIEW = re.compile(
    # Star counts alone ("five out of five stars") also appear in real blurbs, so only first-person review phrases count.
    r"\b(?:title\s+of\s+review|my\s+rating|my\s+review|i\s+give\s+this\s+(?:book|one))\b", re.IGNORECASE)
# What Open Library holds in place of a description: a library's shelf note ("xii, 111 p. : 26 cm"), a note to its editors, a bare or a
# pirate link, or a line of reader chatter ("its amazing (: i love it.").
_SHELF_NOTE = re.compile(r"^\W*(?:[xvilc]+,\s*)?\d+\s*(?:v\.|volumes?|pp?\.|pages?).{0,60}?\bcm\b", re.IGNORECASE)
_NOT_A_DESCRIPTION = re.compile(
    r"this is a duplicate\b.{0,20}please|\bdownload (?:this book|on|link)\b.{0,20}https?:|^\W*(?:https?://|OCLC \d)\S*\W*$|"
    r"^missing pages\b|half of the book is missing", re.IGNORECASE | re.DOTALL)
_CHATTER = re.compile(
    r"\bi (?:really )?loved? (?:it|this)\b|\b(?:it'?s|it is|tis) (?:a |an |very |really )*(?:good|great|nice) (?:book|read)\b|"
    r"^(?:great|good) (?:book|read)\b|hey everyone|\(:|:\)", re.IGNORECASE)
CHATTER_MAX = 200               # a longer text that says "a great read" somewhere is a real blurb
_CONTENTS_LABEL = re.compile(r"\b(?:table\s+of\s+)?contents\s*:", re.IGNORECASE)
_SPACED_SLASH = re.compile(r"\s/\s")
_SENTENCE_END = re.compile(r"[.!?]\s+(?=[A-Z])")


_NAME_WORD = re.compile(r"[A-Z][A-Za-z.'’-]*$")
_NOT_A_NAME = frozenset({"The", "A", "An", "Of", "In", "On", "And"})
MIN_CONTENTS_PAIRS = 4
CONTENTS_SHARE = 0.6


def _starts_with_a_name(segment: str) -> bool:
    """"Nathaniel Hawthorne Purloined Letter": two or more capitalised words up front, the first not an article."""
    words = segment.split()
    return (len(words) >= 2 and words[0] not in _NOT_A_NAME and all(_NAME_WORD.match(word) for word in words[:2]))


def _contents_prefix(value: str) -> str | None:
    """The text before a contents list; None when there is no list. A list is a "Contents:" label, or at least four
    "Title / Author" pairs (the part after each slash starts with a personal name) that make up most of the text."""
    label = _CONTENTS_LABEL.search(value)
    if label:
        return value[:label.start()]
    flat = " ".join(value.split())
    parts = _SPACED_SLASH.split(flat)
    if sum(1 for part in parts[1:] if _starts_with_a_name(part)) < MIN_CONTENTS_PAIRS:
        return None
    before = flat[:_SPACED_SLASH.search(flat).start()]
    ends = [m.end() for m in _SENTENCE_END.finditer(before)]
    prefix = before[:ends[-1]] if ends else ""
    return prefix if len(flat) - len(prefix) >= CONTENTS_SHARE * len(flat) else None


def description_flags(text: str | None) -> list[str]:
    """Why a description is not one: "email", "review" or "contents" (for the re-clean report)."""
    value = text or ""
    flags = []
    if EMAIL.search(value):
        flags.append("email")
    if REVIEW.search(value):
        flags.append("review")
    if _contents_prefix(value) is not None:
        flags.append("contents")
    return flags


def mask_emails(text: str | None) -> str | None:
    return None if text is None else EMAIL.sub("[email removed]", text)


def _credit_clause(value: str) -> bool:
    value = value.strip().strip("\"“”'‘’ ").strip()
    if not value:
        return False
    if _TRANSLATION_OF.match(value):
        return True
    head = _CREDIT_HEAD.match(value)
    match = head or _CREDIT_NOTES.match(value)
    if not match:
        return False
    tokens = [t.strip(".,;:()\"“”'") for t in re.findall(r"[^\s;,]+", match.group("rest"))]
    tokens = [t for t in tokens if t]
    if (not tokens and head) or len(tokens) > 30:
        return False
    return all(t[0].isupper() or t[0].isdigit() or t.lower() in _CREDIT_WORDS for t in tokens)


def _credit(sentence: str) -> bool:
    """A statement of responsibility: every ";" clause is one ("Written and edited by Leonard Wolf ; notes, bibliography, and
    filmography revised in collaboration with Roxana Stuart ; illustrations by Christopher Bing", "Translation of: …")."""
    clauses = [clause for clause in re.split(r"\s*;\s*", sentence.strip()) if clause.strip()]
    return bool(clauses) and all(_credit_clause(clause) for clause in clauses)


def _section_key(title: str) -> str:
    return re.sub(r"[^a-z ]", "", re.sub(r"[*_#:]", "", title).lower()).strip()


def _heading(line: str) -> str | None:
    match = _HEADING.match(line)
    if match:
        return match.group(1)
    match = _BOLD_LINE.match(line)
    if match and _section_key(match.group(1)) in KEEP_SECTIONS | DROP_SECTIONS:
        return match.group(1)
    return None


def _trim_sections(lines: list[str]) -> list[str]:
    """With headed sections, keep the intro and the plot or summary; drop characters, themes, awards and the rest."""
    sections: list[tuple[str | None, list[str]]] = [(None, [])]
    for line in lines:
        title = _heading(line)
        if title is None:
            sections[-1][1].append(line)
        else:
            sections.append((_section_key(title), []))
    if len(sections) == 1:
        return lines
    kept = [body for key, body in sections if key is None or key in KEEP_SECTIONS]
    if not any("".join(body).strip() for body in kept):
        kept = [body for key, body in sections if key is None or key not in DROP_SECTIONS]
    result: list[str] = []
    for body in kept:
        result += body + [""]
    return result


def markdown_to_text(value: str) -> str:
    """Open Library descriptions are often Markdown: keep the words, drop the markup. Paragraphs stay as blank-line gaps and
    list items as their own lines."""
    value = _LINK_DEFINITION.sub("", value)
    value = _LINK_DEFINITION_TAIL.sub("", value)
    value = _IMAGE.sub(r"\1", value)
    value = _INLINE_LINK.sub(r"\1", value)
    value = _REFERENCE_LINK.sub(r"\1", value)
    for _ in range(2):
        value = _STARS.sub(r"\2", value)
        value = _UNDERSCORES.sub(r"\2", value)
    value = _OPEN_LIBRARY_URL.sub("", value)
    return value


def description_blocks(value: str) -> list[tuple[str, str]]:
    """Plain-text blocks [("p" | "li", text)] of one description after section and series-line handling."""
    lines = _trim_sections(value.replace("\r\n", "\n").replace("\r", "\n").split("\n"))
    blocks: list[tuple[str, str]] = []
    paragraph: list[str] = []

    def close():
        if paragraph:
            blocks.append(("p", " ".join(" ".join(paragraph).split())))
            paragraph.clear()

    for line in lines:
        if _SERIES_LINE.match(line):
            continue
        if not line.strip():
            close()
            continue
        item = _LIST_ITEM.match(line)
        if item:
            close()
            if item.group(1).strip():
                blocks.append(("li", " ".join(item.group(1).split())))
        else:
            paragraph.append(line.strip())
    close()
    return blocks

# --- ALL CAPS blurbs (F16) ---------------------------------------------------------------------------------------------------

_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")
_CAPS_WORD = re.compile(r"[A-Za-z][A-Za-z'’-]*")
_ACRONYMS = frozenset({"USA", "UK", "US", "UN", "EU", "TV", "DNA", "FBI", "CIA", "NASA", "BBC", "NYC", "WWI", "WWII", "AI", "LGBT", "PhD"})
SHOUTING_SHARE = 0.9          # a sentence is shouting when this share of its letters is upper case ...
SHOUTING_MIN_LETTERS = 15     # ... and there are enough letters to judge


def _shouting(sentence: str) -> bool:
    letters = [c for c in sentence if c.isalpha()]
    return len(letters) >= SHOUTING_MIN_LETTERS and sum(c.isupper() for c in letters) / len(letters) >= SHOUTING_SHARE


def unshout(text: str) -> str:
    """Set ALL CAPS sentences in sentence case. Names the text itself writes with capitals elsewhere keep them, and so do acronyms
    and "I"; all other sentences are left as they are. A name that only ever appears in capitals cannot be told from any other
    word, so it comes out lower case."""
    sentences = _SENTENCE_SPLIT.split(text)
    if not any(_shouting(sentence) for sentence in sentences):
        return text
    def stem(word: str) -> str:
        return re.sub(r"['’]s$", "", word.casefold())

    known = {stem(w) for sentence in sentences if not _shouting(sentence) for w in _CAPS_WORD.findall(sentence) if w[0].isupper()}

    def fix(match: re.Match) -> str:
        word = match.group(0)
        if word in _ACRONYMS or word == "I":
            return word
        if re.fullmatch(r"I['’](?:M|LL|VE|D)", word):
            return "I" + word[1:].lower()
        return word.capitalize() if stem(word) in known else word.lower()

    out = []
    for sentence in sentences:
        if _shouting(sentence):
            sentence = _CAPS_WORD.sub(fix, sentence)
            sentence = re.sub(r"^(\W*)([a-z])", lambda m: m.group(1) + m.group(2).upper(), sentence)
            sentence = re.sub(r"([.!?]\s+)([a-z])", lambda m: m.group(1) + m.group(2).upper(), sentence)
        out.append(sentence)
    return " ".join(out)


def clean_description(text: str | None) -> str | None:
    """English prose only, without markup, edition, seller or credit text, keeping paragraphs (blank line) and list lines;
    None when nothing usable is left."""
    value = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    if not value.strip():
        return None
    cut = _TRAILER.search(value)
    if cut:
        value = value[:cut.start()]
    if EMAIL.search(value) or REVIEW.search(value):
        return None       # a stranger's email address or a reader's review is not a description (and the email is private)
    if _SHELF_NOTE.search(value) or _NOT_A_DESCRIPTION.search(value) or (len(value) < CHATTER_MAX and _CHATTER.search(value)):
        return None
    prefix = _contents_prefix(value)
    if prefix is not None:
        if len(prefix.split()) < 8:
            return None
        value = prefix
    value = re.sub(r"<[^>]+>", " ", value)
    parts: list[tuple[str, str]] = []
    for kind, block in description_blocks(value):
        kept = " ".join(s for s in _SENTENCE.split(" ".join(markdown_to_text(block).split())) if s.strip() and not SELLER.search(s)
                        and not _credit(s)).strip()
        if kept:
            parts.append((kind, unshout(kept)))
    result = ""
    for index, (kind, block) in enumerate(parts):
        result += block if index == 0 else ("\n" if kind == "li" and parts[index - 1][0] == "li" else "\n\n") + block
    flat = " ".join(result.split())
    if len(flat) < 5 or (len(flat.split()) >= 8 and not is_english(flat)):
        return None       # too short to judge the language: kept (unless it was seller text, removed above)
    return result


# --- quality ----------------------------------------------------------------------------------------------------------

def quality_score(*, title: str | None, authors: list[str], description: str | None, cover: str | None, pages: int | None,
                  year: int | None, popularity: float | None = None, genres: int = 0) -> int:
    """0-100. Below LISTING_THRESHOLD a book is unlisted (never deleted) until it is fixed. A derivative title caps at 40."""
    points = 0
    derivative = is_derivative(title)
    if title and not derivative and clean_title(title, authors) == " ".join(title.split()):
        points += 15
    if 1 <= len(authors) <= MAX_AUTHORS and not any(looks_like_publisher(a) for a in authors):
        points += 20
    points += 20 if cover else 0
    points += 10 if pages else 0
    points += 10 if year else 0
    points += 15 if description and " ".join((clean_description(description) or "").split()) == " ".join(description.split()) else 0
    points += 5 if popularity is not None else 0
    points += 5 if genres > 0 else 0
    return min(points, 40) if derivative else points
