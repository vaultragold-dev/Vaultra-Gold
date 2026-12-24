"""Month-wise views and the shop's FAQ page.
- Shop / Master panel: SIP instalments grouped by Indian calendar month, the instalments of one month or one SIP.
- Customer app: investments month by month (SIP, one-time, gold scheme) and the entries of one month.
- Shop panel FAQ: list with the standard questions, add, edit, reorder, copy the standard ones, remove; never another shop's.
Offline: in-memory SQLite + the app's routes. Run: python -m pytest -c NUL tests/test_month_wise_and_faq.py -v"""
import asyncio
import os
import sys
from datetime import datetime, timezone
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
from models import Customer, Faq, Jeweller, MasterAdmin, SchemeEnrollment, SchemePayment, Transaction  # noqa: E402

HASH = bcrypt.hashpw(b"Shop#Secret2026x", bcrypt.gensalt()).decode()


def tok(sub, kind, pw_hash=None):
    return {"Authorization": "Bearer " + server.make_token(sub, kind, {"pv": server._pw_stamp(pw_hash), "sid": "t"} if pw_hash else None, days=1)}


SHOP1, SHOP2 = tok("j1", "jeweller", HASH), tok("j2", "jeweller", HASH)
OWNER, STAFF = tok("a1", "master_admin", "x"), tok("a2", "master_admin", "x")
CUST1, CUST2 = tok("c1", "customer"), tok("c2", "customer")
U = timezone.utc


def txn(tid, cust, shop, kind, total, grams, when, metal="gold", status="completed", sip=""):
    return Transaction(id=tid, invoice_no="INV-" + tid, customer_id=cust, jeweller_id=shop, type=kind, metal=metal, grams=grams, rate=12000.0,
                       amount=round(total / 1.03, 2), gst=round(total - total / 1.03, 2), total=total, status=status,
                       note="Daily SIP instalment" if kind == "sip" else "", extra={"sip_id": sip} if sip else {}, created_at=when)


def run(scenario):
    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
            await conn.execute(text("INSERT INTO app_settings(key, value) VALUES ('master_session', 't')"))  # the open Master Console
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            for jid, name in (("j1", "MVZA Jewels"), ("j2", "Other Shop")):
                db.add(Jeweller(id=jid, business_name=name, owner_name="O", phone="90000000" + jid[-1] * 2, email=jid + "@example.com", password_hash=HASH, status="active"))
            db.add(MasterAdmin(id="a1", username="boss", name="Boss", role="owner", password_hash="x"))
            db.add(MasterAdmin(id="a2", username="desk", name="Desk", role="no_customers", password_hash="x"))
            db.add(Customer(id="c1", jeweller_id="j1", phone="9876543210", first_name="Kumar", wallet_id="WC1", referral_code="RC1"))
            db.add(Customer(id="c2", jeweller_id="j2", phone="9876543211", first_name="Other", wallet_id="WC2", referral_code="RC2"))
            db.add_all([
                txn("t1", "c1", "j1", "sip", 500.0, 0.04, datetime(2026, 11, 10, 6, 0, tzinfo=U), sip="s1"),
                # 30 Nov 19:00 UTC is 1 Dec 00:30 in India: it belongs to December
                txn("t2", "c1", "j1", "sip", 500.0, 0.04, datetime(2026, 11, 30, 19, 0, tzinfo=U), sip="s1"),
                txn("t3", "c1", "j1", "sip", 1000.0, 6.0, datetime(2026, 12, 5, 6, 0, tzinfo=U), metal="silver", sip="s2"),
                txn("t4", "c1", "j1", "buy", 2000.0, 0.16, datetime(2026, 12, 6, 6, 0, tzinfo=U)),
                txn("t5", "c1", "j1", "sip", 500.0, 0.04, datetime(2026, 12, 7, 6, 0, tzinfo=U), status="failed", sip="s1"),
                txn("t6", "c1", "j1", "buy", 9000.0, 0.7, datetime(2026, 12, 8, 6, 0, tzinfo=U), status="reversed"),
                txn("t7", "c1", "j1", "redemption", 0.0, 0.1, datetime(2026, 12, 9, 6, 0, tzinfo=U)),
                txn("t8", "c2", "j2", "sip", 700.0, 0.05, datetime(2026, 12, 9, 6, 0, tzinfo=U), sip="s9"),
            ])
            db.add(SchemeEnrollment(id="e1", customer_id="c1", jeweller_id="j1", scheme_id="g1", installment=1500.0, months=11, benefit_pct=0.0,
                                    paid_count=1, paid_total=1500.0, status="active", snapshot={"name": "Swarna Plan"}))
            db.add(SchemePayment(id="p1", enrollment_id="e1", customer_id="c1", jeweller_id="j1", installment_no=1, amount=1500.0, status="paid",
                                 paid_at=datetime(2026, 12, 2, 6, 0, tzinfo=U)))
            db.add(SchemePayment(id="p2", enrollment_id="e1", customer_id="c1", jeweller_id="j1", installment_no=2, amount=1500.0, status="created"))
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


