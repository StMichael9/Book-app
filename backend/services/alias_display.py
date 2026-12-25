"""Display-only clean of an alternate (edition) title: strips trailing edition notes, spaces a glued bracket. Search keeps the raw aliases."""
import re
import unicodedata

_NOTE = (r"edition|unabridged|abridged|illustrated|annotated|paperback|hardcover|kindle|reprint|published|classics|book club|thesaurus")
_TRAILING_NOTE = re.compile(rf"\s*[(\[][^()\[\]]*(?:{_NOTE})[^()\[\]]*[)\]]\s*$", re.IGNORECASE)
_GLUED_BRACKET = re.compile(r"(?<=\w)(?=[(\[])")
_LEADING_ARTICLE = re.compile(r"^(?:the|a|an|les|le|la|el|los|las|il|das|der)\s+(?=.)")


def clean_alias_title(title: str) -> str:
    title = _GLUED_BRACKET.sub(" ", title or "")
    while (stripped := _TRAILING_NOTE.sub("", title)) != title:
        title = stripped
    return re.sub(r"\s+", " ", title).strip()


def fold(title: str) -> str:
    """Case, accents, punctuation and a leading article folded away, to tell whether two titles are the same (Les Misérables and
    Miserables, My Ántonia and My Antonia)."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", title.casefold()) if not unicodedata.combining(c))
    return _LEADING_ARTICLE.sub("", " ".join(re.findall(r"[^\W_]+", plain)))


# Common function words of other European languages: a title with one of them as a whole word is not English.
NON_ENGLISH_WORDS = frozenset("der die das und le la les el los las il lo gli de del och og het een".split())


# English words no other language's titles use: with one of these the title is English, whatever name or accent it also holds
# (Fear and Loathing in Las Vegas, How to Die, The Children of Húrin).
ENGLISH_WORDS = frozenset("the and with how when who never would".split())


def looks_non_english(title: str) -> bool:
    """True for a title with a non-Latin script or accented letter (Анна Каренина, Les Misérables) or a whole word from the
    stoplist above (Der alte Mann und das Meer, Le Petit Prince). A guess for display only: it is applied only when an English
    alias exists."""
    words = re.findall(r"[^\W_]+", (title or "").casefold())
    accented = [c for c in title or "" if c.isalpha() and ord(c) > 127]
    if any(ord(c) > 0x24F for c in accented) or not ENGLISH_WORDS.isdisjoint(words):
        return any(ord(c) > 0x24F for c in accented)
    # "die" is German as an article (Die Wand) and English as a verb (Fools Die): it only counts at the start.
    return bool(accented) or any(w in NON_ENGLISH_WORDS and (w != "die" or at == 0) for at, w in enumerate(words))


def display_titles(title: str, english_title: str | None) -> tuple[str, str | None]:
    """(what a card shows as the title, the book's own title to show small underneath or None): the English alias leads when the
    book's own title is not English."""
    if english_title and looks_non_english(title):
        return english_title, title
    return title, None
