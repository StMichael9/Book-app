"""scripts/stripe_setup.py: the plans, prices and founding coupons, made once (a rerun creates nothing), test keys only. A fake Stripe."""
import pytest


class _Err(Exception):
    pass


class FakeStripe:
    InvalidRequestError = _Err

    def __init__(self, key="sk_test_x"):
        self.api_key, self.products, self.prices, self.coupons, self.created = key, [], [], {}, []
        stripe = self

        class Product:
            @staticmethod
            def search(query):
                key = query.split("'")[3]
                return {"data": [p for p in stripe.products if p["metadata"]["bookvane"] == key]}

            @staticmethod
            def create(**kw):
                item = {"id": f"prod_{len(stripe.products)}", **kw}
                stripe.products.append(item)
                stripe.created.append("product")
                return item

        class Price:
            @staticmethod
            def list(lookup_keys, active, limit):
                return {"data": [p for p in stripe.prices if p["lookup_key"] in lookup_keys]}

            @staticmethod
            def create(**kw):
                item = {"id": f"price_{len(stripe.prices)}", **kw}
                stripe.prices.append(item)
                stripe.created.append("price")
                return item

        class Coupon:
            @staticmethod
            def retrieve(cid):
                if cid not in stripe.coupons:
                    raise _Err(cid)
                return stripe.coupons[cid]

            @staticmethod
            def create(**kw):
                stripe.coupons[kw["id"]] = kw
                stripe.created.append("coupon")
                return kw

        self.Product, self.Price, self.Coupon = Product, Price, Coupon


def test_it_makes_three_products_six_prices_and_two_coupons_once():
    from scripts import stripe_setup
    fake = FakeStripe()
    lines = stripe_setup.run(fake)
    assert sorted(fake.created) == ["coupon"] * 2 + ["price"] * 6 + ["product"] * 3
    amounts = {p["lookup_key"]: (p["unit_amount"], p["recurring"]["interval"], p["tax_behavior"], p["currency"]) for p in fake.prices}
    assert amounts["bookvane_club_plus_year"] == (7200, "year", "exclusive", "usd") and amounts["bookvane_patron_month"] == (499, "month", "exclusive", "usd")
    assert amounts["bookvane_club_large_month"] == (1500, "month", "exclusive", "usd")
    club = fake.coupons["bookvane_founding_club"]
    assert (club["amount_off"], club["duration"], club["max_redemptions"]) == (2400, "forever", 20)
    assert club["applies_to"]["products"] == [next(p["id"] for p in fake.products if p["metadata"]["bookvane"] == "club_plus")]
    assert fake.coupons["bookvane_founding_patron"]["max_redemptions"] == 50
    assert all(p["tax_code"] == "txcd_10103000" for p in fake.products)
    assert len(lines) == 8 and lines[0].startswith("STRIPE_PRICE_CLUBPLUS_MONTH=price_") and "sk_test" not in "".join(lines)
    fake.created.clear()
    assert stripe_setup.run(fake) == lines and fake.created == []                    # a rerun finds everything


def test_it_refuses_a_live_key_unless_told_and_a_price_with_other_terms():
    from scripts import stripe_setup
    with pytest.raises(SystemExit):
        stripe_setup.run(FakeStripe(key="sk_live_x"))
    fake = FakeStripe()
    stripe_setup.run(fake)
    fake.prices[0]["unit_amount"] = 900
    with pytest.raises(SystemExit):
        stripe_setup.run(fake)
