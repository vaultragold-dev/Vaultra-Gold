"""Push notifications to iPhones, sent straight to Apple (APNs HTTP/2 provider API, token based).

Each shop publishes its iOS app from its OWN Apple Developer account, so each shop connects its own APNs Auth Key
(Shop panel → Push Notifications → iPhone): the .p8 file, its Key ID and the Team ID. One key works for every app of
that Apple account. No Firebase is involved on iOS: the app hands us the phone's APNs device token directly.
"""
import os
import re
import time
from typing import Optional

import httpx
import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from push_fcm import PushError

# APNS_API_BASE is for tests only: it points both Apple endpoints at a local stand-in.
_TEST_BASE = (os.environ.get("APNS_API_BASE") or "").rstrip("/")
APNS_PROD = _TEST_BASE or "https://api.push.apple.com"  # App Store and TestFlight builds
APNS_SANDBOX = _TEST_BASE or "https://api.sandbox.push.apple.com"  # builds run from Xcode
TOKEN_TTL = 50 * 60  # Apple accepts a provider token for 60 minutes and refuses ones refreshed more often than every 20
_JWTS: dict = {}  # (team_id, key_id) -> (provider token, issued at)
_ID = re.compile(r"^[A-Z0-9]{10}$")
_DEVICE = re.compile(r"^[0-9a-fA-F]{32,400}$")
# Apple's reasons that mean "this phone will never get it": the app was removed, or the token is from another app
_GONE = ("BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic", "ExpiredToken")


def is_device_token(token: str) -> bool:
    """An APNs device token is plain hex. Checked before it is ever put into a URL."""
    return bool(_DEVICE.match(token or ""))


def parse_key(p8: str, key_id: str, team_id: str) -> dict:
    """Checks an APNs Auth Key (.p8) with its Key ID and Team ID, and keeps only what sending needs."""
    key_id, team_id = (key_id or "").strip().upper(), (team_id or "").strip().upper()
    if not _ID.match(key_id):
        raise PushError("The Key ID is 10 letters and digits. It is shown next to the key in Apple Developer → Keys (and in the file name AuthKey_XXXXXXXXXX.p8).")
    if not _ID.match(team_id):
        raise PushError("The Team ID is 10 letters and digits. It is shown in Apple Developer → Membership details.")
    pem = (p8 or "").strip()
    if "PRIVATE KEY" not in pem:
        raise PushError("This is not an APNs Auth Key. In Apple Developer open Keys, create a key with Apple Push Notifications service (APNs) ticked and upload the .p8 file.")
    try:
        key = serialization.load_pem_private_key(pem.encode(), password=None)
    except (ValueError, TypeError):
        raise PushError("The .p8 file could not be read. Download the key again from Apple Developer (it can be downloaded only once; create a new key if needed).")
    if not isinstance(key, ec.EllipticCurvePrivateKey) or key.curve.name != "secp256r1":
        raise PushError("This key is not an APNs Auth Key (.p8). Upload the AuthKey_XXXXXXXXXX.p8 file from Apple Developer → Keys.")
    return {"key": pem, "key_id": key_id, "team_id": team_id}


def provider_token(cfg: dict) -> str:
    ck = (cfg["team_id"], cfg["key_id"])
    cached = _JWTS.get(ck)
    now = int(time.time())
    if cached and now - cached[1] < TOKEN_TTL:
        return cached[0]
    tok = jwt.encode({"iss": cfg["team_id"], "iat": now}, cfg["key"], algorithm="ES256", headers={"kid": cfg["key_id"]})
    _JWTS[ck] = (tok, now)
    return tok


def new_client() -> httpx.AsyncClient:
    """APNs speaks HTTP/2 only. One client is reused for a whole batch (one connection, many notifications)."""
    try:
        return httpx.AsyncClient(http2=True, timeout=20)
    except ImportError:
        raise PushError("The server is missing the 'h2' package that Apple's push service needs (pip install h2).", "forbidden")


