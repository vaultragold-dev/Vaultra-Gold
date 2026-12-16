"""Deleting an account in the app removes what the privacy policy says is removed (profile, KYC, documents, alerts,
goals) and keeps tax records. Offline: in-memory SQLite + the app's routes; files go to a temp uploads folder.
Run: python -m pytest -c NUL tests/test_account_delete_scrub.py -v"""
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
from models import Alert, Customer, Goal, Jeweller, KycCheck, Notification, Transaction, Upload  # noqa: E402


def test_delete_account_erases_personal_data_and_files_but_keeps_tax_records(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "UPLOADS_DIR", tmp_path)
    monkeypatch.delenv("AWS_S3_BUCKET", raising=False)
    files = {}
    for owner in ("cust:c1", "kyc:c1", "kyc:doc:c1", "cust:c2"):
        p = f"vaultra/uploads/{owner.replace(':', '_')}/x.webp"
        (tmp_path / p).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / p).write_bytes(b"img")
        files[owner] = p

    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            db.add(Jeweller(id="j1", business_name="Shop", owner_name="O", phone="9000000010", email="j@example.com", password_hash="x", status="active"))
            for cid, ph in (("c1", "9000000001"), ("c2", "9000000002")):
                db.add(Customer(id=cid, jeweller_id="j1", phone=ph, first_name="Asha", last_name="Rao", email=f"{cid}@example.com", dob="1990-01-01",
                                gender="female", wallet_id="W" + cid, referral_code="R" + cid, status="active", kyc_status="approved",
                                kyc_data={"pan": "ABCDE1234F", "aadhaar_last4": "1234"},
                                profile={"address": "12 MG Road", "pan_number": "ABCDE1234F", "bank_account": "123456789012", "bank_ifsc": "HDFC0000001"}))
            for owner, p in files.items():
                db.add(Upload(owner=owner, path=p))
            db.add(KycCheck(customer_id="c1", jeweller_id="j1", kind="pan", result={"name": "ASHA RAO"}))
            db.add(Alert(customer_id="c1", jeweller_id="j1", metal="gold", target=7000))
            db.add(Goal(customer_id="c1", name="Wedding", target_grams=10))
            db.add(Notification(customer_id="c1", type="offer", title="t", message="m"))
            db.add(Transaction(invoice_no="INV1", customer_id="c1", jeweller_id="j1", type="buy"))
            await db.commit()

        async def test_db():
            async with S() as db:
                yield db

        old = server.AsyncSessionLocal
        server.app.dependency_overrides[get_db] = test_db
        server.AsyncSessionLocal = S
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://testserver") as c:
                r = await c.delete("/api/me", headers={"Authorization": "Bearer " + server.make_token("c1", "customer", days=1)})
                assert r.status_code == 200, r.text
            async with S() as db:
                c1 = await db.get(Customer, "c1")
                assert c1.status == "deleted" and c1.first_name == "Deleted" and not c1.phone.startswith("9")
                assert c1.kyc_data == {} and c1.profile == {} and c1.dob == "" and c1.gender == "" and c1.email == "" and c1.kyc_status == "not_submitted"
                owners = {u.owner for u in (await db.execute(select(Upload))).scalars()}
                assert owners == {"cust:c2"}
                assert (await db.execute(select(KycCheck))).scalar_one().result == {}
                for model in (Alert, Goal, Notification):
                    assert (await db.execute(select(model))).first() is None
                assert (await db.execute(select(Transaction))).scalar_one().customer_id == "c1"  # tax record kept
                c2 = await db.get(Customer, "c2")
                assert c2.profile["pan_number"] == "ABCDE1234F"  # nobody else touched
            assert not (tmp_path / files["kyc:doc:c1"]).exists() and not (tmp_path / files["cust:c1"]).exists()
            assert (tmp_path / files["cust:c2"]).exists()
        finally:
            server.app.dependency_overrides.pop(get_db, None)
            server.AsyncSessionLocal = old
            await engine.dispose()

    asyncio.run(go())