def test_shop_sees_sip_collection_month_by_month():
    async def sc(c, S):
        r = await c.get("/api/jeweller/v3/sips", headers=SHOP1)
        assert r.status_code == 200, r.text
        months = r.json()["months"]
        assert [m["month"] for m in months] == ["2026-12", "2026-11"]  # newest first; failed and other shops' instalments left out
        dec, nov = months
        assert (dec["label"], dec["installments"], dec["customers"], dec["amount"]) == ("Dec 2026", 2, 1, 1500.0)
        assert (dec["gold_grams"], dec["silver_grams"]) == (0.04, 6.0)
        assert (nov["label"], nov["installments"], nov["amount"]) == ("Nov 2026", 1, 500.0)

        d = (await c.get("/api/jeweller/v3/sips/instalments?month=2026-12", headers=SHOP1)).json()
        assert [x["id"] for x in d["instalments"]] == ["t3", "t2"] and d["label"] == "Dec 2026"
        assert d["summary"] == {"count": 2, "amount": 1500.0, "customers": 1, "gold_grams": 0.04, "silver_grams": 6.0}
        assert d["instalments"][0]["customer"] == "Kumar" and d["instalments"][0]["metal"] == "silver"

        one = (await c.get("/api/jeweller/v3/sips/instalments?sip_id=s1", headers=SHOP1)).json()
        assert [x["id"] for x in one["instalments"]] == ["t2", "t1"] and one["summary"]["amount"] == 1000.0

        # another shop never sees these, even by asking for the SIP by its id
        other = (await c.get("/api/jeweller/v3/sips/instalments?sip_id=s1", headers=SHOP2)).json()
        assert other["instalments"] == []
        assert [m["amount"] for m in (await c.get("/api/jeweller/v3/sips", headers=SHOP2)).json()["months"]] == [700.0]
        assert (await c.get("/api/jeweller/v3/sips/instalments?month=2026-13", headers=SHOP1)).status_code == 400
        assert (await c.get("/api/jeweller/v3/sips/instalments", headers=SHOP1)).status_code == 400
        assert (await c.get("/api/jeweller/v3/sips/instalments?month=2026-12")).status_code in (401, 403)

    run(sc)


def test_master_sees_all_shops_and_staff_see_no_customer_names():
    async def sc(c, S):
        r = await c.get("/api/master/v3/sips", headers=OWNER)
        assert {m["month"]: m["amount"] for m in r.json()["months"]} == {"2026-12": 2200.0, "2026-11": 500.0}
        d = (await c.get("/api/master/v3/sips/instalments?month=2026-12", headers=OWNER)).json()
        assert {x["shop"] for x in d["instalments"]} == {"MVZA Jewels", "Other Shop"} and d["summary"]["customers"] == 2
        only = (await c.get("/api/master/v3/sips/instalments?month=2026-12&jeweller_id=j2", headers=OWNER)).json()
        assert [x["id"] for x in only["instalments"]] == ["t8"]
        hidden = (await c.get("/api/master/v3/sips/instalments?month=2026-12", headers=STAFF)).json()
        assert all(x["customer"] == server.HIDE and x["phone"] == server.HIDE and x["invoice_url"] == "" for x in hidden["instalments"])
        assert hidden["summary"]["amount"] == 2200.0

    run(sc)


def test_customer_sees_investments_month_by_month():
    async def sc(c, S):
        r = await c.get("/api/me/investments/monthly", headers=CUST1)
        assert r.status_code == 200, r.text
        d = r.json()
        dec, nov = d["months"]
        assert (dec["month"], dec["label"], dec["count"]) == ("2026-12", "Dec 2026", 4)  # 2 SIP + 1 purchase + 1 scheme instalment
        assert (dec["sip"], dec["one_time"], dec["scheme"], dec["total"]) == (1500.0, 2000.0, 1500.0, 5000.0)
        assert (dec["gold_grams"], dec["silver_grams"]) == (0.2, 6.0)
        assert (nov["month"], nov["total"], nov["sip"], nov["count"]) == ("2026-11", 500.0, 500.0, 1)
        s = d["summary"]
        assert (s["total"], s["sip"], s["one_time"], s["scheme"], s["count"]) == (5500.0, 2000.0, 2000.0, 1500.0, 5)

        m = (await c.get("/api/me/investments/month/2026-12", headers=CUST1)).json()
        assert [(x["id"], x["kind"]) for x in m["items"]] == [("t4", "one_time"), ("t3", "sip"), ("p1", "scheme"), ("t2", "sip")]
        assert m["total"] == 5000.0 and m["label"] == "Dec 2026"
        assert m["items"][2]["title"] == "Swarna Plan · instalment 1"
        assert m["items"][0]["invoice_url"].startswith("/api/invoice/t4.pdf")

        # another customer sees only their own; a bad month is refused; no login, no data
        other = (await c.get("/api/me/investments/monthly", headers=CUST2)).json()
        assert [x["total"] for x in other["months"]] == [700.0]
        assert (await c.get("/api/me/investments/month/2026-12", headers=CUST2)).json()["total"] == 700.0
        assert (await c.get("/api/me/investments/month/12-2026", headers=CUST1)).status_code == 400
        assert (await c.get("/api/me/investments/monthly")).status_code in (401, 403)

    run(sc)


