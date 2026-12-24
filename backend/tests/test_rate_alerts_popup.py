"""Sudden-rise rate alerts (next to the existing dip alerts) and the pop-up list the app shows when it is opened.

Offline: in-memory SQLite, the app's own routes over ASGI. Needs `pip install aiosqlite httpx` (skipped without them).
Run: python -m pytest -c NUL tests/test_rate_alerts_popup.py -v
"""
import asyncio
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

pytest.importorskip("aiosqlite")
httpx = pytest.importorskip("httpx")
from sqlalchemy import select, text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import server  # noqa: E402
from database import Base, get_db  # noqa: E402
from models import Customer, Jeweller, MasterAdmin, Notification  # noqa: E402

NOW = datetime.now(timezone.utc)


def fresh_state():
    for m in ("gold", "silver"):
        server.DIP_STATE[m].clear()
        server.DIP_STATE[m].update({"peak": 0.0, "peak_at": 0.0, "fired": {}, "low": 0.0, "low_at": 0.0, "fired_up": {}})


class Web:
    def __init__(self, client, S):
        self.c, self.S = client, S
        self.owner = {"Authorization": "Bearer " + server.make_token("a1", "master_admin", {"pv": server._pw_stamp("x"), "sid": "t"}, days=1)}
        self.cust = {"Authorization": "Bearer " + server.make_token("c1", "customer", days=1)}

    async def notes(self, cid=None, ntype=None):
        async with self.S() as db:
            q = select(Notification)
            if cid:
                q = q.where(Notification.customer_id == cid)
            if ntype:
                q = q.where(Notification.type == ntype)
            return (await db.execute(q)).scalars().all()

    async def add_note(self, ntype, hours_old=0.0, read=False, title="T", cid="c1"):
        async with self.S() as db:
            n = Notification(customer_id=cid, type=ntype, title=title, message="m", read=read, created_at=NOW - timedelta(hours=hours_old))
            db.add(n)
            await db.commit()
            return n.id


def run(scenario, quiet=False):
    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
            await conn.execute(text("INSERT INTO app_settings(key, value) VALUES ('master_session', 't')"))  # the open Master Console
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            db.add(Jeweller(id="j1", business_name="Shop One", owner_name="O", phone="9000000010", email="j1@example.com", password_hash="x", status="active"))
            db.add(Jeweller(id="j2", business_name="Closed Shop", owner_name="O", phone="9000000011", email="j2@example.com", password_hash="x", status="suspended"))
            db.add(MasterAdmin(id="a1", username="boss", name="Boss", role="owner", password_hash="x"))
            db.add(Customer(id="c1", jeweller_id="j1", phone="9000000001", first_name="A", wallet_id="W1", referral_code="R1", status="active"))
            db.add(Customer(id="c2", jeweller_id="j1", phone="9000000002", first_name="B", wallet_id="W2", referral_code="R2", status="active"))
            db.add(Customer(id="c3", jeweller_id="j2", phone="9000000003", first_name="C", wallet_id="W3", referral_code="R3", status="active"))
            await db.commit()

        async def test_db():
            async with S() as db:
                yield db

        old_local, old_quiet = server.AsyncSessionLocal, server._dip_quiet_now
        server.app.dependency_overrides[get_db] = test_db
        server.AsyncSessionLocal = S
        server._dip_quiet_now = lambda cfg: quiet  # the suite must pass at any hour of the day
        fresh_state()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app, raise_app_exceptions=False), base_url="http://testserver") as client:
                await scenario(Web(client, S))
        finally:
            server.app.dependency_overrides.pop(get_db, None)
            server.AsyncSessionLocal, server._dip_quiet_now = old_local, old_quiet
            fresh_state()
            await engine.dispose()

    asyncio.run(go())


def set_low(metal, low, peak=None):
    st = server.DIP_STATE[metal]
    st["low"], st["low_at"] = low, time.time() - 60
    st["peak"], st["peak_at"] = (peak if peak is not None else low), time.time() - 3600


