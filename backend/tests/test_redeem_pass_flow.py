"""MPIN on the server + redeem pass (MPIN in the app -> one-time QR code -> the store confirms -> the vault is debited).
These run the real routes and the real SQL against an in-memory database, so they need `pip install aiosqlite`
(skipped without it). No network.
Run: python -m pytest -c NUL tests/test_redeem_pass_flow.py -v
"""
import asyncio
import os
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

pytest.importorskip("aiosqlite")
from sqlalchemy import select  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import server  # noqa: E402
from database import Base  # noqa: E402
from models import AuditLog, Announcement, Customer, Jeweller, Notification, Product, RedeemPass, Transaction  # noqa: E402

PIN = "4826"


class World:
    """One shop (j1) with one KYC-approved customer (c1) holding 10 g gold and 50 g silver, plus a second shop (j2)."""

    def __init__(self, session):
        self.S = session

    async def call(self, fn, *a, **kw):
        """Every route call gets its own database session, like a real request."""
        async with self.S() as db:
            return await fn(*a, db=db, **kw)

    async def fails(self, status, fn, *a, **kw):
        with pytest.raises(server.HTTPException) as e:
            await self.call(fn, *a, **kw)
        assert e.value.status_code == status, e.value.detail
        return str(e.value.detail)

    async def one(self, model, **where):
        async with self.S() as db:
            return (await db.execute(select(model).filter_by(**where))).scalars().first()

    async def all(self, model, **where):
        async with self.S() as db:
            return (await db.execute(select(model).filter_by(**where))).scalars().all()

    @property
    def me(self):
        return SimpleNamespace(id="c1", jeweller_id="j1", mpin_hash=None)

    @property
    def shop(self):
        return SimpleNamespace(id="j1", owner_name="Owner One", business_name="Shop One")

    @property
    def other_shop(self):
        return SimpleNamespace(id="j2", owner_name="Owner Two", business_name="Shop Two")

    async def set_pin(self, pin=PIN, **kw):
        return await self.call(server.set_mpin, server.MpinSet(pin=pin, **kw), customer=self.me, creds=session_token())

    async def new_pass(self, pin=PIN, **kw):
        body = {"kind": "grams", "metal": "gold", "grams": 2, **kw}
        return await self.call(server.pass_create, server.PassCreate(pin=pin, **body), customer=self.me)


def session_token(otp_age_s=3600):
    """A customer session whose OTP login happened otp_age_s seconds ago."""
    return SimpleNamespace(credentials=server.make_token("c1", "customer", {"jeweller_id": "j1", "otp_at": int(time.time()) - otp_age_s}))


def run(scenario):
    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            for jid in ("j1", "j2"):
                db.add(Jeweller(id=jid, business_name=f"Shop {jid}", owner_name=f"Owner {jid}", phone=f"90000000{jid[1]}0", email=f"{jid}@example.com",
                                password_hash="x", min_redemption_grams=1.0))
            db.add(Customer(id="c1", jeweller_id="j1", phone="9000000001", first_name="Asha", last_name="Shah", wallet_id="VDG000001",
                            referral_code="REF0000001", gold_grams=10.0, silver_grams=50.0, invested=60000.0, kyc_status="approved", status="active"))
            db.add(Product(id="p1", jeweller_id="j1", name="Gold Ring", grams=3.0, purity="22K", category="rings", is_active=True))
            await db.commit()
        server._PASS_FAILS.clear()
        old = dict(server.KYC_CFG)
        server.KYC_CFG.update({"require_aadhaar_redeem": False, "require_bank_redeem": False})
        try:
            await scenario(World(S))
        finally:
            server.KYC_CFG.clear()
            server.KYC_CFG.update(old)
            await engine.dispose()

    asyncio.run(go())


