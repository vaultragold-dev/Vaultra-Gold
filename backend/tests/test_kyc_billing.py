"""KYC charges: Master sets provider cost and prices (default + per shop); each successful production check is billed
to its shop once, at the price of that moment; bills per month; charges are added to the shop's dues to Master.
Offline: in-memory SQLite + the app's routes. Run: python -m pytest -c NUL tests/test_kyc_billing.py -v"""
import asyncio
import os
import sys
from datetime import timedelta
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
from models import Customer, Jeweller, KycCheck, MasterAdmin  # noqa: E402

M = {"Authorization": "Bearer " + server.make_token("a1", "master_admin", {"pv": server._pw_stamp("x"), "sid": "t"}, days=1)}
VIEWER = {"Authorization": "Bearer " + server.make_token("a2", "master_admin", {"pv": server._pw_stamp("x"), "sid": "t"}, days=1)}


def shop(jid):
    return {"Authorization": "Bearer " + server.make_token(jid, "jeweller", {"pv": server._pw_stamp("x")}, days=1)}


def run(scenario):
    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
            await conn.execute(text("INSERT INTO app_settings(key, value) VALUES ('master_session', 't')"))  # the open Master Console
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            for jid, name in (("j1", "MVZA Jewels"), ("j2", "Balaji Jewellers")):
                db.add(Jeweller(id=jid, business_name=name, owner_name="O", phone="900000001" + jid[-1], email=f"{jid}@example.com", password_hash="x", status="active"))
            db.add(MasterAdmin(id="a1", username="boss", name="Boss", role="owner", password_hash="x"))
            db.add(MasterAdmin(id="a2", username="acc", name="Accounts", role="staff", password_hash="x"))  # customer details hidden
            for cid, jid in (("c1", "j1"), ("c2", "j1"), ("c3", "j2")):
                db.add(Customer(id=cid, jeweller_id=jid, phone="98765432" + cid[-1] + "0", first_name="Cust" + cid, wallet_id="W" + cid, referral_code="R" + cid))
            await db.commit()

        async def test_db():
            async with S() as db:
                yield db

        old = server.AsyncSessionLocal, dict(server.KYC_CFG), {k: (dict(v) if isinstance(v, dict) else v) for k, v in server.KYC_PRICING.items()}
        server.app.dependency_overrides[get_db] = test_db
        server.AsyncSessionLocal = S
        server.KYC_CFG["mode"] = "production"
        await server.load_kyc_pricing()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://testserver") as c:
                await scenario(c, S)
        finally:
            server.app.dependency_overrides.pop(get_db, None)
            server.AsyncSessionLocal = old[0]
            server.KYC_CFG.clear(); server.KYC_CFG.update(old[1])
            server.KYC_PRICING.clear(); server.KYC_PRICING.update(old[2])
            await engine.dispose()

    asyncio.run(go())


async def check(S, cid, kind, status="success", mode="production", days_ago=0):
    async with S() as db:
        cu = await db.get(Customer, cid)
        server.KYC_CFG["mode"] = mode
        chk = await server._kyc_record(db, cu, kind, status=status)
        chk.created_at = server.now_utc() - timedelta(days=days_ago)
        await db.commit()
        server.KYC_CFG["mode"] = "production"
        return chk


PRICES = {"cost": {"pan": 1.5, "digilocker": 5, "bank": 2}, "price": {"pan": 5, "digilocker": 15, "bank": 5}, "shops": {"j2": {"pan": 4}}}


def test_master_sets_prices_and_successful_checks_are_billed_to_the_right_shop():
    async def s(c, S):
        r = await c.put("/api/master/v3/kyc-pricing", headers=M, json=PRICES)
        assert r.status_code == 200 and r.json()["shops"] == {"j2": {"pan": 4.0}}
        await check(S, "c1", "pan")                      # MVZA: default price 5
        await check(S, "c1", "digilocker")               # MVZA: 15
        await check(S, "c3", "pan")                      # Balaji: own price 4
        await check(S, "c2", "pan", status="failed")     # failed: not billed
        await check(S, "c2", "bank", mode="sandbox")     # test mode: never billed
        b = (await c.get("/api/master/v3/kyc-billing", headers=M)).json()
        by = {x["jeweller_id"]: x for x in b["shops"]}
        assert by["j1"]["counts"] == {"pan": 1, "digilocker": 1, "bank": 0} and by["j1"]["amount"] == 20 and by["j1"]["cost"] == 6.5 and by["j1"]["margin"] == 13.5
        assert by["j1"]["failed"] == 1 and by["j2"]["amount"] == 4 and by["j2"]["custom_price"] is True and by["j2"]["prices"]["pan"] == 4
        assert b["totals"]["amount"] == 24 and b["totals"]["checks"] == 3
        d = (await c.get("/api/master/v3/kyc-billing/j1", headers=M)).json()
        assert {(x["customer"], x["kind"], x["charge"]) for x in d["checks"]} == {("Custc1", "pan", 5.0), ("Custc1", "digilocker", 15.0)}
    run(s)


