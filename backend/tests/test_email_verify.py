"""E-mail verification: a code e-mailed from the shop's mailbox, verified only by the right code, tries capped,
and an address changed later is no longer verified. Offline: in-memory SQLite + the app's routes; mail is captured.
Run: python -m pytest -c NUL tests/test_email_verify.py -v"""
import asyncio
import re
import os
import sys
from datetime import timedelta
from pathlib import Path

import pytest

pytest.importorskip("aiosqlite")
httpx = pytest.importorskip("httpx")
import bcrypt  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import server  # noqa: E402
from database import Base, get_db  # noqa: E402
from models import Customer, Jeweller, MasterAdmin  # noqa: E402

SHOP_PW = "Shop#Secret2026x"
SHOP_HASH = bcrypt.hashpw(SHOP_PW.encode(), bcrypt.gensalt()).decode()
CUST = {"Authorization": "Bearer " + server.make_token("c1", "customer", days=1)}


def run(scenario):
    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            db.add(Jeweller(id="j1", business_name="MVZA Jewels", owner_name="O", phone="9000000011", email="j1@example.com", password_hash=SHOP_HASH, status="active"))
            db.add(MasterAdmin(id="a1", username="boss", name="Boss", role="owner", password_hash="x"))
            db.add(MasterAdmin(id="a2", username="desk", name="Desk", role="no_customers", password_hash="x"))
            db.add(Customer(id="c1", jeweller_id="j1", phone="9876543210", first_name="Kumar", wallet_id="WC1", referral_code="RC1"))
            await db.commit()

        async def test_db():
            async with S() as db:
                yield db

        old = server.AsyncSessionLocal
        server.app.dependency_overrides[get_db] = test_db
        server.AsyncSessionLocal = S
        server._RL_HITS.clear()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://testserver") as c:
                await scenario(c, S)
        finally:
            server.app.dependency_overrides.pop(get_db, None)
            server.AsyncSessionLocal = old
            server._RL_HITS.clear()
            await engine.dispose()

    asyncio.run(go())



SENT = []


def _mail(monkeypatch, configured=True):
    SENT.clear()

    async def cfg(scope):
        return {"host": "smtp.example.com", "port": 587, "from_name": ""} if configured and scope == "j1" else None

    monkeypatch.setattr(server, "_mail_cfg", cfg)
    monkeypatch.setattr(server.inv, "send_mail", lambda cfg, to, subj, txt, htm, att, local: SENT.append((to, subj, txt)))


def _code():
    return re.search(r"is: (\d{6})", SENT[-1][2]).group(1)


def test_code_verifies_the_email(monkeypatch):
    _mail(monkeypatch)

    async def sc(c, S):
        me = (await c.get("/api/me", headers=CUST)).json()
        assert me["email_verified"] is False
        r = await c.post("/api/me/email/send-code", json={"email": "Kumar@Example.com"}, headers=CUST)
        assert r.status_code == 200, r.text
        assert SENT[-1][0] == "kumar@example.com" and "MVZA Jewels" in SENT[-1][1]
        r = await c.post("/api/me/email/verify", json={"code": _code()}, headers=CUST)
        assert r.status_code == 200, r.text
        assert r.json()["email"] == "kumar@example.com" and r.json()["email_verified"] is True
        # the code is single use
        r = await c.post("/api/me/email/verify", json={"code": "000000"}, headers=CUST)
        assert r.status_code == 400
        # asking again for the same verified address sends nothing
        n = len(SENT)
        r = await c.post("/api/me/email/send-code", json={"email": "kumar@example.com"}, headers=CUST)
        assert r.json().get("already") is True and len(SENT) == n
        # changing the address on the profile drops the verified mark
        await c.patch("/api/me", json={"email": "other@example.com"}, headers=CUST)
        assert (await c.get("/api/me", headers=CUST)).json()["email_verified"] is False

    run(sc)


def test_wrong_codes_are_capped(monkeypatch):
    _mail(monkeypatch)

    async def sc(c, S):
        await c.post("/api/me/email/send-code", json={"email": "k@example.com"}, headers=CUST)
        good = _code()
        bad = "111111" if good != "111111" else "222222"
        for _ in range(5):
            r = await c.post("/api/me/email/verify", json={"code": bad}, headers=CUST)
            assert r.status_code == 400
        r = await c.post("/api/me/email/verify", json={"code": good}, headers=CUST)
        assert r.status_code == 400 and "expired" in r.json()["detail"]
        assert (await c.get("/api/me", headers=CUST)).json()["email_verified"] is False

    run(sc)


def test_send_limits_and_no_mailbox(monkeypatch):
    _mail(monkeypatch)

    async def sc(c, S):
        for _ in range(3):
            assert (await c.post("/api/me/email/send-code", json={"email": "k@example.com"}, headers=CUST)).status_code == 200
        assert (await c.post("/api/me/email/send-code", json={"email": "k@example.com"}, headers=CUST)).status_code == 429
        server._RL_HITS.clear()
        _mail(monkeypatch, configured=False)
        r = await c.post("/api/me/email/send-code", json={"email": "k@example.com"}, headers=CUST)
        assert r.status_code == 503 and not SENT
        assert (await c.post("/api/me/email/send-code", json={"email": "not-an-email"}, headers=CUST)).status_code in (400, 422)

    run(sc)
