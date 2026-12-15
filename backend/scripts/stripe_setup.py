"""Create Bookvane's plans in Stripe (pricing build, 15 Dec). Michael runs this once; safe to run again (finds what exists).

    cd backend
    $env:STRIPE_SECRET_KEY = "sk_test_..."      # set it in your own terminal; this script never prints it
    python -m scripts.stripe_setup              # test mode; --live only after the launch-rules checklist passes

What it makes:
- Products: Club Plus, Club Large, Patron. Tax code: software as a service, personal use (txcd_10103000), so Stripe Tax can work.
- Prices in USD, tax added on top (tax_behavior "exclusive"; the pricing page says "plus tax"):
  Club Plus $8/month and $72/year, Club Large $15/month and $144/year, Patron $4.99/month and $49/year.
- Coupons, forever: founding club $24 off (Club Plus only, so $72 becomes $48), max 20; founding Patron $1 off (Patron only), max 50.

Existing prices and coupons are found by their lookup key / id, so a rerun creates nothing new. A price's amount or tax behaviour can't be
changed in Stripe: if one is wrong, archive it in the dashboard and run this again. At the end it prints the lines for Render.
"""
from __future__ import annotations

import argparse
import os
import sys

TAX_CODE = "txcd_10103000"          # Software as a service (SaaS), personal use
PRODUCTS = {"club_plus": "Bookvane Club Plus", "club_large": "Bookvane Club Large", "patron": "Bookvane Patron"}
PRICES = [  # (product, interval, cents, lookup key, Render variable)
    ("club_plus", "month", 800, "bookvane_club_plus_month", "STRIPE_PRICE_CLUBPLUS_MONTH"),
    ("club_plus", "year", 7200, "bookvane_club_plus_year", "STRIPE_PRICE_CLUBPLUS_YEAR"),
    ("club_large", "month", 1500, "bookvane_club_large_month", "STRIPE_PRICE_CLUBLARGE_MONTH"),
    ("club_large", "year", 14400, "bookvane_club_large_year", "STRIPE_PRICE_CLUBLARGE_YEAR"),
    ("patron", "month", 499, "bookvane_patron_month", "STRIPE_PRICE_PATRON_MONTH"),
    ("patron", "year", 4900, "bookvane_patron_year", "STRIPE_PRICE_PATRON_YEAR"),
]
COUPONS = [  # (id, product, cents off, max redemptions, name, Render variable)
    ("bookvane_founding_club", "club_plus", 2400, 20, "Founding club", "STRIPE_COUPON_FOUNDING_CLUB"),
    ("bookvane_founding_patron", "patron", 100, 50, "Founding Patron", "STRIPE_COUPON_FOUNDING_PATRON"),
]


def _product(stripe, key: str, name: str) -> str:
    found = stripe.Product.search(query=f"metadata['bookvane']:'{key}'")["data"]
    if found:
        return found[0]["id"]
    return stripe.Product.create(name=name, tax_code=TAX_CODE, metadata={"bookvane": key})["id"]


def _price(stripe, product_id: str, interval: str, cents: int, lookup: str) -> str:
    found = stripe.Price.list(lookup_keys=[lookup], active=True, limit=1)["data"]
    if found:
        price = found[0]
        if price["unit_amount"] != cents or price["currency"] != "usd" or price["tax_behavior"] != "exclusive":
            raise SystemExit(f"Price {lookup} exists with other terms; archive it in the dashboard, then run this again.")
        return price["id"]
    return stripe.Price.create(product=product_id, unit_amount=cents, currency="usd", recurring={"interval": interval},
                               tax_behavior="exclusive", lookup_key=lookup)["id"]


def _coupon(stripe, coupon_id: str, product_id: str, cents: int, limit: int, name: str) -> str:
    try:
        return stripe.Coupon.retrieve(coupon_id)["id"]
    except stripe.InvalidRequestError:
        return stripe.Coupon.create(id=coupon_id, amount_off=cents, currency="usd", duration="forever", max_redemptions=limit, name=name,
                                    applies_to={"products": [product_id]})["id"]


def run(stripe, live: bool = False) -> list[str]:
    key = stripe.api_key or ""
    if not key.startswith(("sk_test_", "rk_test_")) and not live:
        raise SystemExit("This is not a test-mode key. Use a test key, or --live once the launch-rules checklist has passed.")
    products = {key_: _product(stripe, key_, name) for key_, name in PRODUCTS.items()}
    lines = [f"{env}={_price(stripe, products[p], interval, cents, lookup)}" for p, interval, cents, lookup, env in PRICES]
    lines += [f"{env}={_coupon(stripe, cid, products[p], cents, limit, name)}" for cid, p, cents, limit, name, env in COUPONS]
    return lines


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--live", action="store_true", help="allow a live key (only after the launch-rules checklist passes)")
    args = parser.parse_args()
    key = os.environ.get("STRIPE_SECRET_KEY", "")
    if not key:
        sys.exit("Set STRIPE_SECRET_KEY in this terminal first.")
    import stripe
    stripe.api_key = key
    lines = run(stripe, live=args.live)
    print("Set these on the Render API service (Environment):")
    for line in lines:
        print("  " + line)


if __name__ == "__main__":
    main()
