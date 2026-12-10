"""Seeds a fresh, local, throwaway database for the reader journeys (frontend/tests/journeys).

Run from backend/ with the same throwaway env as the CI backend job (DATABASE_URL on 127.0.0.1, IS_DEV=true):
    python ../frontend/tests/journeys/seed.py
Books come from the bundled snapshot (frontend/src/data/book-snapshot.json), whose covers ship in frontend/public/covers/snapshot.
Refuses to run against anything but a loopback database, and refuses a database that already holds books or readers.
"""
import json
import os
import sys
from pathlib import Path

from sqlalchemy.engine import make_url

HERE = Path(__file__).resolve()
BACKEND = HERE.parents[3] / "backend"
sys.path.insert(0, str(BACKEND))

url = make_url(os.environ["DATABASE_URL"])
if url.host not in ("127.0.0.1", "localhost") or os.environ.get("IS_DEV") != "true":
    raise SystemExit("Journeys seed only runs against a local throwaway database with IS_DEV=true")

from sqlalchemy import func, select  # noqa: E402

from data.taxonomy import GENRES  # noqa: E402
from database import SessionLocal  # noqa: E402
from models import Author, Book, Tag, TagType, User  # noqa: E402

SNAPSHOT = json.loads((HERE.parents[2] / "src" / "data" / "book-snapshot.json").read_text())

# A plausible genre or two for each snapshot book, so onboarding picks and "For you" have something to match.
GENRE_FOR = {
    "The Psychology of Money": ["business_money", "psychology"], "Haunting Adeline": ["romance", "thriller"],
    "Red, White & Royal Blue": ["romance"], "Hunting Adeline": ["romance", "thriller"], "The Hate U Give": ["young_adult"],
    "The 48 Laws of Power": ["self_help", "psychology"], "Can We Be Strangers Again?": ["romance"],
    "One Of Us Is Lying": ["mystery_crime", "young_adult"], "Culpa mía": ["romance"], "You've Reached Sam": ["young_adult", "fantasy"],
    "Ego is the Enemy": ["self_help"], "Rich Dad, Poor Dad": ["business_money"], "Silver Eyes": ["horror"],
    "Once Upon a Broken Heart": ["fantasy", "young_adult"], "The personal MBA": ["business_money"], "The Maddest Obsession": ["romance"],
    "Turtles All the Way Down": ["young_adult"], "Harry Potter and the Philosopher's Stone": ["fantasy", "childrens"],
    "Five Feet Apart": ["young_adult", "romance"], "The Sun is Also a Star": ["young_adult", "romance"],
    "If We Were Villains": ["mystery_crime", "literary_fiction"], "Piranesi": ["fantasy", "literary_fiction"],
    "Gideon the Ninth": ["science_fiction", "fantasy"], "A Game of Thrones": ["fantasy"], "Brutal Prince": ["romance"],
    "Glass Sword": ["fantasy", "young_adult"], "The Locked Door": ["thriller"], "The Butterfly Garden": ["thriller", "mystery_crime"],
    "The Wild Robot": ["childrens", "science_fiction"], "It": ["horror"],
}

with SessionLocal.begin() as session:
    if session.scalar(select(func.count()).select_from(Book)) or session.scalar(select(func.count()).select_from(User)):
        raise SystemExit("Journeys seed needs a fresh empty database")
    # Migrations already create the genre tags; add any that are missing.
    tags = {tag.name: tag for tag in session.scalars(select(Tag).where(Tag.type == TagType.genre))}
    for key, _label, _group in GENRES:
        if key not in tags:
            tags[key] = Tag(name=key, type=TagType.genre)
            session.add(tags[key])
    authors = {}
    for rank, item in enumerate(SNAPSHOT["items"]):
        book_authors = []
        for a in item["authors"]:
            authors.setdefault(a["name"], Author(name=a["name"]))
            book_authors.append(authors[a["name"]])
        session.add(Book(
            title=item["title"], subtitle=item.get("subtitle"), authors=book_authors,
            description=f"{item['title']} is a book by {item['authors'][0]['name']}, first published in {item['published_year']}. "
                        "This short description stands in for the real one in the local test catalogue.",
            published_year=item["published_year"], page_count=item["page_count"],
            cover_image_url=item["cover_image_url"], cover_color="#7a5c3e",
            popularity=float(1000 - rank), quality_score=90, source_id=f"journeys-{item['id']}",
            tags=[tags[key] for key in GENRE_FOR.get(item["title"], ["literary_fiction"])],
        ))
print(f"Seeded {len(SNAPSHOT['items'])} books, {len(GENRES)} genres")
