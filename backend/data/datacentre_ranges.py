"""Rebuilds `services/datacentre_ranges.txt`: the address ranges of cloud and hosting companies, whose traffic is not counted as a visit,
and `services/blocked_ranges.txt`: Huawei's part of them, which the server turns away.

    python -m data.datacentre_ranges

Asks RIPEstat (public routing data, no key) which ranges each network below announces. Run by hand when bots show up in the visit
count again; it stops without writing if any network comes back empty. Takes under a minute.

Left out on purpose: Cloudflare (13335), Fastly (54113) and Akamai (36183, 20940). iCloud Private Relay sends ordinary Safari
readers through them.
"""
from __future__ import annotations

import ipaddress
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

OUT = Path(__file__).resolve().parents[1] / "services" / "datacentre_ranges.txt"
BLOCKED_OUT = OUT.with_name("blocked_ranges.txt")
URL = "https://stat.ripe.net/data/announced-prefixes/data.json"
NETWORKS = {
    136907: "Huawei Cloud", 55990: "Huawei Cloud", 265443: "Huawei Cloud", 45102: "Alibaba Cloud", 37963: "Alibaba Cloud",
    132203: "Tencent Cloud", 45090: "Tencent Cloud", 396986: "ByteDance", 138699: "ByteDance",
    16509: "Amazon", 14618: "Amazon", 396982: "Google Cloud", 8075: "Microsoft", 31898: "Oracle Cloud",
    14061: "DigitalOcean", 63949: "Linode", 20473: "Vultr", 16276: "OVH", 24940: "Hetzner", 213230: "Hetzner", 212317: "Hetzner",
    51167: "Contabo", 12876: "Scaleway", 60781: "Leaseweb", 28753: "Leaseweb", 30633: "Leaseweb", 7203: "Leaseweb",
}


def announced(asn: int) -> list[str]:
    response = requests.get(URL, params={"resource": f"AS{asn}"}, timeout=50, headers={"User-Agent": "Mozilla/5.0 (compatible; range-list)"})
    response.raise_for_status()
    return [item["prefix"] for item in response.json()["data"]["prefixes"]]


def merge(prefixes: list[str]) -> list[str]:
    """The same addresses in as few ranges as possible, IPv4 first."""
    nets = [ipaddress.ip_network(p) for p in prefixes]
    return [str(n) for v in (4, 6) for n in ipaddress.collapse_addresses([n for n in nets if n.version == v])]


def main() -> int:
    with ThreadPoolExecutor(6) as pool:
        found = dict(zip(NETWORKS, pool.map(announced, NETWORKS)))
    empty = [asn for asn, prefixes in found.items() if not prefixes]
    if empty:
        print(f"No ranges for {empty}: nothing written")
        return 1
    ranges = merge([p for prefixes in found.values() for p in prefixes])
    blocked = merge([p for asn, prefixes in found.items() if NETWORKS[asn] == "Huawei Cloud" for p in prefixes])
    for path, lines in ((OUT, ranges), (BLOCKED_OUT, blocked)):
        path.write_text("# Made by `python -m data.datacentre_ranges`. Do not edit by hand.\n" + "\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print({NETWORKS[a] + f" {a}": len(p) for a, p in found.items()}, len(ranges), "ranges written,", len(blocked), "blocked")
    return 0


if __name__ == "__main__":
    sys.exit(main())
