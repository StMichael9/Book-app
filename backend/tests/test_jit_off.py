"""The app's database connections run with JIT off (a compile of seconds on a slow CPU cost more than the query)."""
from sqlalchemy import text


def test_both_engines_open_connections_with_jit_off(app_modules):
    database = app_modules["database"]
    for target in (database.engine, database.read_engine):
        with target.connect() as connection:
            assert connection.execute(text("SHOW jit")).scalar() == "off"


def test_a_request_session_has_jit_off(client, db_session):
    assert db_session.execute(text("SHOW jit")).scalar() == "off"


def test_a_pooled_host_gets_the_setting_after_connecting_instead_of_as_a_startup_option(app_modules):
    database = app_modules["database"]
    assert "options" in database._CONNECT_ARGS or database._POOLED            # direct hosts send it at startup; pooled ones after
    assert not (database._POOLED and "options" in database._CONNECT_ARGS)       # never a startup option through the pooler
