"""Login OTPs come only from the shop's own Hanu OTP account. Vaultra has no platform account any more.

Offline: in-memory SQLite + the app's routes over ASGI; the Hanu call is replaced by a recorder (no network).
Needs `pip install aiosqlite httpx`. Run: python -m pytest -c NUL tests/test_otp_shop_only.py -v
"""
import asyncio
import json
import os
import sys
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
from models import Jeweller, MasterAdmin  # noqa: E402

SENT = []


async def fake_hanu(url, params):
    SENT.append((url, dict(params)))
    return True, ""


def run(scenario):
    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
            await conn.execute(text("INSERT INTO app_settings(key, value) VALUES ('master_session', 't')"))  # the open Master Console
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            db.add(Jeweller(id="mvza", business_name="MVZA Jewellers", owner_name="O", phone="9000000010", email="m@example.com", password_hash="x", status="active"))
            db.add(Jeweller(id="other", business_name="Other Shop", owner_name="O", phone="9000000011", email="o@example.com", password_hash="x", status="active"))
            db.add(MasterAdmin(id="a1", username="boss", name="Boss", role="owner", password_hash="x"))
            await db.commit()

        async def test_db():
            async with S() as db:
                yield db

        old = server.AsyncSessionLocal, server._hanu_get, server.ALLOW_DEMO_OTP
        server.app.dependency_overrides[get_db] = test_db
        server.AsyncSessionLocal, server._hanu_get, server.ALLOW_DEMO_OTP = S, fake_hanu, False
        SENT.clear()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app, raise_app_exceptions=False), base_url="http://testserver") as c:
                await scenario(c)
        finally:
            server.app.dependency_overrides.pop(get_db, None)
            server.AsyncSessionLocal, server._hanu_get, server.ALLOW_DEMO_OTP = old
            await engine.dispose()

    asyncio.run(go())


MASTER = {"Authorization": "Bearer " + server.make_token("a1", "master_admin", {"pv": server._pw_stamp("x"), "sid": "t"}, days=1)}


def shop_hdr(jid):
    return {"Authorization": "Bearer " + server.make_token(jid, "jeweller", {"pv": server._pw_stamp("x")}, days=1)}


async def save_old_platform_account():
    """What the live database has today: a Vaultra-wide key with 'use for shops without their own' switched on."""
    await server._setting("otp:master", json.dumps({"provider": "hanuotp", "api_key_enc": server._enc("PLATFORM-KEY-123"), "channel": "whatsapp",
                                                     "template_id": "", "enabled": True, "fallback_for_shops": True,
                                                     "review": {"enabled": True, "phone": "9000000001", "otp": "246810"}}))


def test_a_shop_without_its_own_account_no_longer_uses_the_vaultra_key():
    async def s(c):
        await save_old_platform_account()
        r = await c.post("/api/auth/otp/request", json={"phone": "9876543210", "jeweller_id": "mvza"})
        assert r.status_code == 503 and "contact the store" in r.json()["detail"]
        assert SENT == []  # the old platform key was never used
    run(s)


def test_the_shop_owners_own_key_sends_that_shops_otp_and_only_that_shop():
    async def s(c):
        await save_old_platform_account()
        r = await c.put("/api/jeweller/otp", headers=shop_hdr("mvza"), json={"api_key": "MVZA-OWN-KEY", "channel": "whatsapp", "template_id": "", "enabled": True})
        assert r.status_code == 200 and r.json()["connected"] is True and r.json()["platform_fallback_active"] is False
        r = await c.post("/api/auth/otp/request", json={"phone": "9876543210", "jeweller_id": "mvza"})
        assert r.status_code == 200 and r.json()["sent_via"] == "whatsapp" and "demo_otp" not in r.json()
        assert len(SENT) == 1 and SENT[0][1]["apikey"] == "MVZA-OWN-KEY"
        r = await c.post("/api/auth/otp/request", json={"phone": "9876543211", "jeweller_id": "other"})
        assert r.status_code == 503 and len(SENT) == 1  # the other shop never borrows MVZA's key either
    run(s)


def test_review_login_still_works_without_any_sms():
    async def s(c):
        await save_old_platform_account()
        r = await c.post("/api/auth/otp/request", json={"phone": "9000000001", "jeweller_id": "other"})
        assert r.status_code == 200 and SENT == [] and "demo_otp" not in r.json()
        ch = r.json()["challenge_id"]
        async with server.AsyncSessionLocal() as db:
            from models import OtpChallenge
            row = await db.get(OtpChallenge, ch)
            assert row.digest == server.otp_digest("246810")  # the fixed review code is what verify will accept
    run(s)


def test_master_otp_page_has_no_platform_key_and_saving_removes_the_old_one():
    async def s(c):
        await save_old_platform_account()
        await c.put("/api/jeweller/otp", headers=shop_hdr("mvza"), json={"api_key": "MVZA-OWN-KEY", "channel": "whatsapp", "template_id": "", "enabled": True})
        g = (await c.get("/api/master/otp", headers=MASTER)).json()
        assert "api_key_masked" not in g and "fallback_for_shops" not in g and "connected" not in g
        assert {x["id"]: x["status"] for x in g["shops"]} == {"mvza": "own", "other": "none"}
        assert g["review"] == {"enabled": True, "phone": "9000000001", "otp": "246810"}
        bad = await c.put("/api/master/otp", headers=MASTER, json={"review_enabled": True, "review_phone": "123", "review_otp": "1"})
        assert bad.status_code == 400
        ok = await c.put("/api/master/otp", headers=MASTER, json={"review_enabled": True, "review_phone": "9000000002", "review_otp": "135790"})
        assert ok.status_code == 200 and ok.json()["review"]["phone"] == "9000000002"
        saved = json.loads(await server._setting("otp:master"))
        assert saved == {"review": {"enabled": True, "phone": "9000000002", "otp": "135790"}}  # the platform key is gone
        assert (await c.post("/api/master/otp/test", headers=MASTER, json={"phone": "9876543210"})).status_code in (404, 405)
    run(s)


def test_shop_forgot_password_by_mobile_uses_only_the_shops_own_key():
    async def s(c):
        await save_old_platform_account()
        r = await c.post("/api/jeweller/forgot-password", json={"identifier": "m@example.com", "channel": "phone"})
        assert r.status_code == 503 and SENT == []
        await c.put("/api/jeweller/otp", headers=shop_hdr("mvza"), json={"api_key": "MVZA-OWN-KEY", "channel": "whatsapp", "template_id": "", "enabled": True})
        r = await c.post("/api/jeweller/forgot-password", json={"identifier": "m@example.com", "channel": "phone"})
        assert r.status_code == 200, r.text
        assert SENT and SENT[-1][1]["apikey"] == "MVZA-OWN-KEY"
    run(s)
