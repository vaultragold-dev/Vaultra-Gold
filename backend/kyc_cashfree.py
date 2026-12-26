"""Cashfree Secure ID client: PAN verification, DigiLocker (Aadhaar) and Reverse Penny Drop (bank account).

Credentials come from Master → KYC settings (stored in app_settings) or environment variables.
Only masked / minimal data is ever returned to callers (no full Aadhaar or account numbers are stored).

Cashfree rejects every call (sandbox too) unless the server IP is whitelisted in the Secure ID dashboard
(Developers → Two-Factor Authentication) or the request carries an x-cf-signature made with the account's public key.
"""
import base64
import re
import time
import uuid
from difflib import SequenceMatcher
from typing import Optional

import httpx

BASE = {"sandbox": "https://sandbox.cashfree.com/verification", "production": "https://api.cashfree.com/verification"}

# Problems only the platform owner can fix — customers get a generic message, the Master panel sees the real one.
_SETUP_CODES = {"ip_validation_failed", "authentication_failed", "insufficient_balance", "x-client-id_missing", "x-client-secret_value_invalid"}


class KycError(Exception):
    def __init__(self, message: str, status: int = 400, raw: Optional[dict] = None, admin: str = "", http: int = 0):
        super().__init__(message)
        self.status = status
        self.raw = raw or {}
        self.admin = admin or message  # full provider message, for the Master panel only
        self.http = http               # provider's own HTTP status
        self.code = str(self.raw.get("code") or "")


