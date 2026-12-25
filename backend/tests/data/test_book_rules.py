"""The book rulebook (`data.book_rules`) pinned on saved Open Library data: a work, its first 100 editions and its search document for
36 tricky books (tests/data/fixtures/ol/*.json, fetched once by fetch_fixtures.py). No network, no database.

Great Expectations listed as 1950 with "Drama & plays", The Time Machine at 2 pages, Moby Dick and Dracula tagged Drama, a copy credited to
an introduction writer: each wrong value Michael found has a test here. Uncertain means unchanged: a rule that is not sure returns an
untrusted result and says why."""
import json
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parent / "fixtures" / "ol"


def load(slug):
    data = json.loads((FIXTURES / f"{slug}.json").read_text(encoding="utf-8"))
    return data["work"], data["editions"], data["doc"]


@pytest.fixture(scope="module")
def rules():
    from data import book_rules
    return book_rules


ALL = sorted(p.stem for p in FIXTURES.glob("*.json"))


def test_there_are_fixtures_for_every_book_the_plan_names():
    for slug in ("great-expectations", "wuthering-heights", "hamlet", "moby-dick", "the-time-machine", "animal-farm", "how-to-win-friends"):
        assert slug in ALL
    assert len(ALL) >= 30


# --- year ---------------------------------------------------------------------------------------------------------------------

# The REAL first-publication years (reference: the first edition's date), not what the rule returns. A rule answer within one year
# counts: Open Library often dates a work by an early printing.
@pytest.mark.parametrize("slug,year", [
    ("great-expectations", 1861),     # the work record says "January 1950": a reprint, never the year
    ("wuthering-heights", 1847),      # first published December 1847; Open Library says 1846, the work record 2000
    ("hamlet", 1603), ("othello", 1622), ("moby-dick", 1851), ("the-time-machine", 1895), ("dracula", 1897),
    ("jane-eyre", 1847), ("frankenstein", 1818), ("alice", 1865), ("oliver-twist", 1838), ("how-to-win-friends", 1936),
])
def test_the_first_publication_year_is_the_corroborated_one(rules, slug, year):
    fact = rules.work_year(*load(slug))
    assert fact.trusted and abs(fact.value - year) <= 1, fact


@pytest.mark.xfail(strict=True, reason="Open Library dates The Great Gatsby 1920 (a stray early edition); it was published in April 1925. "
                                       "Nothing in the data separates this from Pride and Prejudice (1813, next edition 1817), so the "
                                       "golden list and the review list catch it, not the rule.")
def test_the_great_gatsby_year_is_1925(rules):
    fact = rules.work_year(*load("the-great-gatsby"))
    assert fact.trusted and fact.value == 1925, fact


@pytest.mark.parametrize("slug,suggested", [
    ("middlemarch", 1871),            # Open Library says 1800 (one stray edition): a placeholder century, not corroborated
    ("a-tale-of-two-cities", 1859),
])
def test_a_year_nothing_corroborates_is_not_trusted_and_the_review_list_gets_the_likely_one(rules, slug, suggested):
    fact = rules.work_year(*load(slug))
    assert not fact.trusted and fact.value is None and fact.suggestion == suggested, fact


@pytest.mark.parametrize("slug", ["don-quixote", "the-little-prince", "the-metamorphosis"])
def test_a_work_with_too_few_dated_editions_is_never_trusted(rules, slug):
    assert not rules.work_year(*load(slug)).trusted


def test_the_work_record_date_alone_is_never_the_year(rules):
    work, editions, doc = load("great-expectations")
    assert work["first_publish_date"] == "January 1950"
    assert rules.work_year(work, editions, {}).value != 1950              # no search document: the editions decide


# --- pages --------------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("slug,low,high", [
    ("great-expectations", 400, 560), ("the-time-machine", 90, 170), ("animal-farm", 100, 170), ("hamlet", 150, 230),
    ("moby-dick", 400, 520), ("how-to-win-friends", 230, 320), ("wuthering-heights", 280, 400), ("dracula", 330, 440),
    ("harry-potter-1", 260, 340), ("very-hungry-caterpillar", 16, 40), ("maus", 250, 330),
])
def test_the_page_count_is_the_works_typical_length_not_one_editions(rules, slug, low, high):
    fact = rules.work_pages(*load(slug))
    assert fact.trusted and low <= fact.value <= high, fact