async def _post(client: httpx.AsyncClient, base: str, cfg: dict, device_token: str, bundle_id: str, payload: dict):
    headers = {"authorization": "bearer " + provider_token(cfg), "apns-topic": bundle_id, "apns-push-type": "alert",
               "apns-priority": "10", "apns-expiration": str(int(time.time()) + 86400)}  # Apple keeps it a day for a phone that is off
    try:
        r = await client.post(f"{base}/3/device/{device_token}", json=payload, headers=headers)
    except httpx.HTTPError as e:
        raise PushError(f"Could not reach Apple ({type(e).__name__})", "retry")
    try:
        reason = str((r.json() or {}).get("reason") or "") if r.content else ""
    except ValueError:
        reason = ""
    return r.status_code, reason


async def send(cfg: dict, device_token: str, bundle_id: str, title: str, body: str, data: Optional[dict] = None,
               client: Optional[httpx.AsyncClient] = None) -> str:
    """Sends one notification. Returns "sent", or "gone" when the phone's token is no longer valid (delete it)."""
    if not is_device_token(device_token):
        return "gone"
    extra = {str(k): str(v) for k, v in (data or {}).items()}
    # "body" is where the app's notification library looks for the custom data of a remote notification
    payload = {"aps": {"alert": {"title": (title or "")[:200], "body": (body or "")[:1000]}, "sound": "default"}, **extra, "body": extra}
    own = client is None
    client = client or new_client()
    try:
        status, reason = await _post(client, APNS_PROD, cfg, device_token, bundle_id, payload)
        if status == 403 and reason == "ExpiredProviderToken":  # our cached token aged out early: sign a new one, once
            _JWTS.pop((cfg["team_id"], cfg["key_id"]), None)
            status, reason = await _post(client, APNS_PROD, cfg, device_token, bundle_id, payload)
        if status == 400 and reason == "BadDeviceToken" and APNS_SANDBOX != APNS_PROD:
            # a build run from Xcode registers with Apple's sandbox: its token is unknown to production
            status, reason = await _post(client, APNS_SANDBOX, cfg, device_token, bundle_id, payload)
    finally:
        if own:
            await client.aclose()
    if status == 200:
        return "sent"
    if status == 410 or reason in _GONE:
        return "gone"
    if status == 403:
        _JWTS.pop((cfg["team_id"], cfg["key_id"]), None)
        raise PushError("Apple rejected this key. Check that the Key ID and Team ID belong to the uploaded .p8 file and that the key "
                        "has Apple Push Notifications service (APNs) enabled.", "auth")
    if reason in ("TopicDisallowed", "BadTopic", "MissingTopic"):
        raise PushError(f"Apple does not allow this key to send to {bundle_id}. The app must belong to the same Apple Developer team "
                        "as the key, with Push Notifications enabled for its App ID.", "forbidden")
    if status == 429 or status >= 500:
        raise PushError(f"Apple is busy ({status} {reason}). It is tried again.", "retry")
    raise PushError(f"Apple refused the notification ({status} {reason or 'no reason given'})")


async def check(cfg: dict, bundle_id: str) -> None:
    """Proves the key can sign for Apple before it is saved: a made-up phone token must be answered with "bad device
    token" (the key was accepted), not with "invalid provider token". Raises PushError otherwise."""
    client = new_client()
    try:
        status, reason = await _post(client, APNS_PROD, cfg, "0" * 64, bundle_id, {"aps": {"alert": {"title": "check", "body": "check"}}})
    finally:
        await client.aclose()
    if status == 403:
        _JWTS.pop((cfg["team_id"], cfg["key_id"]), None)
        raise PushError("Apple rejected this key. Check that the Key ID and Team ID are exactly as shown in Apple Developer, that they "
                        "belong to the uploaded .p8 file, and that the key has Apple Push Notifications service (APNs) ticked.", "auth")
    if reason in ("TopicDisallowed", "BadTopic", "MissingTopic"):
        raise PushError(f"Apple does not allow this key to send to {bundle_id}. The app must belong to the same Apple Developer team as the key.", "forbidden")
    if status in (200, 400, 410):
        return  # 400 BadDeviceToken / 410: Apple accepted the key and only refused the made-up phone
    raise PushError(f"Apple could not check the key right now ({status} {reason}). Please try again in a minute.", "retry")
