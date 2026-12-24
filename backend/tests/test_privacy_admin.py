"""Master Console logins with customer details hidden (master_admins.role = "no_customers").

The important test is the sweep: it signs in as such a login and calls EVERY GET route under /api/master over real
HTTP (the app's own middleware and auth), against a database seeded with customers whose name, phone, e-mail, wallet ID,
PAN and free-text notes are unmistakable strings. None of those strings may come back, from any route. A route added
later is covered automatically. Needs `pip install aiosqlite httpx` (skipped without them). No network.
Run: python -m pytest -c NUL tests/test_privacy_admin.py -v
"""
import asyncio
import os
import re
import sys
from datetime import datetime, timedelta, timezone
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
from models import (  # noqa: E402
    AuditLog, BifurcationInvoice, Customer, Gift, Goal, Jeweller, MasterAdmin, Pickup, PoolAccumulator, PoolContribution,
    SIP, Transaction,
)

# Everything that identifies the two seeded customers. None of it may reach a login with customers hidden.
NEEDLES = ("Zubeida", "Quartzwala", "9812345678", "zubeida.q@privmail.test", "VDGZQ00001", "ZQREF00001", "ZQXPK1234Z",
           "Yohan", "Xylophonewala", "9823456789", "VDGYX00002", "YXREF00002", "pay_ZQsecret", "locker 44")
OWNER_PW = "Owner#Pass2026x"
OWNER_HASH = bcrypt.hashpw(OWNER_PW.encode(), bcrypt.gensalt()).decode()
NOW = datetime.now(timezone.utc)


async def seed(S):
    async with S() as db:
        db.add(Jeweller(id="j1", business_name="Shop One", owner_name="Owner One", phone="9000000010", email="j1@example.com",
                        password_hash=bcrypt.hashpw(b"ShopPass#2026x", bcrypt.gensalt()).decode(), min_redemption_grams=1.0, status="active"))
        db.add(MasterAdmin(id="a1", username="boss", name="Boss", role="owner", password_hash=OWNER_HASH))
        db.add(MasterAdmin(id="a2", username="helper", name="Helper", role="no_customers", password_hash="x"))
        db.add(Customer(id="c1", jeweller_id="j1", phone="9812345678", first_name="Zubeida", last_name="Quartzwala", email="zubeida.q@privmail.test",
                        wallet_id="VDGZQ00001", referral_code="ZQREF00001", gold_grams=10.0, silver_grams=50.0, invested=60000.0,
                        kyc_status="pending", kyc_data={"pan": "ZQXPK1234Z", "name": "Zubeida Quartzwala"}, status="active"))
        db.add(Customer(id="c2", jeweller_id="j1", phone="9823456789", first_name="Yohan", last_name="Xylophonewala", wallet_id="VDGYX00002",
                        referral_code="YXREF00002", referred_by="c1", gold_grams=1.0, kyc_status="approved", status="active"))
        db.add(Transaction(id="t1", invoice_no="INV-0001", customer_id="c1", jeweller_id="j1", type="buy", metal="gold", grams=1.0, rate=12000,
                           amount=12000, gst=360, total=12360, method="upi", status="completed", note="Gift from Zubeida, keep in locker 44",
                           extra={"payment_id": "pay_ZQsecret", "commission": 50, "approved_by": "Zubeida"}, created_at=NOW))
        db.add(Transaction(id="t2", invoice_no="INV-0002", customer_id="c2", jeweller_id="j1", type="redemption", metal="gold", grams=0.5, rate=12000,
                           amount=6000, gst=0, total=6000, method="store", status="completed", note="Ring · Collected at store", extra={}, created_at=NOW))
        db.add(SIP(id="s1", customer_id="c1", jeweller_id="j1", amount=1000, frequency="monthly", metal="gold", status="active", installments=2,
                   grams_accumulated=0.2, next_run=NOW + timedelta(days=5)))
        db.add(Goal(id="g1", customer_id="c1", name="Zubeida wedding set", occasion="wedding", metal="gold", target_grams=20, start_grams=0))
        db.add(Gift(id="gf1", sender_id="c1", recipient_id="c2", jeweller_id="j1", grams=0.1, rate=12000, amount=1200, theme="birthday",
                    message="Happy birthday Yohan"))
        db.add(Pickup(id="p1", customer_id="c2", jeweller_id="j1", transaction_id="t2", item="Ring", grams=0.5, making_charges=0, otp="123456", status="ready"))
        db.add(PoolAccumulator(id="pool1", total_grams=1.0, threshold_grams=10.0, status="accumulating"))
        db.add(PoolContribution(id="pc1", pool_id="pool1", transaction_id="t1", customer_id="c1", jeweller_id="j1", grams=1.0))
        db.add(BifurcationInvoice(id="b1", pool_id="pool1", total_grams=1.0, status="generated",
                                  details=[{"transaction_id": "t1", "jeweller_id": "j1", "jeweller_name": "Shop One", "customer_id": "c1",
                                            "customer_name": "Zubeida Quartzwala", "metal": "gold", "grams": 1.0, "rate": 12000, "amount": 12360}]))
        db.add(AuditLog(id="l1", actor_type="customer", actor_id="c1", actor_name="Zubeida Quartzwala", jeweller_id="j1", action="redeem.pass.create",
                        target="Zubeida Quartzwala", detail={"phone": "9812345678", "ip": "10.1.2.3"}))
        db.add(AuditLog(id="l2", actor_type="jeweller", actor_id="j1", actor_name="Shop One", jeweller_id="j1", action="redeem.counter",
                        target="Yohan Xylophonewala", detail={"wallet": "VDGYX00002"}))
        db.add(AuditLog(id="l3", actor_type="jeweller", actor_id="j1", actor_name="Shop One", jeweller_id="j1", action="message.sent",
                        target="Zubeida Quartzwala", detail={"title": "Hello"}))
        db.add(AuditLog(id="l4", actor_type="master", actor_id="a1", actor_name="Boss", jeweller_id="j1", action="shop.edit", target="Shop One", detail={"city": "Surat"}))
        db.add(AuditLog(id="l5", actor_type="master", actor_id="a1", actor_name="Boss", jeweller_id="j1", action="kyc.approved", target="Yohan Xylophonewala", detail={}))
        await db.commit()


