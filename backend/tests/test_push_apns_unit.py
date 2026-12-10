# Unit tests for push_apns.py (iPhone push, sent straight to Apple) and the notification preferences in server.py.
# No network: Apple's answers are replayed through a mock transport.
# Run: python -m pytest -c NUL tests/test_push_apns_unit.py -v
import asyncio, json, os, sys
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx, jwt, pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")
import push_apns as apns
from push_fcm import PushError

KEY = ec.generate_private_key(ec.SECP256R1())
P8 = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
PUB = KEY.public_key()
CFG = {"key": P8, "key_id": "ABC123DEFG", "team_id": "TEAM123456"}
BUNDLE = "in.mvzajewels.gold"
PHONE = "a1b2c3d4" * 8  # an APNs device token is 64 hex characters


def run(handler, coro_fn):
    """Runs coro_fn() with Apple replaced by handler(request) -> (status, body dict or None)."""
    seen = []

    def transport(request):
        seen.append(request)
        status, body = handler(request)
        return httpx.Response(status, json=body) if body is not None else httpx.Response(status)

    apns._JWTS.clear()
    with patch.object(apns, "new_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(transport))):
        return asyncio.run(coro_fn()), seen


def test_parse_key_accepts_a_real_p8_and_normalises_ids():
    cfg = apns.parse_key(P8, " abc123defg ", "team123456")
    assert cfg == {"key": P8.strip(), "key_id": "ABC123DEFG", "team_id": "TEAM123456"}


@pytest.mark.parametrize("p8,key_id,team_id,word", [
    (P8, "SHORT", "TEAM123456", "Key ID"),
    (P8, "ABC123DEFG", "bad team!", "Team ID"),
    ("hello", "ABC123DEFG", "TEAM123456", "not an APNs Auth Key"),
    ("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----", "ABC123DEFG", "TEAM123456", "could not be read"),
])
def test_parse_key_rejects_wrong_input(p8, key_id, team_id, word):
    with pytest.raises(PushError) as e:
        apns.parse_key(p8, key_id, team_id)
    assert word in str(e.value)


def test_parse_key_rejects_a_key_of_the_wrong_kind():
    rsa_pem = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    with pytest.raises(PushError):
        apns.parse_key(rsa_pem, "ABC123DEFG", "TEAM123456")


def test_send_builds_the_request_apple_expects():
    res, seen = run(lambda r: (200, None), lambda: apns.send(CFG, PHONE, BUNDLE, "Gold dip", "24K is down 2%", {"type": "price_dip", "notification_id": 7}))
    assert res == "sent" and len(seen) == 1
    r = seen[0]
    assert str(r.url) == f"https://api.push.apple.com/3/device/{PHONE}"
    assert r.headers["apns-topic"] == BUNDLE and r.headers["apns-push-type"] == "alert" and r.headers["apns-priority"] == "10"
    scheme, tok = r.headers["authorization"].split(" ")
    assert scheme == "bearer"
    claims = jwt.decode(tok, PUB, algorithms=["ES256"])  # signed with the shop's key
    assert claims["iss"] == "TEAM123456" and jwt.get_unverified_header(tok)["kid"] == "ABC123DEFG"
    body = json.loads(r.content)
    assert body["aps"] == {"alert": {"title": "Gold dip", "body": "24K is down 2%"}, "sound": "default"}
    assert body["type"] == "price_dip" and body["body"] == {"type": "price_dip", "notification_id": "7"}


def test_provider_token_is_reused_between_notifications():
    async def two():
        c = apns.new_client()
        a = await apns.send(CFG, PHONE, BUNDLE, "a", "b", client=c)
        b = await apns.send(CFG, PHONE, BUNDLE, "a", "b", client=c)
        return a, b

    res, seen = run(lambda r: (200, None), two)
    assert res == ("sent", "sent")
    assert seen[0].headers["authorization"] == seen[1].headers["authorization"]  # Apple refuses tokens refreshed too often


@pytest.mark.parametrize("status,reason", [(410, "Unregistered"), (400, "DeviceTokenNotForTopic")])
def test_dead_phone_is_reported_as_gone(status, reason):
    res, _ = run(lambda r: (status, {"reason": reason}), lambda: apns.send(CFG, PHONE, BUNDLE, "t", "b"))
    assert res == "gone"


def test_bad_device_token_is_tried_on_the_sandbox_once():
    def handler(r):
        return (200, None) if "sandbox" in r.url.host else (400, {"reason": "BadDeviceToken"})

    res, seen = run(handler, lambda: apns.send(CFG, PHONE, BUNDLE, "t", "b"))
    assert res == "sent" and [r.url.host for r in seen] == ["api.push.apple.com", "api.sandbox.push.apple.com"]
    res, seen = run(lambda r: (400, {"reason": "BadDeviceToken"}), lambda: apns.send(CFG, PHONE, BUNDLE, "t", "b"))
    assert res == "gone" and len(seen) == 2


def test_a_token_that_is_not_hex_never_reaches_the_url():
    for bad in ("../../3/device/x", "abc", "g" * 64, ""):
        res, seen = run(lambda r: (200, None), lambda b=bad: apns.send(CFG, b, BUNDLE, "t", "b"))
        assert res == "gone" and seen == []
    assert apns.is_device_token(PHONE) and not apns.is_device_token(PHONE + "/x")


def test_rejected_key_raises_auth_and_forgets_the_cached_token():
    with pytest.raises(PushError) as e:
        run(lambda r: (403, {"reason": "InvalidProviderToken"}), lambda: apns.send(CFG, PHONE, BUNDLE, "t", "b"))
    assert e.value.code == "auth" and apns._JWTS == {}


def test_expired_provider_token_is_signed_again_once():
    calls = []

    def handler(r):
        calls.append(1)
        return (403, {"reason": "ExpiredProviderToken"}) if len(calls) == 1 else (200, None)

    res, seen = run(handler, lambda: apns.send(CFG, PHONE, BUNDLE, "t", "b"))
    assert res == "sent" and len(seen) == 2


def test_wrong_team_for_the_app_is_a_clear_error():
    with pytest.raises(PushError) as e:
        run(lambda r: (400, {"reason": "TopicDisallowed"}), lambda: apns.send(CFG, PHONE, BUNDLE, "t", "b"))
    assert e.value.code == "forbidden" and BUNDLE in str(e.value)


def test_apple_busy_is_retryable():
    for status in (429, 503):
        with pytest.raises(PushError) as e:
            run(lambda r, s=status: (s, {"reason": "TooManyRequests"}), lambda: apns.send(CFG, PHONE, BUNDLE, "t", "b"))
        assert e.value.code == "retry"


def test_check_accepts_a_working_key_and_rejects_a_wrong_one():
    _, seen = run(lambda r: (400, {"reason": "BadDeviceToken"}), lambda: apns.check(CFG, BUNDLE))  # key accepted, made-up phone refused
    assert seen[0].url.path == "/3/device/" + "0" * 64
    with pytest.raises(PushError) as e:
        run(lambda r: (403, {"reason": "InvalidProviderToken"}), lambda: apns.check(CFG, BUNDLE))
    assert e.value.code == "auth"
    with pytest.raises(PushError):
        run(lambda r: (400, {"reason": "TopicDisallowed"}), lambda: apns.check(CFG, BUNDLE))


# ── server.py: what the customer switched off is not pushed ──
import server  # noqa: E402


def test_notification_type_to_preference_map():
    assert server.PUSH_PREF_FOR["price_dip"] == "price_alerts" and server.PUSH_PREF_FOR["offer"] == "offers"
    for transactional in ("sip", "scheme", "message", "general", "kyc", "test"):
        assert transactional not in server.PUSH_PREF_FOR  # these can never be muted


def test_notif_muted_reads_only_switched_off_preferences():
    rows = [("notifpref:c1", json.dumps({"price_alerts": False, "offers": True})),
            ("notifpref:c2", json.dumps({"price_alerts": True, "offers": True})),
            ("notifpref:c3", "not json"),
            ("notifpref:c4", json.dumps({"price_alerts": False, "offers": False}))]

    async def execute(stmt, params=None):
        assert sorted(params["k"]) == ["notifpref:c1", "notifpref:c2", "notifpref:c3", "notifpref:c4"]
        return SimpleNamespace(all=lambda: rows)

    db = SimpleNamespace(execute=execute)
    out = asyncio.run(server._notif_muted(db, ["c1", "c2", "c3", "c4"]))
    assert out == {"c1": {"price_alerts"}, "c4": {"price_alerts", "offers"}}
    assert asyncio.run(server._notif_muted(db, [])) == {}


def test_prefs_default_to_on_and_are_saved_per_customer():
    store = {}

    async def fake_get(key):
        return dict(store.get(key, {}))

    async def fake_set(key, value=None):
        store[key] = json.loads(value)

    cust = SimpleNamespace(id="c9")
    with patch.object(server, "_json_setting", new=AsyncMock(side_effect=fake_get)), patch.object(server, "_setting", new=AsyncMock(side_effect=fake_set)):
        assert asyncio.run(server.my_notification_prefs(customer=cust)) == {"price_alerts": True, "offers": True}
        saved = asyncio.run(server.save_notification_prefs(server.NotifPrefsBody(price_alerts=False), customer=cust))
        assert saved == {"price_alerts": False, "offers": True} and store["notifpref:c9"] == saved
        assert asyncio.run(server.my_notification_prefs(customer=cust)) == saved


def test_ios_device_token_must_be_hex():
    body = server.PushTokenBody(token="../../../etc/passwd-not-a-token", platform="ios")
    with pytest.raises(server.HTTPException) as e:
        asyncio.run(server.device_push_token(body, customer=SimpleNamespace(id="c1", jeweller_id="j1"), db=SimpleNamespace()))
    assert e.value.status_code == 400


def test_apns_cfg_only_when_connected_and_switched_on():
    enc = server._enc(P8)
    for rec, want in (({}, False), ({"key_enc": enc, "enabled": False}, False), ({"key_enc": enc, "enabled": True, "key_id": "K", "team_id": "T"}, True)):
        with patch.object(server, "_json_setting", new=AsyncMock(return_value=rec)):
            cfg = asyncio.run(server._apns_cfg("j1"))
        assert bool(cfg) is want
        if want:
            assert cfg == {"key": P8, "key_id": "K", "team_id": "T"}


# ── server.py: the worker sends each notification to the right service, and honours what the customer muted ──
class _Result:
    def __init__(self, rows=None, first=None):
        self._rows, self._first = rows or [], first

    def first(self):
        return self._first

    def all(self):
        return self._rows

    def scalars(self):
        return SimpleNamespace(all=lambda: self._rows)


def test_push_worker_routes_android_to_firebase_iphone_to_apple_and_skips_muted():
    N = lambda nid, cid, ntype: SimpleNamespace(id=nid, customer_id=cid, title="T " + nid, message="M", type=ntype, pushed_at=None)
    notes = [N("n1", "c1", "price_dip"), N("n2", "c2", "price_dip"), N("n3", "c2", "sip")]
    devices = [SimpleNamespace(customer_id="c1", token="fcm-token-c1", platform="android"),
               SimpleNamespace(customer_id="c1", token="aa" * 32, platform="ios"),
               SimpleNamespace(customer_id="c2", token="bb" * 32, platform="ios")]
    deleted = []

    class Session:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def commit(self):
            pass

        async def execute(self, stmt, params=None):
            s = str(stmt)
            if s.startswith("DELETE"):
                deleted.append(stmt)
                return _Result()
            if "app_settings" in s:
                assert params["k"] == ["notifpref:c1"] or sorted(params["k"]) == ["notifpref:c1", "notifpref:c2"]
                return _Result([("notifpref:c2", json.dumps({"price_alerts": False, "offers": True}))])
            if "FROM notifications" in s:
                return _Result([(n, "j1") for n in notes])
            if "FROM jewellers" in s:
                return _Result([SimpleNamespace(id="j1", bundle_id=BUNDLE, business_name="MVZA")])
            if "FROM push_devices" in s and "push_devices.token" not in s:
                return _Result(first=("d1",))
            if "FROM push_devices" in s:
                return _Result(devices)
            raise AssertionError("unexpected query: " + s[:120])

    fcm_calls, apns_calls = [], []

    async def fcm_send(sa, token, title, message, data, client=None):
        fcm_calls.append((token, data["notification_id"]))
        return "sent"

    async def apns_send(cfg, token, bundle, title, message, data, client=None):
        apns_calls.append((token, bundle, data["notification_id"], data["type"]))
        return "gone" if token == "bb" * 32 else "sent"

    with patch.object(server, "AsyncSessionLocal", Session), \
         patch.object(server, "_push_sa", new=AsyncMock(return_value={"project_id": "p"})), \
         patch.object(server, "_apns_cfg", new=AsyncMock(return_value=CFG)), \
         patch.object(server.push, "send", new=fcm_send), \
         patch.object(server.apns, "send", new=apns_send), \
         patch.object(server.apns, "new_client", lambda: SimpleNamespace(aclose=AsyncMock())), \
         patch.object(server, "_setting", new=AsyncMock()), patch.object(server, "_json_setting", new=AsyncMock(return_value={})):
        count = asyncio.run(server._push_pending())

    assert count == 3 and all(n.pushed_at for n in notes)
    assert fcm_calls == [("fcm-token-c1", "n1")]  # Android phone -> the shop's Firebase
    assert sorted(apns_calls) == [("aa" * 32, BUNDLE, "n1", "price_dip"), ("bb" * 32, BUNDLE, "n3", "sip")]  # iPhones -> Apple
    assert not any(c[2] == "n2" for c in apns_calls)  # c2 switched price alerts off; the SIP notice still went
    assert len(deleted) == 1  # the iPhone Apple reported as gone is forgotten
