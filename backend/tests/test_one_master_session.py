"""One Master Console at a time: a new master sign-in, with any master login, closes the previous one and the shop panels
opened from it. Real HTTP routes against an in-memory database; needs `pip install aiosqlite` (skipped without it).
Run: python -m pytest -c NUL tests/test_one_master_session.py -v
"""
import asyncio
import os
import sys
from pathlib import Path

import pytest

pytest.importorskip("aiosqlite")
import bcrypt  # noqa: E402
import httpx  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import server  # noqa: E402
from database import Base, get_db  # noqa: E402
from models import Jeweller, MasterAdmin  # noqa: E402

JID = "11111111-2222-3333-4444-555555555555"
PW = "Unit-Test-Pass-1"


def run(scenario):
    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        h = bcrypt.hashpw(PW.encode(), bcrypt.gensalt(4)).decode()
        async with S() as db:
            db.add(MasterAdmin(id="m1", username="boss", name="Boss", password_hash=h, role="owner"))
            db.add(MasterAdmin(id="m2", username="staff", name="Staff", password_hash=h, role="no_customers"))
            db.add(Jeweller(id=JID, business_name="Shop", owner_name="Owner", phone="9000000010", email="shop@example.com", password_hash=h, status="active"))
            await db.commit()

        async def _db():
            async with S() as db:
                yield db
        keep, server.AsyncSessionLocal = server.AsyncSessionLocal, S  # a few helpers open their own session
        server.app.dependency_overrides[get_db] = _db
        server.LOGIN_FAILS.clear()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://test") as c:
                await scenario(Web(c))
        finally:
            server.AsyncSessionLocal = keep
            server.app.dependency_overrides.pop(get_db, None)
            await engine.dispose()
    asyncio.run(go())


class Web:
    def __init__(self, c):
        self.c = c

    async def login(self, who, pw=PW):
        r = await self.c.post("/api/master/login", json={"username": who, "password": pw})
        return r.json().get("access_token") if r.status_code == 200 else r

    async def get(self, path, tok):
        return await self.c.get("/api" + path, headers={"Authorization": f"Bearer {tok}"})

    async def post(self, path, tok, body=None):
        return await self.c.post("/api" + path, headers={"Authorization": f"Bearer {tok}"}, json=body or {})

    async def closed(self, path, tok):
        r = await self.get(path, tok)
        assert r.status_code == 401 and r.headers.get("X-Session") == "replaced", (r.status_code, r.text)
        assert r.json()["detail"] == server.SESSION_REPLACED


def test_second_sign_in_closes_the_first():
    async def go(w):
        a = await w.login("boss")
        assert (await w.get("/master/me", a)).status_code == 200
        b = await w.login("boss")
        assert (await w.get("/master/me", b)).status_code == 200
        await w.closed("/master/me", a)
        await w.closed("/master/rate", a)  # the once-a-second poll that closes the old screen
    run(go)


def test_it_is_one_for_the_whole_panel_not_one_per_login():
    async def go(w):
        boss = await w.login("boss")
        staff = await w.login("staff")
        assert (await w.get("/master/me", staff)).json()["role"] == "no_customers"
        await w.closed("/master/me", boss)
        boss2 = await w.login("boss")
        assert (await w.get("/master/me", boss2)).status_code == 200
        await w.closed("/master/me", staff)
    run(go)


def test_old_desktop_cannot_save_anything():
    async def go(w):
        a = await w.login("boss")
        b = await w.login("boss")
        r = await w.c.put(f"/api/master/app-studio/{JID}", headers={"Authorization": f"Bearer {a}"}, json={"app_name": "Changed"})
        assert r.status_code == 401 and r.headers["X-Session"] == "replaced"
        assert (await w.get("/master/me", b)).status_code == 200
    run(go)


def test_a_wrong_password_closes_nobody():
    async def go(w):
        a = await w.login("boss")
        assert (await w.login("boss", "wrong-password-1")).status_code == 401
        assert (await w.login("nobody")).status_code == 401
        assert (await w.get("/master/me", a)).status_code == 200
    run(go)


def test_shop_panel_opened_from_master_closes_with_it_but_the_shops_own_login_stays():
    async def go(w):
        a = await w.login("boss")
        shop = (await w.post(f"/master/jewellers/{JID}/impersonate-token", a)).json()["admin_url"].split("#t=")[1]
        own = (await w.c.post("/api/jeweller/login", json={"email": "shop@example.com", "password": PW})).json()["access_token"]
        assert (await w.get("/jeweller/me", shop)).status_code == 200
        await w.login("staff")
        await w.closed("/jeweller/me", shop)
        assert (await w.get("/jeweller/me", own)).status_code == 200
    run(go)


def test_changing_the_password_keeps_this_desktop_open():
    async def go(w):
        a = await w.login("boss")
        r = await w.post("/master/password", a, {"current": PW, "new": "Another-Unit-Pass-2"})
        assert r.status_code == 200, r.text
        n = r.json()["access_token"]
        assert (await w.get("/master/me", n)).status_code == 200
        assert (await w.get("/master/me", a)).status_code == 401
        await w.login("staff")
        await w.closed("/master/me", n)  # the new token belongs to the same session, so it closes too
    run(go)


def test_a_sign_in_from_before_this_rule_must_sign_in_again():
    async def go(w):
        a = await w.login("boss")
        import jwt
        p = jwt.decode(a, server.JWT_SECRET, algorithms=["HS256"])
        p.pop("sid")
        r = await w.get("/master/me", jwt.encode(p, server.JWT_SECRET, algorithm="HS256"))
        assert r.status_code == 401 and "X-Session" not in r.headers
    run(go)