def test_a_price_change_does_not_rewrite_old_bills_and_months_are_separate():
    async def s(c, S):
        await c.put("/api/master/v3/kyc-pricing", headers=M, json=PRICES)
        await check(S, "c1", "pan", days_ago=40)          # last month or earlier, at ₹5
        await c.put("/api/master/v3/kyc-pricing", headers=M, json={**PRICES, "price": {"pan": 7, "digilocker": 15, "bank": 5}})
        await check(S, "c2", "pan")                       # this month, at ₹7
        now = (await c.get("/api/master/v3/kyc-billing", headers=M)).json()
        assert {x["jeweller_id"]: x["amount"] for x in now["shops"]}["j1"] == 7
        old_month = (server.now_utc() - timedelta(days=40)).strftime("%Y-%m")
        then = (await c.get(f"/api/master/v3/kyc-billing?month={old_month}", headers=M)).json()
        assert {x["jeweller_id"]: x["amount"] for x in then["shops"]}["j1"] == 5
        assert (await c.get("/api/master/v3/kyc-billing?month=2026-13", headers=M)).status_code == 400
    run(s)


def test_kyc_charges_are_added_to_the_shops_dues_and_shown_in_the_shop_panel():
    async def s(c, S):
        await c.put("/api/master/v3/kyc-pricing", headers=M, json=PRICES)
        await check(S, "c1", "pan"); await check(S, "c2", "digilocker")
        dues = (await c.get("/api/master/v3/dues", headers=M)).json()
        j1 = next(x for x in dues["shops"] if x["id"] == "j1")
        assert j1["kyc_charges"] == 20 and j1["kyc_checks"] == 2 and j1["payable"] == 20 and j1["remaining"] == 20
        assert dues["totals"]["kyc_charges"] == 20
        pay = await c.post("/api/master/v3/dues/j1/payments", headers=M, json={"amount": 50, "reference": "advance"})
        assert pay.json()["remaining"] == -30                # paid in advance: ₹30 credit left
        tot = (await c.get("/api/master/v3/dues", headers=M)).json()["totals"]
        assert tot["remaining"] == 0 and tot["advance"] == 30  # an advance is shown apart, never netted against other shops
        mine = (await c.get("/api/jeweller/v3/kyc-billing", headers=shop("j1"))).json()
        assert mine["prices"] == {"pan": 5.0, "digilocker": 15.0, "bank": 5.0} and mine["amount"] == 20 and mine["checks"] == 2
        assert {x["customer"] for x in mine["list"]} == {"Custc1", "Custc2"} and mine["all_time"]["amount"] == 20
        other = (await c.get("/api/jeweller/v3/kyc-billing", headers=shop("j2"))).json()
        assert other["amount"] == 0 and other["prices"]["pan"] == 4 and other["list"] == []
        d = (await c.get("/api/jeweller/v3/dues", headers=shop("j1"))).json()
        assert len(d["kyc"]) == 2 and d["summary"]["kyc_charges"] == 20
    run(s)


def test_hidden_customer_login_sees_bills_without_names_and_cannot_change_prices():
    async def s(c, S):
        await c.put("/api/master/v3/kyc-pricing", headers=M, json=PRICES)
        await check(S, "c1", "pan")
        d = (await c.get("/api/master/v3/kyc-billing/j1", headers=VIEWER)).json()
        assert d["checks"][0]["customer"] == "***" and d["checks"][0]["phone"] == "***" and d["checks"][0]["charge"] == 5
        assert (await c.put("/api/master/v3/kyc-pricing", headers=VIEWER, json=PRICES)).status_code == 403
    run(s)


def test_bad_prices_are_refused():
    async def s(c, S):
        assert (await c.put("/api/master/v3/kyc-pricing", headers=M, json={"price": {"pan": -1}})).status_code == 400
        assert (await c.put("/api/master/v3/kyc-pricing", headers=M, json={"price": {"pan": "abc"}})).status_code == 400
        assert (await c.put("/api/master/v3/kyc-pricing", headers=M, json={"shops": {"nope": {"pan": 3}}})).status_code == 400
    run(s)