# ── MPIN ──
def test_mpin_is_stored_as_a_hash_and_checked_by_the_server():
    async def scenario(w):
        out = await w.set_pin()
        assert out["has_mpin"] is True and out["mpin_set_at"] and out["redeem_hold_until"] is None
        c = await w.one(Customer, id="c1")
        assert c.mpin_hash.startswith("$2") and PIN not in c.mpin_hash
        assert (await w.call(server.verify_mpin, server.MpinBody(pin=PIN), customer=w.me))["ok"] is True
        assert "4 tries left" in await w.fails(400, server.verify_mpin, server.MpinBody(pin="0000"), customer=w.me)
        assert (await w.one(Customer, id="c1")).mpin_fails == 1  # the wrong try was saved even though the request failed
        await w.call(server.verify_mpin, server.MpinBody(pin=PIN), customer=w.me)
        assert (await w.one(Customer, id="c1")).mpin_fails == 0

    run(scenario)


def test_easy_mpins_are_refused():
    async def scenario(w):
        for weak in ("1111", "1234", "4321", "0000", "6789"):
            await w.fails(400, server.set_mpin, server.MpinSet(pin=weak), customer=w.me, creds=session_token())
        assert (await w.one(Customer, id="c1")).mpin_hash is None

    run(scenario)


def test_five_wrong_tries_lock_the_mpin_even_for_the_right_one():
    async def scenario(w):
        await w.set_pin()
        for _ in range(4):
            await w.fails(400, server.verify_mpin, server.MpinBody(pin="9990"), customer=w.me)
        assert "locked" in await w.fails(423, server.verify_mpin, server.MpinBody(pin="9990"), customer=w.me)
        assert "15 minutes" in await w.fails(423, server.verify_mpin, server.MpinBody(pin=PIN), customer=w.me)  # right MPIN, still locked
        await w.fails(423, server.pass_create, server.PassCreate(pin=PIN, kind="grams", grams=2), customer=w.me)
        assert await w.all(RedeemPass) == []
        assert [n.title for n in await w.all(Notification, type="security")] == ["MPIN locked"]

    run(scenario)


def test_changing_the_mpin_needs_the_current_one():
    async def scenario(w):
        await w.set_pin()
        await w.fails(409, server.set_mpin, server.MpinSet(pin="7391"), customer=w.me, creds=session_token(otp_age_s=3600))  # old session, no current MPIN
        await w.fails(400, server.set_mpin, server.MpinSet(pin="7391", current_pin="5555"), customer=w.me, creds=session_token())
        out = await w.set_pin("7391", current_pin=PIN)
        assert out["redeem_hold_until"] is None  # changed with the old MPIN: no waiting time
        await w.fails(400, server.verify_mpin, server.MpinBody(pin=PIN), customer=w.me)
        await w.call(server.verify_mpin, server.MpinBody(pin="7391"), customer=w.me)

    run(scenario)


def test_forgot_mpin_after_otp_login_pauses_redemption_and_cancels_open_passes():
    async def scenario(w):
        await w.set_pin()
        first = await w.new_pass()
        fresh = session_token(otp_age_s=60)  # just logged in again with OTP
        out = await w.call(server.set_mpin, server.MpinSet(pin="7391"), customer=w.me, creds=fresh)
        assert out["redeem_hold_until"]
        assert (await w.one(RedeemPass, id=first["id"])).status == "cancelled"
        assert "paused" in await w.fails(409, server.pass_create, server.PassCreate(pin="7391", kind="grams", grams=2), customer=w.me)
        assert "MPIN changed using OTP" in [n.title for n in await w.all(Notification)]
        await w.fails(409, server.pass_lookup, server.PassCode(code=first["code"]), jeweller=w.shop)  # the old QR is dead

    run(scenario)


def test_phone_handing_over_its_old_mpin_never_replaces_the_account_mpin():
    async def scenario(w):
        fresh = session_token(otp_age_s=30)  # even right after an OTP login
        first = await w.call(server.set_mpin, server.MpinSet(pin=PIN, only_if_unset=True), customer=w.me, creds=fresh)
        assert first["changed"] is True and first["has_mpin"] is True
        again = await w.call(server.set_mpin, server.MpinSet(pin="7391", only_if_unset=True), customer=w.me, creds=fresh)
        assert again["changed"] is False and again["redeem_hold_until"] is None and again["mpin_set_at"] == first["mpin_set_at"]
        await w.call(server.verify_mpin, server.MpinBody(pin=PIN), customer=w.me)  # the first MPIN is still the one
        assert [n.title for n in await w.all(Notification)] == []

    run(scenario)


