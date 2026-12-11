"""T95: the fixtures never wipe a database that is not the test database, whatever order the modules were imported in."""
import os

import pytest
from sqlalchemy import create_engine

import models  # noqa: F401  (imported at the top on purpose: this used to bind the app database before the fixtures ran)
from conftest import refuse_non_test_engine
import database


def test_a_module_that_imports_models_first_is_bound_to_the_test_database():
    refuse_non_test_engine(database.engine, os.environ["TEST_DATABASE_URL"])


def test_the_guard_refuses_an_engine_on_another_database():
    other = create_engine("postgresql+psycopg2://u:p@localhost:55431/bookvane_dev")
    with pytest.raises(pytest.fail.Exception, match="Refusing to wipe"):
        refuse_non_test_engine(other, os.environ["TEST_DATABASE_URL"])
