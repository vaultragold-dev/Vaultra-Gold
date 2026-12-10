"""Offline unit tests: a SIP is shown as cancelled only after the UPI AutoPay mandate is confirmed revoked,
token webhooks keep SIP and mandate in step, and the passbook filters build the right query.
Run: python -m pytest -c NUL tests/test_sip_cancel_flow.py -v
"""
import asyncio
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import server  # noqa: E402


class FakeDB:
    """Just enough of an AsyncSession: every execute() answers with the same object / rows."""

    def __init__(self, obj=None, rows=None):
        self.obj, self.rows, self.added, self.commits, self.stmts = obj, rows or [], [], 0, []

    async def execute(self, stmt, *a, **kw):
        self.stmts.append(stmt)
        return SimpleNamespace(scalar_one_or_none=lambda: self.obj, all=lambda: self.rows,
                               scalars=lambda: SimpleNamespace(all=lambda: []))

    def add(self, o):
        self.added.append(o)

    async def commit(self):
        self.commits += 1


def _sip(status="active"):
    return SimpleNamespace(id="sip1", customer_id="c1", jeweller_id="j1", status=status, last_status="", last_error="")


CUSTOMER = SimpleNamespace(id="c1", jeweller_id="j1")


def test_cancel_stays_cancelling_until_the_bank_confirms():
    sip, db = _sip(), None
    db = FakeDB(sip)
    seen = {}

    async def fake_cancel(jid, kind, oid):
        seen["status_when_bank_was_called"] = sip.status  # debits must already be blocked before the bank is asked
        seen["commits_before"] = db.commits
        return {"ok": False, "revoked": False, "status": "cancelling", "rzp_status": "cancellation_initiated", "message": server.MSG_CANCEL_SENT}

    with patch.object(server, "_mandate_cancel", new=AsyncMock(side_effect=fake_cancel)):
        res = asyncio.run(server.cancel_sip("sip1", customer=CUSTOMER, db=db))

    assert seen == {"status_when_bank_was_called": "cancelling", "commits_before": 1}
    assert res["ok"] is False and res["status"] == "cancelling" and res["mandate_status"] == "cancellation_initiated"
    assert sip.status == "cancelling" and sip.last_error == server.MSG_CANCEL_SENT
    assert db.added == []  # no "SIP cancelled" notification before it really is


def test_cancel_is_final_only_when_mandate_is_revoked():
    sip = _sip()
    db = FakeDB(sip)
    with patch.object(server, "_mandate_cancel", new=AsyncMock(return_value={"ok": True, "revoked": True, "status": "cancelled", "message": "x"})):
        res = asyncio.run(server.cancel_sip("sip1", customer=CUSTOMER, db=db))
    assert res["ok"] is True and res["status"] == "cancelled"
    assert sip.status == "cancelled" and sip.last_error == ""
    assert len(db.added) == 1 and db.added[0].type == "sip" and "revoked" in db.added[0].message


def test_cancel_again_on_a_cancelled_sip_does_nothing():
    sip = _sip("cancelled")
    db = FakeDB(sip)
    mc = AsyncMock()
    with patch.object(server, "_mandate_cancel", new=mc):
        res = asyncio.run(server.cancel_sip("sip1", customer=CUSTOMER, db=db))
    assert res["status"] == "cancelled" and mc.await_count == 0 and db.commits == 0


def test_retry_tap_while_cancelling_rechecks_without_resetting_state():
    sip = _sip("cancelling")
    db = FakeDB(sip)
    with patch.object(server, "_mandate_cancel", new=AsyncMock(return_value={"ok": False, "revoked": False, "status": "cancelling",
                                                                             "rzp_status": "confirmed", "message": server.MSG_CANCEL_RETRY})):
        res = asyncio.run(server.cancel_sip("sip1", customer=CUSTOMER, db=db))
    assert res["status"] == "cancelling" and sip.status == "cancelling" and db.commits == 1


def _webhook(event, mandate, sip):
    db = FakeDB(sip, rows=[("mandate:sip:sip1", json.dumps(mandate))])
    saved = {}

    async def fake_put(kind, oid, rec):
        saved["rec"] = dict(rec)

    with patch.object(server, "_mandate_put", new=AsyncMock(side_effect=fake_put)):
        asyncio.run(server._handle_token_webhook(db, "j1", event, {"id": "token_abc"}))
    return db, saved.get("rec")