class Web:
    def __init__(self, client, S):
        self.c, self.S = client, S
        self.owner = {"Authorization": "Bearer " + server.make_token("a1", "master_admin", {"pv": server._pw_stamp(OWNER_HASH), "sid": "t"}, days=1)}
        self.helper = {"Authorization": "Bearer " + server.make_token("a2", "master_admin", {"pv": server._pw_stamp("x"), "sid": "t"}, days=1)}

    async def get(self, path, who):
        return await self.c.get("/api" + path, headers=who)

    async def post(self, path, who, json=None):
        return await self.c.post("/api" + path, headers=who, json=json)


def run(scenario):
    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
            await conn.execute(text("INSERT INTO app_settings(key, value) VALUES ('master_session', 't')"))  # the open Master Console
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        await seed(S)

        async def test_db():
            async with S() as db:
                yield db

        old_local = server.AsyncSessionLocal
        server.app.dependency_overrides[get_db] = test_db
        server.AsyncSessionLocal = S  # helpers that open their own session (settings and the like) use the test database too
        server.LOGIN_FAILS.clear()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app, raise_app_exceptions=False), base_url="http://testserver") as client:
                await scenario(Web(client, S))
        finally:
            server.app.dependency_overrides.pop(get_db, None)
            server.AsyncSessionLocal = old_local
            await engine.dispose()

    asyncio.run(go())


def master_get_routes():
    sample = {"jid": "j1", "jeweller_id": "j1", "cid": "c1", "txn_id": "t1", "aid": "a2", "kind": "apk", "key": "x", "item_id": "x", "pid": "x"}
    out = []
    for r in list(server.api.routes) + list(server.app.routes):  # the router's own list: new FastAPI versions nest it inside the app
        path = getattr(r, "path", "")
        if not path.startswith("/api"):
            path = "/api" + path
        if path.startswith("/api/master") and "GET" in (getattr(r, "methods", None) or ()):
            out.append(re.sub(r"\{(\w+)\}", lambda m: sample.get(m.group(1), "x"), path)[len("/api"):])
    return sorted(set(out))


def leaks(resp):
    body = resp.content.decode("utf-8", "replace")
    return [n for n in NEEDLES if n in body]