def _signature(cfg: dict) -> str:
    """x-cf-signature: RSA-OAEP(SHA-1) of "<client_id>.<unix time>" with the account's public key, valid for 5 minutes."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    try:
        key = serialization.load_pem_public_key(cfg["public_key"].strip().encode())
        msg = f"{cfg.get('client_id', '')}.{int(time.time())}".encode()
        return base64.b64encode(key.encrypt(msg, padding.OAEP(mgf=padding.MGF1(hashes.SHA1()), algorithm=hashes.SHA1(), label=None))).decode()
    except (ValueError, TypeError) as e:
        raise KycError("KYC service is not set up correctly yet. Please contact the store.", 503,
                       admin=f"The Cashfree public key could not be read ({type(e).__name__}). Paste the full PEM file.")


def _headers(cfg: dict) -> dict:
    h = {"x-client-id": cfg.get("client_id", ""), "x-client-secret": cfg.get("client_secret", ""), "Content-Type": "application/json"}
    if (cfg.get("public_key") or "").strip():
        h["x-cf-signature"] = _signature(cfg)
    return h


def _err_message(data, fallback: str) -> str:
    if isinstance(data, dict):
        for k in ("message", "error", "detail"):
            v = data.get(k)
            if isinstance(v, str) and v:
                return v
    return fallback


async def _call(cfg: dict, method: str, path: str, json: Optional[dict] = None, params: Optional[dict] = None) -> dict:
    if not cfg.get("client_id") or not cfg.get("client_secret"):
        raise KycError("KYC service is not configured yet. Please contact the store.", 503)
    url = BASE.get(cfg.get("mode", "sandbox"), BASE["sandbox"]) + path
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(25.0, connect=8.0)) as c:
            r = await c.request(method, url, headers=_headers(cfg), json=json, params=params)
    except httpx.HTTPError as e:
        raise KycError(f"KYC service unreachable ({type(e).__name__}). Please try again.", 502)
    try:
        data = r.json()
    except ValueError:
        data = {"raw": r.text[:300]}
    if not isinstance(data, dict):
        data = {"data": data}
    if r.status_code >= 400:
        msg = _err_message(data, f"KYC check failed (HTTP {r.status_code})")
        if r.status_code in (401, 403) or data.get("code") in _SETUP_CODES:
            raise KycError("KYC service is not set up correctly yet. Please contact the store.", 503, data, admin=msg, http=r.status_code)
        raise KycError(msg, 400 if r.status_code < 500 else 502, data, http=r.status_code)
    return data


def new_id(prefix: str = "") -> str:
    """verification_id: max 50 chars of letters, digits, hyphen, period, underscore; unique per Cashfree account."""
    return f"{prefix}{uuid.uuid4().hex}"[:50]


def mask(v: str, keep: int = 4) -> str:
    v = re.sub(r"\s", "", str(v or ""))
    return ("X" * max(0, len(v) - keep)) + v[-keep:] if v else ""


def _iso_dob(dob: str) -> str:
    """DD/MM/YYYY (how we store it) → YYYY-MM-DD (what Cashfree wants)."""
    m = re.match(r"^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$", (dob or "").strip())
    return f"{m.group(3)}-{int(m.group(2)):02d}-{int(m.group(1)):02d}" if m else (dob or "").strip()


async def ping(cfg: dict) -> bool:
    """Free check of keys + IP whitelist / signature: looks up a verification that does not exist."""
    try:
        await _call(cfg, "GET", "/digilocker", params={"verification_id": "vaultra-ping"})
    except KycError as e:
        if e.status == 503 or e.http >= 500 or not e.http:
            raise
    return True


# ─── PAN ────────────────────────────────────────────────────────────────────
async def verify_pan(cfg: dict, pan: str, name: str = "", dob: str = "") -> dict:
    """PAN check. With the PAN alone it uses the PAN API, which returns the registered name.
    With name + date of birth it uses PAN Lite (Cashfree confirms both against Income Tax records)."""
    api = (cfg.get("pan_api") or "auto").lower()
    if api == "lite" or (api == "auto" and name and dob):
        if not name or not dob:
            raise KycError("Enter your name and date of birth exactly as on your PAN card", 400)
        d = await _call(cfg, "POST", "/pan-lite", {"verification_id": new_id("pan-"), "pan": pan, "name": name, "dob": _iso_dob(dob)})
        yn = lambda v: None if v in (None, "") else str(v).upper() == "Y"
        return {
            "valid": str(d.get("status") or "").upper() == "VALID",
            "name": str(d.get("name") or name).strip().upper(),
            "name_match": yn(d.get("name_match")), "dob_match": yn(d.get("dob_match")),
            "category": "",
            "aadhaar_linked": str(d.get("aadhaar_seeding_status") or "").upper() == "Y",
            "message": d.get("aadhaar_seeding_status_desc") or "",
            "trace": str(d.get("reference_id") or ""),
        }
    d = await _call(cfg, "POST", "/pan", {"pan": pan})
    return {
        "valid": d.get("valid") is True or str(d.get("pan_status") or "").upper() == "VALID",
        "name": str(d.get("registered_name") or d.get("name_pan_card") or "").strip(),
        "name_match": None, "dob_match": None,
        "category": d.get("type") or "",
        "aadhaar_linked": str(d.get("aadhaar_seeding_status") or "").upper() == "Y",
        "message": d.get("message") or "",
        "trace": str(d.get("reference_id") or ""),
    }


# ─── DigiLocker (Aadhaar) ───────────────────────────────────────────────────
async def digilocker_start(cfg: dict, redirect_url: str, vid: str = "") -> dict:
    body = {"verification_id": vid or new_id("dl-"), "document_requested": ["AADHAAR"], "user_flow": "signup"}
    if redirect_url.lower().startswith("https://"):  # Cashfree only accepts https redirects
        body["redirect_url"] = redirect_url
    data = await _call(cfg, "POST", "/digilocker", body)
    return {"id": data.get("verification_id") or body["verification_id"], "url": data.get("url") or "", "status": data.get("status") or ""}


async def digilocker_status(cfg: dict, vid: str) -> str:
    """pending | authenticated | expired | consent_denied"""
    data = await _call(cfg, "GET", "/digilocker", params={"verification_id": vid})
    return str(data.get("status") or "").lower()


async def digilocker_aadhaar(cfg: dict, vid: str) -> dict:
    a = await _call(cfg, "GET", "/digilocker/document/AADHAAR", params={"verification_id": vid})
    if a.get("code") == "validation_pending":  # HTTP 202: DigiLocker is still preparing the document
        return {"pending": True}
    if str(a.get("status") or "").upper() != "SUCCESS":
        raise KycError(a.get("message") or "Aadhaar is not available in this DigiLocker account", 400, a)
    addr = a.get("split_address") if isinstance(a.get("split_address"), dict) else {}
    return {
        "pending": False,
        "name": str(a.get("name") or "").strip(),
        "dob": a.get("dob") or "",
        "gender": a.get("gender") or "",
        "aadhaar_last4": re.sub(r"\D", "", str(a.get("uid") or ""))[-4:],
        "city": addr.get("dist") or addr.get("vtc") or "",
        "state": addr.get("state") or "",
        "pincode": str(addr.get("pincode") or ""),
    }


# ─── Reverse Penny Drop (bank account) ─────────────────────────────────────
PAY_KEYS = ("upi_link", "gpay", "phonepe", "paytm", "bhim", "qr_code")


async def bank_rpd_start(cfg: dict, vid: str = "") -> dict:
    """Creates the ₹1 UPI collect. The links are valid for 10 minutes; the ₹1 is refunded by Cashfree."""
    data = await _call(cfg, "POST", "/reverse-penny-drop", {"verification_id": vid or new_id("rpd-")})
    return {"id": data.get("verification_id") or vid, "hosted_url": data.get("url") or "",
            "pay": {k: data.get(k) or "" for k in PAY_KEYS}, "valid_upto": data.get("valid_upto") or ""}


def parse_rpd(d: dict) -> dict:
    status = str(d.get("status") or "").upper()
    return {
        "status": status,
        "success": status == "SUCCESS",
        "failed": status in ("FAILURE", "FAILED", "EXPIRED"),
        "name": str(d.get("name_at_bank") or "").strip(),
        "account_masked": mask(d.get("bank_account") or ""),
        "ifsc": d.get("ifsc") or "",
        "bank": "",
        "id": d.get("verification_id") or "",
    }


async def bank_rpd_status(cfg: dict, vid: str) -> dict:
    return parse_rpd(await _call(cfg, "GET", "/remitter/status", params={"verification_id": vid}))


# ─── Name match ─────────────────────────────────────────────────────────────
_TITLES = {"mr", "mrs", "ms", "miss", "dr", "shri", "smt", "kumari", "km"}


_ALIAS = {"mohd": "mohammed", "md": "mohammed", "mohammad": "mohammed", "mohamed": "mohammed", "muhammad": "mohammed"}
_FILLER = {"kumar", "kumari", "bhai", "ben", "lal", "devi"}  # as a middle word these say nothing about who the person is
# spellings of the same sound: Chokshi/Choksi, Deepak/Dipak, Sourabh/Saurabh, Zaveri/Javeri, Laxmi/Lakshmi ...
_SOUNDS = (("x", "ks"), ("ksh", "ks"), ("sh", "s"), ("th", "t"), ("dh", "d"), ("bh", "b"), ("ph", "f"), ("ee", "i"), ("oo", "u"),
           ("ou", "au"), ("ck", "k"), ("w", "v"), ("z", "j"), ("y", "i"))


def _words(s: str) -> list:
    return [t for t in re.sub(r"[^a-z ]", " ", (s or "").lower()).split() if t not in _TITLES]


def _sound(t: str) -> str:
    for a, b in _SOUNDS:
        t = t.replace(a, b)
    return re.sub(r"(.)\1+", r"\1", t)


def _key(t: str) -> str:
    t = _ALIAS.get(t, t)
    for end, rest in (("bhai", 3), ("behn", 3), ("ben", 3), ("kumar", 4)):  # Miteshbhai = Mitesh, Nirajkumar = Niraj
        if t.endswith(end) and len(t) - len(end) >= rest:
            t = t[:-len(end)]
            break
    return _sound(t)


def _same(a: str, b: str, surname: bool = False) -> bool:
    if len(a) == 1 or len(b) == 1:
        return a[0] == b[0]
    x, y = _key(a), _key(b)
    if x == y:
        return True
    # A small typo in a long word. Given names must also end alike: Bharat / Bharati are brother and sister.
    return min(len(x), len(y)) >= 5 and x[0] == y[0] and (surname or x[-1] == y[-1]) and SequenceMatcher(None, x, y).ratio() >= 0.85


def name_match(pan: str, other: str) -> float:
    """0..1: is `other` (Aadhaar name) the person named on the PAN? 0.6 and above = same person, 0.5 and below = a person must look.
    The PAN is written "given [middle] surname". Given name AND surname must both match, in spelling or in sound; a missing
    middle name, an initial, a small typo or "surname first" is fine. Relatives share the father's name and the surname, so
    those two alone are never enough, and the given name must stand where a given name stands (father/son swap the first two)."""
    p, o = _words(pan), _words(other)
    if not p or not o:
        return 0.0
    if p == o and len(p) > 1:
        return 1.0
    low = min(0.5, len(set(p) & set(o)) / max(len(p), len(o)))
    if len(p) < 2:
        return low
    if _sound("".join(p)) == _sound("".join(o)) or (len(o) == 1 and _sound(p[0] + p[-1]) == _sound(o[0])):
        return 0.9  # same letters, spaces in other places
    if len(o) < 2 or (len(p[0]) == 1 and len(p[-1]) == 1) or (p[-1] in _FILLER and len(o) > len(p)):
        return low  # the last one: "Rajesh Kumar" on the PAN, "Rajesh Kumar Gupta" on the Aadhaar
    given, last, mid = p[0], p[-1], p[1:-1]
    if _same(given, o[0]):
        gi, si = 0, next((i for i in range(len(o) - 1, 0, -1) if _same(last, o[i], True)), None)
    elif _same(last, o[0], True) and _same(given, o[1]):
        gi, si = 1, 0
    else:
        return low
    if si is None or (len(o[gi]) == 1 and len(o[si]) == 1):
        return low
    mid = [w for w in mid if w not in _FILLER]
    omid = [w for i, w in enumerate(o) if i not in (gi, si) and w not in _FILLER]
    left = list(omid)
    for w in mid:
        hit = next((x for x in left if _same(w, x)), None)
        if hit:
            left.remove(hit)
    if mid and omid and len(omid) - len(left) < min(len(mid), len(omid)):
        return low  # both have a middle name and they differ: another father or husband
    exact = given == o[gi] and last == o[si]
    return round(1.0 - (0 if exact else 0.1) - (0 if len(mid) == len(omid) else 0.1) - (0.1 if 1 in (len(given), len(last), len(o[gi]), len(o[si])) else 0), 2)


def name_fits(pan: str, typed: str) -> bool:
    """Every word the customer typed as their app name appears on the PAN ("Meet", "Meet Mehta", "Meetmehta")."""
    p, t = _words(pan), _words(typed)
    if not t or _sound("".join(t)) in (_sound("".join(p)), _sound(p[0] + p[-1]) if p else ""):
        return True
    return all(any(_same(w, x, True) for x in p) for w in t)
