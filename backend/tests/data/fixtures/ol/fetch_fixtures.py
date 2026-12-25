"""Fetch the Open Library fixtures the book-rules tests run on (run by hand, never in CI): python fetch_fixtures.py [slug ...]

For each work below: the search document, the work JSON and its first 100 editions, trimmed to the fields the rules read and saved as
<slug>.json. At most 3 requests a second, a generic user agent. The saved files are the truth the tests pin; re-fetching can change
them (Open Library data moves), so review the diff before committing."""
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
AGENT = "bookvane-catalogue-fixtures/1.0"
WORKS = {  # slug: (title, author)
    "great-expectations": ("Great Expectations", "Charles Dickens"), "wuthering-heights": ("Wuthering Heights", "Emily Bronte"),
    "hamlet": ("Hamlet", "William Shakespeare"), "moby-dick": ("Moby Dick", "Herman Melville"),
    "the-time-machine": ("The Time Machine", "H. G. Wells"), "animal-farm": ("Animal Farm", "George Orwell"),
    "how-to-win-friends": ("How to Win Friends and Influence People", "Dale Carnegie"), "dracula": ("Dracula", "Bram Stoker"),
    "jane-eyre": ("Jane Eyre", "Charlotte Bronte"), "pride-and-prejudice": ("Pride and Prejudice", "Jane Austen"),
    "frankenstein": ("Frankenstein", "Mary Shelley"), "a-tale-of-two-cities": ("A Tale of Two Cities", "Charles Dickens"),
    "nineteen-eighty-four": ("Nineteen Eighty-Four", "George Orwell"), "the-great-gatsby": ("The Great Gatsby", "F. Scott Fitzgerald"),
    "to-kill-a-mockingbird": ("To Kill a Mockingbird", "Harper Lee"), "the-hobbit": ("The Hobbit", "J. R. R. Tolkien"),
    "harry-potter-1": ("Harry Potter and the Philosopher's Stone", "J. K. Rowling"), "atomic-habits": ("Atomic Habits", "James Clear"),
    "sapiens": ("Sapiens", "Yuval Noah Harari"), "macbeth": ("Macbeth", "William Shakespeare"),
    "romeo-and-juliet": ("Romeo and Juliet", "William Shakespeare"), "othello": ("Othello", "William Shakespeare"),
    "middlemarch": ("Middlemarch", "George Eliot"), "crime-and-punishment": ("Crime and Punishment", "Fyodor Dostoevsky"),
    "war-and-peace": ("War and Peace", "Leo Tolstoy"), "the-little-prince": ("The Little Prince", "Antoine de Saint-Exupery"),
    "don-quixote": ("Don Quixote", "Miguel de Cervantes Saavedra"), "the-metamorphosis": ("The Metamorphosis", "Franz Kafka"),
    "dorian-gray": ("The Picture of Dorian Gray", "Oscar Wilde"), "alice": ("Alice's Adventures in Wonderland", "Lewis Carroll"),
    "treasure-island": ("Treasure Island", "Robert Louis Stevenson"), "les-miserables": ("Les Miserables", "Victor Hugo"),
    "maus": ("Maus", "Art Spiegelman"), "dune": ("Dune", "Frank Herbert"),
    "very-hungry-caterpillar": ("The Very Hungry Caterpillar", "Eric Carle"), "oliver-twist": ("Oliver Twist", "Charles Dickens"),
    # foreign-titled works whose English editions carry the English title, and retellings that borrow a famous title
    "les-trois-mousquetaires": ("Les trois Mousquetaires", "Alexandre Dumas"), "vingt-mille-lieues": ("Vingt mille lieues sous les mers", "Jules Verne"),
    "tour-du-monde": ("Le Tour du Monde en Quatre-Vingts Jours", "Jules Verne"), "monte-cristo": ("The Count of Monte Cristo", "Alexandre Dumas"),
    "retelling-monte-cristo": ("The Count of Monte Cristo", "Karen Holmes"), "retelling-around-the-world": ("Around the World", "Jane Bingham"),
    # works whose record carries another language's title, or a translator as an author (25 Dec clean-up)
    "the-alchemist": ("The Alchemist", "Paulo Coelho", "/works/OL796465W"),
    "charlie-chocolate-factory": ("Charlie and the Chocolate Factory", "Roald Dahl", "/works/OL45790W"),
    "fault-in-our-stars": ("The Fault in Our Stars", "John Green", "/works/OL16444438W"),
    "mans-search-for-meaning": ("Man's Search for Meaning", "Viktor E. Frankl", "/works/OL1268413W"),
    "before-the-coffee-gets-cold": ("Before the Coffee Gets Cold", "Toshikazu Kawaguchi", "/works/OL20019347W"),
    "normal-people": ("Normal People", "Sally Rooney", "/works/OL20150260W"),
    "educated": ("Educated", "Tara Westover", "/works/OL18139176W"),
    "good-omens": ("Good Omens", "Neil Gaiman"), "v-for-vendetta": ("V for Vendetta", "Alan Moore"),
    "zero-to-one": ("Zero to One", "Peter Thiel"), "guess-how-much": ("Guess How Much I Love You", "Sam McBratney"),
    "atomic-habits-knock-off": ("Atomic Habits", "Phil Graham"),
}
DOC_FIELDS = ("key,title,author_name,author_key,first_publish_year,number_of_pages_median,subject,language,edition_count,cover_i,"
              "publish_year,ratings_count")
EDITION_KEEP = ("key", "title", "languages", "number_of_pages", "publish_date", "authors", "contributions", "covers", "publishers",
                "physical_format", "isbn_13", "by_statement")
_last = [0.0]


def get(path: str, params: dict | None = None):
    wait = 0.34 - (time.monotonic() - _last[0])
    if wait > 0:
        time.sleep(wait)
    url = "https://openlibrary.org" + path + ("?" + urllib.parse.urlencode(params) if params else "")
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": AGENT}), timeout=40) as response:
        _last[0] = time.monotonic()
        return json.load(response)


def fetch(slug: str, title: str, author: str, key: str | None = None) -> None:
    if key is None:
        docs = get("/search.json", {"title": title, "author": author, "limit": 1, "fields": DOC_FIELDS})["docs"]
        doc = docs[0]
    else:
        doc = get("/search.json", {"q": f"key:{key}", "limit": 1, "fields": DOC_FIELDS})["docs"][0]
    work_key = doc["key"]
    work = get(f"{work_key}.json")
    editions = get(f"{work_key}/editions.json", {"limit": 100}).get("entries", [])
    out = {"slug": slug, "query": {"title": title, "author": author}, "doc": doc,
           "work": {k: work.get(k) for k in ("key", "title", "authors", "first_publish_date", "subjects", "subject_places",
                                              "subject_people", "subject_times", "type", "covers", "description")},
           "editions": [{k: e.get(k) for k in EDITION_KEEP if k in e} for e in editions]}
    (HERE / f"{slug}.json").write_text(json.dumps(out, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    print(slug, work_key, len(editions), "editions")


if __name__ == "__main__":
    wanted = sys.argv[1:] or list(WORKS)
    for slug in wanted:
        fetch(slug, *WORKS[slug])
