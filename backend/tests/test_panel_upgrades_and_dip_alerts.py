"""Offline unit tests for Master/Shop panel upgrades, Security & Controls, Audit IP/Device + Clear,
Shop Edit, Bifurcation Invoices backfill, Razorpay UPI AutoPay cancel (PUT) / re-verify, and Auto Price-Dip Alerts.
Run: python -m pytest -c NUL tests/test_panel_upgrades_and_dip_alerts.py -v
"""
import asyncio
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import server  # noqa: E402


# 1. User-Agent / Device parser & Audit IP/Device capture
def test_parse_device_labels():
    assert server._parse_device("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36") == "Chrome · Windows Desktop"
    assert server._parse_device("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0") == "Edge · Windows Desktop"
    assert server._parse_device("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Safari/605.1.15") == "Safari · macOS Desktop"
    assert server._parse_device("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36") == "Chrome · Android Mobile"
    assert server._parse_device("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1") == "Safari · iPhone"
    assert server._parse_device("") == "Unknown device"


def test_audit_captures_ip_and_device_from_context():
    added = []
    db = SimpleNamespace(add=lambda obj: added.append(obj))
    actor = SimpleNamespace(id="m1", name="Master Admin")
    tok = server._REQ_META.set({"ip": "49.36.120.11", "device": "Chrome · Windows Desktop"})
    try:
        asyncio.run(server.audit(db, "master", actor, "shop.edit", "MVZA Jewels", {"city": "Ahmedabad"}, "j1"))
    finally:
        server._REQ_META.reset(tok)
    assert len(added) == 1
    row = added[0]
    assert row.detail["ip"] == "49.36.120.11"
    assert row.detail["device"] == "Chrome · Windows Desktop"
    assert row.detail["city"] == "Ahmedabad"
    out = server._audit_row(row)
    assert out["ip"] == "49.36.120.11"
    assert out["device"] == "Chrome · Windows Desktop"
    assert "ip" not in out["detail"] and "device" not in out["detail"]
    assert out["detail"]["city"] == "Ahmedabad"


# 2. Security & Controls: mc_put immediately unfreezes freeze_guard and broadcasts over WebSocket
def test_mc_put_broadcasts_and_updates_freeze_guard():
    orig_ctl = json.loads(json.dumps(server.CONTROLS))
    orig_move = dict(server.RATE_MOVE)
    orig_feed = dict(server.RATE_FEED)
    orig_price = dict(server.PRICE)
    try:
        server.PRICE["real"] = True
        server.RATE_MOVE.update(frozen=True, at=server.now_utc() - server.timedelta(hours=1), sig=(10000, 100))
        server.RATE_FEED.update(source="offline", error="frozen")
        db = SimpleNamespace(add=lambda *a, **kw: None, commit=AsyncMock())
        admin = SimpleNamespace(id="m1", name="Admin")
        body = server.ControlsUpdate(
            rates=False, booking=False, freeze_guard=False,
            min_investment=1000, max_investment=100000, daily_limit=200000,
            shops={"j1": {"rates": False, "booking": False, "kyc_buy": False}},
        )
        bcast = MagicMock()
        with patch.object(server, "_setting", new=AsyncMock()), \
             patch.object(server, "schedule_broadcast", bcast):
            res = asyncio.run(server.mc_put(body, admin=admin, db=db))
        assert res["ok"] is True
        assert bcast.call_count == 1
        assert server.RATE_MOVE["frozen"] is False
        assert server.RATE_FEED["source"] == "mt5"
        p = server.price_payload("j1")
        assert p["rates_hidden"] is True and p["buy"] == 0 and p["has_live"] is False
    finally:
        server.CONTROLS.clear(); server.CONTROLS.update(orig_ctl)
        server.RATE_MOVE.clear(); server.RATE_MOVE.update(orig_move)
        server.RATE_FEED.clear(); server.RATE_FEED.update(orig_feed)
        server.PRICE.clear(); server.PRICE.update(orig_price)


