"""The cover copy job: small /store batches, a pause between calls, retries with a growing wait, and a clean stop (exit 0) after 20
failed Worker calls in a row. The Worker, Open Library and the clock are faked; nothing touches the network or a database."""
import json
import struct
import urllib.error

import pytest

from data import fill_covers


class Clock:
    def __init__(self):
        self.sleeps = []

    def __call__(self, seconds):
        self.sleeps.append(seconds)


@pytest.fixture()
def clock(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(fill_covers.time, "sleep", clock)
    return clock


def books(n):
    return [("id", str(1000 + i)) for i in range(n)]


def test_the_store_batch_is_25_with_a_half_second_pause():
    assert fill_covers.STORE_BATCH == 25 and fill_covers.STORE_PAUSE == 0.5 and fill_covers.BACKOFF == (2, 4, 8, 16)


def test_a_failed_call_is_retried_after_2_4_8_and_16_seconds_then_gives_up(monkeypatch, clock):
    calls = []

    def refuse(request, timeout=0):
        calls.append(request.full_url)
        raise urllib.error.HTTPError(request.full_url, 500, "no", {}, None)
    monkeypatch.setattr(fill_covers.urllib.request, "urlopen", refuse)
    assert fill_covers.worker_call("https://w.example", "s", "/store", b"x", "application/octet-stream") is None
    assert len(calls) == 5 and clock.sleeps == [2, 4, 8, 16]


def test_a_call_that_recovers_returns_its_answer(monkeypatch, clock):
    outcomes = [urllib.error.URLError("down"), urllib.error.URLError("down")]

    class Reply:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self, *args):
            return b'{"stored": 3}'

    def flaky(request, timeout=0):
        if outcomes:
            raise outcomes.pop()
        return Reply()
    monkeypatch.setattr(fill_covers.urllib.request, "urlopen", flaky)
    assert fill_covers.worker_call("https://w.example", "s", "/store", b"x", "application/octet-stream") == {"stored": 3}
    assert clock.sleeps == [2, 4]


def fake_world(monkeypatch, have_ok=True, store_ok=True):
    sent = {"have": 0, "store": []}

    def call(worker, secret, path, body, content_type, **kw):
        if path == "/have":
            sent["have"] += 1
            if not have_ok:
                return None
            return {"missing": json.loads(body)["items"]}
        header_length = struct.unpack(">I", body[:4])[0]
        sent["store"].append(len(json.loads(body[4:4 + header_length])))
        return {"stored": sent["store"][-1]} if store_ok else None

    monkeypatch.setattr(fill_covers, "worker_call", call)
    monkeypatch.setattr(fill_covers, "make_covers", lambda book, widths: (book, {w: b"x" * 2000 for w in widths}))
    return sent


def test_covers_go_to_the_worker_25_at_a_time_with_a_pause_after_each(monkeypatch, clock):
    sent = fake_world(monkeypatch)
    totals, stopped = fill_covers.copy(books(40), "https://w.example", "s", workers=2)
    assert stopped is None and totals["stored"] == 80                    # 40 books x 2 sizes
    assert max(sent["store"]) == 25 and sum(sent["store"]) == 80 and len(sent["store"]) == 4
    assert clock.sleeps.count(fill_covers.STORE_PAUSE) == len(sent["store"])


def test_twenty_failed_stores_in_a_row_stop_the_run_cleanly(monkeypatch, clock):
    sent = fake_world(monkeypatch, store_ok=False)
    totals, stopped = fill_covers.copy(books(400), "https://w.example", "s", workers=2)
    assert stopped and "20" in stopped and len(sent["store"]) == 20      # it did not grind on through all 800 covers
    assert totals["worker_errors"] == 20 * 25 and totals["stored"] == 0


def test_twenty_failed_have_calls_in_a_row_stop_the_run_cleanly(monkeypatch, clock):
    sent = fake_world(monkeypatch, have_ok=False)
    totals, stopped = fill_covers.copy(books(250 * 30), "https://w.example", "s", workers=2)
    assert stopped and sent["have"] == 20 and sent["store"] == []


def test_a_success_resets_the_streak(monkeypatch, clock):
    streak = fill_covers.Streak(limit=3)
    for result in (None, None, {"ok": 1}, None, None):
        streak.note(result)
    with pytest.raises(fill_covers.Stop):
        streak.note(None)


def test_main_exits_zero_with_a_summary_when_it_stops_early(monkeypatch, clock, capsys):
    class Connection:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def execute(self, sql):
            return [(f"https://covers.openlibrary.org/b/id/{1000 + i}-L.jpg",) for i in range(250 * 25)]

    class Engine:
        def connect(self):
            return Connection()

    monkeypatch.setenv("COVERS_WORKER_URL", "https://w.example")
    monkeypatch.setenv("COVERS_FILL_SECRET", "s")
    monkeypatch.setenv("CATALOGUE_DATABASE_URL", "postgresql://x/y")
    monkeypatch.setattr(fill_covers, "create_engine", lambda url: Engine())
    fake_world(monkeypatch, have_ok=False)
    assert fill_covers.main([]) == 0
    assert "stopped early" in capsys.readouterr().out
