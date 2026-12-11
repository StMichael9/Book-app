"""Display-only clean of an alternate (edition) title: strips trailing edition notes, spaces a glued bracket. Search keeps the raw aliases."""
import re

_NOTE = (r"edition|unabridged|abridged|illustrated|annotated|paperback|hardcover|kindle|reprint|published|classics|book club|thesaurus")
_TRAILING_NOTE = re.compile(rf"\s*[(\[][^()\[\]]*(?:{_NOTE})[^()\[\]]*[)\]]\s*$", re.IGNORECASE)
_GLUED_BRACKET = re.compile(r"(?<=\w)(?=[(\[])")
_LEADING_ARTICLE = re.compile(r"^(?:the|a|an)\s+")


def clean_alias_title(title: str) -> str:
    title = _GLUED_BRACKET.sub(" ", title or "")
    while (stripped := _TRAILING_NOTE.sub("", title)) != title:
        title = stripped
    return re.sub(r"\s+", " ", title).strip()


def fold(title: str) -> str:
    """Case, punctuation and a leading The/A/An folded away, to tell whether two titles are the same."""
    words = " ".join(re.findall(r"[^\W_]+", title.casefold()))
    return _LEADING_ARTICLE.sub("", words)


# Common function words of other European languages: a title with one of them as a whole word is not English.
NON_ENGLISH_WORDS = frozenset("der die das und le la les el los las il lo gli de del och og het een".split())


def looks_non_english(title: str) -> bool:
    """True for a title with a non-Latin script or accented letter (Анна Каренина, Les Misérables) or a whole word from the
    stoplist above (Der alte Mann und das Meer, Le Petit Prince). A guess for display only: it is applied only when an English
    alias exists."""
    words = re.findall(r"[^\W_]+", (title or "").casefold())
    return any(c.isalpha() and ord(c) > 127 for c in title or "") or any(w in NON_ENGLISH_WORDS for w in words)


def display_titles(title: str, english_title: str | None) -> tuple[str, str | None]:
    """(what a card shows as the title, the book's own title to show small underneath or None): the English alias leads when the
    book's own title is not English."""
    if english_title and looks_non_english(title):
        return english_title, title
    return title, None
