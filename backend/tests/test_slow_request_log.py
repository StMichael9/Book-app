"""Requests slower than two seconds are logged as one line: method, path template, status, milliseconds."""
import logging
import time


def test_a_slow_handler_is_logged_by_template_and_a_fast_one_is_not(client, app_modules, caplog, monkeypatch):
    main = app_modules["main"]
    monkeypatch.setattr(main, "SLOW_REQUEST_SECONDS", 0.5)

    @main.app.get("/_slow_test/{item_id}")
    def slow(item_id: int):
        time.sleep(0.7 if item_id == 7 else 0)
        return {"ok": True}

    with caplog.at_level(logging.WARNING, logger="bookvane.slow"):
        assert client.get("/_slow_test/0?secret=abc").status_code == 200
        assert not [r for r in caplog.records if r.name == "bookvane.slow"]
        assert client.get("/_slow_test/7?secret=abc").status_code == 200
    lines = [r.getMessage() for r in caplog.records if r.name == "bookvane.slow"]
    assert len(lines) == 1
    assert lines[0].startswith("slow request GET /_slow_test/{item_id} 200 ")
    assert "secret" not in lines[0] and "/7" not in lines[0]