# 3. Razorpay UPI AutoPay real cancellation: PUT .../cancel, and "cancelled" only once NPCI has confirmed it
def _run_mandate_cancel(mandate, fake_rzp):
    saved, calls = {}, []

    async def rzp(cfg, method, path, body=None):
        calls.append((method, path))
        return await fake_rzp(method, path)

    async def fake_put(kind, oid, rec):
        saved["rec"] = dict(rec)

    with patch.object(server, "_mandate_get", new=AsyncMock(return_value=dict(mandate))), \
         patch.object(server, "_pay_cfg", new=AsyncMock(return_value={"key_id": "k", "key_secret": "s"})), \
         patch.object(server, "_rzp_call", new=AsyncMock(side_effect=rzp)), \
         patch.object(server, "_mandate_put", new=AsyncMock(side_effect=fake_put)):
        res = asyncio.run(server._mandate_cancel("j1", "sip", "sip1"))
    return res, saved.get("rec"), calls


TOKEN_PATH = "/customers/cust_123/tokens/token_abc"
ACTIVE_MANDATE = {"customer": "cust_123", "token": "token_abc", "status": "active", "jid": "j1"}


def test_token_status_reads_recurring_details_first():
    assert server._token_status({"recurring_details": {"status": "Confirmed"}, "status": None}) == "confirmed"
    assert server._token_status({"recurring_status": "cancelled"}) == "cancelled"
    assert server._token_status({"recurring_details": {"status": "paused"}, "recurring_status": "confirmed"}) == "paused"
    assert server._token_status({}) == "" and server._token_status(None) == ""


def test_mandate_cancel_uses_put_and_is_not_revoked_while_cancellation_initiated():
    """Razorpay answers "cancellation_initiated": NPCI has only been asked, so the SIP must NOT be shown as cancelled yet."""
    state = {"st": "confirmed"}

    async def fake_rzp(method, path):
        if method == "PUT" and path == TOKEN_PATH + "/cancel":
            state["st"] = "cancellation_initiated"
            return {"status": "cancellation_initiated"}
        if method == "GET" and path == TOKEN_PATH:
            return {"id": "token_abc", "recurring_details": {"status": state["st"]}}
        raise AssertionError(f"Unexpected Razorpay call: {method} {path}")

    res, rec, calls = _run_mandate_cancel(ACTIVE_MANDATE, fake_rzp)
    assert ("PUT", TOKEN_PATH + "/cancel") in calls and not any(m == "POST" for m, _ in calls)
    assert res["revoked"] is False and res["status"] == "cancelling" and res["rzp_status"] == "cancellation_initiated"
    assert rec["status"] == "cancelling" and rec["rzp_status"] == "cancellation_initiated"
    assert rec["cancel_requested_at"] and rec["cancel_requests"] == 1 and "cancel_error" not in rec


def test_mandate_cancel_revoked_once_npci_confirms():
    async def fake_rzp(method, path):
        if method == "GET":
            return {"id": "token_abc", "recurring_details": {"status": "cancelled"}}
        raise AssertionError("no cancel request is needed for a mandate that is already cancelled")

    pending = dict(ACTIVE_MANDATE, status="cancelling", rzp_status="cancellation_initiated", cancel_requested_at=server.now_iso())
    res, rec, calls = _run_mandate_cancel(pending, fake_rzp)
    assert res["ok"] is True and res["revoked"] is True and res["status"] == "cancelled"
    assert rec["status"] == "cancelled" and rec["rzp_status"] == "cancelled" and rec["cancelled_at"]
    assert calls == [("GET", TOKEN_PATH)]


def test_mandate_cancel_does_not_resend_within_razorpay_lock_window():
    """A second tap on Retry inside 60 s must only re-check: a second PUT would be refused (concurrent_request_in_progress)."""
    async def fake_rzp(method, path):
        if method == "GET":
            return {"id": "token_abc", "recurring_details": {"status": "cancellation_initiated"}}
        raise AssertionError("cancel must not be sent again so soon")

    pending = dict(ACTIVE_MANDATE, status="cancelling", cancel_requested_at=server.now_iso(), cancel_attempts=1)
    res, rec, calls = _run_mandate_cancel(pending, fake_rzp)
    assert res["revoked"] is False and rec["cancel_attempts"] == 2
    assert calls == [("GET", TOKEN_PATH)]


