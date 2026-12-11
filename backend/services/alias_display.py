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
