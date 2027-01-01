"""The visit count leaves out crawlers and data-centre traffic, and still stores nothing about anyone."""
import ipaddress
import logging

import pytest
from sqlalchemy import delete, select

SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1"
CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
HOME = "73.15.20.9"                                              # a US home broadband range
CLOUD = {"Huawei Cloud": "119.8.0.10", "PetalBot": "114.119.187.1", "Alibaba Cloud": "47.254.133.1", "Tencent Cloud": "43.134.97.1",
         "Amazon": "52.95.110.1", "Google Cloud": "34.72.0.1", "Microsoft": "20.42.0.1", "DigitalOcean": "159.89.0.1", "OVH": "149.56.150.1",
         "Hetzner": "88.198.0.1"}
RELAY = ["104.28.54.1", "140.248.20.1", "172.224.226.1"]          # iCloud Private Relay (Cloudflare, Fastly, Akamai): ordinary Safari readers


@pytest.mark.parametrize("agent", [
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Mozilla/5.0 (compatible; bingbot/2.0)",
    "Mozilla/5.0 (Linux; Android 7.0;) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; PetalBot;+https://webmaster.petalsearch.com/site/petalbot)",
    "Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2)",
    "facebookexternalhit/1.1", CHROME.replace("Chrome/", "HeadlessChrome/"), CHROME + " Chrome-Lighthouse", "curl/8.5.0", "python-requests/2.32",
    "", "  ", None])
def test_crawlers_scripts_and_a_missing_browser_name_are_not_people(agent):
    from services import real_visits
    assert not real_visits.is_person(agent, HOME)


@pytest.mark.parametrize("agent", [
    SAFARI, CHROME, "Mozilla/5.0 (Linux; Android 13; CUBOT KINGKONG 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
    SAFARI + " Instagram 361.0.0.35.82", SAFARI + " musical_ly_38.1.0 BytedanceWebview/d8a21c6", SAFARI + " [FBAN/FBIOS;FBAV/490.0]", SAFARI + " [Pinterest/iOS]"])
def test_ordinary_browsers_and_in_app_browsers_are_people(agent):
    from services import real_visits
    assert real_visits.is_person(agent, HOME)


@pytest.mark.parametrize("address", CLOUD.values(), ids=CLOUD.keys())
def test_cloud_servers_are_not_people_however_normal_their_browser_looks(address):
    from services import real_visits
    assert real_visits.in_datacentre(address) and not real_visits.is_person(CHROME, address)
    assert real_visits.in_datacentre(f"::ffff:{address}")


@pytest.mark.parametrize("address", [HOME, *RELAY, "127.0.0.1", "10.0.0.5", "2601:1c0::1", "testclient", "", None])
def test_home_and_private_relay_addresses_count_and_so_does_one_we_cannot_read(address):
    from services import real_visits
    assert not real_visits.in_datacentre(address) and real_visits.is_person(SAFARI, address)


def test_the_edges_of_a_range_are_inside_it_and_the_neighbours_outside(tmp_path, monkeypatch):
    from services import real_visits
    listing = tmp_path / "ranges.txt"
    listing.write_text("# note\n198.51.100.0/25\n203.0.113.0/24\n2001:db8::/48\n", encoding="utf-8")
    monkeypatch.setattr(real_visits, "RANGES", listing)
    real_visits._ranges.cache_clear()
    try:
        inside = ["198.51.100.0", "198.51.100.127", "203.0.113.255", "2001:db8::1"]
        outside = ["198.51.99.255", "198.51.100.128", "203.0.114.0", "0.0.0.0", "2001:db8:1::"]
        assert [real_visits.in_datacentre(a) for a in inside + outside] == [True] * 4 + [False] * 5
    finally:
        real_visits._ranges.cache_clear()


def test_the_range_list_is_whole():
    from services import real_visits
    nets = [ipaddress.ip_network(line) for line in real_visits.RANGES.read_text(encoding="utf-8").split("\n") if line and line[0] != "#"]
    assert len(nets) > 5000 and {n.version for n in nets} == {4, 6}
    assert min(n.prefixlen for n in nets if n.version == 4) >= 8          # a bad download can't swallow half the internet


@pytest.fixture()
def visits(client, db_session, app_modules):
    from services import event_counts
    table = app_modules["models"].EventCount

    def clear():
        db_session.execute(delete(table))
        db_session.commit()
        event_counts.window.reset()

    def rows():
        db_session.expire_all()
        return sorted(db_session.execute(select(table.name, table.ref, table.count)).all())

    clear()
    yield rows
    clear()


def send(app_modules, address, agent, **body):
    from fastapi.testclient import TestClient
    client = TestClient(app_modules["main"].app, client=(address, 0))
    response = client.post("/events", json={"name": "landing_visit", **body}, headers={"User-Agent": agent})
    assert response.status_code == 204 and response.content == b""          # a bot is not told it was left out


def test_only_people_reach_the_visit_count(app_modules, visits):
    send(app_modules, HOME, SAFARI, ref="tt")
    send(app_modules, RELAY[0], SAFARI)
    send(app_modules, CLOUD["Huawei Cloud"], CHROME, ref="tt")
    send(app_modules, HOME, "Mozilla/5.0 (compatible; Googlebot/2.1)")
    assert visits() == [("landing_visit", "", 1), ("landing_visit", "tt", 1)]


def test_bots_do_not_use_up_the_minute_cap(app_modules, visits, monkeypatch):
    from services import event_counts
    monkeypatch.setattr(event_counts.window, "limit", 1)
    for _ in range(3):
        send(app_modules, CLOUD["Amazon"], CHROME)
    send(app_modules, HOME, SAFARI)
    assert visits() == [("landing_visit", "", 1)]


def test_other_events_are_counted_as_before(app_modules, visits):
    send(app_modules, CLOUD["Amazon"], CHROME, name="share_click")
    assert visits() == [("share_click", "", 1)]


def test_neither_the_address_nor_the_browser_name_is_stored_or_logged_by_us(app_modules, visits, db_session, caplog):
    with caplog.at_level(logging.DEBUG):
        send(app_modules, HOME, SAFARI)
        send(app_modules, CLOUD["OVH"], CHROME)
    table = app_modules["models"].EventCount
    assert {c.name for c in table.__table__.columns} == {"day", "name", "src", "placement", "ref", "count"}
    kept = " ".join(str(v) for row in db_session.execute(select(table.__table__)).all() for v in row)
    for secret in (HOME, CLOUD["OVH"], "Mozilla", "iPhone"):
        assert secret not in kept
        assert not [r for r in caplog.records if secret in r.getMessage() and not r.name.startswith("sqlalchemy")]