# ── the sweep ──
def test_no_master_page_gives_customer_details_to_a_hidden_login():
    async def scenario(w):
        routes = master_get_routes()
        assert len(routes) > 40, routes
        seen_by_owner, answered, broken = set(), 0, []
        for path in routes:
            for q in ("", "?search=Zubeida", "?status=all", "?search=9812345678"):
                r = await w.get(path + q, w.helper)
                assert not leaks(r), f"{path}{q} gave {leaks(r)} to a login with customers hidden (HTTP {r.status_code})"
                answered += r.status_code == 200
                if r.status_code >= 500 and not q:
                    broken.append(path)
                seen_by_owner.update(leaks(await w.get(path + q, w.owner)))
        # the sweep is only worth something if the same pages DO carry these details for the main admin
        assert {"Zubeida", "Quartzwala", "9812345678", "VDGZQ00001", "Yohan", "9823456789", "locker 44", "pay_ZQsecret"} <= seen_by_owner, seen_by_owner
        # and if the pages really answered instead of failing (a page that crashes in this test database proves nothing)
        assert broken == [], broken
        assert answered > 60, answered

    run(scenario)


def test_customer_pages_are_closed_and_lists_show_stars():
    async def scenario(w):
        for path in ("/master/customers", "/master/v3/customers/c1", "/master/v3/kyc?status=all", "/master/v3/kyc/c1/photo",
                     "/master/v3/orders/t1/bill", "/master/v3/orders/t1/invoice.pdf"):
            r = await w.get(path, w.helper)
            assert r.status_code == 403, (path, r.status_code, r.text[:200])
        assert (await w.get("/master/customers", w.owner)).status_code == 200

        tx = (await w.get("/master/transactions", w.helper)).json()
        assert len(tx) == 2
        t1 = next(t for t in tx if t["id"] == "t1")
        assert (t1["customer_name"], t1["customer_phone"], t1["customer_id"], t1["note"]) == ("***", "***", "***", "***")
        assert t1["extra"] == {"commission": 50} and t1["invoice_url"] == ""
        assert t1["invoice_no"] == "INV-0001" and t1["total"] == 12360 and t1["jeweller_id"] == "j1"  # business figures stay

        orders = (await w.get("/master/v3/orders", w.helper)).json()
        assert {o["customer_name"] for o in orders} == {"***"} and {o["phone"] for o in orders} == {"***"} and {o["wallet_id"] for o in orders} == {"***"}
        assert {o["shop"] for o in orders} == {"Shop One"}
        sips = (await w.get("/master/v3/sips", w.helper)).json()
        assert sips["sips"][0]["customer"] == "***" and sips["sips"][0]["amount"] == 1000 and sips["summary"]["active"] == 1
        goal = (await w.get("/master/v3/goals", w.helper)).json()[0]
        assert goal["customer"] == "***" and goal["name"] == "***" and goal["target_grams"] == 20
        gift = (await w.get("/master/v3/gifts", w.helper)).json()[0]
        assert (gift["sender"], gift["recipient"], gift["message"]) == ("***", "***", "***") and gift["grams"] == 0.1
        ref = (await w.get("/master/v3/referrals", w.helper)).json()[0]
        assert (ref["referrer"], ref["referred"], ref["code"]) == ("***", "***", "***")
        red = (await w.get("/master/v3/redemptions", w.helper)).json()[0]
        assert red["customer"] == "***" and red["item"] == "Ring"
        dues = (await w.get("/master/v3/dues/j1", w.helper)).json()
        assert dues["transactions"][0]["customer"] == "***" and dues["summary"]["collected"] == 12360
        inv = (await w.get("/master/bifurcation-invoices", w.helper)).json()[0]
        assert inv["details"][0]["customer_name"] == "***" and inv["details"][0]["jeweller_name"] == "Shop One"

        # totals are not personal: the dashboard still counts customers and grams
        dash = (await w.get("/master/dashboard", w.helper)).json()
        assert dash["customers"] == 2 and dash["total_grams"] == 11.0
        shops = (await w.get("/master/jewellers", w.helper)).json()
        assert shops[0]["business_name"] == "Shop One" and shops[0]["customer_count"] == 2 and shops[0]["email"] == "j1@example.com"

    run(scenario)


