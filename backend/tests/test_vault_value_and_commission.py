"""What a customer's gold is worth in the app, and margins that an old open page must not overwrite.
In-memory database; needs `pip install aiosqlite` (skipped without it).
Run: python -m pytest -c NUL tests/test_vault_value_and_commission.py -v
"""
import os
import sys
from pathlib import Path

import pytest

pytest.importorskip("aiosqlite")
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import server  # noqa: E402
from models import Customer, Jeweller, MasterAdmin  # noqa: E402
from sqlalchemy import update  # noqa: E402
from test_redeem_pass_flow import run  # noqa: E402

BOSS = MasterAdmin(id="m1", username="boss", name="Boss", password_hash="x", role="owner")


@pytest.fixture(autouse=True)
def rates(monkeypatch):
    monkeypatch.setitem(server.PRICE, "base", 12538.4)
    monkeypatch.setitem(server.SILVER_PRICE, "base", 150.0)
    keep = dict(server.MARGINS)
    yield
    server.MARGINS.clear()
    server.MARGINS.update(keep)


async def margins(w, gold=0.0, silver=0.0, k22=0.0, k18=0.0, sell_off=3.0):
    async with w.S() as db:
        await db.execute(update(Jeweller).where(Jeweller.id == "j1").values(
            gold_commission_per_g=gold, silver_commission_per_g=silver, gold22_commission_per_g=k22, gold18_commission_per_g=k18,
            gold_sell_discount_pct=sell_off, silver_sell_discount_pct=sell_off, gold_buy_markup_pct=0.0, silver_buy_markup_pct=0.0))
        await db.commit()
    server.cache_margins(await w.one(Jeweller, id="j1"))


async def holds(w, grams, invested, silver=0.0):
    async with w.S() as db:
        await db.execute(update(Customer).where(Customer.id == "c1").values(gold_grams=grams, invested=invested, silver_grams=silver))
        await db.commit()
    return await w.call(server.vault, customer=await w.one(Customer, id="c1"))


def test_gold_bought_a_moment_ago_shows_no_loss():
    async def scenario(w):
        await margins(w, gold=100)
        v = await holds(w, 0.1535, 1940.0)  # ₹2,000 with GST at 12,638.40
        assert (v["buy_rate"], v["unrealized_pnl"], v["unrealized_pct"]) == (12638.4, 0, 0)
        assert v["current_value"] == v["total_value"] == v["holdings"]["gold"]["value"] == 1939.99
        for paid in (485.44, 970.87, 1234.56, 48543.69):  # any amount: grams are cut to 4 decimals, that is not a loss
            v = await holds(w, server.r4(paid / 12638.4), paid)
            assert (v["unrealized_pnl"], v["unrealized_pct"]) == (0, 0), paid

    run(scenario)


def test_value_follows_the_rate_up_and_down(monkeypatch):
    async def scenario(w):
        await margins(w)
        for base, pct in ((12538.4 * 1.05, 5.0), (12538.4 * 0.98, -2.0)):
            monkeypatch.setitem(server.PRICE, "base", base)
            v = await holds(w, 1.0, 12538.4)
            assert v["unrealized_pct"] == pct
            assert (v["unrealized_pnl"] > 0) == (pct > 0)

    run(scenario)


def test_silver_is_valued_at_the_buy_rate_too():
    async def scenario(w):
        await margins(w, silver=5)
        v = await holds(w, 0.0, 0.0, silver=10)
        assert v["holdings"]["silver"]["value"] == v["total_value"] == 1550.0
        assert (v["unrealized_pnl"], v["unrealized_pct"]) == (0, 0)

    run(scenario)


async def saved(w):
    j = await w.one(Jeweller, id="j1")
    return j.gold_commission_per_g, j.silver_commission_per_g, j.gold22_commission_per_g, j.gold18_commission_per_g


def body(gold, silver, was=None, k22=0, k18=0):
    return server.CommissionUpdate(gold_per_g=gold, silver_per_g=silver, gold22_per_g=k22, gold18_per_g=k18, was=was)


ZERO = {"gold_per_g": 0, "silver_per_g": 0, "gold22_per_g": 0, "gold18_per_g": 0}


def test_an_old_app_studio_page_cannot_wipe_the_commission():
    async def scenario(w):
        await margins(w, gold=100, silver=5)
        for b in (body(0, 0), body(0, 0, ZERO | {"gold_per_g": 50}), body(0, 7, ZERO)):  # page from before the fix; stale pages
            said = await w.fails(409, server.mp_pricing_set, "j1", b, admin=BOSS)
            assert "gold ₹100/g, silver ₹5/g" in said
            assert await saved(w) == (100, 5, 0, 0)
        assert server.gold_rate("j1")[0] == 12638.4  # what customers pay did not move
        assert await w.call(server.mp_pricing_set, "j1", body(100, 5), admin=BOSS) == {"ok": True}  # same values: nothing to refuse

    run(scenario)


def test_a_real_change_is_still_saved():
    async def scenario(w):
        await margins(w, gold=100, silver=5)
        shown = {"gold_per_g": 100, "silver_per_g": 5, "gold22_per_g": 0, "gold18_per_g": 0}
        await w.call(server.mp_pricing_set, "j1", body(0, 5, shown, k22=20), admin=BOSS)  # 0 on purpose is fine
        assert await saved(w) == (0, 5, 20, 0)
        assert server.gold_rate("j1")[0] == 12538.4

    run(scenario)


def test_shop_panel_saves_and_also_refuses_old_values():
    async def scenario(w):
        await margins(w)
        shop = await w.one(Jeweller, id="j1")
        r = await w.call(server.jp_commission, body(100, 5, ZERO), jeweller=shop)
        assert (r["gold_commission_per_g"], r["price"]["buy"]) == (100, 12638.4)
        await w.fails(409, server.jp_commission, body(0, 9, ZERO), jeweller=shop)
        assert (shop.gold_commission_per_g, shop.silver_commission_per_g) == (100, 5)

    run(scenario)


def test_cutting_grams_twice_takes_nothing_more():
    assert all(server.r4(n / 10000) == n / 10000 for n in range(0, 200000))
    assert (server.r4(0.03849999), server.r4(0.15349), server.r4(0.1535999)) == (0.0384, 0.1534, 0.1535)  # still cuts, never rounds up
