"""english_title is display-only: edition junk is cleaned, aliases equal to the title are hidden (search still uses raw aliases)."""
import pytest

from models import Book, BookTitleAlias
from services.alias_display import clean_alias_title, display_titles, looks_non_english


def book(title, *aliases, language="eng"):
    return Book(title=title, title_aliases=[BookTitleAlias(title=a, language=language, source="openlibrary_edition") for a in aliases])


def test_gatsby_published_in_gives_no_subtitle():
    assert book("Great Gatsby", "The Great Gatsby(Published In 1925)").english_title is None


def test_french_edition_is_cleaned_or_hidden():
    assert book("Le Capitaine Fracasse", "Le Capitaine Fracasse (French Edition)").english_title is None
    assert book("Captain Fracasse", "Le Capitaine Fracasse (French Edition)").english_title == "Le Capitaine Fracasse"


def test_a_real_bracketed_subtitle_is_kept():
    assert book("Hunger Games", "The Hunger Games (Hunger Games, #1)").english_title == "The Hunger Games (Hunger Games, #1)"


def test_a_glued_bracket_gets_its_space():
    assert book("Emma", "Emma Woodhouse(Illustrated by X) Tale").english_title == "Emma Woodhouse (Illustrated by X) Tale"
    assert clean_alias_title("Dracula(Collins Modern Classics)") == "Dracula"


@pytest.mark.parametrize("raw", ["Dracula (Unabridged) (Kindle Edition)", "Dracula [Paperback]", "Dracula (Book Club)"])
def test_notes_are_stripped_repeatedly(raw):
    assert clean_alias_title(raw) == "Dracula"


def test_first_alias_that_still_differs_wins_and_only_english_counts():
    assert book("Odyssey", "The Odyssey (Paperback)", "Homer's Odyssey").english_title == "Homer's Odyssey"
    assert book("Ὀδύσσεια", "The Odyssey (Paperback)", "Homer's Odyssey").english_title == "The Odyssey"
    assert book("Ὀδύσσεια", "The Odyssey", language="fre").english_title is None


@pytest.mark.parametrize("title,alias", [("Les Misérables", "Miserables"), ("My Ántonia", "My Antonia"), ("El Dorado", "Dorado"), ("Shōgun", "Shogun")])
def test_a_title_without_its_accents_or_article_is_the_same_title(title, alias):
    assert book(title, alias).english_title is None


@pytest.mark.parametrize("title", ["Fools Die", "A Summer to Die", "How to Not Die Alone", "Fear and Loathing in Las Vegas", "The Children of Húrin"])
def test_an_english_title_is_never_replaced_by_another_edition_s(title):
    assert not looks_non_english(title)
    assert display_titles(title, "Aptallar erken ölür") == (title, None)


@pytest.mark.parametrize("title", ["Die Wand", "Le Petit Prince", "Emil und die Detektive", "Cien años de soledad", "Анна Каренина", "πολιτεία", "Мастер and Маргарита"])
def test_foreign_titles_are_still_recognised(title):
    assert looks_non_english(title)