def test_refreshed_session_is_not_a_fresh_otp_login():
    async def scenario(w):
        old = session_token(otp_age_s=5 * 86400)
        new = await server.auth_refresh(customer=w.me, creds=old)
        claims = server.decode_token(SimpleNamespace(credentials=new["access_token"]), "customer")
        assert claims["exp"] - claims["iat"] == server.CUSTOMER_SESSION_DAYS * 86400
        assert not server._otp_fresh(SimpleNamespace(credentials=new["access_token"]))  # refreshing never makes a session "fresh"
        assert server._otp_fresh(session_token(otp_age_s=30)) and not server._otp_fresh(session_token(otp_age_s=1200))

    run(scenario)


def test_shop_reset_clears_the_server_mpin():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass()
        async with w.S() as db:
            c = (await db.execute(select(Customer).filter_by(id="c1"))).scalar_one()
            await server._reset_mpin(db, c, "Shop One")
        c = await w.one(Customer, id="c1")
        assert c.mpin_hash is None and c.mpin_reset_at is not None
        assert (await w.one(RedeemPass, id=p["id"])).status == "cancelled"
        assert (await w.set_pin("7391"))["has_mpin"] is True  # the customer simply sets a new one

    run(scenario)


# ── creating a pass ──
def test_pass_needs_the_right_mpin_and_takes_nothing_from_the_vault():
    async def scenario(w):
        await w.fails(409, server.pass_create, server.PassCreate(pin=PIN, kind="grams", grams=2), customer=w.me)  # no MPIN yet
        await w.set_pin()
        await w.fails(400, server.pass_create, server.PassCreate(pin="9990", kind="grams", grams=2), customer=w.me)
        assert await w.all(RedeemPass) == []
        p = await w.new_pass()
        assert p["status"] == "active" and p["grams"] == 2 and p["item"] == "2g 24K Gold Coin" and p["ref"].startswith("RP-")
        assert len(p["code"]) == 11 and p["qr"] == "VRP1:" + p["code"].replace("-", "") and p["code_ttl"] == 600
        row = await w.one(RedeemPass, id=p["id"])
        raw = p["code"].replace("-", "")
        assert row.code_hash == server._pass_hash(raw) and raw not in row.code_hash  # only a hash is kept
        assert (await w.one(Customer, id="c1")).gold_grams == 10.0  # nothing left the vault
        assert await w.all(Transaction) == []
        v = await w.call(server.vault, customer=await w.one(Customer, id="c1"))
        assert v["active_pass"]["id"] == p["id"] and "code" not in v["active_pass"] and v["user"]["has_mpin"] is True

    run(scenario)


def test_pass_rules_balance_minimum_kyc_and_one_at_a_time():
    async def scenario(w):
        await w.set_pin()
        assert "only" in await w.fails(400, server.pass_create, server.PassCreate(pin=PIN, kind="grams", grams=11), customer=w.me)
        assert "Minimum" in await w.fails(400, server.pass_create, server.PassCreate(pin=PIN, kind="grams", grams=0.5), customer=w.me)
        assert "Minimum" in await w.fails(400, server.pass_create, server.PassCreate(pin=PIN, kind="grams", metal="silver", grams=5), customer=w.me)
        await w.fails(400, server.pass_create, server.PassCreate(pin=PIN, kind="coin", coin_grams=3), customer=w.me)
        assert (await w.one(Customer, id="c1")).mpin_fails == 0  # none of these were MPIN mistakes
        a = await w.new_pass()
        b = await w.new_pass(kind="product", product_id="p1")
        assert b["item"] == "Gold Ring" and b["grams"] == 2.75  # 3 g of 22K = 2.75 g fine gold
        assert (await w.one(RedeemPass, id=a["id"])).status == "cancelled"  # a new pass replaces the open one
        async with w.S() as db:
            c = (await db.execute(select(Customer).filter_by(id="c1"))).scalar_one()
            c.kyc_status = "pending"
            await db.commit()
        await w.fails(403, server.pass_create, server.PassCreate(pin=PIN, kind="grams", grams=2), customer=w.me)

    run(scenario)