def test_token_cancelled_webhook_closes_a_cancelling_sip():
    sip = _sip("cancelling")
    db, rec = _webhook("token.cancelled", {"token": "token_abc", "jid": "j1", "status": "cancelling"}, sip)
    assert rec["status"] == "cancelled" and rec["rzp_status"] == "cancelled"
    assert sip.status == "cancelled" and len(db.added) == 1 and db.added[0].title == "SIP cancelled"


def test_token_cancelled_in_upi_app_stops_an_active_sip():
    sip = _sip("active")
    db, rec = _webhook("token.cancelled", {"token": "token_abc", "jid": "j1", "status": "active"}, sip)
    assert sip.status == "cancelled" and rec["status"] == "cancelled" and len(db.added) == 1


def test_late_pause_or_confirm_event_never_undoes_a_cancellation():
    for event in ("token.paused", "token.confirmed"):
        sip = _sip("cancelling")
        db, rec = _webhook(event, {"token": "token_abc", "jid": "j1", "status": "cancelling"}, sip)
        assert rec is None and sip.status == "cancelling" and db.added == []


def test_token_of_another_shop_is_ignored():
    sip = _sip("active")
    db, rec = _webhook("token.cancelled", {"token": "token_abc", "jid": "other-shop", "status": "active"}, sip)
    assert rec is None and sip.status == "active"


def test_debit_refused_on_dead_or_paused_mandate_brings_sip_in_line():
    for st, want in (("cancelled", "cancelled"), ("expired", "cancelled"), ("paused", "paused"), ("cancellation_initiated", "cancelling")):
        sip, db = _sip("active"), FakeDB()
        with patch.object(server, "_mandate_put", new=AsyncMock()):
            asyncio.run(server._sip_mandate_lost(db, sip, {"token": "token_abc", "status": "active"}, st))
        assert sip.status == want, st


def test_passbook_filters_build_one_combined_query():
    db = FakeDB()
    asyncio.run(server.my_transactions(type="sip", metal="silver", days=30, date_from="2026-11-01", date_to="2026-11-30", customer=CUSTOMER, db=db))
    sql = str(db.stmts[0])
    assert "transactions.customer_id" in sql and "transactions.type" in sql and "transactions.metal" in sql
    assert sql.count("transactions.created_at") >= 4  # days + from + to + ORDER BY
    assert "LIMIT" in sql.upper()
    db2 = FakeDB()
    asyncio.run(server.my_transactions(type="all", metal=None, days=None, date_from=None, date_to=None, customer=CUSTOMER, db=db2))
    assert "transactions.metal" not in str(db2.stmts[0]).split("WHERE", 1)[1]


def test_webhook_seen_records_token_events_and_is_throttled():
    store, writes = {}, []

    async def fake_get(key):
        return dict(store.get(key, {}))

    async def fake_set(key, value=None):
        store[key] = json.loads(value)
        writes.append(key)

    with patch.object(server, "_json_setting", new=AsyncMock(side_effect=fake_get)), \
         patch.object(server, "_setting", new=AsyncMock(side_effect=fake_set)):
        asyncio.run(server._webhook_seen("j1", "payment.captured"))
        assert set(store["rzp_whseen:j1"]) == {"any"}
        asyncio.run(server._webhook_seen("j1", "payment.captured"))  # within 10 minutes: no second write
        assert len(writes) == 1
        asyncio.run(server._webhook_seen("j1", "token.cancelled"))  # first AutoPay event is always recorded
        assert set(store["rzp_whseen:j1"]) == {"any", "token"} and len(writes) == 2


def test_shop_guide_lists_the_autopay_webhook_events():
    assert server.RZP_EVENTS_AUTOPAY == ["token.confirmed", "token.rejected", "token.paused", "token.cancelled"]
    html = (BACKEND / "templates" / "jeweller_admin.html").read_text(encoding="utf-8")
    assert "webhook_events_autopay" in html and "webhook_events_payment" in html
    assert "Do not skip the four" in html and "Already added the webhook earlier?" in html