def test_without_a_search_median_the_english_editions_decide_and_abridged_readers_are_ignored(rules):
    work, editions, doc = load("the-time-machine")
    fact = rules.work_pages(work, editions, {})
    assert fact.trusted and 90 <= fact.value <= 170 and fact.source == "english_editions"
    short = [{"languages": [{"key": "/languages/eng"}], "number_of_pages": n} for n in (2, 300, 310, 320, 330)]
    assert rules.work_pages({}, short, {}).value == 315 or rules.work_pages({}, short, {}).value in range(300, 331)   # the 2-page edition is out


def test_a_tiny_length_on_a_novel_is_not_trusted_but_a_picture_book_may_be_short(rules):
    little = rules.work_pages(*load("the-little-prince"))
    assert not little.trusted and little.value is None
    assert rules.work_pages(*load("very-hungry-caterpillar")).trusted
    assert rules.work_pages({}, [{"languages": [{"key": "/languages/eng"}], "number_of_pages": 30}] * 3, {}, genres=["fiction_adult"]).trusted is False


# --- genres -------------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("slug", ["great-expectations", "moby-dick", "dracula", "jane-eyre", "pride-and-prejudice", "oliver-twist",
                                  "a-tale-of-two-cities", "wuthering-heights", "the-great-gatsby"])
def test_a_novel_is_never_drama(rules, slug):
    assert "drama" not in rules.genres(*load(slug))


@pytest.mark.parametrize("slug", ["hamlet", "macbeth", "othello", "romeo-and-juliet"])
def test_a_play_is_drama_and_not_a_comic_book(rules, slug):
    found = rules.genres(*load(slug))
    assert "drama" in found and "graphic_novels" not in found


def test_the_wrong_genres_michael_found_are_gone(rules):
    assert "psychology" not in rules.genres(*load("moby-dick"))
    assert "science_nature" not in rules.genres(*load("animal-farm"))
    assert "graphic_novels" not in rules.genres(*load("the-time-machine")) and "science_fiction" in rules.genres(*load("the-time-machine"))
    maus = rules.genres(*load("maus"))
    assert "graphic_novels" in maus and "childrens" not in maus


@pytest.mark.parametrize("slug", ["great-expectations", "wuthering-heights", "moby-dick", "dracula", "jane-eyre", "pride-and-prejudice",
                                  "the-time-machine", "a-tale-of-two-cities", "frankenstein", "the-great-gatsby"])
def test_a_popular_work_first_published_in_or_before_1925_is_a_classic(rules, slug):
    assert "classics" in rules.genres(*load(slug))


def test_a_modern_book_is_not_a_classic_and_nonfiction_keeps_its_genres(rules):
    assert "classics" not in rules.genres(*load("atomic-habits")) and "classics" not in rules.genres(*load("harry-potter-1"))
    assert "self_help" in rules.genres(*load("how-to-win-friends")) and "history" in rules.genres(*load("sapiens"))


@pytest.mark.parametrize("slug", ALL)
def test_at_most_three_genres_and_no_repeats(rules, slug):
    found = rules.genres(*load(slug))
    assert len(found) <= 3 and len(set(found)) == len(found)


# --- authors ------------------------------------------------------------------------------------------------------------------

def test_the_works_own_author_list_is_the_truth(rules):
    work, editions, doc = load("great-expectations")
    assert [a.key for a in rules.real_authors(work, editions, doc)] == ["/authors/OL24638A"]
    assert [a.name for a in rules.real_authors(work, editions, doc)] == ["Charles Dickens"]


def test_a_link_to_an_introduction_writer_is_dropped(rules):
    work, editions, doc = load("great-expectations")
    linked = [{"key": "/authors/OL24638A", "name": "Charles Dickens"}, {"key": None, "name": "Monroe Engel"}]
    verdict = rules.author_links(work, editions, doc, linked)
    assert [a["name"] for a in verdict.keep] == ["Charles Dickens"]
    assert [(a["name"], reason) for a, reason in verdict.drop] == [("Monroe Engel", "introduction")]