def test_old_redeem_routes_are_closed_once_the_customer_has_an_mpin():
    async def scenario(w):
        await w.set_pin()
        c = await w.one(Customer, id="c1")
        await w.fails(409, server.redeem, server.RedeemRequest(kind="coin", coin_grams=1), customer=c)
        await w.fails(409, server.rr_create, server.RedeemGrams(grams=1), customer=c)
        assert (await w.one(Customer, id="c1")).gold_grams == 10.0

    run(scenario)


# ── at the counter ──
def test_store_confirms_once_and_the_vault_is_debited_once():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass(grams=4)
        seen = await w.call(server.pass_lookup, server.PassCode(code=p["qr"]), jeweller=w.shop)  # scanner sends the QR text
        assert seen["id"] == p["id"] and seen["customer"]["name"] == "Asha Shah" and seen["customer"]["wallet_id"] == "VDG000001"
        assert seen["balance"] == 10.0 and seen["balance_after"] == 6.0 and seen["enough"] is True and seen["code_seconds_left"] > 590
        assert (await w.one(Customer, id="c1")).gold_grams == 10.0  # looking changes nothing

        done = await w.call(server.pass_confirm, p["id"], server.PassCode(code=p["code"].lower()), jeweller=w.shop)  # typed by hand, lower case
        assert done["ok"] is True and done["already"] is False and done["pass"]["status"] == "used" and done["pass"]["balance"] == 6.0
        c = await w.one(Customer, id="c1")
        assert c.gold_grams == 6.0 and c.invested == 36000.0  # cost goes down in proportion
        t = (await w.all(Transaction))[0]
        assert (t.type, t.status, t.grams, t.metal, t.method) == ("redemption", "completed", 4.0, "gold", "vault_gold")
        assert t.extra["pass_ref"] == p["ref"] and done["transaction"]["invoice_no"] == t.invoice_no

        again = await w.call(server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.shop)  # double click / replay
        assert again["already"] is True
        assert (await w.one(Customer, id="c1")).gold_grams == 6.0 and len(await w.all(Transaction)) == 1
        await w.fails(404, server.pass_lookup, server.PassCode(code=p["code"]), jeweller=w.shop)  # the code is burnt

        mine = await w.call(server.pass_get, p["id"], customer=w.me)  # what the customer's app sees while polling
        assert mine["status"] == "used" and mine["invoice_no"] == t.invoice_no
        note = [n for n in await w.all(Notification) if n.type == "vault"]
        assert len(note) == 1 and "collected" in note[0].title and p["ref"] in note[0].message
        assert "redeem.pass.confirm" in [a.action for a in await w.all(AuditLog)]

    run(scenario)


def test_silver_pass_debits_silver_only():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass(metal="silver", grams=20, form="bar")
        assert p["item"] == "20g 999 Pure Silver Bar"
        await w.call(server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.shop)
        c = await w.one(Customer, id="c1")
        assert (c.silver_grams, c.gold_grams, c.invested) == (30.0, 10.0, 60000.0)

    run(scenario)