def test_mandate_cancel_keeps_cancelling_when_unverified():
    async def fake_rzp(method, path):
        if method == "PUT":
            raise server.HTTPException(502, "NPCI timeout")
        if method == "GET":
            return {"id": "token_abc", "recurring_details": {"status": "confirmed"}}
        raise AssertionError("Unexpected")

    res, rec, _ = _run_mandate_cancel(ACTIVE_MANDATE, fake_rzp)
    assert res["ok"] is False and res["revoked"] is False
    assert res["status"] == "cancelling"
    assert rec["status"] == "cancelling"
    assert rec["cancel_attempts"] == 1 and "NPCI timeout" in rec["cancel_error"]
    assert "NPCI timeout" not in res["message"]  # the customer sees a plain message, not the gateway error


def test_mandate_cancel_when_razorpay_is_unreachable_stays_cancelling():
    async def fake_rzp(method, path):
        raise server.HTTPException(502, "Could not reach Razorpay. Please try again")

    res, rec, _ = _run_mandate_cancel(ACTIVE_MANDATE, fake_rzp)
    assert res["revoked"] is False and rec["status"] == "cancelling"


def test_cancel_retry_backoff_grows():
    just_now = server.now_iso()
    assert server._cancel_retry_due({}) is True
    assert server._cancel_retry_due({"cancel_checked_at": just_now, "cancel_attempts": 1}) is False
    old = (server.now_utc() - server.timedelta(seconds=130)).isoformat()
    assert server._cancel_retry_due({"cancel_checked_at": old, "cancel_attempts": 1}) is True
    assert server._cancel_retry_due({"cancel_checked_at": old, "cancel_attempts": 4}) is False


def test_recurring_charge_refuses_a_mandate_that_is_not_usable():
    async def fake_rzp(cfg, method, path, body=None):
        if method == "GET":
            return {"id": "token_abc", "recurring_details": {"status": "cancellation_initiated"}}
        raise AssertionError("no order / debit may be created on a mandate that is being cancelled")

    cust = SimpleNamespace(id="c1", email="", wallet_id="W1", phone="9999999999")
    with patch.object(server, "_rzp_call", new=AsyncMock(side_effect=fake_rzp)):
        with pytest.raises(server.MandateNotUsable) as ei:
            asyncio.run(server._recurring_charge({"key_id": "k", "key_secret": "s"}, cust, dict(ACTIVE_MANDATE), 500.0, "r", {}, "sipr:s1"))
    assert ei.value.mandate_status == "cancellation_initiated" and ei.value.status_code == 400


def test_dip_quiet_hours_window():
    from datetime import datetime, timezone
    night = datetime(2026, 12, 10, 19, 30, tzinfo=timezone.utc)  # 01:00 Indian time
    noon = datetime(2026, 12, 10, 6, 30, tzinfo=timezone.utc)    # 12:00 Indian time
    with patch.object(server, "now_utc", return_value=night):
        assert server._dip_quiet_now({"quiet_start": 22, "quiet_end": 8}) is True
        assert server._dip_quiet_now({"quiet_start": 0, "quiet_end": 0}) is False
    with patch.object(server, "now_utc", return_value=noon):
        assert server._dip_quiet_now({"quiet_start": 22, "quiet_end": 8}) is False
        assert server._dip_quiet_now({"quiet_start": 9, "quiet_end": 18}) is True


