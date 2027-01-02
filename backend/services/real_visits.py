"""Is this request likely a person? Keeps crawlers and cloud servers out of the visit count (`landing_visit`), and turns away the one
robot that kept the database awake all day (`TurnAwayRobot`).

The browser name and the address are looked at in memory for the one decision and then dropped: neither is stored, logged or passed on.
A reader behind a VPN that runs in a data centre is not counted either; that is the price of a count that isn't mostly bots.
When the address can't be read the visit counts.
"""
from __future__ import annotations

import ipaddress
import re
from bisect import bisect_right
from functools import lru_cache
from pathlib import Path

from starlette.responses import JSONResponse

RANGES = Path(__file__).with_name("datacentre_ranges.txt")        # both rebuilt by `python -m data.datacentre_ranges`
BLOCKED = Path(__file__).with_name("blocked_ranges.txt")
# "bot" but not the phone maker Cubot. The rest are crawlers, link previews, test browsers and scripts that don't say "bot".
CRAWLER = re.compile(r"(?<!cu)bot|crawl|spider|slurp|headless|lighthouse|phantomjs|puppeteer|playwright|selenium|facebookexternalhit|"
                     r"facebookcatalog|bingpreview|web preview|inspectiontool|google-read-aloud|scrapy|^(curl|wget|python|go-http|java|okhttp|axios|node|ruby|php)\b", re.I)


@lru_cache(maxsize=2)
def _ranges(listing: Path) -> dict[int, tuple[list[int], list[int]]]:
    """First and last address of each range, sorted, by IP version."""
    found: dict[int, tuple[list[int], list[int]]] = {4: ([], []), 6: ([], [])}
    nets = [ipaddress.ip_network(line) for line in listing.read_text(encoding="utf-8").split("\n") if line and line[0] != "#"]
    for net in sorted(nets, key=lambda n: (n.version, int(n.network_address))):
        found[net.version][0].append(int(net.network_address))
        found[net.version][1].append(int(net.broadcast_address))
    return found


def in_datacentre(address: str | None) -> bool:
    return _listed(address, RANGES)


def _listed(address: str | None, listing: Path) -> bool:
    try:
        ip = ipaddress.ip_address(address or "")
    except ValueError:
        return False
    ip = getattr(ip, "ipv4_mapped", None) or ip
    first, last = _ranges(listing)[ip.version]
    at = bisect_right(first, int(ip)) - 1
    return at >= 0 and int(ip) <= last[at]


def is_person(user_agent: str | None, address: str | None) -> bool:
    return bool(user_agent and user_agent.strip()) and not CRAWLER.search(user_agent) and not in_datacentre(address)


PETAL = re.compile(r"petalbot|aspiegel", re.I)


class TurnAwayRobot:
    """Huawei's search robot opened a page every two or three minutes, day and night, so the database never slept and January's free
    hours were running out (1 Jan 2027). robots.txt asks it to stay away; this turns it away before anything touches the database.

    Sign-in stays open and anyone signed in gets through, so a reader on a Huawei connection can still use Bookvane."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"] != "/livez" and not scope["path"].startswith("/auth/"):
            headers = {name: value for name, value in scope["headers"] if name in (b"user-agent", b"cookie")}
            cookies = headers.get(b"cookie", b"")
            if b"access_token=" not in cookies and b"refresh_token=" not in cookies:
                client = scope.get("client")
                if PETAL.search(headers.get(b"user-agent", b"").decode("latin-1")) or _listed(client[0] if client else None, BLOCKED):
                    return await JSONResponse({"detail": "Robots from this network are not allowed."}, status_code=403)(scope, receive, send)
        await self.app(scope, receive, send)