def test_a_book_never_ends_with_no_author(rules):
    work, editions, doc = load("great-expectations")
    verdict = rules.author_links(work, editions, doc, [{"key": None, "name": "Monroe Engel"}])
    assert verdict.keep and not verdict.drop                                    # nothing left would be nothing: leave it, review it
    assert verdict.review


def test_roles_in_a_by_statement_are_read(rules):
    assert rules.contributors([{"by_statement": "Charles Dickens ; with an introduction by Monroe Engel ; translated by Ann Lee ; "
                                                "illustrated by Bo Chan ; read by Cy Dee"}]) == {
        "Monroe Engel": "introduction", "Ann Lee": "translator", "Bo Chan": "illustrator", "Cy Dee": "narrator"}


# --- non-books ----------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("title,authors,reason", [
    ("Proceedings of the Fourth Workshop", ["International Conference, ITS"], "conference"),
    ("Papers", ["Symposium on Foundations of Computer Science"], "conference"),
    ("Harry Potter Boxed Set", ["J. K. Rowling"], "box_set"),
    ("The Hobbit Gift Set", ["J. R. R. Tolkien"], "box_set"),
    ("Works [..]", ["Charles Dickens"], "omnibus"),
    ("Complete Works of Charles Dickens", ["Charles Dickens"], "omnibus"),
    ("Finger Puppet Book", ["Anon"], "toy_book"),
    ("SparkNotes: Hamlet", ["SparkNotes"], "study_aid"),
])
def test_what_is_not_a_book_is_named(rules, title, authors, reason):
    assert rules.is_non_book(title, authors) == reason


@pytest.mark.parametrize("slug", ALL)
def test_no_famous_book_is_called_a_non_book(rules, slug):
    work, editions, doc = load(slug)
    assert rules.is_non_book(work["title"], doc.get("author_name") or [], subjects=doc.get("subject")) is None


# --- foreign duplicates, covers ----------------------------------------------------------------------------------------------

def test_a_foreign_title_by_an_author_whose_english_work_we_hold_is_a_duplicate(rules):
    held = [{"id": 1, "key": "/works/OL1W", "title": "The Metamorphosis", "language": "eng", "author_keys": ["/authors/OL33146A"],
             "year": 1915, "isbns": ["9780000000001"]}]
    foreign = {"key": "/works/OL2W", "title": "Die Verwandlung", "languages": ["ger"], "author_keys": ["/authors/OL33146A"],
               "year": 1915, "isbns": []}
    assert rules.foreign_duplicate_of(foreign, held)["id"] == 1
    other_author = {**foreign, "author_keys": ["/authors/OL9A"]}
    assert rules.foreign_duplicate_of(other_author, held) is None
    english = {**foreign, "title": "Metamorphosis and other stories", "languages": ["eng"]}
    assert rules.foreign_duplicate_of(english, held) is None                    # an English title is the duplicate check's business


@pytest.mark.parametrize("slug", ALL)
def test_a_cover_never_comes_from_another_language(rules, slug):
    work, editions, doc = load(slug)
    cover = rules.best_cover(work, editions, doc)
    english = {c for e in editions if any(lang.get("key", "").endswith("/eng") for lang in e.get("languages", [])) for c in e.get("covers") or [] if c and c > 0}
    assert cover is None or cover in english


def test_the_english_editions_cover_wins_for_great_expectations(rules):
    work, editions, doc = load("great-expectations")
    assert rules.best_cover(work, editions, doc) is not None


# --- english titles and retellings (a foreign-titled work goes by its English title; a children's retelling is not the book) ----------

@pytest.mark.parametrize("slug,english", [
    ("les-trois-mousquetaires", "the three musketeers"),
    ("vingt-mille-lieues", "twenty thousand leagues under the sea"),
    ("tour-du-monde", "around the world in eighty days"),
    ("great-expectations", "great expectations"), ("hamlet", "hamlet"), ("dracula", "dracula"),
])
def test_a_foreign_titled_work_goes_by_the_commonest_english_edition_title(rules, slug, english):
    found = rules.english_title(*load(slug))
    assert found and found.casefold() == english, found


