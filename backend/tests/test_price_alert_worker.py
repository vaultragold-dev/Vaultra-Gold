"""Price alerts and goals are checked on the server, so they also reach customers whose app is closed.
Offline: in-memory SQLite. Run: python -m pytest -c NUL tests/test_price_alert_worker.py -v"""
import asyncio
import os
import sys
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
from models import Alert, Customer, Goal, Jeweller, Notification  # noqa: E402


def run(scenario, monkeypatch, feed="mt5"):
    rates = {"gold": 13000.0, "silver": 150.0}
    monkeypatch.setattr(server, "gold_rate", lambda jid=None: (rates["gold"], 0))
    monkeypatch.setattr(server, "silver_rate", lambda jid=None: (rates["silver"], 0))
    monkeypatch.setitem(server.RATE_FEED, "source", feed)

    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            db.add(Jeweller(id="j1", business_name="Shop", owner_name="O", phone="9000000010", email="j@example.com", password_hash="x", status="active"))
            for cid, st in (("c1", "active"), ("gone", "deleted")):
                db.add(Customer(id=cid, jeweller_id="j1", phone=cid, wallet_id="W" + cid, referral_code="R" + cid, status=st, gold_grams=0, silver_grams=0))
            await db.commit()

        async def test_db():
            async with S() as db:
                yield db

        monkeypatch.setattr(server, "AsyncSessionLocal", S)
        server.app.dependency_overrides[get_db] = test_db
        try:
            await scenario(S, rates)
        finally:
            server.app.dependency_overrides.pop(get_db, None)
            await engine.dispose()

    asyncio.run(go())


async def notes(S):
    async with S() as db:
        return [(n.type, n.title, n.message) for n in (await db.execute(select(Notification).order_by(Notification.created_at))).scalars()]


def test_alert_fires_once_with_the_app_closed(monkeypatch):
    async def s(S, rates):
        async with S() as db:
            db.add(Alert(id="a1", customer_id="c1", jeweller_id="j1", metal="gold", target=12900))
            db.add(Alert(id="a2", customer_id="c1", jeweller_id="j1", metal="silver", target=149, alert_type="book", buy_amount=1000))
            db.add(Alert(id="a3", customer_id="gone", jeweller_id="j1", metal="gold", target=99999))
            await db.commit()
        assert await server._check_price_alerts() == 0
        rates["gold"] = 12890.5
        assert await server._check_price_alerts() == 1
        assert await server._check_price_alerts() == 0  # never twice
        rates["silver"] = 148.25
        assert await server._check_price_alerts() == 1
        got = await notes(S)
        assert [g[0] for g in got] == ["price_target"] * 2
        assert got[0][1] == "Gold is now ₹12,890.50/g" and "₹12,900.00/g is reached" in got[0][2]
        assert got[1][1] == "Silver is now ₹148.25/g" and "buy silver for ₹1,000" in got[1][2]
        async with S() as db:
            a = await db.get(Alert, "a1")
            assert a.status == "triggered" and a.triggered_price == 12890.5 and a.triggered_at
            assert (await db.get(Alert, "a3")).status == "active"
    run(s, monkeypatch)
    assert "price_target" not in server.PUSH_PREF_FOR and "goal" not in server.PUSH_PREF_FOR  # asked for by the customer: never muted
    assert server.POPUP_MAX_AGE_H["price_target"] == 12


def test_no_alert_on_a_stopped_feed_or_hidden_rates(monkeypatch):
    async def s(S, rates):
        async with S() as db:
            db.add(Alert(id="a1", customer_id="c1", jeweller_id="j1", metal="gold", target=99999))
            await db.commit()
        assert await server._check_price_alerts() == 0
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://testserver") as c:
            r = await c.post("/api/alerts/a1/trigger", headers={"Authorization": "Bearer " + server.make_token("c1", "customer", days=1)})
            assert r.json()["status"] == "active"
        server.RATE_FEED["source"] = "mt5"
        monkeypatch.setitem(server.CONTROLS["shops"], "j1", {"rates": False})
        assert await server._check_price_alerts() == 0 and await notes(S) == []
    run(s, monkeypatch, feed="offline")


def test_open_app_and_server_never_notify_twice(monkeypatch):
    async def s(S, rates):
        async with S() as db:
            db.add(Alert(id="a1", customer_id="c1", jeweller_id="j1", metal="gold", target=13500))
            await db.commit()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://testserver") as c:
            hdr = {"Authorization": "Bearer " + server.make_token("c1", "customer", days=1)}
            for _ in range(2):
                r = (await c.post("/api/alerts/a1/trigger", headers=hdr)).json()
                assert r["status"] == "triggered" and r["triggered_price"] == 13000
        assert await server._check_price_alerts() == 0 and len(await notes(S)) == 1
    run(s, monkeypatch)


def test_goal_reached_is_told_once(monkeypatch):
    async def s(S, rates):
        async with S() as db:
            db.add(Goal(id="g1", customer_id="c1", name="Wedding", target_grams=10))
            db.add(Goal(id="g2", customer_id="c1", name="Coins", target_grams=100, metal="silver"))
            (await db.get(Customer, "c1")).gold_grams = 9.99
            await db.commit()
        assert await server._check_goals() == 0
        async with S() as db:
            (await db.get(Customer, "c1")).gold_grams = 120.5  # gold never completes the silver goal
            await db.commit()
        assert await server._check_goals() == 1 and await server._check_goals() == 0
        got = await notes(S)
        assert len(got) == 1 and got[0][0] == "goal" and '"Wedding"' in got[0][2] and "120.5g of gold" in got[0][2]
    run(s, monkeypatch)
