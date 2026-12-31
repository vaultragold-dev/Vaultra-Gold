"""GST on a purchase in rupees: 3% of the metal value (not of the total), the same sums the app shows.
In-memory database; needs `pip install aiosqlite` (skipped without it).
Run: python -m pytest -c NUL tests/test_gst_split.py -v
"""
import datetime as dt
from types import SimpleNamespace

import pytest

pytest.importorskip("aiosqlite")
from test_vault_value_and_commission import box, empty, margins, rates, run, server  # noqa: E402,F401
from models import SIP, Customer, Order, Quote, Transaction  # noqa: E402


@pytest.fixture(autouse=True)
def shop_open(monkeypatch):
    async def no_gateway(jid):
        return None
    monkeypatch.setattr(server, "_pay_cfg", no_gateway)
    monkeypatch.setattr(server, "ALLOW_MOCK_PAYMENTS", True)
    monkeypatch.setitem(server.RATE_FEED, "source", "test")
    monkeypatch.setattr(server, "now_utc", lambda: dt.datetime.now(dt.timezone.utc).replace(tzinfo=None))  # sqlite keeps no time zone


def test_split_is_three_percent_of_the_metal_value():
    assert server.split_gst(2000) == (1941.75, 58.25)
    assert server.split_gst(1030) == (1000.0, 30.0)
    assert server.split_gst(200000) == (194174.76, 5825.24)
    for paise in list(range(100, 60000, 7)) + list(range(60000, 20000001, 99991)):
        total = paise / 100
        value, gst = server.split_gst(total)
        assert round(value + gst, 2) == total and abs(gst - value * 0.03) <= 0.0102, (total, value, gst)


async def order(w, mode, value, metal="gold"):
    rate = (server.silver_rate if metal == "silver" else server.gold_rate)("j1")[0]
    qid = server.uuid.uuid4().hex
    async with w.S() as db:
        db.add(Quote(id=qid, jeweller_id="j1", metal=metal, buy=rate, sell=rate, expires_at=server.now_utc() + dt.timedelta(minutes=2)))
        await db.commit()
    out = await w.call(server.buy, server.BuyRequest(quote_id=qid, mode=mode, value=value), SimpleNamespace(headers={}, client=None),
                       customer=await w.one(Customer, id="c1"))
    o = await w.one(Order, id=out["id"])
    assert (o.amount, o.gst, o.total, o.grams) == (out["amount"], out["gst"], out["total"], out["grams"])
    return out


def test_buying_in_rupees_and_in_grams(monkeypatch):
    async def scenario(w):
        box(monkeypatch, mt5=12369.1)
        await margins(w)
        o = await order(w, "rupees", 2000)
        assert (o["amount"], o["gst"], o["total"], o["grams"]) == (1941.75, 58.25, 2000, 0.1569)
        o = await order(w, "grams", 1)  # unchanged: GST comes on top
        assert (o["amount"], o["gst"], o["total"], o["grams"]) == (12369.1, 371.07, 12740.17, 1.0)
        o = await order(w, "rupees", 5000, metal="silver")
        assert (o["metal"], o["amount"], o["gst"], o["total"], o["grams"]) == ("silver", 4854.37, 145.63, 5000, server.r4(4854.37 / 150))

    run(scenario)


def test_sip_instalment_uses_the_same_split(monkeypatch):
    async def scenario(w):
        await empty(w)
        box(monkeypatch, mt5=12369.1)
        await margins(w)
        async with w.S() as db:
            sip = SIP(id="s1", customer_id="c1", jeweller_id="j1", amount=2000.0, frequency="monthly", status="active", metal="gold")
            db.add(sip)
            await db.flush()
            await server._sip_debit(db, sip, await db.get(Customer, "c1"), method="mock")
            await db.commit()
        t, c = await w.one(Transaction, type="sip"), await w.one(Customer, id="c1")
        assert (t.amount, t.gst, t.total, t.grams) == (1941.75, 58.25, 2000, 0.1569)
        assert (c.invested, c.gold_grams) == (1941.75, 0.1569)

    run(scenario)