def test_english_title_needs_two_english_editions_that_agree(rules):
    one = [{"title": "The Only One", "languages": [{"key": "/languages/eng"}]}, {"title": "Los Otros", "languages": [{"key": "/languages/spa"}]}]
    assert rules.english_title({}, one, {}) is None
    two = one + [{"title": "The only one (Large Print)", "languages": [{"key": "/languages/eng"}]}]
    assert rules.english_title({}, two, {}).casefold() == "the only one"
    mislabelled = [{"title": "Los Tres Mosqueteros", "languages": [{"key": "/languages/eng"}]}] * 3
    assert rules.english_title({}, mislabelled, {}) is None             # an English flag on a Spanish title is not English


def _record(slug, pages=None):
    work, editions, doc = load(slug)
    return {"title": doc["title"], "authors": doc["author_name"], "pages": pages or doc.get("number_of_pages_median"),
            "subjects": doc.get("subject") or []}


def test_a_short_childrens_book_with_a_famous_title_by_another_author_is_a_retelling(rules):
    famous = [{"title": "The Count of Monte Cristo", "authors": ["Alexandre Dumas"], "pages": 1156},
              {"title": rules.english_title(*load("tour-du-monde")), "authors": ["Jules Verne"], "pages": 225}]
    assert rules.is_retelling(_record("retelling-monte-cristo"), famous)["authors"] == ["Alexandre Dumas"]
    assert rules.is_retelling(_record("retelling-around-the-world"), famous)["authors"] == ["Jules Verne"]


def test_the_famous_work_itself_and_a_different_book_with_the_same_title_are_not_retellings(rules):
    famous = [{"title": "The Count of Monte Cristo", "authors": ["Alexandre Dumas"], "pages": 1156}]
    assert rules.is_retelling(_record("monte-cristo"), famous) is None                 # same author
    other = {"title": "Count of Monte Cristo", "authors": ["Another Writer"], "pages": 700, "subjects": ["Fiction"]}
    assert rules.is_retelling(other, famous) is None                                    # full length, no retelling subject
    thin = {"title": "The Count of Monte Cristo", "authors": ["Another Writer"], "pages": 60, "subjects": ["Fiction"]}
    assert rules.is_retelling(thin, famous) is not None                                 # a tiny fraction of the length


# --- the 25 Dec clean-up: a held book under another language's title, a translator listed as an author, a knock-off summary ---------------

@pytest.mark.parametrize("slug,ours,wanted", [
    ("the-alchemist", "Alchemik", "The Alchemist"),
    ("the-alchemist", "O Alquimista", "The Alchemist"),
    ("mans-search-for-meaning", "... Trotzdem Ja zum Leben sagen", "Man's Search for Meaning"),
    ("charlie-chocolate-factory", "Prentice Hall Library", "Charlie and the Chocolate Factory"),      # one odd English edition
    ("before-the-coffee-gets-cold", "Coffee Ga Samenai Uchi Ni", "Before the Coffee Gets Cold"),
    ("fault-in-our-stars", "The Fault in Our Stars in Vietnamese (Khi loi thuoc ve nhung vi sao)", "The Fault in Our Stars"),
    ("monte-cristo", "Le Comte de Monte-Cristo, II", "The Count of Monte Cristo"),                 # the form with its article wins
])
def test_a_wrong_title_is_replaced_by_the_one_english_editions_use(rules, slug, ours, wanted):
    _, editions, _ = load(slug)
    assert rules.title_correction(ours, editions)[0] == wanted


@pytest.mark.parametrize("slug,ours", [
    ("the-alchemist", "The Alchemist"), ("dune", "Dune"), ("sapiens", "Sapiens: A Brief History of Humankind"),
    ("harry-potter-1", "Harry Potter and the Philosopher's Stone"), ("harry-potter-1", "Harry Potter and the Sorcerer's Stone"),
    ("les-miserables", "Les Misérables"),
    ("atomic-habits-knock-off", "Atomic Habits"), ("good-omens", "Good Omens"),
])
def test_a_title_english_editions_use_stays(rules, slug, ours):
    _, editions, _ = load(slug)
    assert rules.title_correction(ours, editions)[0] is None