def test_vault_shows_gold_silver_and_what_was_redeemed_separately():
    async def scenario(w):
        async def vault():
            return await w.call(server.vault, customer=await w.one(Customer, id="c1"))

        v = await vault()
        assert (v["holdings"]["gold"]["grams"], v["holdings"]["silver"]["grams"]) == (10.0, 50.0)
        assert v["redeemed"] == {"gold_grams": 0, "silver_grams": 0, "count": 0, "pending_grams": 0, "last_at": None}
        assert v["total_value"] == round(v["holdings"]["gold"]["value"] + v["holdings"]["silver"]["value"], 2) > v["current_value"] > 0
        await w.set_pin()
        for metal, g in (("gold", 2), ("silver", 20), ("gold", 1.5)):
            p = await w.new_pass(metal=metal, grams=g)
            assert (await vault())["redeemed"]["count"] in (0, 1, 2)  # an open pass takes nothing and counts for nothing
            await w.call(server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.shop)
        v = await vault()
        gold, silver = v["holdings"]["gold"], v["holdings"]["silver"]
        assert (gold["grams"], gold["redeemed_grams"], gold["redeemed_count"]) == (6.5, 3.5, 2)
        assert (silver["grams"], silver["redeemed_grams"], silver["redeemed_count"]) == (30.0, 20.0, 1)
        assert gold["last_redeemed_at"] and silver["last_redeemed_at"]
        assert v["redeemed"]["gold_grams"] == 3.5 and v["redeemed"]["silver_grams"] == 20.0 and v["redeemed"]["count"] == 3 and v["redeemed"]["last_at"]
        # a reversed redemption is not "redeemed"; one still waiting at the counter is "pending"
        async with w.S() as db:
            ts = (await db.execute(select(Transaction).where(Transaction.type == "redemption", Transaction.metal == "gold"))).scalars().all()
            ts[0].status, ts[1].status = "reversed", "processing"
            await db.commit()
        v = await vault()
        assert v["holdings"]["gold"]["redeemed_grams"] == 0 and v["holdings"]["gold"]["redeemed_count"] == 0
        assert v["holdings"]["gold"]["pending_grams"] in (2.0, 1.5) and v["redeemed"]["count"] == 1 and v["redeemed"]["silver_grams"] == 20.0

    run(scenario)


def test_another_shop_cannot_see_or_use_the_pass():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass()
        await w.fails(404, server.pass_lookup, server.PassCode(code=p["code"]), jeweller=w.other_shop)
        await w.fails(404, server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.other_shop)
        assert (await w.one(Customer, id="c1")).gold_grams == 10.0

    run(scenario)


def test_wrong_code_never_debits_and_cancels_the_pass_after_five_tries():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass()
        for _ in range(4):
            await w.fails(400, server.pass_confirm, p["id"], server.PassCode(code="AAAAA-BBBBB"), jeweller=w.shop)
        assert (await w.one(RedeemPass, id=p["id"])).status == "active"
        await w.fails(400, server.pass_confirm, p["id"], server.PassCode(code="AAAAA-BBBBB"), jeweller=w.shop)
        assert (await w.one(RedeemPass, id=p["id"])).status == "cancelled"
        await w.fails(409, server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.shop)  # even the right code is too late
        assert (await w.one(Customer, id="c1")).gold_grams == 10.0 and await w.all(Transaction) == []

    run(scenario)


def test_guessing_codes_pauses_the_shop_login_and_alerts_the_owner():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass()
        for i in range(server.PASS_SHOP_FAILS):
            await w.fails(404, server.pass_lookup, server.PassCode(code=f"ZZZZZ-ZZZZ{server.PASS_ALPHABET[i]}"), jeweller=w.shop)
        await w.fails(429, server.pass_lookup, server.PassCode(code=p["code"]), jeweller=w.shop)  # even the right code has to wait
        await w.fails(429, server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.shop)
        assert len(await w.all(Announcement, jeweller_id="j1")) == 1
        server._PASS_FAILS["j1"] = [time.time() - server.PASS_SHOP_WINDOW - 1] * server.PASS_SHOP_FAILS  # the pause is over
        assert (await w.call(server.pass_lookup, server.PassCode(code=p["code"]), jeweller=w.shop))["id"] == p["id"]

    run(scenario)


def test_expired_code_needs_the_mpin_again_and_the_old_code_stops_working():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass()
        async with w.S() as db:
            row = (await db.execute(select(RedeemPass).filter_by(id=p["id"]))).scalar_one()
            row.code_expires_at = server.now_utc() - server.timedelta(seconds=5)
            await db.commit()
        assert "expired" in await w.fails(410, server.pass_lookup, server.PassCode(code=p["code"]), jeweller=w.shop)
        assert "expired" in await w.fails(410, server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.shop)
        assert (await w.call(server.pass_get, p["id"], customer=w.me))["code_active"] is False
        await w.fails(400, server.pass_new_code, p["id"], server.MpinBody(pin="9990"), customer=w.me)
        fresh = await w.call(server.pass_new_code, p["id"], server.MpinBody(pin=PIN), customer=w.me)
        assert fresh["code"] != p["code"] and fresh["id"] == p["id"]
        await w.fails(404, server.pass_lookup, server.PassCode(code=p["code"]), jeweller=w.shop)
        done = await w.call(server.pass_confirm, p["id"], server.PassCode(code=fresh["code"]), jeweller=w.shop)
        assert done["ok"] and (await w.one(Customer, id="c1")).gold_grams == 8.0

    run(scenario)


