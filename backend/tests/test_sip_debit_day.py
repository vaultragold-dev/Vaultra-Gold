"""The customer chooses the date of the later SIP instalments (1-25 of the month, or a day of the week).
Offline: in-memory SQLite. Run: python -m pytest -c NUL tests/test_sip_debit_day.py -v"""
import asyncio
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

pytest.importorskip("aiosqlite")
httpx = pytest.importorskip("httpx")
from sqlalchemy import text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import server  # noqa: E402
from database import Base, get_db  # noqa: E402
from models import SIP, Customer, Jeweller  # noqa: E402

IST = server.MARKET_TZ
HDR = {"Authorization": "Bearer " + server.make_token("c1", "customer", days=1)}


def ist(*a):
    return datetime(*a, tzinfo=IST)


def test_first_debit_is_on_the_chosen_date_of_the_next_month_or_week():
    f = server._sip_first_debit
    assert f("monthly", 5, ist(2027, 1, 1, 9)).astimezone(IST) == ist(2027, 2, 5, 10)
    assert f("monthly", 25, ist(2027, 1, 31, 23, 59)).astimezone(IST) == ist(2027, 2, 25, 10)
    assert f("monthly", 1, ist(2027, 12, 31, 0, 5)).astimezone(IST) == ist(2028, 1, 1, 10)  # 18:35 UTC of the 30th
    assert f("weekly", 0, ist(2027, 1, 1, 12)).astimezone(IST) == ist(2027, 1, 4, 10)       # Friday -> Monday
    assert f("weekly", 6, ist(2027, 1, 4, 12)).astimezone(IST) == ist(2027, 1, 17, 10)      # Monday -> Sunday of next week


def test_one_debit_per_month_or_week_for_years():
    """A UPI mandate allows one debit per period; the joining payment counts as the first one."""
    start = ist(2027, 1, 1, 0, 10)
    for days in range(0, 400, 7):
        joined = start + timedelta(days=days)
        for day in (1, 15, 25):
            months, d = [(joined.year, joined.month)], server._sip_first_debit("monthly", day, joined)
            for _ in range(26):
                loc = d.astimezone(IST)
                assert (loc.day, loc.hour) == (day, 10)
                months.append((loc.year, loc.month))
                d = server._sip_first_debit("monthly", day, d + timedelta(hours=(months[-1][1] % 4) * 24))  # some debits are days late
            n = [y * 12 + m for y, m in months]
            assert [b - a for a, b in zip(n, n[1:])] == [1] * 26
        for wd in range(7):
            weeks, d = [joined.date() - timedelta(days=joined.weekday())], server._sip_first_debit("weekly", wd, joined)
            for _ in range(10):
                loc = d.astimezone(IST)
                assert loc.weekday() == wd
                weeks.append(loc.date() - timedelta(days=wd))
                d = server._sip_first_debit("weekly", wd, d)
            assert {(b - a).days for a, b in zip(weeks, weeks[1:])} == {7}


def run(scenario, monkeypatch):
    monkeypatch.setattr(server, "ALLOW_MOCK_PAYMENTS", True)
    monkeypatch.setitem(server.RATE_FEED, "source", "mt5")
    monkeypatch.setattr(server, "gold_rate", lambda jid=None: (13000.0, 0))
    monkeypatch.setattr(server, "mt5_cover", lambda *a, **k: None)
    monkeypatch.setattr(server, "_spawn", lambda coro: coro.close())

    async def setting(key, value=None):  # its own session would end the purchase's transaction on SQLite's one connection
        return None
    monkeypatch.setattr(server, "_setting", setting)

    async def no_pool(*a, **k):
        return None
    monkeypatch.setattr(server, "add_to_pool", no_pool)

    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            db.add(Jeweller(id="j1", business_name="Shop", owner_name="O", phone="9000000010", email="j@example.com", password_hash="x", status="active"))
            db.add(Customer(id="c1", jeweller_id="j1", phone="9000000001", wallet_id="W1", referral_code="R1", status="active", kyc_status="approved",
                            gold_grams=0, silver_grams=0, invested=0))
            await db.commit()

        async def test_db():
            async with S() as db:
                yield db

        monkeypatch.setattr(server, "AsyncSessionLocal", S)
        server.app.dependency_overrides[get_db] = test_db
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://testserver", headers=HDR) as c:
                await scenario(c, S)
        finally:
            server.app.dependency_overrides.pop(get_db, None)
            await engine.dispose()

    asyncio.run(go())


def test_api_takes_checks_and_returns_the_date(monkeypatch):
    async def s(c, S):
        mk = lambda **b: c.post("/api/sips", json={"amount": 1000, "metal": "gold", **b})  # noqa: E731
        r = (await mk(frequency="monthly", debit_day=7)).json()
        nxt = server._aware(datetime.fromisoformat(r["next_run"])).astimezone(IST)
        today = datetime.now(IST)
        assert r["debit_day"] == 7 and nxt.day == 7 and (nxt.year * 12 + nxt.month) - (today.year * 12 + today.month) == 1
        r = (await mk(frequency="weekly", debit_day=0)).json()
        assert server._aware(datetime.fromisoformat(r["next_run"])).astimezone(IST).weekday() == 0
        for bad in ({"frequency": "monthly", "debit_day": 26}, {"frequency": "monthly", "debit_day": 0}, {"frequency": "weekly", "debit_day": 7}):
            assert (await mk(**bad)).status_code == 400
        # An app without the new screen, and daily SIPs, keep the old rule: counted from today
        for body, days in (({"frequency": "monthly"}, (28, 31)), ({"frequency": "daily", "debit_day": 3}, (1, 1))):
            r = (await mk(**body)).json()
            gap = server._aware(datetime.fromisoformat(r["next_run"])) - datetime.now(timezone.utc)
            assert r["debit_day"] is None and days[0] - 0.1 <= gap.total_seconds() / 86400 <= days[1] + 0.1
    run(s, monkeypatch)


def test_a_late_debit_goes_back_to_the_chosen_date(monkeypatch):
    from types import SimpleNamespace
    monkeypatch.setattr(server, "now_utc", lambda: ist(2027, 2, 8, 15).astimezone(timezone.utc))
    late = SimpleNamespace(debit_day=5, frequency="monthly", next_run=ist(2027, 2, 8, 14))  # moved from the 5th while waiting
    assert server._sip_after_debit(late).astimezone(IST) == ist(2027, 3, 5, 10)
    old = SimpleNamespace(debit_day=None, frequency="monthly", next_run=ist(2027, 2, 8, 14))
    assert server._sip_after_debit(old) == ist(2027, 3, 8, 14)


def test_resume_waits_for_the_next_chosen_date(monkeypatch):
    async def s(c, S):
        sid = (await c.post("/api/sips", json={"amount": 1000, "frequency": "monthly", "metal": "gold", "debit_day": 5})).json()["id"]
        assert (await c.post(f"/api/sips/{sid}/toggle")).json()["status"] == "paused"
        async with S() as db:
            (await db.get(SIP, sid)).next_run = datetime(2026, 11, 5, 4, 30, tzinfo=timezone.utc)
            await db.commit()
        assert (await c.post(f"/api/sips/{sid}/toggle")).json()["status"] == "active"
        async with S() as db:
            nxt = server._aware((await db.get(SIP, sid)).next_run)
            assert nxt > server.now_utc() and nxt.astimezone(IST).day == 5
    run(s, monkeypatch)
