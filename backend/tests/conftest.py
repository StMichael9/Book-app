from __future__ import annotations

import os
import sys
from pathlib import Path
from sqlalchemy.engine import make_url

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, event, select, text
from sqlalchemy.orm import Session


PROJECT_ROOT = Path(__file__).resolve().parents[1]

if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))


def _resolve_test_database_url() -> str | None:
    return os.getenv("TEST_DATABASE_URL")


# A test module may `import models` / `import database` at its top; that binds the engine at collection time, before any fixture
# runs. Point the app at the test database now, so no import order can bind the app (dev) database.
APP_DATABASE_URL = os.getenv("DATABASE_URL")   # the configured application database, kept for the "not the app database" check
if _resolve_test_database_url():
    os.environ["DATABASE_URL"] = _resolve_test_database_url()
# The same goes for the settings: `database.settings` is read when `database` is first imported, which a test module can do at
# collection. The lookup worker must be off then too (tests drive the queue directly), or every TestClient starts a background
# thread whose statements are counted by the statement-count tests, whose row locks deadlock with the test's own transaction, and
# whose module-level event is torn down under a second client (AttributeError at teardown). Setting it only inside the `app_modules`
# fixture was too late whenever another module had already imported `database`.
os.environ["CATALOGUE_WORKER_ENABLED"] = "false"


def refuse_non_test_engine(engine, test_database_url: str) -> None:
    """Fails the run when `engine` is not the test database (host, port, name): called before the fixtures delete anything."""
    bound, wanted = engine.url, make_url(test_database_url)
    if (bound.host, bound.port, bound.database) != (wanted.host, wanted.port, wanted.database):
        pytest.fail(f"Refusing to wipe tables: the app engine is bound to {bound.host}:{bound.port}/{bound.database}, not the test database.")


def pytest_configure(config):
    config.addinivalue_line("markers", "perf: wall-clock performance test; CI runs `pytest -m \"not perf\"` (shared runners are too noisy), the laptop runs it")


def pytest_collection_modifyitems(config, items):
    # CI splits the suite over parallel jobs, each with its own throwaway Postgres: BACKEND_SHARD="1/2" keeps the tests whose id hashes
    # to that slot. The hash is stable, so a test always lands in the same shard. Unset (the laptop), everything runs.
    shard = os.getenv("BACKEND_SHARD")
    if not shard:
        return
    import zlib

    index, total = (int(part) for part in shard.split("/"))
    keep, drop = [], []
    for item in items:
        (keep if zlib.crc32(item.nodeid.encode()) % total == index - 1 else drop).append(item)
    if drop:
        config.hook.pytest_deselected(items=drop)
        items[:] = keep


MIGRATION_TRIGGERS = (
    "bookvane_library_compatibility",
    "bookvane_import_entry_removal",
    "bookvane_import_attempt_removal",
)


def missing_migration_objects(connection) -> list[str]:
    if connection.execute(text("SELECT to_regclass('alembic_version')")).scalar() is None:
        return ["table alembic_version"]
    present = set(connection.execute(
        text("SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname = ANY(:names)"),
        {"names": list(MIGRATION_TRIGGERS)},
    ).scalars())
    return [f"trigger {name}" for name in MIGRATION_TRIGGERS if name not in present]


@pytest.fixture(scope="session")
def test_database_url() -> str:
    database_url = _resolve_test_database_url()
    if not database_url:
        pytest.skip(
            "Set TEST_DATABASE_URL to a disposable, separately credentialed database before running tests."
        )
    if os.getenv("BOOKVANE_TEST_DB_ISOLATED") != "yes":
        pytest.fail("Set BOOKVANE_TEST_DB_ISOLATED=yes only after verifying the disposable test database.")
    test_url = make_url(database_url)
    if not test_url.database or "test" not in test_url.database.lower():
        pytest.fail("The test database name must contain 'test'.")
    production_url = APP_DATABASE_URL
    if production_url:
        live_url = make_url(production_url)
        if (test_url.host, test_url.port, test_url.database) == (
            live_url.host, live_url.port, live_url.database
        ):
            pytest.fail("TEST_DATABASE_URL resolves to the configured application database.")
    engine = create_engine(database_url)
    try:
        with engine.connect() as connection:
            missing = missing_migration_objects(connection)
    finally:
        engine.dispose()
    if missing:
        pytest.fail(
            "TEST_DATABASE_URL is not migrated to Alembic head; run alembic upgrade head against it "
            f"(missing: {', '.join(missing)})."
        )
    return database_url


@pytest.fixture(scope="session")
def app_modules(test_database_url: str):
    os.environ["DATABASE_URL"] = test_database_url
    os.environ["IS_DEV"] = "true"
    os.environ["CATALOGUE_WORKER_ENABLED"] = "false"  # tests drive the queue directly; no background task

    import database
    import main
    import models

    return {
        "database": database,
        "main": main,
        "models": models,
    }