def _linked(slug):
    _, _, doc = load(slug)
    return [{"key": f"/authors/{k}", "name": n} for k, n in zip(doc["author_key"], doc["author_name"])]


@pytest.mark.parametrize("slug,dropped", [("normal-people", "Katia Benovich"), ("educated", "Orah Danḳner")])
def test_someone_only_translations_credit_is_not_an_author(rules, slug, dropped):
    _, editions, doc = load(slug)
    verdict = rules.uncredited_authors(editions, doc, _linked(slug))
    assert [link["name"] for link, _ in verdict.drop] == [dropped]
    assert len(verdict.keep) == 1


@pytest.mark.parametrize("slug", ["good-omens", "guess-how-much", "v-for-vendetta", "zero-to-one", "before-the-coffee-gets-cold"])
def test_a_co_author_an_illustrator_and_the_same_person_in_another_script_stay(rules, slug):
    _, editions, doc = load(slug)
    verdict = rules.uncredited_authors(editions, doc, _linked(slug))
    assert not verdict.drop and len(verdict.keep) == 2


def test_a_short_same_title_book_by_someone_else_is_a_knock_off_summary(rules):
    real = {"id": 1, "title": "Atomic Habits", "authors": ["James Clear"], "pages": 320, "year": 2018, "popularity": 12.0, "fiction": False}
    fake = {"id": 2, "title": "Atomic Habits", "authors": ["Phil GRAHAM"], "pages": 90, "year": 2019, "popularity": 2.0, "fiction": False}
    assert rules.is_knock_off(fake, [real]) == real
    assert rules.is_knock_off(real, [fake]) is None                                              # never the famous one
    assert rules.is_knock_off({**fake, "pages": 300}, [real]) is None                            # a full-length book of the same name
    assert rules.is_knock_off({**fake, "year": 1990}, [real]) is None                            # older than the book it would summarise
    assert rules.is_knock_off({**fake, "authors": ["James Clear"]}, [real]) is None              # the author's own short edition
    assert rules.is_knock_off(fake, [{**real, "popularity": 3.0}]) is None                       # nothing famous to copy
    assert rules.is_knock_off(fake, [{**real, "fiction": True}]) is None                         # a story: a retelling, judged elsewhere


def test_a_real_book_that_shares_a_plain_or_older_title_is_not_a_knock_off(rules):
    hit = {"id": 1, "title": "Difficult Conversations", "authors": ["Douglas Stone"], "pages": 315, "year": 1999, "popularity": 9.0, "fiction": False}
    hbr = {"id": 2, "title": "Difficult Conversations", "authors": ["HBR"], "pages": 110, "year": 2016, "popularity": 2.5, "fiction": False}
    assert rules.is_knock_off(hbr, [hit]) is None                                                # years later: its own book
    music = {**hit, "title": "Music", "year": 1995}
    assert rules.is_knock_off({**hbr, "title": "Music", "year": 1997, "pages": 32}, [music]) is None      # a one-word title
    assert rules.is_knock_off({**hbr, "year": 2001}, [{**hit, "popularity": 6.0}]) is None       # the other book is no hit


def _eng(**titles):
    return [{"title": t.replace("_", " "), "languages": [{"key": "/languages/eng"}]} for t, n in titles.items() for _ in range(n)]


