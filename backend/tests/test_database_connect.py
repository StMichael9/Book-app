def test_database_connections_have_a_timeout_and_keepalives(app_modules):
    database = app_modules["database"]
    args = database._CONNECT_ARGS
    assert args["connect_timeout"] == 5 and args["keepalives"] == 1


def test_a_slow_connect_is_logged(app_modules, caplog):
    import logging
    database = app_modules["database"]
    with caplog.at_level(logging.WARNING, logger="bookvane.db"):
        database._read_engine.dispose()
        original = database.time.monotonic
        ticks = iter([100.0, 102.5])
        database.time.monotonic = lambda: next(ticks, 102.5)
        try:
            with database._read_engine.connect():
                pass
        finally:
            database.time.monotonic = original
    assert "slow database connect (read pool): 2.5 s" in caplog.text
