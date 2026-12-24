"""Security fixes: scheme instalment counted once, OTP tries capped, stricter KYC name match, PAN name hidden until
approval, Aadhaar masked, password change ends old panel sessions, sensitive Master actions owner-only, review login
not a customer's number, security headers, API docs off.
Offline: in-memory SQLite + the app's routes. Run: python -m pytest -c NUL tests/test_security_fixes.py -v"""
import asyncio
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
import kyc_cashfree as ks  # noqa: E402
from database import Base, get_db  # noqa: E402
from models import Customer, Jeweller, MasterAdmin, OtpChallenge, SchemeEnrollment, SchemePayment  # noqa: E402

SHOP_PW = "Shop#Secret2026x"
SHOP_HASH = bcrypt.hashpw(SHOP_PW.encode(), bcrypt.gensalt()).decode()
OWNER = {"Authorization": "Bearer " + server.make_token("a1", "master_admin", {"pv": server._pw_stamp("x"), "sid": "t"}, days=1)}
STAFF = {"Authorization": "Bearer " + server.make_token("a2", "master_admin", {"pv": server._pw_stamp("x"), "sid": "t"}, days=1)}


def run(scenario):
    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
            await conn.execute(text("INSERT INTO app_settings(key, value) VALUES ('master_session', 't')"))  # the open Master Console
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


def test_scheme_instalment_replayed_is_counted_once():
    async def sc(c, S):
        async with S() as db:
            db.add(SchemeEnrollment(id="e1", customer_id="c1", jeweller_id="j1", scheme_id="s1", installment=1000.0, months=11,
                                    benefit_pct=0.0, paid_count=0, paid_total=0.0, status="active", snapshot={"name": "Plan"}))
            db.add(SchemePayment(id="p1", enrollment_id="e1", customer_id="c1", jeweller_id="j1", amount=1000.0, status="created"))
            await db.commit()
        # three requests that each loaded the instalment while it was still pending (a replayed callback)
        for _ in range(3):
            async with S() as db:
                stale = SchemePayment(id="p1", enrollment_id="e1", amount=1000.0, status="created")
                await server._mark_scheme_paid(db, stale, "razorpay", "pay_1")
        async with S() as db:
            e = await db.get(SchemeEnrollment, "e1")
            assert (e.paid_count, e.paid_total, e.status) == (1, 1000.0, "active")
    run(sc)


def test_otp_tries_are_capped():
    async def sc(c, S):
        async with S() as db:
            db.add(OtpChallenge(id="ch1", phone="9876543210", jeweller_id="j1", digest=server.otp_digest("123456"),
                                attempts=0, used=False, expires_at=server.now_utc() + timedelta(minutes=5)))
            await db.commit()
        real_now = server.now_utc
        server.now_utc = lambda: real_now().replace(tzinfo=None)  # SQLite hands back naive datetimes
        try:
            codes = [r.status_code for r in [await c.post("/api/auth/otp/verify", json={"challenge_id": "ch1", "otp": f"00000{i}"}) for i in range(5)]]
            assert codes == [401] * 5
            # the right code no longer works after 5 wrong tries
            assert (await c.post("/api/auth/otp/verify", json={"challenge_id": "ch1", "otp": "123456"})).status_code == 401
        finally:
            server.now_utc = real_now
        async with S() as db:
            assert (await db.get(OtpChallenge, "ch1")).attempts == 5
    run(sc)


def test_name_match_needs_more_than_one_shared_word():
    assert ks.name_match("RAJESH KUMAR", "Kumar") < 0.6
    assert ks.name_match("NIRAJ RAMESH ASWANI", "Niraj Aswani") >= 0.6
    assert ks.name_match("N ASWANI", "Niraj Aswani") >= 0.6


def test_pan_name_hidden_until_approved_and_aadhaar_masked():
    cu = Customer(id="x", kyc_status="pending", kyc_data={"auto": {"pan": {"verified": True, "name": "RAJESH KUMAR", "pan_masked": "XXXXXX234F"}},
                                                          "note": "Name on PAN (RAJESH KUMAR) does not match"})
    s = server._kyc_steps(cu)
    assert s["pan"]["name"] == "R***** K****" and "RAJESH" not in s["note"]
    cu.kyc_status = "approved"
    assert server._kyc_steps(cu)["pan"]["name"] == "RAJESH KUMAR"
    assert server._mask_aadhaar("1234 5678 9012") == "XXXXXXXX9012" and server._mask_aadhaar("12") == ""


def test_password_change_ends_old_shop_sessions():
    async def sc(c, S):
        tok = (await c.post("/api/jeweller/login", json={"email": "j1@example.com", "password": SHOP_PW})).json()["access_token"]
        other = (await c.post("/api/jeweller/login", json={"email": "j1@example.com", "password": SHOP_PW})).json()["access_token"]
        H = {"Authorization": "Bearer " + tok}
        r = await c.post("/api/jeweller/password", headers=H, json={"current": SHOP_PW, "new": "Brand#NewPass2026"})
        assert r.status_code == 200
        assert (await c.get("/api/jeweller/v3/dues", headers={"Authorization": "Bearer " + other})).status_code == 401  # other device out
        assert (await c.get("/api/jeweller/v3/dues", headers={"Authorization": "Bearer " + r.json()["access_token"]})).status_code == 200
        # a token without the password stamp (made before this release) is refused too
        old = server.make_token("j1", "jeweller", days=1)
        assert (await c.get("/api/jeweller/v3/dues", headers={"Authorization": "Bearer " + old})).status_code == 401
    run(sc)


def test_sensitive_master_actions_are_owner_only():
    async def sc(c, S):
        body = {"review_enabled": True, "review_phone": "9123456780", "review_otp": "246810"}
        assert (await c.put("/api/master/otp", headers=STAFF, json=body)).status_code == 403
        assert (await c.put("/api/master/mail", headers=STAFF, json={})).status_code in (403, 422)
        assert (await c.post("/api/master/jewellers/j1/delete", headers=STAFF, json={"confirm": "MVZA Jewels"})).status_code in (403, 422)
        assert (await c.get("/api/master/app-studio/j1/signing/android/backup", headers=STAFF)).status_code == 403
        # the review login may never be a real customer's number
        bad = (await c.put("/api/master/otp", headers=OWNER, json=body | {"review_phone": "9876543210"}))
        assert bad.status_code == 400 and "customer" in bad.json()["detail"]
        assert (await c.put("/api/master/otp", headers=OWNER, json=body)).status_code == 200
    run(sc)


def test_security_headers_and_docs_off():
    async def sc(c, S):
        r = await c.get("/api/admin/master")
        assert r.headers.get("x-frame-options") == "SAMEORIGIN" and "frame-ancestors" in r.headers.get("content-security-policy", "")
        assert r.headers.get("x-content-type-options") == "nosniff"
        assert (await c.get("/docs")).status_code == 404 and (await c.get("/openapi.json")).status_code == 404
    run(sc)