@pytest.mark.parametrize("ours,editions,work_title,wanted", [
    ("Games People Play", _eng(Games_People_Play=28, The_Games_People_Play=5), "Games People Play", None),
    ("Little House on the Prairie", _eng(Little_House_on_the_Prairie=45, The_Little_House_on_the_Prairie=2), None, None),
    ("Utopia", _eng(Utopia=2, The_Utopia=2), None, None),                                                       # one word: no article
    ("Overstory", _eng(Overstory=8, The_overstory=2), "The Overstory", "The Overstory"),                       # Open Library's own title has it
    ("Thursday Murder Club", _eng(Thursday_Murder_Club=4, The_Thursday_Murder_Club=3), None, "The Thursday Murder Club"),
    ("The Case-Book of Sherlock Holmes", _eng(Casebook_of_Sherlock_Holmes=79), None, None),                    # a hyphen is no other title
    ("The Dark Knight returns", _eng(Batman=9, **{"Batman, the Dark Knight Returns": 4}), None, None),
    ("Братья Карамазовы", _eng(Brothers_Karamazov=5, The_brothers_Karamazov=12), None, "The Brothers Karamazov"),
    ("How to Get Rich", _eng(Trump=23), "How to Get Rich", None),                                               # a brand is not the title
    ("Wings of Fire", _eng(Darkstalker=4), "Darkstalker", "Darkstalker"),
    ("Rayuela", _eng(Hopscotch=6), "Rayuela", "Hopscotch"),
    ("Novels (One / Two / Three)", _eng(One=4), None, None),
    ("暁の寺", _eng(**{"The Temple of Dawn.": 5}), None, "The Temple of Dawn"),                                   # a library's full stop
    ("Merciless Ones 9-Copy Display", _eng(**{"Gilded Ones #2": 5}), None, None),                              # a number in a series is no title
    ("Zombie's Excellent Adventure", _eng(**{"Diary of a Minecraft Zombie Book 17": 5}), None, None),
])
def test_a_title_is_changed_only_on_good_evidence(rules, ours, editions, work_title, wanted):
    assert rules.title_correction(ours, editions, work_title)[0] == wanted


def test_title_case_raises_first_letters_only(rules):
    assert rules.title_case("the art of war: a new translation") == "The Art of War: A New Translation"
    assert rules.title_case("Tales from a Not-So-Glam TV Star") == "Tales from a Not-So-Glam TV Star"


def _credit(lang, *keys, **more):
    return {"title": "T", "languages": [{"key": f"/languages/{lang}"}], "authors": [{"key": f"/authors/{k}"} for k in keys], **more}


@pytest.mark.parametrize("extra,kept", [
    ([_credit("fre", "A", "B")], False),                                                                   # one translation: its translator
    ([_credit("fre", "A", "B"), _credit("ger", "A", "B")], True),                                          # two languages: a co-author
    ([_credit("fre", "A", "B"), _credit("eng", "A", by_statement="William Gibson and Bruce Sterling.")], True),
    ([_credit("fre", "A", "B"), _credit("eng", "A", contributions=["Sterling, Bruce"])], True),
])
def test_a_co_author_the_english_credits_leave_out_is_not_taken_for_a_translator(rules, extra, kept):
    linked = [{"key": "/authors/A", "name": "William Gibson"}, {"key": "/authors/B", "name": "Bruce Sterling"}]
    verdict = rules.uncredited_authors([_credit("eng", "A")] * 6 + extra, {"author_key": ["A", "B"]}, linked)
    assert (len(verdict.keep) == 2) is kept


def _dated(year, pages=300, isbn="9780896086289"):
    return {"publish_date": str(year), "number_of_pages": pages, "isbn_13": [isbn]}


@pytest.mark.parametrize("year,dates,editions,wanted", [
    (2000, [2000, 2014, 2016, 2017], [_dated(2000, None), _dated(2016), _dated(2017)], 2016),                    # Girl in Pieces: a bare stub
    (2000, [2000, 2015, 2016, 2018], [_dated("2000-01-01", 448, "9786055016715"), _dated(2015)], 2015),          # The Deal: a Turkish shop date
    (2000, [2000, 2012, 2014, 2017], [_dated(2000), _dated(2014)], None),                                        # Feminism Is for Everybody
    (1997, [1997, 2004, 2005, 2006], [_dated(1997), _dated(2004)], None),                                        # The Way of the Superior Man
    (2000, [2000, 2014, 2016, 2017], None, None),                                                                # editions not read: unchanged
    (2000, [2000, 2001, 2002, 2003], [_dated(2000, None)], None),                                                # no gap: Life of Pi
    (1922, [1922, 1965, 1966, 1970], None, None),
    (1900, [1900, 1965, 1966, 1967], None, 1965),                                                                # The Source
    (1200, [1200, 1400, 1611, 1637], None, None),
])
def test_a_stray_first_date_gives_way_to_the_real_one(rules, year, dates, editions, wanted):
    doc = {"first_publish_year": year, "publish_year": dates, "edition_count": len(dates)}
    assert rules.stray_year(year, editions, doc) == wanted
    if wanted and editions:
        assert rules.new_book_year(None, editions, doc) == wanted                  # the doors use it too