# 4. Automatic Gold & Silver Dip Alert Engine (thresholds + cooldown + notifications)
def test_dip_alert_triggers_at_threshold_and_respects_cooldown():
    orig_dip = json.loads(json.dumps(server.DIP_STATE))
    orig_price = dict(server.PRICE)
    try:
        server.DIP_STATE["gold"] = {"peak": 10000.0, "peak_at": server.time.time(), "fired": {}}
        server.PRICE["base"] = 9400.0  # 6% drop from 10,000 peak
        added = []

        class FakeResult:
            def __init__(self, vals):
                self._vals = vals
            def scalars(self):
                return SimpleNamespace(all=lambda: self._vals)
            def all(self):
                return self._vals

        async def fake_exec(stmt, *a, **kw):
            s = str(stmt)
            if "FROM jewellers" in s:
                return FakeResult(["j1"])
            if "FROM customers" in s:
                return FakeResult([("c1", "j1"), ("c2", "j1")])
            return FakeResult([])

        db = SimpleNamespace(execute=fake_exec, add=lambda obj: added.append(obj))
        cfg = dict(server.DIP_DEFAULT_CFG, enabled=True, gold_thresholds=[5.0, 10.0], cooldown_hours=24, quiet_start=0, quiet_end=0)

        with patch.object(server, "dip_cfg", new=AsyncMock(return_value=cfg)), \
             patch.object(server, "_json_setting", new=AsyncMock(return_value={"items": []})), \
             patch.object(server, "_setting", new=AsyncMock()):
            res1 = asyncio.run(server.evaluate_dip_alerts("gold", 9400.0, db=db))
            # Second call at same 6% drop within cooldown must NOT spam again
            res2 = asyncio.run(server.evaluate_dip_alerts("gold", 9350.0, db=db))
            # Deeper 10% drop (8900) DOES trigger the 10% tier!
            res3 = asyncio.run(server.evaluate_dip_alerts("gold", 8900.0, db=db))

        assert res1["triggered"] is True and res1["threshold"] == 5.0 and res1["recipients"] == 2
        assert res2["triggered"] is False and res2["recipients"] == 0
        assert res3["triggered"] is True and res3["threshold"] == 10.0 and res3["recipients"] == 2
        assert len(added) == 4
        assert all(n.type == "price_dip" for n in added)
        assert "5%" in added[0].title and "10%" in added[2].title
    finally:
        server.DIP_STATE.clear(); server.DIP_STATE.update(orig_dip)
        server.PRICE.clear(); server.PRICE.update(orig_price)


# 5. Templates check: No visible MT5 / Market feed / Master Catalogue; Shop Bell & Edit Shop present
def test_templates_have_all_requested_ui_upgrades_and_no_visible_mt5():
    tpl = BACKEND / "templates"
    master_html = (tpl / "master_admin.html").read_text(encoding="utf-8")
    master_ext = (tpl / "master_ext.js").read_text(encoding="utf-8")
    app_studio = (tpl / "app_studio.js").read_text(encoding="utf-8")
    shop_html = (tpl / "jeweller_admin.html").read_text(encoding="utf-8")

    # Master: No Catalogue or Market & Feed in NAV, no Market feed card, no visible MT5 labels
    assert "['catalogue', 'Catalogue'" not in master_html
    assert "['rates', 'Market & Feed'" not in master_html
    assert "<h3>Market feed</h3>" not in master_html
    assert "MT5 Bridge" not in master_html
    assert "MT5 Bookings" not in master_html and "MT5 Bookings" not in master_ext
    assert "MT5 live" not in master_ext
    assert "live MT5 MCX feed" not in app_studio
    # Master: Edit shop, Overview Store Performance filter, Bifurcation metal/filter, Transactions filter, Audit clear + IP/Device, Dip alerts
    assert "editShop(" in master_html and "saveEditShop(" in master_html
    assert "ov-store-q" in master_html and "ov-store-sort" in master_html
    assert "inv-q" in master_html and "<th>Metal</th>" in master_html
    assert "tx-q" in master_html and "exportTxCsv()" in master_html
    assert "clearMasterAudit()" in master_ext and "IP &amp; Device" in master_ext
    assert "dip-alerts-card" in app_studio and "ctlSave(true)" in app_studio

    # Shop Panel: Catalogue kept, Top Header Bell + Dashboard unread card + Audit Log tab & Clear
    assert "['catalogue', 'Catalogue'" in shop_html
    assert "shop-bell-btn" in shop_html and "master-unread-notice" in shop_html
    assert "['audit', 'Audit Log'" in shop_html and "clearShopAudit()" in shop_html
    assert "market feed" not in shop_html.lower()