def test_searching_by_name_or_phone_finds_nothing_for_a_hidden_login():
    async def scenario(w):
        # otherwise "does a customer with this phone exist?" could be answered by counting rows
        for path in ("/master/transactions", "/master/v3/orders"):
            assert len((await w.get(path + "?search=Zubeida", w.owner)).json()) == 1
            assert (await w.get(path + "?search=Zubeida", w.helper)).json() == []
            assert (await w.get(path + "?search=9812345678", w.helper)).json() == []
            assert len((await w.get(path + "?search=INV-0001", w.helper)).json()) == 1
        assert len((await w.get("/master/v3/sips?search=Yohan", w.owner)).json()["sips"]) == 0
        assert len((await w.get("/master/v3/sips?search=Yohan", w.helper)).json()["sips"]) == 1  # the search is ignored, not applied
        assert len((await w.get("/master/v3/audit?search=Zubeida", w.owner)).json()) >= 2
        assert (await w.get("/master/v3/audit?search=Zubeida", w.helper)).json() == []

    run(scenario)


def test_audit_log_keeps_shop_work_and_hides_customer_entries():
    async def scenario(w):
        rows = {r["id"]: r for r in (await w.get("/master/v3/audit", w.helper)).json()}
        assert rows["l1"]["actor"] == "***" and rows["l1"]["target"] == "***" and rows["l1"]["detail"] == {} and rows["l1"]["ip"] == ""
        assert rows["l2"]["actor"] == "Shop One" and rows["l2"]["target"] == "***" and rows["l2"]["detail"] == {}
        assert rows["l3"]["target"] == "***"                      # a shop's message can be to one named customer
        assert rows["l4"]["target"] == "Shop One" and rows["l4"]["detail"] == {"city": "Surat"}
        assert rows["l5"]["target"] == "***" and rows["l5"]["action"] == "kyc.approved"
        full = {r["id"]: r for r in (await w.get("/master/v3/audit", w.owner)).json()}
        assert full["l1"]["actor"] == "Zubeida Quartzwala" and full["l2"]["target"] == "Yohan Xylophonewala"
        assert (await w.c.delete("/api/master/v3/audit", headers=w.helper)).status_code == 403

    run(scenario)


def test_a_hidden_login_cannot_get_into_a_shop_panel():
    async def scenario(w):
        # the shop's own panel shows its customers, so every way into it is closed
        assert (await w.post("/master/jewellers/j1/impersonate-token", w.helper)).status_code == 403
        assert (await w.post("/master/jewellers/j1/password", w.helper, {"new_password": "NewShop#Pass2026"})).status_code == 403
        r = await w.c.put("/api/master/jewellers/j1", headers=w.helper, json={"email": "mine@example.com"})
        assert r.status_code == 403 and "login email" in r.text
        r = await w.c.put("/api/master/jewellers/j1", headers=w.helper, json={"phone": "9111111111"})
        assert r.status_code == 403
        async with w.S() as db:
            j = await db.get(Jeweller, "j1")
            assert j.email == "j1@example.com" and j.phone == "9000000010"
        # ordinary shop edits still work, also when the form sends the unchanged e-mail and phone back
        r = await w.c.put("/api/master/jewellers/j1", headers=w.helper, json={"city": "Surat", "email": "J1@example.com", "phone": "9000000010"})
        assert r.status_code == 200, r.text
        assert (await w.post("/master/customers/c1/reset-mpin", w.helper)).status_code == 403
        assert (await w.post("/master/v3/kyc/c1/decide?approve=true", w.helper)).status_code == 403
        async with w.S() as db:
            assert (await db.get(Customer, "c1")).kyc_status == "pending"
        assert (await w.post("/master/jewellers/j1/impersonate-token", w.owner)).status_code == 200

    run(scenario)


