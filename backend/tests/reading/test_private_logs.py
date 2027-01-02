import logging

import pytest
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError


def test_private_search_values_are_redacted_from_access_logs(app_modules):
    filter_record = app_modules["main"].PrivateQueryLogFilter()
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1", "GET", "/me/library?q=private-reader-context&facet=want", "1.1", 200), None)
    assert filter_record.filter(record)
    assert "private-reader-context" not in record.getMessage()
    assert '/me/library HTTP/1.1' in record.getMessage()


@pytest.mark.parametrize("target,page", [("/books?book=what-i-typed&page=2", "/books"), ("/autocomplete/books?q=what-i-typed", "/autocomplete/books"),
                                         ("/books/7", "/books/7")])
def test_a_public_search_is_logged_as_the_page_only(app_modules, target, page):
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d', ("127.0.0.1", "GET", target, "1.1", 200), None)
    assert app_modules["main"].PrivateQueryLogFilter().filter(record)
    assert f'"GET {page} HTTP/1.1" 200' in record.getMessage() and "what-i-typed" not in record.getMessage()


def test_a_failed_search_does_not_put_its_words_in_the_error(app_modules):
    for engine in (app_modules["database"].engine, app_modules["database"].read_engine):
        with pytest.raises(SQLAlchemyError) as caught, engine.connect() as connection:
            connection.execute(text("SELECT :word, 1 / 0"), {"word": "what-i-typed"})
        assert "what-i-typed" not in str(caught.value)
