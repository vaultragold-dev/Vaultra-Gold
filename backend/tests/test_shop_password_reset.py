# Unit tests for Shop Panel Forgot Password, Platform Email (mail:master), and Master shop password reset.
# Runs offline with monkeypatched settings/DB/mail/OTP transport — zero network or PostgreSQL required.
import asyncio
import json
import os
import re
import sys
from types import SimpleNamespace

import bcrypt
import pytest
from fastapi import HTTPException

os.environ.setdefault("JWT_SECRET", "unit-test-jwt-secret-01234567890123456789")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://u:p@localhost:5432/vaultra_test")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import server  # noqa: E402
import invoicing as inv  # noqa: E402


class _FakeResult:
    def __init__(self, item):
        self._item = item

    def scalar_one_or_none(self):
        return self._item


class _FakeDB:
    def __init__(self, jeweller=None):
        self.jeweller = jeweller
        self.added = []
        self.committed = 0

    async def execute(self, stmt):
        return _FakeResult(self.jeweller)

    def add(self, row):
        self.added.append(row)

    async def commit(self):
        self.committed += 1


def _fake_req(ip="203.0.113.10"):
    return SimpleNamespace(headers={"x-forwarded-for": ip}, client=SimpleNamespace(host=ip))


def _make_jeweller(jid="shop-1", email="owner@mvza.test", phone="9876543210", status="active"):
    pw = bcrypt.hashpw(b"OldPass@2026", bcrypt.gensalt()).decode()
    return SimpleNamespace(
        id=jid,
        business_name="MVZA Jewels",
        owner_name="Meet Suthar",
        email=email,
        support_email="",
        phone=phone,
        status=status,
        password_hash=pw,
    )


@pytest.fixture
def env_store(monkeypatch):
    store = {}
    sent_mails = []
    sent_otps = []

    async def fake_setting(key, value=None):
        if value is None:
            return store.get(key)
        store[key] = value
        return value

    async def fake_json_setting(key):
        raw = store.get(key)
        if not raw:
            return {}
        try:
            return json.loads(raw)
        except Exception:
            return {}

    def fake_send_mail(cfg, to, subject, text, html="", attachments=(), allow_local=False):
        sent_mails.append({"cfg": cfg, "to": to, "subject": subject, "text": text, "html": html})

    async def fake_otp_send(prov, phone, code):
        sent_otps.append({"prov": prov, "phone": phone, "code": code})
        return True, ""

    monkeypatch.setattr(server, "_setting", fake_setting)

    async def fake_locked(db, key):
        v = store.get(key)
        return json.loads(v) if v else {}

    async def fake_put(db, key, value):
        store[key] = json.dumps(value)

    monkeypatch.setattr(server, "_locked_json", fake_locked)
    monkeypatch.setattr(server, "_put_json", fake_put)
    monkeypatch.setattr(server, "_json_setting", fake_json_setting)
    monkeypatch.setattr(inv, "check_smtp_target", lambda host, port, allow_local=False: None)
    monkeypatch.setattr(inv, "send_mail", fake_send_mail)
    monkeypatch.setattr(server, "_otp_send", fake_otp_send)
    server.LOGIN_FAILS.clear()
    server.OTP_IP_HITS.clear()
    server._MAIL_TEST_AT.clear()
    return store, sent_mails, sent_otps


def test_masking_and_mail_public_helpers():
    assert server._mask_email("accounts@mvzajewels.in") == "ac***@mvzajewels.in"
    assert server._mask_email("a@b.in") == "a***@b.in"
    assert server._mask_phone("9876543210") == "******3210"
    assert server._mail_public({}, "Vaultra Gold")["from_name"] == "Vaultra Gold"
    j = _make_jeweller()
    assert server._mail_public({}, j)["from_name"] == "MVZA Jewels"


def test_master_mail_save_and_test(env_store):
    store, sent_mails, _ = env_store
    admin = SimpleNamespace(id="m1", username="master")
    db = _FakeDB()
    body = server.MailSettingsBody(
        preset="gmail",
        username="noreply@vaultragold.com",
        password="abcd efgh ijkl mnop",
        from_name="Vaultra Gold",
        reply_to="support@vaultragold.com",
        enabled=True,
        auto_invoice=False,
    )
    res = asyncio.run(server.ms_mail_put(body, admin=admin, db=db))
    assert res["email"]["connected"] is True
    assert res["email"]["from_name"] == "Vaultra Gold"
    assert db.committed == 1
    assert "mail:master" in store

    # Updating without re-entering password keeps saved password
    body2 = server.MailSettingsBody(preset="gmail", username="noreply@vaultragold.com", password="", from_name="Vaultra Ops", enabled=True)
    res2 = asyncio.run(server.ms_mail_put(body2, admin=admin, db=db))
    assert res2["email"]["password_saved"] is True
    assert res2["email"]["from_name"] == "Vaultra Ops"

    # Send test e-mail updates verified_at
    test_res = asyncio.run(server.ms_mail_test(server.MailTestBody(to="owner@vaultragold.com"), admin=admin))
    assert test_res["ok"] is True
    assert test_res["email"]["verified_at"]
    assert len(sent_mails) == 1
    assert sent_mails[0]["to"] == "owner@vaultragold.com"


