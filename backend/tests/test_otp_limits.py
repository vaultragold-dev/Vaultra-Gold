"""Login OTP limits: counted per mobile number (not per Wi-Fi), the same code is sent again while it is valid, and every
second OTP goes by WhatsApp first. Offline: in-memory SQLite + the app's routes; nothing is sent.
Run: python -m pytest -c NUL tests/test_otp_limits.py -v"""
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
from models import Jeweller  # noqa: E402

A, B = "9876543210", "9876543211"


class Clock:
    """time.time() for the server, moved by hand."""
    def __init__(self):
        import time
        self.real, self.add = time, 0.0

    def time(self):
        return self.real.time() + self.add

    def __getattr__(self, k):
        return getattr(self.real, k)


def run(scenario, channel="sms_whatsapp", hanu=None):
    sent, clock = [], Clock()

    async def fake_hanu(url, params):
        via = "wa" if url == server.HANU_WA_URL else "sms"
        ok = hanu(via) if hanu else True
        sent.append((via, params["OTP"], ok))
        return ok, "" if ok else "refused"

    async def go():
        engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(100) PRIMARY KEY, value TEXT)"))
        S = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
        async with S() as db:
            db.add(Jeweller(id="j1", business_name="Shop", owner_name="O", phone="9000000010", email="j@example.com", password_hash="x", status="active"))
            await db.commit()

        async def test_db():
            async with S() as db:
                yield db

        old = server.AsyncSessionLocal, server._hanu_get, server.time
        server.app.dependency_overrides[get_db] = test_db
        server.AsyncSessionLocal, server._hanu_get, server.time = S, fake_hanu, clock
        for d in (server._RL_HITS, server.OTP_IP_HITS, server.OTP_CODES):
            d.clear()
        try:
            await server._setting("otp:j1", json.dumps({"api_key_enc": server._enc("K"), "channel": channel, "template_id": "default", "enabled": True}))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app, raise_app_exceptions=False), base_url="http://testserver") as c:
                async def ask(phone=A, ip="1.1.1.1"):
                    return await c.post("/api/auth/otp/request", json={"phone": phone, "jeweller_id": "j1"}, headers={"X-Forwarded-For": ip})

                async def verify(ch, otp):
                    return await c.post("/api/auth/otp/verify", json={"challenge_id": ch, "otp": otp})

                await scenario(ask, verify, sent, clock)
        finally:
            server.app.dependency_overrides.pop(get_db, None)
            server.AsyncSessionLocal, server._hanu_get, server.time = old
            for d in (server._RL_HITS, server.OTP_IP_HITS, server.OTP_CODES):
                d.clear()
            await engine.dispose()

    asyncio.run(go())


def test_one_impatient_customer_never_blocks_the_others_on_the_same_wifi():
    async def s(ask, verify, sent, clock):
        assert (await ask(A)).status_code == 200
        answers = [(await ask(A)).status_code for _ in range(178)]  # what really happened on 1 January 2027
        assert set(answers) == {429} and len(sent) == 1            # and no extra SMS is paid for
        assert (await ask(B)).status_code == 200                   # the next customer on the same Wi-Fi
    run(s)


def test_wait_message_and_the_limits_of_one_number():
    async def s(ask, verify, sent, clock):
        r = (await ask()).json()
        assert r["resend_in"] == 30
        r = await ask()
        assert r.status_code == 429 and "seconds" in r.json()["detail"]
        for _ in range(5):
            clock.add += 31
            assert (await ask()).status_code == 200
        clock.add += 31
        r = await ask()
        assert r.status_code == 429 and "minutes" in r.json()["detail"] and len(sent) == 6
        clock.add += 15 * 60
        assert (await ask()).status_code == 200
    run(s)


def test_same_code_again_by_whatsapp_then_sms_and_a_late_sms_still_works_once():
    async def s(ask, verify, sent, clock):
        first = (await ask()).json()
        assert (first["sent_via"], first["next_via"]) == ("sms", "whatsapp")
        clock.add += 31
        second = (await ask()).json()
        assert (second["sent_via"], second["next_via"]) == ("whatsapp", "sms")
        clock.add += 31
        third = (await ask()).json()
        assert third["sent_via"] == "sms"
        assert [v for v, _, _ in sent] == ["sms", "wa", "sms"] and len({c for _, c, _ in sent}) == 1
        r = await verify(third["challenge_id"], sent[0][1])  # the code of the first SMS, typed on the newest screen
        assert r.status_code == 200 and r.json()["access_token"]
        for old in (first, second, third):                   # one login only
            assert (await verify(old["challenge_id"], sent[0][1])).status_code == 401
        clock.add += 31
        await ask()
        assert sent[-1][1] != sent[0][1] and sent[-1][0] == "sms"  # after a login the next OTP is a new code, by SMS again
    run(s)


def test_expired_or_guessed_codes_are_replaced():
    async def s(ask, verify, sent, clock):
        ch = (await ask()).json()["challenge_id"]
        wrong = "000000" if sent[0][1] != "000000" else "111111"
        for _ in range(5):
            assert (await verify(ch, wrong)).status_code == 401
        assert (await verify(ch, sent[0][1])).status_code == 401
        clock.add += 31
        await ask()
        assert sent[1][1] != sent[0][1]
        clock.add += 301
        await ask()
        assert sent[2][1] != sent[1][1]
    run(s)


def test_shops_with_one_channel_and_a_refused_message():
    async def only_sms(ask, verify, sent, clock):
        for _ in range(3):
            r = (await ask()).json()
            assert (r["sent_via"], r["next_via"]) == ("sms", "sms")
            clock.add += 31
    run(only_sms, channel="sms")

    async def wa_down(ask, verify, sent, clock):
        await ask()
        clock.add += 31
        r = (await ask()).json()
        assert r["sent_via"] == "sms" and [(v, ok) for v, _, ok in sent] == [("sms", True), ("wa", False), ("sms", True)]
    run(wa_down, hanu=lambda via: via == "sms")

    async def all_down(ask, verify, sent, clock):
        assert (await ask()).status_code == 502
        assert (await ask()).status_code == 502  # nothing went out, so no waiting time either
    run(all_down, hanu=lambda via: False)


def test_many_different_numbers_from_one_address_are_stopped():
    async def s(ask, verify, sent, clock):
        codes = [(await ask(f"98765{i:05d}")).status_code for i in range(25)]
        assert codes == [200] * 20 + [429] * 5
        assert (await ask(B, ip="2.2.2.2")).status_code == 200
        clock.add += 601
        assert (await ask("9876599999")).status_code == 200
    run(s)