@pytest.mark.parametrize("raw,wanted", [
    ("Instructions for Dancing 9-Copy Floor Display", "Instructions for Dancing"), ("Violent Ward-12 Copy Dump", "Violent Ward"),
    ("The Adventures of Sherlock Holmes [12 stories]", "The Adventures of Sherlock Holmes"), ("She Who Became the Sun Sneak Peek", "She Who Became the Sun"),
    ("The Boy from the Woods - Signed / Autographed Copy", "The Boy from the Woods"), ("Scared To Live (SIGNED)", "Scared To Live"),
    ("The Cruelty [Paperback] [Feb 02, 2017] Scott Bergstrom", "The Cruelty"), ("The The Psychiatric Interview", "The Psychiatric Interview"),
    ("Man Who Died Twice : (the Thursday Murder Club 2)", "Man Who Died Twice: (the Thursday Murder Club 2)"), ("(TM) The Bourne Sanction", "The Bourne Sanction"),
    ("Works [37 plays, 6 poems, sonnets]", "Works [37 plays, 6 poems, sonnets]"), ("Signed, Mata Hari", "Signed, Mata Hari"),
    ("The Awakening [adaptation]", "The Awakening [adaptation]"), ("Copy That", "Copy That"), ("The Displaced", "The Displaced"),
    ("Beautiful Signed Letters", "Beautiful Signed Letters")])
def test_packaging_and_library_notes_are_not_part_of_a_title(rules, raw, wanted):
    assert rules.tidy_title(raw) == wanted


def _dated(**years):
    return [{"publish_date": f"May {y[1:]}"} for y, n in years.items() for _ in range(n)]


@pytest.mark.parametrize("year, editions, real", [
    (2001, _dated(y2001=1, y2014=8, y2015=5), 2014),                             # The Blood of Olympus: one stray record
    (1900, _dated(y1900=1, y2014=1, y2015=2), 2014),                             # Leaders Eat Last: a placeholder century
    (1920, _dated(y1920=1, y1939=1, y1952=1, y1958=2), 1939),                    # Madeline: a placeholder decade
    (1967, _dated(y1967=1, y1980=6, y1981=2), 1980),                             # The Twits
    (1950, _dated(y1950=1, y1953=1, y1957=1, y1970=5), None),                    # Pebble in the Sky: a trickle after a real first edition
    (1999, _dated(y1999=1, y2000=1, y2019=4), None),                             # The Pragmatic Programmer
    (1999, _dated(y1999=2, y2004=9), None),                                      # two editions carry the date
    (2010, _dated(y2010=1, y2011=8), None),                                      # a year apart: leave it
    (2005, _dated(y2005=1), None), (2005, [], None), (None, _dated(y2005=3), None)])
def test_a_lone_first_date_before_a_run_of_editions_is_not_the_first_year(year, editions, real):
    from data import book_rules
    assert book_rules.lone_first_year(year, editions) == real


@pytest.mark.parametrize("title, reason", [
    ("Novels (Congo / Jurassic Park)", "omnibus"), ("The Red Pyramid / The Throne of Fire / The Serpent's Shadow", "omnibus"),
    ("Borderlands/La Frontera", None), ("Down Under (In a Sunburned Country)", None)])
def test_several_books_in_one_volume_are_not_a_book(title, reason):
    from data import book_rules
    assert book_rules.is_non_book(title) == reason


def test_a_first_edition_catalogued_in_full_is_believed():
    from data import book_rules
    later = _dated(y2019=3, y2024=3)
    english = [{"key": "/languages/eng"}]
    assert book_rules.lone_first_year(2015, [{"publish_date": "2015", "languages": english, "number_of_pages": 256}, *later]) is None      # Effective Python
    assert book_rules.lone_first_year(2015, [{"publish_date": "2015", "isbn_13": ["9780134034287"]}, *later]) == 2019                      # a bare record
    assert book_rules.lone_first_year(1857, [{"publish_date": "1857", "languages": english, "number_of_pages": 400, "isbn_13": ["9780316159760"]},
                                             *_dated(y2005=19)]) == 2005                                                                   # an ISBN in 1857