# ── sudden rise ──
def test_a_jump_from_the_24h_low_alerts_every_active_customer_once():
    async def s(w):
        set_low("gold", 10000.0)
        r = await server.evaluate_dip_alerts("gold", 10250.0)  # +2.5%: the 2% trigger
        assert r["triggered"] and r["direction"] == "up" and r["threshold"] == 2.0 and r["rise_pct"] == 2.5
        assert r["recipients"] == 2  # c1 and c2; c3's shop is suspended
        rows = await w.notes(ntype="price_rise")
        assert {n.customer_id for n in rows} == {"c1", "c2"}
        assert "2%" in rows[0].title and "Up" in rows[0].title
        assert not await w.notes(ntype="price_dip")
        again = await server.evaluate_dip_alerts("gold", 10260.0)  # still above 2%: cooldown, and 1% is suppressed too
        assert not again["triggered"] and len(await w.notes(ntype="price_rise")) == 2
        more = await server.evaluate_dip_alerts("gold", 10310.0)  # crosses 3%: a new, higher trigger
        assert more["triggered"] and more["threshold"] == 3.0
    run(s)


def test_a_small_move_does_not_alert_and_a_new_low_resets_the_measure():
    async def s(w):
        set_low("gold", 10000.0)
        r = await server.evaluate_dip_alerts("gold", 10050.0)  # +0.5%
        assert not r["triggered"] and r["rise_pct"] == 0.5
        r = await server.evaluate_dip_alerts("gold", 9900.0)  # new low (and a 1% dip from the 10050 high)
        assert server.DIP_STATE["gold"]["low"] == 9900.0 and r["rise_pct"] == 0.0
        assert not await w.notes(ntype="price_rise")
    run(s)


def test_dip_alerts_still_work_and_use_their_own_text():
    async def s(w):
        st = server.DIP_STATE["silver"]
        st["peak"], st["peak_at"], st["low"], st["low_at"] = 100.0, time.time() - 600, 100.0, time.time() - 600
        r = await server.evaluate_dip_alerts("silver", 97.0)  # -3%
        assert r["triggered"] and r["direction"] == "down" and r["threshold"] == 3.0
        rows = await w.notes(ntype="price_dip")
        assert len(rows) == 2 and "Dip" in rows[0].title
        assert not await w.notes(ntype="price_rise")
    run(s)


def test_rise_alerts_can_be_switched_off_and_quiet_hours_hold_them():
    async def off(w):
        await server._setting("dip_alerts", '{"rise_enabled": false}')
        set_low("gold", 10000.0)
        assert not (await server.evaluate_dip_alerts("gold", 10500.0))["triggered"]
        assert not await w.notes()
    run(off)

    async def night(w):
        set_low("gold", 10000.0)
        assert not (await server.evaluate_dip_alerts("gold", 10500.0))["triggered"]
        assert not await w.notes()
    run(night, quiet=True)


def test_a_swing_day_sends_one_alert_for_the_latest_move_not_two():
    async def s(w):
        st = server.DIP_STATE["gold"]
        st["peak"], st["peak_at"] = 10000.0, time.time() - 7200  # high two hours ago
        st["low"], st["low_at"] = 9600.0, time.time() - 600     # low ten minutes ago, now bouncing
        r = await server.evaluate_dip_alerts("gold", 9750.0)     # -2.5% from the high AND +1.56% from the low
        assert r["triggered"] and r["direction"] == "up"
        assert len(await w.notes()) == 2  # one notification each for c1 and c2
        r = await server.evaluate_dip_alerts("gold", 9750.0)
        assert not r["triggered"] and len(await w.notes()) == 2  # the dip side is quiet for the cooldown too
    run(s)