def test_forgot_and_reset_password_via_master_email(env_store, monkeypatch):
    store, sent_mails, _ = env_store
    j = _make_jeweller()
    db = _FakeDB(j)
    admin = SimpleNamespace(id="m1", username="master")
    asyncio.run(server.ms_mail_put(
        server.MailSettingsBody(preset="gmail", username="noreply@vaultragold.com", password="app-password-1234", from_name="Vaultra Gold"),
        admin=admin, db=db,
    ))

    async def fake_find(db_arg, identifier, jeweller_id=""):
        return j if identifier.strip().lower() in (j.email, j.phone) and (not jeweller_id or jeweller_id == j.id) else None

    monkeypatch.setattr(server, "_find_jeweller_for_reset", fake_find)
    server.LOGIN_FAILS[f"jeweller:{j.email}"] = [9999999999.0]

    # Request OTP
    forgot_res = asyncio.run(server.jeweller_forgot_password(
        server.JewellerForgotBody(identifier=j.email, channel="auto"), _fake_req(), db,
    ))
    assert forgot_res["ok"] is True
    assert forgot_res["channel"] == "email"
    assert forgot_res["target"] == "ow***@mvza.test"
    assert len(sent_mails) == 1
    m = re.search(r"\b(\d{6})\b", sent_mails[0]["text"])
    assert m
    code = m.group(1)

    # Cooldown blocks immediate second request
    with pytest.raises(HTTPException) as exc_rl:
        asyncio.run(server.jeweller_forgot_password(server.JewellerForgotBody(identifier=j.email), _fake_req(), db))
    assert exc_rl.value.status_code == 429

    # Wrong OTP decrements attempts and does NOT change password
    with pytest.raises(HTTPException) as exc_bad:
        asyncio.run(server.jeweller_reset_password(
            server.JewellerResetBody(reset_id=forgot_res["reset_id"], code="000000" if code != "000000" else "111111", new_password="NewStrong#Password99"),
            _fake_req(), db,
        ))
    assert exc_bad.value.status_code == 401
    assert "attempts left" in exc_bad.value.detail

    # Weak password rejected
    with pytest.raises(HTTPException) as exc_weak:
        asyncio.run(server.jeweller_reset_password(
            server.JewellerResetBody(reset_id=forgot_res["reset_id"], code=code, new_password="onlylettersnodigit"),
            _fake_req(), db,
        ))
    assert exc_weak.value.status_code == 400

    # Valid code resets password and clears brute-force lockout
    rst_res = asyncio.run(server.jeweller_reset_password(
        server.JewellerResetBody(reset_id=forgot_res["reset_id"], code=code, new_password="BrandNew#Gold2026"),
        _fake_req(), db,
    ))
    assert rst_res == {"ok": True, "email": j.email}
    assert bcrypt.checkpw(b"BrandNew#Gold2026", j.password_hash.encode())
    assert f"jeweller:{j.email}" not in server.LOGIN_FAILS

    # Replay of same reset_id is rejected
    with pytest.raises(HTTPException) as exc_replay:
        asyncio.run(server.jeweller_reset_password(
            server.JewellerResetBody(reset_id=forgot_res["reset_id"], code=code, new_password="Another#Gold2026"),
            _fake_req(), db,
        ))
    assert exc_replay.value.status_code == 401


def test_forgot_password_falls_back_to_mobile_otp_for_username_only_shop(env_store, monkeypatch):
    _, _, sent_otps = env_store
    j = _make_jeweller(email="admin", phone="9876543210")
    db = _FakeDB(j)

    async def fake_find(db_arg, identifier, jeweller_id=""):
        return j if identifier.strip().lower() in ("admin", "9876543210") else None

    async def fake_otp_prov(jid):
        return {"scope": "master", "api_key": "k", "channel": "whatsapp", "template_id": "default"}

    monkeypatch.setattr(server, "_find_jeweller_for_reset", fake_find)
    monkeypatch.setattr(server, "_otp_provider_for", fake_otp_prov)

    res = asyncio.run(server.jeweller_forgot_password(
        server.JewellerForgotBody(identifier="admin", channel="auto"), _fake_req("198.51.100.2"), db,
    ))
    assert res["channel"] == "phone"
    assert res["sent_via"] == "whatsapp"
    assert res["target"] == "******3210"
    assert len(sent_otps) == 1

    # Can complete reset using WhatsApp OTP
    done = asyncio.run(server.jeweller_reset_password(
        server.JewellerResetBody(reset_id=res["reset_id"], code=sent_otps[0]["code"], new_password="Mvza#Strong2026"),
        _fake_req(), db,
    ))
    assert done == {"ok": True, "email": "admin"}
    assert bcrypt.checkpw(b"Mvza#Strong2026", j.password_hash.encode())


def test_master_direct_shop_password_reset(env_store):
    j = _make_jeweller(email="admin")
    db = _FakeDB(j)
    admin = SimpleNamespace(id="m1", username="master")
    server.LOGIN_FAILS["jeweller:admin"] = [1.0]

    res = asyncio.run(server.master_jeweller_password(
        j.id, server.MasterShopPasswordBody(new_password="MasterSet#2026"), admin=admin, db=db,
    ))
    assert res == {"ok": True, "business_name": "MVZA Jewels", "email": "admin"}
    assert bcrypt.checkpw(b"MasterSet#2026", j.password_hash.encode())
    assert "jeweller:admin" not in server.LOGIN_FAILS
