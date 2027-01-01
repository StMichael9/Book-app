"""Is this request likely a person? Used only to keep crawlers and cloud servers out of the visit count (`landing_visit`).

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

RANGES = Path(__file__).with_name("datacentre_ranges.txt")        # rebuilt by `python -m data.datacentre_ranges`
# "bot" but not the phone maker Cubot. The rest are crawlers, link previews, test browsers and scripts that don't say "bot".
CRAWLER = re.compile(r"(?<!cu)bot|crawl|spider|slurp|headless|lighthouse|phantomjs|puppeteer|playwright|selenium|facebookexternalhit|"
                     r"facebookcatalog|bingpreview|web preview|inspectiontool|google-read-aloud|scrapy|^(curl|wget|python|go-http|java|okhttp|axios|node|ruby|php)\b", re.I)


@lru_cache(maxsize=1)
def _ranges() -> dict[int, tuple[list[int], list[int]]]:
    """First and last address of each range, sorted, by IP version."""
    found: dict[int, tuple[list[int], list[int]]] = {4: ([], []), 6: ([], [])}
    nets = [ipaddress.ip_network(line) for line in RANGES.read_text(encoding="utf-8").split("\n") if line and line[0] != "#"]
    for net in sorted(nets, key=lambda n: (n.version, int(n.network_address))):
        found[net.version][0].append(int(net.network_address))
        found[net.version][1].append(int(net.broadcast_address))
    return found


def in_datacentre(address: str | None) -> bool:
    try:
        ip = ipaddress.ip_address(address or "")
    except ValueError:
        return False
    ip = getattr(ip, "ipv4_mapped", None) or ip
    first, last = _ranges()[ip.version]
    at = bisect_right(first, int(ip)) - 1
    return at >= 0 and int(ip) <= last[at]


def is_person(user_agent: str | None, address: str | None) -> bool:
    return bool(user_agent and user_agent.strip()) and not CRAWLER.search(user_agent) and not in_datacentre(address)