# ── Master Console ──
def test_master_saves_rise_settings_and_can_send_a_rise_alert_by_hand():
    async def s(w):
        g = (await w.c.get("/api/master/v3/dip-alerts", headers=w.owner)).json()
        assert g["config"]["rise_enabled"] is True and g["config"]["popup_enabled"] is True and g["config"]["gold_rise_thresholds"] == [1.0, 2.0, 3.0]
        assert "low" in g["status"]["gold"] and "rise_pct" in g["status"]["gold"]
        body = dict(g["config"], gold_rise_thresholds=[0.5, 99, 4], rise_enabled=True, popup_enabled=False, gold_rise_title="Up {pct}% now {rate}")
        r = await w.c.put("/api/master/v3/dip-alerts", headers=w.owner, json=body)
        assert r.status_code == 200 and r.json()["config"]["gold_rise_thresholds"] == [0.5, 4.0] and r.json()["config"]["popup_enabled"] is False
        bad = await w.c.put("/api/master/v3/dip-alerts", headers=w.owner, json=dict(body, gold_rise_thresholds=[], silver_rise_thresholds=[]))
        assert bad.status_code == 400
        ok = await w.c.put("/api/master/v3/dip-alerts", headers=w.owner, json=dict(body, rise_enabled=False, gold_rise_thresholds=[], silver_rise_thresholds=[]))
        assert ok.status_code == 200
        t = await w.c.post("/api/master/v3/dip-alerts/test", headers=w.owner, json={"metal": "gold", "pct": 2, "direction": "up"})
        assert t.status_code == 200 and t.json()["recipients"] == 2 and t.json()["direction"] == "up"
        rows = await w.notes(ntype="price_rise")
        assert len(rows) == 2 and rows[0].title.startswith("Up 2% now ")
        hist = (await w.c.get("/api/master/v3/dip-alerts", headers=w.owner)).json()["history"]
        assert hist[0]["dir"] == "up" and hist[0]["manual"] is True
        old = await w.c.post("/api/master/v3/dip-alerts/test", headers=w.owner, json={"metal": "silver", "pct": 5})  # an older panel: no direction
        assert old.status_code == 200 and old.json()["direction"] == "down"
        assert (await w.c.post("/api/master/v3/dip-alerts/test", headers=w.owner, json={"metal": "gold", "pct": 2, "direction": "sideways"})).status_code == 422
    run(s)


# ── the pop-up the app shows when it opens ──
def test_popup_lists_the_newest_unread_rate_alert_and_unread_messages_only():
    async def s(w):
        await w.add_note("price_dip", hours_old=5, title="old dip")
        new = await w.add_note("price_rise", hours_old=1, title="new rise")
        await w.add_note("price_rise", hours_old=13, title="stale rise")
        msg = await w.add_note("offer", hours_old=48, title="festival offer")
        await w.add_note("message", hours_old=200, title="too old message")
        await w.add_note("offer", hours_old=1, read=True, title="already read")
        await w.add_note("sip", hours_old=0.1, title="sip debit")       # not a pop-up kind
        await w.add_note("security", hours_old=0.1, title="mpin")       # not a pop-up kind
        await w.add_note("price_rise", hours_old=0.1, title="someone else", cid="c2")
        r = (await w.c.get("/api/notifications", headers=w.cust)).json()
        assert [p["id"] for p in r["popup"]] == [new, msg]
        assert set(r["popup"][0]) == {"id", "title", "message", "type", "created_at"}
        assert len(r["notifications"]) == 8 and r["unread_count"] == 7  # the bell list is unchanged
        await w.c.post("/api/notifications/mark-read", headers=w.cust)
        assert (await w.c.get("/api/notifications", headers=w.cust)).json()["popup"] == []
    run(s)


def test_popup_puts_the_rate_alert_first_even_when_a_message_is_newer():
    async def s(w):
        rise = await w.add_note("price_rise", hours_old=2, title="rise")
        for i in range(4):
            await w.add_note("offer", hours_old=i * 0.1, title=f"m{i}")
        r = (await w.c.get("/api/notifications", headers=w.cust)).json()
        assert [p["title"] for p in r["popup"]] == ["rise", "m0", "m1"] and r["popup"][0]["id"] == rise
    run(s)


def test_popup_is_capped_at_three_and_master_can_switch_it_off():
    async def s(w):
        for i in range(5):
            await w.add_note("offer", hours_old=i + 1, title=f"m{i}")
        r = (await w.c.get("/api/notifications", headers=w.cust)).json()
        assert [p["title"] for p in r["popup"]] == ["m0", "m1", "m2"]
        await server._setting("dip_alerts", '{"popup_enabled": false}')
        r = (await w.c.get("/api/notifications", headers=w.cust)).json()
        assert r["popup"] == [] and r["unread_count"] == 5
    run(s)