def test_shop_faq_page_add_edit_reorder_remove():
    async def sc(c, S):
        page = (await c.get("/api/jeweller/v3/faqs", headers=SHOP1)).json()
        assert page["faqs"] == [] and len(page["standard"]) == len(server.STANDARD_FAQS) and page["max"] == server.FAQ_MAX
        # with no question of its own the app gets none from the server and shows its built-in standard list
        assert (await c.get("/api/content?jeweller_id=j1")).json()["faqs"] == []

        a = (await c.post("/api/jeweller/v3/faqs", json={"question": "Do you deliver coins?", "answer": "Yes, within the city."}, headers=SHOP1)).json()
        b = (await c.post("/api/jeweller/v3/faqs", json={"question": "Is there a making charge?", "answer": "Not on coins up to 10 g."}, headers=SHOP1)).json()
        assert [f["question"] for f in (await c.get("/api/content?jeweller_id=j1")).json()["faqs"]] == ["Do you deliver coins?", "Is there a making charge?"]

        r = await c.put(f"/api/jeweller/v3/faqs/{a['id']}", json={"question": "Do you deliver coins at home?", "answer": "Yes, within Mumbai."}, headers=SHOP1)
        assert r.status_code == 200 and r.json()["answer"] == "Yes, within Mumbai."
        r = await c.put("/api/jeweller/v3/faqs/order", json={"ids": [b["id"], a["id"], "not-mine"]}, headers=SHOP1)
        assert [f["id"] for f in r.json()["faqs"]] == [b["id"], a["id"]]
        assert [f["question"] for f in (await c.get("/api/content?jeweller_id=j1")).json()["faqs"]] == ["Is there a making charge?", "Do you deliver coins at home?"]

        # another shop cannot edit, reorder or remove them
        assert (await c.put(f"/api/jeweller/v3/faqs/{a['id']}", json={"question": "Hacked?", "answer": "Hacked"}, headers=SHOP2)).status_code == 404
        assert (await c.delete(f"/api/jeweller/v3/faqs/{a['id']}", headers=SHOP2)).status_code == 404
        assert (await c.put("/api/jeweller/v3/faqs/order", json={"ids": [a["id"]]}, headers=SHOP2)).json()["faqs"] == []
        assert (await c.put(f"/api/jeweller/v3/faqs/{a['id']}", json={"question": "x", "answer": "y"}, headers=SHOP1)).status_code == 422
        assert (await c.get("/api/jeweller/v3/faqs")).status_code in (401, 403)

        # copy the standard questions next to its own; doing it twice adds nothing
        r = (await c.post("/api/jeweller/v3/faqs/standard", headers=SHOP1)).json()
        assert r["added"] == len(server.STANDARD_FAQS) and len(r["faqs"]) == 2 + len(server.STANDARD_FAQS)
        assert [f["id"] for f in r["faqs"][:2]] == [b["id"], a["id"]]  # its own stay first
        assert (await c.post("/api/jeweller/v3/faqs/standard", headers=SHOP1)).json()["added"] == 0

        assert (await c.delete(f"/api/jeweller/v3/faqs/{b['id']}", headers=SHOP1)).status_code == 200
        assert b["id"] not in [f["id"] for f in (await c.get("/api/jeweller/v3/faqs", headers=SHOP1)).json()["faqs"]]

    run(sc)


def test_faq_limit():
    async def sc(c, S):
        async with S() as db:
            db.add_all([Faq(jeweller_id="j1", question=f"Question {i}?", answer="Answer", sort=i) for i in range(server.FAQ_MAX)])
            await db.commit()
        r = await c.post("/api/jeweller/v3/faqs", json={"question": "One more?", "answer": "No room"}, headers=SHOP1)
        assert r.status_code == 400 and "up to" in r.json()["detail"]
        assert (await c.post("/api/jeweller/v3/faqs/standard", headers=SHOP1)).json()["added"] == 0

    run(sc)