@pytest.fixture()
def db_session(app_modules) -> Session:
    database = app_modules["database"]
    models = app_modules["models"]
    refuse_non_test_engine(database.engine, os.environ["TEST_DATABASE_URL"])

    with database.engine.begin() as connection:
        connection.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
    database.Base.metadata.create_all(bind=database.engine)

    session = database.SessionLocal()

    # Catalogue deletion is now restricted while any reader entry refers to it.
    # These rows belong only to the explicitly isolated test database.
    session.execute(delete(models.UserBook))
    session.execute(delete(models.Book))
    session.execute(delete(models.Author))
    session.execute(delete(models.Tag))
    session.commit()

    authors = {
        "rowling": models.Author(name="J.K. Rowling"),
        "tolkien": models.Author(name="J.R.R. Tolkien"),
        "stoker": models.Author(name="Bram Stoker"),
        "gaiman": models.Author(name="Neil Gaiman"),
        "pratchett": models.Author(name="Terry Pratchett"),
    }

    tags = {
        "fantasy": models.Tag(name="fantasy", type=models.TagType.genre),
        "magic": models.Tag(name="magic", type=models.TagType.theme),
        "epic": models.Tag(name="epic", type=models.TagType.theme),
        "horror": models.Tag(name="horror", type=models.TagType.genre),
        "gothic": models.Tag(name="gothic", type=models.TagType.theme),
        "humor": models.Tag(name="humor", type=models.TagType.mood),
    }

    books = {
        "harry": models.Book(
            title="Harry Potter and the Sorcerer's Stone",
            subtitle=None,
            description="A young wizard starts his education.",
            published_year=1997,
            page_count=309,
            cover_image_url="https://covers.example/seed.jpg",
        ),
        "fellowship": models.Book(
            title="The Fellowship of the Ring",
            subtitle=None,
            description="The first part of the journey to destroy the ring.",
            published_year=1954,
            page_count=423,
            cover_image_url="https://covers.example/seed.jpg",
        ),
        "dracula": models.Book(
            title="Dracula",
            subtitle=None,
            description="A gothic horror novel.",
            published_year=1897,
            page_count=418,
            cover_image_url="https://covers.example/seed.jpg",
        ),
        "good_omens": models.Book(
            title="Good Omens",
            subtitle=None,
            description="An apocalypse comedy with two authors.",
            published_year=1990,
            page_count=288,
            cover_image_url="https://covers.example/seed.jpg",
        ),
        "unknown_year": models.Book(
            title="The Lost Codex",
            subtitle=None,
            description="A deliberately yearless fixture.",
            published_year=None,
            page_count=123,
            cover_image_url="https://covers.example/seed.jpg",
        ),
    }

    books["harry"].authors.append(authors["rowling"])
    books["harry"].tags.extend([tags["fantasy"], tags["magic"]])

    books["fellowship"].authors.append(authors["tolkien"])
    books["fellowship"].tags.extend([tags["fantasy"], tags["epic"]])

    books["dracula"].authors.append(authors["stoker"])
    books["dracula"].tags.extend([tags["horror"], tags["gothic"]])

    books["good_omens"].authors.extend([authors["gaiman"], authors["pratchett"]])
    books["good_omens"].tags.extend([tags["fantasy"], tags["humor"], tags["epic"]])

    books["unknown_year"].authors.append(authors["stoker"])
    books["unknown_year"].tags.append(tags["gothic"])

    session.add_all([*authors.values(), *tags.values(), *books.values()])
    session.commit()

    # Discover chooses from an index of the catalogue kept in memory; here every commit may have changed the catalogue.
    from services import pick_index, problems
    problems._start = lambda _work: None       # no saving on another thread while a test counts statements; problem tests call save()
    problems._held.clear()
    forget = lambda _session: pick_index.reset()
    forget(session)
    event.listen(session, "after_commit", forget)
    try:
        yield session
    finally:
        event.remove(session, "after_commit", forget)
        session.close()


@pytest.fixture()
def seeded_books(db_session: Session, app_modules) -> dict[str, object]:
    models = app_modules["models"]
    books = db_session.execute(select(models.Book)).scalars().all()
    return {book.title: book for book in books}


@pytest.fixture()
def client(app_modules, db_session: Session):
    database = app_modules["database"]
    main = app_modules["main"]

    def override_get_db():
        yield db_session

    main.app.dependency_overrides[database.get_db] = override_get_db
    from services import catalogue_cache
    catalogue_cache.clear()  # each test seeds its own catalogue; nothing may carry over

    try:
        with TestClient(main.app) as test_client:
            yield test_client
    finally:
        main.app.dependency_overrides.clear()
