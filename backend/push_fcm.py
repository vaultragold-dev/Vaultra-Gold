"""Push notifications through Firebase Cloud Messaging (HTTP v1).

Each shop connects its OWN Firebase project (Shop panel → Push Notifications): a service-account key lets this server send,
and google-services.json is baked into that shop's app at build time so its phones register with the same project.
"""
import json
import os
import time
from typing import Optional

import httpx
import jwt
from cryptography.hazmat.primitives import serialization

GOOGLE_TOKEN_AUDIENCE = "https://oauth2.googleapis.com/token"
# PUSH_API_BASE is for tests only: it points both Google endpoints at a local stand-in.
_TEST_BASE = (os.environ.get("PUSH_API_BASE") or "").rstrip("/")
TOKEN_URL = f"{_TEST_BASE}/token" if _TEST_BASE else GOOGLE_TOKEN_AUDIENCE
FCM_BASE = _TEST_BASE or "https://fcm.googleapis.com"
SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
_TOKENS: dict = {}  # client_email -> (access token, expiry time)


class PushError(Exception):
    def __init__(self, message: str, code: str = ""):
        super().__init__(message)
        self.code = code  # auth | forbidden | retry | ""


def parse_service_account(raw: str) -> dict:
    """Checks a Firebase service-account key file and keeps only what sending needs.
    The token_uri inside the file is ignored on purpose: tokens are always requested from Google."""
    try:
        d = json.loads(raw)
    except ValueError:
        raise PushError("The service account key is not a valid JSON file")
    if not isinstance(d, dict) or d.get("type") != "service_account" or not all(isinstance(d.get(k), str) and d.get(k) for k in ("project_id", "client_email", "private_key")):
        raise PushError("This is not a Firebase service account key. In Firebase open Project settings → Service accounts → Generate new private key.")
    try:
        serialization.load_pem_private_key(d["private_key"].encode(), password=None)
    except (ValueError, TypeError):
        raise PushError("The private key inside this file could not be read. Download a new key from Firebase.")
    return {"project_id": d["project_id"], "client_email": d["client_email"], "private_key": d["private_key"]}


def parse_google_services(raw: str, package: str = "") -> dict:
    """Checks google-services.json (the Android app's Firebase config) and that it is for this shop's app."""
    try:
        d = json.loads(raw)
    except ValueError:
        raise PushError("google-services.json is not a valid JSON file")
    info = d.get("project_info") if isinstance(d, dict) else None
    clients = d.get("client") if isinstance(d, dict) else None
    if not isinstance(info, dict) or not info.get("project_id") or not isinstance(clients, list):
        raise PushError("This is not a google-services.json file. In Firebase open Project settings → Your apps → Android app → download google-services.json.")
    packages = [str(((c.get("client_info") or {}).get("android_client_info") or {}).get("package_name") or "") for c in clients if isinstance(c, dict)]
    packages = [p for p in packages if p]
    if not packages:
        raise PushError("This google-services.json has no Android app in it. Add an Android app in Firebase first.")
    if package and package not in packages:
        raise PushError(f"This file is for {', '.join(packages)}, but your app's package name is {package}. "
                        f"In Firebase add an Android app with package name {package} and download its google-services.json.")
    return {"project_id": info["project_id"], "packages": packages}


async def access_token(sa: dict) -> str:
    cached = _TOKENS.get(sa["client_email"])
    if cached and cached[1] - time.time() > 120:
        return cached[0]
    now = int(time.time())
    assertion = jwt.encode({"iss": sa["client_email"], "scope": SCOPE, "aud": GOOGLE_TOKEN_AUDIENCE, "iat": now, "exp": now + 3600},
                           sa["private_key"], algorithm="RS256")
    try:
        async with httpx.AsyncClient(timeout=20) as c:
            r = await c.post(TOKEN_URL, data={"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": assertion})
    except httpx.HTTPError as e:
        raise PushError(f"Could not reach Google ({type(e).__name__}). Please try again.", "retry")
    try:
        d = r.json()
    except ValueError:
        d = {}
    if r.status_code != 200 or not d.get("access_token"):
        if r.status_code >= 500:
            raise PushError("Google is not responding right now. Please try again.", "retry")
        raise PushError("Google rejected this service account key. It may have been deleted in Firebase: generate a new key and upload it again.", "auth")
    _TOKENS[sa["client_email"]] = (d["access_token"], time.time() + int(d.get("expires_in") or 3600))
    return d["access_token"]


async def send(sa: dict, device_token: str, title: str, body: str, data: Optional[dict] = None, validate_only: bool = False,
               client: Optional[httpx.AsyncClient] = None) -> str:
    """Sends one notification. Returns "sent", or "gone" when the phone's token is no longer valid (delete it)."""
    msg = {"validate_only": validate_only, "message": {
        "token": device_token,
        "notification": {"title": (title or "")[:200], "body": (body or "")[:1000]},
        "data": {str(k): str(v) for k, v in (data or {}).items()},
        "android": {"priority": "HIGH", "notification": {"channel_id": "default", "sound": "default"}},
    }}
    headers = {"Authorization": "Bearer " + await access_token(sa)}
    url = f"{FCM_BASE}/v1/projects/{sa['project_id']}/messages:send"
    try:
        if client:
            r = await client.post(url, json=msg, headers=headers)
        else:
            async with httpx.AsyncClient(timeout=20) as c:
                r = await c.post(url, json=msg, headers=headers)
    except httpx.HTTPError as e:
        raise PushError(f"Could not reach Firebase ({type(e).__name__})", "retry")
    if r.status_code == 200:
        return "sent"
    try:
        err = (r.json() or {}).get("error") or {}
    except ValueError:
        err = {}
    detail = next((x.get("errorCode") for x in err.get("details") or [] if isinstance(x, dict) and x.get("errorCode")), "")
    text = str(err.get("message") or "")
    if detail == "UNREGISTERED" or (r.status_code == 404 and "project" not in text.lower()) or (r.status_code == 400 and "registration token" in text.lower()):
        return "gone"
    if r.status_code == 401:
        _TOKENS.pop(sa["client_email"], None)
        raise PushError("Google rejected this service account key. Generate a new key in Firebase and upload it again.", "auth")
    if r.status_code in (403, 404):
        raise PushError("Firebase refused the request. In Firebase open Project settings → Cloud Messaging and make sure "
                        "'Firebase Cloud Messaging API (V1)' is enabled, and that the key belongs to this project.", "forbidden")
    if r.status_code == 429 or r.status_code >= 500:
        raise PushError("Firebase is busy right now", "retry")
    raise PushError(text[:200] or f"Firebase error (HTTP {r.status_code})")


async def check(sa: dict):
    """Proves the key works and Cloud Messaging is switched on, without notifying anyone:
    a validate-only send to a made-up phone token (Firebase answers "invalid token" only after accepting the key)."""
    await send(sa, "connection-check-" + "0" * 135, "Connection check", "Connection check", validate_only=True)