def test_lapsed_or_cancelled_pass_cannot_be_used():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass()
        async with w.S() as db:
            row = (await db.execute(select(RedeemPass).filter_by(id=p["id"]))).scalar_one()
            row.expires_at = server.now_utc() - server.timedelta(minutes=1)
            await db.commit()
        await w.fails(409, server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.shop)
        assert (await w.one(RedeemPass, id=p["id"])).status == "expired"
        q = await w.new_pass()
        assert (await w.call(server.pass_cancel, q["id"], customer=w.me))["status"] == "cancelled"
        await w.fails(404, server.pass_lookup, server.PassCode(code=q["code"]), jeweller=w.shop)
        await w.fails(409, server.pass_confirm, q["id"], server.PassCode(code=q["code"]), jeweller=w.shop)
        assert (await w.one(Customer, id="c1")).gold_grams == 10.0

    run(scenario)


def test_balance_or_kyc_gone_at_the_counter_means_nothing_is_debited():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass(grams=4)
        async with w.S() as db:
            c = (await db.execute(select(Customer).filter_by(id="c1"))).scalar_one()
            c.gold_grams = 3.0
            await db.commit()
        assert (await w.call(server.pass_lookup, server.PassCode(code=p["code"]), jeweller=w.shop))["enough"] is False
        assert "only 3" in await w.fails(409, server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.shop)
        async with w.S() as db:
            c = (await db.execute(select(Customer).filter_by(id="c1"))).scalar_one()
            c.gold_grams, c.kyc_status = 10.0, "rejected"
            await db.commit()
        assert "KYC" in await w.fails(409, server.pass_confirm, p["id"], server.PassCode(code=p["code"]), jeweller=w.shop)
        assert (await w.one(Customer, id="c1")).gold_grams == 10.0 and await w.all(Transaction) == []
        assert (await w.one(RedeemPass, id=p["id"])).status == "active"  # still usable once the problem is fixed

    run(scenario)


def test_shop_list_never_contains_a_code():
    async def scenario(w):
        await w.set_pin()
        p = await w.new_pass()
        out = await w.call(server.pass_shop_list, jeweller=w.shop)
        assert [r["ref"] for r in out["open"]] == [p["ref"]] and out["done"] == []
        assert p["code"].replace("-", "") not in str(out) and "code" not in out["open"][0]
        assert (await w.call(server.pass_shop_list, jeweller=w.other_shop)) == {"open": [], "done": []}

    run(scenario)


def test_counter_redemption_without_the_app_tells_the_customer():
    async def scenario(w):
        async with w.S() as db:
            j = (await db.execute(select(Jeweller).filter_by(id="j1"))).scalar_one()
            await server.jeweller_approve_redemption(server.RedemptionApprove(wallet_id="VDG000001", grams=2, item="Gold Coin"), jeweller=j, db=db)
        n = [x for x in await w.all(Notification) if x.type == "vault"]
        assert len(n) == 1 and "redeemed at the store" in n[0].title
        assert "redeem.counter" in [a.action for a in await w.all(AuditLog)]

    run(scenario)


def test_code_text_is_read_the_way_people_type_it():
    code = "ABCDE23456"
    for typed in ("VRP1:ABCDE23456", "abcde-23456", " ABCDE 23456 ", "vrp1:abcde23456"):
        assert server._pass_norm(typed) == code
    assert all(ch not in server.PASS_ALPHABET for ch in "01OI")
    assert len({server._pass_new_code() for _ in range(200)}) == 200 and len(server._pass_new_code()) == server.PASS_CODE_LEN