def test_main_admin_creates_the_login_and_it_signs_in_restricted():
    async def scenario(w):
        new = {"username": "Support1", "name": "Support desk", "password": "Desk#Secret2026"}
        assert (await w.post("/master/admins", w.helper, new)).status_code == 403          # only the main admin adds logins
        assert (await w.get("/master/admins", w.helper)).status_code == 403
        assert (await w.post("/master/admins", w.owner, new | {"password": "short1"})).status_code == 422
        assert (await w.post("/master/admins", w.owner, new | {"password": "onlyletterslong"})).status_code == 400
        assert (await w.post("/master/admins", w.owner, new | {"password": "support1-2026x"})).status_code == 400   # contains the user ID
        assert (await w.post("/master/admins", w.owner, new | {"role": "superuser"})).status_code == 400
        assert (await w.post("/master/admins", w.owner, new | {"username": "a b"})).status_code == 400
        made = (await w.post("/master/admins", w.owner, new)).json()
        assert made["username"] == "support1" and made["role"] == "no_customers" and made["hide_customers"] is True   # hidden unless asked otherwise
        assert "password" not in str(made).lower().replace("password_reset", "")
        assert (await w.post("/master/admins", w.owner, new)).status_code == 400            # user ID taken
        async with w.S() as db:
            a = await db.get(MasterAdmin, made["id"])
            assert a.password_hash.startswith("$2") and "Desk#Secret2026" not in a.password_hash

        bad = await w.c.post("/api/master/login", json={"username": "support1", "password": "wrong-password-1"})
        assert bad.status_code == 401
        ok = (await w.c.post("/api/master/login", json={"username": " SUPPORT1 ", "password": "Desk#Secret2026"})).json()
        assert ok["admin"]["role"] == "no_customers" and ok["admin"]["hide_customers"] is True
        me = {"Authorization": "Bearer " + ok["access_token"]}
        assert (await w.get("/master/me", me)).json()["username"] == "support1"
        assert (await w.get("/master/customers", me)).status_code == 403
        assert (await w.get("/master/jewellers", me)).status_code == 200
        assert not leaks(await w.get("/master/transactions", me))
        boss = (await w.c.post("/api/master/login", json={"username": "boss", "password": OWNER_PW})).json()
        assert boss["admin"]["role"] == "owner" and boss["admin"]["hide_customers"] is False
        # one Master Console at a time: this sign-in closed the support desk's
        assert (await w.get("/master/me", me)).status_code == 401
        w.owner = {"Authorization": "Bearer " + boss["access_token"]}

        async def desk():
            """The support login's token inside the session that is open now, so both logins can be checked side by side."""
            async with w.S() as db:
                sid = (await db.execute(server.text("SELECT value FROM app_settings WHERE key = 'master_session'"))).scalar_one()
                a = await db.get(MasterAdmin, made["id"])
                return {"Authorization": "Bearer " + server.make_token(a.id, "master_admin", {"pv": server._pw_stamp(a.password_hash), "sid": sid}, days=1)}
        me = await desk()

        listed = (await w.get("/master/admins", w.owner)).json()
        assert [(a["username"], a["role"], a["you"]) for a in listed if a["username"] != "helper"] in (
            [("boss", "owner", True), ("support1", "no_customers", False)], [("support1", "no_customers", False), ("boss", "owner", True)])

        # new password by the main admin, then removal signs the login out at once
        assert (await w.post(f"/master/admins/{made['id']}/password", me, {"new_password": "Other#Secret2026"})).status_code == 403
        assert (await w.post(f"/master/admins/{made['id']}/password", w.owner, {"new_password": "Other#Secret2026"})).status_code == 200
        # a new password ends the old sign-in of that login
        assert (await w.get("/master/me", me)).status_code == 401
        assert (await w.c.post("/api/master/login", json={"username": "support1", "password": "Desk#Secret2026"})).status_code == 401
        assert (await w.c.post("/api/master/login", json={"username": "support1", "password": "Other#Secret2026"})).status_code == 200
        w.owner = {"Authorization": "Bearer " + (await w.c.post("/api/master/login", json={"username": "boss", "password": OWNER_PW})).json()["access_token"]}
        me = await desk()
        assert (await w.c.delete("/api/master/admins/a1", headers=w.owner)).status_code == 400   # not yourself
        assert (await w.c.delete(f"/api/master/admins/{made['id']}", headers=me)).status_code == 403
        assert (await w.c.delete(f"/api/master/admins/{made['id']}", headers=w.owner)).status_code == 200
        assert (await w.get("/master/me", me)).status_code == 401
        async with w.S() as db:
            acts = [a.action for a in (await db.execute(server.select(AuditLog).where(AuditLog.action.like("admin.%")))).scalars().all()]
        assert sorted(acts) == ["admin.add", "admin.delete", "admin.password_reset"]

    run(scenario)


def test_an_unknown_role_is_treated_as_hidden_and_an_old_row_as_owner():
    class A:
        def __init__(self, role):
            self.role = role

    assert server._no_customers(A("no_customers")) and server._no_customers(A("viewer")) and server._no_customers(A("OWNER"))
    assert not server._no_customers(A("owner")) and not server._no_customers(A(None)) and not server._no_customers(A(""))
    assert server._hide({"shop": "S", "phone": "1", "rows": [{"customer": "x", "grams": 2, "extra": {"commission": 1, "payment_id": "p"}}]}) == {
        "shop": "S", "phone": "***", "rows": [{"customer": "***", "grams": 2, "extra": {"commission": 1}}]}
