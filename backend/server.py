"""Vaultra DigiGold — Multi-tenant Digital Gold Platform Backend
FastAPI + PostgreSQL (SQLAlchemy async)
"""
from fastapi import FastAPI, APIRouter, HTTPException, Depends, Request, Query, WebSocket, WebSocketDisconnect, UploadFile, File
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from starlette.routing import Match, Route
from pydantic import BaseModel, Field
from typing import Optional, List
from pathlib import Path
from datetime import datetime, timezone, timedelta
from sqlalchemy import select, update, delete, insert, func, and_, or_, desc, asc, text, case, bindparam, literal_column
from sqlalchemy.ext.asyncio import AsyncSession
import time
import os, re, json, logging, uuid, random, asyncio, hmac, hashlib, secrets, math
import io, csv, zipfile, ssl, socket
from contextvars import ContextVar
from html import escape as html_escape
import white_label as wl
import web_app as wa
import kyc_cashfree as ks
import invoicing as inv
import push_fcm as push
import push_apns as apns
import store_signing as ss
import policies as pol
import bcrypt, jwt

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

from database import get_db, init_db, AsyncSessionLocal
from models import (
    Jeweller, Customer, OtpChallenge, Transaction, Order, PoolAccumulator,
    PoolContribution, BifurcationInvoice, Product, Pickup, SIP, Alert, Goal,
    Gift, Notification, WalletTransaction, Quote, MasterAdmin, KycCheck, Announcement, PushDevice, RedeemPass
)

JWT_SECRET = os.environ['JWT_SECRET']
# SECURITY: refuse to start with a weak/placeholder token-signing secret. JWT_SECRET signs every auth
# token, OTP digest and payment/invoice HMAC — a guessable value means full account forgery.
if not JWT_SECRET or JWT_SECRET == "change-this-to-a-strong-random-64-char-secret":
    raise RuntimeError(
        "JWT_SECRET is unset or still the .env.example placeholder. Set a strong random value "
        "(e.g. `openssl rand -hex 32`) in backend/.env before starting.")
if len(JWT_SECRET) < 32:
    import sys as _sys
    print("WARNING: JWT_SECRET is shorter than 32 characters — use a longer random secret.", file=_sys.stderr)
# At-rest encryption keys should be independent of JWT_SECRET so a single leak is not total. The
# JWT_SECRET-derived fallback stays for backward compatibility with already-encrypted data, but warn on it.
if not os.environ.get("PAYMENT_ENC_KEY") or not os.environ.get("STORE_SECRETS_KEY"):
    import sys as _sys
    print("WARNING: PAYMENT_ENC_KEY and/or STORE_SECRETS_KEY not set — falling back to a JWT_SECRET-derived "
          "key. Set independent keys in backend/.env (and never change them afterwards, or stored secrets "
          "become undecryptable).", file=_sys.stderr)
CASHFREE_KYC_CLIENT_ID = os.environ.get('CASHFREE_KYC_CLIENT_ID', '')
CASHFREE_KYC_CLIENT_SECRET = os.environ.get('CASHFREE_KYC_CLIENT_SECRET', '')

# SECURITY: the interactive API docs list every route; off in production unless ENABLE_API_DOCS=1
_DOCS = os.environ.get("ENABLE_API_DOCS", "").strip() == "1"
app = FastAPI(title="Vaultra DigiGold API", docs_url="/docs" if _DOCS else None, redoc_url="/redoc" if _DOCS else None,
              openapi_url="/openapi.json" if _DOCS else None)
api = APIRouter(prefix="/api")
bearer = HTTPBearer(auto_error=False)
_REQ_META: ContextVar[dict] = ContextVar("_REQ_META", default={})


def _parse_device(ua: str) -> str:
    """Turn a raw User-Agent string into a clean 'Browser · OS/Device' label for audit logs."""
    s = (ua or "").strip()
    if not s:
        return "Unknown device"
    low = s.lower()
    if "iphone" in low:
        os_name = "iPhone"
    elif "ipad" in low:
        os_name = "iPad"
    elif "android" in low:
        os_name = "Android Mobile"
    elif "windows" in low:
        os_name = "Windows Desktop"
    elif "mac os x" in low or "macintosh" in low:
        os_name = "macOS Desktop"
    elif "cros" in low:
        os_name = "Chromebook"
    elif "linux" in low:
        os_name = "Linux Desktop"
    else:
        os_name = "Client"
    if "edg/" in low or "edga/" in low:
        br = "Edge"
    elif "opr/" in low or "opera" in low:
        br = "Opera"
    elif "firefox/" in low or "fxios" in low:
        br = "Firefox"
    elif "chrome/" in low or "crios" in low:
        br = "Chrome"
    elif "safari/" in low:
        br = "Safari"
    elif "expo" in low or "okhttp" in low or "darwin" in low:
        br = "Mobile App"
    elif "python" in low or "curl" in low or "httpx" in low:
        br = "API Client"
    else:
        br = "Browser"
    return f"{br} · {os_name}"


@app.middleware("http")
async def _capture_req_meta(request: Request, call_next):
    tok = _REQ_META.set({
        "ip": _client_ip(request),
        "device": _parse_device(request.headers.get("user-agent") or ""),
    })
    try:
        resp = await call_next(request)
    finally:
        _REQ_META.reset(tok)
    # SECURITY headers: no MIME sniffing, no referrer leaks, HTTPS only; panels can't be framed by other sites
    h = resp.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    h.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    if request.url.path.startswith("/api/admin"):
        h.setdefault("X-Frame-Options", "SAMEORIGIN")
        h.setdefault("Content-Security-Policy", "frame-ancestors 'self'; object-src 'none'; base-uri 'self'")
    return resp
logger = logging.getLogger("vaultra")
logging.getLogger("httpx").setLevel(logging.WARNING)  # request URLs carry the feed API key
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(name)s - %(levelname)s - %(message)s')

GST_RATE = 0.03
SELL_SPREAD = 0.97
QUOTE_SECONDS = 120  # price freeze shown to the customer
POOL_THRESHOLD = 10.0  # grams

# ─── Price Engine (MT5 live feed, simulated fallback) ────────────────────────
MT5_RATES_URL = os.environ.get('MT5_RATES_URL', '').strip()
MT5_API_KEY = (os.environ.get('MT5_API_KEY') or os.environ.get('MT5_RATES_KEY') or '').strip()
MT5_GOLD_SYMBOL = os.environ.get('MT5_GOLD_SYMBOL', 'GOLDDEC').strip()
MT5_SILVER_SYMBOL = os.environ.get('MT5_SILVER_SYMBOL', 'SILVERDEC').strip()
MT5_GOLD_UNIT_GRAMS = float(os.environ.get('MT5_GOLD_UNIT_GRAMS') or 10)      # MCX gold quoted per 10g
MT5_SILVER_UNIT_GRAMS = float(os.environ.get('MT5_SILVER_UNIT_GRAMS') or 1000)  # MCX silver quoted per kg
MT5_POLL_SECONDS = 0.02  # pause between live MT5 reads (each read itself takes ~0.4s over the tunnel)
METAAPI_TOKEN = os.environ.get('METAAPI_TOKEN', '').strip()
METAAPI_ACCOUNT_ID = os.environ.get('METAAPI_ACCOUNT_ID', '').strip()
METAAPI_REGION = (os.environ.get('METAAPI_REGION') or 'new-york').strip()
MT5_LOGIN = os.environ.get('MT5_LOGIN', '').strip()
MT5_INVESTOR_PASSWORD = os.environ.get('MT5_INVESTOR_PASSWORD', '').strip()
MT5_SERVER = os.environ.get('MT5_SERVER', '').strip()
METAAPI_PROVISIONING = "https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai"
METAAPI_INVALID = ""
if METAAPI_TOKEN and not re.fullmatch(r"[A-Za-z0-9._\-]{20,}", METAAPI_TOKEN):
    METAAPI_INVALID = "MetaApi token looks invalid (it should be one long code with no spaces)"
    METAAPI_TOKEN = ""
if METAAPI_ACCOUNT_ID and not re.fullmatch(r"[0-9a-fA-F-]{20,64}", METAAPI_ACCOUNT_ID):
    METAAPI_ACCOUNT_ID = ""  # will auto-provision from MT5 login if available
# Runtime MetaApi state (account may be created automatically from MT5 login details)
META = {"account_id": METAAPI_ACCOUNT_ID, "state": "", "connection": "", "ready": False, "checked_at": 0.0}
METAAPI_PREV: dict = {}  # symbol -> (prev_close, fetched_at_epoch)
MT5_STALE_SECONDS = 15

PRICE = {"base": 7285.50, "open": 7285.50, "prev": 7285.50, "anchor": 7285.50, "updated_at": None}
SILVER_PRICE = {"base": 92.50, "open": 92.50, "prev": 92.50, "anchor": 92.50, "updated_at": None}
RATE_FEED = {"source": "simulated", "last_live_at": None,
             "error": ("" if MT5_RATES_URL else METAAPI_INVALID) or ("" if (MT5_RATES_URL or METAAPI_TOKEN) else "Live rate feed not configured")}

# Contract rollover. MCX futures expire: a few days before expiry the broker stops quoting GOLDMINIDEC and the next
# contract (GOLDMINIFEB) carries the price. The symbols in .env are only the starting point; contract_roller() moves each
# one forward to the next contract of the same family when the current one has gone silent near its expiry.
MONTHS = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")
_MON = "|".join(MONTHS)
ROLL_WINDOW_DAYS = 10            # a contract may only be left this close to its expiry (or when it is no longer listed)
ENV_SYMBOLS = [MT5_GOLD_SYMBOL, MT5_SILVER_SYMBOL]
CONTRACTS: dict = {}             # family -> contract in use now, e.g. {"GOLDMINI": "GOLDMINIFEB"}
ROLL = {"epoch": 0, "checked_at": 0.0, "last": None, "error": ""}


def contract_family(symbol) -> str:
    """GOLDMINIDEC -> GOLDMINI; '' for symbols that do not end in a month (spot symbols never roll)."""
    m = re.fullmatch(rf"(.+?)({_MON})", (symbol or "").strip().upper())
    return m.group(1) if m else ""


def contract_expiry(description):
    """Expiry date printed in the MT5 symbol description, e.g. 'MCX | SLVER MINI 05 DEC 2026'."""
    m = re.search(rf"(\d{{1,2}})\s+({_MON})\s+(\d{{4}})", (description or "").upper())
    try:
        return datetime(int(m.group(3)), MONTHS.index(m.group(2)) + 1, int(m.group(1))).date() if m else None
    except ValueError:
        return None


def _family_contracts(symbol, catalog) -> dict:
    fam = contract_family(symbol)
    out = {}
    for s in catalog if fam and isinstance(catalog, list) else []:
        name = str((s or {}).get("name") or "")
        if re.fullmatch(rf"{re.escape(fam)}({_MON})", name.upper()):
            e = contract_expiry(s.get("description"))
            if e:
                out[name] = e
    return out


def _later_contracts(current, catalog, today) -> tuple:
    """(current name as listed or None, its expiry or None, [later contracts, nearest expiry first])."""
    exp = _family_contracts(current, catalog)
    cur = next((n for n in exp if n.upper() == (current or "").upper()), None)
    cur_exp = exp.get(cur) if cur else None
    later = [n for e, n in sorted((e, n) for n, e in exp.items() if e >= today and n != cur and (cur_exp is None or e > cur_exp))]
    return cur, cur_exp, later


def contract_candidates(current, catalog, today) -> list:
    """Symbols to quote when deciding: the current contract and the next three."""
    cur, _, later = _later_contracts(current, catalog, today)
    return [cur or current] + later[:3] if later else []


def pick_contract(current, catalog, ticks, today) -> str:
    """The contract to use now. catalog: [{name, description}] and ticks: {name: {bid, ask, last, time}} from the MT5 script.
    Only ever moves forward, and only when the current contract is past its expiry, or has stopped ticking for
    MT5_FROZEN_SECONDS while a later one trades and the current one is within ROLL_WINDOW_DAYS of expiry (or delisted)."""
    cur, cur_exp, later = _later_contracts(current, catalog, today)
    if not later:
        return current

    def tick_time(name):
        t = ticks.get(name) if isinstance(ticks, dict) and name else None
        return int(t.get("time") or 0) if isinstance(t, dict) and not t.get("error") and (t.get("bid") or t.get("ask") or t.get("last")) else 0

    trading = [n for n in later[:3] if tick_time(n)]
    if cur_exp is not None and cur_exp < today:
        return (trading or later)[0]
    if cur and (cur_exp - today).days > ROLL_WINDOW_DAYS:
        return current  # far from expiry: a quiet spell is not a rollover
    for n in trading:
        if tick_time(n) - tick_time(cur) >= MT5_FROZEN_SECONDS:
            return n
    return current


def _current_contract(symbol) -> str:
    s = (symbol or "").strip()
    return CONTRACTS.get(contract_family(s), s) if s else ""


# Frozen-feed guard. The MT5 script keeps answering with the last tick when its terminal loses the broker, so "the feed
# answered" is not proof the rate is current. During market hours gold and silver tick every few seconds; if neither has
# moved for MT5_FROZEN_SECONDS the feed is treated as offline (last price shown, new buys and SIPs paused) until it moves.
MT5_FROZEN_SECONDS = int(os.environ.get("MT5_FROZEN_SECONDS") or 180)
MARKET_TZ = timezone(timedelta(hours=5, minutes=30))  # IST
MARKET_OPEN, MARKET_CLOSE = (9, 0), (23, 30)          # MCX, Monday to Friday
MARKET_EVENING = (17, 0)                              # MCX evening session starts
# Weekday MCX holidays: the rate stands still because the market is shut, so buying stays open at the last closing rate,
# as on nights and weekends. "full" = shut all day, "morning" = opens at 17:00, "evening" = shuts at 17:00.
# MCX publishes next year's list every December: add it here. For a holiday declared at short notice, Master can turn
# off "Pause buying when rates stop moving" for the day.
MCX_HOLIDAYS = {
    "2026-12-25": "full",     # Christmas
    "2027-01-01": "evening",  # New Year Day
    "2027-01-26": "full",     # Republic Day
    "2027-03-10": "morning",  # Id-Ul-Fitr
    "2027-03-22": "morning",  # Holi
    "2027-03-26": "full",     # Good Friday
    "2027-04-14": "morning",  # Dr. Babasaheb Ambedkar Jayanti
    "2027-04-15": "morning",  # Ram Navami
    "2027-04-19": "morning",  # Mahavir Jayanti
    "2027-05-17": "morning",  # Bakri Id
    "2027-06-16": "morning",  # Muharram
    "2027-10-29": "full",     # Diwali Laxmi Pujan (only a short Muhurat session)
}
RATE_MOVE = {"at": None, "sig": None, "frozen": False}  # when gold or silver last changed


def market_session_start(now: Optional[datetime] = None) -> Optional[datetime]:
    """Start of today's session if the market should be trading right now, else None (nights, weekends, MCX holidays)."""
    n = (now or now_utc()).astimezone(MARKET_TZ)
    holiday = MCX_HOLIDAYS.get(n.date().isoformat())
    if n.weekday() >= 5 or holiday == "full":
        return None
    opens = MARKET_EVENING if holiday == "morning" else MARKET_OPEN
    closes = MARKET_EVENING if holiday == "evening" else MARKET_CLOSE
    start = n.replace(hour=opens[0], minute=opens[1], second=0, microsecond=0)
    end = n.replace(hour=closes[0], minute=closes[1], second=0, microsecond=0)
    return start if start <= n <= end else None


def rates_frozen(now: Optional[datetime] = None) -> bool:
    if not CONTROLS["global"].get("freeze_guard", True) or not RATE_MOVE["at"]:
        return False
    now = now or now_utc()
    start = market_session_start(now)
    # counted from the later of the last move and today's opening bell, so the first minutes of a session are not "frozen"
    return bool(start) and (now - max(RATE_MOVE["at"], start)).total_seconds() > MT5_FROZEN_SECONDS


def _mark_live():
    """Call after the feed delivered prices (or a heartbeat): the feed stays live only while prices really move."""
    sig = (PRICE["base"], SILVER_PRICE["base"])
    if sig != RATE_MOVE["sig"] or not RATE_MOVE["at"]:
        RATE_MOVE.update(at=now_utc(), sig=sig)
    RATE_MOVE["frozen"] = rates_frozen()
    if RATE_MOVE["frozen"]:
        mins = int((now_utc() - RATE_MOVE["at"]).total_seconds() // 60)
        RATE_FEED.update(source="offline", error=f"Rates have not moved for {mins} min during market hours. Check that the live bullion rate server is connected.")
    else:
        RATE_FEED.update(source="mt5", last_live_at=now_utc(), error="")


DEFAULT_MARGIN = {"gold_buy": 0.0, "gold_sell": 3.0, "silver_buy": 0.0, "silver_sell": 3.0}
MARGINS: dict = {}  # jeweller_id -> margin dict (percent)


def cache_margins(j):
    MARGINS[j.id] = {
        "gold_buy": j.gold_buy_markup_pct or 0.0, "gold_sell": j.gold_sell_discount_pct or 0.0,
        "silver_buy": j.silver_buy_markup_pct or 0.0, "silver_sell": j.silver_sell_discount_pct or 0.0,
        "gold_comm": j.gold_commission_per_g or 0.0, "silver_comm": j.silver_commission_per_g or 0.0,
        "gold22_comm": j.gold22_commission_per_g or 0.0, "gold18_comm": j.gold18_commission_per_g or 0.0,
    }


def karat_rates(jid=None):
    """24K/22K/18K per-gram rates: live 24K scaled by purity (22/24, 18/24) + that karat's margin (+/- ₹/g)."""
    m = MARGINS.get(jid) or DEFAULT_MARGIN
    base = PRICE["base"]
    return {"24K": gold_rate(jid)[0],
            "22K": r2(base * 22 / 24 + m.get("gold22_comm", 0.0)),
            "18K": r2(base * 18 / 24 + m.get("gold18_comm", 0.0))}


def now_utc():
    return datetime.now(timezone.utc)


def now_iso():
    return now_utc().isoformat()


def r4(x):
    """Cut to 4 decimals. The small addition is for numbers like 0.0384, which the computer holds as 383.99999 units: without
    it, cutting an already cut weight again took away another 0.0001 g."""
    return math.floor(x * 10000 + 1e-6) / 10000


def r2(x):
    return round(x + 1e-9, 2)


def split_gst(total):
    """(metal value, GST) inside an amount that already includes GST: GST is 3% of the metal value, not of the total."""
    value = r2(total / (1 + GST_RATE))
    return value, r2(total - value)


def _apply_margin(base, metal, jid):
    m = MARGINS.get(jid) or DEFAULT_MARGIN
    buy = base * (1 + m[f"{metal}_buy"] / 100) + m.get(f"{metal}_comm", 0.0)
    return r2(buy), r2(base * (1 - m[f"{metal}_sell"] / 100))


def gold_rate(jid: Optional[str] = None):
    return _apply_margin(PRICE["base"], "gold", jid)


def silver_rate(jid: Optional[str] = None):
    return _apply_margin(SILVER_PRICE["base"], "silver", jid)



# --- Real-Time Rate Streaming (WebSocket) ---
CONNECTED_WEBSOCKETS = {}  # websocket -> jeweller_id (None = base rate, used by admin panels)
_BCAST = {"busy": False, "again": False}
FEED_STREAM = {"on": False, "error": "", "ticks": 0}


def schedule_broadcast():
    """Push the latest tick to every socket now. If a push is already running, send once more right after
    it with the newest price (no queue build-up, slow clients never delay the feed)."""
    if not CONNECTED_WEBSOCKETS:
        return
    if _BCAST["busy"]:
        _BCAST["again"] = True
        return
    _BCAST["busy"] = True
    asyncio.create_task(_broadcast_worker())


async def _broadcast_worker():
    try:
        while True:
            _BCAST["again"] = False
            feed = rate_feed_status()
            cache, items = {}, list(CONNECTED_WEBSOCKETS.items())
            for _, jid in items:
                if jid not in cache:
                    cache[jid] = json.dumps(price_payload(jid) | {"feed": feed, "type": "rate_tick"})
            res = await asyncio.gather(*[asyncio.wait_for(ws.send_text(cache[jid]), 2) for ws, jid in items], return_exceptions=True)
            for (ws, _), r in zip(items, res):
                if isinstance(r, Exception):
                    CONNECTED_WEBSOCKETS.pop(ws, None)
            if not _BCAST["again"]:
                break
    finally:
        _BCAST["busy"] = False


async def broadcast_rates(payload: dict = None):  # backward compatible name
    schedule_broadcast()

def price_payload(jid: Optional[str] = None):
    buy, sell = gold_rate(jid)
    change = r2(PRICE["base"] - PRICE["open"])
    silver_buy, silver_sell = silver_rate(jid)
    silver_change = r2(SILVER_PRICE["base"] - SILVER_PRICE["open"])
    live = RATE_FEED["source"] == "mt5"
    ctl = controls_for(jid)
    if not ctl["rates"]:  # rates hidden by Master for this shop / all shops: never send numbers
        return {"purity": "24K (99.9%)", "buy": 0, "sell": 0, "change": 0, "change_pct": 0, "direction": "up",
                "gst_rate": GST_RATE, "updated_at": now_iso(), "source": "hidden", "live": False, "offline": False,
                "has_live": False, "rates_hidden": True, "booking_enabled": ctl["booking"], "min_investment": ctl["min_investment"], "max_investment": ctl["max_investment"], "daily_limit": ctl["daily_limit"], "kyc_required_to_buy": ctl["kyc_buy"],
                "base_rate": 0, "karats": {"24K": 0, "22K": 0, "18K": 0},
                "silver": {"buy": 0, "sell": 0, "change": 0, "change_pct": 0, "direction": "up", "base_rate": 0}}
    return {
        "purity": "24K (99.9%)", "buy": buy, "sell": sell,
        "rates_hidden": False, "booking_enabled": ctl["booking"], "min_investment": ctl["min_investment"], "max_investment": ctl["max_investment"], "daily_limit": ctl["daily_limit"], "kyc_required_to_buy": ctl["kyc_buy"],
        "change": change, "change_pct": r2(change / PRICE["open"] * 100) if PRICE["open"] else 0,
        "direction": "up" if PRICE["base"] >= PRICE["open"] else "down",
        "gst_rate": GST_RATE, "updated_at": PRICE["updated_at"] or now_iso(),
        "source": RATE_FEED["source"], "live": live, "offline": RATE_FEED["source"] == "offline",
        "has_live": RATE_FEED["source"] != "offline" or bool(PRICE.get("real")),
        "base_rate": r2(PRICE["base"]),
        "karats": karat_rates(jid),
        "silver": {
            "buy": silver_buy, "sell": silver_sell,
            "change": silver_change,
            "change_pct": r2(silver_change / SILVER_PRICE["open"] * 100) if SILVER_PRICE["open"] else 0,
            "direction": "up" if SILVER_PRICE["base"] >= SILVER_PRICE["open"] else "down",
            "base_rate": r2(SILVER_PRICE["base"]),
        },
    }


def require_live_rates():
    """Never charge customers at a frozen/stale rate while the live feed is down."""
    if RATE_FEED["source"] == "offline":
        if RATE_MOVE["frozen"]:
            raise HTTPException(503, "Live rates are not updating right now, so buying is paused. Please try again in a few minutes.")
        raise HTTPException(503, "Live rates are temporarily unavailable. Please try again in a few minutes.")


# ─── Platform controls (Master → Security & Controls) ─────────────────────────
CONTROLS = {"global": {"rates": True, "booking": True, "freeze_guard": True, "min_investment": 500.0, "max_investment": 500000.0, "daily_limit": 500000.0}, "shops": {}}


def controls_for(jid):
    g = CONTROLS["global"]
    s = CONTROLS["shops"].get(jid or "", {})
    return {"rates": bool(g.get("rates", True) and s.get("rates", True)),
            "booking": bool(g.get("booking", True) and s.get("booking", True)),
            "kyc_buy": bool(s.get("kyc_buy", True)),  # False = this shop's customers may buy without KYC (testing only)
            "min_investment": float(g.get("min_investment", 500.0)),
            "max_investment": float(g.get("max_investment", 500000.0) or 500000.0),
            "daily_limit": float(g.get("daily_limit", 500000.0) or 500000.0)}


def shown_gold_rate(jid):
    """Gold rate customers may see; 0 when Master has hidden rates for this shop (prices then show as —)."""
    return gold_rate(jid)[0] if controls_for(jid)["rates"] else 0.0


def require_booking(jid, amount=None):
    ctl = controls_for(jid)
    if not ctl["rates"] or not ctl["booking"]:
        raise HTTPException(403, "Booking is currently turned off for this store. Please try again later.")
    if amount is not None and amount < ctl["min_investment"]:
        raise HTTPException(400, f"Minimum investment is ₹{ctl['min_investment']:,.0f}")
    if amount is not None and amount > ctl["max_investment"]:
        raise HTTPException(400, f"Maximum purchase per order is ₹{ctl['max_investment']:,.0f}")


async def require_daily_limit(db, customer, amount):
    """Total completed purchases today + this order must stay within the platform daily limit."""
    ctl = controls_for(customer.jeweller_id)
    start = now_utc().replace(hour=0, minute=0, second=0, microsecond=0)
    spent = (await db.execute(select(func.coalesce(func.sum(Transaction.total), 0)).where(
        Transaction.customer_id == customer.id, Transaction.status == "completed",
        Transaction.type.in_(["buy", "sip", "buy_silver"]), Transaction.created_at >= start))).scalar() or 0
    if float(spent) + float(amount) > ctl["daily_limit"]:
        left = max(0.0, ctl["daily_limit"] - float(spent))
        raise HTTPException(400, f"Daily purchase limit is ₹{ctl['daily_limit']:,.0f}. You can buy up to ₹{left:,.0f} more today.")


def _mt5_url():
    u = MT5_RATES_URL.rstrip("/")
    return u if u.endswith("/rates") else u + "/rates"


# Which MT5 price the platform uses: "ask" = MT5 Buy price (default), "bid" = MT5 Sell price, "mid", "last"
RATE_SIDE = {"v": (os.environ.get("RATE_PRICE_SIDE") or "ask").lower()}
RATE_SIDES = ("ask", "bid", "mid", "last")


def _per_gram(data: dict, symbol: str, unit: float):
    v = data.get(symbol) or {}
    if not isinstance(v, dict) or v.get("error"):
        raise ValueError(f"{symbol}: {v.get('error') if isinstance(v, dict) else 'missing'}")
    bid, ask, last = v.get("bid") or 0, v.get("ask") or 0, v.get("last") or 0
    side = RATE_SIDE["v"]
    if side == "ask" and ask:
        px = ask
    elif side == "bid" and bid:
        px = bid
    elif side == "last" and last:
        px = last
    else:
        px = (bid + ask) / 2 if bid and ask else (last or bid or ask)
    if not px:
        raise ValueError(f"{symbol}: no price yet")
    prev = v.get("prev_close") or v.get("open") or px
    return px / unit, prev / unit


async def fetch_mt5(client):
    headers = {"ngrok-skip-browser-warning": "1"}
    params = {"symbols": f"{MT5_GOLD_SYMBOL},{MT5_SILVER_SYMBOL}"}
    if MT5_API_KEY:
        headers["X-API-Key"] = MT5_API_KEY
        params["key"] = MT5_API_KEY
    r = await client.get(_mt5_url(), params=params, headers=headers)
    r.raise_for_status()
    data = r.json()
    return _per_gram(data, MT5_GOLD_SYMBOL, MT5_GOLD_UNIT_GRAMS), _per_gram(data, MT5_SILVER_SYMBOL, MT5_SILVER_UNIT_GRAMS)


async def _setting(key: str, value: Optional[str] = None):
    async with AsyncSessionLocal() as db:
        if value is None:
            r = await db.execute(text("SELECT value FROM app_settings WHERE key = :k"), {"k": key})
            return r.scalar_one_or_none()
        await db.execute(text("INSERT INTO app_settings(key, value) VALUES (:k, :v) ON CONFLICT (key) DO UPDATE SET value = :v"), {"k": key, "v": value})
        await db.commit()


async def ensure_metaapi(client) -> bool:
    """Make sure a deployed MetaApi account exists. Creates one from MT5 login details if needed."""
    loop_t = asyncio.get_event_loop().time()
    if META["ready"] and loop_t - META["checked_at"] < 600:
        return True
    if not META["ready"] and loop_t - META["checked_at"] < 20:
        return False
    META["checked_at"] = loop_t
    h = {"auth-token": METAAPI_TOKEN, "Accept": "application/json"}
    if not META["account_id"]:
        META["account_id"] = await _setting("metaapi_account_id") or ""
    if not META["account_id"]:
        if not (MT5_LOGIN and MT5_INVESTOR_PASSWORD and MT5_SERVER):
            RATE_FEED["error"] = "Bullion rate feed credentials are not configured"
            return False
        txid = await _setting("metaapi_txid")
        if not txid:
            txid = uuid.uuid4().hex
            await _setting("metaapi_txid", txid)
        r = await client.post(f"{METAAPI_PROVISIONING}/users/current/accounts", headers=h | {"transaction-id": txid}, json={
            "name": f"vaultra-rates-{MT5_LOGIN}", "login": MT5_LOGIN, "password": MT5_INVESTOR_PASSWORD,
            "server": MT5_SERVER, "platform": "mt5", "magic": 0, "region": METAAPI_REGION})
        if r.status_code == 202:
            RATE_FEED["error"] = "Connecting live bullion rate account…"
            return False
        if r.status_code >= 400:
            try:
                msg = r.json().get("message", "")
            except Exception:
                msg = ""
            RATE_FEED["error"] = f"Could not connect live rate account ({r.status_code}). {msg}"[:200]
            return False
        META["account_id"] = r.json().get("id", "")
        await _setting("metaapi_account_id", META["account_id"])
    r = await client.get(f"{METAAPI_PROVISIONING}/users/current/accounts/{META['account_id']}", headers=h)
    if r.status_code >= 400:
        RATE_FEED["error"] = f"Live rate account not reachable ({r.status_code})"
        return False
    a = r.json()
    META.update(state=a.get("state", ""), connection=a.get("connectionStatus", ""))
    if META["state"] in ("UNDEPLOYED", "DRAFT"):
        await client.post(f"{METAAPI_PROVISIONING}/users/current/accounts/{META['account_id']}/deploy", headers=h)
        RATE_FEED["error"] = "Starting live bullion rate connection…"
        return False
    if META["state"] != "DEPLOYED" or META["connection"] != "CONNECTED":
        RATE_FEED["error"] = f"Live rate connection is {META['state'].lower() or 'starting'} / {META['connection'].lower() or 'connecting'}"
        return False
    META["ready"] = True
    return True


async def _metaapi_symbol(client, symbol: str, unit: float):
    base = f"https://mt-client-api-v1.{METAAPI_REGION}.agiliumtrade.ai/users/current/accounts/{META['account_id']}"
    h = {"auth-token": METAAPI_TOKEN, "Accept": "application/json"}
    r = await client.get(f"{base}/symbols/{symbol}/current-price", params={"keepSubscription": "true"}, headers=h)
    if r.status_code == 404:
        raise ValueError(f"Symbol {symbol} not found on live rate feed")
    if r.status_code >= 400:
        META["ready"] = r.status_code not in (401, 403, 409)
        raise ValueError(f"MetaApi {symbol}: HTTP {r.status_code}")
    d = r.json()
    bid, ask = d.get("bid") or 0, d.get("ask") or 0
    px = (bid + ask) / 2 if bid and ask else (bid or ask)
    if not px:
        raise ValueError(f"MetaApi {symbol}: no price")
    prev, at = METAAPI_PREV.get(symbol, (None, 0))
    loop_t = asyncio.get_event_loop().time()
    if prev is None or loop_t - at > 900:
        try:
            md = f"https://mt-market-data-client-api-v1.{METAAPI_REGION}.agiliumtrade.ai/users/current/accounts/{META['account_id']}"
            c = await client.get(f"{md}/historical-market-data/symbols/{symbol}/timeframes/1d/candles", params={"limit": 2}, headers=h)
            candles = c.json() if c.status_code < 400 else []
            if isinstance(candles, list) and len(candles) >= 2:
                prev = sorted(candles, key=lambda x: x.get("time", ""))[-2].get("close") or prev
        except Exception:
            pass
        METAAPI_PREV[symbol] = (prev or px, loop_t)
        prev = prev or px
    return px / unit, prev / unit


async def fetch_metaapi(client):
    g = await _metaapi_symbol(client, MT5_GOLD_SYMBOL, MT5_GOLD_UNIT_GRAMS)
    sv = await _metaapi_symbol(client, MT5_SILVER_SYMBOL, MT5_SILVER_UNIT_GRAMS)
    return g, sv


RATE_PREMIUM = {"gold": 0.0, "silver": 0.0}  # Master's fixed ₹/g added to the MT5 rate for every shop (MT5 + box = shop base)


def _market_rate(metal) -> float:
    """The live bullion rate alone: no price box, no shop commission."""
    return r2(((SILVER_PRICE if metal == "silver" else PRICE)["base"] or 0) - RATE_PREMIUM["silver" if metal == "silver" else "gold"])


def _margin_now(metal, jid) -> float:
    """What a customer pays per gram on top of the market right now (price box + shop commission)."""
    return r2((silver_rate if metal == "silver" else gold_rate)(jid)[0] - _market_rate(metal))


def _margin_paid(txns, metal, jid) -> float:
    """Average ₹/g this customer paid on top of the market for the metal still in the vault. Their value is the market
    rate plus this, so it moves with the market only, never because the commission or the price box was changed later.
    Metal that leaves takes its share along, the same average-cost way as Customer.invested."""
    now, grams, paid, bought = _margin_now(metal, jid), 0.0, 0.0, {}
    for t in txns:  # oldest first
        g, x = t.grams or 0, t.extra or {}
        if ("silver" if t.metal == "silver" else "gold") != metal or g <= 0 or t.status == "failed":
            continue
        if t.type in ("buy", "buy_silver", "sip", "gift_received"):
            m = x.get("margin_per_g")
            if m is None:  # older entry: its commission is known, the price box is taken as it is now
                m = x["commission"] / g + RATE_PREMIUM[metal] if x.get("commission") is not None else now
            bought[t.id] = m
            grams, paid = grams + g, paid + g * m
        elif t.type in ("reversal", "redemption", "gift_sent", "sell"):
            out = bought.get(x.get("reverses")) if t.type == "reversal" else None
            grams, paid = grams - g, paid - g * (out if out is not None else paid / grams if grams > 0 else 0)
        if grams < 0.00005:
            grams = paid = 0.0
    return paid / grams if grams else now


def _set_live(state, px, prev):
    prem = RATE_PREMIUM["silver" if state is SILVER_PRICE else "gold"]
    state["real"] = True
    state["mt5"], state["mt5_open"] = r2(px), r2(prev)
    state["prev"] = state["base"]
    state["base"] = r2(px + prem)
    state["open"] = r2(prev + prem)
    state["anchor"] = state["base"]
    state["updated_at"] = now_iso()
    _schedule_dip_check("silver" if state is SILVER_PRICE else "gold", state["base"])


def _simulate(state, jitter):
    state["prev"] = state["base"]
    drift = (state["anchor"] - state["base"]) * 0.05
    lo, hi = state["anchor"] * 0.95, state["anchor"] * 1.05
    state["base"] = r2(max(lo, min(hi, state["base"] + drift + random.uniform(-jitter, jitter * 1.06))))
    state["updated_at"] = now_iso()


async def _mt5_stream(client):
    """Hold one open connection to the MT5 script's /stream and apply every tick the instant it arrives."""
    headers = {"ngrok-skip-browser-warning": "1", "Accept": "text/event-stream"}
    params = {"symbols": f"{MT5_GOLD_SYMBOL},{MT5_SILVER_SYMBOL}"}
    if MT5_API_KEY:
        headers["X-API-Key"] = MT5_API_KEY
        params["key"] = MT5_API_KEY
    url = _mt5_url()[: -len("/rates")] + "/stream"
    last_save = 0.0
    async with client.stream("GET", url, params=params, headers=headers, timeout=httpx.Timeout(10.0, read=25.0)) as r:
        if r.status_code != 200:
            raise ValueError(f"MT5 stream not available (HTTP {r.status_code}) - using polling")
        FEED_STREAM.update(on=True, error="")
        logger.info("MT5 live stream connected")
        epoch = ROLL["epoch"]
        try:
            async for line in r.aiter_lines():
                if ROLL["epoch"] != epoch:
                    return  # contract rolled over: reconnect with the new symbols
                if line.startswith(":"):  # heartbeat while market is quiet
                    if RATE_FEED["source"] == "mt5" or RATE_MOVE["frozen"]:
                        _mark_live()  # a heartbeat proves the script is up, not that prices are moving
                    continue
                if not line.startswith("data:"):
                    continue
                data = json.loads(line[5:])
                if MT5_GOLD_SYMBOL in data:
                    g, gp = _per_gram(data, MT5_GOLD_SYMBOL, MT5_GOLD_UNIT_GRAMS)
                    _set_live(PRICE, g, gp)
                if MT5_SILVER_SYMBOL in data:
                    sv, sp = _per_gram(data, MT5_SILVER_SYMBOL, MT5_SILVER_UNIT_GRAMS)
                    _set_live(SILVER_PRICE, sv, sp)
                _mark_live()
                FEED_STREAM["ticks"] += 1
                schedule_broadcast()
                t = asyncio.get_event_loop().time()
                if t - last_save > 60:
                    last_save = t
                    await _setting("last_live_rates", json.dumps({"g": PRICE.get("mt5", PRICE["base"]), "gp": PRICE.get("mt5_open", PRICE["open"]),
                                                                  "s": SILVER_PRICE.get("mt5", SILVER_PRICE["base"]), "sp": SILVER_PRICE.get("mt5_open", SILVER_PRICE["open"]), "at": now_iso()}))
        finally:
            FEED_STREAM["on"] = False


async def _feed_get(client, path, params=None):
    headers, params = {"ngrok-skip-browser-warning": "1"}, dict(params or {})
    if MT5_API_KEY:
        headers["X-API-Key"] = MT5_API_KEY
        params["key"] = MT5_API_KEY
    r = await client.get(_mt5_url()[: -len("/rates")] + path, params=params, headers=headers)
    r.raise_for_status()
    return r.json()


async def roll_contracts(client) -> list:
    """Moves the gold / silver rate symbols (and any separate MT5 order symbols) to the next contract when due.
    Returns [(old, new)]. The choice is saved, so a restart keeps it."""
    global MT5_GOLD_SYMBOL, MT5_SILVER_SYMBOL
    cfg = await mt5_cfg()
    tracked = {s for s in (MT5_GOLD_SYMBOL, MT5_SILVER_SYMBOL, _current_contract(cfg.get("gold_symbol")), _current_contract(cfg.get("silver_symbol"))) if contract_family(s)}
    if not tracked:
        return []
    catalog = await _feed_get(client, "/symbols")
    today = now_utc().astimezone(MARKET_TZ).date()
    changes = []
    for cur in sorted(tracked):
        cands = contract_candidates(cur, catalog, today)
        if not cands:
            continue
        new = pick_contract(cur, catalog, await _feed_get(client, "/rates", {"symbols": ",".join(cands)}), today)
        if new != cur:
            changes.append((cur, new))
    for old, new in changes:
        CONTRACTS[contract_family(old)] = new
        if MT5_GOLD_SYMBOL == old:
            MT5_GOLD_SYMBOL = new
        if MT5_SILVER_SYMBOL == old:
            MT5_SILVER_SYMBOL = new
        logger.warning(f"MT5 contract rollover: {old} -> {new}")
    if changes:
        ROLL["epoch"] += 1  # the open /stream is for the old symbols: drop it so it reconnects with the new ones
        ROLL["last"] = {"changes": [{"from": o, "to": n} for o, n in changes], "at": now_iso()}
        await _setting("mt5_contracts", json.dumps({"contracts": CONTRACTS, "env": ENV_SYMBOLS, "last": ROLL["last"]}))
    return changes


async def restore_contracts():
    """After a restart keep the contracts chosen by earlier rollovers, unless the symbols in .env were changed since."""
    global MT5_GOLD_SYMBOL, MT5_SILVER_SYMBOL
    raw = await _setting("mt5_contracts")
    try:
        saved = json.loads(raw) if raw else {}
    except ValueError:
        saved = {}
    if saved.get("env") != ENV_SYMBOLS or not isinstance(saved.get("contracts"), dict):
        return
    CONTRACTS.update({str(k): str(v) for k, v in saved["contracts"].items()})
    ROLL["last"] = saved.get("last")
    MT5_GOLD_SYMBOL, MT5_SILVER_SYMBOL = _current_contract(MT5_GOLD_SYMBOL), _current_contract(MT5_SILVER_SYMBOL)


async def contract_roller():
    """Checks every 15 minutes, and every minute while the rate is not moving (that is when a rollover is likely)."""
    if not MT5_RATES_URL:
        return
    import httpx
    async with httpx.AsyncClient(timeout=20) as client:
        while True:
            await asyncio.sleep(20)
            every = 60 if (RATE_MOVE["frozen"] or RATE_FEED["source"] == "offline") else 900
            if time.time() - ROLL["checked_at"] < every:
                continue
            ROLL["checked_at"] = time.time()
            try:
                await roll_contracts(client)
                ROLL["error"] = ""
            except Exception as e:
                msg = (str(e).replace(MT5_API_KEY, "***") if MT5_API_KEY else str(e))[:200]
                if msg != ROLL["error"]:
                    logger.warning(f"MT5 contract check failed: {msg}")
                ROLL["error"] = msg


async def price_loop():
    import httpx
    last_err_log = 0.0
    last_save = 0.0
    stream_retry_at = 0.0
    async with httpx.AsyncClient(timeout=5) as client:
        while True:
            live_cfg = bool(METAAPI_TOKEN) or bool(MT5_RATES_URL)
            # Preferred: instant push stream. Falls back to polling (below) if the MT5 script has no /stream yet.
            if MT5_RATES_URL and asyncio.get_event_loop().time() >= stream_retry_at:
                try:
                    await _mt5_stream(client)
                except Exception as e:
                    msg = str(e).replace(MT5_API_KEY, "***") if MT5_API_KEY else str(e)
                    FEED_STREAM["error"] = msg[:200]
                    if asyncio.get_event_loop().time() - last_err_log > 60:
                        logger.warning(f"MT5 stream: {msg[:200]}")
                        last_err_log = asyncio.get_event_loop().time()
                stream_retry_at = asyncio.get_event_loop().time() + 15
            await asyncio.sleep(MT5_POLL_SECONDS if live_cfg else 3)
            if live_cfg:
                try:
                    if METAAPI_TOKEN and not MT5_RATES_URL:
                        if not await ensure_metaapi(client):
                            raise ValueError(RATE_FEED["error"] or "MetaApi not ready")
                        (g, gp), (s, sp) = await fetch_metaapi(client)
                    else:
                        (g, gp), (s, sp) = await fetch_mt5(client)
                    _set_live(PRICE, g, gp)
                    _set_live(SILVER_PRICE, s, sp)
                    _mark_live()
                    schedule_broadcast()
                    if asyncio.get_event_loop().time() - last_save > 60:
                        last_save = asyncio.get_event_loop().time()
                        await _setting("last_live_rates", json.dumps({"g": g, "gp": gp, "s": s, "sp": sp, "at": now_iso()}))
                    continue
                except Exception as e:  # feed down / tunnel closed / market closed
                    msg = str(e).replace(MT5_API_KEY, "***") if MT5_API_KEY else str(e)
                    RATE_FEED["error"] = msg[:200]
                    if asyncio.get_event_loop().time() - last_err_log > 60:
                        logger.warning(f"MT5 rate feed error: {msg[:300]}")
                        last_err_log = asyncio.get_event_loop().time()
                    last = RATE_FEED["last_live_at"]
                    if last and (now_utc() - last).total_seconds() < MT5_STALE_SECONDS:
                        continue  # keep last live price briefly
                    # Live feed configured but down: freeze last price and block new quotes (never invent prices)
                    RATE_FEED["source"] = "offline"
                    continue
            RATE_FEED["source"] = "simulated"
            _simulate(PRICE, PRICE["anchor"] * 0.0006)
            _simulate(SILVER_PRICE, SILVER_PRICE["anchor"] * 0.0016)


# ─── Auth Helpers ─────────────────────────────────────────────────────────────
def make_token(sub: str, role: str, extra: dict = None, days: int = 7):
    n = now_utc()
    payload = {"sub": sub, "role": role, "iat": n, "exp": n + timedelta(days=days)}
    if extra:
        payload.update(extra)
    return jwt.encode(payload, JWT_SECRET, algorithm="HS256")


def decode_token(creds: Optional[HTTPAuthorizationCredentials], role: str):
    if not creds:
        raise HTTPException(401, "Not authenticated")
    try:
        p = jwt.decode(creds.credentials, JWT_SECRET, algorithms=["HS256"])
    except jwt.ExpiredSignatureError:
        raise HTTPException(401, "Session expired — please sign in again")
    except jwt.InvalidTokenError:
        raise HTTPException(401, "Invalid token")
    if p.get("role") != role:
        raise HTTPException(403, "Forbidden")
    return p


async def get_current_customer(request: Request, creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer), db: AsyncSession = Depends(get_db)):
    p = decode_token(creds, "customer")
    result = await db.execute(select(Customer).where(Customer.id == p["sub"]))
    customer = result.scalar_one_or_none()
    if not customer or customer.status == "deleted":
        raise HTTPException(401, "Customer not found")
    # Branded apps send X-Tenant-ID: a token from another jeweller's app is never accepted
    tid = request.headers.get("x-tenant-id", "").strip()
    if tid and tid != customer.jeweller_id:
        raise HTTPException(403, "This account belongs to a different store")
    return customer


def _pw_stamp(password_hash: str) -> str:
    """Short fingerprint of the current password hash, put in panel tokens: changing the password ends every old session."""
    return hashlib.sha256(f"{JWT_SECRET}:{password_hash or ''}".encode()).hexdigest()[:16]


# ─── One Master Console at a time ────────────────────────────────────────────
# The whole Master Console is open on one desktop only, whichever master login is used. Every sign-in writes a new session
# number here and puts it in the token; a token with an older number is refused, so the previous desktop closes within a
# second or two (its rate poll gets the 401) and nothing can be saved from it. Two tabs of one browser share one sign-in.
# A shop panel opened from the Master ("Open Shop Admin") carries the same number and closes with it.
MASTER_SESSION_KEY = "master_session"
SESSION_REPLACED = "Aapka panel doosre desktop par khul gaya hai. Yahan chalane ke liye dobara login karein."


async def _new_master_session(db) -> str:
    sid = uuid.uuid4().hex
    await db.execute(text("INSERT INTO app_settings(key, value) VALUES (:k, :v) ON CONFLICT (key) DO UPDATE SET value = :v"),
                     {"k": MASTER_SESSION_KEY, "v": sid})
    await db.commit()
    return sid


async def _check_master_session(db, sid):
    if not sid:  # signed in before this rule existed
        raise HTTPException(401, "Session expired. Please sign in again.")
    cur = (await db.execute(text("SELECT value FROM app_settings WHERE key = :k"), {"k": MASTER_SESSION_KEY})).scalar_one_or_none()
    if sid != cur:
        raise HTTPException(401, SESSION_REPLACED, headers={"X-Session": "replaced"})


async def get_current_jeweller(creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer), db: AsyncSession = Depends(get_db)):
    p = decode_token(creds, "jeweller")
    result = await db.execute(select(Jeweller).where(Jeweller.id == p["sub"]))
    jeweller = result.scalar_one_or_none()
    if not jeweller:
        raise HTTPException(401, "Jeweller not found")
    jeweller.opened_by_master = "imp" in p  # not a column: Master opened this shop's panel
    if "imp" in p:
        await _check_master_session(db, p.get("msid"))
    elif p.get("pv") != _pw_stamp(jeweller.password_hash):
        raise HTTPException(401, "Session expired. Please sign in again.")
    if jeweller.status != "active":
        raise HTTPException(401, "This shop account is suspended")
    return jeweller


async def get_master_admin(creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer), db: AsyncSession = Depends(get_db)):
    p = decode_token(creds, "master_admin")
    result = await db.execute(select(MasterAdmin).where(MasterAdmin.id == p["sub"]))
    admin = result.scalar_one_or_none()
    if not admin:
        raise HTTPException(401, "Admin not found")
    if p.get("pv") != _pw_stamp(admin.password_hash):
        raise HTTPException(401, "Session expired. Please sign in again.")
    await _check_master_session(db, p.get("sid"))
    admin.session_sid = p["sid"]  # not a column: the session this request came with
    return admin


# ─── Master logins with customer details hidden ──────────────────────────────
# master_admins.role: "owner" sees everything; "no_customers" works the whole Master Console but can never read a
# customer's details (name, phone, wallet ID, KYC, invoices). The server enforces it: such a login gets "***" in lists
# and 403 on customer pages, and cannot enter a shop's panel (where customers are visible).
HIDE = "***"
ADMIN_ROLES = ("owner", "no_customers")
_CUST_FIELDS = frozenset((
    "customer", "customer_name", "customer_phone", "customer_id", "phone", "wallet_id", "email", "first_name", "last_name",
    "sender", "sender_phone", "recipient", "recipient_phone", "referrer", "referrer_phone", "referred", "referred_phone",
    "code", "message", "note", "address", "pan", "pan_number"))
_EXTRA_SAFE = frozenset(("commission", "making_charges", "metal", "shortfall_grams", "test_mode", "event"))
# Audit entries whose target/detail never name a customer. Everything else is masked for a "no_customers" login.
_AUDIT_OPEN = ("shop.", "app.", "pricing.", "rates.", "controls.", "dues.", "mt5.", "password.", "product.", "faq.", "banner.",
               "push.", "links.", "policies.", "commission.", "payments.", "dip_alerts.", "admin.", "invoice.details_saved", "kyc.settings")


def _no_customers(admin) -> bool:
    """True for a master login that must not see customer details. Any role other than exactly 'owner' is restricted."""
    return (getattr(admin, "role", None) or "owner") != "owner"


async def get_master_owner(admin: MasterAdmin = Depends(get_master_admin)):
    if _no_customers(admin):
        raise HTTPException(403, "Customer details are hidden for this login")
    return admin


def _owner_needed(admin, what: str):
    if _no_customers(admin):
        raise HTTPException(403, f"Only the main admin can {what}")


def _hide(x, more=()):
    """Copy of a response with every customer field replaced by ***. `more` adds keys for one route."""
    if isinstance(x, (list, tuple)):
        return [_hide(v, more) for v in x]
    if isinstance(x, dict):
        out = {}
        for k, v in x.items():
            if k == "extra":
                out[k] = {a: b for a, b in v.items() if a in _EXTRA_SAFE} if isinstance(v, dict) else {}
            elif k == "invoice_url":
                out[k] = ""
            elif k in _CUST_FIELDS or k in more:
                out[k] = HIDE
            else:
                out[k] = _hide(v, more)
        return out
    return x


def _shield(admin, data, more=()):
    return _hide(data, more) if _no_customers(admin) else data


def otp_digest(code: str):
    return hmac.new(JWT_SECRET.encode(), code.encode(), hashlib.sha256).hexdigest()


def norm_phone(p: str):
    d = "".join(c for c in p if c.isdigit())
    return d[-10:]


# ─── Basic form validation (same rules as the app & panels) ──────────────────
EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")


def clean_phone10(p: str, label: str = "Mobile number") -> str:
    """Indian mobile: exactly 10 digits (+91 / 0 prefix allowed and removed)."""
    d = "".join(c for c in (p or "") if c.isdigit())
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    elif len(d) == 11 and d.startswith("0"):
        d = d[1:]
    if len(d) != 10:
        raise HTTPException(400, f"{label} must be exactly 10 digits")
    return d


def clean_email(v: Optional[str], required: bool = False, label: str = "Email") -> str:
    v = (v or "").strip().lower()
    if not v:
        if required:
            raise HTTPException(400, f"{label} is required")
        return ""
    if not EMAIL_RE.match(v):
        raise HTTPException(400, f"Enter a valid {label.lower()} (e.g. name@gmail.com)")
    return v


def clean_dob(v: Optional[str]) -> str:
    """Accepts 28042002, 28/04/2002, 28-04-2002 or 2002-04-28 and always stores DD/MM/YYYY."""
    s = (v or "").strip()
    if not s:
        return ""
    digits = re.sub(r"\D", "", s)
    m_iso = re.match(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", s)
    m_dmy = re.match(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$", s)
    if m_iso:
        y, mo, d = m_iso.groups()
    elif m_dmy:
        d, mo, y = m_dmy.groups()
    elif len(digits) == 8:
        d, mo, y = digits[:2], digits[2:4], digits[4:]
    else:
        raise HTTPException(400, "Date of birth must be in DD/MM/YYYY format")
    try:
        when = datetime(int(y), int(mo), int(d))
    except ValueError:
        raise HTTPException(400, "Enter a valid date of birth (DD/MM/YYYY)")
    if when > datetime.now() or when.year < 1900:
        raise HTTPException(400, "Enter a valid date of birth (DD/MM/YYYY)")
    return when.strftime("%d/%m/%Y")


def dob_display(v: Optional[str]) -> str:
    """Old records were saved as typed (28042002 / 2002-04-28) - show them as DD/MM/YYYY."""
    try:
        return clean_dob(v)
    except HTTPException:
        return v or ""


def gen_wallet_id():
    return "VW" + secrets.token_hex(4).upper()


def gen_referral_code():
    return "VDG" + secrets.token_hex(3).upper()[:5]


def invoice_no():
    return "VDG" + now_utc().strftime("%y%m%d") + str(random.randint(10000, 99999))


def cust_search(search: str):
    s = (search or "").strip()
    like = f"%{s}%"
    return or_(Customer.phone.contains(s), Customer.first_name.ilike(like), Customer.last_name.ilike(like),
               func.concat(Customer.first_name, " ", Customer.last_name).ilike(like),
               Customer.email.ilike(like), Customer.wallet_id.ilike(like))


def customer_dict(c: Customer):
    """Serialize customer for API response."""
    grams = c.gold_grams or 0
    kyc = dict(c.kyc_data) if isinstance(c.kyc_data, dict) else {}
    if kyc.get("dob"):
        kyc["dob"] = dob_display(kyc["dob"])
    if isinstance(kyc.get("aadhaar"), dict) and kyc["aadhaar"].get("dob"):
        kyc["aadhaar"] = {**kyc["aadhaar"], "dob": dob_display(kyc["aadhaar"]["dob"])}
    return {
        "id": c.id, "phone": c.phone, "wallet_id": c.wallet_id, "tenant": c.jeweller_id,
        "first_name": c.first_name if _profile_name(c) else "", "last_name": c.last_name,
        "name": _profile_name(c),  # empty until the customer gives a name: the app then asks for it. Panels use customer_row
        "email": c.email, "dob": dob_display(c.dob), "gender": c.gender,
        "jeweller_id": c.jeweller_id,
        "gold_grams": r4(grams), "silver_grams": r4(c.silver_grams or 0),
        "invested": r2(c.invested or 0),
        "avg_buy_price": r2(c.invested / grams) if grams > 0 else 0,
        "kyc_status": c.kyc_status, "kyc": kyc,
        "referral_code": c.referral_code,
        "referral_balance": r2(c.referral_balance or 0),
        "wallet_balance": r2(c.wallet_balance or 0),
        "referred_by": c.referred_by,
        "mpin_reset_at": c.mpin_reset_at.isoformat() if getattr(c, "mpin_reset_at", None) else None,
        **_mpin_state(c),
        "photo_url": ((c.profile or {}) if isinstance(getattr(c, "profile", None), dict) else {}).get("photo_url", ""),
        "email_verified": _email_verified(c),
        "created_at": c.created_at.isoformat() if c.created_at else "",
    }


def _email_verified(c) -> bool:
    """The e-mail counts as verified only while it is the exact address the customer confirmed with a code."""
    p = c.profile if isinstance(getattr(c, "profile", None), dict) else {}
    return bool(c.email) and (p.get("email_verified") or "").lower() == (c.email or "").lower()


def jeweller_dict(j: Jeweller):
    return {
        "id": j.id, "business_name": j.business_name, "owner_name": j.owner_name,
        "phone": j.phone, "email": j.email, "address": j.address,
        "city": j.city, "state": j.state, "pincode": j.pincode,
        "logo_url": j.logo_url, "primary_color": j.primary_color,
        "secondary_color": j.secondary_color, "accent_color": getattr(j, "accent_color", "") or "", "domain": j.domain,
        "admin_domain": j.admin_domain or "",
        "gold_buy_markup_pct": j.gold_buy_markup_pct, "gold_sell_discount_pct": j.gold_sell_discount_pct,
        "silver_buy_markup_pct": j.silver_buy_markup_pct, "silver_sell_discount_pct": j.silver_sell_discount_pct,
        "gold_commission_per_g": j.gold_commission_per_g or 0, "silver_commission_per_g": j.silver_commission_per_g or 0,
        "gold22_commission_per_g": j.gold22_commission_per_g or 0, "gold18_commission_per_g": j.gold18_commission_per_g or 0,
        "commission_updated_at": j.updated_at.isoformat() if getattr(j, "updated_at", None) else None,
        "min_redemption_grams": j.min_redemption_grams,
        "status": j.status,
        "created_at": j.created_at.isoformat() if j.created_at else "",
    }


def txn_dict(t: Transaction):
    return {
        "id": t.id, "invoice_no": t.invoice_no, "customer_id": t.customer_id,
        "jeweller_id": t.jeweller_id, "tenant": t.jeweller_id, "type": t.type, "metal": t.metal,
        "grams": r4(t.grams), "rate": r2(t.rate), "amount": r2(t.amount),
        "gst": r2(t.gst), "total": r2(t.total), "method": t.method,
        "status": t.status, "note": t.note,
        "extra": {k: v for k, v in (t.extra or {}).items() if k != "margin_per_g"},  # holds the Master's price box: not for others
        "created_at": t.created_at.isoformat() if t.created_at else "",
        "invoice_url": _invoice_link(t),
    }


# ─── Pydantic Models ─────────────────────────────────────────────────────────
class OtpRequest(BaseModel):
    phone: str = Field(min_length=10, max_length=15)
    jeweller_id: str = ""


class OtpVerify(BaseModel):
    challenge_id: str
    otp: str = Field(pattern=r"^\d{6}$")
    jeweller_id: str = ""
    tenant: str = ""
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    email: Optional[str] = None
    dob: Optional[str] = None
    gender: Optional[str] = None
    referral_code: Optional[str] = None


class CustomerProfileUpdate(BaseModel):
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    email: Optional[str] = None
    dob: Optional[str] = None
    gender: Optional[str] = None
    referral_code: Optional[str] = None


class BuyRequest(BaseModel):
    quote_id: str
    mode: str = "rupees"
    value: float = Field(gt=0)
    method: str = "upi"


class MockConfirm(BaseModel):
    method: str = "upi"
    success: bool = True


class SellRequest(BaseModel):
    grams: float = Field(gt=0)


class RedeemRequest(BaseModel):
    kind: str  # coin | product
    coin_grams: Optional[float] = None
    product_id: Optional[str] = None


class SipCreate(BaseModel):
    amount: float = Field(ge=100, le=100000)
    frequency: str = Field("monthly", pattern="^(daily|weekly|monthly)$")
    metal: str = Field("gold", pattern="^(gold|silver)$")
    debit_day: Optional[int] = None  # monthly: day of the month (1-25); weekly: 0 = Monday ... 6 = Sunday


class GiftCreate(BaseModel):
    phone: str
    recipient_name: Optional[str] = None
    mode: str = "grams"
    value: float = Field(gt=0)
    theme: str = "diwali"
    message: str = Field(default="", max_length=240)


class AlertCreateModel(BaseModel):
    target: float = Field(gt=0)
    metal: str = "gold"
    alert_type: str = "alert"  # alert | book
    buy_amount: Optional[float] = None


class GoalCreate(BaseModel):
    name: str = Field(min_length=2, max_length=40)
    occasion: str = "custom"
    target_grams: float = Field(gt=0, le=100000)
    months: int = Field(ge=1, le=120)
    metal: str = Field("gold", pattern="^(gold|silver)$")


class KycSubmit(BaseModel):
    # Customer may give PAN, Aadhaar or both (the app checks the format); empty values were rejected before
    full_name: str = Field(min_length=2)
    aadhaar: str = Field(default="", pattern=r"^(\d{12})?$")
    pan: str = Field(default="", pattern=r"^([A-Z]{5}[0-9]{4}[A-Z])?$")
    dob: str = ""
    photo_id: str = ""

    @property
    def has_id(self):
        return bool(self.aadhaar or self.pan)


class WalletDeposit(BaseModel):
    amount: float = Field(gt=0, le=500000)


class WalletWithdraw(BaseModel):
    amount: float = Field(gt=0)


class JewellerOnboard(BaseModel):
    business_name: str = Field(min_length=2)
    owner_name: str = Field(min_length=2)
    phone: str = Field(min_length=10, max_length=15)
    email: str
    password: str = Field(min_length=4)
    pan: str = ""
    aadhaar: str = ""
    gstin: str = ""
    address: str = ""
    city: str = ""
    state: str = ""
    pincode: str = ""
    logo_url: str = ""
    primary_color: str = "#D4AF37"  # with #1A1A2E: "not chosen yet" (see white_label.own_colours)
    secondary_color: str = "#1A1A2E"
    accent_color: str = "#111827"
    domain: str = ""
    admin_domain: str = ""
    min_redemption_grams: float = 1.0


class JewellerLogin(BaseModel):
    email: str
    password: str


class MasterAdminLogin(BaseModel):
    username: str
    password: str


class RedemptionApprove(BaseModel):
    wallet_id: str
    grams: float = Field(gt=0)
    item: str = "Physical Gold"
    metal: str = "gold"
    note: str = ""


class ProductCreate(BaseModel):
    name: str = Field(min_length=2)
    category: str = ""
    grams: float = Field(gt=0)
    making_charges: float = 0
    making_pct: float = Field(default=12, ge=0, le=40)
    purity: str = Field(default="22K", pattern="^(24K|22K|18K|999)$")  # 999 = fine silver (coins)
    image_url: str = ""
    images: List[str] = Field(default_factory=list, max_length=5)
    tag: str = ""
    description: str = ""


class PoolThresholdUpdate(BaseModel):
    threshold: float = Field(gt=0)


class MinRedemptionUpdate(BaseModel):
    min_grams: float = Field(gt=0)


# ─── Pool Logic ───────────────────────────────────────────────────────────────
async def add_to_pool(db: AsyncSession, txn: Transaction, customer: Customer):
    """Add grams to the active pool and check threshold."""
    result = await db.execute(
        select(PoolAccumulator).where(PoolAccumulator.status == "accumulating").order_by(desc(PoolAccumulator.created_at))
    )
    pool = result.scalar_one_or_none()
    if not pool:
        pool = PoolAccumulator(id=str(uuid.uuid4()), total_grams=0.0, threshold_grams=POOL_THRESHOLD)
        db.add(pool)
        await db.flush()

    contrib = PoolContribution(
        id=str(uuid.uuid4()), pool_id=pool.id, transaction_id=txn.id,
        customer_id=customer.id, jeweller_id=txn.jeweller_id, grams=txn.grams
    )
    db.add(contrib)
    pool.total_grams = r4(pool.total_grams + txn.grams)

    triggered = False
    if pool.total_grams >= pool.threshold_grams:
        pool.status = "triggered"
        pool.triggered_at = now_utc()
        triggered = True
        # Generate bifurcation invoice
        contribs = await db.execute(
            select(PoolContribution).where(PoolContribution.pool_id == pool.id)
        )
        details = []
        for c in contribs.scalars().all():
            j_result = await db.execute(select(Jeweller.business_name).where(Jeweller.id == c.jeweller_id))
            j_name = j_result.scalar_one_or_none() or "Unknown"
            cust_result = await db.execute(
                select(Customer).where(Customer.id == c.customer_id)
            )
            cust_name = _cname(cust_result.scalar_one_or_none())
            t_row = (await db.execute(select(Transaction).where(Transaction.id == c.transaction_id))).scalar_one_or_none()
            t_metal = _txn_metal(t_row) if t_row else _txn_metal(txn)
            t_amt = r2(t_row.total) if t_row else 0.0
            t_rate = r2(t_row.rate) if t_row else 0.0
            details.append({
                "transaction_id": c.transaction_id,
                "jeweller_id": c.jeweller_id, "jeweller_name": j_name,
                "customer_id": c.customer_id, "customer_name": cust_name,
                "metal": t_metal, "grams": r4(c.grams), "rate": t_rate, "amount": t_amt
            })
        invoice = BifurcationInvoice(
            id=str(uuid.uuid4()), pool_id=pool.id,
            total_grams=r4(pool.total_grams), details=details
        )
        db.add(invoice)
        # Start a new pool
        new_pool = PoolAccumulator(id=str(uuid.uuid4()), total_grams=0.0, threshold_grams=pool.threshold_grams)
        db.add(new_pool)

    await db.flush()
    return pool, triggered


# ═══════════════════ PUBLIC ROUTES ════════════════════════════════════════════
@api.get("/")
async def root():
    return {"app": "Vaultra DigiGold", "version": "2.0"}



@app.websocket("/ws/rates")
@app.websocket("/api/ws/rates")
async def websocket_rates(websocket: WebSocket):
    await websocket.accept()
    jid = (websocket.query_params.get("jeweller_id") or websocket.query_params.get("tenant") or "").strip() or None
    CONNECTED_WEBSOCKETS[websocket] = jid
    try:
        init_data = price_payload(jid) | {"feed": rate_feed_status(), "type": "initial"}
        await websocket.send_text(json.dumps(init_data))
        while True:
            text_data = await websocket.receive_text()
            if text_data == "ping":
                await websocket.send_text(json.dumps({"type": "pong"}))
    except (WebSocketDisconnect, Exception):
        pass
    finally:
        CONNECTED_WEBSOCKETS.pop(websocket, None)


@api.get("/price")
async def get_price(request: Request, jeweller_id: str = "", tenant: str = ""):
    return price_payload(jeweller_id or tenant or request.headers.get("x-tenant-id") or None)


@api.get("/config")
async def config():
    return {"gst_rate": GST_RATE, "coins": [1, 2, 5, 10]}


@api.get("/health")
async def health():
    return {"status": "ok", "db": "postgresql"}


# ─── Jeweller Config (for white-label) ────────────────────────────────────────
@api.get("/jeweller/{jeweller_id}/config")
async def jeweller_config(jeweller_id: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Jeweller).where(Jeweller.id == jeweller_id, Jeweller.status == "active"))
    j = result.scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Jeweller not found")
    return {
        "id": j.id, "business_name": j.business_name,
        "logo_url": j.logo_url, "primary_color": j.primary_color,
        "secondary_color": j.secondary_color,
        "min_redemption_grams": j.min_redemption_grams,
    }


@api.get("/jewellers/list")
async def list_jewellers_public(db: AsyncSession = Depends(get_db)):
    """Public list of active jewellers for app selection."""
    result = await db.execute(select(Jeweller).where(Jeweller.status == "active").order_by(Jeweller.business_name))
    return [{"id": j.id, "business_name": j.business_name, "city": j.city, "logo_url": j.logo_url, "support_phone": j.phone} for j in result.scalars().all()]


# ─── Products (Public) ────────────────────────────────────────────────────────
MAKING_OPTIONS = [9, 12, 14, 18, 22, 24]


PURITIES = ("24K", "22K", "18K")
PURITY_PCT = {"24K": 100.0, "22K": 22 / 24 * 100, "18K": 18 / 24 * 100}  # same factors as karat_rates()


def product_images(p) -> list:
    imgs = [u for u in (getattr(p, "images", None) or []) if u]
    if p.image_url and p.image_url not in imgs:
        imgs.insert(0, p.image_url)
    return imgs[:5]


def product_making(p, rate):
    """rate = shop's 24K rate shown to customers (0 when rates hidden). 22K/18K use the karat rate; 999 = silver.
    Coins carry a fixed making charge in rupees per coin (making_charges); other items use making %."""
    coin = (p.category or "") == "coins"
    if p.purity == "999":  # silver coin / article: priced from the shop's live silver rate
        metal = (p.grams or 0) * (silver_rate(p.jeweller_id)[0] if rate else 0)
        if coin:
            return r2(metal), (r2(p.making_charges or 0) if rate else 0.0), 0
        pct = p.making_pct if p.making_pct is not None else 12
        return r2(metal), r2(metal * pct / 100), pct
    purity = p.purity if p.purity in PURITIES else "22K"
    if rate and purity != "24K":
        rate = karat_rates(p.jeweller_id)[purity]
    metal = (p.grams or 0) * rate
    if coin:
        return r2(metal), (r2(p.making_charges or 0) if rate else 0.0), 0
    pct = p.making_pct if p.making_pct is not None else 12
    return r2(metal), r2(metal * pct / 100), pct


CATEGORY_IMAGE = {"necklaces": "heritage-necklace", "bangles": "minimalist-bangle", "rings": "rings",
                  "chains": "chain", "kadas": "kada", "pendant-sets": "pendant-set", "watches": "watch"}


def product_image_key(p) -> str:
    if "mangalsutra" in (p.name or "").lower() or "tanmaniya" in (p.name or "").lower():
        return "tanmaniya"
    return CATEGORY_IMAGE.get(p.category, "necklace")


@api.get("/products")
async def list_products(request: Request, jeweller_id: str = "", category: str = "", db: AsyncSession = Depends(get_db)):
    jeweller_id = jeweller_id or request.headers.get("x-tenant-id", "")
    q = select(Product).join(Jeweller, Jeweller.id == Product.jeweller_id).where(Product.is_active == True, Jeweller.status == "active")
    if jeweller_id:
        q = q.where(Product.jeweller_id == jeweller_id)
    if category:
        q = q.where(Product.category == category)
    result = await db.execute(q.order_by(Product.created_at.desc()))
    prods = result.scalars().all()
    rates = {}
    return [{
        "id": p.id, "name": p.name, "category": p.category, "grams": p.grams,
        "making_charges": p.making_charges, "image_url": p.image_url, "tag": p.tag, "images": product_images(p),
        "metal": "silver" if p.purity == "999" else "gold",
        "image": product_image_key(p),
        "description": p.description, "jeweller_id": p.jeweller_id,
        "gold_value": product_making(p, rates.setdefault(p.jeweller_id, shown_gold_rate(p.jeweller_id)))[0],
        "making_pct": product_making(p, rates[p.jeweller_id])[2],
        "making_amount": product_making(p, rates[p.jeweller_id])[1],
        "making_charges": product_making(p, rates[p.jeweller_id])[1],
        "total_price": r2(sum(product_making(p, rates[p.jeweller_id])[:2])),
        "live_rate": rates[p.jeweller_id], "purity": p.purity or "22K",
        "fine_grams": r4((p.grams or 0) * PURITY_PCT.get(p.purity, PURITY_PCT["22K"]) / 100),
    } for p in prods]


@api.get("/products/{product_id}")
async def get_product(product_id: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Product).where(Product.id == product_id))
    p = result.scalar_one_or_none()
    if not p:
        raise HTTPException(404, "Product not found")
    buy = shown_gold_rate(p.jeweller_id)
    return {
        "id": p.id, "name": p.name, "category": p.category, "grams": p.grams,
        "making_charges": p.making_charges, "image_url": p.image_url, "tag": p.tag, "images": product_images(p),
        "metal": "silver" if p.purity == "999" else "gold",
        "image": product_image_key(p),
        "description": p.description, "jeweller_id": p.jeweller_id,
        "gold_value": product_making(p, buy)[0], "making_pct": product_making(p, buy)[2],
        "making_amount": product_making(p, buy)[1], "total_price": r2(sum(product_making(p, buy)[:2])), "making_charges": product_making(p, buy)[1],
        "live_rate": buy, "purity": p.purity or "22K",
        "fine_grams": r4((p.grams or 0) * PURITY_PCT.get(p.purity, PURITY_PCT["22K"]) / 100),
        "features": [{"24K": "24K 99.9% Pure Gold", "18K": "18K Gold (75%)", "999": "999 Fine Silver"}.get(p.purity, "22K Gold (91.6%)"), "BIS Hallmarked",
                      "Priced at the live rate", "Collect at the store"],
    }


# ═══════════════════ CUSTOMER AUTH ════════════════════════════════════════════
# ─── OTP delivery (Hanu OTP): each shop's own account only ─────────────────
# Customers of a shop get OTPs ONLY from that shop's own Hanu OTP account ("otp:<jeweller_id>"), set in the Shop Panel.
# There is no Vaultra/platform OTP account: a shop that has not connected one cannot send login OTPs. "otp:master" keeps
# only the App Store / Play Store review login (a fixed number + code, no SMS is sent for it).
HANU_SMS_URL = "https://api.hanuotp.in/sms-otp.php"
HANU_WA_URL = "https://api.hanuotp.in/whatsapp-otp.php"
HANU_REFERRAL_DEFAULT = os.environ.get("HANU_REFERRAL_LINK", "https://hanuotp.in/E7242BF7")
# Testing only: returns the OTP in the API answer when no OTP service is connected. OFF unless .env says ALLOW_DEMO_OTP=1.
ALLOW_DEMO_OTP = os.environ.get("ALLOW_DEMO_OTP", "0") == "1"
OTP_CHANNELS = ("sms", "whatsapp", "sms_whatsapp")


async def _otp_raw(scope: str) -> dict:
    raw = await _setting(f"otp:{scope}")
    try:
        return json.loads(raw) if raw else {}
    except ValueError:
        return {}


def _otp_usable(r: dict) -> Optional[dict]:
    if not r.get("enabled"):
        return None
    key = _dec(r.get("api_key_enc", ""))
    if not key:
        return None
    ch = r.get("channel", "sms")
    if ch in ("sms", "sms_whatsapp") and not r.get("template_id"):
        ch = "whatsapp"
    return {"api_key": key, "channel": ch, "template_id": r.get("template_id", "")}


async def _otp_provider_for(jid: str) -> Optional[dict]:
    shop = _otp_usable(await _otp_raw(jid))
    return shop | {"scope": "shop"} if shop else None


async def _drop_platform_otp_account():
    """Remove the old Vaultra-wide OTP account (API key, channel, fallback switch) if one is still saved. Keeps the
    store review login. Runs when Master saves the OTP page (an old key left in the database is never used for sending:
    _otp_provider_for reads only the shop's own record)."""
    r = await _otp_raw("master")
    if not any(k in r for k in ("api_key_enc", "fallback_for_shops", "channel", "template_id", "enabled", "verified_at", "provider")):
        return
    await _setting("otp:master", json.dumps({"review": r["review"]} if r.get("review") else {}))
    logger.info("Platform OTP account removed: login OTPs now come only from each shop's own account")


async def _hanu_get(url: str, params: dict):
    try:
        async with httpx.AsyncClient(timeout=15) as c:
            r = await c.get(url, params=params)
        d = r.json()
    except (httpx.HTTPError, ValueError):
        return False, "OTP service not reachable"
    ok = d.get("status") == "success" or d.get("return") is True
    msg = d.get("message")
    if isinstance(msg, list):
        msg = " ".join(str(x) for x in msg)
    return ok, str(msg or "")


async def _otp_deliver(prov: dict, phone: str, code: str, wa_first: bool = False):
    """Returns (ok, error_message, channel it went out on). phone = 10-digit Indian number.
    wa_first: try WhatsApp before SMS (only for shops that have both)."""
    routes = {"sms": ["sms"], "whatsapp": ["whatsapp"]}.get(prov["channel"]) or (["whatsapp", "sms"] if wa_first else ["sms", "whatsapp"])
    err = ""
    for via in routes:
        if via == "sms":
            ok, e = await _hanu_get(HANU_SMS_URL, {"apikey": prov["api_key"], "number": phone, "OTP": code, "templatesid": prov["template_id"]})
        else:
            ok, e = await _hanu_get(HANU_WA_URL, {"apikey": prov["api_key"], "number": "91" + phone, "OTP": code})
        if ok:
            return True, "", via
        err = e or err
    return False, err, ""


async def _otp_send(prov: dict, phone: str, code: str):
    """Returns (ok, error_message)."""
    return (await _otp_deliver(prov, phone, code))[:2]


# ── How often one number may ask for a login OTP ──
# Hanu answers "accepted" even when the SMS never reaches the phone, so a repeat must not simply try the same way again:
# every second OTP goes by WhatsApp first (shops with both). While a code is still valid the SAME code is sent again, so
# an SMS that arrives late still works. Kept in memory (one server process); a restart only means a fresh code.
OTP_RESEND_GAP = 30                # seconds between two OTPs to one number
OTP_BURST = (6, 900)               # at most 6 in 15 minutes
OTP_CODES: dict = {}               # (shop, number) -> {"code", "until", "sent": how many times it was sent}


def _otp_number_wait(phone: str) -> int:
    """0 when this number may get an OTP now (and counts it), else the seconds to wait."""
    now = time.time()
    last = [x for x in _RL_HITS.get(f"otp-num:{phone}", []) if x > now - OTP_BURST[1]]
    if last and now - last[-1] < OTP_RESEND_GAP:
        return max(1, int(round(OTP_RESEND_GAP - (now - last[-1]))))
    if not _rate_ok("otp-num", phone, *OTP_BURST):
        return max(1, int(round(OTP_BURST[1] - (now - last[0]))))
    return 0


def _otp_code(jid: str, phone: str):
    """(code, how many times it was sent before) for the next OTP to this number."""
    now = time.time()
    if len(OTP_CODES) > 5000:
        for k in [k for k, v in OTP_CODES.items() if v["until"] < now]:
            OTP_CODES.pop(k, None)
    rec = OTP_CODES.get((jid, phone))
    if not rec or rec["until"] < now:
        rec = OTP_CODES[(jid, phone)] = {"code": f"{secrets.randbelow(1_000_000):06d}", "until": now + 300, "sent": 0}
    rec["sent"] += 1
    return rec["code"], rec["sent"] - 1


def _wait_words(sec: int) -> str:
    return f"{sec} seconds" if sec < 90 else f"{-(-sec // 60)} minutes"


async def _review_login() -> Optional[dict]:
    r = await _otp_raw("master")
    rv = r.get("review") or {}
    if rv.get("enabled") and re.fullmatch(r"[6-9]\d{9}", rv.get("phone", "")) and re.fullmatch(r"\d{6}", rv.get("otp", "")):
        return rv
    return None


async def _otp_public(scope: str) -> dict:
    r = await _otp_raw(scope)
    out = {
        "provider": "hanuotp",
        "connected": bool(_otp_usable(r)),
        "enabled": bool(r.get("enabled")),
        "channel": r.get("channel", "sms"),
        "template_id": r.get("template_id", ""),
        "api_key_masked": _mask(_dec(r.get("api_key_enc", ""))),
        "verified_at": r.get("verified_at"),
        "referral_link": await _setting("hanu_referral_link") or HANU_REFERRAL_DEFAULT,
    }
    if scope == "master":
        rv = r.get("review") or {}
        out = {"review": {"enabled": bool(rv.get("enabled")), "phone": rv.get("phone", ""), "otp": rv.get("otp", "")},
               "demo_otp_allowed": ALLOW_DEMO_OTP, "referral_link": out["referral_link"]}
    else:
        out["platform_fallback_active"] = False  # older shop panels read this; there is no platform account any more
    return out


class OtpConfigBody(BaseModel):
    api_key: str = ""
    channel: str = "sms"
    template_id: str = ""
    enabled: bool = True
    review_enabled: Optional[bool] = None
    review_phone: str = ""
    review_otp: str = ""


async def _save_otp(scope: str, body: OtpConfigBody, actor_kind: str, actor, db: AsyncSession):
    if body.channel not in OTP_CHANNELS:
        raise HTTPException(400, "Choose SMS, WhatsApp or SMS with WhatsApp backup")
    cur = await _otp_raw(scope)
    key = body.api_key.strip() or _dec(cur.get("api_key_enc", ""))
    if body.enabled and not key:
        raise HTTPException(400, "Enter your Hanu OTP API key")
    tpl = body.template_id.strip()
    if body.enabled and body.channel in ("sms", "sms_whatsapp") and not tpl:
        raise HTTPException(400, "SMS needs a Template ID: type default for SMS without DLT")
    rec = dict(cur)
    rec |= {"provider": "hanuotp", "api_key_enc": _enc(key) if key else "", "channel": body.channel,
            "template_id": tpl, "enabled": bool(body.enabled)}
    if scope == "master":
        if body.review_enabled is not None:
            ph, code = norm_phone(body.review_phone), body.review_otp.strip()
            if body.review_enabled and not (re.fullmatch(r"[6-9]\d{9}", ph) and re.fullmatch(r"\d{6}", code)):
                raise HTTPException(400, "Review login needs a 10-digit mobile number and a 6-digit code")
            rec["review"] = {"enabled": bool(body.review_enabled), "phone": ph, "otp": code}
    await _setting(f"otp:{scope}", json.dumps(rec))
    await audit(db, actor_kind, actor, "otp.config_saved", scope, {"channel": body.channel, "enabled": rec["enabled"]}, None if scope == "master" else scope)
    await db.commit()


class OtpReferralBody(BaseModel):
    url: str = Field(min_length=8, max_length=300)


class OtpTestBody(BaseModel):
    phone: str


async def _otp_test(scope: str, phone: str):
    ph = norm_phone(phone)
    if not re.fullmatch(r"[6-9]\d{9}", ph):
        raise HTTPException(400, "Enter a valid 10-digit mobile number")
    prov = _otp_usable(await _otp_raw(scope))
    if not prov:
        raise HTTPException(400, "Save and enable your OTP settings first")
    ok, err = await _otp_send(prov, ph, f"{secrets.randbelow(1_000_000):06d}")
    if not ok:
        raise HTTPException(400, f"Hanu OTP: {err or 'sending failed'}")
    r = await _otp_raw(scope)
    r["verified_at"] = now_iso()
    await _setting(f"otp:{scope}", json.dumps(r))
    return {"ok": True, "message": f"Test OTP sent to +91 {ph}"}


@api.get("/jeweller/otp")
async def jw_otp_get(jeweller: Jeweller = Depends(get_current_jeweller)):
    return await _otp_public(jeweller.id)


@api.put("/jeweller/otp")
async def jw_otp_put(body: OtpConfigBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    body.review_enabled = None
    await _save_otp(jeweller.id, body, "jeweller", jeweller, db)
    return await _otp_public(jeweller.id)


@api.post("/jeweller/otp/test")
async def jw_otp_test(body: OtpTestBody, jeweller: Jeweller = Depends(get_current_jeweller)):
    return await _otp_test(jeweller.id, body.phone)


@api.get("/master/otp")
async def ms_otp_get(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    out = await _otp_public("master")
    js = (await db.execute(select(Jeweller).order_by(Jeweller.created_at))).scalars().all()
    shops = []
    for j in js:
        own = bool(_otp_usable(await _otp_raw(j.id)))
        shops.append({"id": j.id, "name": j.app_name or j.business_name, "own": own, "shop_status": j.status, "status": "own" if own else "none"})
    out["shops"] = shops
    return out


class MasterReviewLoginBody(BaseModel):
    review_enabled: bool = False
    review_phone: str = ""
    review_otp: str = ""


@api.put("/master/otp")
async def ms_otp_put(body: MasterReviewLoginBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    """Master keeps only the store review login. Login OTPs are each shop's own (Shop Panel -> OTP & SMS)."""
    _owner_needed(admin, "change the OTP / review login")
    await _drop_platform_otp_account()
    ph, code = norm_phone(body.review_phone), body.review_otp.strip()
    if body.review_enabled and not (re.fullmatch(r"[6-9]\d{9}", ph) and re.fullmatch(r"\d{6}", code)):
        raise HTTPException(400, "Review login needs a 10-digit mobile number and a 6-digit code")
    # SECURITY: the review code signs in to ANY store, so it must never be a real customer's number
    old = ((await _json_setting("otp:master")).get("review") or {}).get("phone")
    if body.review_enabled and ph != old and (await db.execute(select(Customer.id).where(Customer.phone == ph).limit(1))).first():
        raise HTTPException(400, "This number already belongs to a customer. Use a separate number only for the store reviewers.")
    await _setting("otp:master", json.dumps({"review": {"enabled": bool(body.review_enabled), "phone": ph, "otp": code}}))
    await audit(db, "master", admin, "otp.config_saved", "review login", {"enabled": bool(body.review_enabled)}, None)
    await db.commit()
    return await ms_otp_get(admin, db)


@api.put("/master/otp/referral-link")
async def ms_otp_referral(body: OtpReferralBody, admin: MasterAdmin = Depends(get_master_admin)):
    if not body.url.startswith("https://"):
        raise HTTPException(400, "Use an https:// link")
    await _setting("hanu_referral_link", body.url.strip())
    return {"referral_link": body.url.strip()}


@api.post("/auth/otp/request")
async def otp_request(body: OtpRequest, request: Request, db: AsyncSession = Depends(get_db)):
    phone = clean_phone10(body.phone, "Mobile number")
    if len(phone) != 10:
        raise HTTPException(400, "Enter a valid 10-digit mobile number")

    # Jeweller: body, else the app's X-Tenant-ID (must be an active store), else the default store
    jeweller_id = body.jeweller_id or request.headers.get("x-tenant-id", "").strip()
    if jeweller_id:
        ok = (await db.execute(select(Jeweller.id).where(Jeweller.id == jeweller_id, Jeweller.status == "active"))).first()
        if not ok:
            raise HTTPException(400, "This store is not available")
    if not jeweller_id:
        result = await db.execute(select(Jeweller).where(Jeweller.status == "active").order_by(Jeweller.created_at).limit(1))
        j = result.scalar_one_or_none()
        if j:
            jeweller_id = j.id
        else:
            raise HTTPException(400, "No active jeweller found")

    # Limits are per mobile number, so one customer tapping "Resend" never blocks the others on the same Wi-Fi
    review = await _review_login()
    is_review = bool(review and phone == review["phone"])
    day_ago = now_utc() - timedelta(hours=24)
    per_phone_day = (await db.execute(select(func.count()).select_from(OtpChallenge).where(
        OtpChallenge.phone == phone, OtpChallenge.created_at > day_ago))).scalar() or 0
    if per_phone_day >= 15:
        raise HTTPException(429, "Too many OTP requests for this number today. Please try again tomorrow or contact the store.")
    prov = None if is_review else await _otp_provider_for(jeweller_id)
    if not is_review and not prov and not ALLOW_DEMO_OTP:
        raise HTTPException(503, "Login is temporarily unavailable for this store. Please contact the store.")
    wait = 0 if is_review else _otp_number_wait(phone)  # no SMS is sent for the store review login
    if wait:
        raise HTTPException(429, f"OTP already sent. You can ask for a new one in {_wait_words(wait)}." if wait <= OTP_RESEND_GAP
                            else f"You have asked for many OTPs. Please try again in {_wait_words(wait)}.")
    # One internet address asking for OTPs on many DIFFERENT numbers (SMS-cost attack)
    ip = _client_ip(request)
    if ip and not _otp_ip_ok(ip, phone):
        raise HTTPException(429, "Too many different numbers from this internet connection. Please try again later or use mobile data.")
    code, resends = (review["otp"], 0) if is_review else _otp_code(jeweller_id, phone)
    cid = str(uuid.uuid4())
    challenge = OtpChallenge(
        id=cid, phone=phone, jeweller_id=jeweller_id,
        digest=otp_digest(code), expires_at=now_utc() + timedelta(minutes=5)
    )
    db.add(challenge)
    await db.commit()

    # Check if user exists
    exists = await db.execute(
        select(Customer.id).where(Customer.phone == phone, Customer.jeweller_id == jeweller_id)
    )
    is_new = exists.scalar_one_or_none() is None

    resp = {"challenge_id": cid, "expires_in": 300, "is_new_user": is_new, "jeweller_id": jeweller_id}
    if prov:
        ok, err, via = await _otp_deliver(prov, phone, code, wa_first=resends % 2 == 1)
        if not ok:
            _RL_HITS[f"otp-num:{phone}"].pop()  # nothing went out: the customer may try again at once
            logging.warning("OTP send failed for store %s via %s: %s", jeweller_id, prov.get("scope"), err)
            raise HTTPException(502, "Could not send the OTP right now. Please try again in a minute")
        logger.info("OTP accepted by Hanu: store %s, number ending %s, by %s, time %d", jeweller_id, phone[-2:], via, resends + 1)
        both = prov["channel"] == "sms_whatsapp"
        resp |= {"sent_via": via, "resend_in": OTP_RESEND_GAP,
                 "next_via": ("whatsapp" if resends % 2 == 0 else "sms") if both else prov["channel"]}
    elif not is_review:
        resp["demo_otp"] = code  # testing only: no OTP service configured and ALLOW_DEMO_OTP is on
    return resp


@api.post("/auth/otp/verify")
async def otp_verify(body: OtpVerify, request: Request, db: AsyncSession = Depends(get_db)):
    if not _rate_ok("otp-verify", _client_ip(request), 30, 600):
        raise HTTPException(429, "Too many attempts. Please wait a few minutes and try again.")
    # SECURITY: lock the challenge row, so guesses sent in parallel are counted one by one (max 5 per code).
    result = await db.execute(select(OtpChallenge).where(OtpChallenge.id == body.challenge_id).with_for_update().execution_options(populate_existing=True))
    c = result.scalar_one_or_none()
    if not c or c.used or _aware(c.expires_at) <= now_utc() or c.attempts >= 5:
        raise HTTPException(401, "Invalid or expired code")

    if not hmac.compare_digest(c.digest, otp_digest(body.otp)):
        c.attempts += 1
        if c.attempts >= 5:
            OTP_CODES.pop((c.jeweller_id, c.phone), None)  # guessed at too often: the next OTP is a new code
        await db.commit()
        raise HTTPException(401, f"Incorrect OTP. {4 - c.attempts + 1} attempts left")

    c.used = True
    OTP_CODES.pop((c.jeweller_id, c.phone), None)
    # The same code may have been sent more than once: it works one time only
    await db.execute(update(OtpChallenge).where(OtpChallenge.phone == c.phone, OtpChallenge.jeweller_id == c.jeweller_id,
                                                OtpChallenge.used == False).values(used=True))  # noqa: E712
    await db.flush()

    # The store is fixed when the OTP was requested; it cannot be swapped at verify time
    jeweller_id = c.jeweller_id

    # Find or create customer
    cust_result = await db.execute(
        select(Customer).where(Customer.phone == c.phone, Customer.jeweller_id == jeweller_id)
    )
    customer = cust_result.scalar_one_or_none()
    is_new = False

    if not customer:
        is_new = True
        fname = (body.first_name or "").strip()
        lname = (body.last_name or "").strip()
        customer = Customer(
            id=str(uuid.uuid4()), jeweller_id=jeweller_id, phone=c.phone,
            first_name=fname, last_name=lname,
            email=clean_email(body.email), dob=clean_dob(body.dob),
            gender=(body.gender or "").strip(),
            wallet_id=gen_wallet_id(), referral_code=gen_referral_code(),
        )
        # Handle referral
        if body.referral_code:
            ref_result = await db.execute(
                select(Customer).where(Customer.referral_code == body.referral_code.strip().upper(),
                                       Customer.jeweller_id == customer.jeweller_id)  # referrals stay within one store
            )
            referrer = ref_result.scalar_one_or_none()
            if referrer and referrer.id != customer.id:
                reward = await referral_reward(customer.jeweller_id)
                customer.referred_by = referrer.id
                customer.referral_balance = reward
                referrer.referral_balance = (referrer.referral_balance or 0) + reward
                # Notifications
                db.add(Notification(
                    id=str(uuid.uuid4()), customer_id=referrer.id,
                    title="Referral Bonus!", type="referral",
                    message=f"Your friend{' ' + fname if fname else ''} joined! ₹50 added to your rewards."
                ))
                db.add(Notification(
                    id=str(uuid.uuid4()), customer_id=customer.id,
                    title="Welcome Bonus!", type="referral",
                    message="₹50 referral bonus credited to your rewards!"
                ))
        db.add(customer)
    else:
        if not _profile_name(customer):
            is_new = True
        if body.first_name:
            customer.first_name = body.first_name.strip()
            if body.last_name:
                customer.last_name = body.last_name.strip()
            if body.email:
                customer.email = clean_email(body.email)
            if body.dob:
                customer.dob = clean_dob(body.dob)
            if body.gender:
                customer.gender = body.gender.strip()
            is_new = False

    await db.commit()
    await db.refresh(customer)

    token = make_token(customer.id, "customer", {"jeweller_id": jeweller_id, "otp_at": int(now_utc().timestamp())}, days=CUSTOMER_SESSION_DAYS)
    return {"access_token": token, "user": customer_dict(customer), "is_new_user": is_new}


# ═══════════════════ CUSTOMER ENDPOINTS ═══════════════════════════════════════
@api.get("/me")
async def me(customer: Customer = Depends(get_current_customer)):
    return customer_dict(customer)


@api.patch("/me")
async def update_me(
    body: Optional[CustomerProfileUpdate] = None,
    first_name: Optional[str] = None,
    last_name: Optional[str] = None,
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db)
):
    fn = (body.first_name if body and body.first_name is not None else first_name)
    ln = (body.last_name if body and body.last_name is not None else last_name)
    em = (body.email if body and body.email is not None else None)
    db_dob = (body.dob if body and body.dob is not None else None)
    gn = (body.gender if body and body.gender is not None else None)
    ref = (body.referral_code if body and body.referral_code is not None else None)

    if fn is not None:
        customer.first_name = fn.strip()
    if ln is not None:
        customer.last_name = ln.strip()
    if em is not None:
        customer.email = clean_email(em)
    if db_dob is not None:
        customer.dob = clean_dob(db_dob)
    if gn is not None:
        customer.gender = gn.strip()
    if ref and not customer.referred_by:
        ref_code = ref.strip().upper()
        ref_result = await db.execute(
            select(Customer).where(Customer.referral_code == ref_code, Customer.jeweller_id == customer.jeweller_id)
        )
        referrer = ref_result.scalar_one_or_none()
        if referrer and referrer.id != customer.id:
            reward = await referral_reward(customer.jeweller_id)
            customer.referred_by = referrer.id
            customer.referral_balance = reward
            referrer.referral_balance = (referrer.referral_balance or 0) + reward
            db.add(Notification(
                id=str(uuid.uuid4()), customer_id=referrer.id,
                title="Referral Bonus!", type="referral",
                message=f"Your friend {customer.first_name} joined! ₹50 added to your rewards."
            ))
            db.add(Notification(
                id=str(uuid.uuid4()), customer_id=customer.id,
                title="Welcome Bonus!", type="referral",
                message="₹50 referral bonus credited to your rewards!"
            ))
    await db.commit()
    await db.refresh(customer)
    return customer_dict(customer)


@api.delete("/me")
async def delete_me(
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db)
):
    gold = customer.gold_grams or 0.0
    silver = customer.silver_grams or 0.0
    wallet = customer.wallet_balance or 0.0
    if gold > 0.0001 or silver > 0.0001 or wallet > 1.0:
        raise HTTPException(
            400,
            f"Cannot delete account with active balance ({round(gold, 4)}g gold, {round(silver, 4)}g silver, ₹{round(wallet, 2)} cash). Please sell, gift, or redeem your holdings first."
        )
    # The customer's money can also sit outside the vault: a paid-up scheme, or redeemed metal still at the store.
    enrols = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.customer_id == customer.id,
                                                              SchemeEnrollment.status.in_(["active", "matured"])))).scalars().all()
    paid = sum(e.paid_total or 0 for e in enrols)
    if paid > 0:
        raise HTTPException(400, f"You have ₹{paid:,.0f} paid in a Gold Scheme. Please use or settle it at the store before deleting your account.")
    if (await db.execute(select(Pickup.id).where(Pickup.customer_id == customer.id, Pickup.status == "pending").limit(1))).first():
        raise HTTPException(400, "You have redeemed gold or silver waiting at the store. Please collect it before deleting your account.")

    await db.execute(delete(PushDevice).where(PushDevice.customer_id == customer.id))
    await db.execute(text("DELETE FROM app_settings WHERE key = :k"), {"k": f"notifpref:{customer.id}"})
    await db.execute(update(RedeemPass).where(RedeemPass.customer_id == customer.id, RedeemPass.status == "active").values(status="cancelled"))
    customer.mpin_hash = None
    # "cancelling" stops every debit at once; the SIP follow-up then revokes the UPI AutoPay mandate at the bank
    # (_retry_cancelling_sips, within a minute) and closes the SIP.
    sips_result = await db.execute(select(SIP).where(SIP.customer_id == customer.id, SIP.status.in_(["active", "paused", "pending"])))
    for s in sips_result.scalars().all():
        s.status = "cancelling"
    for e in enrols:  # joined, nothing paid
        e.status = "cancelled"

    # What the privacy policy promises is deleted (backend/policies.py "What is deleted"): profile, KYC details and
    # documents, preferences, alerts, goals. Tax invoices and transaction records stay, as the law requires.
    cid = customer.id
    files = (await db.execute(select(Upload).where(Upload.owner.in_([f"cust:{cid}", f"kyc:{cid}", f"kyc:doc:{cid}"])))).scalars().all()
    paths = [u.path for u in files]
    await db.execute(delete(Upload).where(Upload.owner.in_([f"cust:{cid}", f"kyc:{cid}", f"kyc:doc:{cid}"])))
    await db.execute(update(KycCheck).where(KycCheck.customer_id == cid).values(result={}, return_url=""))
    await db.execute(delete(Alert).where(Alert.customer_id == cid))
    await db.execute(delete(Goal).where(Goal.customer_id == cid))
    await db.execute(delete(Notification).where(Notification.customer_id == cid))
    await db.execute(delete(OtpChallenge).where(OtpChallenge.phone == customer.phone, OtpChallenge.jeweller_id == customer.jeweller_id))
    customer.kyc_data = {}
    customer.profile = {}
    customer.kyc_status = "not_submitted"
    customer.dob = ""
    customer.gender = ""
    customer.mpin_set_at = customer.mpin_reset_at = customer.redeem_hold_until = None

    customer.status = "deleted"
    # Frees the number for a new account. The column holds 15 characters: a longer value made every deletion fail.
    customer.phone = "del_" + customer.id.replace("-", "")[:11]
    customer.email = ""
    customer.first_name = "Deleted"
    customer.last_name = "User"
    await db.commit()
    for e in enrols:
        m = await _mandate_get("se", e.id)
        if m and m.get("status") != "cancelled":
            await _mandate_put("se", e.id, m | {"status": "cancelling", "jid": e.jeweller_id})  # revoked by the same follow-up
    for path in paths:
        await run_in_threadpool(_storage_del, path)
    return {"success": True, "message": "Account successfully deleted"}


def _mask_aadhaar(v: str) -> str:
    """UIDAI rules: never keep a full Aadhaar number. Only the last 4 digits are stored (XXXXXXXX1234)."""
    d = re.sub(r"\D", "", str(v or ""))
    return ("X" * 8 + d[-4:]) if len(d) == 12 else ""


async def _mask_stored_aadhaar():
    """One-time clean-up at start: mask any full Aadhaar number saved before masking existed."""
    async with AsyncSessionLocal() as db:
        n = 0
        for c in (await db.execute(select(Customer).where(Customer.kyc_data.isnot(None)))).scalars().all():
            k = c.kyc_data if isinstance(c.kyc_data, dict) else None
            if k and re.fullmatch(r"\d{12}", str(k.get("aadhaar") or "")):
                c.kyc_data = {**k, "aadhaar": _mask_aadhaar(k["aadhaar"])}
                n += 1
        for j in (await db.execute(select(Jeweller).where(Jeweller.aadhaar.isnot(None)))).scalars().all():
            if re.fullmatch(r"\d{12}", j.aadhaar or ""):
                j.aadhaar = _mask_aadhaar(j.aadhaar)
                n += 1
        await db.commit()
        if n:
            logger.info("Masked %d stored Aadhaar numbers", n)


# ─── KYC ──────────────────────────────────────────────────────────────────────
@api.post("/kyc/submit")
async def kyc_submit(body: KycSubmit, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    if customer.kyc_status in ("pending", "approved"):
        raise HTTPException(400, f"KYC already {customer.kyc_status}")
    if not body.has_id:
        raise HTTPException(400, "Enter your PAN or Aadhaar number")
    customer.kyc_status = "pending"
    customer.kyc_data = {
        "full_name": body.full_name, "aadhaar": _mask_aadhaar(body.aadhaar),
        "pan": body.pan, "dob": clean_dob(body.dob), "submitted_at": now_iso(), "photo_id": body.photo_id,
    }
    if body.photo_id:  # the photo must be one this customer uploaded
        u = (await db.execute(select(Upload).where(Upload.id == body.photo_id, Upload.owner == f"kyc:{customer.id}"))).scalar_one_or_none()
        if not u:
            raise HTTPException(400, "Photo not found. Please upload it again")
    await db.commit()
    await db.refresh(customer)
    return customer_dict(customer)


# ─── Automated KYC (Cashfree Secure ID: PAN · DigiLocker Aadhaar · Reverse Penny Drop bank) ──
KYC_CFG = {
    "enabled": True,
    "mode": (os.environ.get("CASHFREE_KYC_MODE") or "sandbox").lower(),
    "client_id": CASHFREE_KYC_CLIENT_ID, "client_secret": CASHFREE_KYC_CLIENT_SECRET,
    # Optional PEM from Cashfree → Developers → Two-Factor Authentication. Without it the server IP must be whitelisted there.
    "public_key": os.environ.get("CASHFREE_KYC_PUBLIC_KEY", "").replace("\\n", "\n"),
    "pan_api": "auto",                # auto = PAN only unless the app sends name + DOB | lite = always name + DOB (PAN Lite)
    "auto_approve": True,             # PAN and Aadhaar both verified and their names match → KYC approved instantly
    "min_name_match": 0.6,
    "require_aadhaar_redeem": False,  # ask DigiLocker before physical redemption
    "require_bank_redeem": False,     # ask bank verification before redemption
}


async def load_kyc_cfg():
    saved, keep = await _setting("kyc_cashfree"), set(KYC_CFG)
    if not saved:
        # first start after moving from Setu: keep the on/off choices, never the old provider's keys
        saved, keep = await _setting("kyc_setu"), {"enabled", "auto_approve", "min_name_match", "require_aadhaar_redeem", "require_bank_redeem"}
    if saved:
        try:
            d = json.loads(saved)
            KYC_CFG.update({k: v for k, v in d.items() if k in keep})
        except ValueError:
            pass


def _kyc_public_cfg():
    c = dict(KYC_CFG)
    sec = c.pop("client_secret", "") or ""
    c["client_secret_masked"] = ("•" * 8 + sec[-4:]) if sec else ""
    c["public_key_set"] = bool((c.pop("public_key", "") or "").strip())
    c["configured"] = bool(c.get("client_id") and sec)
    return c


def _kyc_auto(customer) -> dict:
    return dict((customer.kyc_data or {}).get("auto") or {})


def _profile_name(c) -> str:
    """The name the customer gave, or "" when there is none ("Gold" was saved for customers who skipped the name step)."""
    n = f"{c.first_name or ''} {c.last_name or ''}".strip()
    return "" if n.lower().startswith("gold ") or n.lower() in ("gold", "gold user", "customer") else n


# ─── KYC charges: what each shop pays Master per verification ─────────────
# Master sets, per kind of check, what the KYC provider charges the platform ("cost") and what a shop is billed ("price"),
# with optional per-shop prices. A check is billed once, when it succeeds in production mode; the price of that moment
# is stored on the row, so later price changes never rewrite old bills. Charges are added to the shop's dues to Master.
KYC_KINDS = ("pan", "digilocker", "bank")
KYC_PRICING = {"cost": {k: 0.0 for k in KYC_KINDS}, "price": {k: 0.0 for k in KYC_KINDS}, "shops": {}}


async def load_kyc_pricing():
    d = await _json_setting("kyc_pricing")
    for part in ("cost", "price"):
        for k in KYC_KINDS:
            try:
                KYC_PRICING[part][k] = max(0.0, float((d.get(part) or {}).get(k, 0) or 0))
            except (TypeError, ValueError):
                pass
    KYC_PRICING["shops"] = {j: {k: float(v) for k, v in (p or {}).items() if k in KYC_KINDS} for j, p in (d.get("shops") or {}).items()}


def _kyc_price(jid: str, kind: str):
    """(price billed to the shop, cost to the platform) for one successful check of this kind."""
    shop = KYC_PRICING["shops"].get(jid) or {}
    price = shop[kind] if kind in shop else KYC_PRICING["price"].get(kind, 0.0)
    return r2(price), r2(KYC_PRICING["cost"].get(kind, 0.0))


def _kyc_bill(chk):
    if chk.mode == "production" and not (chk.charge or 0):
        chk.charge, chk.cost = _kyc_price(chk.jeweller_id, chk.kind)


async def _kyc_record(db, customer, kind, ref="", status="created", result=None, return_url=""):
    chk = KycCheck(id=str(uuid.uuid4()), customer_id=customer.id, jeweller_id=customer.jeweller_id, kind=kind,
                   provider="cashfree", mode=KYC_CFG["mode"], ref=ref or "", status=status, result=result or {}, return_url=return_url or "",
                   charge=0.0, cost=0.0)
    if status == "success":
        _kyc_bill(chk)
    db.add(chk)
    return chk


def _kyc_mark(chk, status, result=None):
    if status == "success" and chk.status != "success":
        _kyc_bill(chk)
    chk.status = status
    if result is not None:
        chk.result = result
    chk.updated_at = now_utc()


def _kyc_evaluate(customer):
    """Decide KYC status from the automated checks. Never downgrades an approved KYC."""
    auto = _kyc_auto(customer)
    pan = auto.get("pan") or {}
    if not pan.get("verified"):
        return
    # SECURITY: only the Aadhaar name (from DigiLocker, opened with the Aadhaar holder's own OTP) can confirm the PAN.
    # The name typed in the app can only hold an approval back: anyone can type the name of someone else's PAN.
    pan_name, ad_name, typed = pan.get("name") or "", (auto.get("aadhaar") or {}).get("name") or "", _profile_name(customer)
    score = ks.name_match(pan_name, ad_name) if ad_name else None
    auto["name_score"] = score
    data = dict(customer.kyc_data or {})
    data["auto"] = auto
    data["full_name"] = pan.get("name") or data.get("full_name")
    data["pan"] = pan.get("pan_masked") or data.get("pan")
    if customer.kyc_status == "approved":
        customer.kyc_data = data
        return
    matched = score is not None and score >= float(KYC_CFG["min_name_match"])
    if KYC_CFG["auto_approve"] and matched and ks.name_fits(pan_name, typed):
        _kyc_decided(customer, data, True, "Auto (PAN and Aadhaar names match)")
        return
    customer.kyc_status = "pending"
    data["submitted_at"] = data.get("submitted_at") or now_iso()
    data["note"] = (f"PAN verified ({pan_name}). Please also verify Aadhaar with DigiLocker to complete KYC" if score is None
                    else f"Name on PAN ({pan_name}) and name on Aadhaar ({ad_name}) do not match. The store will review it" if not matched
                    else f"PAN ({pan_name}) and Aadhaar match, but the name in the app is {typed}. The store will review it" if not ks.name_fits(pan_name, typed)
                    else f"PAN ({pan_name}) and Aadhaar match. The store will review it")
    customer.kyc_data = data


def _kyc_decided(customer, data, approve, by, note=""):
    """Approve or reject a KYC and keep who did it and when. `data` must be a copy of kyc_data: SQLAlchemy does not
    save a JSON value that was changed in place, which is how the reviewer's name used to get lost."""
    customer.kyc_status = "approved" if approve else "rejected"
    data.update({"reviewed_by": by, "reviewed_at": now_iso(), "note": note})
    pan_name = ((data.get("auto") or {}).get("pan") or {}).get("name") or ""
    if approve and pan_name and not _profile_name(customer):
        first, *rest = pan_name.title().split()
        customer.first_name, customer.last_name = first, " ".join(rest)
    customer.kyc_data = data


def _kyc_set(customer, key, value):
    data = dict(customer.kyc_data or {})
    auto = dict(data.get("auto") or {})
    auto[key] = value
    data["auto"] = auto
    customer.kyc_data = data


def _mask_name(n: str) -> str:
    return " ".join(w[0] + "*" * (len(w) - 1) for w in str(n or "").split())


def _kyc_steps(customer):
    auto = _kyc_auto(customer)
    pan, note = dict(auto.get("pan") or {}), (customer.kyc_data or {}).get("note", "")
    if customer.kyc_status != "approved" and pan.get("name"):
        # SECURITY: until the store approves, don't show the PAN holder's full name (stops PAN -> name lookups)
        note = note.replace(pan["name"], _mask_name(pan["name"]))
        pan["name"] = _mask_name(pan["name"])
    return {"kyc_status": customer.kyc_status, "enabled": KYC_CFG["enabled"] and _kyc_public_cfg()["configured"], "mode": KYC_CFG["mode"],
            "pan": pan, "aadhaar": auto.get("aadhaar") or {}, "bank": auto.get("bank") or {},
            "require_aadhaar_redeem": KYC_CFG["require_aadhaar_redeem"], "require_bank_redeem": KYC_CFG["require_bank_redeem"],
            "note": note}


def _kyc_guard():
    if not KYC_CFG["enabled"] or not _kyc_public_cfg()["configured"]:
        raise HTTPException(503, "Instant KYC is not available right now. Please use manual KYC.")


class KycPanBody(BaseModel):
    pan: str = Field(min_length=10, max_length=10)
    name: str = Field(default="", max_length=120)  # optional, as printed on the PAN card
    dob: str = Field(default="", max_length=20)    # optional, sent together with name


@api.get("/kyc/status")
async def kyc_status(customer: Customer = Depends(get_current_customer)):
    return _kyc_steps(customer)


@api.post("/kyc/pan")
async def kyc_pan(body: KycPanBody, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    _kyc_guard()
    # SECURITY: each check costs money and reveals the PAN holder's name, so a customer gets a few tries a day
    if not _rate_ok("kyc-pan", customer.id, 5, 86400):
        raise HTTPException(429, "Too many PAN checks today. Please try again tomorrow or contact your store.")
    pan = body.pan.strip().upper()
    if not re.fullmatch(r"[A-Z]{5}[0-9]{4}[A-Z]", pan):
        raise HTTPException(400, "Enter a valid PAN (e.g. ABCDE1234F)")
    if (_kyc_auto(customer).get("pan") or {}).get("verified") and customer.kyc_status == "approved":
        return _kyc_steps(customer)
    h = hashlib.sha256(f"{customer.jeweller_id}:{pan}".encode()).hexdigest()
    dup = (await db.execute(select(KycCheck.id).where(KycCheck.kind == "pan", KycCheck.status == "success", KycCheck.jeweller_id == customer.jeweller_id,
                                                      KycCheck.customer_id != customer.id, KycCheck.result["pan_hash"].as_string() == h))).first()
    if dup:
        raise HTTPException(409, "This PAN is already linked to another account at this store")
    # PAN alone: Cashfree returns the registered name and _kyc_evaluate matches it. Name + DOB (optional): Cashfree confirms both.
    name, dob = body.name.strip(), clean_dob(body.dob) if body.dob.strip() else ""
    try:
        r = await ks.verify_pan(KYC_CFG, pan, name, dob)
    except ks.KycError as e:
        await _kyc_record(db, customer, "pan", status="failed", result={"error": e.admin[:200]})
        await db.commit()
        raise HTTPException(e.status, str(e))
    if not r["valid"]:
        await _kyc_record(db, customer, "pan", status="failed", result={"error": r.get("message") or "invalid"})
        await db.commit()
        raise HTTPException(400, "PAN could not be verified. Please check the number and try again.")
    if r["name_match"] is False or r["dob_match"] is False:
        await _kyc_record(db, customer, "pan", status="failed", result={"error": "name or date of birth mismatch"})
        await db.commit()
        raise HTTPException(400, "The name or date of birth does not match this PAN. Enter them exactly as on your PAN card.")
    if r["dob_match"] and not customer.dob:
        customer.dob = dob
    info = {"verified": True, "name": r["name"], "pan_masked": ks.mask(pan), "aadhaar_linked": r["aadhaar_linked"], "at": now_iso()}
    await _kyc_record(db, customer, "pan", ref=r.get("trace", ""), status="success", result={**info, "pan_hash": h})
    _kyc_set(customer, "pan", info)
    _kyc_evaluate(customer)
    await db.commit()
    await db.refresh(customer)
    return _kyc_steps(customer)


class KycStartBody(BaseModel):
    return_url: str = Field(default="", max_length=400)


def _safe_return(u: str) -> str:
    # app deep links (scheme://...) or our own https pages only; it is printed into our HTML pages, so no markup characters
    u = u or ""
    ok = re.match(r"^[a-z][a-z0-9+.-]*://", u) and not re.search(r"[\s<>\"'`\\]", u) and not u.lower().startswith(("javascript:", "data:", "vbscript:"))
    return u if ok else ""


def _js(v) -> str:
    """JSON for use inside a <script> block."""
    return json.dumps(v).replace("<", "\\u003c")


async def _digilocker_finish(db, chk, customer):
    if chk.status == "success":
        return True
    if chk.status == "failed":
        return False
    st = await ks.digilocker_status(KYC_CFG, chk.ref)
    if st in ("expired", "consent_denied"):
        _kyc_mark(chk, "failed", {"status": st})
        return False
    if st != "authenticated":
        return False
    a = await ks.digilocker_aadhaar(KYC_CFG, chk.ref)
    if a["pending"]:
        return False
    info = {"verified": True, "name": a["name"], "dob": dob_display(a["dob"]), "gender": a["gender"], "aadhaar_last4": a["aadhaar_last4"],
            "city": a["city"], "state": a["state"], "pincode": a["pincode"], "at": now_iso()}
    _kyc_mark(chk, "success", info)
    _kyc_set(customer, "aadhaar", info)
    _kyc_evaluate(customer)
    return True


@api.post("/kyc/digilocker/start")
async def kyc_digilocker_start(body: KycStartBody, request: Request, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    _kyc_guard()
    chk = await _kyc_record(db, customer, "digilocker", return_url=_safe_return(body.return_url))
    await db.flush()
    try:
        r = await ks.digilocker_start(KYC_CFG, f"{_public_base(request)}/api/kyc/cashfree/callback?kid={chk.id}", vid=chk.id)
    except ks.KycError as e:
        _kyc_mark(chk, "failed", {"error": str(e)[:200]})
        await db.commit()
        raise HTTPException(e.status, str(e))
    if not r["url"]:
        raise HTTPException(502, "DigiLocker did not return a link. Please try again.")
    chk.ref = r["id"]
    await db.commit()
    return {"kid": chk.id, "url": r["url"]}


@api.post("/kyc/digilocker/{kid}/complete")
async def kyc_digilocker_complete(kid: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    chk = (await db.execute(select(KycCheck).where(KycCheck.id == kid, KycCheck.customer_id == customer.id, KycCheck.kind == "digilocker"))).scalar_one_or_none()
    if not chk:
        raise HTTPException(404, "Verification not found")
    try:
        done = await _digilocker_finish(db, chk, customer)
    except ks.KycError as e:
        raise HTTPException(e.status, str(e))
    await db.commit()
    await db.refresh(customer)
    return {"done": done, **_kyc_steps(customer)}


@app.get("/api/kyc/cashfree/callback", response_class=HTMLResponse)
async def kyc_cashfree_callback(kid: str = "", verification_id: str = "", db: AsyncSession = Depends(get_db)):
    """Customer lands here after DigiLocker; we finish the check and send them back to the app."""
    kid = (kid or verification_id).split("?")[0][:60]
    chk = (await db.execute(select(KycCheck).where(KycCheck.id == kid))).scalar_one_or_none() if kid else None
    ok = False
    if chk and chk.kind == "digilocker":
        customer = (await db.execute(select(Customer).where(Customer.id == chk.customer_id))).scalar_one_or_none()
        try:
            ok = bool(customer) and await _digilocker_finish(db, chk, customer)
            await db.commit()
        except ks.KycError:
            ok = False
    back = _safe_return((chk.return_url if chk else "") or "")
    target = f"{back}{'&' if '?' in back else '?'}kyc={'success' if ok else 'pending'}" if back else ""
    msg = "Aadhaar verified successfully ✓" if ok else "Verification not completed yet"
    js = f"<script>setTimeout(function(){{location.href={_js(target)}}},600)</script>" if target else ""
    return HTMLResponse(f"""<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>KYC</title></head>
<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;text-align:center;color:#1f2937">
<div><div style="font-size:48px">{'✅' if ok else '⏳'}</div><h2>{msg}</h2><p>You can return to the app now.</p>
{f'<a href="{html_escape(target, quote=True)}" style="display:inline-block;margin-top:8px;padding:12px 22px;border-radius:999px;background:#111827;color:#fff;text-decoration:none">Back to app</a>' if target else ''}
</div>{js}</body></html>""")


@api.post("/kyc/bank/start")
async def kyc_bank_start(body: KycStartBody, request: Request, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    _kyc_guard()
    chk = await _kyc_record(db, customer, "bank", return_url=_safe_return(body.return_url))
    await db.flush()
    try:
        r = await ks.bank_rpd_start(KYC_CFG, vid=chk.id)
    except ks.KycError as e:
        _kyc_mark(chk, "failed", {"error": e.admin[:200]})
        await db.commit()
        raise HTTPException(e.status, str(e))
    chk.ref = r["id"]
    chk.result = {"pay": r["pay"]}  # UPI links for our pay page; replaced by the masked result once paid
    await db.commit()
    # Cashfree returns UPI app links rather than a web page, so the app opens our own https page that lists them
    return {"kid": chk.id, "url": r["hosted_url"] or f"{_public_base(request)}/api/kyc/cashfree/pay?kid={chk.id}", "upi_link": r["pay"]["upi_link"]}


def _bank_apply(chk, customer, p):
    if p["success"]:
        info = {"verified": True, "name": p["name"], "account_masked": p["account_masked"], "ifsc": p["ifsc"], "bank": p["bank"], "at": now_iso()}
        _kyc_mark(chk, "success", info)
        _kyc_set(customer, "bank", info)
        _kyc_evaluate(customer)
    elif p["failed"]:
        _kyc_mark(chk, "failed", {"status": p["status"]})


@api.get("/kyc/bank/{kid}")
async def kyc_bank_status(kid: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    chk = (await db.execute(select(KycCheck).where(KycCheck.id == kid, KycCheck.customer_id == customer.id, KycCheck.kind == "bank"))).scalar_one_or_none()
    if not chk:
        raise HTTPException(404, "Verification not found")
    if chk.status == "created" and chk.ref:
        try:
            _bank_apply(chk, customer, await ks.bank_rpd_status(KYC_CFG, chk.ref))
            await db.commit()
            await db.refresh(customer)
        except ks.KycError:
            pass
    return {"status": chk.status, **_kyc_steps(customer)}


async def _bank_refresh(db, chk):
    """Ask Cashfree for the result of a ₹1 payment that is still open."""
    if chk.status != "created" or not chk.ref:
        return
    customer = (await db.execute(select(Customer).where(Customer.id == chk.customer_id))).scalar_one_or_none()
    if not customer:
        return
    try:
        _bank_apply(chk, customer, await ks.bank_rpd_status(KYC_CFG, chk.ref))
        await db.commit()
    except ks.KycError:
        pass


@app.get("/api/kyc/cashfree/pay", response_class=HTMLResponse)
async def kyc_cashfree_pay(kid: str = "", db: AsyncSession = Depends(get_db)):
    """₹1 UPI page for bank verification (the links live for 10 minutes)."""
    chk = (await db.execute(select(KycCheck).where(KycCheck.id == kid[:60], KycCheck.kind == "bank"))).scalar_one_or_none() if kid else None
    pay = (chk.result or {}).get("pay") if chk and chk.status == "created" else None
    if not pay:
        done = bool(chk) and chk.status == "success"
        return _pay_page("Bank verification", f"<h2>{'Bank account verified ✓' if done else 'This link has expired'}</h2>"
                         f"<p>{'You can return to the app now.' if done else 'Go back to the app and start bank verification again.'}</p>")
    apps = "".join(f'<a class="b" href="{html_escape(str(pay[k]), quote=True)}">{label}</a>' for k, label in
                   (("gpay", "Google Pay"), ("phonepe", "PhonePe"), ("paytm", "Paytm"), ("bhim", "BHIM"), ("upi_link", "Any UPI app")) if pay.get(k))
    qr = f'<img alt="UPI QR code" src="data:image/png;base64,{html_escape(str(pay["qr_code"]), quote=True)}" style="width:190px;height:190px;display:block;margin:12px auto 0">' if pay.get("qr_code") else ""
    back_js, kid_js = _js(_safe_return(chk.return_url or "")), _js(chk.id)
    hint = "<p>On a computer? Scan the QR code with any UPI app.</p>" if qr else ""
    return _pay_page("Bank verification", f"""<style>.b{{display:block;background:#B8860B;color:#fff;border-radius:12px;padding:13px 18px;font-size:16px;font-weight:700;margin-top:10px;text-decoration:none}}</style>
<h2>Verify your bank account</h2><div class="amt">₹1</div>
<p id="m">Pay ₹1 from the bank account you want to link. It is refunded automatically.</p>
{apps}{qr}{hint}
<script>var back={back_js},t=setInterval(function(){{fetch('/api/kyc/cashfree/pay/status?kid='+encodeURIComponent({kid_js})).then(function(r){{return r.json()}}).then(function(d){{
if(d.status&&d.status!=='created'){{clearInterval(t);document.getElementById('m').textContent=d.status==='success'?'Bank account verified ✓ You can return to the app now.':'Payment not completed. Go back to the app and try again.';
if(back)setTimeout(function(){{location.href=back}},900)}}}}).catch(function(){{}})}},5000)</script>""")


@app.get("/api/kyc/cashfree/pay/status")
async def kyc_cashfree_pay_status(kid: str = "", db: AsyncSession = Depends(get_db)):
    chk = (await db.execute(select(KycCheck).where(KycCheck.id == kid[:60], KycCheck.kind == "bank"))).scalar_one_or_none() if kid else None
    if not chk:
        raise HTTPException(404, "Verification not found")
    await _bank_refresh(db, chk)
    return {"status": chk.status}


@app.post("/api/kyc/cashfree/webhook")
async def kyc_cashfree_webhook(request: Request, db: AsyncSession = Depends(get_db)):
    """Cashfree notifications (Reverse Penny Drop / DigiLocker). The payload is only a trigger: the result is always
    re-read from Cashfree with our own keys, so a forged call cannot approve anything. Always answers 200."""
    # SECURITY: the body is never trusted (status is re-read from Cashfree), but forged events still cost outbound
    # API calls — rate-limit per IP so this endpoint can't be spammed. (Add x-webhook-signature HMAC verification
    # here once the exact Cashfree Secure-ID webhook signing scheme is confirmed in the dashboard.)
    if not _rate_ok("cf-webhook", _client_ip(request), 120, 60):
        return {"ok": False}
    try:
        payload = await request.json()
    except ValueError:
        return {"ok": False}
    payload = payload if isinstance(payload, dict) else {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    event, vid = str(payload.get("event_type") or ""), str(data.get("verification_id") or "")[:60]
    kind = "bank" if event.startswith("RPD_") else "digilocker" if event.startswith("DIGILOCKER_") else ""
    chk = (await db.execute(select(KycCheck).where(KycCheck.ref == vid, KycCheck.kind == kind))).scalar_one_or_none() if vid and kind else None
    if chk and chk.status == "created":
        if kind == "bank":
            await _bank_refresh(db, chk)
        else:
            customer = (await db.execute(select(Customer).where(Customer.id == chk.customer_id))).scalar_one_or_none()
            try:
                if customer:
                    await _digilocker_finish(db, chk, customer)
                    await db.commit()
            except ks.KycError:
                pass
    return {"ok": True}


def require_redeem_kyc(customer):
    if customer.kyc_status != "approved":
        raise HTTPException(403, "Complete KYC to redeem gold or silver")
    auto = _kyc_auto(customer)
    if KYC_CFG["require_aadhaar_redeem"] and not (auto.get("aadhaar") or {}).get("verified"):
        raise HTTPException(403, "Please verify your Aadhaar with DigiLocker (Profile → KYC) before redeeming")
    if KYC_CFG["require_bank_redeem"] and not (auto.get("bank") or {}).get("verified"):
        raise HTTPException(403, "Please verify your bank account (Profile → KYC) before redeeming")


def _month_start():
    n = now_utc()
    return n.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


async def _kyc_usage(db, jid: Optional[str] = None, since=None):
    since = since or _month_start()
    q = select(KycCheck.jeweller_id, KycCheck.kind, func.count()).where(
        KycCheck.status == "success", KycCheck.created_at >= since)
    if jid:
        q = q.where(KycCheck.jeweller_id == jid)
    rows = (await db.execute(q.group_by(KycCheck.jeweller_id, KycCheck.kind))).all()
    shops = {}
    for j, kind, n in rows:
        s = shops.setdefault(j, {"jeweller_id": j, "pan": 0, "digilocker": 0, "bank": 0})
        s[kind] = int(n)
    return list(shops.values())


@api.get("/jeweller/v3/kyc-usage")
async def jp_kyc_usage(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    u = await _kyc_usage(db, jeweller.id)
    return {"month": _month_start().isoformat(), "usage": u[0] if u else {"pan": 0, "digilocker": 0, "bank": 0}, "auto_enabled": KYC_CFG["enabled"]}


@api.get("/master/v3/kyc-settings")
async def mp_kyc_settings(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    usage = await _kyc_usage(db)
    names = {j.id: j.business_name for j in (await db.execute(select(Jeweller))).scalars().all()}
    for u in usage:
        u["shop"] = names.get(u["jeweller_id"], u["jeweller_id"])
    return {"config": _kyc_public_cfg(), "usage": usage, "month": _month_start().isoformat()}


class KycSettingsBody(BaseModel):
    enabled: bool = True
    mode: str = "sandbox"
    client_id: str = Field(default="", max_length=120)
    client_secret: str = Field(default="", max_length=200)  # empty = keep current
    public_key: str = Field(default="", max_length=4000)    # PEM; empty = keep current
    remove_public_key: bool = False
    auto_approve: bool = True
    min_name_match: float = Field(default=0.6, ge=0.2, le=1.0)
    require_aadhaar_redeem: bool = False
    require_bank_redeem: bool = False


@api.put("/master/v3/kyc-settings")
async def mp_kyc_settings_put(body: KycSettingsBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    if body.mode not in ("sandbox", "production"):
        raise HTTPException(400, "Mode must be sandbox or production")
    pem = body.public_key.strip()
    if pem and "BEGIN PUBLIC KEY" not in pem:
        raise HTTPException(400, "Paste the whole public key file (it starts with -----BEGIN PUBLIC KEY-----)")
    KYC_CFG.update({"enabled": body.enabled, "mode": body.mode, "auto_approve": body.auto_approve, "min_name_match": body.min_name_match,
                    "require_aadhaar_redeem": body.require_aadhaar_redeem, "require_bank_redeem": body.require_bank_redeem})
    if body.client_id.strip():
        KYC_CFG["client_id"] = body.client_id.strip()
    if body.client_secret.strip():
        KYC_CFG["client_secret"] = body.client_secret.strip()
    if pem or body.remove_public_key:
        KYC_CFG["public_key"] = "" if body.remove_public_key else pem
    await _setting("kyc_cashfree", json.dumps(KYC_CFG))
    await audit(db, "master", admin, "kyc.settings", "platform", {"mode": body.mode, "enabled": body.enabled}, None)
    await db.commit()
    return {"ok": True, "config": _kyc_public_cfg()}


@api.post("/master/v3/kyc-settings/test")
async def mp_kyc_settings_test(admin: MasterAdmin = Depends(get_master_admin)):
    """Checks the Cashfree keys and the IP whitelist / public key without spending a verification."""
    try:
        await ks.ping(KYC_CFG)
        return {"ok": True, "message": f"Connected to Cashfree Secure ID ({KYC_CFG['mode']}) — keys accepted"}
    except ks.KycError as e:
        return {"ok": False, "message": e.admin}


# ─── KYC billing (Master sets prices; each successful check is billed to its shop) ─────
def _month_range(month: str = ""):
    """'2026-12' -> (start, end) in UTC; empty = this month."""
    try:
        y, m = (int(x) for x in month.split("-")) if month else (now_utc().year, now_utc().month)
        start = datetime(y, m, 1, tzinfo=timezone.utc)
    except (ValueError, TypeError):
        raise HTTPException(400, "Month must look like 2026-12")
    end = datetime(y + (m == 12), m % 12 + 1, 1, tzinfo=timezone.utc)
    return start, end


async def _kyc_bill_rows(db, jid: Optional[str], start, end):
    """Per shop: billed checks of each kind, amount billed, provider cost; plus failed attempts (not billed)."""
    q = select(KycCheck.jeweller_id, KycCheck.kind, KycCheck.status, func.count(), func.coalesce(func.sum(KycCheck.charge), 0),
               func.coalesce(func.sum(KycCheck.cost), 0)).where(
        KycCheck.mode == "production", KycCheck.created_at >= start, KycCheck.created_at < end, KycCheck.status.in_(("success", "failed")))
    if jid:
        q = q.where(KycCheck.jeweller_id == jid)
    shops = {}
    for j, kind, status, n, charge, cost in (await db.execute(q.group_by(KycCheck.jeweller_id, KycCheck.kind, KycCheck.status))).all():
        s = shops.setdefault(j, {"jeweller_id": j, "counts": {k: 0 for k in KYC_KINDS}, "failed": 0, "amount": 0.0, "cost": 0.0})
        if status == "success":
            s["counts"][kind] = s["counts"].get(kind, 0) + int(n)
            s["amount"] = r2(s["amount"] + float(charge))
            s["cost"] = r2(s["cost"] + float(cost))
        else:
            s["failed"] += int(n)
    for s in shops.values():
        s["checks"] = sum(s["counts"].values())
        s["margin"] = r2(s["amount"] - s["cost"])
    return shops


async def _kyc_bill_list(db, jid: str, start, end):
    rows = (await db.execute(select(KycCheck, Customer).join(Customer, Customer.id == KycCheck.customer_id).where(
        KycCheck.jeweller_id == jid, KycCheck.mode == "production", KycCheck.status == "success",
        KycCheck.created_at >= start, KycCheck.created_at < end).order_by(desc(KycCheck.created_at)).limit(1000))).all()
    return [{"id": k.id, "kind": k.kind, "customer": _cname(c), "phone": c.phone, "wallet_id": c.wallet_id, "charge": r2(k.charge or 0),
             "cost": r2(k.cost or 0), "created_at": k.created_at.isoformat() if k.created_at else ""} for k, c in rows]


def _kyc_pricing_public():
    return {"cost": dict(KYC_PRICING["cost"]), "price": dict(KYC_PRICING["price"]), "shops": {j: dict(p) for j, p in KYC_PRICING["shops"].items()}}


@api.get("/master/v3/kyc-billing")
async def mp_kyc_billing(month: str = "", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    start, end = _month_range(month)
    rows = await _kyc_bill_rows(db, None, start, end)
    shops = []
    for j in (await db.execute(select(Jeweller).order_by(Jeweller.business_name))).scalars().all():
        r = rows.get(j.id) or {"counts": {k: 0 for k in KYC_KINDS}, "failed": 0, "amount": 0.0, "cost": 0.0, "checks": 0, "margin": 0.0}
        shops.append({**r, "jeweller_id": j.id, "shop": j.business_name, "status": j.status,
                      "prices": {k: _kyc_price(j.id, k)[0] for k in KYC_KINDS}, "custom_price": j.id in KYC_PRICING["shops"]})
    tot = {k: r2(sum(s[k] for s in shops)) for k in ("amount", "cost", "margin")}
    tot |= {"checks": sum(s["checks"] for s in shops), "failed": sum(s["failed"] for s in shops)}
    return {"month": start.strftime("%Y-%m"), "pricing": _kyc_pricing_public(), "mode": KYC_CFG["mode"], "shops": shops, "totals": tot}


@api.get("/master/v3/kyc-billing/{jid}")
async def mp_kyc_billing_shop(jid: str, month: str = "", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    start, end = _month_range(month)
    return _shield(admin, {"month": start.strftime("%Y-%m"), "shop": j.business_name, "checks": await _kyc_bill_list(db, jid, start, end)})


class KycPricingBody(BaseModel):
    cost: dict = Field(default_factory=dict)    # {"pan": 1.5, ...} what the provider charges the platform
    price: dict = Field(default_factory=dict)   # default price billed to shops
    shops: dict = Field(default_factory=dict)   # {jeweller_id: {"pan": 4, ...}}; a missing kind uses the default price


def _money_map(d, what: str) -> dict:
    out = {}
    for k, v in (d or {}).items():
        if k not in KYC_KINDS or v in (None, ""):
            continue
        try:
            f = float(v)
        except (TypeError, ValueError):
            raise HTTPException(400, f"{what}: enter a number for {k}")
        if not 0 <= f <= 10000:
            raise HTTPException(400, f"{what}: {k} must be between ₹0 and ₹10,000")
        out[k] = r2(f)
    return out


@api.put("/master/v3/kyc-pricing")
async def mp_kyc_pricing(body: KycPricingBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    _owner_needed(admin, "change KYC prices")
    ids = set((await db.execute(select(Jeweller.id))).scalars().all())
    shops = {}
    for jid, p in (body.shops or {}).items():
        if jid not in ids:
            raise HTTPException(400, "Unknown shop in the price list")
        m = _money_map(p if isinstance(p, dict) else {}, "Shop price")
        if m:
            shops[jid] = m
    rec = {"cost": {k: 0.0 for k in KYC_KINDS} | _money_map(body.cost, "Provider cost"),
           "price": {k: 0.0 for k in KYC_KINDS} | _money_map(body.price, "Price to shops"), "shops": shops}
    await _setting("kyc_pricing", json.dumps(rec))
    await load_kyc_pricing()
    await audit(db, "master", admin, "kyc.pricing", "KYC prices", {"price": rec["price"], "cost": rec["cost"], "shop_prices": len(shops)}, None)
    await db.commit()
    return _kyc_pricing_public()


@api.get("/jeweller/v3/kyc-billing")
async def jp_kyc_billing(month: str = "", jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    start, end = _month_range(month)
    r = (await _kyc_bill_rows(db, jeweller.id, start, end)).get(jeweller.id) or {"counts": {k: 0 for k in KYC_KINDS}, "amount": 0.0, "checks": 0}
    all_time = (await db.execute(select(func.count(), func.coalesce(func.sum(KycCheck.charge), 0)).where(
        KycCheck.jeweller_id == jeweller.id, KycCheck.mode == "production", KycCheck.status == "success"))).one()
    return {"month": start.strftime("%Y-%m"), "prices": {k: _kyc_price(jeweller.id, k)[0] for k in KYC_KINDS},
            "counts": r["counts"], "checks": r["checks"], "amount": r["amount"],
            "all_time": {"checks": int(all_time[0] or 0), "amount": r2(all_time[1] or 0)},
            "list": await _kyc_bill_list(db, jeweller.id, start, end)}


# ─── Vault ────────────────────────────────────────────────────────────────────
@api.get("/vault")
async def vault(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    buy, sell = gold_rate(customer.jeweller_id)
    pk = await db.execute(select(Pickup).where(Pickup.customer_id == customer.id, Pickup.status == "pending").order_by(desc(Pickup.created_at)))
    pending = [{"id": x.id, "item": x.item, "grams": r4(x.grams), "otp": x.otp, "status": x.status,
                "tenant": x.jeweller_id, "created_at": x.created_at.isoformat() if x.created_at else ""} for x in pk.scalars().all()]
    cu = customer_dict(customer)
    ap = (await db.execute(select(RedeemPass).where(RedeemPass.customer_id == customer.id, RedeemPass.status == "active",
                                                    RedeemPass.expires_at > now_utc()).order_by(desc(RedeemPass.created_at)).limit(1))).scalar_one_or_none()
    # Gold is taken out at the store, gram for gram: nothing is sold back, so there is no sell rate in its value. It is
    # worth today's market rate plus the margin this customer paid when buying (see _margin_paid).
    ledger = (await db.execute(select(Transaction).where(Transaction.customer_id == customer.id, Transaction.grams > 0)
                               .order_by(Transaction.created_at))).scalars().all()
    worth = {m: (_market_rate(m) + _margin_paid(ledger, m, customer.jeweller_id)) if st["base"] else 0.0
             for m, st in (("gold", PRICE), ("silver", SILVER_PRICE))}
    value = r2(cu["gold_grams"] * worth["gold"])
    pnl = r2(value - cu["invested"])
    if abs(pnl) <= buy / 10000:  # grams are cut to 4 decimals: less than 0.0001 g is rounding, not a gain or a loss
        pnl = 0.0
    pnl_pct = r2(pnl / cu["invested"] * 100) if cu["invested"] > 0 else 0
    # Gold and silver side by side, and what has been taken out of the vault so far. "Redeemed" = collected at the
    # store (completed); a redemption still waiting at the counter is "pending"; reversed and failed ones do not count.
    s_buy, s_sell = silver_rate(customer.jeweller_id)
    red = {m: {"grams": 0.0, "count": 0, "pending_grams": 0.0, "last_at": None} for m in ("gold", "silver")}
    rows = (await db.execute(select(Transaction.metal, Transaction.status, func.count(), func.coalesce(func.sum(Transaction.grams), 0),
                                    func.max(Transaction.created_at))
                             .where(Transaction.customer_id == customer.id, Transaction.type == "redemption",
                                    Transaction.status.in_(("completed", "processing")))
                             .group_by(Transaction.metal, Transaction.status))).all()
    for metal, status, n, g, last in rows:
        x = red["silver" if metal == "silver" else "gold"]
        if status == "completed":
            x["grams"] += g or 0
            x["count"] += n or 0
            if last and (x["last_at"] is None or last > x["last_at"]):
                x["last_at"] = last
        else:
            x["pending_grams"] += g or 0
    lasts = [x["last_at"] for x in red.values() if x["last_at"]]

    def _holding(metal, have, rate_buy, rate_sell):
        x = red[metal]
        return {"grams": r4(have), "buy_rate": rate_buy, "sell_rate": rate_sell, "value": r2(have * worth[metal]),
                "redeemed_grams": r4(x["grams"]), "redeemed_count": x["count"], "pending_grams": r4(x["pending_grams"]),
                "last_redeemed_at": x["last_at"].isoformat() if x["last_at"] else None}

    holdings = {"gold": _holding("gold", cu["gold_grams"], buy, sell), "silver": _holding("silver", cu["silver_grams"], s_buy, s_sell)}
    return {
        "user": cu, "buy_rate": buy, "sell_rate": sell,
        "current_value": value, "unrealized_pnl": pnl, "unrealized_pct": pnl_pct,
        "holdings": holdings,
        "total_value": r2(holdings["gold"]["value"] + holdings["silver"]["value"]),
        "redeemed": {"gold_grams": holdings["gold"]["redeemed_grams"], "silver_grams": holdings["silver"]["redeemed_grams"],
                     "count": red["gold"]["count"] + red["silver"]["count"],
                     "pending_grams": r4(red["gold"]["pending_grams"] + red["silver"]["pending_grams"]),
                     "last_at": max(lasts).isoformat() if lasts else None},
        "pending_pickups": pending,
        "active_pass": _pass_out(ap) if ap else None,
    }


# ─── Transactions ─────────────────────────────────────────────────────────────
@api.get("/transactions")
async def my_transactions(
    type: Optional[str] = None,
    metal: Optional[str] = Query(None, pattern="^(all|gold|silver)$"),
    days: Optional[int] = Query(None, ge=1, le=3650),
    date_from: Optional[str] = Query(None, max_length=10),
    date_to: Optional[str] = Query(None, max_length=10),
    customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)
):
    """Passbook. Filters: type (all | buy | sell | sip | redemption | gift | ...), metal (gold | silver),
    period (days = last N days, or date_from / date_to as YYYY-MM-DD, Indian time)."""
    q = select(Transaction).where(Transaction.customer_id == customer.id)
    if type and type != "all":
        type_groups = {"buy": ["buy", "buy_silver", "counter_sale"], "gift": ["gift_sent", "gift_received"]}
        q = q.where(Transaction.type.in_(type_groups[type]) if type in type_groups else Transaction.type == type)
    if metal == "silver":
        q = q.where(or_(Transaction.metal == "silver", Transaction.type == "buy_silver"))
    elif metal == "gold":
        q = q.where(or_(Transaction.metal.is_(None), Transaction.metal != "silver"), Transaction.type != "buy_silver")
    if days:
        q = q.where(Transaction.created_at >= now_utc() - timedelta(days=days))
    if date_from:
        q = q.where(Transaction.created_at >= _ist_day(date_from, "From date"))
    if date_to:
        q = q.where(Transaction.created_at < _ist_day(date_to, "To date") + timedelta(days=1))
    q = q.order_by(desc(Transaction.created_at)).limit(200)
    result = await db.execute(q)
    return [txn_dict(t) for t in result.scalars().all()]


# ─── Quote & Buy ──────────────────────────────────────────────────────────────
class QuoteBody(BaseModel):
    tenant: str = ""
    metal: str = ""


async def _quote_jeweller(creds, tenant: str, db: AsyncSession) -> str:
    if creds:
        try:
            p = jwt.decode(creds.credentials, JWT_SECRET, algorithms=["HS256"])
            if p.get("role") == "customer":
                c = (await db.execute(select(Customer.jeweller_id).where(Customer.id == p["sub"]))).scalar_one_or_none()
                if c:
                    return c
        except jwt.InvalidTokenError:
            pass
    if tenant:
        j = (await db.execute(select(Jeweller.id).where(Jeweller.id == tenant, Jeweller.status == "active"))).scalar_one_or_none()
        if j:
            return j
    j = (await db.execute(select(Jeweller.id).where(Jeweller.status == "active").order_by(Jeweller.created_at))).scalars().first()
    if not j:
        raise HTTPException(404, "No active jeweller")
    return j


@api.post("/quote/silver")
async def create_silver_quote(request: Request, body: Optional[QuoteBody] = None, creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer), db: AsyncSession = Depends(get_db)):
    return await create_quote(request, "silver", body, creds, db)


@api.post("/quote")
async def create_quote(
    request: Request, metal: str = "gold", body: Optional[QuoteBody] = None,
    creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer), db: AsyncSession = Depends(get_db)
):
    # SECURITY: this route inserts a row and is reachable unauthenticated — throttle per IP to stop DB-fill DoS.
    if not _rate_ok("quote", _client_ip(request), 120, 60):
        raise HTTPException(429, "Too many requests — please slow down.")
    if body and body.metal:
        metal = body.metal
    require_live_rates()
    jid = await _quote_jeweller(creds, body.tenant if body else "", db)
    require_booking(jid)
    if metal == "silver":
        buy, sell = silver_rate(jid)
    else:
        buy, sell = gold_rate(jid)
    exp = now_utc() + timedelta(seconds=QUOTE_SECONDS)
    q = Quote(
        id=str(uuid.uuid4()), jeweller_id=jid,
        metal=metal, buy=buy, sell=sell, expires_at=exp
    )
    db.add(q)
    await db.commit()
    return {"id": q.id, "metal": metal, "buy": buy, "sell": sell,
            "expires_at": exp.isoformat(), "lock_seconds": QUOTE_SECONDS}


@api.post("/orders/buy-silver")
async def buy_silver(body: BuyRequest, request: Request, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    return await buy(body, request, customer, db)


@api.get("/orders/{order_id}")
async def order_status(order_id: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    o = (await db.execute(select(Order).where(Order.id == order_id, Order.customer_id == customer.id))).scalar_one_or_none()
    if not o:
        raise HTTPException(404, "Order not found")
    txns = (await db.execute(select(Transaction).where(Transaction.customer_id == customer.id, Transaction.extra["order_id"].as_string() == o.id))).scalars().first()
    return {"order": {"id": o.id, "metal": o.metal, "grams": r4(o.grams), "rate": r2(o.rate), "amount": r2(o.amount),
                      "gst": r2(o.gst), "total": r2(o.total), "status": o.status, "tenant": o.jeweller_id},
            "transaction": txn_dict(txns) if txns else None}


@api.post("/orders/buy")
async def buy(body: BuyRequest, request: Request, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    require_live_rates()
    if customer.kyc_status != "approved":
        if controls_for(customer.jeweller_id)["kyc_buy"]:
            raise HTTPException(403, "KYC verification is required before purchasing gold or silver. Please submit your KYC in your profile.")
    result = await db.execute(select(Quote).where(Quote.id == body.quote_id))
    q = result.scalar_one_or_none()
    if not q:
        raise HTTPException(400, "Price quote not found")
    if q.expires_at <= now_utc():
        raise HTTPException(409, "Price lock expired. Refresh the rate")
    if q.jeweller_id != customer.jeweller_id:
        raise HTTPException(400, "Price quote not valid for your store. Refresh the rate")

    rate = q.buy
    metal = q.metal or "gold"
    if body.mode == "grams":
        # Buying in grams: the customer gets exactly these grams and pays their value + 3% GST on top
        grams = r4(body.value)
        if grams < 0.0001:
            raise HTTPException(400, "Enter the grams you want to buy")
        amount = r2(grams * rate)
        gst = r2(amount * GST_RATE)
        total = r2(amount + gst)
    else:
        # Buying in rupees: GST-inclusive - the customer pays exactly the amount; 3% GST comes out of the grams
        total = r2(body.value)
        amount, gst = split_gst(total)
        grams = r4(amount / rate)
    require_booking(customer.jeweller_id, total)
    await require_daily_limit(db, customer, total)

    cfg = await _pay_cfg(customer.jeweller_id)
    if not cfg and not ALLOW_MOCK_PAYMENTS:
        raise HTTPException(503, "Online payments are not set up for this store yet. Please contact the store.")
    order = Order(
        id=str(uuid.uuid4()), customer_id=customer.id, jeweller_id=customer.jeweller_id,
        metal=metal, grams=grams, rate=rate, amount=amount, gst=gst, total=total,
        provider="razorpay" if cfg else "mock"
    )
    db.add(order)
    await db.commit()
    out = {
        "id": order.id, "metal": metal, "grams": r4(grams), "rate": rate,
        "amount": r2(amount), "gst": r2(gst), "total": r2(total), "tenant": customer.jeweller_id,
        "status": "created", "provider": order.provider
    }
    if cfg:
        try:
            rzp = await _rzp_call(cfg, "POST", "/orders", {
                "amount": int(round(total * 100)), "currency": "INR", "receipt": order.id[:40],
                "notes": {"order_id": order.id, "customer_id": customer.id, "metal": metal, "grams": str(r4(grams))},
            })
        except HTTPException:
            order.status = "failed"
            await db.commit()
            raise
        await _setting(f"rzp_order:{order.id}", rzp["id"])
        await _setting(f"rzp_map:{rzp['id']}", order.id)
        out["gateway_order_id"] = rzp["id"]
        out["checkout_url"] = f"{_public_base(request)}/api/payments/checkout/{order.id}?sig={_order_sig(order.id)}"
    return out


@api.post("/orders/{order_id}/mock-confirm")
async def mock_confirm(order_id: str, body: MockConfirm,
                       customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Order).where(Order.id == order_id, Order.customer_id == customer.id))
    order = result.scalar_one_or_none()
    if not order:
        raise HTTPException(404, "Order not found")
    if order.provider != "mock" or not ALLOW_MOCK_PAYMENTS or await _pay_cfg(order.jeweller_id):
        raise HTTPException(403, "Please complete the payment through the payment gateway")
    if order.status != "created":
        raise HTTPException(400, "Order already processed")
    if not body.success:
        order.status = "failed"
        await db.commit()
        raise HTTPException(402, "Payment declined")
    out = await _fulfil_order(db, order.id, body.method, "pay_mock_" + uuid.uuid4().hex[:14])
    return out


ORDER_PAY_WINDOW = 600  # seconds a locked price can be paid at
ORDER_RATE_GRACE = 900  # money that arrives later than this is credited at the rate of that moment, if it is higher


def _order_age(o) -> float:
    return (now_utc() - o.created_at).total_seconds() if o.created_at else 0.0


async def _fulfil_order(db: AsyncSession, order_id: str, method: str, payment_id: str):
    """Mark an order paid and credit metal exactly once (row-locked, idempotent)."""
    order = (await db.execute(select(Order).where(Order.id == order_id).with_for_update().execution_options(populate_existing=True))).scalar_one_or_none()
    if not order:
        raise HTTPException(404, "Order not found")
    customer = (await db.execute(select(Customer).where(Customer.id == order.customer_id).with_for_update().execution_options(populate_existing=True))).scalar_one()
    if order.status == "paid":
        txn = (await db.execute(select(Transaction).where(Transaction.customer_id == customer.id, Transaction.extra["order_id"].as_string() == order.id))).scalars().first()
        return {"status": "paid", "transaction": txn_dict(txn) if txn else None, "user": customer_dict(customer)}
    if order.status != "created":
        raise HTTPException(400, "Order already processed")

    # Paid long after the price was locked (held the payment page open, slow bank): never hand out yesterday's price.
    # The customer still gets metal for every rupee paid, at today's rate if that is higher than the locked one.
    if _order_age(order) > ORDER_RATE_GRACE and order.rate and order.grams:
        try:
            live, _ = (silver_rate if (order.metal or "gold") == "silver" else gold_rate)(customer.jeweller_id)
        except Exception:
            live = 0
        if live and live > order.rate:
            order.grams = r4(order.grams * order.rate / live)
            order.rate = r2(live)

    order.status = "paid"
    order.method = method
    order.payment_id = payment_id
    order.paid_at = now_utc()
    body = MockConfirm(method=method or "upi", success=True)

    # Credit gold/silver
    metal = order.metal or "gold"
    if metal == "silver":
        customer.silver_grams = r4((customer.silver_grams or 0) + order.grams)
    else:
        customer.gold_grams = r4((customer.gold_grams or 0) + order.grams)
        customer.invested = r2((customer.invested or 0) + order.amount)

    txn_type = f"buy{'_silver' if metal == 'silver' else ''}"
    txn = Transaction(
        id=str(uuid.uuid4()), invoice_no=await shop_invoice_no(db, customer.jeweller_id), customer_id=customer.id,
        jeweller_id=customer.jeweller_id, type=txn_type, metal=metal,
        grams=order.grams, rate=order.rate, amount=order.amount,
        gst=order.gst, total=order.total, method=body.method,
        status="completed", extra={"order_id": order.id, "payment_id": order.payment_id,
                                   "commission": r2(order.grams * (MARGINS.get(customer.jeweller_id) or {}).get(f"{metal}_comm", 0.0)),
                                   "margin_per_g": _margin_now(metal, customer.jeweller_id),
                                   "base_rate": r2((SILVER_PRICE if metal == "silver" else PRICE)["base"])},
        pool_contribution=True
    )
    db.add(txn)
    await db.flush()

    # Add to pool
    if metal == "gold":
        await add_to_pool(db, txn, customer)

    await db.commit()
    await db.refresh(customer)
    mt5_cover(metal, order.grams)
    _spawn(_invoice_email_later(txn.id))
    return {"status": "paid", "transaction": txn_dict(txn), "user": customer_dict(customer)}


# ─── Razorpay: per-jeweller payment gateway ─────────────────────────────────
# Each shop connects its OWN Razorpay account, so money settles directly to the jeweller.
# Keys are stored encrypted in app_settings ("pay:<jeweller_id>"). OAuth tokens can be added later
# to the same record without changing the checkout flow.
try:
    from cryptography.fernet import Fernet, InvalidToken
except ImportError:  # pragma: no cover
    Fernet = None
    InvalidToken = Exception
import base64 as _b64

RZP_API = "https://api.razorpay.com/v1"
RZP_REFERRAL_DEFAULT = os.environ.get("RAZORPAY_REFERRAL_LINK", "https://rzp.io/rzp/NBlgliw")
# Testing only: credits metal WITHOUT money for shops that have no payment gateway. OFF unless .env says ALLOW_MOCK_PAYMENTS=1.
ALLOW_MOCK_PAYMENTS = os.environ.get("ALLOW_MOCK_PAYMENTS", "0") == "1"


def _fernet():
    if Fernet is None:
        raise HTTPException(500, "Server encryption library missing (cryptography)")
    seed = os.environ.get("PAYMENT_ENC_KEY") or JWT_SECRET
    return Fernet(_b64.urlsafe_b64encode(hashlib.sha256(("vaultra-pay:" + seed).encode()).digest()))


def _enc(v: str) -> str:
    return _fernet().encrypt(v.encode()).decode() if v else ""


def _dec(v: str) -> str:
    if not v:
        return ""
    try:
        return _fernet().decrypt(v.encode()).decode()
    except InvalidToken:
        return ""


def _order_sig(order_id: str) -> str:
    return hmac.new(JWT_SECRET.encode(), ("pay:" + order_id).encode(), hashlib.sha256).hexdigest()[:32]


async def _pay_raw(jid: str) -> dict:
    raw = await _setting(f"pay:{jid}")
    try:
        return json.loads(raw) if raw else {}
    except ValueError:
        return {}


async def _pay_cfg(jid: str) -> Optional[dict]:
    """Decrypted, enabled gateway config for a shop, or None."""
    r = await _pay_raw(jid)
    if not r.get("enabled") or not r.get("key_id"):
        return None
    secret = _dec(r.get("key_secret_enc", ""))
    if not secret:
        return None
    return {"key_id": r["key_id"], "key_secret": secret, "webhook_secret": _dec(r.get("webhook_secret_enc", "")),
            "mode": r.get("mode", "test")}


async def _rzp_call(cfg: dict, method: str, path: str, payload: Optional[dict] = None, key_id: str = "", key_secret: str = ""):
    auth = (key_id or cfg["key_id"], key_secret or cfg["key_secret"])
    try:
        async with httpx.AsyncClient(timeout=20) as c:
            r = await c.request(method, RZP_API + path, auth=auth, json=payload)
    except httpx.HTTPError:
        raise HTTPException(502, "Could not reach Razorpay. Please try again")
    if r.status_code == 401:
        raise HTTPException(400, "Razorpay rejected the keys (invalid Key ID or Key Secret)")
    if r.status_code >= 400:
        try:
            msg = r.json().get("error", {}).get("description") or r.text[:200]
        except ValueError:
            msg = r.text[:200]
        raise HTTPException(502, f"Razorpay error: {msg}")
    return r.json()


def _mask(v: str) -> str:
    return (v[:4] + "•" * 6 + v[-4:]) if v and len(v) > 8 else ("•" * 6 if v else "")


# Events every shop ticks on its Razorpay webhook (Shop panel -> Payments & API, step 4 shows these lists)
RZP_EVENTS_PAYMENT = ["payment.captured", "order.paid", "payment.failed"]
RZP_EVENTS_AUTOPAY = ["token.confirmed", "token.rejected", "token.paused", "token.cancelled"]


async def _webhook_seen(jid: str, name: str):
    """Remembers when this shop's webhook last delivered anything, and when it last delivered an AutoPay (token.*) event,
    so the setup guide can show the shop whether its webhook is really working. Written at most every 10 minutes."""
    try:
        rec = await _json_setting(f"rzp_whseen:{jid}")
        keys = ["any"] + (["token"] if name.startswith("token.") else [])
        if all(_secs_since(rec.get(k)) < 600 for k in keys):
            return
        for k in keys:
            rec[k] = now_iso()
        await _setting(f"rzp_whseen:{jid}", json.dumps(rec))
    except Exception:
        pass  # only a hint for the panel: never get in the way of a payment event


async def _pay_public(jid: str, request: Request) -> dict:
    r = await _pay_raw(jid)
    base = _public_base(request)
    link = await _setting("rzp_referral_link") or RZP_REFERRAL_DEFAULT
    return {
        "provider": "razorpay",
        "connected": bool(r.get("enabled") and r.get("key_id")),
        "enabled": bool(r.get("enabled")),
        "mode": r.get("mode", ""),
        "key_id": r.get("key_id", ""),
        "key_secret_masked": _mask(_dec(r.get("key_secret_enc", ""))),
        "has_webhook_secret": bool(r.get("webhook_secret_enc")),
        "verified_at": r.get("verified_at"),
        "connected_via": r.get("via", "keys"),
        "webhook_url": f"{base}/api/payments/razorpay/webhook/{jid}",
        "webhook_events": RZP_EVENTS_PAYMENT + RZP_EVENTS_AUTOPAY,
        "webhook_events_payment": RZP_EVENTS_PAYMENT,
        "webhook_events_autopay": RZP_EVENTS_AUTOPAY,  # without these a cancelled / paused AutoPay is noticed late
        "webhook_seen": await _json_setting(f"rzp_whseen:{jid}"),  # {"any": iso, "token": iso}: shown in the setup guide
        "referral_link": link,
        "oauth_available": bool(os.environ.get("RAZORPAY_OAUTH_CLIENT_ID")),
    }


class PaymentKeysBody(BaseModel):
    key_id: str = Field(min_length=10, max_length=60)
    key_secret: str = ""
    webhook_secret: str = ""
    enabled: bool = True


async def _save_pay_keys(jid: str, body: PaymentKeysBody, actor_kind: str, actor, db: AsyncSession):
    key_id = body.key_id.strip()
    if not re.fullmatch(r"rzp_(test|live)_[A-Za-z0-9]{6,40}", key_id):
        raise HTTPException(400, "Key ID should look like rzp_live_XXXXXXXX or rzp_test_XXXXXXXX")
    cur = await _pay_raw(jid)
    secret = body.key_secret.strip() or (_dec(cur.get("key_secret_enc", "")) if cur.get("key_id") == key_id else "")
    if not secret:
        raise HTTPException(400, "Enter the Key Secret")
    # Live check against Razorpay before saving
    await _rzp_call({}, "GET", "/orders?count=1", key_id=key_id, key_secret=secret)
    rec = {
        "provider": "razorpay", "via": "keys", "key_id": key_id, "key_secret_enc": _enc(secret),
        "webhook_secret_enc": _enc(body.webhook_secret.strip()) if body.webhook_secret.strip() else cur.get("webhook_secret_enc", ""),
        "mode": "live" if key_id.startswith("rzp_live_") else "test",
        "enabled": bool(body.enabled), "verified_at": now_iso(),
    }
    await _setting(f"pay:{jid}", json.dumps(rec))
    await audit(db, actor_kind, actor, "payments.keys_saved", jid, {"key_id": key_id, "mode": rec["mode"], "enabled": rec["enabled"]}, jid)
    await db.commit()


@api.get("/jeweller/payments")
async def jw_payments_get(request: Request, jeweller: Jeweller = Depends(get_current_jeweller)):
    return await _pay_public(jeweller.id, request)


@api.put("/jeweller/payments")
async def jw_payments_put(body: PaymentKeysBody, request: Request, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    await _save_pay_keys(jeweller.id, body, "jeweller", jeweller, db)
    return await _pay_public(jeweller.id, request)


@api.post("/jeweller/payments/disable")
async def jw_payments_disable(request: Request, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    r = await _pay_raw(jeweller.id)
    if r:
        r["enabled"] = False
        await _setting(f"pay:{jeweller.id}", json.dumps(r))
        await audit(db, "jeweller", jeweller, "payments.disabled", jeweller.id, {}, jeweller.id)
        await db.commit()
    return await _pay_public(jeweller.id, request)


@api.get("/master/jewellers/{jid}/payments")
async def ms_payments_get(jid: str, request: Request, admin: MasterAdmin = Depends(get_master_admin)):
    return await _pay_public(jid, request)


@api.put("/master/jewellers/{jid}/payments")
async def ms_payments_put(jid: str, body: PaymentKeysBody, request: Request, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    _owner_needed(admin, "change a shop's payment keys")
    if not (await db.execute(select(Jeweller.id).where(Jeweller.id == jid))).first():
        raise HTTPException(404, "Shop not found")
    await _save_pay_keys(jid, body, "master", admin, db)
    return await _pay_public(jid, request)


class ReferralLinkBody(BaseModel):
    url: str = Field(min_length=8, max_length=300)


@api.put("/master/payments/referral-link")
async def ms_referral_link(body: ReferralLinkBody, admin: MasterAdmin = Depends(get_master_admin)):
    if not body.url.startswith("https://"):
        raise HTTPException(400, "Use an https:// link")
    await _setting("rzp_referral_link", body.url.strip())
    return {"referral_link": body.url.strip()}


def _pay_page(title: str, body_html: str) -> HTMLResponse:
    return HTMLResponse(f"""<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title><style>body{{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#FBF7EF;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}}
.c{{background:#fff;border:1px solid #EADFC8;border-radius:18px;padding:28px 24px;max-width:380px;width:90%;text-align:center;box-shadow:0 8px 30px rgba(0,0,0,.06)}}
h2{{margin:0 0 6px;font-size:20px}}p{{color:#6b7280;font-size:14px;margin:6px 0}}.amt{{font-size:30px;font-weight:800;margin:10px 0}}
button{{background:#B8860B;color:#fff;border:0;border-radius:12px;padding:14px 18px;font-size:16px;font-weight:700;width:100%;margin-top:14px}}
.back{{display:block;margin-top:16px;color:#6b7280;font-size:14px}}</style></head>
<body><div class="c">{body_html}</div>{_WEB_BACK}</body></html>""")


# Shop's web app: these pages opened in the app's own window, so they lead back to it. The phone apps show them in a
# WebView that never has these keys (frontend/src/webApp.ts writes them), and nothing changes there.
_WEB_BACK = """<script>(function(){var pay,kyc;try{pay=localStorage.getItem('vdg_web_pay');kyc=localStorage.getItem('vdg_web_kyc')}catch(e){return}
var res=/\\/payments\\/result$/.test(location.pathname),isKyc=location.pathname.indexOf('/api/kyc/')===0;if(isKyc?!kyc:!pay)return;
var m=location.search.match(/[?&]status=([a-z]+)/),to=isKyc?'/kyc':'/?app=1';
if(res&&m)try{pay=JSON.parse(pay);pay.status=m[1];localStorage.setItem('vdg_web_pay',JSON.stringify(pay))}catch(e){}
var a=document.createElement('a');a.className='back';a.href=to;a.textContent='Back to the app';document.querySelector('.c').appendChild(a);
if(res)setTimeout(function(){location.replace(to)},1200)})()</script>"""


@api.get("/payments/checkout/{order_id}", response_class=HTMLResponse)
async def pay_checkout_page(order_id: str, request: Request, sig: str = "", db: AsyncSession = Depends(get_db)):
    if not hmac.compare_digest(sig, _order_sig(order_id)):
        raise HTTPException(403, "Invalid payment link")
    o = (await db.execute(select(Order).where(Order.id == order_id))).scalar_one_or_none()
    if not o:
        raise HTTPException(404, "Order not found")
    base = _public_base(request)
    if o.status == "paid":
        return _pay_page("Paid", f'<h2>Already paid ✓</h2><p>Returning to the app…</p><script>location.href="{base}/api/payments/result?status=success&order={o.id}"</script>')
    if o.status != "created" or _order_age(o) > ORDER_PAY_WINDOW:
        return _pay_page("Closed", "<h2>This order is closed</h2><p>The price lock has ended. Please start a new purchase in the app.</p>")
    cfg = await _pay_cfg(o.jeweller_id)
    rzp_order = await _setting(f"rzp_order:{o.id}")
    if not cfg or not rzp_order:
        return _pay_page("Unavailable", "<h2>Payment unavailable</h2><p>The store's payment gateway is not active right now.</p>")
    j = (await db.execute(select(Jeweller).where(Jeweller.id == o.jeweller_id))).scalar_one()
    c = (await db.execute(select(Customer).where(Customer.id == o.customer_id))).scalar_one()
    opts = {
        "key": cfg["key_id"], "amount": int(round(o.total * 100)), "currency": "INR", "order_id": rzp_order,
        "name": j.app_name or j.business_name, "description": f"{r4(o.grams)} g {'Silver' if o.metal == 'silver' else '24K Gold'}",
        "prefill": {"contact": c.phone or "", "name": getattr(c, "name", "") or ""},
        "callback_url": f"{base}/api/payments/razorpay/callback/{o.id}?sig={sig}", "redirect": True,
        "theme": {"color": "#B8860B"}, "notes": {"order_id": o.id},
        "timeout": max(60, int(ORDER_PAY_WINDOW - _order_age(o))),  # Razorpay closes the sheet when the price lock ends
    }
    cancel = f"{base}/api/payments/result?status=cancelled&order={o.id}"
    return _pay_page("Secure Payment", f"""<h2>{j.app_name or j.business_name}</h2><p>{opts['description']}</p>
<div class="amt">₹{o.total:,.2f}</div><p>Secured by Razorpay</p><button id="pay">Pay now</button>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>var o={json.dumps(opts)};o.modal={{ondismiss:function(){{location.href={json.dumps(cancel)};}}}};
{_WV_INTENT}var rz=new Razorpay(o);document.getElementById('pay').onclick=function(){{rz.open();}};setTimeout(function(){{rz.open();}},300);</script>""")


async def _confirm_rzp_payment(db: AsyncSession, order_id: str, payment_id: str):
    """Fetch the payment from Razorpay, capture if needed, check amount/order, then credit metal."""
    o = (await db.execute(select(Order).where(Order.id == order_id))).scalar_one_or_none()
    if not o:
        raise HTTPException(404, "Order not found")
    if o.status == "paid":
        return True
    cfg = await _pay_cfg(o.jeweller_id)
    rzp_order = await _setting(f"rzp_order:{o.id}")
    if not cfg or not rzp_order:
        return False
    pay = await _rzp_call(cfg, "GET", f"/payments/{payment_id}")
    amount = int(round(o.total * 100))
    if pay.get("order_id") != rzp_order or int(pay.get("amount", 0)) != amount or (pay.get("currency") or "INR") != "INR":
        logging.warning("Razorpay mismatch for order %s: %s", o.id, pay.get("order_id"))
        return False
    if pay.get("status") == "authorized":
        pay = await _rzp_call(cfg, "POST", f"/payments/{payment_id}/capture", {"amount": amount, "currency": "INR"})
    if pay.get("status") != "captured":
        return False
    res = await _fulfil_order(db, o.id, pay.get("method") or "razorpay", payment_id)
    return res.get("status") == "paid"


@api.post("/payments/razorpay/callback/{order_id}")
async def rzp_callback(order_id: str, request: Request, sig: str = "", db: AsyncSession = Depends(get_db)):
    base = _public_base(request)
    fail = lambda: Response(status_code=303, headers={"Location": f"{base}/api/payments/result?status=failed&order={order_id}"})
    if not hmac.compare_digest(sig, _order_sig(order_id)):
        return fail()
    form = await request.form()
    pid, roid, rsig = form.get("razorpay_payment_id", ""), form.get("razorpay_order_id", ""), form.get("razorpay_signature", "")
    o = (await db.execute(select(Order).where(Order.id == order_id))).scalar_one_or_none()
    cfg = await _pay_cfg(o.jeweller_id) if o else None
    if not (o and cfg and pid and roid and rsig) or roid != await _setting(f"rzp_order:{order_id}"):
        return fail()
    expected = hmac.new(cfg["key_secret"].encode(), f"{roid}|{pid}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, rsig):
        return fail()
    try:
        ok = await _confirm_rzp_payment(db, order_id, pid)
    except HTTPException:
        ok = False
    status = "success" if ok else "pending"
    return Response(status_code=303, headers={"Location": f"{base}/api/payments/result?status={status}&order={order_id}"})


@api.get("/payments/result", response_class=HTMLResponse)
async def pay_result(status: str = "", order: str = ""):
    msg = {"success": ("Payment successful ✓", "Your metal has been added to your vault. Returning to the app…"),
           "pending": ("Payment received", "We are confirming it with the bank. Your vault will update shortly."),
           "cancelled": ("Payment cancelled", "No money was taken. You can close this screen."),
           }.get(status, ("Payment failed", "If money was deducted, it will be refunded automatically by your bank."))
    return _pay_page(msg[0], f"<h2>{msg[0]}</h2><p>{msg[1]}</p>")


@api.post("/payments/razorpay/webhook/{jid}")
async def rzp_webhook(jid: str, request: Request, db: AsyncSession = Depends(get_db)):
    raw = await request.body()
    cfg = await _pay_cfg(jid)
    if not cfg or not cfg.get("webhook_secret"):
        raise HTTPException(400, "Webhook not configured for this store")
    expected = hmac.new(cfg["webhook_secret"].encode(), raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, request.headers.get("x-razorpay-signature", "")):
        raise HTTPException(400, "Invalid signature")
    try:
        evt = json.loads(raw)
    except ValueError:
        return {"ok": True}
    name = evt.get("event") or ""
    await _webhook_seen(jid, name)
    if name.startswith("refund.") or name.startswith("payment.dispute."):
        try:
            await _payment_reversed_event(db, jid, name, evt.get("payload") or {})
        except Exception as e:
            logging.warning("Refund/dispute webhook for shop %s failed: %s: %s", jid, type(e).__name__, str(e)[:200])
            raise HTTPException(500, "Could not process the event")  # Razorpay retries, nothing is half-applied
        return {"ok": True}
    if name in ("token.cancelled", "token.paused", "token.confirmed", "token.rejected"):
        try:
            tok_ent = ((evt.get("payload") or {}).get("token") or {}).get("entity") or {}
            await _handle_token_webhook(db, jid, name, tok_ent)
        except Exception as e:
            logging.warning("Token webhook %s for shop %s failed: %s: %s", name, jid, type(e).__name__, str(e)[:200])
        return {"ok": True}
    ent = ((evt.get("payload") or {}).get("payment") or {}).get("entity") or {}
    rzp_order = ent.get("order_id") or (((evt.get("payload") or {}).get("order") or {}).get("entity") or {}).get("id")
    order_id = await _setting(f"rzp_map:{rzp_order}") if rzp_order else None
    if not order_id:
        return {"ok": True}
    if order_id.startswith(("apay:", "sipr:")) and evt.get("event") in ("payment.captured", "order.paid") and ent.get("id"):
        try:
            if order_id.startswith("apay:"):
                await _confirm_autopay(db, order_id[5:], ent["id"])
            else:
                await _confirm_sip_recurring(db, order_id, ent["id"], rzp_order)
        except HTTPException as e:
            logging.warning("AutoPay webhook confirm failed for %s: %s", order_id, e.detail)
        return {"ok": True}
    if order_id.startswith(("apay:", "sipr:")):
        if evt.get("event") == "payment.failed" and order_id.startswith("sipr:"):
            sip = (await db.execute(select(SIP).where(SIP.id == order_id.split(":", 1)[1]))).scalar_one_or_none()
            if sip and ent.get("id") and await _claim_once(db, f"sipfail:{ent['id']}"):  # Razorpay repeats webhooks: count each failed payment once
                await _sip_charge_failed(db, sip, ent.get("error_description") or "Auto-debit failed")
                await db.commit()
        return {"ok": True}
    if order_id.startswith("sp:"):  # Gold Scheme instalment
        if evt.get("event") in ("payment.captured", "order.paid", "payment.authorized") and ent.get("id"):
            try:
                await _confirm_scheme_rzp(db, order_id[3:], ent["id"])
            except HTTPException as e:
                logging.warning("Scheme webhook confirm failed for %s: %s", order_id, e.detail)
        return {"ok": True}
    o = (await db.execute(select(Order).where(Order.id == order_id, Order.jeweller_id == jid))).scalar_one_or_none()
    if not o:
        return {"ok": True}
    if evt.get("event") in ("payment.captured", "order.paid", "payment.authorized") and ent.get("id"):
        try:
            await _confirm_rzp_payment(db, o.id, ent["id"])
        except HTTPException as e:
            logging.warning("Webhook confirm failed for %s: %s", o.id, e.detail)
    elif evt.get("event") == "payment.failed" and o.status == "created":
        logging.info("Razorpay payment failed for order %s", o.id)
    return {"ok": True}


async def _shop_alert(db, jid: str, title: str, message: str):
    """A message in the shop's own panel inbox (Messages), written by the platform."""
    db.add(Announcement(id=str(uuid.uuid4()), audience="shops", sender="master", sender_name="Payments", jeweller_id=jid,
                        target_name="", title=title[:200], message=message, recipients=1, read_by={}))


async def _payment_reversed_event(db, jid: str, name: str, payload: dict):
    """Money went back to the customer (refund processed) or the bank ruled against the shop (dispute lost):
    the metal that was credited for that payment is taken out of the vault again, exactly once per refund / dispute.
    If the customer has already redeemed it, whatever is left is taken and the shop is alerted about the shortfall.
    A dispute that was only OPENED changes nothing yet - the shop is told so it can answer the bank in time."""
    if name.startswith("refund."):
        if name != "refund.processed":
            return
        ent = (payload.get("refund") or {}).get("entity") or {}
        ev_id, payment_id, paise, why = ent.get("id"), ent.get("payment_id"), int(ent.get("amount") or 0), "refund"
    else:
        ent = (payload.get("dispute") or {}).get("entity") or {}
        ev_id, payment_id, paise, why = ent.get("id"), ent.get("payment_id"), int(ent.get("amount") or 0), "dispute"
    if not ev_id or not payment_id or paise <= 0:
        return
    t = (await db.execute(select(Transaction).where(
        Transaction.jeweller_id == jid, Transaction.extra["payment_id"].as_string() == payment_id,
        Transaction.type.in_(("buy", "buy_silver", "sip"))))).scalars().first()
    if name in ("payment.dispute.created", "payment.dispute.under_review", "payment.dispute.action_required"):
        if await _claim_once(db, f"rev:open:{ev_id}"):
            who = f"invoice {t.invoice_no}" if t else f"payment {payment_id}"
            await _shop_alert(db, jid, "Payment dispute opened by a customer's bank",
                              f"A dispute of ₹{paise / 100:,.2f} was opened for {who}. Answer it in your Razorpay dashboard before the deadline. "
                              "If the bank decides against you, the gold/silver of this payment is removed from the customer's vault automatically.")
            await db.commit()
        return
    if why == "dispute" and name != "payment.dispute.lost":
        return
    if not await _claim_once(db, f"rev:{ev_id}"):
        return
    label = "Refund" if why == "refund" else "Lost dispute"
    if not t:
        sp = (await db.execute(select(SchemePayment).where(SchemePayment.reference == payment_id, SchemePayment.jeweller_id == jid)
                               .with_for_update())).scalars().first()
        if sp and sp.status == "paid" and paise >= int(round(sp.amount * 100)) - 1:
            # The whole instalment went back: it no longer counts towards the plan.
            e = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == sp.enrollment_id).with_for_update())).scalar_one()
            sp.status, sp.note = "refunded", f"{label} {ev_id}"[:200]
            e.paid_count = max(0, (e.paid_count or 0) - 1)
            e.paid_total = r2(max(0.0, (e.paid_total or 0) - sp.amount))
            reopened = e.status == "matured"
            if reopened:
                e.status = "active"  # one instalment short again
            used = e.status == "redeemed"
            name_s = (e.snapshot or {}).get("name", "Gold Scheme")
            db.add(Notification(id=str(uuid.uuid4()), customer_id=e.customer_id, type="scheme", title=f"{label}: scheme instalment reversed",
                                message=f"₹{sp.amount:,.0f} for instalment {sp.installment_no} of {name_s} went back to your bank account, so that "
                                        f"instalment is no longer counted. Paid so far: {e.paid_count}/{e.months}."))
            await _shop_alert(db, jid, f"{label} of ₹{paise / 100:,.2f}: instalment {sp.installment_no} of {name_s} reversed",
                              f"Account {e.account_no or e.id[:8]}: paid instalments are now {e.paid_count}/{e.months} (₹{e.paid_total:,.0f})."
                              + (" ⚠ This plan was ALREADY REDEEMED at the store - please settle the amount with the customer." if used
                                 else " The plan is active again and needs this instalment." if reopened else ""))
        else:
            await _shop_alert(db, jid, f"{label} of ₹{paise / 100:,.2f} needs your attention",
                              f"{label} for Razorpay payment {payment_id}" + (" (part of a Gold Scheme instalment)" if sp else "") +
                              ". Nothing was changed automatically - please correct the customer's record by hand.")
        await db.commit()
        return
    c = (await db.execute(select(Customer).where(Customer.id == t.customer_id).with_for_update().execution_options(populate_existing=True))).scalar_one()
    done = float((t.extra or {}).get("reversed_paise") or 0)
    total_paise = max(1, int(round((t.total or 0) * 100)))
    part = max(0.0, min(paise, total_paise - done)) / total_paise  # share of the purchase going back now
    if part <= 0:
        await db.commit()
        return
    metal = t.metal or "gold"
    want = r4((t.grams or 0) * part)
    have = (c.silver_grams if metal == "silver" else c.gold_grams) or 0
    take = r4(min(want, have))
    short = r4(want - take)
    if metal == "silver":
        c.silver_grams = r4(have - take)
    else:
        c.gold_grams = r4(have - take)
        c.invested = r2(max(0.0, (c.invested or 0) - (t.amount or 0) * part))
    t.extra = {**(t.extra or {}), "reversed_paise": done + paise * 1.0, "reversed_grams": r4(float((t.extra or {}).get("reversed_grams") or 0) + take)}
    if done + paise >= total_paise - 1:
        t.status = "reversed"
    db.add(Transaction(
        id=str(uuid.uuid4()), invoice_no=f"REV-{(t.invoice_no or t.id)[:30]}", customer_id=c.id, jeweller_id=jid, type="reversal", metal=metal,
        grams=take, rate=t.rate, amount=r2((t.amount or 0) * part), gst=r2((t.gst or 0) * part), total=r2(paise / 100), method="razorpay",
        status="completed", note=f"{label}: {take:g} g {metal} removed" + (f" ({short:g} g could not be recovered)" if short > 0 else ""),
        extra={"reverses": t.id, "payment_id": payment_id, "event": ev_id, "reason": why, "shortfall_grams": short}, pool_contribution=False))
    db.add(Notification(id=str(uuid.uuid4()), customer_id=c.id, type="vault", title=f"{label}: {take:g} g {metal} removed",
                        message=f"₹{paise / 100:,.2f} for invoice {t.invoice_no} went back to your bank account, so {take:g} g {metal} was removed from your vault."))
    name_c = _profile_name(c) or (c.phone or "customer")
    await _shop_alert(db, jid, f"{label} of ₹{paise / 100:,.2f}: {take:g} g {metal} removed from {name_c}'s vault",
                      f"Invoice {t.invoice_no}. " + (f"⚠ {short:g} g could NOT be recovered because the customer had already used it - please settle this with the customer."
                                                    if short > 0 else "The full quantity was recovered."))
    await db.commit()


# ─── Sell ─────────────────────────────────────────────────────────────────────
@api.post("/sell")
async def sell_disabled(customer: Customer = Depends(get_current_customer)):
    raise HTTPException(403, "Selling is not available. You can redeem your gold at the store.")


@api.post("/redeem")
async def redeem(body: RedeemRequest, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    _old_redeem_closed(customer)
    require_redeem_kyc(customer)
    customer = (await db.execute(select(Customer).where(Customer.id == customer.id).with_for_update().execution_options(populate_existing=True))).scalar_one()
    # Check minimum redemption for their jeweller
    j_result = await db.execute(select(Jeweller).where(Jeweller.id == customer.jeweller_id))
    jeweller = j_result.scalar_one_or_none()
    min_grams = jeweller.min_redemption_grams if jeweller else 1.0

    coins = [1, 2, 5, 10]
    making = 0
    if body.kind == "coin":
        if body.coin_grams not in coins:
            raise HTTPException(400, "Invalid coin denomination")
        grams = float(body.coin_grams)
        item = f"{body.coin_grams:g}g 24K Gold Coin"
        making = 250
    else:
        prod_result = await db.execute(select(Product).where(Product.id == body.product_id, Product.jeweller_id == customer.jeweller_id))
        p = prod_result.scalar_one_or_none()
        if not p:
            raise HTTPException(404, "Product not found")
        if p.purity == "999":
            raise HTTPException(400, "Silver items can be bought at the store; they cannot be redeemed from your gold vault")
        grams, item = r4(p.grams * PURITY_PCT.get(p.purity, PURITY_PCT["22K"]) / 100), p.name  # 24K-equivalent fine gold
        making = product_making(p, gold_rate(customer.jeweller_id)[0])[1]

    if grams < min_grams:
        raise HTTPException(400, f"Minimum redemption is {min_grams}g for your jeweller")
    if grams > (customer.gold_grams or 0):
        raise HTTPException(400, "Insufficient vault balance")

    buy_rate, _ = gold_rate(customer.jeweller_id)
    avg = (customer.invested / customer.gold_grams) if customer.gold_grams > 0 else 0
    customer.gold_grams = r4(customer.gold_grams - grams)
    customer.invested = r2(customer.invested - avg * grams)
    amount = r2(grams * buy_rate)

    otp = f"{secrets.randbelow(1_000_000):06d}"
    txn = Transaction(
        id=str(uuid.uuid4()), invoice_no=invoice_no(), customer_id=customer.id,
        jeweller_id=customer.jeweller_id, type="redemption", grams=grams, rate=buy_rate,
        amount=amount, gst=0, total=making, method="vault_gold", status="processing",
        note=f"{item} · In-store pickup", extra={"item": item, "making_charges": making}
    )
    db.add(txn)
    await db.flush()

    pickup = Pickup(
        id=str(uuid.uuid4()), customer_id=customer.id, jeweller_id=customer.jeweller_id,
        transaction_id=txn.id, item=item, grams=grams, making_charges=making, otp=otp
    )
    db.add(pickup)
    await db.commit()
    return {
        "transaction": txn_dict(txn),
        "pickup": {"id": pickup.id, "item": item, "grams": grams, "otp": otp, "status": "pending", "tenant": customer.jeweller_id},
        "wallet_id": customer.wallet_id,
    }


# ─── SIP ──────────────────────────────────────────────────────────────────────
@api.get("/sips")
async def list_sips(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(SIP).where(SIP.customer_id == customer.id, SIP.status != "cancelled").order_by(desc(SIP.created_at))
    )
    return [_sip_out(s_) for s_ in result.scalars().all()]


@api.post("/sips")
async def create_sip(body: SipCreate, request: Request, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    require_live_rates()
    if customer.kyc_status != "approved" and controls_for(customer.jeweller_id)["kyc_buy"]:
        raise HTTPException(403, "KYC verification is required before starting a SIP. Please submit your KYC in your profile.")
    require_booking(customer.jeweller_id, body.amount)
    await require_daily_limit(db, customer, body.amount)
    cfg = await _pay_cfg(customer.jeweller_id)
    if not cfg and not ALLOW_MOCK_PAYMENTS:
        raise HTTPException(503, "Online payments are not set up for this store yet. Please contact the store.")
    day = body.debit_day if body.frequency != "daily" else None
    if day is not None and day not in SIP_DEBIT_DAYS[body.frequency]:
        raise HTTPException(400, f"Choose a date from 1 to {SIP_LAST_DAY}" if body.frequency == "monthly" else "Choose a day of the week")
    sip = SIP(
        id=str(uuid.uuid4()), customer_id=customer.id, jeweller_id=customer.jeweller_id, debit_day=day,
        amount=r2(body.amount), frequency=body.frequency, metal=body.metal, status="pending" if cfg else "active",
        installments=0, grams_accumulated=0.0,
        mandate_ref="" if cfg else "TEST" + uuid.uuid4().hex[:12].upper(),
    )
    db.add(sip)
    await db.flush()
    if cfg:
        # Real UPI AutoPay: the first instalment registers the mandate; metal is credited once Razorpay confirms it
        await db.commit()
        url = await _start_mandate(request, cfg, customer, f"sipm:{sip.id}", sip.amount, max(sip.amount, 1),
                                   sip.frequency, {"sip_id": sip.id, "customer_id": customer.id})
        return _sip_out(sip) | {"checkout_url": url, "autopay": "setup"}
    _, metal, grams = await _sip_debit(db, sip, customer, method="mock")  # test mode (no gateway): no real money
    await db.commit()
    mt5_cover(metal, grams)
    return _sip_out(sip) | {"autopay": "test"}


@api.post("/sips/{sip_id}/toggle")
async def toggle_sip(sip_id: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(SIP).where(SIP.id == sip_id, SIP.customer_id == customer.id))
    sip = result.scalar_one_or_none()
    if not sip:
        raise HTTPException(404, "SIP not found")
    if sip.status not in ("active", "paused"):  # a pending (unpaid) or cancelled SIP can never be switched on from here
        raise HTTPException(400, "This SIP is not active yet. Complete the UPI AutoPay setup first." if sip.status == "pending"
                            else "This SIP is being cancelled" if sip.status == "cancelling" else "This SIP is closed")
    sip.status = "paused" if sip.status == "active" else "active"
    if sip.status == "active" and sip.next_run and _aware(sip.next_run) <= now_utc():
        sip.next_run = _sip_next(_aware(sip.next_run), sip.frequency)  # dates missed while paused are skipped, never debited on resume
    await db.commit()
    return {"id": sip.id, "status": sip.status}


@api.delete("/sips/{sip_id}")
async def cancel_sip(sip_id: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """The customer cancels a SIP. Debits stop at once, but the SIP is reported (and shown in the app) as cancelled only
    after the UPI AutoPay mandate is confirmed revoked at Razorpay/NPCI. Until then it stays "cancelling".
    Safe to call again: it re-checks the mandate and answers with the current state."""
    sip = (await db.execute(select(SIP).where(SIP.id == sip_id, SIP.customer_id == customer.id).with_for_update())).scalar_one_or_none()
    if not sip:
        raise HTTPException(404, "SIP not found")
    if sip.status == "cancelled":
        return {"ok": True, "status": "cancelled", "mandate_status": "cancelled", "message": "This SIP is already cancelled."}
    if sip.status != "cancelling":
        # Stop our own debits BEFORE talking to the bank: a timeout or crash below can never leave the SIP active
        sip.status, sip.last_status, sip.last_error = "cancelling", "cancelling", MSG_CANCEL_SENT
        await db.commit()
    res = await _mandate_cancel(sip.jeweller_id, "sip", sip.id)
    if res.get("revoked"):
        _sip_close(db, sip, "SIP cancelled",
                   "Your SIP is cancelled and the UPI AutoPay mandate is revoked. No further debits will be made. "
                   "Your saved metal remains safe in your vault.")
        await db.commit()
        return {"ok": True, "status": "cancelled", "mandate_status": res.get("status", "cancelled"),
                "message": "SIP cancelled and UPI AutoPay mandate revoked."}
    sip.last_error = (res.get("message") or MSG_CANCEL_RETRY)[:200]
    await db.commit()
    return {"ok": False, "status": "cancelling", "mandate_status": res.get("rzp_status") or "cancelling",
            "message": res.get("message") or MSG_CANCEL_RETRY}


SIP_DAYS = {"daily": 1, "weekly": 7, "monthly": 30}
# The date a customer picks for the later instalments. A UPI AutoPay mandate allows ONE debit per month (or week), and a
# debit asked for on the last day of that period fails (Razorpay docs); the bank takes about a day, and a failed debit is
# tried again on the next 3 days. So the last date offered is the 25th, and the first debit after the joining payment
# falls in the NEXT month (or week).
SIP_LAST_DAY = 25
SIP_DEBIT_DAYS = {"monthly": range(1, SIP_LAST_DAY + 1), "weekly": range(0, 7)}
SIP_DEBIT_AT = (10, 0)  # Indian time


def _sip_first_debit(freq: str, day: int, now=None):
    """Date of the first automatic debit after the joining payment, for a SIP with a chosen date."""
    n = (now or now_utc()).astimezone(MARKET_TZ)
    if freq == "monthly":
        y, m = (n.year + 1, 1) if n.month == 12 else (n.year, n.month + 1)
        d = n.replace(year=y, month=m, day=day)
    else:
        d = n + timedelta(days=7 - n.weekday() + day)
    return d.replace(hour=SIP_DEBIT_AT[0], minute=SIP_DEBIT_AT[1], second=0, microsecond=0).astimezone(timezone.utc)


def _sip_after_debit(sip):
    """Next date after a debit made now. With a chosen date it always goes back to that date in the next month (or week),
    even when this debit was late (bank or rates not ready); without one it is counted from the previous date."""
    if sip.debit_day is not None:
        return _sip_first_debit(sip.frequency, sip.debit_day)
    return _sip_next(sip.next_run, sip.frequency)


SIP_RETRIES = 3  # a failed auto-debit is tried again once a day, this many times, then the SIP is paused


def _sip_next(prev, freq: str, now=None):
    """The next debit date, counted from the PREVIOUS scheduled date (not from 'now'), so a daily SIP stays at the same
    time every day and a monthly SIP on the same calendar day (28-31 clamp to the month's last day). After downtime the
    missed dates are skipped - one debit, never a burst of catch-up debits."""
    now = now or now_utc()
    cur = prev or now

    def step(d):
        if freq == "monthly":
            y, m = (d.year + 1, 1) if d.month == 12 else (d.year, d.month + 1)
            last = (datetime(y + (m == 12), (m % 12) + 1, 1) - timedelta(days=1)).day
            return d.replace(year=y, month=m, day=min(d.day, last))
        return d + timedelta(days=SIP_DAYS.get(freq, 30))

    nxt = step(cur)
    while nxt <= now:
        nxt = step(nxt)
    return nxt


async def _sip_charge_failed(db, sip, reason: str):
    """One auto-debit did not go through. Try again tomorrow (up to SIP_RETRIES times) while that still falls before the
    next regular date; after SIP_RETRIES failures in a row the SIP is paused and the customer is told. Caller commits."""
    st = await _json_setting(f"sipretry:{sip.id}")
    fails = int(st.get("fails") or 0) + 1
    regular = st.get("regular") or (sip.next_run.isoformat() if sip.next_run else "")
    reason = (reason or "Auto-debit failed")[:300]
    if fails > SIP_RETRIES:
        await _setting(f"sipretry:{sip.id}", "{}")
        sip.status, sip.last_status, sip.last_error = "paused", "failed", reason
        db.add(Notification(id=str(uuid.uuid4()), customer_id=sip.customer_id, type="sip", title="SIP paused",
                            message=f"Your ₹{sip.amount:,.0f} SIP could not be debited {fails} times in a row, so it is paused. "
                                    "No money was taken. Keep balance in your bank account and resume the SIP from the app."))
        return
    await _setting(f"sipretry:{sip.id}", json.dumps({"fails": fails, "regular": regular}))
    retry_at = now_utc() + timedelta(days=1)
    reg_dt = datetime.fromisoformat(regular) if regular else None
    will_retry = bool(reg_dt and retry_at < reg_dt)
    if will_retry:
        sip.next_run = retry_at
    sip.last_status, sip.last_error = "failed", reason
    db.add(Notification(id=str(uuid.uuid4()), customer_id=sip.customer_id, type="sip", title="SIP auto-debit failed",
                        message=f"Your ₹{sip.amount:,.0f} SIP instalment could not be debited. No money was taken. "
                                + ("We will try again tomorrow - please keep balance in your bank account." if will_retry
                                   else "It will be tried again on the next SIP date - please keep balance in your bank account.")))


def _sip_out(s_):
    return {"id": s_.id, "amount": r2(s_.amount), "frequency": s_.frequency, "status": s_.status, "metal": s_.metal or "gold",
            "installments": s_.installments or 0, "grams_accumulated": r4(s_.grams_accumulated or 0),
            "mandate_ref": s_.mandate_ref or "", "last_status": s_.last_status or "", "last_error": s_.last_error or "",
            "last_run": s_.last_run.isoformat() if s_.last_run else "", "debit_day": s_.debit_day,
            "next_run": s_.next_run.isoformat() if s_.next_run else "", "created_at": s_.created_at.isoformat() if s_.created_at else ""}


async def _sip_debit(db, sip, customer, advance=True, method: str = "upi_autopay", payment_ref: str = ""):
    """Auto-debit one SIP instalment through the UPI AutoPay mandate (demo payment) and credit metal at the live rate.
    advance=False for an extra manual payment: the next scheduled auto-debit date stays the same."""
    metal = sip.metal or "gold"
    rate, _ = (silver_rate if metal == "silver" else gold_rate)(customer.jeweller_id)
    amount, gst = split_gst(sip.amount)  # GST-inclusive: comes out of the grams, customer pays only the SIP amount
    grams = r4(amount / rate)
    if metal == "silver":
        customer.silver_grams = r4((customer.silver_grams or 0) + grams)
    else:
        customer.gold_grams = r4((customer.gold_grams or 0) + grams)
        customer.invested = r2((customer.invested or 0) + amount)  # same basis as one-time buys (ex-GST)
    txn = Transaction(
        id=str(uuid.uuid4()), invoice_no=await shop_invoice_no(db, customer.jeweller_id), customer_id=customer.id,
        jeweller_id=customer.jeweller_id, type="sip", metal=metal, grams=grams, rate=rate,
        amount=amount, gst=gst, total=r2(sip.amount), method=method,
        status="completed", note=f"{sip.frequency.title()} SIP instalment",
        extra={"sip_id": sip.id, "mandate": sip.mandate_ref, "payment_id": payment_ref, "test_mode": method == "mock",
               "commission": r2(grams * (MARGINS.get(customer.jeweller_id) or {}).get(f"{metal}_comm", 0.0)),
               "margin_per_g": _margin_now(metal, customer.jeweller_id)},
        pool_contribution=metal == "gold"
    )
    db.add(txn)
    sip.installments = (sip.installments or 0) + 1
    sip.grams_accumulated = r4((sip.grams_accumulated or 0) + grams)
    sip.last_run, sip.last_status, sip.last_error = now_utc(), "debited", ""
    if advance or not sip.next_run:
        sip.next_run = _sip_after_debit(sip)
    db.add(Notification(id=str(uuid.uuid4()), customer_id=customer.id, type="sip", title="SIP instalment successful",
                        message=f"₹{sip.amount:,.0f} auto-debited via UPI AutoPay. {grams:g}g {metal} added to your vault."))
    await db.flush()
    if metal == "gold":
        await add_to_pool(db, txn, customer)
    _spawn(_invoice_email_later(txn.id))  # the caller commits; the mailer waits for that
    return txn, metal, grams


@api.post("/sips/{sip_id}/run")
async def run_sip(sip_id: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(SIP).where(SIP.id == sip_id, SIP.customer_id == customer.id, SIP.status == "active"))
    sip = result.scalar_one_or_none()
    if not sip:
        raise HTTPException(404, "Active SIP not found")
    require_live_rates()
    require_booking(customer.jeweller_id)
    cfg = await _pay_cfg(customer.jeweller_id)
    if cfg:
        m = await _mandate_get("sip", sip.id)
        if not (m.get("token") and m.get("status") == "active"):
            raise HTTPException(400, "AutoPay is not active for this SIP yet")
        await _recurring_charge(cfg, customer, m, sip.amount, "sipx" + sip.id[:20], {"sip_id": sip.id, "what": "SIP instalment"}, f"sipr:{sip.id}")
        return {"status": "processing", "message": "Debit requested from your bank via UPI AutoPay. Metal is added as soon as the bank confirms."}
    if not ALLOW_MOCK_PAYMENTS:
        raise HTTPException(503, "Online payments are not set up for this store yet.")
    txn, metal, grams = await _sip_debit(db, sip, customer, advance=False, method="mock")
    await db.commit()
    mt5_cover(metal, grams)
    return txn_dict(txn)


async def sip_scheduler():
    """Every minute: auto-debit every active SIP whose date has come. If rates/booking are off, retry on the next pass."""
    while True:
        await asyncio.sleep(60)
        try:
            async with AsyncSessionLocal() as db:
                due_ids = (await db.execute(select(SIP.id).where(SIP.status == "active", SIP.next_run <= now_utc()).limit(500))).scalars().all()
            for sid in due_ids:  # one transaction per SIP: a failure never rolls back other customers
                try:
                    async with AsyncSessionLocal() as db:
                        sip = (await db.execute(select(SIP).where(SIP.id == sid, SIP.status == "active", SIP.next_run <= now_utc())
                                                .with_for_update(skip_locked=True))).scalar_one_or_none()
                        if not sip:
                            continue  # already handled by another worker
                        customer = (await db.execute(select(Customer).where(Customer.id == sip.customer_id))).scalar_one_or_none()
                        if not customer:
                            continue
                        ctl = controls_for(customer.jeweller_id)
                        if RATE_FEED["source"] == "offline" or not ctl["rates"] or not ctl["booking"]:
                            sip.last_status, sip.last_error = "waiting", "Waiting for live rates / booking to be on"
                            await db.commit()
                            continue
                        cfg = await _pay_cfg(customer.jeweller_id)
                        if cfg:
                            m = await _mandate_get("sip", sip.id)
                            if not (m.get("token") and m.get("status") == "active"):
                                sip.last_status, sip.last_error = "waiting", "UPI AutoPay mandate is not active"
                                sip.next_run = now_utc() + timedelta(days=1)
                                await db.commit()
                                continue
                            # One charge per run. A retry of a failed debit goes back to the regular date afterwards.
                            st = await _json_setting(f"sipretry:{sip.id}")
                            regular = datetime.fromisoformat(st["regular"]) if st.get("fails") and st.get("regular") else None
                            sip.next_run = regular if regular and regular > now_utc() else _sip_after_debit(sip)
                            sip.last_status, sip.last_error = "processing", ""
                            await db.commit()
                            try:
                                await _recurring_charge(cfg, customer, m, sip.amount, "sipr" + sip.id[:20], {"sip_id": sip.id, "what": "SIP instalment"}, f"sipr:{sip.id}")
                            except MandateNotUsable as ce:  # cancelled / paused in the UPI app and the webhook was missed
                                await _sip_mandate_lost(db, sip, m, ce.mandate_status)
                                await db.commit()
                            except Exception as ce:  # the gateway refused to even start the debit
                                detail = getattr(ce, "detail", None) or str(ce)
                                await _sip_charge_failed(db, sip, f"Auto-debit could not be started: {str(detail)[:200]}")
                                await db.commit()
                            continue
                        if not ALLOW_MOCK_PAYMENTS:
                            continue
                        _, metal, grams = await _sip_debit(db, sip, customer, method="mock")
                        await db.commit()
                    mt5_cover(metal, grams)  # only after the credit is saved
                except Exception as e:
                    logger.warning(f"SIP auto-debit failed for {sid}: {type(e).__name__}: {str(e)[:200]}")
        except Exception as e:
            logger.warning(f"SIP scheduler error: {type(e).__name__}: {str(e)[:200]}")
        try:
            await _autopay_due_schemes()
        except Exception as e:
            logger.warning(f"Scheme auto-debit pass failed: {type(e).__name__}: {str(e)[:200]}")
        try:
            await _retry_cancelling_sips()
        except Exception as e:
            logger.warning(f"SIP cancel-retry pass failed: {type(e).__name__}: {str(e)[:200]}")


# ─── Gifts ────────────────────────────────────────────────────────────────────
GIFT_THEMES = ("diwali", "birthday", "wedding", "thank_you", "congrats")


@api.post("/gifts")
async def send_gift(body: GiftCreate, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    raise HTTPException(410, "Gifting has been discontinued")
    require_live_rates()
    phone = norm_phone(body.phone)
    if len(phone) != 10:
        raise HTTPException(400, "Enter a valid 10-digit mobile number")
    if phone == customer.phone:
        raise HTTPException(400, "You can't gift gold to yourself")
    if body.theme not in GIFT_THEMES:
        raise HTTPException(400, "Invalid greeting card")

    rate, _ = gold_rate(customer.jeweller_id)
    g = r4(body.value) if body.mode == "grams" else r4(body.value / rate)
    if g < 0.001:
        raise HTTPException(400, "Minimum gift is 0.001g")
    if g > (customer.gold_grams or 0):
        raise HTTPException(400, "Insufficient vault balance")

    avg = (customer.invested / customer.gold_grams) if customer.gold_grams > 0 else 0
    customer.gold_grams = r4(customer.gold_grams - g)
    customer.invested = r2(customer.invested - avg * g)
    amount = r2(g * rate)

    # Find or create recipient
    rec_result = await db.execute(select(Customer).where(Customer.phone == phone, Customer.jeweller_id == customer.jeweller_id))
    rec = rec_result.scalar_one_or_none()
    if not rec:
        rec = Customer(
            id=str(uuid.uuid4()), jeweller_id=customer.jeweller_id, phone=phone,
            first_name=(body.recipient_name or "").strip(), last_name="",
            wallet_id=gen_wallet_id(), referral_code=gen_referral_code(),
        )
        db.add(rec)
        await db.flush()

    rec.gold_grams = r4((rec.gold_grams or 0) + g)
    rec.invested = r2((rec.invested or 0) + amount)

    gift = Gift(
        id=str(uuid.uuid4()), sender_id=customer.id, recipient_id=rec.id,
        jeweller_id=customer.jeweller_id, grams=g, rate=rate, amount=amount,
        theme=body.theme, message=body.message.strip()
    )
    db.add(gift)
    # Create transactions
    t1 = Transaction(id=str(uuid.uuid4()), invoice_no=invoice_no(), customer_id=customer.id,
                     jeweller_id=customer.jeweller_id, type="gift_sent", grams=g, rate=rate,
                     amount=amount, total=amount, method="vault_gold", note=f"Gift to {rec.first_name or phone}")
    t2 = Transaction(id=str(uuid.uuid4()), invoice_no=invoice_no(), customer_id=rec.id,
                     jeweller_id=customer.jeweller_id, type="gift_received", grams=g, rate=rate,
                     amount=amount, total=amount, method="vault_gold", extra={"margin_per_g": _margin_now("gold", customer.jeweller_id)},
                     note=f"Gift from {customer.first_name or customer.phone}")
    db.add(t1)
    db.add(t2)
    await db.commit()
    sender_name = f"{customer.first_name or ''} {customer.last_name or ''}".strip()
    return {"id": gift.id, "grams": r4(g), "amount": r2(amount), "recipient_phone": phone,
            "recipient_name": (body.recipient_name or rec.first_name or "").strip(), "sender_name": sender_name,
            "sender_phone": customer.phone, "theme": gift.theme, "message": gift.message,
            "created_at": now_iso()}


@api.post("/gifts/mark-seen")
async def gifts_mark_seen(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    await db.execute(update(Gift).where(Gift.recipient_id == customer.id, Gift.seen == False).values(seen=True))
    await db.commit()
    return {"ok": True}


@api.get("/gifts")
async def list_gifts(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    sent = await db.execute(select(Gift).where(Gift.sender_id == customer.id).order_by(desc(Gift.created_at)))
    received = await db.execute(select(Gift).where(Gift.recipient_id == customer.id).order_by(desc(Gift.created_at)))
    sent_rows, rec_rows = sent.scalars().all(), received.scalars().all()
    ids = {g.recipient_id for g in sent_rows} | {g.sender_id for g in rec_rows}
    people = {}
    if ids:
        for c in (await db.execute(select(Customer).where(Customer.id.in_(ids)))).scalars().all():
            people[c.id] = (f"{c.first_name or ''} {c.last_name or ''}".strip(), c.phone)
    me = (f"{customer.first_name or ''} {customer.last_name or ''}".strip(), customer.phone)

    def gd(g, sender, recipient):
        return {"id": g.id, "grams": r4(g.grams), "amount": r2(g.amount), "theme": g.theme,
                "message": g.message, "seen": g.seen, "created_at": g.created_at.isoformat(),
                "sender_name": sender[0], "sender_phone": sender[1],
                "recipient_name": recipient[0], "recipient_phone": recipient[1]}
    sent_list = [gd(g, me, people.get(g.recipient_id, ("", ""))) for g in sent_rows]
    rec_list = [gd(g, people.get(g.sender_id, ("", "")), me) for g in rec_rows]
    return {"sent": sent_list, "received": rec_list, "unseen": sum(1 for r in rec_list if not r.get("seen"))}


# ─── Alerts ───────────────────────────────────────────────────────────────────
@api.get("/alerts")
async def list_alerts(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Alert).where(Alert.customer_id == customer.id, Alert.status != "deleted").order_by(desc(Alert.created_at))
    )
    return [alert_dict(a) for a in result.scalars().all()]


def alert_dict(a: Alert):
    return {"id": a.id, "target": r2(a.target), "metal": a.metal, "alert_type": a.alert_type,
            "buy_amount": r2(a.buy_amount or 0), "status": a.status, "tenant": a.jeweller_id,
            "triggered_at": a.triggered_at.isoformat() if a.triggered_at else None,
            "triggered_price": a.triggered_price,
            "created_at": a.created_at.isoformat() if a.created_at else ""}


@api.post("/alerts/book")
async def create_book_alert(body: AlertCreateModel, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    body.alert_type = "book"
    return await create_alert(body, customer, db)


@api.post("/alerts/{alert_id}/trigger")
async def trigger_alert(alert_id: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    a = (await db.execute(select(Alert).where(Alert.id == alert_id, Alert.customer_id == customer.id))).scalar_one_or_none()
    if not a:
        raise HTTPException(404, "Alert not found")
    buy_now = (silver_rate if a.metal == "silver" else gold_rate)(a.jeweller_id)[0]
    if a.status == "active" and RATE_FEED["source"] != "offline" and 0 < buy_now <= a.target and await _fire_alert(db, a, buy_now):
        await db.commit()
        await db.refresh(a)
    return alert_dict(a)


async def _fire_alert(db, a: Alert, rate: float) -> bool:
    """Marks a price alert as reached and notifies the customer. False when another pass has already done it. Caller commits."""
    r = await db.execute(update(Alert).where(Alert.id == a.id, Alert.status == "active")
                         .values(status="triggered", triggered_at=now_utc(), triggered_price=rate)
                         .execution_options(synchronize_session=False))
    if not r.rowcount:
        return False
    metal = "silver" if a.metal == "silver" else "gold"
    what = (f"Open the app to buy {metal} for ₹{a.buy_amount:,.0f} at this rate." if a.alert_type == "book" and (a.buy_amount or 0) > 0
            else "Open the app to buy at this rate.")
    db.add(Notification(id=str(uuid.uuid4()), customer_id=a.customer_id, type="price_target",
                        title=f"{metal.title()} is now ₹{rate:,.2f}/g", message=f"Your target of ₹{a.target:,.2f}/g is reached. {what}"))
    return True


async def _check_price_alerts() -> int:
    """Price alerts are checked here, so they also reach customers whose app is closed."""
    if RATE_FEED["source"] != "mt5":
        return 0  # only real, moving prices: never the last rate of a feed that is down
    n, rates = 0, {}
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Alert).join(Customer, Customer.id == Alert.customer_id)
                                 .where(Alert.status == "active", Customer.status == "active"))).scalars().all()
        for a in rows:
            key = (a.jeweller_id, a.metal)
            if key not in rates:
                shown = controls_for(a.jeweller_id)["rates"]
                rates[key] = (silver_rate if a.metal == "silver" else gold_rate)(a.jeweller_id)[0] if shown else 0
            if 0 < rates[key] <= (a.target or 0) and await _fire_alert(db, a, rates[key]):
                n += 1
        if n:
            await db.commit()
    return n


async def _check_goals() -> int:
    """Tells a customer once when a savings goal is reached (the app measures it against all metal in the vault)."""
    n = 0
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Goal, Customer.gold_grams, Customer.silver_grams).join(Customer, Customer.id == Goal.customer_id)
                                 .where(Customer.status == "active", Goal.target_grams > 0,
                                        or_(Customer.gold_grams >= Goal.target_grams, Customer.silver_grams >= Goal.target_grams)))).all()
        for g, gold, silver in rows:
            metal = "silver" if g.metal == "silver" else "gold"
            held = (silver if metal == "silver" else gold) or 0
            if held >= g.target_grams and await _claim_once(db, f"goaldone:{g.id}"):
                db.add(Notification(id=str(uuid.uuid4()), customer_id=g.customer_id, type="goal", title="Goal reached",
                                    message=f"Your goal \"{g.name}\" is complete: you now hold {r4(held):g}g of {metal}. Well done!"))
                n += 1
        if n:
            await db.commit()
    return n


async def alert_worker():
    turn = 0
    while True:
        await asyncio.sleep(30)
        try:
            await _check_price_alerts()
            if turn % 4 == 0:
                await _check_goals()
        except Exception as e:
            logger.warning(f"Price alert pass failed: {type(e).__name__}: {str(e)[:200]}")
        turn += 1


@api.post("/alerts")
async def create_alert(body: AlertCreateModel, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    active = await db.execute(select(func.count()).select_from(Alert).where(Alert.customer_id == customer.id, Alert.status == "active"))
    if (active.scalar() or 0) >= 5:
        raise HTTPException(400, "You can have up to 5 active alerts")
    alert = Alert(
        id=str(uuid.uuid4()), customer_id=customer.id, jeweller_id=customer.jeweller_id,
        target=r2(body.target), metal=body.metal, alert_type=body.alert_type,
        buy_amount=r2(body.buy_amount or 0)
    )
    db.add(alert)
    await db.commit()
    await db.refresh(alert)
    return alert_dict(alert)


@api.delete("/alerts/{alert_id}")
async def delete_alert(alert_id: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Alert).where(Alert.id == alert_id, Alert.customer_id == customer.id))
    a = result.scalar_one_or_none()
    if not a:
        raise HTTPException(404, "Alert not found")
    a.status = "deleted"
    await db.commit()
    return {"ok": True}


# ─── Goals ────────────────────────────────────────────────────────────────────
@api.get("/goals")
async def list_goals(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Goal).where(Goal.customer_id == customer.id).order_by(Goal.created_at))
    return [{"id": g.id, "name": g.name, "occasion": g.occasion, "target_grams": r4(g.target_grams), "metal": g.metal or "gold",
             "months": g.months, "deadline": g.deadline.isoformat() if g.deadline else "",
             "start_grams": r4(g.start_grams), "created_at": g.created_at.isoformat()} for g in result.scalars().all()]


@api.post("/goals")
async def create_goal(body: GoalCreate, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    count = await db.execute(select(func.count()).select_from(Goal).where(Goal.customer_id == customer.id))
    if count.scalar() >= 5:
        raise HTTPException(400, "You can have up to 5 goals")
    goal = Goal(
        id=str(uuid.uuid4()), customer_id=customer.id, name=body.name.strip(),
        occasion=body.occasion, target_grams=r4(body.target_grams), months=body.months,
        deadline=now_utc() + timedelta(days=round(body.months * 30.44)),
        metal=body.metal, start_grams=r4((customer.silver_grams if body.metal == "silver" else customer.gold_grams) or 0)
    )
    db.add(goal)
    await db.commit()
    return {"id": goal.id, "name": goal.name, "target_grams": r4(goal.target_grams), "months": goal.months, "metal": goal.metal}


@api.delete("/goals/{goal_id}")
async def delete_goal(goal_id: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Goal).where(Goal.id == goal_id, Goal.customer_id == customer.id))
    g = result.scalar_one_or_none()
    if not g:
        raise HTTPException(404, "Goal not found")
    await db.delete(g)
    await db.commit()
    return {"ok": True}


# ─── Wallet ───────────────────────────────────────────────────────────────────
@api.get("/wallet")
async def wallet_info(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(WalletTransaction).where(WalletTransaction.customer_id == customer.id).order_by(desc(WalletTransaction.created_at)).limit(100)
    )
    txns = [{"id": t.id, "type": t.type, "amount": r2(t.amount), "description": t.description,
             "created_at": t.created_at.isoformat()} for t in result.scalars().all()]
    return {
        "balance": r2(customer.wallet_balance or 0),
        "referral_balance": r2(customer.referral_balance or 0),
        "transactions": txns
    }


@api.post("/wallet/deposit")
async def wallet_deposit(body: WalletDeposit, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    if not ALLOW_MOCK_PAYMENTS:  # there is no real payment behind this route: it only exists for test servers
        raise HTTPException(403, "Wallet top-up is not available")
    txn = WalletTransaction(
        id=str(uuid.uuid4()), customer_id=customer.id, type="deposit",
        amount=r2(body.amount), description="Wallet deposit via UPI"
    )
    db.add(txn)
    customer.wallet_balance = r2((customer.wallet_balance or 0) + body.amount)
    await db.commit()
    return {"ok": True, "balance": r2(customer.wallet_balance)}


@api.post("/wallet/withdraw")
async def wallet_withdraw(body: WalletWithdraw, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    if body.amount > (customer.wallet_balance or 0):
        raise HTTPException(400, "Insufficient wallet balance")
    txn = WalletTransaction(
        id=str(uuid.uuid4()), customer_id=customer.id, type="withdraw",
        amount=r2(body.amount), description="Wallet withdrawal to bank"
    )
    db.add(txn)
    customer.wallet_balance = r2((customer.wallet_balance or 0) - body.amount)
    await db.commit()
    return {"ok": True, "balance": r2(customer.wallet_balance)}


# ─── Referral ─────────────────────────────────────────────────────────────────
@api.get("/referral")
async def referral_info(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    count = await db.execute(select(func.count()).select_from(Customer).where(Customer.referred_by == customer.id))
    refs = await db.execute(
        select(Customer.first_name, Customer.last_name, Customer.created_at)
        .where(Customer.referred_by == customer.id).order_by(desc(Customer.created_at)).limit(50)
    )
    referrals = [{"name": _profile_name(r) or "New member", "joined": r[2].isoformat() if r[2] else ""} for r in refs.all()]
    return {
        "referral_code": customer.referral_code,
        "referred": bool(customer.referred_by),
        "referral_balance": r2(customer.referral_balance or 0),
        "referral_count": count.scalar(),
        "referrals": referrals,
    }


# ─── Notifications ────────────────────────────────────────────────────────────
# What the app shows as a pop-up when the customer opens it: unread, recent, and of a kind worth interrupting for.
# The app remembers the newest one it has shown, so each is shown once. Hours a notification stays pop-up-worthy:
POPUP_MAX_AGE_H = {"price_target": 12, "price_dip": 12, "price_rise": 12, "offer": 168, "message": 168}


def _popup_pick(rows, cfg: dict) -> list:
    """rows: the customer's notifications, newest first. At most 3; only the newest rate alert (an older one is stale).
    The rate alert goes first (it is the time-critical one), then messages newest first."""
    if not cfg.get("popup_enabled", True):
        return []
    now, out, rate_seen = now_utc(), [], False
    for n in rows:
        max_h = POPUP_MAX_AGE_H.get(n.type or "")
        if n.read or not max_h or not n.created_at:
            continue
        at = n.created_at if n.created_at.tzinfo else n.created_at.replace(tzinfo=timezone.utc)
        if (now - at).total_seconds() > max_h * 3600:
            continue
        if n.type in ("price_dip", "price_rise"):
            if rate_seen:
                continue
            rate_seen = True
        out.append({"id": n.id, "title": n.title, "message": n.message, "type": n.type, "created_at": at.isoformat()})
    out.sort(key=lambda x: x["type"] not in ("price_target", "price_dip", "price_rise"))  # stable: keeps newest-first within each group
    return out[:3]


@api.get("/notifications")
async def list_notifications(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Notification).where(Notification.customer_id == customer.id).order_by(desc(Notification.created_at)).limit(50)
    )
    rows = result.scalars().all()
    notifs = [{"id": n.id, "title": n.title, "message": n.message, "type": n.type,
               "read": n.read, "created_at": n.created_at.isoformat()} for n in rows]
    return {"notifications": notifs, "unread_count": sum(1 for n in notifs if not n.get("read")),
            "popup": _popup_pick(rows, await dip_cfg())}


@api.post("/notifications/mark-read")
async def mark_notifications_read(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    await db.execute(
        update(Notification).where(Notification.customer_id == customer.id, Notification.read == False).values(read=True)
    )
    await db.commit()
    return {"ok": True}


@api.delete("/notifications")
async def clear_notifications(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    await db.execute(delete(Notification).where(Notification.customer_id == customer.id))
    await db.commit()
    return {"ok": True}


@api.delete("/notifications/{nid}")
async def delete_notification(nid: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    await db.execute(delete(Notification).where(Notification.customer_id == customer.id, Notification.id == nid))
    await db.commit()
    return {"ok": True}


# ═══════════════════ JEWELLER ADMIN ═══════════════════════════════════════════
LOGIN_FAILS: dict = {}  # key -> [failure timestamps]; blocks password guessing on panel logins
LOGIN_MAX_FAILS, LOGIN_WINDOW = 5, 15 * 60


OTP_IP_HITS: dict = {}  # ip -> [(time, number) of every OTP request in the last 24 h]


def _otp_ip_ok(ip: str, phone: str) -> bool:
    """Counts DIFFERENT numbers, not requests: a shop's Wi-Fi and mobile networks put many customers behind one address.
    20 numbers in 10 minutes, 100 a day; 300 requests a day in all."""
    now = time.time()
    if len(OTP_IP_HITS) > 20000:  # forget addresses that went quiet
        for k in [k for k, v in OTP_IP_HITS.items() if not v or v[-1][0] < now - 86400]:
            OTP_IP_HITS.pop(k, None)
    hits = OTP_IP_HITS[ip] = [x for x in OTP_IP_HITS.get(ip, []) if x[0] > now - 86400]
    day = {p for _, p in hits} | {phone}
    recent = {p for t, p in hits if t > now - 600} | {phone}
    if len(hits) >= 300 or len(day) > 100 or len(recent) > 20:
        return False
    hits.append((now, phone))
    return True


_RL_HITS: dict = {}  # "bucket:key" -> [timestamps]; generic in-memory sliding-window limiter (single process)


def _rate_ok(bucket: str, key: str, limit: int, window: int) -> bool:
    """False when more than `limit` events for (bucket, key) happened in the last `window` seconds."""
    now = time.time()
    if len(_RL_HITS) > 50000:  # forget quiet keys
        for kk, v in list(_RL_HITS.items()):
            if not v or v[-1] < now - 3600:
                _RL_HITS.pop(kk, None)
    k = f"{bucket}:{key}"
    hits = [x for x in _RL_HITS.get(k, []) if x > now - window]
    if len(hits) >= limit:
        _RL_HITS[k] = hits
        return False
    hits.append(now)
    _RL_HITS[k] = hits
    return True


def _client_ip(request: Request):
    # right-most X-Forwarded-For entry is added by our ingress; earlier entries are client-controlled
    xff = [p.strip() for p in (request.headers.get("x-forwarded-for") or "").split(",") if p.strip()]
    return xff[-1] if xff else (request.client.host if request.client else "")


def _login_guard(kind: str, ident: str, ip: str):
    now = time.time()
    if len(LOGIN_FAILS) > 5000:  # drop expired keys so random usernames cannot grow memory forever
        for k in [k for k, v in LOGIN_FAILS.items() if not v or now - v[-1] >= LOGIN_WINDOW]:
            LOGIN_FAILS.pop(k, None)
    # SECURITY: 5 tries per account from one device; an account is only blocked for everyone after 30 wrong tries
    # from many devices, so a stranger can't lock the real owner out with 5 wrong passwords.
    for key, limit in ((f"{kind}:{ident}|{ip}", LOGIN_MAX_FAILS), (f"{kind}:{ident}", LOGIN_MAX_FAILS * 6), (f"{kind}-ip:{ip}", LOGIN_MAX_FAILS * 4)):
        fails = [t for t in LOGIN_FAILS.get(key, []) if now - t < LOGIN_WINDOW]
        if fails:
            LOGIN_FAILS[key] = fails
        else:
            LOGIN_FAILS.pop(key, None)
        if len(fails) >= limit:
            mins = int((LOGIN_WINDOW - (now - fails[0])) // 60) + 1
            raise HTTPException(429, f"Too many failed attempts. Try again in {mins} min")


def _login_failed(kind: str, ident: str, ip: str):
    now = time.time()
    for key in (f"{kind}:{ident}|{ip}", f"{kind}:{ident}", f"{kind}-ip:{ip}"):
        LOGIN_FAILS.setdefault(key, []).append(now)


@api.post("/jeweller/login")
async def jeweller_login(body: JewellerLogin, request: Request, db: AsyncSession = Depends(get_db)):
    email, ip = body.email.strip().lower(), _client_ip(request)
    _login_guard("jeweller", email, ip)
    result = await db.execute(select(Jeweller).where(Jeweller.email == email))
    j = result.scalar_one_or_none()
    if not j or not bcrypt.checkpw(body.password.encode(), j.password_hash.encode()):
        _login_failed("jeweller", email, ip)
        raise HTTPException(401, "Invalid email or password")
    LOGIN_FAILS.pop(f"jeweller:{email}", None); LOGIN_FAILS.pop(f"jeweller:{email}|{ip}", None)
    if j.status != "active":
        raise HTTPException(403, "Account suspended")
    # gstin too: the panel shows a "GSTIN is mandatory" warning when it is missing from this answer
    return {"access_token": make_token(j.id, "jeweller", {"pv": _pw_stamp(j.password_hash)}, days=14),
            "jeweller": jeweller_dict(j) | {"gstin": (await _json_setting(f"inv:{j.id}")).get("gstin", "")}}


@api.get("/jeweller/me")
async def jeweller_me(jeweller: Jeweller = Depends(get_current_jeweller)):
    return jeweller_dict(jeweller) | {"gstin": (await _json_setting(f"inv:{jeweller.id}")).get("gstin", "")}


@api.get("/jeweller/dashboard")
async def jeweller_dashboard(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    # Customer count
    cust_count = await db.execute(select(func.count()).select_from(Customer).where(Customer.jeweller_id == jeweller.id))
    # Total grams
    grams_result = await db.execute(
        select(func.sum(Customer.gold_grams)).where(Customer.jeweller_id == jeweller.id)
    )
    # Total revenue
    rev_result = await db.execute(
        select(func.sum(Transaction.total)).where(
            Transaction.jeweller_id == jeweller.id, Transaction.status == "completed",
            Transaction.type.in_(["buy", "sip", "buy_silver"])
        )
    )
    # Active wallets
    active_wallets = await db.execute(
        select(func.count()).select_from(Customer).where(Customer.jeweller_id == jeweller.id, Customer.gold_grams > 0)
    )
    # Pending pickups
    pending_pickups = await db.execute(
        select(func.count()).select_from(Pickup).where(Pickup.jeweller_id == jeweller.id, Pickup.status == "pending")
    )
    # Pending KYC
    pending_kyc = await db.execute(
        select(func.count()).select_from(Customer).where(Customer.jeweller_id == jeweller.id, Customer.kyc_status == "pending")
    )
    return {
        "customers": cust_count.scalar() or 0,
        "total_grams": r4(grams_result.scalar() or 0),
        "total_revenue": r2(rev_result.scalar() or 0),
        "active_wallets": active_wallets.scalar() or 0,
        "pending_pickups": pending_pickups.scalar() or 0,
        "pending_kyc": pending_kyc.scalar() or 0,
        "min_redemption_grams": jeweller.min_redemption_grams,
        "price": price_payload(jeweller.id),
    }


@api.get("/jeweller/customers")
async def jeweller_customers(search: str = "", jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    q = select(Customer).where(Customer.jeweller_id == jeweller.id)
    if search:
        q = q.where(cust_search(search))
    result = await db.execute(q.order_by(desc(Customer.created_at)).limit(500))
    return [customer_row(c) for c in result.scalars().all()]


@api.get("/jeweller/customers/lookup")
async def jeweller_lookup(wallet_id: str = "", phone: str = "",
                          jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Lookup customer by Wallet ID or phone for redemption."""
    q = select(Customer).where(Customer.jeweller_id == jeweller.id)
    if wallet_id:
        q = q.where(Customer.wallet_id == wallet_id.strip().upper())
    elif phone:
        q = q.where(Customer.phone == norm_phone(phone))
    else:
        raise HTTPException(400, "Provide wallet_id or phone")
    result = await db.execute(q)
    c = result.scalar_one_or_none()
    return {"found": bool(c), "customer": customer_row(c) if c else None}


@api.post("/jeweller/redemption/approve")
async def jeweller_approve_redemption(body: RedemptionApprove, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Jeweller verifies Wallet ID and approves redemption (deducts grams)."""
    result = await db.execute(
        select(Customer).where(Customer.wallet_id == body.wallet_id.strip().upper(), Customer.jeweller_id == jeweller.id)
    )
    customer = result.scalar_one_or_none()
    if not customer:
        raise HTTPException(404, "Customer not found with this Wallet ID")
    is_silver = body.metal == "silver"
    user_bal = (customer.silver_grams or 0) if is_silver else (customer.gold_grams or 0)
    min_g = 10.0 if is_silver else jeweller.min_redemption_grams
    if body.grams > user_bal:
        raise HTTPException(400, f"Customer has only {r4(user_bal)}g {'silver' if is_silver else 'gold'} available")
    if body.grams < min_g:
        raise HTTPException(400, f"Minimum redemption is {min_g}g")

    if is_silver:
        customer.silver_grams = r4(customer.silver_grams - body.grams)
        buy_rate, _ = silver_rate(jeweller.id)
    else:
        avg = (customer.invested / customer.gold_grams) if customer.gold_grams > 0 else 0
        customer.gold_grams = r4(customer.gold_grams - body.grams)
        customer.invested = r2(customer.invested - avg * body.grams)
        buy_rate, _ = gold_rate(jeweller.id)
    amount = r2(body.grams * buy_rate)

    txn = Transaction(
        id=str(uuid.uuid4()), invoice_no=invoice_no(), customer_id=customer.id,
        jeweller_id=jeweller.id, type="redemption", metal="silver" if is_silver else "gold",
        grams=body.grams, rate=buy_rate,
        amount=amount, total=amount, method="in_store", status="completed",
        note=f"{body.item} - Redeemed at store. {body.note}".strip(),
        extra={"item": body.item, "approved_by": jeweller.owner_name, "metal": "silver" if is_silver else "gold"}
    )
    db.add(txn)
    mname = "silver" if is_silver else "gold"
    db.add(Notification(id=str(uuid.uuid4()), customer_id=customer.id, type="vault", title=f"{body.grams:g} g {mname} redeemed at the store",
                        message=f"{jeweller.business_name} recorded a redemption of {body.grams:g} g {mname} ({body.item}) at the counter, invoice {txn.invoice_no}. "
                                "Not you? Contact the store immediately."))
    await audit(db, "jeweller", jeweller, "redeem.counter", customer.wallet_id,
                {"item": body.item, "grams": body.grams, "metal": mname, "invoice": txn.invoice_no}, jeweller.id)
    await db.commit()
    return {"ok": True, "transaction": txn_dict(txn), "customer": customer_row(customer)}


@api.get("/jeweller/transactions")
async def jeweller_transactions(type: str = "", jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    q = select(Transaction).where(Transaction.jeweller_id == jeweller.id)
    if type and type != "all":
        q = q.where(Transaction.type == type)
    result = await db.execute(q.order_by(desc(Transaction.created_at)).limit(200))
    return [txn_dict(t) for t in result.scalars().all()]


@api.get("/jeweller/pickups")
async def jeweller_pickups(status: str = "pending", jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Pickup).where(Pickup.jeweller_id == jeweller.id, Pickup.status == status).order_by(Pickup.created_at)
    )
    pickups = result.scalars().all()
    out = []
    for p in pickups:
        c_result = await db.execute(select(Customer).where(Customer.id == p.customer_id))
        c = c_result.scalar_one_or_none()
        out.append({
            "id": p.id, "item": p.item, "grams": r4(p.grams),
            "making_charges": r2(p.making_charges), "status": p.status,
            "customer_name": _cname(c),
            "wallet_id": c.wallet_id if c else "",
            "created_at": p.created_at.isoformat() if p.created_at else "",
        })
    return out


@api.post("/jeweller/pickups/{pickup_id}/collect")
async def jeweller_collect(pickup_id: str, otp: str = "",
                           jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Pickup).where(Pickup.id == pickup_id, Pickup.jeweller_id == jeweller.id, Pickup.status == "pending")
    )
    p = result.scalar_one_or_none()
    if not p:
        raise HTTPException(404, "Pending pickup not found")
    if p.locked:
        raise HTTPException(423, "Pickup locked after too many failed attempts")
    if not hmac.compare_digest(p.otp, otp):
        p.attempts += 1
        if p.attempts >= 5:
            p.locked = True
        await db.commit()
        raise HTTPException(400, f"Incorrect OTP. {5 - p.attempts} attempts left")
    p.status = "collected"
    p.collected_at = now_utc()
    p.collected_by = jeweller.owner_name
    await db.execute(update(Transaction).where(Transaction.id == p.transaction_id).values(status="completed"))
    await db.commit()
    return {"ok": True, "collected_at": p.collected_at.isoformat()}


@api.get("/jeweller/kyc-queue")
async def jeweller_kyc_queue(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Customer).where(Customer.jeweller_id == jeweller.id, Customer.kyc_status == "pending").order_by(Customer.created_at)
    )
    return [customer_row(c) for c in result.scalars().all()]


@api.post("/jeweller/kyc/{customer_id}/decide")
async def jeweller_kyc_decide(customer_id: str, approve: bool = True, note: str = "",
                              jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Customer).where(Customer.id == customer_id, Customer.jeweller_id == jeweller.id, Customer.kyc_status == "pending")
    )
    c = result.scalar_one_or_none()
    if not c:
        raise HTTPException(404, "No pending KYC for this customer")
    by = "Master (opened the shop panel)" if getattr(jeweller, "opened_by_master", False) else f"{jeweller.owner_name or jeweller.business_name} (shop)"
    _kyc_decided(c, dict(c.kyc_data or {}), approve, by, note)
    await audit(db, "jeweller", jeweller, "kyc." + c.kyc_status, _cname(c), {"by": by}, jeweller_id=c.jeweller_id)
    await db.commit()
    return customer_row(c)


@api.post("/jeweller/settings/logo")
async def jeweller_upload_logo(file: UploadFile = File(...), jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    res = await _image_upload(file, jeweller.id, db)
    jeweller.logo_url = res["url"]
    await db.commit()
    await db.refresh(jeweller)
    return {"ok": True, "logo_url": jeweller.logo_url}


@api.put("/jeweller/settings/min-redemption")
async def update_min_redemption(body: MinRedemptionUpdate, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    jeweller.min_redemption_grams = body.min_grams
    await db.commit()
    return {"ok": True, "min_redemption_grams": jeweller.min_redemption_grams}


class StoreLocatorUpdate(BaseModel):
    address: str = Field(default="", max_length=500)
    city: str = Field(default="", max_length=100)
    state: str = Field(default="", max_length=100)
    pincode: str = Field(default="", max_length=6)
    store_lat: Optional[float] = Field(default=None, ge=-90, le=90)
    store_lng: Optional[float] = Field(default=None, ge=-180, le=180)
    store_hours: str = Field(default="", max_length=120)


@api.put("/jeweller/settings/store-locator")
async def update_store_locator(body: StoreLocatorUpdate, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Shop owner sets the address / map pin / timings shown in the customer app's Store Locator."""
    if body.pincode and not re.fullmatch(r"\d{6}", body.pincode.strip()):
        raise HTTPException(400, "Pincode must be 6 digits")
    if (body.store_lat is None) != (body.store_lng is None):
        raise HTTPException(400, "Enter both latitude and longitude (or leave both empty)")
    jeweller.address, jeweller.city, jeweller.state = body.address.strip(), body.city.strip(), body.state.strip()
    jeweller.pincode = body.pincode.strip()
    jeweller.store_lat, jeweller.store_lng = body.store_lat, body.store_lng
    jeweller.store_hours = body.store_hours.strip()
    await db.commit()
    return {"ok": True, "address": jeweller.address, "city": jeweller.city, "state": jeweller.state, "pincode": jeweller.pincode,
            "store_lat": jeweller.store_lat, "store_lng": jeweller.store_lng, "store_hours": jeweller.store_hours}


# ─── Jeweller Product Catalog ────────────────────────────────────────────────
@api.get("/jeweller/products")
async def jeweller_products(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Product).where(Product.jeweller_id == jeweller.id, Product.is_active == True).order_by(desc(Product.created_at))
    )
    buy, _ = gold_rate(jeweller.id)
    return [{
        "id": p.id, "name": p.name, "category": p.category, "grams": p.grams,
        "making_charges": p.making_charges, "image_url": p.image_url, "tag": p.tag,
        "description": p.description, "is_active": p.is_active,
        "gold_value": r2(p.grams * buy), "total_price": r2(sum(product_making(p, buy)[:2])),
    } for p in result.scalars().all()]


@api.post("/jeweller/products")
async def jeweller_add_product(body: ProductCreate, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    p = Product(
        id=str(uuid.uuid4()), jeweller_id=jeweller.id, name=body.name,
        category=body.category, grams=body.grams, making_charges=body.making_charges,
        making_pct=r2(body.making_pct), purity=body.purity,
        image_url=(body.images[0] if body.images else body.image_url),
        images=[u for u in (body.images or ([body.image_url] if body.image_url else [])) if u][:5],
        tag=body.tag, description=body.description
    )
    await audit(db, "jeweller", jeweller, "product.add", body.name, {"grams": body.grams, "making_pct": body.making_pct}, jeweller.id)
    db.add(p)
    await db.commit()
    return {"id": p.id, "name": p.name}


@api.delete("/jeweller/products/{product_id}")
async def jeweller_delete_product(product_id: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Product).where(Product.id == product_id, Product.jeweller_id == jeweller.id))
    p = result.scalar_one_or_none()
    if not p:
        raise HTTPException(404, "Product not found")
    p.is_active = False
    await audit(db, "jeweller", jeweller, "product.delete", p.name, jeweller_id=jeweller.id)
    await db.commit()
    return {"ok": True}


# ═══════════════════ MASTER ADMIN ═════════════════════════════════════════════
@api.post("/master/login")
async def master_login(body: MasterAdminLogin, request: Request, db: AsyncSession = Depends(get_db)):
    ip = _client_ip(request)
    _login_guard("master", body.username, ip)
    result = await db.execute(select(MasterAdmin).where(func.lower(MasterAdmin.username) == body.username.strip().lower()))
    admin = result.scalars().first()
    if not admin or not bcrypt.checkpw(body.password.encode(), admin.password_hash.encode()):
        _login_failed("master", body.username, ip)
        raise HTTPException(401, "Invalid credentials")
    LOGIN_FAILS.pop(f"master:{body.username}", None); LOGIN_FAILS.pop(f"master:{body.username}|{ip}", None)
    sid = await _new_master_session(db)  # the desktop that was open until now closes
    return {"access_token": make_token(admin.id, "master_admin", {"pv": _pw_stamp(admin.password_hash), "sid": sid}, days=14), "admin": _admin_dict(admin, admin)}


class PasswordChange(BaseModel):
    current: str = Field(min_length=1, max_length=200)
    new: str = Field(min_length=10, max_length=200)


def _strong_password(pw: str, *avoid: str):
    if not (re.search(r"[A-Za-z]", pw) and re.search(r"\d", pw)):
        raise HTTPException(400, "Use at least 10 characters with both letters and numbers")
    low = pw.lower()
    if low in ("admin12345", "password123", "vaultra@2026") or any(a and len(a) >= 4 and a.lower() in low for a in avoid):
        raise HTTPException(400, "This password is too easy to guess. Choose a different one.")


@api.post("/master/password")
async def master_change_password(body: PasswordChange, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    if not bcrypt.checkpw(body.current.encode(), admin.password_hash.encode()):
        raise HTTPException(400, "Current password is not correct")
    _strong_password(body.new, admin.username)
    admin.password_hash = bcrypt.hashpw(body.new.encode(), bcrypt.gensalt()).decode()
    await audit(db, "master", admin, "password.change", admin.username, {})
    await db.commit()
    # old sessions (other browsers) stop working; this one continues with a fresh token
    return {"ok": True, "access_token": make_token(admin.id, "master_admin", {"pv": _pw_stamp(admin.password_hash), "sid": getattr(admin, "session_sid", "")}, days=14)}


def _admin_dict(a, me=None) -> dict:
    role = "no_customers" if _no_customers(a) else "owner"
    return {"id": a.id, "username": a.username, "name": a.name or "", "role": role, "hide_customers": role != "owner",
            "created_at": a.created_at.isoformat() if getattr(a, "created_at", None) else "", "you": bool(me is not None and me.id == a.id)}


class AdminUserIn(BaseModel):
    username: str = Field(min_length=3, max_length=60)
    name: str = Field(default="", max_length=120)
    password: str = Field(min_length=10, max_length=200)
    role: str = "no_customers"


class AdminPasswordIn(BaseModel):
    new_password: str = Field(min_length=10, max_length=200)


@api.get("/master/me")
async def master_me(admin: MasterAdmin = Depends(get_master_admin)):
    return _admin_dict(admin, admin)


@api.get("/master/admins")
async def master_admins(admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(MasterAdmin).order_by(MasterAdmin.created_at))).scalars().all()
    return [_admin_dict(a, admin) for a in rows]


@api.post("/master/admins")
async def master_admin_add(body: AdminUserIn, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    """A second Master Console login. role 'no_customers' = same console, customer details hidden."""
    user = body.username.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{2,59}", user):
        raise HTTPException(400, "User ID: 3 to 60 small letters, numbers, dot, dash or underscore")
    if body.role not in ADMIN_ROLES:
        raise HTTPException(400, "Choose what this login can see")
    if (await db.execute(select(MasterAdmin.id).where(func.lower(MasterAdmin.username) == user))).first():
        raise HTTPException(400, "This user ID is already taken")
    _strong_password(body.password, user)
    a = MasterAdmin(id=str(uuid.uuid4()), username=user, name=body.name.strip() or user, role=body.role,
                    password_hash=bcrypt.hashpw(body.password.encode(), bcrypt.gensalt()).decode())
    db.add(a)
    await audit(db, "master", admin, "admin.add", user, {"role": body.role})
    await db.commit()
    return _admin_dict(a, admin)


@api.post("/master/admins/{aid}/password")
async def master_admin_password(aid: str, body: AdminPasswordIn, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    a = (await db.execute(select(MasterAdmin).where(MasterAdmin.id == aid))).scalar_one_or_none()
    if not a:
        raise HTTPException(404, "Login not found")
    if a.id == admin.id:
        raise HTTPException(400, "Change your own password with the key button, using your current password")
    _strong_password(body.new_password, a.username)
    a.password_hash = bcrypt.hashpw(body.new_password.encode(), bcrypt.gensalt()).decode()
    LOGIN_FAILS.pop(f"master:{a.username}", None)
    await audit(db, "master", admin, "admin.password_reset", a.username, {})
    await db.commit()
    return {"ok": True}


@api.delete("/master/admins/{aid}")
async def master_admin_delete(aid: str, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    """Removing a login signs it out at once: its token stops working on the next request."""
    a = (await db.execute(select(MasterAdmin).where(MasterAdmin.id == aid))).scalar_one_or_none()
    if not a:
        raise HTTPException(404, "Login not found")
    if a.id == admin.id:
        raise HTTPException(400, "You cannot remove the login you are signed in with")
    await audit(db, "master", admin, "admin.delete", a.username, {"role": "no_customers" if _no_customers(a) else "owner"})
    await db.delete(a)
    await db.commit()
    return {"ok": True}


@api.post("/jeweller/password")
async def jeweller_change_password(body: PasswordChange, jeweller: Jeweller = Depends(get_current_jeweller),
                                   creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer), db: AsyncSession = Depends(get_db)):
    if decode_token(creds, "jeweller").get("imp"):
        raise HTTPException(403, "The shop owner must change this password from their own sign-in")
    if not bcrypt.checkpw(body.current.encode(), jeweller.password_hash.encode()):
        raise HTTPException(400, "Current password is not correct")
    _strong_password(body.new, jeweller.email.split("@")[0])
    jeweller.password_hash = bcrypt.hashpw(body.new.encode(), bcrypt.gensalt()).decode()
    await audit(db, "jeweller", jeweller, "password.change", jeweller.email, {}, jeweller.id)
    await db.commit()
    return {"ok": True, "access_token": make_token(jeweller.id, "jeweller", {"pv": _pw_stamp(jeweller.password_hash)}, days=14)}


class JewellerForgotBody(BaseModel):
    identifier: str = Field(min_length=2, max_length=200)
    channel: str = Field(default="auto", pattern="^(auto|email|phone)$")
    jeweller_id: str = Field(default="", max_length=80)


class JewellerResetBody(BaseModel):
    reset_id: str = Field(min_length=8, max_length=120)
    code: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")
    new_password: str = Field(min_length=10, max_length=200)


def _mask_email(addr: str) -> str:
    local, _, domain = addr.partition("@")
    vis = local[:2] if len(local) > 2 else local[:1]
    return f"{vis}***@{domain}"


def _mask_phone(ph: str) -> str:
    return f"******{ph[-4:]}" if len(ph) >= 4 else "******"


def _first_valid_email(*candidates: str) -> str:
    for raw in candidates:
        v = (raw or "").strip()
        if v and inv.EMAIL_RE.match(v):
            return v
    return ""


async def _find_jeweller_for_reset(db: AsyncSession, identifier: str, jeweller_id: str = "") -> Optional[Jeweller]:
    ident = identifier.strip().lower()
    digits = "".join(c for c in ident if c.isdigit())
    conds = [Jeweller.email == ident]
    if len(digits) == 10 or (len(digits) == 11 and digits.startswith("0")) or (len(digits) == 12 and digits.startswith("91")):
        conds.extend([Jeweller.phone == digits[-10:], Jeweller.phone == digits])
    j = (await db.execute(select(Jeweller).where(or_(*conds)).limit(1))).scalar_one_or_none()
    if j and jeweller_id and j.id != jeweller_id.strip():
        return None
    return j


@api.post("/jeweller/forgot-password")
async def jeweller_forgot_password(body: JewellerForgotBody, request: Request, db: AsyncSession = Depends(get_db)):
    """Send a 6-digit Shop Panel password reset OTP via Platform/Shop Email or Mobile OTP."""
    ip = _client_ip(request)
    if ip and not (_rate_ok("jreset", ip, 8, 600) and _rate_ok("jreset-day", ip, 40, 86400)):
        raise HTTPException(429, "Too many reset attempts from this device. Please try again later.")

    j = await _find_jeweller_for_reset(db, body.identifier, body.jeweller_id)
    # SECURITY: identical response for "no such account" and "suspended" so an attacker can't use this
    # endpoint to confirm which emails/phones are registered shops or learn their status.
    if not j or j.status != "active":
        raise HTTPException(404, "If a matching active shop account exists, a reset code will be sent to its "
                                 "registered email or mobile. If you don't receive one, contact Master Admin.")

    now = time.time()
    rl_key = f"jreset_rl:{j.id}"
    rl_raw = await _json_setting(rl_key)
    hits = [float(x) for x in (rl_raw.get("hits") or []) if now - float(x) < 3600]
    if hits and now - hits[-1] < 45:
        wait_s = max(1, int(45 - (now - hits[-1])))
        raise HTTPException(429, f"Please wait {wait_s} seconds before requesting another code.")
    if len(hits) >= 5:
        raise HTTPException(429, "Too many password reset requests for this shop. Try again in an hour or ask Master Admin.")

    inv_cfg = await _json_setting(f"inv:{j.id}")
    shop_mail_raw = await _json_setting(f"mail:{j.id}")
    to_email = _first_valid_email(j.email, j.support_email, inv_cfg.get("email", ""), shop_mail_raw.get("from_email", ""), shop_mail_raw.get("username", ""))
    master_mail = await _mail_cfg("master")
    shop_mail = await _mail_cfg(j.id)
    smtp_cfg = master_mail or shop_mail
    phone = norm_phone(j.phone) if len(norm_phone(j.phone or "")) == 10 else ""
    otp_prov = await _otp_provider_for(j.id) if phone else None

    if body.channel == "email":
        if not to_email:
            raise HTTPException(400, "No email address is registered for this shop. Use Mobile OTP or ask Master Admin to reset your password.")
        if not smtp_cfg:
            raise HTTPException(503, "Platform Email is not configured yet. Try Mobile OTP or ask Master Admin to set up Platform Email.")
        chosen = "email"
    elif body.channel == "phone":
        if not phone:
            raise HTTPException(400, "No 10-digit mobile number is registered for this shop.")
        if not otp_prov and not ALLOW_DEMO_OTP:
            raise HTTPException(503, "Mobile OTP service is not configured for this shop. Try Email or ask Master Admin.")
        chosen = "phone"
    else:
        if to_email and smtp_cfg:
            chosen = "email"
        elif phone and (otp_prov or ALLOW_DEMO_OTP):
            chosen = "phone"
        elif not to_email and not phone:
            raise HTTPException(400, "No email address or mobile number is on file. Ask Master Admin to reset your password.")
        else:
            raise HTTPException(503, "Neither Platform Email nor Mobile OTP is connected yet. Ask Master Admin to set up Platform Email or reset your password in Shops.")

    code = f"{secrets.randbelow(1_000_000):06d}"
    nonce = secrets.token_urlsafe(12)
    rec = {"nonce": nonce, "digest": otp_digest(code), "channel": chosen, "expires_at": int(now) + 900, "attempts": 0, "used": False, "created_at": now_iso()}

    resp = {"ok": True, "reset_id": f"{j.id}.{nonce}", "channel": chosen, "expires_in": 900}
    if chosen == "email":
        send_cfg = {**smtp_cfg, "from_name": smtp_cfg.get("from_name") or ("Vaultra Gold" if master_mail else j.business_name)}
        safe_shop = html_escape(j.business_name)
        subj = f"Shop Panel password reset code · {j.business_name}"
        txt = (f"Hello {j.owner_name},\n\nYour Vaultra Shop Panel password reset code for {j.business_name} is: {code}\n\n"
               f"It expires in 15 minutes.\nIf you did not request this reset, you can safely ignore this e-mail.")
        htm = (f"<div style='font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e6e0d2;border-radius:10px'>"
               f"<h2 style='margin:0 0 8px;color:#111318'>Reset your Shop Panel password</h2>"
               f"<p style='color:#4b5563;font-size:14px;line-height:1.5'>Enter this 6-digit verification code for <b>{safe_shop}</b>:</p>"
               f"<div style='margin:18px 0;padding:14px 18px;background:#faf7ef;border:1px solid #e2cf98;border-radius:8px;font-size:28px;font-weight:700;letter-spacing:6px;text-align:center;color:#92400e'>{code}</div>"
               f"<p style='color:#6b7280;font-size:12px'>This code expires in 15 minutes. If you didn't ask to reset your password, ignore this e-mail.</p></div>")
        try:
            await asyncio.to_thread(inv.send_mail, send_cfg, to_email, subj, txt, htm, (), ALLOW_LOCAL_SMTP)
        except inv.MailError as e:
            logger.warning("Shop password reset email failed for %s: %s", j.id, e)
            raise HTTPException(502, f"Could not send reset e-mail: {e}")
        resp["sent_via"] = "email"
        resp["target"] = _mask_email(to_email)
    else:
        if otp_prov:
            ok, err = await _otp_send(otp_prov, phone, code)
            if not ok:
                logger.warning("Shop password reset OTP failed for %s: %s", j.id, err)
                raise HTTPException(502, "Could not send SMS/WhatsApp OTP right now. Please try Email or ask Master Admin.")
            resp["sent_via"] = "whatsapp" if otp_prov["channel"] == "whatsapp" else "sms"
        else:
            resp["sent_via"] = "demo"
            resp["demo_otp"] = code
        resp["target"] = _mask_phone(phone)

    hits.append(now)
    await _setting(rl_key, json.dumps({"hits": hits}))
    await _setting(f"jreset:{j.id}", json.dumps(rec))
    return resp


@api.post("/jeweller/reset-password")
async def jeweller_reset_password(body: JewellerResetBody, request: Request, db: AsyncSession = Depends(get_db)):
    """Verify a Shop Panel password reset OTP and set a new password."""
    if not _rate_ok("jreset-verify", _client_ip(request), 20, 900):
        raise HTTPException(429, "Too many attempts. Please wait a few minutes and try again.")
    jid, sep, nonce = body.reset_id.partition(".")
    if not jid or not sep or not nonce:
        raise HTTPException(400, "Invalid reset session. Request a new code.")
    key = f"jreset:{jid}"
    rec = await _locked_json(db, key)  # SECURITY: row lock, so parallel guesses can't share one attempt count
    if (not rec or rec.get("used") or not hmac.compare_digest(str(rec.get("nonce", "")), nonce)
            or int(rec.get("expires_at") or 0) <= int(time.time()) or int(rec.get("attempts") or 0) >= 5):
        raise HTTPException(401, "Invalid or expired reset code. Request a new code.")

    if not hmac.compare_digest(str(rec.get("digest", "")), otp_digest(body.code)):
        rec["attempts"] = int(rec.get("attempts") or 0) + 1
        await _put_json(db, key, rec)
        await db.commit()
        left = max(0, 5 - rec["attempts"])
        raise HTTPException(401, f"Incorrect code. {left} attempts left")

    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop account not found")
    if j.status != "active":
        raise HTTPException(403, "This shop account is suspended. Contact Master Admin.")

    _strong_password(body.new_password, j.email.split("@")[0])
    j.password_hash = bcrypt.hashpw(body.new_password.encode(), bcrypt.gensalt()).decode()
    rec["used"] = True
    await _put_json(db, key, rec)
    LOGIN_FAILS.pop(f"jeweller:{j.email}", None)
    await audit(db, "jeweller", j, "password.reset", j.email, {"channel": rec.get("channel")}, j.id)
    await db.commit()
    return {"ok": True, "email": j.email}


@api.get("/master/dashboard")
async def master_dashboard(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    jeweller_count = await db.execute(select(func.count()).select_from(Jeweller))
    customer_count = await db.execute(select(func.count()).select_from(Customer))
    total_grams = await db.execute(select(func.sum(Customer.gold_grams)))
    total_revenue = await db.execute(
        select(func.sum(Transaction.total)).where(Transaction.status == "completed", Transaction.type.in_(["buy", "sip", "buy_silver"]))
    )
    # Current pool
    pool_result = await db.execute(
        select(PoolAccumulator).where(PoolAccumulator.status == "accumulating").order_by(desc(PoolAccumulator.created_at)).limit(1)
    )
    pool = pool_result.scalar_one_or_none()

    return {
        "jewellers": jeweller_count.scalar() or 0,
        "customers": customer_count.scalar() or 0,
        "total_grams": r4(total_grams.scalar() or 0),
        "total_revenue": r2(total_revenue.scalar() or 0),
        "pool": {
            "current_grams": r4(pool.total_grams) if pool else 0,
            "threshold": pool.threshold_grams if pool else POOL_THRESHOLD,
            "progress_pct": r2((pool.total_grams / pool.threshold_grams) * 100) if pool and pool.threshold_grams else 0,
        },
        "price": price_payload(),
    }


@api.get("/master/jewellers")
async def master_jewellers(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Jeweller).order_by(desc(Jeweller.created_at)))
    jewellers = result.scalars().all()
    inv_rows = (await db.execute(text("SELECT key, value FROM app_settings WHERE key LIKE 'inv:%'"))).all()
    gst_map = {}
    for k, v in inv_rows:
        try:
            gst_map[k[4:]] = (json.loads(v or "{}").get("gstin") or "").upper()
        except ValueError:
            pass
    out = []
    for j in jewellers:
        cust_count = await db.execute(select(func.count()).select_from(Customer).where(Customer.jeweller_id == j.id))
        grams_sum = await db.execute(select(func.sum(Customer.gold_grams)).where(Customer.jeweller_id == j.id))
        out.append(jeweller_dict(j) | {"gstin": gst_map.get(j.id, ""), "customer_count": cust_count.scalar() or 0, "total_grams": r4(grams_sum.scalar() or 0)})
    return out


@api.post("/master/jewellers")
async def master_onboard_jeweller(body: JewellerOnboard, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    body.phone = clean_phone10(body.phone, "Phone")
    body.email = clean_email(body.email, required=True, label="Login email")
    if len((body.password or "").strip()) < 6:
        raise HTTPException(400, "Password must be at least 6 characters")
    if body.pincode and not re.fullmatch(r"\d{6}", body.pincode.strip()):
        raise HTTPException(400, "Pincode must be 6 digits")
    gstin = (body.gstin or "").strip().upper()
    if not inv.GSTIN_RE.match(gstin) or not inv.gst_state(gstin):
        raise HTTPException(400, "GSTIN is mandatory: enter the shop's 15-character GSTIN, e.g. 24ABCDE1234F1Z5")
    # Check uniqueness
    existing = await db.execute(select(Jeweller).where(or_(Jeweller.email == body.email.lower(), Jeweller.phone == norm_phone(body.phone))))
    if existing.scalar_one_or_none():
        raise HTTPException(400, "Jeweller with this email or phone already exists")

    j = Jeweller(
        id=str(uuid.uuid4()), business_name=body.business_name.strip(),
        owner_name=body.owner_name.strip(), phone=norm_phone(body.phone),
        email=body.email.strip().lower(),
        password_hash=bcrypt.hashpw(body.password.encode(), bcrypt.gensalt()).decode(),
        pan=body.pan, aadhaar=_mask_aadhaar(body.aadhaar), address=body.address,
        city=body.city, state=body.state, pincode=body.pincode,
        logo_url=body.logo_url, primary_color=body.primary_color,
        secondary_color=body.secondary_color, domain=normalize_domain(body.domain),
        admin_domain=normalize_domain(body.admin_domain),
        min_redemption_grams=body.min_redemption_grams,
    )
    db.add(j)
    # GSTIN goes straight into the shop's invoice details (shown on every tax invoice)
    await _setting(f"inv:{j.id}", json.dumps({"gstin": gstin, "state": inv.gst_state(gstin), "pan": gstin[2:12]}))

    # Add default products for the jeweller
    default_products = [
        ("Heritage 24K Necklace", "necklaces", 12.5, 4850, "Trending"),
        ("Minimalist Gold Bangle", "bangles", 8.2, 2650, "Bestseller"),
        ("Classic Solitaire Ring", "rings", 3.4, 1150, "New"),
        ("Rope Twist Chain", "chains", 6.8, 1980, "Trending"),
        ("Royal Kada", "kadas", 15.0, 5200, "Premium"),
        ("Lakshmi Pendant Set", "pendant-sets", 9.6, 3400, "Festive"),
        ("Gold Dial Watch", "watches", 18.0, 7900, "Luxury"),
        ("Tanmaniya Mangalsutra", "necklaces", 7.1, 2300, "Classic"),
    ]
    for name, cat, grams, mc, tag in default_products:
        db.add(Product(
            id=str(uuid.uuid4()), jeweller_id=j.id, name=name,
            category=cat, grams=grams, making_charges=mc, tag=tag,
            description=f"Exquisite {name} in hallmarked gold. Weight: {grams}g. BIS Hallmarked."
        ))

    await audit(db, "master", admin, "shop.onboard", j.business_name, {"email": j.email, "city": j.city, "gstin": gstin}, j.id)
    await db.commit()
    cache_margins(j)
    await _ensure_web_address(db, j)  # every new shop gets its web app right away
    return jeweller_dict(j) | {"gstin": gstin, "web_app_url": await _web_app_url(j)}


class MasterJewellerEdit(BaseModel):
    business_name: Optional[str] = None
    owner_name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    address: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    pincode: Optional[str] = None
    gstin: Optional[str] = None
    primary_color: Optional[str] = None
    min_redemption_grams: Optional[float] = None
    domain: Optional[str] = None
    admin_domain: Optional[str] = None


@api.put("/master/jewellers/{jeweller_id}")
async def master_edit_jeweller(jeweller_id: str, body: MasterJewellerEdit,
                               admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jeweller_id))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Jeweller not found")
    changes = {}
    if body.business_name is not None:
        v = body.business_name.strip()
        if not v:
            raise HTTPException(400, "Business name cannot be empty")
        if v != j.business_name:
            j.business_name = v
            changes["business_name"] = v
    if body.owner_name is not None:
        v = body.owner_name.strip()
        if not v:
            raise HTTPException(400, "Owner name cannot be empty")
        if v != j.owner_name:
            j.owner_name = v
            changes["owner_name"] = v
    if body.phone is not None:
        p = norm_phone(clean_phone10(body.phone, "Phone"))
        dup = (await db.execute(select(Jeweller.id).where(Jeweller.phone == p, Jeweller.id != j.id))).scalar_one_or_none()
        if dup:
            raise HTTPException(400, "Another shop already uses this phone number")
        if p != j.phone:
            _owner_needed(admin, "change a shop's phone number")
            j.phone = p
            changes["phone"] = p
    if body.email is not None:
        em = clean_email(body.email, required=True, label="Login email").strip().lower()
        dup = (await db.execute(select(Jeweller.id).where(func.lower(Jeweller.email) == em, Jeweller.id != j.id))).scalar_one_or_none()
        if dup:
            raise HTTPException(400, "Another shop already uses this login email")
        if em != (j.email or "").lower():
            _owner_needed(admin, "change a shop's login email")
            j.email = em
            changes["email"] = em
    if body.pincode is not None:
        pin = body.pincode.strip()
        if pin and not re.fullmatch(r"\d{6}", pin):
            raise HTTPException(400, "Pincode must be 6 digits")
        j.pincode = pin
        changes["pincode"] = pin
    for fld in ("address", "city", "state", "primary_color"):
        val = getattr(body, fld)
        if val is not None:
            v = val.strip()
            if v != (getattr(j, fld) or ""):
                setattr(j, fld, v)
                changes[fld] = v
    if body.min_redemption_grams is not None:
        mg = float(body.min_redemption_grams)
        if mg <= 0:
            raise HTTPException(400, "Minimum redemption grams must be greater than 0")
        j.min_redemption_grams = mg
        changes["min_redemption_grams"] = mg
    if body.domain is not None:
        nd = normalize_domain(body.domain)
        if nd:
            dup = (await db.execute(select(Jeweller.id).where(or_(Jeweller.domain == nd, Jeweller.admin_domain == nd), Jeweller.id != j.id))).scalar_one_or_none()
            if dup:
                raise HTTPException(400, f"Domain '{nd}' is already used by another shop")
        if nd != (j.domain or ""):
            j.domain = nd
            changes["domain"] = nd
    if body.admin_domain is not None:
        ad = normalize_domain(body.admin_domain)
        if ad:
            dup = (await db.execute(select(Jeweller.id).where(or_(Jeweller.domain == ad, Jeweller.admin_domain == ad), Jeweller.id != j.id))).scalar_one_or_none()
            if dup:
                raise HTTPException(400, f"Admin domain '{ad}' is already used by another shop")
        if ad != (j.admin_domain or ""):
            j.admin_domain = ad
            changes["admin_domain"] = ad
    cur_inv = await _json_setting(f"inv:{j.id}")
    gstin_out = (cur_inv.get("gstin") or "").upper()
    if body.gstin is not None:
        g = body.gstin.strip().upper()
        if g:
            if not inv.GSTIN_RE.match(g) or not inv.gst_state(g):
                raise HTTPException(400, "Invalid GSTIN format (15 characters, e.g. 24ABCDE1234F1Z5)")
            cur_inv.update({"gstin": g, "state": inv.gst_state(g), "pan": g[2:12]})
            await _setting(f"inv:{j.id}", json.dumps(cur_inv))
            if g != gstin_out:
                changes["gstin"] = g
            gstin_out = g
    await audit(db, "master", admin, "shop.edit", j.business_name, changes or {"updated": True}, j.id)
    await db.commit()
    cache_margins(j)
    return jeweller_dict(j) | {"gstin": gstin_out}


@api.post("/master/jewellers/{jeweller_id}/toggle")
async def master_toggle_jeweller(jeweller_id: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Jeweller).where(Jeweller.id == jeweller_id))
    j = result.scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Jeweller not found")
    j.status = "suspended" if j.status == "active" else "active"
    await audit(db, "master", admin, "shop.status", j.business_name, {"status": j.status}, j.id)
    await db.commit()
    return {"id": j.id, "status": j.status}


async def _delete_customers(db, where_sql: str, params: dict):
    """Removes customers matched by where_sql and every row that belongs to them."""
    ids = [r[0] for r in (await db.execute(text(f"SELECT id FROM customers WHERE {where_sql}"), params)).all()]
    if not ids:
        return 0
    p = {"ids": ids}
    for stmt in (
        "DELETE FROM kyc_checks WHERE customer_id = ANY(:ids)",
        "DELETE FROM pool_contributions WHERE customer_id = ANY(:ids) OR transaction_id IN (SELECT id FROM transactions WHERE customer_id = ANY(:ids))",
        "DELETE FROM pickups WHERE customer_id = ANY(:ids) OR transaction_id IN (SELECT id FROM transactions WHERE customer_id = ANY(:ids))",
        "DELETE FROM redeem_passes WHERE customer_id = ANY(:ids) OR transaction_id IN (SELECT id FROM transactions WHERE customer_id = ANY(:ids))",
        "DELETE FROM notifications WHERE customer_id = ANY(:ids)",
        "DELETE FROM push_devices WHERE customer_id = ANY(:ids)",
        "DELETE FROM wallet_transactions WHERE customer_id = ANY(:ids)",
        "DELETE FROM gifts WHERE sender_id = ANY(:ids) OR recipient_id = ANY(:ids)",
        "DELETE FROM goals WHERE customer_id = ANY(:ids)",
        "DELETE FROM alerts WHERE customer_id = ANY(:ids)",
        "DELETE FROM sips WHERE customer_id = ANY(:ids)",
        "DELETE FROM orders WHERE customer_id = ANY(:ids)",
        "DELETE FROM transactions WHERE customer_id = ANY(:ids)",
        "UPDATE customers SET referred_by = NULL WHERE referred_by = ANY(:ids)",
        "DELETE FROM uploads WHERE owner = ANY(SELECT 'kyc:' || x FROM unnest(CAST(:ids AS varchar[])) AS x)",
        "DELETE FROM customers WHERE id = ANY(:ids)",
    ):
        await db.execute(text(stmt), p)
    return len(ids)


class ShopDelete(BaseModel):
    confirm_name: str


@api.post("/master/jewellers/{jeweller_id}/delete")
async def master_delete_jeweller(jeweller_id: str, body: ShopDelete, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    """Permanently deletes a shop with its customers, orders, products, banners and settings."""
    _owner_needed(admin, "delete a shop")
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jeweller_id))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    if body.confirm_name.strip().lower() != (j.business_name or "").strip().lower():
        raise HTTPException(400, "Type the exact shop name to confirm deletion")
    n_cust = await _delete_customers(db, "jeweller_id = :jid", {"jid": jeweller_id})
    p = {"jid": jeweller_id}
    for stmt in (
        "DELETE FROM kyc_checks WHERE jeweller_id = :jid", "DELETE FROM pool_contributions WHERE jeweller_id = :jid",
        "DELETE FROM pickups WHERE jeweller_id = :jid", "DELETE FROM redeem_passes WHERE jeweller_id = :jid", "DELETE FROM gifts WHERE jeweller_id = :jid",
        "DELETE FROM alerts WHERE jeweller_id = :jid", "DELETE FROM sips WHERE jeweller_id = :jid",
        "DELETE FROM orders WHERE jeweller_id = :jid", "DELETE FROM transactions WHERE jeweller_id = :jid",
        "DELETE FROM quotes WHERE jeweller_id = :jid", "DELETE FROM otp_challenges WHERE jeweller_id = :jid",
        "DELETE FROM products WHERE jeweller_id = :jid", "DELETE FROM banners WHERE jeweller_id = :jid",
        "DELETE FROM faqs WHERE jeweller_id = :jid", "DELETE FROM shop_payments WHERE jeweller_id = :jid",
        "DELETE FROM announcements WHERE jeweller_id = :jid", "DELETE FROM push_devices WHERE jeweller_id = :jid",
        "DELETE FROM app_settings WHERE key LIKE '%' || :jid || '%'",
        "DELETE FROM jewellers WHERE id = :jid",
    ):
        await db.execute(text(stmt), p)
    CONTROLS["shops"].pop(jeweller_id, None)
    await audit(db, "master", admin, "shop.delete", j.business_name, {"customers": n_cust}, None)
    await db.commit()
    return {"ok": True, "deleted": j.business_name, "customers_deleted": n_cust}


async def _reset_mpin(db, c, by: str):
    c.mpin_reset_at = now_utc()
    c.mpin_hash, c.mpin_set_at, c.mpin_fails, c.mpin_locked_until = None, None, 0, None
    await db.execute(update(RedeemPass).where(RedeemPass.customer_id == c.id, RedeemPass.status == "active").values(status="cancelled"))
    db.add(Notification(id=str(uuid.uuid4()), customer_id=c.id, type="security", title="Set a new MPIN",
                        message=f"{by} has reset your app MPIN. Please set a new 4-digit MPIN the next time you open the app."))
    await db.commit()
    return {"ok": True, "mpin_reset_at": c.mpin_reset_at.isoformat()}


@api.post("/jeweller/customers/{cid}/reset-mpin")
async def jeweller_reset_mpin(cid: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    c = (await db.execute(select(Customer).where(Customer.id == cid, Customer.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not c:
        raise HTTPException(404, "Customer not found")
    return await _reset_mpin(db, c, jeweller.business_name or "Your jeweller")


@api.post("/master/customers/{cid}/reset-mpin")
async def master_reset_mpin(cid: str, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    c = (await db.execute(select(Customer).where(Customer.id == cid))).scalar_one_or_none()
    if not c:
        raise HTTPException(404, "Customer not found")
    return await _reset_mpin(db, c, "Support")


@api.post("/master/jewellers/{jeweller_id}/impersonate-token")
async def master_jeweller_impersonate(jeweller_id: str, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Jeweller).where(Jeweller.id == jeweller_id))
    j = result.scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Jeweller not found")
    if j.status != "active":
        raise HTTPException(400, "This shop is suspended. Activate it first to open its panel.")
    n = now_utc()
    tok = jwt.encode({"sub": j.id, "role": "jeweller", "imp": admin.id, "msid": getattr(admin, "session_sid", ""), "iat": n, "exp": n + timedelta(hours=4)}, JWT_SECRET, algorithm="HS256")
    await audit(db, "master", admin, "shop.open_panel", j.business_name, {}, j.id)
    await db.commit()
    return {
        "ok": True,
        "jeweller_id": j.id,
        "business_name": j.business_name,
        "email": j.email,
        "admin_url": f"/api/admin/jeweller/s/{j.id}#t={tok}",
    }


class MasterShopPasswordBody(BaseModel):
    new_password: str = Field(min_length=10, max_length=200)


@api.post("/master/jewellers/{jeweller_id}/password")
async def master_jeweller_password(jeweller_id: str, body: MasterShopPasswordBody,
                                   admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    """Master Console emergency reset for any shop owner's password."""
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jeweller_id))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Jeweller not found")
    _strong_password(body.new_password, j.email.split("@")[0])
    j.password_hash = bcrypt.hashpw(body.new_password.encode(), bcrypt.gensalt()).decode()
    LOGIN_FAILS.pop(f"jeweller:{j.email}", None)
    await audit(db, "master", admin, "shop.password_reset", j.business_name, {"email": j.email}, j.id)
    await db.commit()
    return {"ok": True, "business_name": j.business_name, "email": j.email}


@api.get("/master/pool")
async def master_pool(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    pools = await db.execute(select(PoolAccumulator).order_by(desc(PoolAccumulator.created_at)).limit(10))
    return [{"id": p.id, "total_grams": r4(p.total_grams), "threshold": p.threshold_grams,
             "status": p.status, "triggered_at": p.triggered_at.isoformat() if p.triggered_at else None,
             "created_at": p.created_at.isoformat()} for p in pools.scalars().all()]


@api.get("/master/bifurcation-invoices")
async def master_invoices(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    invs = (await db.execute(select(BifurcationInvoice).order_by(desc(BifurcationInvoice.created_at)).limit(100))).scalars().all()
    pool_ids = [i.pool_id for i in invs if i.pool_id]
    # Backfill metal & amount for historical invoices that were generated before those fields were stored in details JSON
    by_txn_id = {}
    by_pool_key = {}
    if pool_ids:
        rows = (await db.execute(
            select(PoolContribution, Transaction)
            .outerjoin(Transaction, Transaction.id == PoolContribution.transaction_id)
            .where(PoolContribution.pool_id.in_(pool_ids))
            .order_by(PoolContribution.created_at)
        )).all()
        for pc, t in rows:
            info = {
                "transaction_id": pc.transaction_id,
                "metal": _txn_metal(t) if t else "gold",
                "amount": r2(t.total) if t else 0.0,
                "rate": r2(t.rate) if t else 0.0,
            }
            if pc.transaction_id:
                by_txn_id[pc.transaction_id] = info
            key = (pc.pool_id, pc.jeweller_id, pc.customer_id, round(float(pc.grams or 0), 4))
            by_pool_key.setdefault(key, []).append(info)
    out = []
    for i in invs:
        raw_det = i.details if isinstance(i.details, list) else (i.details or {}).get("contributions", [])
        used = {}
        enriched = []
        total_amt = 0.0
        metals = set()
        for d in raw_det:
            item = dict(d or {})
            info = by_txn_id.get(item.get("transaction_id")) if item.get("transaction_id") else None
            if not info:
                key = (i.pool_id, item.get("jeweller_id"), item.get("customer_id"), round(float(item.get("grams") or 0), 4))
                idx = used.get(key, 0)
                cands = by_pool_key.get(key) or []
                if idx < len(cands):
                    info = cands[idx]
                    used[key] = idx + 1
            if info:
                if not item.get("metal"):
                    item["metal"] = info["metal"]
                if not item.get("amount"):
                    item["amount"] = info["amount"]
                if not item.get("rate"):
                    item["rate"] = info["rate"]
                if not item.get("transaction_id") and info.get("transaction_id"):
                    item["transaction_id"] = info["transaction_id"]
            item["metal"] = "silver" if str(item.get("metal", "")).lower() == "silver" else "gold"
            item["amount"] = r2(float(item.get("amount") or 0))
            total_amt += item["amount"]
            metals.add(item["metal"])
            enriched.append(item)
        out.append({
            "id": i.id, "pool_id": i.pool_id, "total_grams": r4(i.total_grams),
            "total_amount": r2(total_amt), "metals": sorted(metals) or ["gold"],
            "details": enriched, "status": i.status,
            "created_at": i.created_at.isoformat() if i.created_at else "",
        })
    return _shield(admin, out)


@api.get("/master/transactions")
async def master_transactions(jeweller_id: str = "", type: str = "", metal: str = "", status: str = "",
                              search: str = "", start: str = "", end: str = "", limit: int = 500,
                              admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    lim = max(1, min(int(limit or 500), 1000))
    q = select(Transaction, Customer).outerjoin(Customer, Customer.id == Transaction.customer_id)
    if jeweller_id:
        q = q.where(Transaction.jeweller_id == jeweller_id)
    if type and type != "all":
        q = q.where(Transaction.type == type)
    if metal and metal != "all":
        if metal == "silver":
            q = q.where(or_(Transaction.metal == "silver", Transaction.type == "buy_silver"))
        elif metal == "gold":
            q = q.where(and_(or_(Transaction.metal.is_(None), Transaction.metal != "silver"), Transaction.type != "buy_silver"))
    if status and status != "all":
        q = q.where(Transaction.status == status)
    if start:
        try:
            s_dt = datetime.fromisoformat(start).replace(tzinfo=timezone.utc) if "T" not in start else datetime.fromisoformat(start)
            q = q.where(Transaction.created_at >= s_dt)
        except ValueError:
            pass
    if end:
        try:
            e_dt = (datetime.fromisoformat(end).replace(tzinfo=timezone.utc) + timedelta(days=1)) if "T" not in end else datetime.fromisoformat(end)
            q = q.where(Transaction.created_at < e_dt)
        except ValueError:
            pass
    if search and search.strip():
        pat = f"%{search.strip()}%"
        # a login with customers hidden may search by invoice number only (a name/phone search would reveal who exists)
        q = q.where(Transaction.invoice_no.ilike(pat) if _no_customers(admin) else or_(
            Transaction.invoice_no.ilike(pat),
            Customer.first_name.ilike(pat),
            Customer.last_name.ilike(pat),
            Customer.phone.ilike(pat),
            Transaction.note.ilike(pat),
        ))
    result = await db.execute(q.order_by(desc(Transaction.created_at)).limit(lim))
    out = []
    for t, c in result.all():
        d = txn_dict(t)
        d["customer_name"] = _cname(c)
        d["customer_phone"] = (c.phone or "") if c else ""
        out.append(d)
    return _shield(admin, out)


@api.get("/master/customers")
async def master_customers(jeweller_id: str = "", search: str = "",
                           admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    q = select(Customer)
    if jeweller_id:
        q = q.where(Customer.jeweller_id == jeweller_id)
    if search:
        q = q.where(cust_search(search))
    result = await db.execute(q.order_by(desc(Customer.created_at)).limit(500))
    return [customer_row(c) for c in result.scalars().all()]


@api.put("/master/pool/threshold")
async def master_update_threshold(body: PoolThresholdUpdate, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(PoolAccumulator).where(PoolAccumulator.status == "accumulating").order_by(desc(PoolAccumulator.created_at)).limit(1)
    )
    pool = result.scalar_one_or_none()
    if pool:
        pool.threshold_grams = body.threshold
    await db.commit()
    return {"ok": True, "threshold": body.threshold}


@api.get("/master/rate")
async def master_rate(admin: MasterAdmin = Depends(get_master_admin)):
    return price_payload() | {"feed": rate_feed_status()}


def rate_feed_status():
    last = RATE_FEED["last_live_at"]
    return {
        "source": RATE_FEED["source"], "stream": FEED_STREAM["on"], "price_side": RATE_SIDE["v"], "configured": bool(MT5_RATES_URL or METAAPI_TOKEN),
        "metaapi_state": META["state"], "metaapi_connection": META["connection"],
        "provider": "mt5_script" if MT5_RATES_URL else ("metaapi" if METAAPI_TOKEN else "none"),
        "last_live_at": last.isoformat() if last else None, "error": RATE_FEED["error"],
        "frozen": RATE_MOVE["frozen"], "last_move_at": RATE_MOVE["at"].isoformat() if RATE_MOVE["at"] else None,
        "contract_roll": ROLL["last"], "contract_auto": bool(contract_family(MT5_GOLD_SYMBOL) or contract_family(MT5_SILVER_SYMBOL)),
        "gold_symbol": MT5_GOLD_SYMBOL, "silver_symbol": MT5_SILVER_SYMBOL,
        "gold_unit_grams": MT5_GOLD_UNIT_GRAMS, "silver_unit_grams": MT5_SILVER_UNIT_GRAMS,
    }


# ═══════════════════ CUSTOM DOMAINS ═══════════════════════════════════════════
DOMAIN_RE = re.compile(r"^(?=.{4,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")


def normalize_domain(raw: str) -> str:
    d = (raw or "").strip().lower()
    d = re.sub(r"^[a-z]+://", "", d).split("/")[0].split("?")[0].split(":")[0].rstrip(".")
    if d and not DOMAIN_RE.match(d):
        raise HTTPException(400, f"'{raw}' is not a valid domain (example: gold.sharmajewellers.in)")
    return d


def request_host(request: Request) -> str:
    h = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
    return h.split(",")[0].strip().split(":")[0].lower()


class DomainUpdate(BaseModel):
    domain: str = ""
    admin_domain: str = ""


class MarginUpdate(BaseModel):
    gold_buy_markup_pct: float = Field(ge=0, le=50)
    gold_sell_discount_pct: float = Field(ge=0, le=50)
    silver_buy_markup_pct: float = Field(ge=0, le=50)
    silver_sell_discount_pct: float = Field(ge=0, le=50)


@api.get("/tenant/resolve")
async def tenant_resolve(request: Request, host: str = "", db: AsyncSession = Depends(get_db)):
    h = (host or request_host(request)).strip().lower().split(":")[0]
    if not h:
        raise HTTPException(404, "No tenant for this domain")
    result = await db.execute(select(Jeweller).where(
        Jeweller.status == "active", or_(Jeweller.domain == h, Jeweller.admin_domain == h)))
    j = result.scalars().first()
    if not j:
        raise HTTPException(404, "No tenant for this domain")
    return {
        "kind": "admin" if j.admin_domain == h else "app",
        "jeweller": {
            "id": j.id, "business_name": j.business_name, "logo_url": j.logo_url,
            "primary_color": j.primary_color, "secondary_color": j.secondary_color,
            "min_redemption_grams": j.min_redemption_grams,
        },
    }


async def _apply_jeweller_domains(db: AsyncSession, j: Jeweller, domain: str, admin_domain: str):
    """Normalize, validate, check uniqueness across shops, and apply app + admin domains."""
    app_d, admin_d = normalize_domain(domain), normalize_domain(admin_domain)
    if app_d and app_d == admin_d:
        raise HTTPException(400, "App domain and admin domain must be different")
    for d in filter(None, (app_d, admin_d)):
        clash = await db.execute(select(Jeweller.business_name).where(
            Jeweller.id != j.id, or_(Jeweller.domain == d, Jeweller.admin_domain == d)))
        name = clash.scalars().first()
        if name:
            raise HTTPException(409, f"{d} is already used by {name}")
    j.domain, j.admin_domain = app_d, admin_d


def _check_tls_cert(host: str) -> bool:
    """Return True if port 443 on `host` presents a trusted certificate matching `host`."""
    try:
        ctx = ssl.create_default_context()
        with socket.create_connection((host, 443), timeout=2.5) as sock:
            with ctx.wrap_socket(sock, server_hostname=host):
                return True
    except Exception:
        return False


def _clean_store_url(raw: str, label: str = "Store URL") -> str:
    v = (raw or "").strip()
    if not v:
        return ""
    if not v.startswith("https://") or len(v) > 400 or any(c.isspace() for c in v):
        raise HTTPException(400, f"{label} must start with https:// and contain no spaces")
    return v


def _shop_app_links(j: Jeweller, host: str, base: str = "", links: Optional[dict] = None) -> dict:
    """Build per-shop public App Showcase, Play Store, App Store, and Shop Panel URLs."""
    links = links or {}
    saved_play = (links.get("play_store_url") or "").strip()
    saved_ios = (links.get("app_store_url") or "").strip()
    play_url = saved_play or (f"https://play.google.com/store/apps/details?id={j.bundle_id}" if (j.app_status == "live" and j.bundle_id) else "")
    shop_origin = f"https://{j.domain}" if j.domain else (f"https://{j.admin_domain}" if j.admin_domain else (base or (f"https://{host}" if host else "")).rstrip("/"))
    app_page_url = f"{shop_origin}/api/app/{j.id}" if shop_origin else f"/api/app/{j.id}"
    app_link = play_url or (f"https://{j.domain}" if j.domain else app_page_url)
    admin_link = f"https://{j.admin_domain}" if j.admin_domain else (f"https://{host}/api/admin/jeweller" if host else "/api/admin/jeweller")
    return {
        "play_store_url": play_url,
        "saved_play_store_url": saved_play,
        "app_store_url": saved_ios,
        "app_page_url": app_page_url,
        "app_link": app_link,
        "admin_link": admin_link,
    }


@api.put("/master/jewellers/{jeweller_id}/domains")
async def master_set_domains(jeweller_id: str, body: DomainUpdate, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jeweller_id))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Jeweller not found")
    await _apply_jeweller_domains(db, j, body.domain, body.admin_domain)
    await db.commit()
    await _ensure_web_address(db, j)
    return jeweller_dict(j)


async def _resolve_ips(host: str):
    try:
        infos = await asyncio.get_event_loop().getaddrinfo(host, 443, proto=6)
        return sorted({i[4][0] for i in infos})
    except Exception:
        return []


@api.get("/master/jewellers/{jeweller_id}/domain-check")
async def master_domain_check(jeweller_id: str, request: Request, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jeweller_id))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Jeweller not found")
    target = (os.environ.get("PUBLIC_BASE_URL") or "").strip().replace("https://", "").replace("http://", "").split("/")[0] or request_host(request)
    target_ips = await _server_ips(target)
    out = []
    for kind, d in (("app", j.domain), ("admin", j.admin_domain)):
        if not d:
            continue
        ips = await _resolve_ips(d)
        points_here = bool(ips) and bool(set(ips) & set(target_ips))
        ssl_ready = await asyncio.to_thread(_check_tls_cert, d) if points_here else False
        out.append({"kind": kind, "domain": d, "resolves_to": ips,
                    "points_here": points_here, "ssl_ready": ssl_ready})
    return {"cname_target": target, "target_ips": target_ips, "domains": out}


# ═══════════════════ WEB APP (browser version of the customer app, one per shop) ═════════════════════════════
# On for every shop from the moment it is created. Its address is the shop's "customer app domain"; a shop without one is
# given <shop name>.<our domain> as soon as that name reaches this server (one wildcard DNS record covers all shops). The
# HTTPS certificate follows within minutes, from the same job that serves every custom domain (vaultra-ssl-sync).
async def _server_ips(host: str = "") -> list:
    ips = await _resolve_ips(host) if host else []
    own = (os.environ.get("SERVER_PUBLIC_IP") or "").strip()
    return ips or ([own] if own else [])


async def _points_here(host: str) -> bool:
    base = (os.environ.get("PUBLIC_BASE_URL") or "").strip()
    here = await _server_ips(re.sub(r"^[a-z]+://", "", base).split("/")[0].split(":")[0])
    return bool(set(here) & set(await _resolve_ips(host)))


async def _web_app_on(jid: str) -> bool:
    return (await _json_setting(f"webapp:{jid}")).get("enabled", True) is not False


async def _web_app_url(j: Jeweller) -> str:
    return f"https://{j.domain}" if j.domain and j.status == "active" and wa.ready() and await _web_app_on(j.id) else ""


async def _ensure_web_address(db: AsyncSession, j: Jeweller) -> bool:
    """Give a shop without a customer app domain its automatic one. Never raises: a shop must not fail to save for this."""
    try:
        root = wa.root_domain(os.environ.get("PUBLIC_BASE_URL") or "")
        if j.domain or j.status != "active" or not root or not wa.ready() or not await _web_app_on(j.id):
            return False
        for host in wa.address_candidates(j.business_name, root):
            if (await db.execute(select(Jeweller.id).where(or_(Jeweller.domain == host, Jeweller.admin_domain == host)))).first():
                continue
            if not await _points_here(host):
                return False  # the wildcard DNS record is not there yet; web_address_keeper tries again
            j.domain = host
            await db.commit()
            logger.info("Web app address for %s: %s", j.business_name, host)
            return True
    except Exception as e:
        logger.warning("Web app address failed: %s: %s", type(e).__name__, str(e)[:200])
        await db.rollback()
        await db.refresh(j)  # a rollback empties the loaded shop, and the caller still answers with it
    return False


async def web_address_keeper():
    """Shops created while the DNS record was missing (or whose domain was cleared) get their address here."""
    await asyncio.sleep(20)
    while True:
        try:
            async with AsyncSessionLocal() as db:
                waiting = (await db.execute(select(Jeweller).where(
                    Jeweller.status == "active", or_(Jeweller.domain == "", Jeweller.domain.is_(None))))).scalars().all()
                for j in waiting:
                    await _ensure_web_address(db, j)
        except Exception as e:
            logger.warning("Web app address check failed: %s: %s", type(e).__name__, str(e)[:200])
        await asyncio.sleep(300)


_WEB_CFG: dict = {}


async def _web_config(db: AsyncSession, j: Jeweller, base: str) -> dict:
    """What the shop's phone build has in tenant.config.json. Kept for a minute: reading the logo's colours is slow."""
    key = (j.id, base)
    hit = _WEB_CFG.get(key)
    if hit and time.monotonic() - hit[0] < 60:
        return hit[1]
    logo = await _file_bytes(j.logo_url, db) if j.logo_url else None
    splash = await _file_bytes(j.splash_url, db) if j.splash_url else None
    cfg = await run_in_threadpool(wl.tenant_config, j, base, logo, splash)
    links = _shop_app_links(j, "", base, await _json_setting(f"store_links:{j.id}"))
    cfg = {k: v for k, v in cfg.items() if k not in ("store", "versionCode", "buildNumber")} | {
        "push": False, "pushIos": False, "web": {"appStoreUrl": links["app_store_url"], "playStoreUrl": links["play_store_url"]}}
    if len(_WEB_CFG) > 200:
        _WEB_CFG.clear()
    _WEB_CFG[key] = (time.monotonic(), cfg)
    return cfg


async def _web_shop(request: Request, db: AsyncSession) -> Optional[Jeweller]:
    """The shop whose web app lives at this address, or None."""
    h = request_host(request)
    if not h or not wa.ready():
        return None
    j = (await db.execute(select(Jeweller).where(Jeweller.status == "active", Jeweller.domain == h))).scalars().first()
    return j if j and await _web_app_on(j.id) else None


async def _web_index(request: Request, db: AsyncSession, j: Jeweller) -> HTMLResponse:
    cfg = await _web_config(db, j, _public_base(request))
    return HTMLResponse(wa.index_html(cfg), headers=wa.page_headers())


async def web_app_get(request: Request):
    """Everything on a shop's web address that is not /api: the build's files, the icons, and the page for every screen."""
    path = request.path_params.get("path", "")
    async with AsyncSessionLocal() as db:
        j = await _web_shop(request, db)
        if not j:
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        if not path:
            return await domain_entry(request, db)
        f = wa.file_of(path) if path != "favicon.ico" else None
        if f:
            body, headers = await run_in_threadpool(wa.file_response, f, request.headers.get("accept-encoding") or "")
            return Response(content=body, headers=headers)
        if path == "manifest.webmanifest":
            return JSONResponse(wa.manifest(await _web_config(db, j, _public_base(request))), media_type="application/manifest+json",
                                headers={"Cache-Control": "no-cache"})
        m = re.fullmatch(r"app-icon-(\d+)\.png", "app-icon-32.png" if path == "favicon.ico" else path)
        if m and int(m.group(1)) in wa.ICON_SIZES:
            cfg = await _web_config(db, j, _public_base(request))
            logo = await _file_bytes(j.logo_url, db) if j.logo_url else None
            return Response(content=await run_in_threadpool(wa.icon, cfg, int(m.group(1)), logo), media_type="image/png",
                            headers={"Cache-Control": "public, max-age=3600"})
        if "." in path.rsplit("/", 1)[-1]:  # a missing file must not come back as the page
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        return await _web_index(request, db, j)


async def _web_app_info(db: AsyncSession, j: Jeweller, check: bool = True) -> dict:
    root = wa.root_domain(os.environ.get("PUBLIC_BASE_URL") or "")
    on = await _web_app_on(j.id)
    url = f"https://{j.domain}" if j.domain else ""
    dns = bool(j.domain) and check and await _points_here(j.domain)
    tls = dns and await asyncio.to_thread(_check_tls_cert, j.domain)
    target = re.sub(r"^[a-z]+://", "", (os.environ.get("PUBLIC_BASE_URL") or "").strip()).split("/")[0]
    return {"enabled": on, "built": wa.ready(), "url": url, "domain": j.domain or "", "auto": bool(root) and (j.domain or "").endswith("." + root),
            "dns_ready": dns, "ssl_ready": tls, "live": bool(on and wa.ready() and dns and tls and j.status == "active"),
            "root": root, "wildcard_ready": bool(root) and (dns if (j.domain or "").endswith("." + root) else await _points_here(f"new-shop-check.{root}")),
            "server_ip": (await _server_ips(target) or [""])[0], "qr": wa.qr_svg(url) if url else "",
            "app_store_url": (await _json_setting(f"store_links:{j.id}")).get("app_store_url", "")}


class WebAppBody(BaseModel):
    enabled: bool


@api.get("/master/web-app/{jid}")
async def ms_web_app(jid: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    await _ensure_web_address(db, j)
    return await _web_app_info(db, j)


@api.put("/master/web-app/{jid}")
async def ms_web_app_set(jid: str, body: WebAppBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    await _setting(f"webapp:{j.id}", json.dumps({"enabled": body.enabled}))
    await audit(db, "master", admin, "web_app.on" if body.enabled else "web_app.off", j.business_name, {"domain": j.domain or ""}, j.id)
    await db.commit()
    await _ensure_web_address(db, j)
    return await _web_app_info(db, j)


@api.put("/jeweller/settings/margins")
async def update_margins(body: MarginUpdate, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    jeweller.gold_buy_markup_pct = body.gold_buy_markup_pct
    jeweller.gold_sell_discount_pct = body.gold_sell_discount_pct
    jeweller.silver_buy_markup_pct = body.silver_buy_markup_pct
    jeweller.silver_sell_discount_pct = body.silver_sell_discount_pct
    await db.commit()
    cache_margins(jeweller)
    return jeweller_dict(jeweller) | {"price": price_payload(jeweller.id)}


# ------------------- SEED DATA (PRODUCTION) -------------------
async def seed_data():
    """Ensure master admins exist. Clean production state with no demo data."""
    async with AsyncSessionLocal() as db:
        # A master admin is created ONLY on a brand-new, empty server, from MASTER_ADMIN_USER / MASTER_ADMIN_PASS in .env.
        # Nothing is ever re-created with a built-in password (a deleted admin stays deleted).
        any_admin = (await db.execute(select(func.count()).select_from(MasterAdmin))).scalar() or 0
        if not any_admin:
            user = (os.environ.get("MASTER_ADMIN_USER") or "admin").strip().lower()
            pw = os.environ.get("MASTER_ADMIN_PASS") or ""
            if len(pw) < 10:
                pw = secrets.token_urlsafe(12)
                logger.warning("FIRST START: master admin '%s' created with a one-time password: %s  (change it after signing in)", user, pw)
            db.add(MasterAdmin(id=str(uuid.uuid4()), username=user, name="Master Admin",
                               password_hash=bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode()))
            await db.commit()
        logger.info("Master admins verified")



# ═══════════════════ ADMIN WEB PANELS ═════════════════════════════════════════
from fastapi.responses import FileResponse
TEMPLATES = ROOT_DIR / "templates"


# ═══════════════════ JEWELLER PANEL v3 ═══════════════════════════════════════
BUY_TYPES = ["buy", "buy_silver", "sip"]
ORDER_TYPES = BUY_TYPES + ["redemption"]


def _range_bounds(range: str, start: str, end: str):
    now = now_utc()
    if range == "custom" and start:
        try:
            s_ = datetime.fromisoformat(start).replace(tzinfo=timezone.utc)
            e_ = datetime.fromisoformat(end).replace(tzinfo=timezone.utc) + timedelta(days=1) if end else now
            return s_, e_
        except ValueError:
            raise HTTPException(400, "Invalid custom date")
    days = {"1d": 1, "3d": 3, "7d": 7, "30d": 30}.get(range, 1)
    today0 = now.replace(hour=0, minute=0, second=0, microsecond=0)
    return today0 - timedelta(days=days - 1), now


def _cname(c):
    """The customer's name for the shop and master panels: what they gave, else the name on their verified PAN."""
    if not c:
        return "Customer"
    pan = (((c.kyc_data or {}).get("auto") or {}).get("pan") or {}) if isinstance(c.kyc_data, dict) else {}
    return _profile_name(c) or (str(pan.get("name") or "").title() if pan.get("verified") else "") or "Name not added"


def customer_row(c):
    """customer_dict for a panel. Never send it to the app: the PAN name must not reach whoever typed the PAN."""
    return customer_dict(c) | {"name": _cname(c)}


def _txn_metal(t):
    return "silver" if (t.metal == "silver" or t.type == "buy_silver") else "gold"


@api.get("/jeweller/v3/dashboard")
async def jp_dashboard(range: str = "1d", start: str = "", end: str = "",
                       jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    s_, e_ = _range_bounds(range, start, end)
    jid = jeweller.id
    total_c = (await db.execute(select(func.count()).select_from(Customer).where(Customer.jeweller_id == jid))).scalar() or 0
    active_ids = (await db.execute(select(func.count(func.distinct(Transaction.customer_id))).where(
        Transaction.jeweller_id == jid, Transaction.created_at >= s_, Transaction.created_at < e_, Transaction.status != "failed"))).scalar() or 0
    new_c = (await db.execute(select(func.count()).select_from(Customer).where(
        Customer.jeweller_id == jid, Customer.created_at >= s_, Customer.created_at < e_))).scalar() or 0
    rows = (await db.execute(select(Transaction).where(
        Transaction.jeweller_id == jid, Transaction.created_at >= s_, Transaction.created_at < e_,
        Transaction.type.in_(ORDER_TYPES), Transaction.status != "failed"))).scalars().all()
    st = {"gold_g": 0.0, "gold_amt": 0.0, "silver_g": 0.0, "silver_amt": 0.0, "orders": 0,
          "redeemed_g": 0.0, "redemptions": 0, "gst": 0.0, "commission": 0.0}
    series: dict = {}
    for t in rows:
        day = t.created_at.astimezone(timezone(timedelta(hours=5, minutes=30))).strftime("%Y-%m-%d")
        if t.type in BUY_TYPES:
            m = _txn_metal(t)
            st[f"{m}_g"] += t.grams or 0
            st[f"{m}_amt"] += t.total or 0
            st["gst"] += t.gst or 0
            st["orders"] += 1
            st["commission"] += (t.extra or {}).get("commission", 0) or 0
            d = series.setdefault(day, {"day": day, "gold_g": 0.0, "silver_g": 0.0, "amount": 0.0})
            d[f"{m}_g"] += t.grams or 0
            d["amount"] += t.total or 0
        else:
            st["redeemed_g"] += t.grams or 0
            st["redemptions"] += 1
    holdings = (await db.execute(select(func.sum(Customer.gold_grams), func.sum(Customer.silver_grams)).where(Customer.jeweller_id == jid))).one()
    pend_p = (await db.execute(select(func.count()).select_from(Pickup).where(Pickup.jeweller_id == jid, Pickup.status == "pending"))).scalar() or 0
    pend_k = (await db.execute(select(func.count()).select_from(Customer).where(Customer.jeweller_id == jid, Customer.kyc_status == "pending"))).scalar() or 0
    recent = (await db.execute(select(Transaction, Customer).join(Customer, Customer.id == Transaction.customer_id).where(
        Transaction.jeweller_id == jid, Transaction.type.in_(ORDER_TYPES)).order_by(desc(Transaction.created_at)).limit(8))).all()
    return {
        "range": {"from": s_.isoformat(), "to": e_.isoformat(), "key": range},
        "customers": {"total": total_c, "active": active_ids, "inactive": max(total_c - active_ids, 0), "new": new_c},
        "booked": {k: (r4(v) if k.endswith("_g") else (v if isinstance(v, int) else r2(v))) for k, v in st.items()},
        "holdings": {"gold_g": r4(holdings[0] or 0), "silver_g": r4(holdings[1] or 0)},
        "pending": {"pickups": pend_p, "kyc": pend_k},
        "series": sorted(series.values(), key=lambda x: x["day"]),
        "recent": [_order_row(t, c) for t, c in recent],
        "price": price_payload(jid), "feed": rate_feed_status(),
    }


def _order_row(t, c):
    return {"id": t.id, "invoice_no": t.invoice_no, "created_at": t.created_at.isoformat() if t.created_at else "",
            "customer_name": _cname(c), "phone": c.phone if c else "", "wallet_id": c.wallet_id if c else "",
            "side": "redeem" if t.type == "redemption" else "buy", "type": t.type, "metal": _txn_metal(t),
            "grams": r4(t.grams or 0), "rate": r2(t.rate or 0), "amount": r2(t.amount or 0),
            "gst": r2(t.gst or 0), "total": r2(t.total or 0), "status": t.status, "method": t.method}


@api.get("/jeweller/v3/orders")
async def jp_orders(side: str = "all", status: str = "all", metal: str = "all", search: str = "",
                    range: str = "", start: str = "", end: str = "",
                    jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    types = BUY_TYPES if side == "buy" else (["redemption"] if side == "redeem" else ORDER_TYPES)
    q = select(Transaction, Customer).join(Customer, Customer.id == Transaction.customer_id).where(
        Transaction.jeweller_id == jeweller.id, Transaction.type.in_(types))
    if status != "all":
        q = q.where(Transaction.status == status)
    if metal == "silver":
        q = q.where(or_(Transaction.metal == "silver", Transaction.type == "buy_silver"))
    elif metal == "gold":
        q = q.where(Transaction.metal != "silver", Transaction.type != "buy_silver")
    if search:
        q = q.where(or_(cust_search(search), Transaction.invoice_no.ilike(f"%{search}%")))
    if range:
        s_, e_ = _range_bounds(range, start, end)
        q = q.where(Transaction.created_at >= s_, Transaction.created_at < e_)
    rows = (await db.execute(q.order_by(desc(Transaction.created_at)).limit(500))).all()
    out = [_order_row(t, c) for t, c in rows]
    buys = [o for o in out if o["side"] == "buy"]
    return {
        "summary": {
            "buys": len(buys), "buy_amount": r2(sum(o["total"] for o in buys)),
            "gold_g": r4(sum(o["grams"] for o in buys if o["metal"] == "gold")),
            "silver_g": r4(sum(o["grams"] for o in buys if o["metal"] == "silver")),
            "redeems": len(out) - len(buys), "redeemed_g": r4(sum(o["grams"] for o in out if o["side"] == "redeem")),
            "pending": sum(1 for o in out if o["status"] in ("processing", "pending")),
        },
        "orders": out,
    }


@api.get("/jeweller/v3/orders/{txn_id}/bill")
async def jp_bill(txn_id: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    row = (await db.execute(select(Transaction, Customer).join(Customer, Customer.id == Transaction.customer_id).where(
        Transaction.id == txn_id, Transaction.jeweller_id == jeweller.id))).first()
    if not row:
        raise HTTPException(404, "Order not found")
    t, c = row
    extra = t.extra or {}
    charges = r2(extra.get("making_charges", 0) or 0)
    if t.type == "redemption" and not charges:
        pk = (await db.execute(select(Pickup).where(Pickup.transaction_id == t.id))).scalar_one_or_none()
        charges = r2(pk.making_charges) if pk else 0
    return {
        "shop": {"name": jeweller.business_name, "address": jeweller.address, "city": jeweller.city,
                 "phone": jeweller.phone, "gstin": (await _json_setting(f"inv:{jeweller.id}")).get("gstin", "")},
        "invoice": {"available": t.type in INVOICE_TYPES, "url": _invoice_link(t), "email": extra.get("invoice_email"),
                    "mail_ready": bool(await _mail_cfg(jeweller.id))},
        "customer": {"name": _cname(c), "phone": c.phone, "email": c.email, "wallet_id": c.wallet_id,
                     "kyc_status": c.kyc_status},
        "order": _order_row(t, c) | {"item": extra.get("item") or ("24K Digital Gold" if _txn_metal(t) == "gold" else "999 Digital Silver"),
                                    "charges": charges, "note": t.note or "",
                                    "payable": r2((t.total or 0) + (charges if t.type == "redemption" else 0))},
    }


@api.get("/jeweller/v3/holdings")
async def jp_holdings(search: str = "", jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    q = select(Customer).where(Customer.jeweller_id == jeweller.id)
    if search:
        q = q.where(cust_search(search))
    customers = (await db.execute(q.order_by(desc(Customer.gold_grams)))).scalars().all()
    agg = {r[0]: r for r in (await db.execute(select(
        Transaction.customer_id,
        func.sum(case((Transaction.type.in_(BUY_TYPES), Transaction.total), else_=0)),
        func.sum(case((Transaction.type == "redemption", Transaction.grams), else_=0)),
        func.max(Transaction.created_at), func.count(),
        func.sum(case((and_(Transaction.type.in_(BUY_TYPES), or_(Transaction.metal == "silver", Transaction.type == "buy_silver")), Transaction.total), else_=0)),
        func.sum(case((and_(Transaction.type.in_(BUY_TYPES), or_(Transaction.metal == "silver", Transaction.type == "buy_silver")), Transaction.grams), else_=0))).where(
        Transaction.jeweller_id == jeweller.id, Transaction.status != "failed").group_by(Transaction.customer_id))).all()}
    gb, sb = gold_rate(jeweller.id)[0], silver_rate(jeweller.id)[0]
    out = []
    for c in customers:
        a = agg.get(c.id)
        gv, sv = r2((c.gold_grams or 0) * gb), r2((c.silver_grams or 0) * sb)
        out.append({"id": c.id, "name": _cname(c), "phone": c.phone, "wallet_id": c.wallet_id,
                    "gold_g": r4(c.gold_grams or 0), "silver_g": r4(c.silver_grams or 0),
                    "gold_value": gv, "silver_value": sv, "value": r2(gv + sv),
                    "avg_gold": r2(c.invested / c.gold_grams) if (c.gold_grams or 0) > 0 else 0,
                    "avg_silver": r2(a[5] / a[6]) if a and a[6] else 0,
                    "invested": r2(a[1] or 0) if a else 0, "redeemed_g": r4(a[2] or 0) if a else 0,
                    "last_activity": a[3].isoformat() if a and a[3] else None, "orders": a[4] if a else 0,
                    "kyc_status": c.kyc_status, "status": c.status})
    return {"totals": {"customers": len(out), "gold_g": r4(sum(x["gold_g"] for x in out)),
                       "silver_g": r4(sum(x["silver_g"] for x in out)), "value": r2(sum(x["value"] for x in out)),
                       "gold_value": r2(sum(x["gold_value"] for x in out)), "silver_value": r2(sum(x["silver_value"] for x in out)),
                       "redeemed_g": r4(sum(x["redeemed_g"] for x in out))},
            "customers": out}


@api.get("/jeweller/v3/holdings/{customer_id}")
async def jp_holding_detail(customer_id: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    c = (await db.execute(select(Customer).where(Customer.id == customer_id, Customer.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not c:
        raise HTTPException(404, "Customer not found")
    txns = (await db.execute(select(Transaction).where(Transaction.customer_id == c.id).order_by(desc(Transaction.created_at)).limit(200))).scalars().all()
    pickups = (await db.execute(select(Pickup).where(Pickup.customer_id == c.id).order_by(desc(Pickup.created_at)))).scalars().all()
    buys = [t for t in txns if t.type in BUY_TYPES and t.status != "failed"]
    gb, sb = gold_rate(jeweller.id)[0], silver_rate(jeweller.id)[0]
    sbuys = [t for t in buys if _txn_metal(t) == "silver"]
    sg = sum(t.grams or 0 for t in sbuys)
    return {
        "customer": customer_row(c), "shop": jeweller.business_name,
        "value": r2((c.gold_grams or 0) * gb + (c.silver_grams or 0) * sb),
        "gold_value": r2((c.gold_grams or 0) * gb), "silver_value": r2((c.silver_grams or 0) * sb),
        "avg_silver": r2(sum((t.total or t.amount or 0) for t in sbuys) / sg) if sg else 0,
        "sips": [{"amount": r2(x.amount), "frequency": x.frequency, "metal": x.metal or "gold", "status": x.status, "installments": x.installments or 0}
                 for x in (await db.execute(select(Sip).where(Sip.customer_id == c.id, Sip.status != "cancelled"))).scalars().all()],
        "purchased": {"gold_g": r4(sum(t.grams for t in buys if _txn_metal(t) == "gold")),
                      "silver_g": r4(sum(t.grams for t in buys if _txn_metal(t) == "silver")),
                      "amount": r2(sum(t.total or 0 for t in buys)), "count": len(buys)},
        "redeemed": {"gold_g": r4(sum(t.grams for t in txns if t.type == "redemption" and _txn_metal(t) == "gold")),
                     "silver_g": r4(sum(t.grams for t in txns if t.type == "redemption" and _txn_metal(t) == "silver")),
                     "count": sum(1 for t in txns if t.type == "redemption")},
        "pickups": [{"id": p.id, "item": p.item, "grams": r4(p.grams), "status": p.status,
                     "created_at": p.created_at.isoformat() if p.created_at else "",
                     "collected_at": p.collected_at.isoformat() if p.collected_at else None} for p in pickups],
        "timeline": [_order_row(t, c) for t in txns if t.type not in ("sell", "wallet_deposit", "wallet_withdraw")],
    }


class CommissionSeen(BaseModel):
    """The margins the page was showing when it was opened."""
    gold_per_g: Optional[float] = None
    silver_per_g: Optional[float] = None
    gold22_per_g: Optional[float] = None
    gold18_per_g: Optional[float] = None


class CommissionUpdate(BaseModel):
    # Margins are added on top of the live rate and can never be negative (no selling below cost)
    gold_per_g: float = Field(ge=0, le=1000)
    silver_per_g: float = Field(ge=0, le=100)
    gold22_per_g: Optional[float] = Field(default=None, ge=0, le=1000)
    gold18_per_g: Optional[float] = Field(default=None, ge=0, le=1000)
    was: Optional[CommissionSeen] = None


COMMISSION_COLS = {"gold_per_g": "gold_commission_per_g", "silver_per_g": "silver_commission_per_g",
                   "gold22_per_g": "gold22_commission_per_g", "gold18_per_g": "gold18_commission_per_g"}


def check_commission_page(j, body: "CommissionUpdate", need_was: bool = False):
    """A page left open must not write its old margins over newer ones (App Studio once set a shop's commission back to
    0 this way). The page sends the margins it was showing; when they are no longer the saved ones, nothing is saved."""
    now = {k: r2(max(0.0, getattr(j, col) or 0)) for k, col in COMMISSION_COLS.items()}
    if all(getattr(body, k) is None or r2(getattr(body, k)) == now[k] for k in now):
        return  # nothing changes
    if body.was is None:
        old = need_was
    else:
        old = any(getattr(body.was, k) is not None and r2(max(0.0, getattr(body.was, k))) != now[k] for k in now)
    if old:
        raise HTTPException(409, f"Commission not saved: this page is showing old values. Saved now: gold ₹{now['gold_per_g']:g}/g, "
                                 f"silver ₹{now['silver_per_g']:g}/g. Refresh the page, check the values and save again.")


def apply_commission(j, body: "CommissionUpdate"):
    j.gold_commission_per_g = r2(body.gold_per_g)
    j.silver_commission_per_g = r2(body.silver_per_g)
    if body.gold22_per_g is not None:
        j.gold22_commission_per_g = r2(body.gold22_per_g)
    if body.gold18_per_g is not None:
        j.gold18_commission_per_g = r2(body.gold18_per_g)


@api.put("/jeweller/v3/commission")
async def jp_commission(body: CommissionUpdate, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    check_commission_page(jeweller, body)
    apply_commission(jeweller, body)
    jeweller.gold_buy_markup_pct = 0.0
    jeweller.silver_buy_markup_pct = 0.0
    await audit(db, "jeweller", jeweller, "commission.update", jeweller.business_name, {"gold": body.gold_per_g, "silver": body.silver_per_g}, jeweller.id)
    await db.commit()
    cache_margins(jeweller)
    return jeweller_dict(jeweller) | {"price": price_payload(jeweller.id)}


@api.get("/jeweller/v3/gifts")
async def jp_gifts(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    gifts = (await db.execute(select(Gift).where(Gift.jeweller_id == jeweller.id).order_by(desc(Gift.created_at)).limit(300))).scalars().all()
    ids = {g.sender_id for g in gifts} | {g.recipient_id for g in gifts}
    people = {c.id: c for c in (await db.execute(select(Customer).where(Customer.id.in_(ids)))).scalars().all()} if ids else {}
    return [{"id": g.id, "sender": _cname(people.get(g.sender_id)), "sender_phone": getattr(people.get(g.sender_id), "phone", ""),
             "recipient": _cname(people.get(g.recipient_id)), "recipient_phone": getattr(people.get(g.recipient_id), "phone", ""),
             "grams": r4(g.grams), "amount": r2(g.amount), "theme": g.theme, "message": g.message,
             "seen": g.seen, "created_at": g.created_at.isoformat()} for g in gifts]


@api.get("/jeweller/v3/referrals")
async def jp_referrals(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    customers = (await db.execute(select(Customer).where(Customer.jeweller_id == jeweller.id))).scalars().all()
    by_id = {c.id: c for c in customers}
    out = []
    for c in customers:
        if c.referred_by and c.referred_by in by_id:
            r = by_id[c.referred_by]
            out.append({"referrer": _cname(r), "referrer_phone": r.phone, "code": r.referral_code,
                        "referred": _cname(c), "referred_phone": c.phone,
                        "joined": c.created_at.isoformat() if c.created_at else "", "has_gold": (c.gold_grams or 0) > 0})
    top = sorted(({"name": _cname(c), "phone": c.phone, "code": c.referral_code,
                   "count": sum(1 for x in customers if x.referred_by == c.id),
                   "earned": r2(c.referral_balance or 0)} for c in customers), key=lambda x: -x["count"])
    return {"referrals": sorted(out, key=lambda x: x["joined"], reverse=True), "top": [t for t in top if t["count"]][:10]}


@api.get("/jeweller/v3/settings")
async def jp_settings(request: Request, jeweller: Jeweller = Depends(get_current_jeweller)):
    host = request_host(request)
    links = await _json_setting(f"store_links:{jeweller.id}")
    app_urls = _shop_app_links(jeweller, host, _site_base(request), links)
    return jeweller_dict(jeweller) | {
        "owner_name": jeweller.owner_name, "phone": jeweller.phone, "email": jeweller.email,
        "address": jeweller.address, "city": jeweller.city, "state": jeweller.state, "pincode": jeweller.pincode,
        "store_lat": jeweller.store_lat, "store_lng": jeweller.store_lng, "store_hours": jeweller.store_hours or "",
        "joined": jeweller.created_at.isoformat() if jeweller.created_at else "",
        "app_key": jeweller.id,
        "web_app_url": await _web_app_url(jeweller),
        **app_urls,
    }


@api.get("/master/v3/overview")
async def mp_overview(range: str = "30d", start: str = "", end: str = "",
                      admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    s_, e_ = _range_bounds(range, start, end)
    jewellers = (await db.execute(select(Jeweller).order_by(Jeweller.created_at))).scalars().all()
    rows = (await db.execute(select(Transaction).where(Transaction.created_at >= s_, Transaction.created_at < e_,
                                                       Transaction.type.in_(ORDER_TYPES)))).scalars().all()
    per = {j.id: {"id": j.id, "name": j.business_name, "city": j.city, "status": j.status,
                  "gold_g": 0.0, "silver_g": 0.0, "amount": 0.0, "orders": 0, "redeemed_g": 0.0} for j in jewellers}
    series: dict = {}
    for t in rows:
        p = per.get(t.jeweller_id)
        if not p:
            continue
        if t.type in BUY_TYPES:
            m = _txn_metal(t)
            p[f"{m}_g"] += t.grams or 0
            p["amount"] += t.total or 0
            p["orders"] += 1
            day = t.created_at.astimezone(timezone(timedelta(hours=5, minutes=30))).strftime("%Y-%m-%d")
            d = series.setdefault(day, {"day": day, "amount": 0.0, "gold_g": 0.0})
            d["amount"] += t.total or 0
            d["gold_g"] += t.grams if m == "gold" else 0
        else:
            p["redeemed_g"] += t.grams or 0
    hold = (await db.execute(select(Customer.jeweller_id, func.count(), func.sum(Customer.gold_grams), func.sum(Customer.silver_grams)).group_by(Customer.jeweller_id))).all()
    for jid, n, g, sv in hold:
        if jid in per:
            per[jid].update(customers=n, hold_gold_g=r4(g or 0), hold_silver_g=r4(sv or 0))
    lst = []
    for p in per.values():
        p.setdefault("customers", 0); p.setdefault("hold_gold_g", 0); p.setdefault("hold_silver_g", 0)
        for k in ("gold_g", "silver_g", "redeemed_g"):
            p[k] = r4(p[k])
        p["amount"] = r2(p["amount"])
        lst.append(p)
    return {"range": {"from": s_.isoformat(), "to": e_.isoformat(), "key": range},
            "totals": {"jewellers": len(jewellers), "active_jewellers": sum(1 for j in jewellers if j.status == "active"),
                       "customers": sum(p["customers"] for p in lst), "gold_g": r4(sum(p["gold_g"] for p in lst)),
                       "silver_g": r4(sum(p["silver_g"] for p in lst)), "amount": r2(sum(p["amount"] for p in lst)),
                       "orders": sum(p["orders"] for p in lst), "hold_gold_g": r4(sum(p["hold_gold_g"] for p in lst))},
            "jewellers": sorted(lst, key=lambda x: -x["amount"]),
            "series": sorted(series.values(), key=lambda x: x["day"]),
            "price": price_payload(), "feed": rate_feed_status()}


# ═══════════════════ PANELS v4: content, SIPs, master ops ═════════════════════
import requests as _requests
from fastapi import UploadFile, File
from starlette.concurrency import run_in_threadpool
from fastapi import Response
from models import Banner, Faq, Upload, AuditLog, Goal, SIP as Sip, Mt5Booking, ShopPayment, GoldScheme, SchemeEnrollment, SchemePayment

STORAGE_APP = "vaultra-digigold"
UPLOADS_DIR = ROOT_DIR / "uploads"
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)


def _storage_put(path, data, ct):
    s3_bucket = (os.environ.get("AWS_S3_BUCKET") or "").strip()
    if s3_bucket:
        import boto3
        s3 = boto3.client("s3", region_name=os.environ.get("AWS_REGION", "ap-south-1"))
        s3.put_object(Bucket=s3_bucket, Key=path, Body=data, ContentType=ct)
        return {"path": path}
    full_path = (UPLOADS_DIR / path).resolve()
    if not str(full_path).startswith(str(UPLOADS_DIR.resolve())):
        raise HTTPException(400, "Invalid storage path")
    full_path.parent.mkdir(parents=True, exist_ok=True)
    full_path.write_bytes(data)
    return {"path": path}


def _storage_get(path):
    s3_bucket = (os.environ.get("AWS_S3_BUCKET") or "").strip()
    if s3_bucket:
        import boto3
        s3 = boto3.client("s3", region_name=os.environ.get("AWS_REGION", "ap-south-1"))
        obj = s3.get_object(Bucket=s3_bucket, Key=path)
        return obj["Body"].read(), obj.get("ContentType", "image/jpeg")
    full_path = (UPLOADS_DIR / path).resolve()
    if not str(full_path).startswith(str(UPLOADS_DIR.resolve())) or not full_path.exists():
        raise HTTPException(404, "File not found")
    ext = full_path.suffix.lower().lstrip(".")
    ct = {"png": "image/png", "webp": "image/webp"}.get(ext, "image/jpeg")
    return full_path.read_bytes(), ct


def _storage_del(path):
    """Remove a stored file (local disk or S3). A file that is already gone is not an error."""
    s3_bucket = (os.environ.get("AWS_S3_BUCKET") or "").strip()
    try:
        if s3_bucket:
            import boto3
            boto3.client("s3", region_name=os.environ.get("AWS_REGION", "ap-south-1")).delete_object(Bucket=s3_bucket, Key=path)
            return
        full_path = (UPLOADS_DIR / path).resolve()
        if str(full_path).startswith(str(UPLOADS_DIR.resolve())) and full_path.is_file():
            full_path.unlink()
    except Exception as e:  # never block an account deletion on storage
        logging.warning("Could not delete stored file %s: %s", path, e)


async def audit(db, actor_type, actor, action, target="", detail=None, jeweller_id=None):
    name = getattr(actor, "business_name", None) or getattr(actor, "name", None) or getattr(actor, "username", "")
    det = dict(detail) if isinstance(detail, dict) else ({"info": detail} if detail is not None else {})
    meta = _REQ_META.get() or {}
    if meta.get("ip") and "ip" not in det:
        det["ip"] = meta["ip"]
    if meta.get("device") and "device" not in det:
        det["device"] = meta["device"]
    db.add(AuditLog(actor_type=actor_type, actor_id=getattr(actor, "id", ""), actor_name=name or "",
                    jeweller_id=jeweller_id, action=action, target=str(target)[:200], detail=det))


IMG_MAX_SIDE = 1600   # px; banners and product photos look sharp on any phone at this size
IMG_WEBP_QUALITY = 82


def to_webp(data: bytes, max_side: int = IMG_MAX_SIDE, fmt: str = "WEBP") -> bytes:
    """Any photo the shop or customer uploads (JPG, PNG, WEBP, HEIC from iPhone, GIF, BMP, TIFF) is stored as a
    resized WebP: 3-10x smaller, so the app loads fast and stays light. Transparency is kept for logos."""
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = 64_000_000  # SECURITY: block decompression-bomb images (covers 48MP phones, rejects absurd ones)
    try:
        import pillow_heif  # iPhone HEIC / HEIF
        pillow_heif.register_heif_opener()
    except Exception:
        pass
    try:
        im = Image.open(io.BytesIO(data))
        im.seek(0)
        im = ImageOps.exif_transpose(im)
    except Exception:
        raise HTTPException(400, "This file is not an image we can read. Use a photo (JPG, PNG, WEBP or HEIC)")
    im.thumbnail((max_side, max_side), Image.LANCZOS)
    has_alpha = im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info)
    out = io.BytesIO()
    if fmt == "JPEG":  # KYC selfies go to the verification provider, which expects JPEG
        im.convert("RGB").save(out, "JPEG", quality=88)
    else:
        im.convert("RGBA" if has_alpha else "RGB").save(out, "WEBP", quality=IMG_WEBP_QUALITY, method=4)
    return out.getvalue()


async def _image_upload(file: UploadFile, owner: str, db, max_side: int = IMG_MAX_SIDE, fmt: str = "WEBP"):
    # SECURITY: read in chunks and stop at the cap, so a multi-GB upload can't buffer fully into RAM (DoS).
    _MAX = 20 * 1024 * 1024
    chunks, total = [], 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > _MAX:
            raise HTTPException(400, "Image must be under 20 MB")
        chunks.append(chunk)
    data = b"".join(chunks)
    if not data:
        raise HTTPException(400, "The file is empty")
    webp = await asyncio.to_thread(to_webp, data, max_side, fmt)
    ct, ext = ("image/jpeg", "jpg") if fmt == "JPEG" else ("image/webp", "webp")
    path = f"{STORAGE_APP}/uploads/{owner}/{uuid.uuid4().hex}.{ext}"
    res = await run_in_threadpool(_storage_put, path, webp, ct)
    u = Upload(owner=owner, path=res.get("path", path), content_type=ct, size=len(webp))
    db.add(u)
    await db.commit()
    return {"id": u.id, "url": f"/api/files/{u.id}", "size": len(webp), "original_size": len(data)}


@api.get("/files/{file_id}")
async def get_file(file_id: str, db: AsyncSession = Depends(get_db)):
    u = (await db.execute(select(Upload).where(Upload.id == file_id))).scalar_one_or_none()
    if not u or (u.owner or "").startswith("kyc:"):  # KYC photos only via the shop/Master KYC routes
        raise HTTPException(404, "Not found")
    data, ct = await run_in_threadpool(_storage_get, u.path)
    return Response(content=data, media_type=u.content_type or ct, headers={"Cache-Control": "public, max-age=86400"})


@api.post("/jeweller/v3/upload")
async def jp_upload(file: UploadFile = File(...), jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    return await _image_upload(file, jeweller.id, db)


@api.post("/master/v3/upload")
async def mp_upload(file: UploadFile = File(...), admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    return await _image_upload(file, "platform", db, max_side=2048)  # App Studio splash is 1080x1920


# ── App content (banners + FAQ) ───────────────────────────────────────────────
def banner_dict(b):
    return {"id": b.id, "jeweller_id": b.jeweller_id, "title": b.title, "subtitle": b.subtitle, "eyebrow": b.eyebrow,
            "image_url": b.image_url, "link": b.link, "sort": b.sort, "is_active": b.is_active,
            "created_at": b.created_at.isoformat() if b.created_at else ""}


def faq_dict(f):
    return {"id": f.id, "jeweller_id": f.jeweller_id, "question": f.question, "answer": f.answer, "sort": f.sort}


@api.get("/content")
async def app_content(jeweller_id: str = "", tenant: str = "", db: AsyncSession = Depends(get_db)):
    jid = jeweller_id or tenant
    async def pick(model, extra=()):
        own = (await db.execute(select(model).where(model.jeweller_id == jid, *extra).order_by(model.sort, model.created_at))).scalars().all() if jid else []
        if own:
            return own
        return (await db.execute(select(model).where(model.jeweller_id.is_(None), *extra).order_by(model.sort, model.created_at))).scalars().all()
    return {"banners": [banner_dict(b) for b in await pick(Banner, (Banner.is_active == True,))],
            "faqs": [faq_dict(f) for f in await pick(Faq)],
            "links": await shop_links(jid, (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()) if jid else {}}


class BannerIn(BaseModel):
    title: str = Field("", max_length=120)
    subtitle: str = Field("", max_length=200)
    eyebrow: str = Field("", max_length=60)
    image_url: str = Field(min_length=1)
    link: str = ""
    jeweller_id: Optional[str] = None


class FaqIn(BaseModel):
    question: str = Field(min_length=3, max_length=300)
    answer: str = Field(min_length=3, max_length=2000)
    jeweller_id: Optional[str] = None


async def _content_list(db, jid):
    cond_b = Banner.jeweller_id == jid if jid else Banner.jeweller_id.is_(None)
    cond_f = Faq.jeweller_id == jid if jid else Faq.jeweller_id.is_(None)
    b = (await db.execute(select(Banner).where(cond_b).order_by(Banner.sort, Banner.created_at))).scalars().all()
    f = (await db.execute(select(Faq).where(cond_f).order_by(Faq.sort, Faq.created_at))).scalars().all()
    return {"banners": [banner_dict(x) for x in b], "faqs": [faq_dict(x) for x in f]}


async def _banner_add(db, jid, body, actor_type, actor):
    n = (await db.execute(select(func.count()).select_from(Banner).where(Banner.jeweller_id == jid if jid else Banner.jeweller_id.is_(None)))).scalar() or 0
    if n >= 8:
        raise HTTPException(400, "You can have up to 8 banners")
    b = Banner(jeweller_id=jid, title=body.title.strip(), subtitle=body.subtitle.strip(), eyebrow=body.eyebrow.strip(),
               image_url=body.image_url, link=body.link, sort=n)
    db.add(b)
    b_label = body.title.strip() or body.eyebrow.strip() or "Image banner"
    await audit(db, actor_type, actor, "banner.add", b_label,
                {"eyebrow": body.eyebrow.strip(), "title": body.title.strip(), "subtitle": body.subtitle.strip()[:80]}, jeweller_id=jid)
    await db.commit()
    return banner_dict(b)


@api.get("/jeweller/v3/content")
async def jp_content(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    own = await _content_list(db, jeweller.id)
    platform = await _content_list(db, None)
    return own | {"platform_banners": [b for b in platform["banners"] if b["is_active"]], "platform_faqs": platform["faqs"]}


@api.post("/jeweller/v3/banners")
async def jp_banner_add(body: BannerIn, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    return await _banner_add(db, jeweller.id, body, "jeweller", jeweller)


# ── Shop Panel → FAQ: the shop's own questions on the app's FAQ screen (add, edit, reorder, remove) ──
FAQ_MAX = 40
# What the app shows when neither the shop nor the platform has written any question (the same list is built into the app).
STANDARD_FAQS = (
    ("What is digital gold?", "A simple way to buy 24K 99.9% pure gold from your jeweller at the live rate, in small amounts. Every gram you buy is recorded in your vault and can be redeemed at the store."),
    ("Where is my gold stored?", "Your jeweller holds the gold for your balance. Your vault in the app shows exactly how many grams are yours, with a tax invoice for every purchase."),
    ("How is the price calculated?", "We stream a live 24K rate. When you buy, the rate is locked for 5 minutes. 3% GST is added on top of the gold value as per Indian tax law."),
    ("Can I take my gold as jewellery or coins?", "Yes. Once your KYC is approved you can redeem your balance for coins or jewellery at your store. Making charges, if any, are shown before you confirm."),
    ("How do I redeem physical gold?", "Choose coins or jewellery and confirm with your MPIN. Show the one-time QR code from your vault at the store; your balance is reduced only when the store confirms the pickup."),
    ("What is Auto SIP?", "A daily, weekly or monthly UPI AutoPay mandate that automatically buys gold for you, on the date you choose. Pause, resume or cancel anytime."),
    ("Why is KYC required?", "Regulations require Aadhaar & PAN verification before redeeming gold. Store officers review submissions, usually within a few hours."),
)


class FaqEdit(BaseModel):
    question: str = Field(min_length=3, max_length=300)
    answer: str = Field(min_length=3, max_length=2000)


class FaqOrder(BaseModel):
    ids: List[str] = Field(min_length=1, max_length=FAQ_MAX)


async def _own_faqs(db, jid: str):
    return (await db.execute(select(Faq).where(Faq.jeweller_id == jid).order_by(Faq.sort, Faq.created_at))).scalars().all()


async def _faq_page(db, jid: str) -> dict:
    platform = (await db.execute(select(Faq).where(Faq.jeweller_id.is_(None)).order_by(Faq.sort, Faq.created_at))).scalars().all()
    standard = [{"question": f.question, "answer": f.answer} for f in platform] or [{"question": q, "answer": a} for q, a in STANDARD_FAQS]
    return {"faqs": [faq_dict(f) for f in await _own_faqs(db, jid)], "standard": standard, "max": FAQ_MAX}


@api.get("/jeweller/v3/faqs")
async def jp_faqs(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """The shop's own questions, plus the standard list the app shows while the shop has none."""
    return await _faq_page(db, jeweller.id)


@api.post("/jeweller/v3/faqs")
async def jp_faq_add(body: FaqIn, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    own = await _own_faqs(db, jeweller.id)
    if len(own) >= FAQ_MAX:
        raise HTTPException(400, f"You can have up to {FAQ_MAX} questions. Remove one first.")
    f = Faq(jeweller_id=jeweller.id, question=body.question.strip(), answer=body.answer.strip(),
            sort=max([x.sort or 0 for x in own], default=-1) + 1)  # new questions go to the end
    db.add(f)
    await audit(db, "jeweller", jeweller, "faq.add", body.question[:80], jeweller_id=jeweller.id)
    await db.commit()
    return faq_dict(f)


@api.post("/jeweller/v3/faqs/standard")
async def jp_faq_copy_standard(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Copy the standard questions into the shop's own list, so the shop can edit them and add its own next to them.
    Questions the shop already has (same wording) are skipped."""
    own = await _own_faqs(db, jeweller.id)
    have = {(x.question or "").strip().lower() for x in own}
    nxt, added = max([x.sort or 0 for x in own], default=-1) + 1, 0
    for s in (await _faq_page(db, jeweller.id))["standard"]:
        if s["question"].strip().lower() in have or len(own) + added >= FAQ_MAX:
            continue
        db.add(Faq(jeweller_id=jeweller.id, question=s["question"], answer=s["answer"], sort=nxt))
        nxt, added = nxt + 1, added + 1
    if added:
        await audit(db, "jeweller", jeweller, "faq.standard_added", f"{added} standard questions", jeweller_id=jeweller.id)
    await db.commit()
    return await _faq_page(db, jeweller.id) | {"added": added}


@api.put("/jeweller/v3/faqs/order")
async def jp_faq_order(body: FaqOrder, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Save the order the questions appear in. Any question left out of the list keeps its place after the listed ones."""
    own = {f.id: f for f in await _own_faqs(db, jeweller.id)}
    listed = [i for i in dict.fromkeys(body.ids) if i in own]  # only this shop's questions, each once
    for n, fid in enumerate(listed + [i for i in own if i not in listed]):
        own[fid].sort = n
    await audit(db, "jeweller", jeweller, "faq.reorder", f"{len(listed)} questions", jeweller_id=jeweller.id)
    await db.commit()
    return await _faq_page(db, jeweller.id)


@api.put("/jeweller/v3/faqs/{faq_id}")
async def jp_faq_edit(faq_id: str, body: FaqEdit, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    f = (await db.execute(select(Faq).where(Faq.id == faq_id, Faq.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not f:
        raise HTTPException(404, "Question not found")
    f.question, f.answer = body.question.strip(), body.answer.strip()
    await audit(db, "jeweller", jeweller, "faq.edit", body.question[:80], jeweller_id=jeweller.id)
    await db.commit()
    return faq_dict(f)


@api.delete("/jeweller/v3/{kind}/{item_id}")
async def jp_content_del(kind: str, item_id: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    model = {"banners": Banner, "faqs": Faq}.get(kind)
    if not model:
        raise HTTPException(404, "Not found")
    x = (await db.execute(select(model).where(model.id == item_id, model.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not x:
        raise HTTPException(404, "Not found")
    await db.delete(x)
    await audit(db, "jeweller", jeweller, f"{kind[:-1]}.delete", (getattr(x, "title", None) or getattr(x, "question", None) or getattr(x, "name", None) or item_id)[:120], jeweller_id=jeweller.id)
    await db.commit()
    return {"ok": True}


@api.get("/master/v3/content")
async def mp_content(jeweller_id: str = "", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    return await _content_list(db, jeweller_id or None)


@api.post("/master/v3/banners")
async def mp_banner_add(body: BannerIn, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    return await _banner_add(db, body.jeweller_id or None, body, "master", admin)


@api.post("/master/v3/faqs")
async def mp_faq_add(body: FaqIn, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    f = Faq(jeweller_id=body.jeweller_id or None, question=body.question.strip(), answer=body.answer.strip())
    db.add(f)
    await audit(db, "master", admin, "faq.add", body.question[:80], jeweller_id=body.jeweller_id)
    await db.commit()
    return faq_dict(f)


@api.delete("/master/v3/{kind}/{item_id}")
async def mp_content_del(kind: str, item_id: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    model = {"banners": Banner, "faqs": Faq, "products": Product}.get(kind)
    if not model:
        raise HTTPException(404, "Not found")
    x = (await db.execute(select(model).where(model.id == item_id))).scalar_one_or_none()
    if not x:
        raise HTTPException(404, "Not found")
    if model is Product:
        x.is_active = False
    else:
        await db.delete(x)
    await audit(db, "master", admin, f"{kind[:-1]}.delete", (getattr(x, "title", None) or getattr(x, "question", None) or getattr(x, "name", None) or item_id)[:120])
    await db.commit()
    return {"ok": True}


# ── Catalogue (making %) ──────────────────────────────────────────────────────
async def _catalogue(db, jid=None):
    q = select(Product, Jeweller.business_name).join(Jeweller, Jeweller.id == Product.jeweller_id).where(Product.is_active == True)
    if jid:
        q = q.where(Product.jeweller_id == jid)
    out = []
    for p, shop in (await db.execute(q.order_by(Product.category, Product.created_at))).all():
        live = PRICE["base"]
        silver = p.purity == "999"
        purity = "999" if silver else (p.purity if p.purity in PURITIES else "22K")
        if silver:
            live = SILVER_PRICE["base"]
        rate = silver_rate(p.jeweller_id)[0] if silver else (gold_rate(p.jeweller_id)[0] if purity == "24K" else karat_rates(p.jeweller_id)[purity])
        metal, making, pct = product_making(p, gold_rate(p.jeweller_id)[0])
        ppct = 100.0 if silver else PURITY_PCT[purity]
        out.append({"id": p.id, "name": p.name, "category": p.category, "grams": r4(p.grams), "tag": p.tag,
                    "sku": "VLT-" + p.category[:3].upper() + "-" + p.id[:4].upper(), "shop": shop, "jeweller_id": p.jeweller_id,
                    "image_url": p.image_url or f"/api/admin/assets/img-{product_image_key(p)}.jpg", "images": product_images(p),
                    "metal": "silver" if silver else "gold",
                    "purity": purity, "purity_pct": round(ppct, 2), "description": p.description or "",
                    "live_rate": r2(live), "commission_per_g": r2(rate - live * ppct / 100) + 0.0, "buy_rate": rate,
                    "metal_value": metal, "making_pct": pct, "making_amount": making, "total_price": r2(metal + making),
                    "making_charges": r2(p.making_charges or 0) if (p.category or "") == "coins" else 0})
    return out


class MakingIn(BaseModel):
    making_pct: float = Field(default=0, ge=0, le=40)
    making_charges: Optional[float] = Field(default=None, ge=0, le=1000000)  # coins: fixed ₹ per coin
    purity: Optional[str] = Field(default=None, pattern="^(24K|22K|18K|999)$")


@api.get("/jeweller/v3/catalogue")
async def jp_catalogue(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    return {"options": MAKING_OPTIONS, "products": await _catalogue(db, jeweller.id)}


@api.put("/jeweller/v3/products/{pid}/making")
async def jp_making(pid: str, body: MakingIn, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    p = (await db.execute(select(Product).where(Product.id == pid, Product.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not p:
        raise HTTPException(404, "Product not found")
    if body.making_charges is not None:
        p.making_charges = r2(body.making_charges)
    else:
        p.making_pct = r2(body.making_pct)
    if body.purity:
        p.purity = body.purity
    await audit(db, "jeweller", jeweller, "product.making", p.name, {"making_pct": body.making_pct, "purity": p.purity}, jeweller.id)
    await db.commit()
    return {"ok": True}


@api.get("/master/v3/catalogue")
async def mp_catalogue(jeweller_id: str = "", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    return {"options": MAKING_OPTIONS, "products": await _catalogue(db, jeweller_id or None)}


# ── SIPs & Goals (shared by both panels) ─────────────────────────────────────
async def _sips(db, jid=None, status="all", search=""):
    q = select(Sip, Customer).join(Customer, Customer.id == Sip.customer_id)
    if jid:
        q = q.where(Sip.jeweller_id == jid)
    if status != "all":
        q = q.where(Sip.status == status)
    if search:
        q = q.where(cust_search(search))
    rows = (await db.execute(q.order_by(desc(Sip.created_at)))).all()
    sip_col = text("(transactions.extra ->> 'sip_id')")
    paid = {r[0]: r[1:] for r in (await db.execute(select(
        sip_col, func.sum(Transaction.total), func.max(Transaction.created_at)).where(
        Transaction.type == "sip", Transaction.status != "failed").group_by(sip_col))).all()}
    shops = {j.id: j.business_name for j in (await db.execute(select(Jeweller))).scalars().all()}
    out = []
    for sp, c in rows:
        tot, last = paid.get(sp.id, (0, None))
        monthly = sp.amount * {"daily": 30, "weekly": 4.33, "monthly": 1}.get(sp.frequency, 1)
        out.append({"id": sp.id, "customer_id": c.id, "customer": _cname(c), "phone": c.phone, "wallet_id": c.wallet_id,
                    "shop": shops.get(sp.jeweller_id, ""), "amount": r2(sp.amount), "frequency": sp.frequency, "status": sp.status, "metal": sp.metal or "gold",
                    "installments": sp.installments or 0, "grams": r4(sp.grams_accumulated or 0), "invested": r2(tot or 0),
                    "monthly_value": r2(monthly), "last_paid": last.isoformat() if last else None,
                    "next_run": sp.next_run.isoformat() if sp.next_run else None,
                    "created_at": sp.created_at.isoformat() if sp.created_at else ""})
    act = [x for x in out if x["status"] == "active"]
    return {"months": await _sip_months(db, jid),
            "summary": {"total": sum(1 for x in out if x["status"] != "cancelled"), "active": len(act), "paused": sum(1 for x in out if x["status"] == "paused"),
                        "cancelled": sum(1 for x in out if x["status"] == "cancelled"),
                        "monthly_value": r2(sum(x["monthly_value"] for x in act)), "grams": r4(sum(x["grams"] for x in out)),
                        "invested": r2(sum(x["invested"] for x in out)), "installments": sum(x["installments"] for x in out),
                        "gold_grams": r4(sum(x["grams"] for x in out if x["metal"] == "gold")), "silver_grams": r4(sum(x["grams"] for x in out if x["metal"] == "silver")),
                        "gold_active": sum(1 for x in act if x["metal"] == "gold"), "silver_active": sum(1 for x in act if x["metal"] == "silver"),
                        "by_frequency": {f: sum(1 for x in act if x["frequency"] == f) for f in ("daily", "weekly", "monthly")}},
            "sips": out}


# ─── Month by month (Indian time): SIP collection for the panels, investments for the customer app ───
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
INVEST_TYPES = ("buy", "buy_silver", "counter_sale", "sip")  # money a customer put in; scheme instalments are added separately


def _ym_sql(db, col: str):
    """SQL for the 'YYYY-MM' of a timestamp column in Indian time. Written as literal SQL (no bind parameters) so the
    same expression can stand in both SELECT and GROUP BY. `col` is always a name from this file, never user input.
    PostgreSQL in production, SQLite in the offline tests."""
    if db.get_bind().dialect.name == "postgresql":
        return literal_column(f"to_char(timezone('Asia/Kolkata', {col}), 'YYYY-MM')")
    return literal_column(f"strftime('%Y-%m', {col}, '+330 minutes')")


def _ym_label(ym: str) -> str:
    return f"{_MONTHS[int(ym[5:7]) - 1]} {ym[:4]}"


def _ym_range(ym: str):
    """Start and end (exclusive) of an Indian calendar month given as YYYY-MM."""
    if not re.fullmatch(r"(19|20)\d{2}-(0[1-9]|1[0-2])", ym or ""):
        raise HTTPException(400, "Month must look like 2026-12")
    y, m = int(ym[:4]), int(ym[5:])
    # as UTC instants: the same comparison is then right on PostgreSQL (timestamptz) and on SQLite (naive UTC text)
    return (datetime(y, m, 1, tzinfo=inv.IST).astimezone(timezone.utc),
            datetime(y + (m == 12), m % 12 + 1, 1, tzinfo=inv.IST).astimezone(timezone.utc))


async def _sip_months(db, jid=None, limit: int = 36):
    """SIP instalments actually collected, grouped by month: what the shop received in Nov, Dec, ..."""
    mcol = _ym_sql(db, "transactions.created_at")
    silver = Transaction.metal == "silver"
    q = select(mcol, func.count(), func.count(func.distinct(Transaction.customer_id)), func.sum(Transaction.total),
               func.sum(case((silver, 0.0), else_=Transaction.grams)), func.sum(case((silver, Transaction.grams), else_=0.0))).where(
        Transaction.type == "sip", Transaction.status == "completed")
    if jid:
        q = q.where(Transaction.jeweller_id == jid)
    rows = (await db.execute(q.group_by(mcol).order_by(desc(mcol)).limit(limit))).all()
    return [{"month": m, "label": _ym_label(m), "installments": n, "customers": cust, "amount": r2(tot or 0),
             "gold_grams": r4(gg or 0), "silver_grams": r4(sg or 0)} for m, n, cust, tot, gg, sg in rows if m]


async def _sip_instalments(db, jid=None, month: str = "", sip_id: str = ""):
    """Every collected SIP instalment of one month and / or one SIP, newest first."""
    q = select(Transaction, Customer).join(Customer, Customer.id == Transaction.customer_id).where(
        Transaction.type == "sip", Transaction.status == "completed")
    if jid:
        q = q.where(Transaction.jeweller_id == jid)
    if month:
        start, end = _ym_range(month)
        q = q.where(Transaction.created_at >= start, Transaction.created_at < end)
    if sip_id:
        q = q.where(text("(transactions.extra ->> 'sip_id') = :sip_id").bindparams(sip_id=sip_id[:64]))
    if not month and not sip_id:
        raise HTTPException(400, "Choose a month or a SIP")
    rows = (await db.execute(q.order_by(desc(Transaction.created_at)).limit(2000))).all()
    shops = {j.id: j.business_name for j in (await db.execute(select(Jeweller))).scalars().all()} if not jid else {}
    out = [{"id": t.id, "sip_id": (t.extra or {}).get("sip_id", ""), "customer_id": c.id, "customer": _cname(c), "phone": c.phone,
            "shop": shops.get(t.jeweller_id, ""), "metal": _txn_metal(t), "amount": r2(t.total), "grams": r4(t.grams), "rate": r2(t.rate),
            "invoice_no": t.invoice_no, "invoice_url": _invoice_link(t), "test": bool((t.extra or {}).get("test_mode")),
            "frequency": (t.note or "").split(" ")[0].lower() if (t.note or "").endswith("SIP instalment") else "",
            "created_at": t.created_at.isoformat() if t.created_at else ""} for t, c in rows]
    return {"month": month, "label": _ym_label(month) if month else "", "sip_id": sip_id, "instalments": out,
            "summary": {"count": len(out), "amount": r2(sum(x["amount"] for x in out)), "customers": len({x["customer_id"] for x in out}),
                        "gold_grams": r4(sum(x["grams"] for x in out if x["metal"] == "gold")),
                        "silver_grams": r4(sum(x["grams"] for x in out if x["metal"] == "silver"))}}


@api.get("/jeweller/v3/sips/instalments")
async def jp_sip_instalments(month: str = "", sip_id: str = "", jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    return await _sip_instalments(db, jeweller.id, month, sip_id)


@api.get("/master/v3/sips/instalments")
async def mp_sip_instalments(jeweller_id: str = "", month: str = "", sip_id: str = "", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    return _shield(admin, await _sip_instalments(db, jeweller_id or None, month, sip_id))


@api.get("/me/investments/monthly")
async def my_investments_monthly(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """What the customer invested, month by month (Indian time): one-time purchases, SIP instalments and gold-scheme
    instalments. Amounts are what the customer paid (GST included)."""
    mcol = _ym_sql(db, "transactions.created_at")
    silver = or_(Transaction.metal == "silver", Transaction.type == "buy_silver")
    is_sip = Transaction.type == "sip"
    rows = (await db.execute(select(
        mcol, func.count(), func.sum(Transaction.total), func.sum(case((is_sip, Transaction.total), else_=0.0)),
        func.sum(case((silver, 0.0), else_=Transaction.grams)), func.sum(case((silver, Transaction.grams), else_=0.0))).where(
        Transaction.customer_id == customer.id, Transaction.type.in_(INVEST_TYPES), Transaction.status == "completed").group_by(mcol))).all()
    months = {m: {"month": m, "label": _ym_label(m), "count": n, "total": r2(tot or 0), "sip": r2(sip or 0), "one_time": r2((tot or 0) - (sip or 0)),
                  "scheme": 0.0, "gold_grams": r4(gg or 0), "silver_grams": r4(sg or 0)} for m, n, tot, sip, gg, sg in rows if m}
    scol = _ym_sql(db, "scheme_payments.paid_at")
    for m, n, tot in (await db.execute(select(scol, func.count(), func.sum(SchemePayment.amount)).where(
            SchemePayment.customer_id == customer.id, SchemePayment.status == "paid", SchemePayment.paid_at.isnot(None)).group_by(scol))).all():
        if not m:
            continue
        rec = months.setdefault(m, {"month": m, "label": _ym_label(m), "count": 0, "total": 0.0, "sip": 0.0, "one_time": 0.0,
                                    "scheme": 0.0, "gold_grams": 0.0, "silver_grams": 0.0})
        rec["count"] += n
        rec["scheme"] = r2(tot or 0)
        rec["total"] = r2(rec["total"] + (tot or 0))
    out = [months[k] for k in sorted(months, reverse=True)]
    this_month = now_utc().astimezone(inv.IST).strftime("%Y-%m")
    return {"months": out, "current_month": this_month,
            "summary": {"total": r2(sum(x["total"] for x in out)), "sip": r2(sum(x["sip"] for x in out)),
                        "one_time": r2(sum(x["one_time"] for x in out)), "scheme": r2(sum(x["scheme"] for x in out)),
                        "this_month": (months.get(this_month) or {}).get("total", 0.0), "count": sum(x["count"] for x in out),
                        "gold_grams": r4(sum(x["gold_grams"] for x in out)), "silver_grams": r4(sum(x["silver_grams"] for x in out))}}


@api.get("/me/investments/month/{ym}")
async def my_investments_month(ym: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """Every purchase, SIP instalment and scheme instalment the customer paid in one month, newest first."""
    start, end = _ym_range(ym)
    txns = (await db.execute(select(Transaction).where(
        Transaction.customer_id == customer.id, Transaction.type.in_(INVEST_TYPES), Transaction.status == "completed",
        Transaction.created_at >= start, Transaction.created_at < end).order_by(desc(Transaction.created_at)).limit(500))).scalars().all()
    items = [{"id": t.id, "kind": "sip" if t.type == "sip" else "one_time",
              "title": (t.note or "SIP instalment") if t.type == "sip" else ("Bought at the store" if t.type == "counter_sale" else "One-time purchase"),
              "metal": _txn_metal(t), "grams": r4(t.grams), "rate": r2(t.rate), "total": r2(t.total), "invoice_no": t.invoice_no,
              "invoice_url": _invoice_link(t), "created_at": t.created_at.isoformat() if t.created_at else ""} for t in txns]
    for sp, e in (await db.execute(select(SchemePayment, SchemeEnrollment).join(SchemeEnrollment, SchemeEnrollment.id == SchemePayment.enrollment_id).where(
            SchemePayment.customer_id == customer.id, SchemePayment.status == "paid", SchemePayment.paid_at >= start,
            SchemePayment.paid_at < end).order_by(desc(SchemePayment.paid_at)).limit(200))).all():
        items.append({"id": sp.id, "kind": "scheme", "title": f"{(e.snapshot or {}).get('name', 'Gold Scheme')} · instalment {sp.installment_no}",
                      "metal": "", "grams": 0.0, "rate": 0.0, "total": r2(sp.amount), "invoice_no": "", "invoice_url": "",
                      "created_at": sp.paid_at.isoformat() if sp.paid_at else ""})
    items.sort(key=lambda x: x["created_at"], reverse=True)
    return {"month": ym, "label": _ym_label(ym), "items": items, "total": r2(sum(x["total"] for x in items))}


@api.get("/jeweller/v3/sips")
async def jp_sips(status: str = "all", search: str = "", jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    return await _sips(db, jeweller.id, status, search)


@api.get("/master/v3/sips")
async def mp_sips(jeweller_id: str = "", status: str = "all", search: str = "", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    return _shield(admin, await _sips(db, jeweller_id or None, status, "" if _no_customers(admin) else search))


async def _goals(db, jid=None):
    q = select(Goal, Customer).join(Customer, Customer.id == Goal.customer_id)
    shop_names = {j.id: j.business_name for j in (await db.execute(select(Jeweller))).scalars().all()}
    if jid:
        q = q.where(Customer.jeweller_id == jid)
    out = []
    for g, c in (await db.execute(q.order_by(desc(Goal.created_at)))).all():
        metal = g.metal or "gold"
        have = max(0.0, ((c.silver_grams if metal == "silver" else c.gold_grams) or 0) - (g.start_grams or 0))
        pct = min(100.0, have / g.target_grams * 100) if g.target_grams else 0
        out.append({"id": g.id, "customer": _cname(c), "phone": c.phone, "shop": shop_names.get(c.jeweller_id, ""), "name": g.name, "occasion": g.occasion, "metal": metal,
                    "target_grams": r4(g.target_grams), "saved_grams": r4(have), "progress": round(pct, 1),
                    "deadline": g.deadline.isoformat() if g.deadline else None, "created_at": g.created_at.isoformat() if g.created_at else ""})
    return out


@api.get("/jeweller/v3/goals")
async def jp_goals(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    return await _goals(db, jeweller.id)


@api.get("/master/v3/goals")
async def mp_goals(jeweller_id: str = "", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    return _shield(admin, await _goals(db, jeweller_id or None), ("name",))


# ── Master: platform-wide lists ──────────────────────────────────────────────
@api.get("/master/v3/orders")
async def mp_orders(jeweller_id: str = "", side: str = "all", search: str = "", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    types = BUY_TYPES if side == "buy" else (["redemption"] if side == "redeem" else ORDER_TYPES)
    q = select(Transaction, Customer, Jeweller.business_name).join(Customer, Customer.id == Transaction.customer_id).join(
        Jeweller, Jeweller.id == Transaction.jeweller_id).where(Transaction.type.in_(types))
    if jeweller_id:
        q = q.where(Transaction.jeweller_id == jeweller_id)
    if search:
        q = q.where(Transaction.invoice_no.ilike(f"%{search}%") if _no_customers(admin) else or_(cust_search(search), Transaction.invoice_no.ilike(f"%{search}%")))
    return _shield(admin, [_order_row(t, c) | {"shop": shop, "jeweller_id": t.jeweller_id} for t, c, shop in (await db.execute(q.order_by(desc(Transaction.created_at)).limit(500))).all()])


@api.get("/master/v3/orders/{txn_id}/bill")
async def mp_bill(txn_id: str, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    t = (await db.execute(select(Transaction).where(Transaction.id == txn_id))).scalar_one_or_none()
    if not t:
        raise HTTPException(404, "Order not found")
    j = (await db.execute(select(Jeweller).where(Jeweller.id == t.jeweller_id))).scalar_one()
    return await jp_bill(txn_id, j, db)


@api.get("/master/v3/kyc")
async def mp_kyc(status: str = "pending", admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    q = select(Customer, Jeweller.business_name).join(Jeweller, Jeweller.id == Customer.jeweller_id)
    if status != "all":
        q = q.where(Customer.kyc_status == status)
    return [customer_row(c) | {"shop": shop} for c, shop in (await db.execute(q.order_by(desc(Customer.created_at)).limit(300))).all()]


@api.post("/master/v3/kyc/{cid}/decide")
async def mp_kyc_decide(cid: str, approve: bool, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    c = (await db.execute(select(Customer).where(Customer.id == cid))).scalar_one_or_none()
    if not c:
        raise HTTPException(404, "Customer not found")
    if c.kyc_status != "pending":
        raise HTTPException(400, "KYC has not been submitted or is already decided")
    _kyc_decided(c, dict(c.kyc_data or {}), approve, f"{admin.name or admin.username} (Master)")
    await audit(db, "master", admin, "kyc." + c.kyc_status, _cname(c), jeweller_id=c.jeweller_id)
    await db.commit()
    return customer_row(c)


@api.get("/master/v3/gifts")
async def mp_gifts(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    out = []
    for j in (await db.execute(select(Jeweller))).scalars().all():
        out += [g | {"shop": j.business_name} for g in await jp_gifts(j, db)]
    return _shield(admin, sorted(out, key=lambda g: g["created_at"], reverse=True))


@api.get("/master/v3/referrals")
async def mp_refs(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    out = []
    for j in (await db.execute(select(Jeweller))).scalars().all():
        out += [r | {"shop": j.business_name} for r in (await jp_referrals(j, db))["referrals"]]
    return _shield(admin, sorted(out, key=lambda r: r["joined"], reverse=True))


@api.get("/master/v3/redemptions")
async def mp_redemptions(status: str = "all", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    q = select(Pickup, Customer, Jeweller.business_name).join(Customer, Customer.id == Pickup.customer_id).join(Jeweller, Jeweller.id == Pickup.jeweller_id)
    if status != "all":
        q = q.where(Pickup.status == status)
    return _shield(admin, [{"id": p.id, "shop": shop, "customer": _cname(c), "phone": c.phone, "item": p.item, "grams": r4(p.grams),
             "making_charges": r2(p.making_charges or 0), "status": p.status, "created_at": p.created_at.isoformat() if p.created_at else "",
             "collected_at": p.collected_at.isoformat() if p.collected_at else None}
            for p, c, shop in (await db.execute(q.order_by(desc(Pickup.created_at)).limit(300))).all()])


@api.get("/master/v3/settlement")
async def mp_settlement(range: str = "30d", start: str = "", end: str = "", admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    s_, e_ = _range_bounds(range, start, end)
    rows = (await db.execute(select(Transaction).where(Transaction.type.in_(BUY_TYPES), Transaction.status == "completed",
                                                       Transaction.created_at >= s_, Transaction.created_at < e_))).scalars().all()
    shops = {j.id: {"id": j.id, "shop": j.business_name, "orders": 0, "collected": 0.0, "gst": 0.0, "metal_cost": 0.0,
                    "commission": 0.0, "gold_g": 0.0, "silver_g": 0.0} for j in (await db.execute(select(Jeweller))).scalars().all()}
    for t in rows:
        x = shops.get(t.jeweller_id)
        if not x:
            continue
        comm = (t.extra or {}).get("commission") or 0
        x["orders"] += 1
        x["collected"] += t.total or 0
        x["gst"] += t.gst or 0
        x["commission"] += comm
        x["metal_cost"] += (t.amount or 0) - comm
        x[f"{_txn_metal(t)}_g"] += t.grams or 0
    out = []
    for x in shops.values():
        for k in ("collected", "gst", "metal_cost", "commission"):
            x[k] = r2(x[k])
        x["gold_g"], x["silver_g"] = r4(x["gold_g"]), r4(x["silver_g"])
        x["payable"] = x["commission"]
        out.append(x)
    return {"range": {"from": s_.isoformat(), "to": e_.isoformat()}, "shops": sorted(out, key=lambda r: -r["collected"]),
            "totals": {k: r2(sum(x[k] for x in out)) for k in ("collected", "gst", "metal_cost", "commission")}}


@api.get("/master/v3/pricing")
async def mp_pricing(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    out = []
    for j in (await db.execute(select(Jeweller).order_by(Jeweller.created_at))).scalars().all():
        out.append({"id": j.id, "shop": j.business_name, "status": j.status, "gold_commission_per_g": j.gold_commission_per_g or 0,
                    "silver_commission_per_g": j.silver_commission_per_g or 0, "gold_buy": gold_rate(j.id)[0], "silver_buy": silver_rate(j.id)[0],
                    "gold22_commission_per_g": j.gold22_commission_per_g or 0, "gold18_commission_per_g": j.gold18_commission_per_g or 0,
                    "karats": karat_rates(j.id)})
    return {"price": price_payload(), "shops": out}


@api.put("/master/v3/pricing/{jid}")
async def mp_pricing_set(jid: str, body: CommissionUpdate, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    check_commission_page(j, body, need_was=True)
    apply_commission(j, body)
    j.gold_buy_markup_pct = j.silver_buy_markup_pct = 0.0
    await audit(db, "master", admin, "pricing.update", j.business_name, body.model_dump(), j.id)
    await db.commit()
    cache_margins(j)
    return {"ok": True}


# ═══════════════════ APP STUDIO (white-label apps) ══════════════════════════════
# ─── Security & controls (Master) ──────────────────────────────────────────────
class ControlsUpdate(BaseModel):
    rates: bool = True
    booking: bool = True
    freeze_guard: bool = True  # pause buying when rates stop moving during market hours
    min_investment: float = Field(default=500, ge=10, le=100000)
    max_investment: float = Field(default=500000, ge=100, le=10000000)
    daily_limit: float = Field(default=500000, ge=100, le=50000000)
    shops: dict = {}


class RateSideBody(BaseModel):
    side: str


@api.put("/master/rate-side")
async def ms_rate_side(body: RateSideBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    side = body.side.lower().strip()
    if side not in RATE_SIDES:
        raise HTTPException(400, "Choose ask, bid, mid or last")
    RATE_SIDE["v"] = side
    await _setting("rate_side", side)
    await audit(db, "master", admin, "rates.price_side", "platform", {"side": side}, None)
    await db.commit()
    return {"price_side": side}


@api.get("/master/v3/controls")
async def mc_get(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    js = (await db.execute(select(Jeweller).order_by(Jeweller.created_at))).scalars().all()
    return {"global": CONTROLS["global"], "shops": [{"id": j.id, "name": j.business_name, "status": j.status,
            "rates": CONTROLS["shops"].get(j.id, {}).get("rates", True), "booking": CONTROLS["shops"].get(j.id, {}).get("booking", True),
            "kyc_buy": CONTROLS["shops"].get(j.id, {}).get("kyc_buy", True),
            "effective": controls_for(j.id)} for j in js]}


@api.put("/master/v3/controls")
async def mc_put(body: ControlsUpdate, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    if body.max_investment < body.min_investment:
        raise HTTPException(400, "Maximum purchase must be more than the minimum investment")
    if body.daily_limit < body.max_investment:
        raise HTTPException(400, "Daily limit must be at least the maximum purchase per order")
    CONTROLS["global"] = {"rates": body.rates, "booking": body.booking, "freeze_guard": body.freeze_guard, "min_investment": r2(body.min_investment),
                          "max_investment": r2(body.max_investment), "daily_limit": r2(body.daily_limit)}
    CONTROLS["shops"] = {k: {"rates": bool(v.get("rates", True)), "booking": bool(v.get("booking", True)), "kyc_buy": bool(v.get("kyc_buy", True))} for k, v in body.shops.items()}
    # Apply freeze_guard change immediately without waiting for the next market tick
    was_frozen = RATE_MOVE.get("frozen", False)
    RATE_MOVE["frozen"] = rates_frozen()
    if was_frozen and not RATE_MOVE["frozen"] and RATE_FEED["source"] == "offline" and PRICE.get("real"):
        RATE_FEED.update(source="mt5", error="")
    elif RATE_MOVE["frozen"] and RATE_FEED["source"] == "mt5":
        RATE_FEED.update(source="offline", error="Rates have not moved during market hours. Buying is paused until rates update.")
    await _setting("platform_controls", json.dumps(CONTROLS))
    await audit(db, "master", admin, "controls.update", "platform", CONTROLS, None)
    await db.commit()
    schedule_broadcast()
    return {"ok": True, "global": CONTROLS["global"]}


# ─── Referral reward (per shop) ────────────────────────────────────────────────
async def referral_reward(jid):
    v = await _setting(f"referral_reward:{jid}")
    return float(v) if v else 50.0


class RewardUpdate(BaseModel):
    amount: float = Field(ge=0, le=10000)


@api.get("/jeweller/v3/referral-reward")
async def jr_get(jeweller: Jeweller = Depends(get_current_jeweller)):
    return {"amount": await referral_reward(jeweller.id)}


@api.put("/jeweller/v3/referral-reward")
async def jr_put(body: RewardUpdate, jeweller: Jeweller = Depends(get_current_jeweller)):
    await _setting(f"referral_reward:{jeweller.id}", str(r2(body.amount)))
    return {"amount": r2(body.amount)}


@api.get("/referral-reward")
async def jr_public(request: Request, tenant: str = ""):
    return {"amount": await referral_reward(tenant or request.headers.get("x-tenant-id", ""))}


# ─── Redeem grams: customer requests, shop accepts ─────────────────────────────
class RedeemGrams(BaseModel):
    grams: float = Field(ge=1)
    form: str = Field("coin", pattern="^(coin|bar)$")
    metal: str = "gold"


@api.post("/redeem-requests")
async def rr_create(body: RedeemGrams, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    _old_redeem_closed(customer)
    grams = r4(body.grams)
    j = (await db.execute(select(Jeweller).where(Jeweller.id == customer.jeweller_id))).scalar_one_or_none()
    is_silver = body.metal == "silver"
    user_bal = (customer.silver_grams or 0) if is_silver else (customer.gold_grams or 0)
    min_g = 10.0 if is_silver else max(1.0, (j.min_redemption_grams if j else 1.0) or 1.0)
    if grams < min_g:
        raise HTTPException(400, f"Minimum redemption is {min_g:g}g")
    require_redeem_kyc(customer)
    if grams > user_bal:
        raise HTTPException(400, f"You have only {r4(user_bal)}g in your vault")
    open_req = (await db.execute(select(Pickup.id).where(Pickup.customer_id == customer.id, Pickup.status == "requested"))).first()
    if open_req:
        raise HTTPException(409, "You already have a redemption request waiting for the store")
    metal_name = "999 Pure Silver" if is_silver else "24K Gold"
    form_name = "Bar" if body.form == "bar" else "Coin"
    p = Pickup(id=str(uuid.uuid4()), customer_id=customer.id, jeweller_id=customer.jeweller_id, transaction_id=None,
               item=f"{grams:g}g {metal_name} {form_name}", grams=grams, otp=f"{secrets.randbelow(1_000_000):06d}", status="requested")
    db.add(p)
    await db.commit()
    return {"id": p.id, "grams": grams, "status": "requested", "item": p.item}


@api.get("/jeweller/v3/redeem-requests")
async def rr_list(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(Pickup, Customer).join(Customer, Customer.id == Pickup.customer_id)
            .where(Pickup.jeweller_id == jeweller.id, Pickup.status == "requested").order_by(Pickup.created_at))).all()
    return [{"id": p.id, "grams": p.grams, "item": p.item, "created_at": p.created_at.isoformat() if p.created_at else None,
             "wallet_id": c.wallet_id, "name": _cname(c), "phone": c.phone, "balance": r4(c.gold_grams or 0)} for p, c in rows]


@api.post("/jeweller/v3/redeem-requests/{rid}/{action}")
async def rr_act(rid: str, action: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    p = (await db.execute(select(Pickup).where(Pickup.id == rid, Pickup.jeweller_id == jeweller.id, Pickup.status == "requested"))).scalar_one_or_none()
    if not p:
        raise HTTPException(404, "Request not found or already handled")
    if action == "reject":
        p.status = "cancelled"
        await db.commit()
        return {"ok": True, "status": "cancelled"}
    if action != "accept":
        raise HTTPException(400, "Unknown action")
    c = (await db.execute(select(Customer).where(Customer.id == p.customer_id))).scalar_one()
    is_silver = "Silver" in (p.item or "")
    if is_silver:
        if p.grams > (c.silver_grams or 0):
            raise HTTPException(400, f"Customer now has only {r4(c.silver_grams or 0)}g silver")
        c.silver_grams = r4(c.silver_grams - p.grams)
        rate = silver_rate(jeweller.id)[0]
        method = "vault_silver"
    else:
        if p.grams > (c.gold_grams or 0):
            raise HTTPException(400, f"Customer now has only {r4(c.gold_grams or 0)}g gold")
        avg = (c.invested / c.gold_grams) if c.gold_grams else 0
        c.gold_grams = r4(c.gold_grams - p.grams)
        c.invested = r2((c.invested or 0) - avg * p.grams)
        rate = gold_rate(jeweller.id)[0]
        method = "vault_gold"

    txn = Transaction(id=str(uuid.uuid4()), invoice_no=invoice_no(), customer_id=c.id, jeweller_id=jeweller.id, type="redemption",
                      metal="silver" if is_silver else "gold",
                      grams=p.grams, rate=rate, amount=r2(p.grams * rate), gst=0, total=0, method=method, status="processing",
                      note=f"{p.item} · Accepted by store", extra={"item": p.item, "metal": "silver" if is_silver else "gold"})
    db.add(txn)
    await db.flush()
    p.transaction_id, p.status = txn.id, "pending"
    await db.commit()
    return {"ok": True, "status": "pending"}



# ─── MPIN on the server ───────────────────────────────────────────────────────
# The app used to keep the MPIN only on the phone, so every new login asked the customer to create it again and the
# server could not ask for it before a redemption. Now the server keeps a hash: the same MPIN works after a new login
# or on a new phone, and money-out actions are checked here, where a modified app cannot skip the check.
MPIN_MAX_FAILS = 5         # wrong tries before the MPIN locks
MPIN_LOCK_MIN = 15         # first lock; doubles after every further 5 wrong tries, up to one day
MPIN_FRESH_OTP_MIN = 10    # an OTP login this recent may replace a forgotten MPIN
REDEEM_COOLOFF_H = 24      # after a forgotten MPIN is replaced using OTP, nothing can be redeemed for this long
CUSTOMER_SESSION_DAYS = 90


def _mpin_secret(cid: str, pin: str) -> bytes:
    """What bcrypt hashes: a keyed digest, so a copy of the database alone is not enough to try all 10,000 MPINs."""
    return _b64.b64encode(hmac.new(JWT_SECRET.encode(), f"mpin:{cid}:{pin}".encode(), hashlib.sha256).digest())


def _mpin_weak(pin: str) -> bool:
    return len(set(pin)) == 1 or pin in "0123456789" or pin in "9876543210"


def _aware(dt):
    return dt if dt is None or dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _wait_text(secs: float) -> str:
    mins = max(1, math.ceil(secs / 60))
    if mins < 90:
        return f"{mins} minute{'' if mins == 1 else 's'}"
    return f"{math.ceil(mins / 60)} hours"


def _ist_text(dt) -> str:
    return _aware(dt).astimezone(inv.IST).strftime("%d %b, %I:%M %p")


def _mpin_state(c) -> dict:
    hold = _aware(getattr(c, "redeem_hold_until", None))
    return {"has_mpin": bool(getattr(c, "mpin_hash", None)),
            "mpin_set_at": _aware(c.mpin_set_at).isoformat() if getattr(c, "mpin_set_at", None) else None,  # always with a time zone
            "redeem_hold_until": hold.isoformat() if hold and hold > now_utc() else None}


def _otp_fresh(creds) -> bool:
    """True when this session began with an OTP login in the last few minutes (refreshing a session keeps the old time)."""
    p = decode_token(creds, "customer")
    at = p.get("otp_at") or p.get("iat")  # sessions older than otp_at were always started by an OTP login
    try:
        return bool(at) and 0 <= now_utc().timestamp() - float(at) <= MPIN_FRESH_OTP_MIN * 60
    except (TypeError, ValueError):
        return False


async def _locked_customer(db, cid: str):
    return (await db.execute(select(Customer).where(Customer.id == cid).with_for_update().execution_options(populate_existing=True))).scalar_one()


async def _mpin_check(db, c, pin: str):
    """c is a locked customer row. Returns when the MPIN is right. A wrong try is counted and saved before the error
    goes out, so closing the app or retrying in parallel cannot win extra guesses."""
    if not c.mpin_hash:
        raise HTTPException(409, "Set your MPIN first: close the app completely and open it again")
    until = _aware(c.mpin_locked_until)
    if until and until > now_utc():
        raise HTTPException(423, f"MPIN is locked after too many wrong tries. Try again in {_wait_text((until - now_utc()).total_seconds())}, or use Forgot MPIN.")
    if await asyncio.to_thread(bcrypt.checkpw, _mpin_secret(c.id, pin), c.mpin_hash.encode()):
        c.mpin_fails, c.mpin_locked_until = 0, None
        return
    c.mpin_fails = (c.mpin_fails or 0) + 1
    if c.mpin_fails % MPIN_MAX_FAILS == 0:
        mins = min(24 * 60, MPIN_LOCK_MIN * 2 ** (c.mpin_fails // MPIN_MAX_FAILS - 1))
        c.mpin_locked_until = now_utc() + timedelta(minutes=mins)
        db.add(Notification(id=str(uuid.uuid4()), customer_id=c.id, type="security", title="MPIN locked",
                            message=f"Your MPIN was entered wrongly {MPIN_MAX_FAILS} times and is locked for {_wait_text(mins * 60)}. If this was not you, contact your store."))
        await db.commit()
        raise HTTPException(423, f"MPIN is locked after {MPIN_MAX_FAILS} wrong tries. Try again in {_wait_text(mins * 60)}, or use Forgot MPIN.")
    left = MPIN_MAX_FAILS - c.mpin_fails % MPIN_MAX_FAILS
    await db.commit()
    raise HTTPException(400, f"Incorrect MPIN. {left} {'try' if left == 1 else 'tries'} left")


class MpinBody(BaseModel):
    pin: str = Field(pattern=r"^\d{4}$")


class MpinSet(BaseModel):
    pin: str = Field(pattern=r"^\d{4}$")
    current_pin: Optional[str] = Field(None, pattern=r"^\d{4}$")
    only_if_unset: bool = False  # the app handing over the MPIN an older version kept on the phone: never replaces one


@api.post("/auth/refresh")
async def auth_refresh(customer: Customer = Depends(get_current_customer), creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer)):
    """The app calls this when it starts: a customer who keeps using the app stays signed in (the app itself is still
    locked by MPIN / fingerprint). The time of the OTP login is carried over, so a refreshed session is never 'fresh'."""
    p = decode_token(creds, "customer")
    return {"access_token": make_token(customer.id, "customer", {"jeweller_id": customer.jeweller_id, "otp_at": int(p.get("otp_at") or p.get("iat") or 0)},
                                       days=CUSTOMER_SESSION_DAYS)}


@api.post("/me/mpin")
async def set_mpin(body: MpinSet, customer: Customer = Depends(get_current_customer),
                   creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer), db: AsyncSession = Depends(get_db)):
    """Sets the MPIN. Replacing an existing one needs the current MPIN, or an OTP login made in the last few minutes
    (Forgot MPIN) - and that second way pauses redemption for a day, so a stolen phone or SIM cannot empty the vault."""
    if _mpin_weak(body.pin):
        raise HTTPException(400, "This MPIN is too easy to guess. Avoid 1234 or the same digit four times.")
    c = await _locked_customer(db, customer.id)
    had, forgot = bool(c.mpin_hash), False
    if had and body.only_if_unset:
        return {**_mpin_state(c), "changed": False}
    if had:
        if body.current_pin:
            await _mpin_check(db, c, body.current_pin)
        elif _otp_fresh(creds):
            forgot = True
        else:
            raise HTTPException(409, "To set a new MPIN, sign in again with OTP (Forgot MPIN)")
    c.mpin_hash = (await asyncio.to_thread(bcrypt.hashpw, _mpin_secret(c.id, body.pin), bcrypt.gensalt())).decode()
    c.mpin_set_at, c.mpin_fails, c.mpin_locked_until = now_utc(), 0, None
    if forgot:
        c.redeem_hold_until = now_utc() + timedelta(hours=REDEEM_COOLOFF_H)
        await db.execute(update(RedeemPass).where(RedeemPass.customer_id == c.id, RedeemPass.status == "active").values(status="cancelled"))
        db.add(Notification(id=str(uuid.uuid4()), customer_id=c.id, type="security", title="MPIN changed using OTP",
                            message=f"A new MPIN was set after an OTP login. For your safety, redemption is paused until {_ist_text(c.redeem_hold_until)}. If this was not you, contact your store now."))
    elif had:
        db.add(Notification(id=str(uuid.uuid4()), customer_id=c.id, type="security", title="MPIN changed",
                            message="Your app MPIN was changed. If this was not you, contact your store now."))
    await audit(db, "customer", c, "mpin.forgot_reset" if forgot else "mpin.change" if had else "mpin.set", c.wallet_id, None, c.jeweller_id)
    await db.commit()
    return {**_mpin_state(c), "changed": True}


@api.post("/me/mpin/verify")
async def verify_mpin(body: MpinBody, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """Used by the app lock after a new login or on a new phone: the customer types the MPIN they already have."""
    c = await _locked_customer(db, customer.id)
    await _mpin_check(db, c, body.pin)
    await db.commit()
    return {"ok": True, **_mpin_state(c)}


# ─── Redeem pass: MPIN in the app → one-time QR → store confirms → vault is debited ─────────────────────────────────
# 1. Customer picks what to collect and types the MPIN. The server checks MPIN, KYC and balance and issues a pass.
#    Nothing is taken from the vault yet.
# 2. The app shows a QR / 10-character code that lives for 10 minutes. Only its hash is stored. A new code needs the
#    MPIN again, and replaces the old one.
# 3. The store scans or types the code in the Shop Panel, sees who and what, and confirms. Only then, in one database
#    transaction with both rows locked, is the pass marked used and the metal taken out. A pass works once.
PASS_TTL_H = 24            # a pass that is not collected simply lapses; nothing was taken
PASS_CODE_TTL_MIN = 10     # life of one QR / code
PASS_CODE_LEN = 10
PASS_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"  # no 0/O/1/I: easy to read out and type
PASS_QR_PREFIX = "VRP1:"
PASS_MAX_ATTEMPTS = 5      # wrong codes against one pass before it is cancelled
PASS_SHOP_FAILS = 8        # wrong codes from one shop login ...
PASS_SHOP_WINDOW = 600     # ... within this many seconds pause code entry for that shop
_PASS_FAILS: dict = {}     # jeweller id -> times of recent wrong codes (the API runs as one process)
PASS_COINS = (1, 2, 5, 10)


def _pass_new_code() -> str:
    return "".join(secrets.choice(PASS_ALPHABET) for _ in range(PASS_CODE_LEN))


def _pass_norm(raw: str) -> str:
    """Accepts what a scanner or a person types: the QR text, or the code with or without the dash / spaces."""
    s = (raw or "").strip().upper()
    if s.startswith(PASS_QR_PREFIX):
        s = s[len(PASS_QR_PREFIX):]
    return "".join(ch for ch in s if ch in PASS_ALPHABET)


def _pass_hash(code: str) -> str:
    return hmac.new(JWT_SECRET.encode(), f"redeem-pass:{code}".encode(), hashlib.sha256).hexdigest()


def _pass_live(p) -> bool:
    """Marks a lapsed pass as expired. True while the pass can still be used."""
    if p.status == "active" and _aware(p.expires_at) <= now_utc():
        p.status = "expired"
    return p.status == "active"


def _pass_out(p, code: str = None) -> dict:
    d = {"id": p.id, "ref": p.ref, "kind": p.kind, "metal": p.metal, "grams": r4(p.grams or 0), "item": p.item,
         "making_charges": r2(p.making_charges or 0), "status": p.status, "tenant": p.jeweller_id,
         "created_at": p.created_at.isoformat() if p.created_at else None,
         "expires_at": _aware(p.expires_at).isoformat() if p.expires_at else None,
         "used_at": p.used_at.isoformat() if p.used_at else None}
    if code:
        d.update({"code": f"{code[:5]}-{code[5:]}", "qr": PASS_QR_PREFIX + code,
                  "code_expires_at": _aware(p.code_expires_at).isoformat(), "code_ttl": PASS_CODE_TTL_MIN * 60})
    return d


def _redeem_hold(c):
    until = _aware(getattr(c, "redeem_hold_until", None))
    if until and until > now_utc():
        raise HTTPException(409, f"For your safety, redemption is paused until {_ist_text(until)} because your MPIN was reset with OTP. "
                                 "Need it sooner? Visit the store with your ID.")


def _old_redeem_closed(c):
    """Apps that know the MPIN + QR pass must use it: the older routes do not ask for the MPIN."""
    if getattr(c, "mpin_hash", None):
        raise HTTPException(409, "Please update the app to redeem. Redemption now needs your MPIN and a QR pass.")


class PassCreate(BaseModel):
    pin: str = Field(pattern=r"^\d{4}$")
    kind: str = Field(pattern="^(grams|coin|product)$")
    metal: str = Field("gold", pattern="^(gold|silver)$")
    grams: Optional[float] = Field(None, gt=0, le=100000)
    form: str = Field("coin", pattern="^(coin|bar)$")
    coin_grams: Optional[float] = None
    product_id: Optional[str] = None


async def _pass_item(db, c, j, body):
    """What the pass is for -> (metal, grams of fine metal, item name, making charges, product id). Same rules as before."""
    min_gold = max(1.0, (j.min_redemption_grams if j else 1.0) or 1.0)
    if body.kind == "grams":
        if not body.grams:
            raise HTTPException(400, "Enter how many grams you want to redeem")
        silver = body.metal == "silver"
        grams, min_g = r4(body.grams), (10.0 if silver else min_gold)
        if grams < min_g:
            raise HTTPException(400, f"Minimum redemption is {min_g:g}g")
        return body.metal, grams, f"{grams:g}g {'999 Pure Silver' if silver else '24K Gold'} {'Bar' if body.form == 'bar' else 'Coin'}", 0.0, None
    if body.kind == "coin":
        if body.coin_grams not in PASS_COINS:
            raise HTTPException(400, "Invalid coin denomination")
        if body.coin_grams < min_gold:
            raise HTTPException(400, f"Minimum redemption is {min_gold:g}g for your jeweller")
        return "gold", float(body.coin_grams), f"{body.coin_grams:g}g 24K Gold Coin", 250.0, None
    p = (await db.execute(select(Product).where(Product.id == body.product_id, Product.jeweller_id == c.jeweller_id))).scalar_one_or_none()
    if not p or p.is_active is False:
        raise HTTPException(404, "Product not found")
    if p.purity == "999":
        raise HTTPException(400, "Silver items can be bought at the store; they cannot be redeemed from your gold vault")
    grams = r4(p.grams * PURITY_PCT.get(p.purity, PURITY_PCT["22K"]) / 100)  # 24K-equivalent fine gold
    if grams < min_gold:
        raise HTTPException(400, f"Minimum redemption is {min_gold:g}g for your jeweller")
    return "gold", grams, p.name, float(product_making(p, gold_rate(c.jeweller_id)[0])[1] or 0), p.id


@api.post("/redeem-passes")
async def pass_create(body: PassCreate, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    c = await _locked_customer(db, customer.id)
    require_redeem_kyc(c)
    _redeem_hold(c)
    j = (await db.execute(select(Jeweller).where(Jeweller.id == c.jeweller_id))).scalar_one_or_none()
    metal, grams, item, making, product_id = await _pass_item(db, c, j, body)
    have = (c.silver_grams if metal == "silver" else c.gold_grams) or 0
    if grams > have + 1e-9:
        raise HTTPException(400, f"You have only {r4(have)}g {metal} in your vault")
    await _mpin_check(db, c, body.pin)  # last: every wrong MPIN is counted, every right one clears the count
    # one open pass per customer: a new one replaces the old
    await db.execute(update(RedeemPass).where(RedeemPass.customer_id == c.id, RedeemPass.status == "active").values(status="cancelled"))
    code, now = _pass_new_code(), now_utc()
    p = RedeemPass(id=str(uuid.uuid4()), ref="RP-" + "".join(secrets.choice(PASS_ALPHABET) for _ in range(6)), customer_id=c.id,
                   jeweller_id=c.jeweller_id, kind=body.kind, metal=metal, grams=grams, item=item, product_id=product_id,
                   making_charges=making, code_hash=_pass_hash(code), code_expires_at=now + timedelta(minutes=PASS_CODE_TTL_MIN),
                   attempts=0, status="active", expires_at=now + timedelta(hours=PASS_TTL_H), created_at=now)
    db.add(p)
    await audit(db, "customer", c, "redeem.pass.create", p.ref, {"item": item, "grams": grams, "metal": metal}, c.jeweller_id)
    await db.commit()
    return _pass_out(p, code)


@api.get("/redeem-passes")
async def pass_list(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(RedeemPass).where(RedeemPass.customer_id == customer.id).order_by(desc(RedeemPass.created_at)).limit(20))).scalars().all()
    changed = [p for p in rows if p.status == "active" and not _pass_live(p)]
    if changed:
        await db.commit()
    return [_pass_out(p) for p in rows]


async def _my_pass(db, customer, pid: str, lock: bool = False):
    q = select(RedeemPass).where(RedeemPass.id == pid, RedeemPass.customer_id == customer.id)
    p = (await db.execute(q.with_for_update() if lock else q)).scalar_one_or_none()
    if not p:
        raise HTTPException(404, "Redeem pass not found")
    return p


@api.get("/redeem-passes/{pid}")
async def pass_get(pid: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """The app polls this while the QR is on screen, to show 'collected' the moment the store confirms."""
    p = await _my_pass(db, customer, pid)
    if p.status == "active" and not _pass_live(p):
        await db.commit()
    out = _pass_out(p)
    out["code_active"] = bool(p.status == "active" and p.code_expires_at and _aware(p.code_expires_at) > now_utc())
    if p.status == "used" and p.transaction_id:
        t = (await db.execute(select(Transaction).where(Transaction.id == p.transaction_id))).scalar_one_or_none()
        out["invoice_no"] = t.invoice_no if t else ""
    return out


@api.post("/redeem-passes/{pid}/code")
async def pass_new_code(pid: str, body: MpinBody, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """A fresh QR for an open pass (the old one stops working). Needs the MPIN every time."""
    c = await _locked_customer(db, customer.id)
    p = await _my_pass(db, customer, pid, lock=True)
    if not _pass_live(p):
        await db.commit()
        raise HTTPException(409, f"This pass is {p.status}. Start a new redemption.")
    await _mpin_check(db, c, body.pin)
    code = _pass_new_code()
    p.code_hash, p.code_expires_at, p.attempts = _pass_hash(code), now_utc() + timedelta(minutes=PASS_CODE_TTL_MIN), 0
    await db.commit()
    return _pass_out(p, code)


@api.delete("/redeem-passes/{pid}")
async def pass_cancel(pid: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    p = await _my_pass(db, customer, pid, lock=True)
    if p.status == "used":
        raise HTTPException(409, "This pass was already used at the store")
    if p.status == "active":
        p.status, p.code_hash = "cancelled", ""
    await db.commit()
    return _pass_out(p)


# ── Shop Panel side ──
class PassCode(BaseModel):
    code: str = Field(min_length=4, max_length=80)


def _pass_shop_guard(jid: str):
    recent = [t for t in _PASS_FAILS.get(jid, []) if time.time() - t < PASS_SHOP_WINDOW]
    _PASS_FAILS[jid] = recent
    if len(recent) >= PASS_SHOP_FAILS:
        raise HTTPException(429, f"Too many wrong codes. Code entry is paused for {_wait_text(PASS_SHOP_WINDOW - (time.time() - recent[0]))}.")


async def _pass_shop_fail(db, jeweller):
    fails = _PASS_FAILS.setdefault(jeweller.id, [])
    fails.append(time.time())
    if len(fails) == PASS_SHOP_FAILS:
        await _shop_alert(db, jeweller.id, "Many wrong redeem codes were entered",
                          f"{PASS_SHOP_FAILS} wrong redeem codes were entered in your panel within {PASS_SHOP_WINDOW // 60} minutes, so code entry is paused for a few minutes. "
                          "If this was not your staff, change your panel password.")
        await audit(db, "jeweller", jeweller, "redeem.pass.wrong_codes", "", {"count": PASS_SHOP_FAILS}, jeweller.id)


def _pass_shop_out(p, c, invoice: str = "") -> dict:
    have = ((c.silver_grams if p.metal == "silver" else c.gold_grams) or 0) if c else 0
    left = int((_aware(p.code_expires_at) - now_utc()).total_seconds()) if p.code_expires_at else 0
    return {**_pass_out(p), "code_seconds_left": max(0, left), "used_by": p.used_by or "", "invoice_no": invoice,
            "balance": r4(have), "balance_after": r4(max(0.0, have - (p.grams or 0))), "enough": have + 1e-9 >= (p.grams or 0),
            "customer": {"name": _cname(c),
                         "phone": c.phone if c else "", "wallet_id": c.wallet_id if c else "", "kyc_status": c.kyc_status if c else "",
                         "photo_url": ((c.profile or {}) if c and isinstance(c.profile, dict) else {}).get("photo_url", "")}}


@api.post("/jeweller/v3/redeem-pass/lookup")
async def pass_lookup(body: PassCode, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Step 1 at the counter: the scanned / typed code shows who the customer is and what they came for. Changes nothing."""
    _pass_shop_guard(jeweller.id)
    code = _pass_norm(body.code)
    p = None
    if len(code) == PASS_CODE_LEN:
        p = (await db.execute(select(RedeemPass).where(RedeemPass.jeweller_id == jeweller.id, RedeemPass.code_hash == _pass_hash(code))
                              .order_by(desc(RedeemPass.created_at)).limit(1))).scalar_one_or_none()
    if not p:
        await _pass_shop_fail(db, jeweller)
        await db.commit()
        raise HTTPException(404, "No redeem pass matches this code. Ask the customer to open the pass in their app and show the code again.")
    if not _pass_live(p):
        await db.commit()
        raise HTTPException(409, f"This pass is {p.status}. Ask the customer to start a new redemption in the app.")
    if _aware(p.code_expires_at) <= now_utc():
        raise HTTPException(410, "This code has expired. Ask the customer to tap 'Show new code' in the app.")
    c = (await db.execute(select(Customer).where(Customer.id == p.customer_id))).scalar_one_or_none()
    return _pass_shop_out(p, c)


@api.post("/jeweller/v3/redeem-pass/{pid}/confirm")
async def pass_confirm(pid: str, body: PassCode, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Step 2: hand over and debit the vault, in one transaction. The pass and the customer are locked, so a double
    click, two counters or a replayed request can never debit twice."""
    _pass_shop_guard(jeweller.id)
    p = (await db.execute(select(RedeemPass).where(RedeemPass.id == pid, RedeemPass.jeweller_id == jeweller.id).with_for_update())).scalar_one_or_none()
    if not p:
        raise HTTPException(404, "Redeem pass not found")
    if p.status == "used":  # the same click arriving twice: answer the same, change nothing
        t = (await db.execute(select(Transaction).where(Transaction.id == p.transaction_id))).scalar_one_or_none()
        c = (await db.execute(select(Customer).where(Customer.id == p.customer_id))).scalar_one_or_none()
        return {"ok": True, "already": True, "pass": _pass_shop_out(p, c, t.invoice_no if t else "")}
    if not _pass_live(p):
        await db.commit()
        raise HTTPException(409, f"This pass is {p.status}. Ask the customer to start a new redemption in the app.")
    code = _pass_norm(body.code)
    if not p.code_hash or not hmac.compare_digest(p.code_hash, _pass_hash(code)):
        p.attempts = (p.attempts or 0) + 1
        if p.attempts >= PASS_MAX_ATTEMPTS:
            p.status, p.code_hash = "cancelled", ""
        await _pass_shop_fail(db, jeweller)
        await db.commit()
        raise HTTPException(400, "The code does not match this pass. Scan the customer's QR again.")
    if _aware(p.code_expires_at) <= now_utc():
        raise HTTPException(410, "This code has expired. Ask the customer to tap 'Show new code' in the app.")
    c = await _locked_customer(db, p.customer_id)
    if (c.status or "active") != "active":
        raise HTTPException(409, "This customer's account is not active")
    try:
        require_redeem_kyc(c)
    except HTTPException:
        raise HTTPException(409, "This customer's KYC is not approved any more. They must complete KYC in the app first.")
    silver = p.metal == "silver"
    have = (c.silver_grams if silver else c.gold_grams) or 0
    if p.grams > have + 1e-9:
        raise HTTPException(409, f"The customer now has only {r4(have)}g {p.metal} in the vault. Nothing was deducted.")
    if silver:
        c.silver_grams = r4(max(0.0, have - p.grams))
        rate = silver_rate(jeweller.id)[0]
    else:
        avg = (c.invested / have) if have > 0 else 0
        c.gold_grams = r4(max(0.0, have - p.grams))
        c.invested = r2(max(0.0, (c.invested or 0) - avg * p.grams))
        rate = gold_rate(jeweller.id)[0]
    by = jeweller.owner_name or jeweller.business_name or ""
    txn = Transaction(id=str(uuid.uuid4()), invoice_no=invoice_no(), customer_id=c.id, jeweller_id=jeweller.id, type="redemption",
                      metal=p.metal, grams=p.grams, rate=rate, amount=r2(p.grams * rate), gst=0, total=r2(p.making_charges or 0),
                      method="vault_silver" if silver else "vault_gold", status="completed", note=f"{p.item} · Collected at store",
                      extra={"item": p.item, "metal": p.metal, "making_charges": r2(p.making_charges or 0), "pass_ref": p.ref, "approved_by": by})
    db.add(txn)
    await db.flush()
    p.status, p.transaction_id, p.used_at, p.used_by, p.code_hash = "used", txn.id, now_utc(), by[:100], ""
    db.add(Notification(id=str(uuid.uuid4()), customer_id=c.id, type="vault", title=f"{p.grams:g} g {p.metal} collected at the store",
                        message=f"You collected {p.item} at {jeweller.business_name}. {p.grams:g} g {p.metal} left your vault (pass {p.ref}, invoice {txn.invoice_no}). "
                                "Not you? Contact the store immediately."))
    await audit(db, "jeweller", jeweller, "redeem.pass.confirm", p.ref,
                {"customer": c.wallet_id, "item": p.item, "grams": p.grams, "metal": p.metal, "invoice": txn.invoice_no}, jeweller.id)
    await db.commit()
    return {"ok": True, "already": False, "transaction": txn_dict(txn), "pass": _pass_shop_out(p, c, txn.invoice_no)}


@api.get("/jeweller/v3/redeem-passes")
async def pass_shop_list(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Open passes (customers who may walk in) and the latest ones handed over. Never contains a code."""
    rows = (await db.execute(select(RedeemPass, Customer).join(Customer, Customer.id == RedeemPass.customer_id)
            .where(RedeemPass.jeweller_id == jeweller.id, RedeemPass.status.in_(("active", "used")),
                   RedeemPass.created_at >= now_utc() - timedelta(days=7))
            .order_by(desc(RedeemPass.created_at)).limit(60))).all()
    out = {"open": [], "done": []}
    for p, c in rows:
        if p.status == "active" and _aware(p.expires_at) <= now_utc():
            continue
        row = {"id": p.id, "ref": p.ref, "item": p.item, "grams": r4(p.grams or 0), "metal": p.metal, "status": p.status,
               "name": _cname(c), "wallet_id": c.wallet_id,
               "created_at": p.created_at.isoformat() if p.created_at else None, "used_at": p.used_at.isoformat() if p.used_at else None,
               "used_by": p.used_by or ""}
        out["open" if p.status == "active" else "done"].append(row)
    out["done"] = out["done"][:15]
    return out


# ─── MT5 cover: customer buys are booked as BUY orders on the MT5 account ─────
import httpx
MT5_LOCK = asyncio.Lock()
MT5_DEFAULT_CFG = {"enabled": True, "gold_lot_g": 100.0, "silver_lot_g": 100.0, "min_volume": 0.1, "step": 0.1, "max_volume": 10.0,
                   "gold_symbol": "", "silver_symbol": ""}  # empty symbol = same as the live-rate symbol


def mt5_book_symbol(cfg, metal):
    s = _current_contract(cfg.get("silver_symbol" if metal == "silver" else "gold_symbol"))
    return s or (MT5_SILVER_SYMBOL if metal == "silver" else MT5_GOLD_SYMBOL)
MT5_RETRY_AFTER = 300  # after a failed order, wait 5 min before auto-trying again (manual retry is immediate)
MT5_LAST_FAIL = {"gold": 0.0, "silver": 0.0}
MT5_TASKS = set()  # keep references so booking tasks are not garbage-collected


def _mt5_base():
    u = MT5_RATES_URL.rstrip("/")
    return u[:-len("/rates")] if u.endswith("/rates") else u


async def mt5_cfg():
    v = await _setting("mt5_booking_cfg")
    return MT5_DEFAULT_CFG | (json.loads(v) if v else {})


async def mt5_pending():
    v = await _setting("mt5_pending")
    return {"gold": 0.0, "silver": 0.0} | (json.loads(v) if v else {})


def _mt5_auth():
    return ({"X-API-Key": MT5_API_KEY}, {"key": MT5_API_KEY}) if MT5_API_KEY else ({}, {})


async def mt5_trading_locked() -> bool:
    """Hard safety lock for the REAL MT5 account. Locked unless the owner explicitly unlocks it
    (app_settings mt5_trade_lock = 'unlocked'). The Master Panel cannot override this."""
    return (await _setting("mt5_trade_lock") or "locked") != "unlocked"


async def _mt5_place(metal, volume):
    symbol = mt5_book_symbol(await mt5_cfg(), metal)
    if await mt5_trading_locked():
        return symbol, {"success": False, "error": "Bullion cover trading is LOCKED by the owner - no orders are sent to the real account"}
    headers, params = _mt5_auth()
    vol = round(float(volume), 2)
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.post(_mt5_base() + "/order", params=params, headers=headers,
                              json={"symbol": symbol, "type": "BUY", "volume": vol})
    try:
        d = r.json()
    except ValueError:
        d = {"error": f"Bullion desk server answered {r.status_code}"}
    return symbol, d


async def mt5_book(metal, add_grams=0.0, trigger="auto"):
    """Add bought grams to the running total and place a BUY once it reaches the minimum lot."""
    async with MT5_LOCK:
        pend = await mt5_pending()
        pend[metal] = r4(pend.get(metal, 0) + add_grams)
        await _setting("mt5_pending", json.dumps(pend))
        cfg = await mt5_cfg()
        if not cfg["enabled"] or not MT5_RATES_URL or await mt5_trading_locked():
            return None
        lot_g = cfg["silver_lot_g" if metal == "silver" else "gold_lot_g"]
        step = cfg.get("step") or 0.1
        volume = round(math.floor(pend[metal] / lot_g / step + 1e-9) * step, 2)
        if volume <= 0 or volume < cfg.get("min_volume", 0.1):
            return None
        if trigger == "auto" and time.time() - MT5_LAST_FAIL[metal] < MT5_RETRY_AFTER:
            return None
        volume = min(volume, round(math.floor(cfg["max_volume"] / step + 1e-9) * step, 2) or cfg["max_volume"])
        grams = r4(volume * lot_g)
        try:
            symbol, d = await _mt5_place(metal, volume)
        except Exception as e:
            symbol, d = "", {"error": f"Bullion server not reachable ({type(e).__name__})"}
        ok = bool(d.get("success"))
        async with AsyncSessionLocal() as db:
            db.add(Mt5Booking(metal=metal, symbol=symbol, volume=volume, grams=grams, trigger=trigger,
                              status="booked" if ok else "failed", ticket=str(d.get("ticket") or ""),
                              price=float(d.get("price") or d.get("price_open") or 0),
                              error="" if ok else str(d.get("error") or d.get("comment") or "Order rejected")[:500]))
            await db.commit()
        if ok:
            MT5_LAST_FAIL[metal] = 0.0
            pend[metal] = r4(max(0.0, pend[metal] - grams))
            await _setting("mt5_pending", json.dumps(pend))
        else:
            MT5_LAST_FAIL[metal] = time.time()
        return ok


def mt5_cover(metal, grams):
    t = asyncio.create_task(_mt5_cover_safe(metal, grams))
    MT5_TASKS.add(t)
    t.add_done_callback(MT5_TASKS.discard)


async def _mt5_cover_safe(metal, grams):
    try:
        await mt5_book(metal, grams)
    except Exception as e:  # a booking problem must never affect the customer's purchase
        logger.warning(f"MT5 booking error: {type(e).__name__}")


class Mt5Cfg(BaseModel):
    enabled: bool = True
    gold_lot_g: float = Field(gt=0, le=100000)
    silver_lot_g: float = Field(gt=0, le=1000000)
    min_volume: float = Field(gt=0, le=1000)
    step: float = Field(gt=0, le=1000)
    max_volume: float = Field(10, gt=0, le=1000)
    gold_symbol: str = Field(default="", max_length=40)
    silver_symbol: str = Field(default="", max_length=40)


@api.get("/master/v3/mt5-bookings")
async def mt5_list(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(Mt5Booking).order_by(desc(Mt5Booking.created_at)).limit(200))).scalars().all()
    return {"config": await mt5_cfg(), "pending": await mt5_pending(), "configured": bool(MT5_RATES_URL), "trading_locked": await mt5_trading_locked(),
            "symbols": {"gold": MT5_GOLD_SYMBOL, "silver": MT5_SILVER_SYMBOL},
            "book_symbols": {"gold": mt5_book_symbol(await mt5_cfg(), "gold"), "silver": mt5_book_symbol(await mt5_cfg(), "silver")},
            "bookings": [{"id": b.id, "metal": b.metal, "symbol": b.symbol, "volume": b.volume, "grams": r4(b.grams), "status": b.status,
                          "ticket": b.ticket, "price": b.price, "error": b.error, "trigger": b.trigger,
                          "created_at": b.created_at.isoformat() if b.created_at else ""} for b in rows]}


@api.put("/master/v3/mt5-bookings/config")
async def mt5_set_cfg(body: Mt5Cfg, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    if body.max_volume < body.min_volume:
        raise HTTPException(400, "Largest volume cannot be smaller than the smallest volume")
    if body.enabled and await mt5_trading_locked():
        raise HTTPException(423, "Bullion cover trading is locked by the owner for the real account. Auto-booking cannot be turned on until it is unlocked.")
    await _setting("mt5_booking_cfg", json.dumps(body.model_dump()))
    await audit(db, "master", admin, "mt5.config", "Bullion cover", body.model_dump())
    await db.commit()
    return {"ok": True}


@api.post("/master/v3/mt5-bookings/retry")
async def mt5_retry(admin: MasterAdmin = Depends(get_master_admin)):
    res = {m: await mt5_book(m, 0.0, "retry") for m in ("gold", "silver")}
    return {"result": res, "pending": await mt5_pending()}


@api.get("/master/v3/mt5-positions")
async def mt5_positions(admin: MasterAdmin = Depends(get_master_admin)):
    if not MT5_RATES_URL:
        raise HTTPException(400, "Bullion desk server is not configured")
    headers, params = _mt5_auth()
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            r = await client.get(_mt5_base() + "/positions", params=params, headers=headers)
        return r.json()
    except Exception as e:
        raise HTTPException(502, f"Bullion desk server not reachable ({type(e).__name__})")


@api.post("/master/v3/mt5-bookings/dry-run")
async def mt5_dry_run(metal: str = "gold", grams: float = 0.0, admin: MasterAdmin = Depends(get_master_admin)):
    """DRY RUN - shows exactly which account / symbol / volume the next booking would use and asks the broker
    whether it would be accepted. NEVER places an order; works while trading is locked."""
    if not MT5_RATES_URL:
        raise HTTPException(400, "Bullion desk server is not configured")
    metal = "silver" if metal == "silver" else "gold"
    cfg, pend = await mt5_cfg(), await mt5_pending()
    lot_g = cfg["silver_lot_g" if metal == "silver" else "gold_lot_g"]
    step = cfg.get("step") or 0.1
    want_g = grams if grams > 0 else pend.get(metal, 0)
    volume = round(math.floor(want_g / lot_g / step + 1e-9) * step, 2)
    volume = max(volume, cfg.get("min_volume", 0.1))
    volume = min(volume, cfg["max_volume"])
    symbol = mt5_book_symbol(cfg, metal)
    headers, params = _mt5_auth()
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            r = await client.get(_mt5_base() + "/order_check", params=params | {"symbol": symbol, "type": "BUY", "volume": volume}, headers=headers)
        if r.status_code == 404:
            raise HTTPException(502, "The bullion desk script is outdated — please update and restart it")
        d = r.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Bullion desk server not reachable ({type(e).__name__})")
    return {"metal": metal, "symbol": symbol, "volume": volume, "grams_covered": r4(volume * lot_g), "lot_g": lot_g,
            "pending_grams": pend.get(metal, 0), "trading_locked": await mt5_trading_locked(), "auto_booking": cfg["enabled"], "check": d}


# ─── KYC photo (private: only the customer's shop and Master can view) ────────
@api.post("/kyc/photo")
async def kyc_photo_upload(file: UploadFile = File(...), customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    return {"id": (await _image_upload(file, f"kyc:{customer.id}", db, fmt="JPEG"))["id"]}


async def _kyc_photo(c, db):
    pid = (c.kyc_data or {}).get("photo_id") if c else None
    u = (await db.execute(select(Upload).where(Upload.id == pid, Upload.owner == f"kyc:{c.id}"))).scalar_one_or_none() if pid else None
    if not u:
        raise HTTPException(404, "No photo")
    data, ct = await run_in_threadpool(_storage_get, u.path)
    return Response(content=data, media_type=u.content_type or ct, headers={"Cache-Control": "private, no-store"})


@api.get("/jeweller/v3/kyc/{cid}/photo")
async def jp_kyc_photo(cid: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    c = (await db.execute(select(Customer).where(Customer.id == cid, Customer.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not c:
        raise HTTPException(404, "Customer not found")
    return await _kyc_photo(c, db)


@api.get("/master/v3/kyc/{cid}/photo")
async def mp_kyc_photo(cid: str, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    return await _kyc_photo((await db.execute(select(Customer).where(Customer.id == cid))).scalar_one_or_none(), db)


@api.get("/master/v3/customers/{cid}")
async def mp_customer(cid: str, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    c = (await db.execute(select(Customer).where(Customer.id == cid))).scalar_one_or_none()
    if not c:
        raise HTTPException(404, "Customer not found")
    j = (await db.execute(select(Jeweller).where(Jeweller.id == c.jeweller_id))).scalar_one()
    return await jp_holding_detail(cid, j, db)



# ─── Shop dues to Master (metal value + GST; the shop keeps its commission) ───
async def _dues(db, jid=None):
    q = select(Transaction.jeweller_id, func.count(), func.coalesce(func.sum(Transaction.total), 0),
               func.coalesce(func.sum(Transaction.gst), 0)).where(Transaction.type.in_(BUY_TYPES), Transaction.status == "completed")
    if jid:
        q = q.where(Transaction.jeweller_id == jid)
    agg = {r[0]: r for r in (await db.execute(q.group_by(Transaction.jeweller_id))).all()}
    comm_rows = (await db.execute(select(Transaction.jeweller_id, Transaction.extra).where(
        Transaction.type.in_(BUY_TYPES), Transaction.status == "completed", *( [Transaction.jeweller_id == jid] if jid else [])))).all()
    comm = {}
    for j_, ex in comm_rows:
        comm[j_] = comm.get(j_, 0) + ((ex or {}).get("commission") or 0)
    pq = select(ShopPayment.jeweller_id, func.coalesce(func.sum(ShopPayment.amount), 0), func.max(ShopPayment.paid_on))
    if jid:
        pq = pq.where(ShopPayment.jeweller_id == jid)
    paid = {r[0]: r for r in (await db.execute(pq.group_by(ShopPayment.jeweller_id))).all()}
    kq = select(KycCheck.jeweller_id, func.count(), func.coalesce(func.sum(KycCheck.charge), 0)).where(
        KycCheck.status == "success", KycCheck.charge > 0)
    if jid:
        kq = kq.where(KycCheck.jeweller_id == jid)
    kyc = {r[0]: r for r in (await db.execute(kq.group_by(KycCheck.jeweller_id))).all()}
    jq = select(Jeweller) if not jid else select(Jeweller).where(Jeweller.id == jid)
    out = []
    for j in (await db.execute(jq.order_by(Jeweller.business_name))).scalars().all():
        a = agg.get(j.id)
        collected, gst = (a[2], a[3]) if a else (0, 0)
        c = comm.get(j.id, 0)
        k = kyc.get(j.id)
        kyc_amt = r2(k[2]) if k else 0.0
        due = r2(collected - c + kyc_amt)
        p = paid.get(j.id)
        pd = r2(p[1]) if p else 0.0
        out.append({"id": j.id, "shop": j.business_name, "orders": a[1] if a else 0, "collected": r2(collected), "gst": r2(gst),
                    "commission": r2(c), "metal_value": r2(collected - gst - c), "kyc_charges": kyc_amt, "kyc_checks": int(k[1]) if k else 0,
                    "payable": due, "paid": pd, "remaining": r2(due - pd), "last_paid_on": p[2] if p else ""})
    return out


async def _dues_detail(db, jid):
    rows = (await db.execute(select(Transaction, Customer).join(Customer, Customer.id == Transaction.customer_id).where(
        Transaction.jeweller_id == jid, Transaction.type.in_(BUY_TYPES), Transaction.status == "completed")
        .order_by(desc(Transaction.created_at)).limit(500))).all()
    pays = (await db.execute(select(ShopPayment).where(ShopPayment.jeweller_id == jid).order_by(desc(ShopPayment.created_at)))).scalars().all()
    summary = (await _dues(db, jid))[0]
    krows = (await db.execute(select(KycCheck, Customer).join(Customer, Customer.id == KycCheck.customer_id).where(
        KycCheck.jeweller_id == jid, KycCheck.status == "success", KycCheck.charge > 0).order_by(desc(KycCheck.created_at)).limit(500))).all()
    return {"summary": summary,
            "kyc": [{"id": k.id, "kind": k.kind, "customer": _cname(c), "phone": c.phone, "charge": r2(k.charge or 0),
                     "created_at": k.created_at.isoformat() if k.created_at else ""} for k, c in krows],
            "transactions": [{"id": t.id, "invoice_no": t.invoice_no, "customer": _cname(c), "phone": c.phone, "wallet_id": c.wallet_id,
                              "type": t.type, "metal": _txn_metal(t), "grams": r4(t.grams or 0), "total": r2(t.total or 0), "gst": r2(t.gst or 0),
                              "commission": r2((t.extra or {}).get("commission") or 0),
                              "payable": r2((t.total or 0) - ((t.extra or {}).get("commission") or 0)),
                              "created_at": t.created_at.isoformat() if t.created_at else ""} for t, c in rows],
            "payments": [{"id": p.id, "amount": r2(p.amount), "paid_on": p.paid_on, "reference": p.reference, "note": p.note,
                          "created_by": p.created_by, "created_at": p.created_at.isoformat() if p.created_at else ""} for p in pays]}


class ShopPaymentIn(BaseModel):
    amount: float = Field(gt=0, le=1e9)
    paid_on: str = Field(default="", max_length=20)
    reference: str = Field(default="", max_length=120)
    note: str = Field(default="", max_length=500)


@api.get("/master/v3/dues")
async def mp_dues(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    out = await _dues(db)
    tot = {k: r2(sum(x[k] for x in out)) for k in ("collected", "gst", "commission", "kyc_charges", "payable", "paid")}
    # an advance from one shop must not hide what another still owes
    tot["remaining"] = r2(sum(max(0.0, x["remaining"]) for x in out))
    tot["advance"] = r2(sum(max(0.0, -x["remaining"]) for x in out))
    return {"shops": out, "totals": tot}


@api.get("/master/v3/dues/{jid}")
async def mp_dues_shop(jid: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    if not (await db.execute(select(Jeweller.id).where(Jeweller.id == jid))).scalar_one_or_none():
        raise HTTPException(404, "Shop not found")
    d = await _dues_detail(db, jid)
    if _no_customers(admin):
        d["transactions"] = _hide(d["transactions"])
    return d


@api.post("/master/v3/dues/{jid}/payments")
async def mp_dues_pay(jid: str, body: ShopPaymentIn, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    p = ShopPayment(jeweller_id=jid, amount=r2(body.amount), paid_on=body.paid_on or now_utc().date().isoformat(),
                    reference=body.reference.strip(), note=body.note.strip(), created_by=admin.username)
    db.add(p)
    await audit(db, "master", admin, "dues.payment", j.business_name, body.model_dump(), jid)
    await db.commit()
    return (await _dues(db, jid))[0]


@api.delete("/master/v3/dues/payments/{pid}")
async def mp_dues_pay_delete(pid: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    p = (await db.execute(select(ShopPayment).where(ShopPayment.id == pid))).scalar_one_or_none()
    if not p:
        raise HTTPException(404, "Payment not found")
    await audit(db, "master", admin, "dues.payment_removed", p.jeweller_id, {"amount": p.amount, "reference": p.reference}, p.jeweller_id)
    await db.delete(p)
    await db.commit()
    return {"ok": True}


@api.get("/jeweller/v3/dues")
async def jp_dues(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    return await _dues_detail(db, jeweller.id)


# ═══════════════════ PUSH NOTIFICATIONS (each shop's own Firebase project) ═══════════════════
# "push:<jeweller_id>" in app_settings holds the shop's Firebase service-account key (encrypted) and the
# google-services.json that is baked into its Android app at build time. Every row added to the notifications table is
# also pushed to that customer's phones by push_worker(), so no caller has to remember to send a push.
PUSH_BATCH = 500


def _app_package(j) -> str:
    return j.bundle_id or wl.default_bundle_id(j.business_name)


async def _push_sa(jid: str) -> Optional[dict]:
    """Decrypted service-account key of a shop whose push is connected and switched on, or None."""
    r = await _json_setting(f"push:{jid}")
    if not r.get("enabled") or not r.get("sa_enc"):
        return None
    try:
        return json.loads(_dec(r["sa_enc"]) or "null")
    except ValueError:
        return None


async def _apns_cfg(jid: str) -> Optional[dict]:
    """The shop's APNs Auth Key (iPhone push) when it is connected and switched on, or None."""
    r = await _json_setting(f"apns:{jid}")
    if not r.get("enabled") or not r.get("key_enc"):
        return None
    key = _dec(r["key_enc"])
    return {"key": key, "key_id": r.get("key_id", ""), "team_id": r.get("team_id", "")} if key else None


async def _push_public(j, db) -> dict:
    r = await _json_setting(f"push:{j.id}")
    a = await _json_setting(f"apns:{j.id}")
    rows = (await db.execute(select(PushDevice.platform, func.count()).where(PushDevice.jeweller_id == j.id).group_by(PushDevice.platform))).all()
    n = {}
    for platform, count in rows:
        k = "ios" if platform == "ios" else "android"
        n[k] = n.get(k, 0) + (count or 0)
    return {"connected": bool(r.get("sa_enc")), "enabled": bool(r.get("enabled")), "project_id": r.get("project_id", ""),
            "client_email": r.get("client_email", ""), "has_google_services": bool(r.get("google_services")),
            "package_name": _app_package(j), "verified_at": r.get("verified_at"), "connected_at": r.get("connected_at"),
            "last_error": r.get("last_error", ""), "devices": n.get("android", 0),
            "ios": {"connected": bool(a.get("key_enc")), "enabled": bool(a.get("enabled")), "key_id": a.get("key_id", ""),
                    "team_id": a.get("team_id", ""), "bundle_id": _app_package(j), "verified_at": a.get("verified_at"),
                    "connected_at": a.get("connected_at"), "last_error": a.get("last_error", ""), "devices": n.get("ios", 0)}}


@api.get("/jeweller/v3/push")
async def jp_push(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    return await _push_public(jeweller, db)


class PushConfigBody(BaseModel):
    service_account_json: str = Field(default="", max_length=20000)  # empty = keep the saved key
    google_services_json: str = Field(default="", max_length=60000)  # empty = keep the saved file
    enabled: bool = True


@api.put("/jeweller/v3/push")
async def jp_push_save(body: PushConfigBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    cur = await _json_setting(f"push:{jeweller.id}")
    rec = dict(cur)
    try:
        sa = push.parse_service_account(body.service_account_json) if body.service_account_json.strip() else None
        gs_raw = body.google_services_json.strip() or cur.get("google_services", "")
        gs = push.parse_google_services(gs_raw, _app_package(jeweller)) if gs_raw else None
    except push.PushError as e:
        raise HTTPException(400, str(e))
    if not sa and not cur.get("sa_enc"):
        raise HTTPException(400, "Upload the service account key (the private key file from Firebase)")
    if not gs:
        raise HTTPException(400, "Upload google-services.json for your Android app")
    project = sa["project_id"] if sa else cur.get("project_id", "")
    if gs["project_id"] != project:
        raise HTTPException(400, f"The two files are from different Firebase projects ({project} and {gs['project_id']}). Download both from the same project.")
    if sa:
        try:
            await push.check(sa)  # never save a key that cannot send
        except push.PushError as e:
            raise HTTPException(400, str(e))
        rec |= {"sa_enc": _enc(json.dumps(sa)), "project_id": sa["project_id"], "client_email": sa["client_email"],
                "verified_at": now_iso(), "connected_at": now_iso(), "last_error": ""}
    rec |= {"google_services": gs_raw, "enabled": bool(body.enabled)}
    await _setting(f"push:{jeweller.id}", json.dumps(rec))
    await audit(db, "jeweller", jeweller, "push.config_saved", jeweller.id, {"project": project, "enabled": rec["enabled"]}, jeweller.id)
    await db.commit()
    return await _push_public(jeweller, db)


@api.post("/jeweller/v3/push/disconnect")
async def jp_push_disconnect(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    await _setting(f"push:{jeweller.id}", json.dumps({}))
    await db.execute(delete(PushDevice).where(PushDevice.jeweller_id == jeweller.id, PushDevice.platform != "ios"))
    await audit(db, "jeweller", jeweller, "push.disconnected", jeweller.id, {}, jeweller.id)
    await db.commit()
    return await _push_public(jeweller, db)


class PushIosBody(BaseModel):
    p8: str = Field(default="", max_length=6000)  # the APNs Auth Key file (AuthKey_XXXXXXXXXX.p8); empty = keep the saved key
    key_id: str = Field(default="", max_length=20)
    team_id: str = Field(default="", max_length=20)
    enabled: bool = True


@api.put("/jeweller/v3/push/ios")
async def jp_push_ios_save(body: PushIosBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """iPhone push: the shop's own APNs Auth Key. It is checked with Apple before it is saved, and stored encrypted."""
    cur = await _json_setting(f"apns:{jeweller.id}")
    rec = dict(cur)
    if body.p8.strip():
        try:
            cfg = apns.parse_key(body.p8, body.key_id, body.team_id)
            await apns.check(cfg, _app_package(jeweller))  # never save a key that cannot send
        except push.PushError as e:
            raise HTTPException(400, str(e))
        rec |= {"key_enc": _enc(cfg["key"]), "key_id": cfg["key_id"], "team_id": cfg["team_id"],
                "verified_at": now_iso(), "connected_at": now_iso(), "last_error": ""}
    elif not cur.get("key_enc"):
        raise HTTPException(400, "Upload the APNs Auth Key (.p8 file) from Apple Developer")
    rec["enabled"] = bool(body.enabled)
    await _setting(f"apns:{jeweller.id}", json.dumps(rec))
    await audit(db, "jeweller", jeweller, "push.ios_config_saved", jeweller.id, {"key_id": rec.get("key_id", ""), "team_id": rec.get("team_id", ""), "enabled": rec["enabled"]}, jeweller.id)
    await db.commit()
    return await _push_public(jeweller, db)


@api.post("/jeweller/v3/push/ios/disconnect")
async def jp_push_ios_disconnect(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    await _setting(f"apns:{jeweller.id}", json.dumps({}))
    await db.execute(delete(PushDevice).where(PushDevice.jeweller_id == jeweller.id, PushDevice.platform == "ios"))
    await audit(db, "jeweller", jeweller, "push.ios_disconnected", jeweller.id, {}, jeweller.id)
    await db.commit()
    return await _push_public(jeweller, db)


class PushTestBody(BaseModel):
    phone: str = Field(min_length=10, max_length=15)


@api.post("/jeweller/v3/push/test")
async def jp_push_test(body: PushTestBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Sends a real test notification to the phones (Android and iPhone) of one of the shop's own customers."""
    sa = await _push_sa(jeweller.id)
    ios = await _apns_cfg(jeweller.id)
    if not sa and not ios:
        raise HTTPException(400, "Connect Firebase (Android) or your Apple key (iPhone) and switch push on first")
    c = (await db.execute(select(Customer).where(Customer.jeweller_id == jeweller.id, Customer.phone == norm_phone(body.phone)))).scalar_one_or_none()
    devices = (await db.execute(select(PushDevice).where(PushDevice.customer_id == c.id))).scalars().all() if c else []
    devices = [d for d in devices if (ios if d.platform == "ios" else sa)]  # only phones whose platform is connected
    if not devices:
        raise HTTPException(400, "No phone with this number is ready for notifications yet. Install the latest version of your app on it, "
                                 "log in with this number and allow notifications, then try again.")
    sent, text_ = 0, "Test notification: push is working on this phone."
    try:
        for d in devices:
            if d.platform == "ios":
                res = await apns.send(ios, d.token, _app_package(jeweller), jeweller.business_name, text_, {"type": "test"})
            else:
                res = await push.send(sa, d.token, jeweller.business_name, text_, {"type": "test"})
            if res == "sent":
                sent += 1
            else:
                await db.delete(d)
    except push.PushError as e:
        raise HTTPException(400, str(e))
    finally:
        await db.commit()
    if not sent:
        raise HTTPException(400, "This phone is no longer registered for notifications. Open the app on it once and try again.")
    return {"ok": True, "message": f"Test notification sent to {sent} phone{'s' if sent != 1 else ''}"}


class PushTokenBody(BaseModel):
    token: str = Field(min_length=20, max_length=400)
    platform: str = Field(default="android", pattern="^(android|ios)$")


@api.post("/devices/push-token")
async def device_push_token(body: PushTokenBody, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """The app calls this after login when notifications are allowed. A phone token belongs to whoever is logged in on it now."""
    if body.platform == "ios" and not apns.is_device_token(body.token):
        raise HTTPException(400, "This is not a valid iPhone notification token")
    d = (await db.execute(select(PushDevice).where(PushDevice.token == body.token))).scalar_one_or_none()
    if d:
        d.customer_id, d.jeweller_id, d.platform, d.updated_at = customer.id, customer.jeweller_id, body.platform, now_utc()
    else:
        db.add(PushDevice(id=str(uuid.uuid4()), customer_id=customer.id, jeweller_id=customer.jeweller_id, token=body.token, platform=body.platform))
    await db.commit()
    return {"ok": True}


@api.post("/devices/push-token/remove")
async def device_push_token_remove(body: PushTokenBody, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """Called on logout so the next person using the phone does not get this customer's notifications."""
    await db.execute(delete(PushDevice).where(PushDevice.token == body.token, PushDevice.customer_id == customer.id))
    await db.commit()
    return {"ok": True}


@api.get("/tenant/{jid}/google-services.json")
async def tenant_google_services(jid: str):
    """Read by the app build to switch push on for this shop's app. The file is not secret: it ships inside every Android app."""
    r = await _json_setting(f"push:{jid}")
    if not r.get("enabled") or not r.get("sa_enc") or not r.get("google_services"):
        raise HTTPException(404, "Push is not connected for this store")
    return Response(r["google_services"], media_type="application/json", headers={"Cache-Control": "no-store"})


@api.get("/tenant/{jid}/push-ios.json")
async def tenant_push_ios(jid: str):
    """Read by the app build: iPhone push is added to this shop's iOS app only when the shop has connected its Apple key."""
    r = await _json_setting(f"apns:{jid}")
    if not r.get("enabled") or not r.get("key_enc"):
        raise HTTPException(404, "iPhone push is not connected for this store")
    return {"enabled": True}


# What a customer can switch off in the app (Profile → Notifications). Only the PUSH is held back: the notice still
# appears in the in-app bell. Transactional pushes (payments, SIP debits, KYC, direct messages) are never muted, nor is
# "price_target": the customer asked for that one alert at that price.
# Apple requires this choice for promotional notifications (App Review guideline 4.5.4).
NOTIF_PREFS = ("price_alerts", "offers")
PUSH_PREF_FOR = {"price_dip": "price_alerts", "price": "price_alerts", "offer": "offers"}  # notification type -> preference


class NotifPrefsBody(BaseModel):
    price_alerts: bool = True
    offers: bool = True


@api.get("/me/notification-prefs")
async def my_notification_prefs(customer: Customer = Depends(get_current_customer)):
    p = await _json_setting(f"notifpref:{customer.id}")
    return {k: p.get(k) is not False for k in NOTIF_PREFS}


@api.put("/me/notification-prefs")
async def save_notification_prefs(body: NotifPrefsBody, customer: Customer = Depends(get_current_customer)):
    p = {k: bool(getattr(body, k)) for k in NOTIF_PREFS}
    await _setting(f"notifpref:{customer.id}", json.dumps(p))
    return p


async def _notif_muted(db, customer_ids) -> dict:
    """customer id -> the preferences that customer has switched off."""
    ids = list(customer_ids)
    if not ids:
        return {}
    rows = (await db.execute(text("SELECT key, value FROM app_settings WHERE key IN :k").bindparams(bindparam("k", expanding=True)),
                             {"k": [f"notifpref:{c}" for c in ids]})).all()
    out = {}
    for key, raw in rows:
        try:
            p = json.loads(raw or "{}")
        except ValueError:
            continue
        off = {k for k in NOTIF_PREFS if isinstance(p, dict) and p.get(k) is False}
        if off:
            out[key.split(":", 1)[1]] = off
    return out


async def _push_pending() -> int:
    """Pushes notifications created in the last 15 minutes that have not been pushed yet, to Android phones through the
    shop's Firebase project and to iPhones through the shop's Apple key. Rows are claimed with SKIP LOCKED and marked
    before sending, so several server processes never send the same one twice."""
    async with AsyncSessionLocal() as db:
        if not (await db.execute(select(PushDevice.id).limit(1))).first():
            return 0  # no phone has registered yet: nothing to do
        rows = (await db.execute(
            select(Notification, Customer.jeweller_id).join(Customer, Customer.id == Notification.customer_id)
            .where(Notification.pushed_at.is_(None), Notification.created_at >= now_utc() - timedelta(minutes=15))
            .order_by(Notification.created_at).limit(PUSH_BATCH).with_for_update(skip_locked=True, of=Notification))).all()
        if not rows:
            return 0
        jobs = [(n.id, n.customer_id, jid, n.title, n.message or "", n.type or "general") for n, jid in rows]
        for n, _ in rows:
            n.pushed_at = now_utc()
        devices = {}
        for d in (await db.execute(select(PushDevice).where(PushDevice.customer_id.in_({j[1] for j in jobs})))).scalars().all():
            devices.setdefault(d.customer_id, []).append((d.token, "ios" if d.platform == "ios" else "android"))
        muted = await _notif_muted(db, {j[1] for j in jobs if j[5] in PUSH_PREF_FOR and j[1] in devices})
        ios_jids = {j[2] for j in jobs if any(p == "ios" for _, p in devices.get(j[1], []))}
        bundles = {}
        if ios_jids:
            for j in (await db.execute(select(Jeweller).where(Jeweller.id.in_(ios_jids)))).scalars().all():
                bundles[j.id] = _app_package(j)
        await db.commit()

    keys = {jid: await _push_sa(jid) for jid in {j[2] for j in jobs if any(p == "android" for _, p in devices.get(j[1], []))}}
    akeys = {jid: await _apns_cfg(jid) for jid in ios_jids}
    gone, failed, afailed = set(), {}, {}
    sem = asyncio.Semaphore(20)

    async def one(client, aclient, job, token, platform):
        nid, cid, jid, title, message, ntype = job
        if PUSH_PREF_FOR.get(ntype) in muted.get(cid, ()):
            return  # the customer switched this kind of notification off: it stays in the in-app bell only
        ios = platform == "ios"
        key, bad = (akeys.get(jid), afailed) if ios else (keys.get(jid), failed)
        if not key or jid in bad or (ios and (not aclient or not bundles.get(jid))):
            return
        data = {"type": ntype, "notification_id": nid}
        async with sem:
            try:
                if ios:
                    res = await apns.send(key, token, bundles[jid], title, message, data, client=aclient)
                else:
                    res = await push.send(key, token, title, message, data, client=client)
                if res == "gone":
                    gone.add(token)
            except push.PushError as e:
                if e.code in ("auth", "forbidden"):
                    bad[jid] = str(e)  # stop trying this shop's key in this batch and show the reason in its panel
                else:
                    logger.warning(f"Push to a{'n iPhone' if ios else ' phone'} of shop {jid} failed: {str(e)[:160]}")

    aclient = None
    if any(akeys.values()):
        try:
            aclient = apns.new_client()
        except push.PushError as e:
            afailed.update({jid: str(e) for jid, k in akeys.items() if k})
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            await asyncio.gather(*(one(client, aclient, job, tok, plat) for job in jobs for tok, plat in devices.get(job[1], [])))
    finally:
        if aclient:
            await aclient.aclose()

    async with AsyncSessionLocal() as db:
        if gone:
            await db.execute(delete(PushDevice).where(PushDevice.token.in_(gone)))
            await db.commit()
    for store, bad in (("push", failed), ("apns", afailed)):
        for jid, reason in bad.items():
            rec = await _json_setting(f"{store}:{jid}")
            rec["last_error"] = reason[:300]
            await _setting(f"{store}:{jid}", json.dumps(rec))
    return len(jobs)


async def push_worker():
    while True:
        try:
            n = await _push_pending()
        except Exception as e:
            logger.warning(f"Push worker error: {type(e).__name__}: {str(e)[:200]}")
            n = 0
        await asyncio.sleep(0.5 if n >= PUSH_BATCH else 5)


# ═══════════════════ INVOICES, E-MAIL & MESSAGES ═══════════════════════════════
# Tax invoices are issued by the shop: its legal name, address and GSTIN, its own number series, and its own mailbox as
# the sender. Per-shop records live in app_settings: "inv:<jeweller_id>" (invoice details), "mail:<jeweller_id>" (SMTP
# login, password encrypted) and "invseq:<jeweller_id>:<financial year>" (last serial number used).
ALLOW_LOCAL_SMTP = os.environ.get("ALLOW_LOCAL_SMTP", "0") == "1"  # tests only: lets the mail server be on this machine
INVOICE_TYPES = ("buy", "buy_silver", "sip")
MSG_DAILY_LIMIT = 20  # messages a shop may send to its customers in 24 hours
_BG_TASKS: set = set()


def _spawn(coro):
    t = asyncio.create_task(coro)
    _BG_TASKS.add(t)  # keep a reference so the task is not garbage-collected mid-flight
    t.add_done_callback(_BG_TASKS.discard)


async def _locked_json(db, key: str) -> dict:
    """Read a JSON app setting inside the caller's transaction, locking the row (PostgreSQL) until it commits."""
    lock = " FOR UPDATE" if db.get_bind().dialect.name == "postgresql" else ""
    raw = (await db.execute(text("SELECT value FROM app_settings WHERE key = :k" + lock), {"k": key})).scalar_one_or_none()
    try:
        d = json.loads(raw) if raw else {}
    except ValueError:
        d = {}
    return d if isinstance(d, dict) else {}


async def _put_json(db, key: str, value: dict):
    await db.execute(text("INSERT INTO app_settings(key, value) VALUES (:k, :v) ON CONFLICT (key) DO UPDATE SET value = :v"), {"k": key, "v": json.dumps(value)})


async def _json_setting(key: str) -> dict:
    raw = await _setting(key)
    try:
        d = json.loads(raw) if raw else {}
    except ValueError:
        d = {}
    return d if isinstance(d, dict) else {}


INVOICE_LINK_DAYS = 7


def _inv_sig(txn_id: str, exp: int = 0) -> str:
    return hmac.new(JWT_SECRET.encode(), f"inv:{txn_id}:{exp}".encode(), hashlib.sha256).hexdigest()[:32]


def _invoice_link(t) -> str:
    """Signed link to the invoice PDF, safe to open in a browser without a login. It works for INVOICE_LINK_DAYS days;
    the app and the panels build a new one every time they load, and the e-mail carries the PDF itself."""
    if t.type not in INVOICE_TYPES or t.status not in ("completed", "reversed"):
        return ""
    exp = int(time.time()) + INVOICE_LINK_DAYS * 86400
    return f"/api/invoice/{t.id}.pdf?exp={exp}&sig={_inv_sig(t.id, exp)}"


def _inv_details(j, raw: dict) -> dict:
    """What a shop prints on its invoices: the details it saved, falling back to its profile."""
    gstin = raw.get("gstin", "")
    return {
        "legal_name": raw.get("legal_name") or j.business_name,
        "address": raw.get("address") or ", ".join(x for x in (j.address, j.city, j.state, j.pincode) if x),
        "gstin": gstin, "pan": raw.get("pan", ""),
        "state": raw.get("state") or inv.gst_state(gstin) or j.state or "",
        "phone": raw.get("phone") or j.phone or "", "email": raw.get("email") or j.support_email or "",
        "prefix": raw.get("prefix", ""), "hsn_gold": raw.get("hsn_gold") or "7108", "hsn_silver": raw.get("hsn_silver") or "7106",
        "terms": raw.get("terms", ""), "signatory": raw.get("signatory") or "Authorised Signatory",
    }


async def shop_invoice_no(db, jid: str) -> str:
    """Next number in the shop's own series, e.g. MVZ/26-27/00042. Runs inside the purchase's transaction, so a number is
    used only if the purchase is saved. Shops that have not chosen a prefix keep the old reference style."""
    prefix = (await _json_setting(f"inv:{jid}")).get("prefix")
    if not prefix:
        return invoice_no()
    fy = inv.fy_label(now_utc())
    n = (await db.execute(text(
        "INSERT INTO app_settings(key, value) VALUES (:k, '1') "
        "ON CONFLICT (key) DO UPDATE SET value = (CAST(app_settings.value AS INTEGER) + 1)::text RETURNING value"), {"k": f"invseq:{jid}:{fy}"})).scalar_one()
    return f"{prefix}/{fy}/{int(n):05d}"


async def _invoice_doc(t, c, j, raw: Optional[dict] = None) -> dict:
    det = _inv_details(j, raw if raw is not None else await _json_setting(f"inv:{j.id}"))
    metal, extra = _txn_metal(t), (t.extra or {})
    auto = (c.kyc_data or {}).get("auto") or {}
    ad = auto.get("aadhaar") or {}
    buyer_state = (ad.get("state") or "").strip()
    same_state = not buyer_state or not det["state"] or buyer_state.lower() == det["state"].strip().lower()
    gst = r2(t.gst or 0)
    half = r2(gst / 2)
    taxes = ([("CGST", half), ("SGST", r2(gst - half))] if same_state else [("IGST", gst)]) if gst else []
    item = extra.get("item") or ("Silver 999 (digital)" if metal == "silver" else "Gold 24K 99.9% (digital)")
    return {
        "title": "Tax Invoice" if det["gstin"] else "Invoice",
        "invoice_no": t.invoice_no, "date": t.created_at or now_utc(), "status": t.status,
        "place_of_supply": buyer_state or det["state"],
        "seller": {"name": det["legal_name"], "address": det["address"], "gstin": det["gstin"], "pan": det["pan"],
                   "phone": phone_display(det["phone"]) if det["phone"] else "", "email": det["email"]},
        "buyer": {"name": _profile_name(c) or "Customer", "phone": c.phone, "email": c.email or "", "customer_id": c.wallet_id,
                  "address": ", ".join(str(x) for x in (ad.get("city"), ad.get("state"), ad.get("pincode")) if x),
                  "pan": (auto.get("pan") or {}).get("pan_masked", "")},
        "items": [{"desc": item + (" - SIP instalment" if t.type == "sip" else ""), "hsn": det["hsn_silver" if metal == "silver" else "hsn_gold"],
                   "qty": t.grams or 0, "rate": t.rate or 0, "amount": t.amount or 0}],
        "taxable": r2(t.amount or 0), "taxes": taxes, "total": r2(t.total or 0),
        "paid_via": (t.method or "").replace("_", " ").upper(), "payment_ref": extra.get("payment_id") or extra.get("mandate") or "",
        "terms": det["terms"], "signatory": det["signatory"],
    }


def phone_display(p: str) -> str:
    d = re.sub(r"\D", "", p or "")
    return f"+91 {d[-10:]}" if len(d) >= 10 else (p or "")


async def _invoice_row(db, txn_id: str, jid: Optional[str] = None, cid: Optional[str] = None):
    q = select(Transaction, Customer, Jeweller).join(Customer, Customer.id == Transaction.customer_id).join(
        Jeweller, Jeweller.id == Transaction.jeweller_id).where(Transaction.id == txn_id)
    if jid:
        q = q.where(Transaction.jeweller_id == jid)
    if cid:
        q = q.where(Transaction.customer_id == cid)
    row = (await db.execute(q)).first()
    if not row:
        raise HTTPException(404, "Invoice not found")
    if row[0].type not in INVOICE_TYPES:
        raise HTTPException(400, "Invoices are issued for purchases only")
    return row


async def _invoice_pdf(t, c, j) -> bytes:
    return await asyncio.to_thread(inv.build_invoice_pdf, await _invoice_doc(t, c, j))


def _pdf_response(t, pdf: bytes) -> Response:
    name = re.sub(r"[^A-Za-z0-9_-]+", "-", t.invoice_no or "invoice")
    return Response(pdf, media_type="application/pdf", headers={"Content-Disposition": f'inline; filename="Invoice-{name}.pdf"', "Cache-Control": "private, no-store"})


@api.get("/invoice/{txn_id}.pdf")
async def invoice_public_pdf(txn_id: str, sig: str = "", exp: int = 0, db: AsyncSession = Depends(get_db)):
    """Opened from the customer app and from the invoice e-mail; the signature is the permission."""
    if not exp or not hmac.compare_digest(sig, _inv_sig(txn_id, exp)):
        raise HTTPException(403, "Invalid invoice link")
    if exp < time.time():
        raise HTTPException(410, "This invoice link has expired. Open the invoice again from the app, or ask the store to send it.")
    t, c, j = await _invoice_row(db, txn_id)
    return _pdf_response(t, await _invoice_pdf(t, c, j))


@api.get("/jeweller/v3/orders/{txn_id}/invoice.pdf")
async def jp_invoice_pdf(txn_id: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    t, c, j = await _invoice_row(db, txn_id, jid=jeweller.id)
    return _pdf_response(t, await _invoice_pdf(t, c, j))


@api.get("/master/v3/orders/{txn_id}/invoice.pdf")
async def mp_invoice_pdf(txn_id: str, admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    t, c, j = await _invoice_row(db, txn_id)
    return _pdf_response(t, await _invoice_pdf(t, c, j))


# ─── Shop owner: bulk invoice downloads (month-wise / customer-wise; CSV, Excel, PDF register, ZIP of PDFs) ───
INV_EXPORT_MAX = 3000  # invoices per download; above this the shop picks a month or a customer
INV_EXPORT_COLS = (
    ("invoice_no", "Invoice No"), ("date", "Date"), ("time", "Time"), ("customer", "Customer"), ("phone", "Phone"),
    ("customer_id", "Customer ID"), ("place_of_supply", "Place of Supply"), ("item", "Item"), ("hsn", "HSN"), ("metal", "Metal"),
    ("grams", "Quantity (g)"), ("rate", "Rate / g"), ("taxable", "Taxable Value"), ("cgst", "CGST"), ("sgst", "SGST"),
    ("igst", "IGST"), ("gst", "Total GST"), ("total", "Invoice Total"), ("paid_via", "Paid Via"), ("payment_ref", "Payment Ref"),
)
INV_MONEY = ("rate", "taxable", "cgst", "sgst", "igst", "gst", "total")


def _ist_month_bounds(month: str):
    m = re.fullmatch(r"(\d{4})-(\d{2})", (month or "").strip())
    if not m or not 1 <= int(m[2]) <= 12:
        raise HTTPException(400, "Month must look like 2026-11")
    y, mo = int(m[1]), int(m[2])
    start = datetime(y, mo, 1, tzinfo=inv.IST)
    end = datetime(y + 1, 1, 1, tzinfo=inv.IST) if mo == 12 else datetime(y, mo + 1, 1, tzinfo=inv.IST)
    return start, end, start.strftime("%b %Y")


def _ist_day(s: str, label: str):
    try:
        return datetime.strptime(s.strip(), "%Y-%m-%d").replace(tzinfo=inv.IST)
    except ValueError:
        raise HTTPException(400, f"{label} must be a date like 2026-11-01")


async def _export_invoice_rows(db, jid: str, month: str = "", start: str = "", end: str = "", customer_id: str = "", search: str = ""):
    """Completed purchase invoices of one shop, oldest first, as flat rows with the same GST split as the PDF."""
    q = select(Transaction, Customer, Jeweller).join(Customer, Customer.id == Transaction.customer_id).join(
        Jeweller, Jeweller.id == Transaction.jeweller_id).where(
        Transaction.jeweller_id == jid, Transaction.type.in_(INVOICE_TYPES), Transaction.status == "completed")
    period = "All time"
    if month:
        s_, e_, period = _ist_month_bounds(month)
        q = q.where(Transaction.created_at >= s_, Transaction.created_at < e_)
    elif start or end:
        if start:
            q = q.where(Transaction.created_at >= _ist_day(start, "From date"))
        if end:
            q = q.where(Transaction.created_at < _ist_day(end, "To date") + timedelta(days=1))
        period = f"{start or 'start'} to {end or 'today'}"
    if customer_id:
        q = q.where(Transaction.customer_id == customer_id)
    if search.strip():
        q = q.where(or_(cust_search(search.strip()), Transaction.invoice_no.ilike(f"%{search.strip()}%")))
    found = (await db.execute(q.order_by(Transaction.created_at).limit(INV_EXPORT_MAX + 1))).all()
    if len(found) > INV_EXPORT_MAX:
        raise HTTPException(400, f"More than {INV_EXPORT_MAX} invoices - choose a month or a customer to download")
    raw = await _json_setting(f"inv:{jid}")
    rows, docs = [], []
    for t, c, j in found:
        doc = await _invoice_doc(t, c, j, raw)
        tax = {k: v for k, v in doc["taxes"]}
        when = doc["date"].astimezone(inv.IST)
        it = doc["items"][0]
        rows.append({
            "invoice_no": t.invoice_no or "", "date": when.strftime("%d-%m-%Y"), "time": when.strftime("%I:%M %p"),
            "customer": doc["buyer"]["name"], "phone": c.phone or "", "customer_id": c.wallet_id or "", "customer_key": c.id,
            "place_of_supply": doc["place_of_supply"] or "", "item": it["desc"], "hsn": it.get("hsn") or "",
            "metal": "Silver" if _txn_metal(t) == "silver" else "Gold", "grams": r4(t.grams or 0), "rate": r2(t.rate or 0),
            "taxable": doc["taxable"], "cgst": r2(tax.get("CGST", 0)), "sgst": r2(tax.get("SGST", 0)), "igst": r2(tax.get("IGST", 0)),
            "gst": r2(t.gst or 0), "total": doc["total"], "paid_via": doc["paid_via"], "payment_ref": doc["payment_ref"],
        })
        docs.append(doc)
    return rows, docs, period


def _invoice_totals(rows):
    return {k: r2(sum(r[k] for r in rows)) for k in ("taxable", "cgst", "sgst", "igst", "gst", "total")} | {
        "gold_g": r4(sum(r["grams"] for r in rows if r["metal"] == "Gold")),
        "silver_g": r4(sum(r["grams"] for r in rows if r["metal"] == "Silver")), "count": len(rows)}


def _customer_summary(rows):
    by = {}
    for r in rows:
        s = by.setdefault(r["customer_key"], {"customer": r["customer"], "phone": r["phone"], "customer_id": r["customer_id"], "count": 0,
                                               "gold_g": 0.0, "silver_g": 0.0, "taxable": 0.0, "gst": 0.0, "total": 0.0})
        s["count"] += 1
        s["gold_g" if r["metal"] == "Gold" else "silver_g"] += r["grams"]
        for k in ("taxable", "gst", "total"):
            s[k] += r[k]
    out = sorted(by.values(), key=lambda x: -x["total"])
    for s in out:
        s.update(gold_g=r4(s["gold_g"]), silver_g=r4(s["silver_g"]), taxable=r2(s["taxable"]), gst=r2(s["gst"]), total=r2(s["total"]))
    return out


def _invoices_csv(rows) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow([label for _, label in INV_EXPORT_COLS])
    for r in rows:
        w.writerow([r[k] for k, _ in INV_EXPORT_COLS])
    if rows:
        tot = _invoice_totals(rows)
        w.writerow(["TOTAL", "", "", f"{tot['count']} invoices", "", "", "", "", "", "", r4(tot["gold_g"] + tot["silver_g"]), "",
                    tot["taxable"], tot["cgst"], tot["sgst"], tot["igst"], tot["gst"], tot["total"], "", ""])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")  # BOM: Excel opens ₹ and names correctly


def _invoices_xlsx(rows, shop: str, gstin: str, period: str) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    head_font, head_fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="7A243C")
    money, grams = "#,##,##0.00", "0.0000"

    def sheet(ws, title, cols, data, money_keys, gram_keys, total_label):
        ws.title = title
        ws["A1"] = shop
        ws["A1"].font = Font(bold=True, size=14)
        ws["A2"] = f"{'GSTIN ' + gstin + '  ·  ' if gstin else ''}Period: {period}  ·  {len(data)} rows"
        ws["A2"].font = Font(color="666666")
        hr = 4
        for ci, (_, label) in enumerate(cols, 1):
            cell = ws.cell(row=hr, column=ci, value=label)
            cell.font, cell.fill, cell.alignment = head_font, head_fill, Alignment(horizontal="center", vertical="center", wrap_text=True)
        for ri, r in enumerate(data, hr + 1):
            for ci, (k, _) in enumerate(cols, 1):
                cell = ws.cell(row=ri, column=ci, value=r[k])
                if k in money_keys:
                    cell.number_format = money
                elif k in gram_keys:
                    cell.number_format = grams
        if data:
            tr = hr + len(data) + 1
            ws.cell(row=tr, column=1, value=total_label).font = Font(bold=True)
            for ci, (k, _) in enumerate(cols, 1):
                if k in money_keys or k in gram_keys or k == "count":
                    col = get_column_letter(ci)
                    cell = ws.cell(row=tr, column=ci, value=f"=SUM({col}{hr + 1}:{col}{tr - 1})")
                    cell.font = Font(bold=True)
                    cell.number_format = money if k in money_keys else (grams if k in gram_keys else "0")
        ws.freeze_panes = ws.cell(row=hr + 1, column=1)
        ws.auto_filter.ref = f"A{hr}:{get_column_letter(len(cols))}{hr + max(len(data), 1)}"
        for ci, (k, label) in enumerate(cols, 1):
            width = max([len(str(label))] + [len(str(r[k])) for r in data[:300]]) + 2
            ws.column_dimensions[get_column_letter(ci)].width = min(max(width, 9), 40)

    sheet(wb.active, "Invoices", INV_EXPORT_COLS, rows, INV_MONEY, ("grams",), "TOTAL")
    cust_cols = (("customer", "Customer"), ("phone", "Phone"), ("customer_id", "Customer ID"), ("count", "Invoices"),
                 ("gold_g", "Gold (g)"), ("silver_g", "Silver (g)"), ("taxable", "Taxable Value"), ("gst", "GST"), ("total", "Total"))
    sheet(wb.create_sheet(), "Customer-wise", cust_cols, _customer_summary(rows), ("taxable", "gst", "total"), ("gold_g", "silver_g"), "TOTAL")
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def _safe_name(s: str, n: int = 40) -> str:
    return (re.sub(r"[^A-Za-z0-9]+", "-", s or "").strip("-") or "invoice")[:n]


@api.get("/jeweller/v3/invoices/export")
async def jp_invoices_export(format: str = "zip", month: str = "", start: str = "", end: str = "", customer_id: str = "", search: str = "",
                             jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """format: csv | xlsx | pdf (GST sales register) | zip (every invoice PDF, one folder per customer + register)."""
    fmt = (format or "").lower()
    if fmt not in ("csv", "xlsx", "pdf", "zip"):
        raise HTTPException(400, "Format must be csv, xlsx, pdf or zip")
    rows, docs, period = await _export_invoice_rows(db, jeweller.id, month, start, end, customer_id, search)
    if not rows:
        raise HTTPException(404, f"No invoices found for {period.lower() if period != 'All time' else 'these filters'}")
    det = _inv_details(jeweller, await _json_setting(f"inv:{jeweller.id}"))
    who = ""
    if customer_id:
        who = "-" + _safe_name(rows[0]["customer"], 24)
    stem = f"Invoices-{_safe_name(jeweller.business_name, 30)}-{_safe_name(period, 24)}{who}"
    if fmt == "csv":
        data, mt = _invoices_csv(rows), "text/csv; charset=utf-8"
    elif fmt == "xlsx":
        data = await asyncio.to_thread(_invoices_xlsx, rows, det["legal_name"], det["gstin"], period)
        mt = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    elif fmt == "pdf":
        data = await asyncio.to_thread(inv.build_register_pdf, {"name": det["legal_name"], "gstin": det["gstin"], "address": det["address"]},
                                       period, rows, _invoice_totals(rows), _customer_summary(rows))
        mt = "application/pdf"
    else:
        def _zip():
            buf = io.BytesIO()
            used = set()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
                for r, doc in zip(rows, docs):
                    folder = f"{_safe_name(r['customer'], 30)}-{(r['phone'] or '')[-4:] or r['customer_id']}"
                    name = f"{folder}/Invoice-{_safe_name(r['invoice_no'], 40)}.pdf"
                    while name in used:
                        name = name[:-4] + "-1.pdf"
                    used.add(name)
                    z.writestr(name, inv.build_invoice_pdf(doc))
                z.writestr("GST-Register.csv", _invoices_csv(rows))
                z.writestr("GST-Register.xlsx", _invoices_xlsx(rows, det["legal_name"], det["gstin"], period))
            return buf.getvalue()
        data, mt = await asyncio.to_thread(_zip), "application/zip"
    await audit(db, "jeweller", jeweller, "invoice.export", jeweller.id, {"format": fmt, "period": period, "count": len(rows),
                                                                          "customer": bool(customer_id)}, jeweller.id)
    await db.commit()
    return Response(data, media_type=mt, headers={"Content-Disposition": f'attachment; filename="{stem}.{fmt}"', "Cache-Control": "private, no-store"})


@api.get("/jeweller/v3/invoices/months")
async def jp_invoice_months(customer_id: str = "", jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Month-wise invoice count and totals (newest first) for the download screen."""
    q = select(Transaction.created_at, Transaction.total, Transaction.gst).where(
        Transaction.jeweller_id == jeweller.id, Transaction.type.in_(INVOICE_TYPES), Transaction.status == "completed")
    if customer_id:
        q = q.where(Transaction.customer_id == customer_id)
    months = {}
    for created, total, gst in (await db.execute(q)).all():
        if not created:
            continue
        key = created.astimezone(inv.IST).strftime("%Y-%m")
        m = months.setdefault(key, {"month": key, "label": created.astimezone(inv.IST).strftime("%b %Y"), "count": 0, "total": 0.0, "gst": 0.0})
        m["count"] += 1
        m["total"] += total or 0
        m["gst"] += gst or 0
    out = sorted(months.values(), key=lambda x: x["month"], reverse=True)
    for m in out:
        m["total"], m["gst"] = r2(m["total"]), r2(m["gst"])
    return {"months": out, "count": sum(m["count"] for m in out), "total": r2(sum(m["total"] for m in out)), "gst": r2(sum(m["gst"] for m in out))}


# ── shared SMTP mailbox helpers (used by shops for invoices and Master for platform e-mails) ──
async def _mail_cfg(scope: str) -> Optional[dict]:
    """Decrypted, enabled SMTP login of a shop or 'master', or None."""
    r = await _json_setting(f"mail:{scope}")
    pw = _dec(r.get("password_enc", ""))
    if not r.get("enabled") or not r.get("host") or not pw:
        return None
    return {"host": r["host"], "port": int(r.get("port") or 587), "security": r.get("security") or "starttls", "username": r.get("username", ""),
            "password": pw, "from_email": r.get("from_email") or r.get("username", ""), "from_name": r.get("from_name", ""),
            "reply_to": r.get("reply_to", ""), "auto_invoice": bool(r.get("auto_invoice", True))}


def _mail_fallback_name(fallback_name) -> str:
    return getattr(fallback_name, "business_name", None) or (fallback_name if isinstance(fallback_name, str) and fallback_name else "Vaultra Gold")


def _mail_public(r: dict, fallback_name) -> dict:
    return {"connected": bool(r.get("host") and r.get("password_enc")), "enabled": bool(r.get("enabled")), "preset": r.get("preset") or "gmail",
            "host": r.get("host", ""), "port": int(r.get("port") or 587), "security": r.get("security") or "starttls",
            "username": r.get("username", ""), "password_saved": bool(r.get("password_enc")),
            "from_email": r.get("from_email", ""), "from_name": r.get("from_name") or _mail_fallback_name(fallback_name), "reply_to": r.get("reply_to", ""),
            "auto_invoice": bool(r.get("auto_invoice", True)), "verified_at": r.get("verified_at")}


@api.get("/jeweller/v3/invoicing")
async def jp_invoicing(jeweller: Jeweller = Depends(get_current_jeweller)):
    raw = await _json_setting(f"inv:{jeweller.id}")
    det = _inv_details(jeweller, raw)
    fy = inv.fy_label(now_utc())
    last = await _setting(f"invseq:{jeweller.id}:{fy}")
    return {"details": det, "saved": bool(raw), "email": _mail_public(await _json_setting(f"mail:{jeweller.id}"), jeweller),
            "presets": inv.SMTP_PRESETS, "states": sorted(set(inv.GST_STATES.values())),
            "next_number": f"{det['prefix']}/{fy}/{int(last or 0) + 1:05d}" if det["prefix"] else ""}


class InvoiceDetailsBody(BaseModel):
    legal_name: str = Field(min_length=2, max_length=200)
    address: str = Field(min_length=5, max_length=400)
    gstin: str = Field(default="", max_length=15)
    pan: str = Field(default="", max_length=10)
    state: str = Field(default="", max_length=60)
    phone: str = Field(default="", max_length=15)
    email: str = Field(default="", max_length=200)
    prefix: str = Field(default="", max_length=4)
    hsn_gold: str = Field(default="7108", max_length=8)
    hsn_silver: str = Field(default="7106", max_length=8)
    terms: str = Field(default="", max_length=600)
    signatory: str = Field(default="", max_length=80)


@api.put("/jeweller/v3/invoicing/details")
async def jp_invoicing_details(body: InvoiceDetailsBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    gstin, pan, prefix = body.gstin.strip().upper(), body.pan.strip().upper(), body.prefix.strip().upper()
    if not gstin:
        raise HTTPException(400, "GSTIN is mandatory for every shop — enter your 15-character GSTIN")
    if gstin and not inv.GSTIN_RE.match(gstin):
        raise HTTPException(400, "GSTIN must be 15 characters, e.g. 27ABCDE1234F1Z5")
    if gstin and not inv.gst_state(gstin):
        raise HTTPException(400, "The first two digits of the GSTIN are not a valid state code")
    if pan and not re.fullmatch(r"[A-Z]{5}[0-9]{4}[A-Z]", pan):
        raise HTTPException(400, "Enter a valid PAN (e.g. ABCDE1234F)")
    if gstin and pan and gstin[2:12] != pan:
        raise HTTPException(400, "The PAN does not match the PAN inside the GSTIN")
    if prefix and not re.fullmatch(r"[A-Z0-9]{2,4}", prefix):
        raise HTTPException(400, "Invoice prefix must be 2 to 4 letters or digits, e.g. MVZ")
    for label, hsn in (("gold", body.hsn_gold), ("silver", body.hsn_silver)):
        if not re.fullmatch(r"\d{4,8}", hsn.strip()):
            raise HTTPException(400, f"HSN code for {label} must be 4 to 8 digits")
    email = body.email.strip()
    if email and not inv.EMAIL_RE.match(email):
        raise HTTPException(400, "Enter a valid e-mail address")
    rec = {"legal_name": body.legal_name.strip(), "address": body.address.strip(), "gstin": gstin, "pan": pan,
           "state": inv.gst_state(gstin) or body.state.strip(), "phone": norm_phone(body.phone) if body.phone.strip() else "", "email": email,
           "prefix": prefix, "hsn_gold": body.hsn_gold.strip(), "hsn_silver": body.hsn_silver.strip(),
           "terms": body.terms.strip(), "signatory": body.signatory.strip()}
    await _setting(f"inv:{jeweller.id}", json.dumps(rec))
    await audit(db, "jeweller", jeweller, "invoice.details_saved", jeweller.id, {"gstin": bool(gstin), "prefix": prefix}, jeweller.id)
    await db.commit()
    return await jp_invoicing(jeweller)


class MailSettingsBody(BaseModel):
    preset: str = "gmail"
    host: str = Field(default="", max_length=253)
    port: int = 587
    security: str = "starttls"
    username: str = Field(default="", max_length=200)
    password: str = Field(default="", max_length=300)  # empty = keep the saved one
    from_email: str = Field(default="", max_length=200)
    from_name: str = Field(default="", max_length=120)
    reply_to: str = Field(default="", max_length=200)
    enabled: bool = True
    auto_invoice: bool = True


_MAIL_TEST_AT: dict = {}  # scope -> time of the last test mail


async def _save_mail_cfg(scope: str, body: MailSettingsBody, actor_type: str, actor, db: AsyncSession, fallback_name, jid_audit: Optional[str] = None) -> dict:
    cur = await _json_setting(f"mail:{scope}")
    preset = inv.SMTP_PRESETS.get(body.preset)
    if not preset:
        raise HTTPException(400, "Choose your e-mail provider")
    host, port, security = (body.host.strip().lower(), body.port, body.security) if body.preset == "custom" else (preset["host"], preset["port"], preset["security"])
    if security not in ("ssl", "starttls") and not (ALLOW_LOCAL_SMTP and security == "none"):
        raise HTTPException(400, "Security must be SSL or STARTTLS")
    username = body.username.strip()
    from_email, reply_to = body.from_email.strip() or username, body.reply_to.strip()
    for label, v in (("Username (your e-mail address)", username), ("From address", from_email)):
        if not inv.EMAIL_RE.match(v):
            raise HTTPException(400, f"{label} must be a valid e-mail address")
    if reply_to and not inv.EMAIL_RE.match(reply_to):
        raise HTTPException(400, "Reply-to must be a valid e-mail address")
    password = body.password.strip() or _dec(cur.get("password_enc", ""))
    if not password:
        raise HTTPException(400, "Enter the app password of this mailbox")
    try:
        await asyncio.to_thread(inv.check_smtp_target, host, port, ALLOW_LOCAL_SMTP)
    except inv.MailError as e:
        raise HTTPException(400, str(e))
    changed = any(cur.get(k) != v for k, v in (("host", host), ("port", port), ("username", username), ("from_email", from_email))) or bool(body.password.strip())
    rec = {"preset": body.preset, "host": host, "port": port, "security": security, "username": username, "password_enc": _enc(password),
           "from_email": from_email, "from_name": body.from_name.strip()[:120], "reply_to": reply_to,
           "enabled": bool(body.enabled), "auto_invoice": bool(body.auto_invoice), "verified_at": None if changed else cur.get("verified_at")}
    await _setting(f"mail:{scope}", json.dumps(rec))
    await audit(db, actor_type, actor, "mail.config_saved", jid_audit or scope, {"host": host, "enabled": rec["enabled"]}, jid_audit)
    await db.commit()
    return _mail_public(rec, fallback_name)


async def _test_mail_cfg(scope: str, to: str, fallback_name, subject: str, body_text: str) -> dict:
    raw = await _json_setting(f"mail:{scope}")
    pw = _dec(raw.get("password_enc", ""))
    if not raw.get("host") or not pw:
        raise HTTPException(400, "Save your e-mail settings first")
    if time.time() - _MAIL_TEST_AT.get(scope, 0) < 15:
        raise HTTPException(429, "Please wait a few seconds before sending another test")
    _MAIL_TEST_AT[scope] = time.time()
    cfg = {**raw, "password": pw, "from_name": raw.get("from_name") or _mail_fallback_name(fallback_name)}
    try:
        await asyncio.to_thread(inv.send_mail, cfg, to.strip(), subject, body_text, "", (), ALLOW_LOCAL_SMTP)
    except inv.MailError as e:
        raise HTTPException(400, str(e))
    raw["verified_at"] = now_iso()
    await _setting(f"mail:{scope}", json.dumps(raw))
    return {"ok": True, "message": f"Test e-mail sent to {to.strip()}. Check the inbox (and the spam folder).", "email": _mail_public(raw, fallback_name)}


@api.put("/jeweller/v3/invoicing/email")
async def jp_invoicing_email(body: MailSettingsBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    return await _save_mail_cfg(jeweller.id, body, "jeweller", jeweller, db, jeweller, jeweller.id)


class MailTestBody(BaseModel):
    to: str = Field(min_length=5, max_length=200)


@api.post("/jeweller/v3/invoicing/email/test")
async def jp_invoicing_email_test(body: MailTestBody, jeweller: Jeweller = Depends(get_current_jeweller)):
    return await _test_mail_cfg(
        jeweller.id, body.to, jeweller, f"Test e-mail from {jeweller.business_name}",
        f"This is a test e-mail from {jeweller.business_name}.\n\nIf you can read it, invoices will be sent to your customers from this address.",
    )


@api.get("/master/mail")
async def ms_mail_get(admin: MasterAdmin = Depends(get_master_admin)):
    return {"email": _mail_public(await _json_setting("mail:master"), "Vaultra Gold"), "presets": inv.SMTP_PRESETS}


@api.put("/master/mail")
async def ms_mail_put(body: MailSettingsBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    _owner_needed(admin, "change the mail settings")
    email = await _save_mail_cfg("master", body, "master", admin, db, "Vaultra Gold")
    return {"email": email, "presets": inv.SMTP_PRESETS}


@api.post("/master/mail/test")
async def ms_mail_test(body: MailTestBody, admin: MasterAdmin = Depends(get_master_admin)):
    return await _test_mail_cfg(
        "master", body.to, "Vaultra Gold", "Test e-mail from Vaultra Gold",
        "This is a test e-mail from Vaultra Gold.\n\nIf you can read it, Shop Panel password reset codes and platform e-mails can be sent from this address.",
    )


async def _send_invoice_email(txn_id: str, to: str = "", manual: bool = False) -> dict:
    """E-mails the invoice PDF from the shop's mailbox and records the outcome on the transaction."""
    async with AsyncSessionLocal() as db:
        row = (await db.execute(select(Transaction, Customer, Jeweller).join(Customer, Customer.id == Transaction.customer_id).join(
            Jeweller, Jeweller.id == Transaction.jeweller_id).where(Transaction.id == txn_id))).first()
        if not row:
            return {"status": "missing"}
        t, c, j = row
        cfg = await _mail_cfg(j.id)
        if not cfg:
            return {"status": "not_configured", "error": "Connect your e-mail in Invoices & E-mail first"}
        if not manual and not cfg["auto_invoice"]:
            return {"status": "off"}
        to = (to or c.email or "").strip()
        out = {"to": to, "at": now_iso()}
        if not to:
            out |= {"status": "skipped", "error": "The customer has no e-mail address"}
        else:
            doc = await _invoice_doc(t, c, j)
            shop, total = doc["seller"]["name"], inv._inr(doc["total"])
            when = doc["date"].astimezone(inv.IST).strftime("%d %b %Y")
            what = f"{float(t.grams or 0):.4f} g of {_txn_metal(t)} at ₹{inv._inr(t.rate or 0)} per gram"
            text_body = (f"Dear {doc['buyer']['name']},\n\nThank you for your purchase of {what}.\n"
                         f"Your {doc['title'].lower()} {t.invoice_no} dated {when} for ₹{total} is attached to this e-mail.\n\n"
                         f"Regards,\n{shop}" + (f"\n{doc['seller']['phone']}" if doc["seller"]["phone"] else ""))
            html_body = (f"<div style=\"font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1f2937;line-height:1.55\">"
                         f"<p>Dear {html_escape(doc['buyer']['name'])},</p><p>Thank you for your purchase of {html_escape(what)}.</p>"
                         f"<p>Your {html_escape(doc['title'].lower())} <b>{html_escape(t.invoice_no)}</b> dated {when} for <b>₹{total}</b> is attached to this e-mail.</p>"
                         f"<p>Regards,<br><b>{html_escape(shop)}</b>" + (f"<br>{html_escape(doc['seller']['phone'])}" if doc["seller"]["phone"] else "") + "</p></div>")
            try:
                pdf = await asyncio.to_thread(inv.build_invoice_pdf, doc)
                name = "Invoice-" + re.sub(r"[^A-Za-z0-9_-]+", "-", t.invoice_no or "invoice") + ".pdf"
                await asyncio.to_thread(inv.send_mail, cfg | {"from_name": cfg["from_name"] or shop}, to, f"{doc['title']} {t.invoice_no} from {shop}",
                                        text_body, html_body, ((name, pdf, "pdf"),), ALLOW_LOCAL_SMTP)
                out["status"] = "sent"
            except inv.MailError as e:
                out |= {"status": "failed", "error": str(e)[:300]}
        extra = dict(t.extra or {})
        extra["invoice_email"] = out
        t.extra = extra
        await db.commit()
        return out


async def _invoice_email_later(txn_id: str):
    """Queued while the purchase is still being saved, so wait for the commit before reading it back."""
    for delay in (2, 6, 20):
        await asyncio.sleep(delay)
        try:
            if (await _send_invoice_email(txn_id))["status"] != "missing":
                return
        except Exception as e:
            logger.warning(f"Invoice e-mail for {txn_id} failed: {type(e).__name__}: {str(e)[:200]}")
            return


class InvoiceEmailBody(BaseModel):
    to: str = Field(default="", max_length=200)  # empty = the customer's own e-mail address


@api.post("/jeweller/v3/orders/{txn_id}/invoice/email")
async def jp_invoice_email(txn_id: str, body: InvoiceEmailBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    await _invoice_row(db, txn_id, jid=jeweller.id)
    if body.to.strip() and not inv.EMAIL_RE.match(body.to.strip()):
        raise HTTPException(400, "Enter a valid e-mail address")
    r = await _send_invoice_email(txn_id, body.to.strip(), manual=True)
    if r["status"] != "sent":
        raise HTTPException(400, r.get("error") or "The invoice could not be e-mailed")
    return {"ok": True, "message": f"Invoice e-mailed to {r['to']}", "invoice_email": r}


# ── messages: shop / master → customers' in-app inbox, master → shop panels ──
class MessageBody(BaseModel):
    title: str = Field(min_length=3, max_length=120)
    message: str = Field(min_length=3, max_length=1000)
    customer_id: str = Field(default="", max_length=60)   # shop: one customer; empty = all its customers
    audience: str = "customers"                           # master: customers | shops
    jeweller_id: str = Field(default="", max_length=60)   # master: one shop; empty = all shops


async def _notify_customers(db, where: list, title: str, message: str, ntype: str = "message") -> int:
    ids = (await db.execute(select(Customer.id).where(Customer.status == "active", *where))).scalars().all()
    for i in range(0, len(ids), 1000):
        await db.execute(insert(Notification), [{"id": str(uuid.uuid4()), "customer_id": cid, "title": title, "message": message,
                                                 "type": ntype, "read": False, "created_at": now_utc()} for cid in ids[i:i + 1000]])
    return len(ids)


def _ann_dict(a, me: str = "", names: Optional[dict] = None) -> dict:
    read_by = a.read_by or {}
    d = {"id": a.id, "audience": a.audience, "sender": a.sender, "sender_name": a.sender_name or "", "jeweller_id": a.jeweller_id,
         "target": a.target_name or "", "title": a.title, "message": a.message, "recipients": a.recipients or 0,
         "created_at": a.created_at.isoformat() if a.created_at else ""}
    if me:
        d["read"] = me in read_by
    if names is not None:
        d["read_by"] = [{"shop": names.get(k, k), "at": v} for k, v in read_by.items()]
    return d


@api.post("/jeweller/v3/messages")
async def jp_message_send(body: MessageBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    title, message = body.title.strip(), body.message.strip()
    sent_today = (await db.execute(select(func.count()).select_from(Announcement).where(
        Announcement.sender == "shop", Announcement.jeweller_id == jeweller.id, Announcement.created_at >= now_utc() - timedelta(hours=24)))).scalar() or 0
    if sent_today >= MSG_DAILY_LIMIT:
        raise HTTPException(429, f"You can send up to {MSG_DAILY_LIMIT} messages in 24 hours. Please try again later.")
    where, target = [Customer.jeweller_id == jeweller.id], ""
    if body.customer_id:
        c = (await db.execute(select(Customer).where(Customer.id == body.customer_id, Customer.jeweller_id == jeweller.id))).scalar_one_or_none()
        if not c:
            raise HTTPException(404, "Customer not found")
        where.append(Customer.id == c.id)
        target = f"{_cname(c)} ({c.phone})"
    n = await _notify_customers(db, where, title, message, "message" if body.customer_id else "offer")
    if not n:
        raise HTTPException(400, "There are no active customers to send this to yet")
    a = Announcement(id=str(uuid.uuid4()), audience="customers", sender="shop", sender_name=jeweller.business_name, jeweller_id=jeweller.id,
                     customer_id=body.customer_id or None, target_name=target, title=title, message=message, recipients=n)
    db.add(a)
    await audit(db, "jeweller", jeweller, "message.sent", target or "all customers", {"title": title, "recipients": n}, jeweller.id)
    await db.commit()
    return _ann_dict(a)


def _shop_updates_q(jeweller):
    return select(Announcement).where(Announcement.audience == "shops", or_(Announcement.jeweller_id == jeweller.id, Announcement.jeweller_id.is_(None)),
                                      Announcement.created_at >= jeweller.created_at)


@api.get("/jeweller/v3/messages")
async def jp_messages(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    sent = (await db.execute(select(Announcement).where(Announcement.audience == "customers", Announcement.jeweller_id == jeweller.id)
                             .order_by(desc(Announcement.created_at)).limit(100))).scalars().all()
    updates = (await db.execute(_shop_updates_q(jeweller).order_by(desc(Announcement.created_at)).limit(100))).scalars().all()
    since = now_utc() - timedelta(hours=24)
    return {"sent": [_ann_dict(a) for a in sent], "updates": [_ann_dict(a, me=jeweller.id) for a in updates],
            "unread": sum(1 for a in updates if jeweller.id not in (a.read_by or {})),
            "daily_limit": MSG_DAILY_LIMIT, "sent_today": sum(1 for a in sent if a.sender == "shop" and a.created_at and a.created_at >= since)}


@api.post("/jeweller/v3/updates/{aid}/read")
async def jp_update_read(aid: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    a = (await db.execute(_shop_updates_q(jeweller).where(Announcement.id == aid).with_for_update())).scalar_one_or_none()
    if not a:
        raise HTTPException(404, "Update not found")
    if jeweller.id not in (a.read_by or {}):
        a.read_by = {**(a.read_by or {}), jeweller.id: now_iso()}
        await db.commit()
    return {"ok": True}


@api.post("/master/v3/messages")
async def mp_message_send(body: MessageBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    if body.audience not in ("customers", "shops"):
        raise HTTPException(400, "Send to customers or to shops")
    title, message = body.title.strip(), body.message.strip()
    j = None
    if body.jeweller_id:
        j = (await db.execute(select(Jeweller).where(Jeweller.id == body.jeweller_id))).scalar_one_or_none()
        if not j:
            raise HTTPException(404, "Shop not found")
    if body.audience == "customers":
        n = await _notify_customers(db, [Customer.jeweller_id == j.id] if j else [], title, message, "offer")
        if not n:
            raise HTTPException(400, "There are no active customers to send this to yet")
    else:
        n = 1 if j else ((await db.execute(select(func.count()).select_from(Jeweller).where(Jeweller.status == "active"))).scalar() or 0)
    a = Announcement(id=str(uuid.uuid4()), audience=body.audience, sender="master", sender_name=getattr(admin, "name", "") or getattr(admin, "username", "") or "Master",
                     jeweller_id=j.id if j else None, target_name=j.business_name if j else "", title=title, message=message, recipients=n)
    db.add(a)
    await audit(db, "master", admin, "message.sent", f"{body.audience}: {j.business_name if j else 'all shops'}", {"title": title, "recipients": n}, j.id if j else None)
    await db.commit()
    return _ann_dict(a, names={})


@api.get("/master/v3/messages")
async def mp_messages(admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(Announcement).order_by(desc(Announcement.created_at)).limit(200))).scalars().all()
    names = {j.id: j.business_name for j in (await db.execute(select(Jeweller))).scalars().all()}
    return {"messages": [_ann_dict(a, names=names) | {"shop": names.get(a.jeweller_id, "") if a.jeweller_id else ""} for a in rows],
            "shops": [{"id": k, "name": v} for k, v in sorted(names.items(), key=lambda kv: kv[1].lower())]}


@api.post("/master/v3/messages/{aid}/withdraw")
async def mp_message_withdraw(aid: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    a = (await db.execute(select(Announcement).where(Announcement.id == aid))).scalar_one_or_none()
    if not a:
        raise HTTPException(404, "Message not found")
    if a.audience != "shops":
        raise HTTPException(400, "Messages to customers are already in their inbox and cannot be withdrawn")
    await db.delete(a)
    await audit(db, "master", admin, "message.withdrawn", a.title, {}, a.jeweller_id)
    await db.commit()
    return {"ok": True}


# ═══════════════════ APP STUDIO (white-label apps) ══════════════════════════════
def _public_base(request: Request):
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


def _site_base(request: Request):
    """Public HTTPS origin baked into branded apps and store kits. PUBLIC_BASE_URL in .env wins over the request host."""
    return (os.environ.get("PUBLIC_BASE_URL") or "").strip().rstrip("/") or _public_base(request)


def app_studio_row(j, base, links: Optional[dict] = None):
    cfg = wl.tenant_config(j, base)
    host = base.replace("https://", "").replace("http://", "").split("/")[0]
    urls = _shop_app_links(j, host, base, links)
    return {"id": j.id, "business_name": j.business_name, "city": j.city, "status": j.status, "phone": j.phone, "email": j.email,
            "app_name": j.app_name or "", "bundle_id": j.bundle_id or "", "theme_preset": j.theme_preset or "",
            "primary_color": j.primary_color or "", "secondary_color": j.secondary_color or "",
            "accent_color": getattr(j, "accent_color", "") or "", "background_color": getattr(j, "background_color", "") or "",
            "text_color": getattr(j, "text_color", "") or "", "app_font": wl.font_key(getattr(j, "app_font", "")),
            "font_scale": wl.font_scale(j), "button_color": getattr(j, "button_color", "") or "",
            "address": j.address or "", "store_lat": j.store_lat, "store_lng": j.store_lng, "store_hours": j.store_hours or "",
            "logo_url": j.logo_url or "", "splash_url": j.splash_url or "", "app_version": j.app_version or "1.0.0",
            "app_status": j.app_status or "details_pending", "support_email": j.support_email or "",
            "store_short": j.store_short or "", "store_long": j.store_long or "", "store_keywords": j.store_keywords or "",
            "domain": j.domain or "", "admin_domain": j.admin_domain or "", "suggested_bundle_id": wl.default_bundle_id(j.business_name), "config": cfg,
            "store_creds_key": getattr(j, "store_creds_key", "") or "", "app_build_number": int(getattr(j, "app_build_number", 0) or 0),
            "karats": karat_rates(j.id), "silver_buy": silver_rate(j.id)[0],
            "play_store_url": urls["saved_play_store_url"], "app_store_url": urls["app_store_url"], "app_page_url": urls["app_page_url"]}


def _auto_status(j):
    """Move forward through the first steps automatically; built/submitted/live are set by the admin."""
    cur = j.app_status or "details_pending"
    if wl.APP_STATUSES.index(cur) >= wl.APP_STATUSES.index("config_ready"):
        return cur
    if j.app_name and j.bundle_id and j.theme_preset:
        return "config_ready" if j.logo_url else "theme_selected"
    return "details_pending"


def _status_after_edit(j):
    """Like _auto_status, but steps back to an earlier stage if required details were removed."""
    ready = "config_ready" if (j.app_name and j.bundle_id and j.theme_preset and j.logo_url) else \
        "theme_selected" if (j.app_name and j.bundle_id and j.theme_preset) else "details_pending"
    cur = j.app_status or "details_pending"
    return cur if ready == "config_ready" and wl.APP_STATUSES.index(cur) >= wl.APP_STATUSES.index("config_ready") else ready


@api.get("/master/app-studio")
async def ms_list(request: Request, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    base = _site_base(request)
    js = (await db.execute(select(Jeweller).order_by(Jeweller.created_at))).scalars().all()
    link_rows = (await db.execute(text("SELECT key, value FROM app_settings WHERE key LIKE 'store_links:%'"))).fetchall()
    links_by_j = {}
    for k, v in link_rows:
        try:
            links_by_j[k.split(":", 1)[1]] = json.loads(v)
        except Exception:
            pass
    cname_target = base.replace("https://", "").replace("http://", "").split("/")[0] or request_host(request)
    target_ips = await _resolve_ips(cname_target)
    server_ip = (os.environ.get("SERVER_PUBLIC_IP") or "").strip() or (target_ips[0] if target_ips else "13.233.54.98")
    presets = {k: {kk: vv for kk, vv in v.items()} for k, v in wl.THEME_PRESETS.items()}
    return {"presets": presets, "statuses": [{"key": s, "label": wl.APP_STATUS_LABEL[s]} for s in wl.APP_STATUSES],
            "fonts": wl.font_catalog(await _json_setting("studio:font_pairs")), "default_font": wl.DEFAULT_FONT,
            "cname_target": cname_target, "server_ip": server_ip,
            "karats": karat_rates(), "price": price_payload(), "apps": [app_studio_row(j, base, links_by_j.get(j.id)) for j in js]}


class FontPairBody(BaseModel):
    label: str = Field(min_length=2, max_length=40)
    body: str
    display: str


@api.post("/master/app-studio/font-pairs")
async def ms_font_pair_save(body: FontPairBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    """Save the Master's own Ready Pair (body + heading font) so it can be picked for any jeweller."""
    if body.body not in wl.FONT_LIBRARY or body.display not in wl.FONT_LIBRARY:
        raise HTTPException(400, "Unknown font")
    label = re.sub(r"\s+", " ", body.label).strip()
    pairs = await _json_setting("studio:font_pairs")
    if any(v.get("body") == body.body and v.get("display") == body.display for v in pairs.values() if isinstance(v, dict)) or \
            any(b == body.body and d == body.display for _, b, d in wl.FONT_PAIRS.values()):
        raise HTTPException(409, "This pairing already exists in the list")
    if len(pairs) >= 40:
        raise HTTPException(400, "You can save up to 40 pairings. Delete one first.")
    pairs["my-" + uuid.uuid4().hex[:8]] = {"label": label, "body": body.body, "display": body.display}
    await _setting("studio:font_pairs", json.dumps(pairs))
    await audit(db, "master", admin, "app.font_pair.save", label, {"body": body.body, "display": body.display})
    await db.commit()
    return wl.font_catalog(pairs)


@api.delete("/master/app-studio/font-pairs/{key}")
async def ms_font_pair_delete(key: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    pairs = await _json_setting("studio:font_pairs")
    gone = pairs.pop(key, None)
    if gone is None:
        raise HTTPException(404, "Pairing not found")
    await _setting("studio:font_pairs", json.dumps(pairs))  # shops using it keep their fonts (stored as body|heading)
    await audit(db, "master", admin, "app.font_pair.delete", str(gone.get("label") or key), {})
    await db.commit()
    return wl.font_catalog(pairs)


_FONT_FILE_RE = re.compile(r"^[a-z0-9-]+-[1-9]00\.ttf$")


@api.get("/fonts/{fname}")
async def app_font_file(fname: str):
    """App Studio font files: used by the customer app (downloaded at start-up) and the App Studio preview."""
    path = wl.APP_FONT_DIR / fname
    if not _FONT_FILE_RE.match(fname) or not path.is_file():
        raise HTTPException(404, "Font not found")
    return FileResponse(path, media_type="font/ttf", headers={"Cache-Control": "public, max-age=31536000, immutable",
                                                              "Access-Control-Allow-Origin": "*"})


class AppStudioUpdate(BaseModel):
    app_name: str = Field(min_length=2, max_length=30)
    bundle_id: str = ""
    theme_preset: str
    primary_color: str = ""
    secondary_color: str = ""
    accent_color: str = ""
    background_color: str = ""
    text_color: str = ""
    app_font: str = Field(default="", max_length=60)
    font_scale: Optional[float] = Field(default=None, ge=0.85, le=1.25)
    button_color: Optional[str] = None  # "" = the theme's champagne gold
    store_lat: Optional[float] = None
    store_lng: Optional[float] = None
    store_hours: str = Field(default="", max_length=120)
    logo_url: str = ""
    splash_url: str = ""
    app_version: str = Field(default="1.0.0", pattern=r"^\d+\.\d+\.\d+$")
    support_email: str = ""
    store_short: str = Field(default="", max_length=80)
    store_long: str = Field(default="", max_length=4000)
    store_keywords: str = Field(default="", max_length=100)
    domain: Optional[str] = None
    admin_domain: Optional[str] = None
    play_store_url: Optional[str] = None
    app_store_url: Optional[str] = None
    # Suffix of the GitHub secrets that hold this jeweller's own Play / App Store credentials (e.g. SHARMA)
    store_creds_key: str = Field(default="", pattern=r"^[A-Za-z0-9_]{0,40}$")


@api.put("/master/app-studio/{jid}")
async def ms_update(jid: str, body: AppStudioUpdate, request: Request, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    if body.theme_preset not in wl.THEME_PRESETS:
        raise HTTPException(400, "Unknown theme")
    bundle = (body.bundle_id or wl.default_bundle_id(j.business_name)).strip().lower()
    if not wl.valid_bundle_id(bundle):
        raise HTTPException(400, "App ID must look like in.shopname.gold (lowercase letters/digits, at least 3 parts)")
    clash = (await db.execute(select(Jeweller.id).where(Jeweller.bundle_id == bundle, Jeweller.id != jid))).first()
    if clash:
        raise HTTPException(409, "This App ID is already used by another shop")
    j.app_name, j.bundle_id, j.theme_preset = body.app_name.strip(), bundle, body.theme_preset
    hex_re = re.compile(r"^#[0-9A-Fa-f]{6}$")
    for field in ("primary_color", "secondary_color", "accent_color", "background_color", "text_color"):
        val = (getattr(body, field) or "").strip()
        if val and not hex_re.match(val):
            raise HTTPException(400, f"{field.replace('_', ' ').capitalize()} must be a colour code like #7A243C")
        if val:
            setattr(j, field, val.upper())
    if body.app_font:
        ok = body.app_font in wl.FONT_PAIRS or ("|" in body.app_font and all(x in wl.FONT_LIBRARY for x in body.app_font.split("|", 1)))
        if not ok:
            raise HTTPException(400, "Unknown font")
        j.app_font = wl.font_key(body.app_font)
    if body.font_scale is not None:
        j.font_scale = round(body.font_scale, 2)
    if body.button_color is not None:
        bc = body.button_color.strip().upper()
        if bc and not hex_re.match(bc):
            raise HTTPException(400, "Button colour must be a colour code like #C9A45C")
        j.button_color = bc
    j.store_lat, j.store_lng = body.store_lat, body.store_lng
    j.store_hours = (body.store_hours or "").strip()
    j.logo_url, j.splash_url, j.app_version = body.logo_url, body.splash_url, body.app_version
    j.support_email, j.store_short, j.store_long, j.store_keywords = clean_email(body.support_email, label="Support email"), body.store_short.strip(), body.store_long.strip(), body.store_keywords.strip()
    if (body.store_creds_key or "").strip():  # blank keeps the auto-generated key (signing secrets live under it)
        j.store_creds_key = body.store_creds_key.strip().upper()
    if body.domain is not None or body.admin_domain is not None:
        await _apply_jeweller_domains(
            db, j,
            body.domain if body.domain is not None else (j.domain or ""),
            body.admin_domain if body.admin_domain is not None else (j.admin_domain or ""),
        )
    links = await _json_setting(f"store_links:{j.id}")
    if body.play_store_url is not None or body.app_store_url is not None:
        links = {
            "play_store_url": _clean_store_url(body.play_store_url, "Google Play Store link") if body.play_store_url is not None else links.get("play_store_url", ""),
            "app_store_url": _clean_store_url(body.app_store_url, "Apple App Store link") if body.app_store_url is not None else links.get("app_store_url", ""),
        }
        await _setting(f"store_links:{j.id}", json.dumps(links))
    j.app_status = _status_after_edit(j)
    await audit(db, "master", admin, "app.update", j.business_name, {"app_name": j.app_name, "bundle_id": bundle, "theme": j.theme_preset}, j.id)
    await db.commit()
    await _ensure_web_address(db, j)
    return app_studio_row(j, _site_base(request), links)


class AppStatusUpdate(BaseModel):
    status: str


@api.put("/master/app-studio/{jid}/status")
async def ms_status(jid: str, body: AppStatusUpdate, request: Request, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    if body.status not in wl.APP_STATUSES:
        raise HTTPException(400, "Unknown status")
    if wl.APP_STATUSES.index(body.status) >= wl.APP_STATUSES.index("built") and _auto_status(j) != "config_ready" and (j.app_status or "") not in ("config_ready", "built", "submitted", "live"):
        raise HTTPException(400, "Complete app name, App ID, theme and logo first")
    j.app_status = body.status
    await audit(db, "master", admin, "app.status", j.business_name, {"status": body.status}, j.id)
    await db.commit()
    return app_studio_row(j, _site_base(request), await _json_setting(f"store_links:{j.id}"))


async def _file_bytes(url, db):
    m = re.match(r"^/api/files/([\w-]+)$", url or "")
    if not m:
        return None
    u = (await db.execute(select(Upload).where(Upload.id == m.group(1)))).scalar_one_or_none()
    if not u:
        return None
    data, _ = await run_in_threadpool(_storage_get, u.path)
    return data


class AppBuildTrigger(BaseModel):
    platform: str = "android_apk"  # android_apk, android_bundle, android, ios, all
    submit: bool = False  # also upload the .AAB to Play (internal track) / the .IPA to TestFlight


def _build_base(request: Request) -> str:
    """HTTPS origin the branded app will talk to. Plain http is refused: iOS ATS blocks it and Play rejects
    cleartext for a payments/KYC app. Override with PUBLIC_BASE_URL=https://... (ALLOW_HTTP_BUILD=1 for test APKs only)."""
    base = _site_base(request)
    if not base.lower().startswith("https://") and os.environ.get("ALLOW_HTTP_BUILD", "0") != "1":
        raise HTTPException(400, "Store builds need an HTTPS backend. Open the Master panel over https:// or set "
                                 "PUBLIC_BASE_URL=https://your-domain in backend/.env (set ALLOW_HTTP_BUILD=1 only for test APKs).")
    return base


def _gh_headers():
    gh_token = (os.environ.get("GITHUB_TOKEN") or "").strip()
    if not gh_token:
        raise HTTPException(400, "GITHUB_TOKEN is not configured in backend/.env")
    return {
        "Authorization": f"Bearer {gh_token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }


def _gh_repo():
    return (os.environ.get("GITHUB_REPO") or "vaultragold-dev/Vaultra-Gold").strip()


# ─── Store signing automation (App Studio -> Step 5 -> Store Signing & Accounts) ─────────────────────────
from fastapi import Form

ANDROID_PLATFORMS = ("android_apk", "android_bundle", "android", "all")
IOS_PLATFORMS = ("ios", "all")


def _gh_signing():
    return ss.GitHub((os.environ.get("GITHUB_TOKEN") or "").strip(), _gh_repo())


async def _signing_call(fn, *args):
    try:
        return await run_in_threadpool(fn, *args)
    except ss.SigningError as e:
        raise HTTPException(e.status, str(e))
    except _requests.RequestException as e:
        raise HTTPException(502, f"GitHub / Apple unreachable ({type(e).__name__}). Please try again.")


async def _ensure_store_key(db, j) -> str:
    if j.store_creds_key:
        return j.store_creds_key
    taken = {k for (k,) in (await db.execute(select(Jeweller.store_creds_key).where(Jeweller.id != j.id))).all() if k}
    j.store_creds_key = ss.make_store_key(j.business_name, j.id, taken)
    return j.store_creds_key


async def _android_ks(jid):
    return ss.unseal(await _setting(f"signing_android:{jid}"))


async def _apple_accounts():
    return (ss.unseal(await _setting("apple_accounts")) or {}).get("items", [])


async def _apple_sel(jid):
    raw = await _setting(f"signing_apple:{jid}")
    return json.loads(raw) if raw else {}


async def _play_sel(jid):
    raw = await _setting(f"signing_play:{jid}")
    return json.loads(raw) if raw else {}


async def _create_android(db, j, replace: bool = False):
    key = await _ensure_store_key(db, j)
    old = await _android_ks(j.id)
    ks_data = None if replace else old
    if not ks_data:
        if old:  # keep the replaced keystore forever - an app already on Play may still need it
            await _setting(f"signing_android_old:{j.id}:{int(time.time())}", ss.seal(old))
        ks_data = await _signing_call(ss.generate_keystore, j.business_name)
        ks_data["synced_at"] = None
        await _setting(f"signing_android:{j.id}", ss.seal(ks_data))  # save before pushing: never lose a generated key
    gh = _gh_signing()
    await _signing_call(gh.put_many, ss.android_secrets(ks_data, key))
    ks_data["synced_at"], ks_data["key"] = now_iso(), key
    await _setting(f"signing_android:{j.id}", ss.seal(ks_data))
    return ks_data


async def _ensure_signing(db, j, platform: str, submit: bool):
    """Called before every cloud build: creates whatever can be created automatically and stops early with a clear
    message for what only a person can provide (Apple account, Play service account)."""
    await _ensure_store_key(db, j)
    gh = _gh_signing()
    if platform in ANDROID_PLATFORMS:
        ks_data = await _android_ks(j.id)
        if not ks_data or not ks_data.get("synced_at") or ks_data.get("key") != j.store_creds_key:
            await _create_android(db, j)
    if platform in IOS_PLATFORMS and not (await _apple_sel(j.id)).get("synced_at"):
        if not await _signing_call(gh.exists, "APPLE_TEAM_ID"):
            raise HTTPException(400, "Connect an Apple Developer account first: App Studio -> Step 5 -> Store Signing -> Apple account")
    if submit and platform in ("android_bundle", "android", "all") and not (await _play_sel(j.id)).get("synced_at"):
        if not await _signing_call(gh.exists, "PLAY_SERVICE_ACCOUNT_JSON"):
            raise HTTPException(400, "Add the Google Play service-account JSON in Step 5 -> Store Signing -> Play auto-upload, or untick 'Upload to store'")


async def _shop(db, jid):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    return j


def _acc_public(a):
    return {"id": a["id"], "name": a["name"], "team_id": a["team_id"], "key_id": a["key_id"],
            "issuer_id": ss.mask(a["issuer_id"], 6), "verified_at": a.get("verified_at"), "is_default": bool(a.get("is_default"))}


@api.get("/master/app-studio/{jid}/signing")
async def ms_signing_status(jid: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = await _shop(db, jid)
    ks_data = await _android_ks(jid)
    sel = await _apple_sel(jid)
    accs = await _apple_accounts()
    play = await _play_sel(jid)
    try:
        gh = await run_in_threadpool(_gh_signing().check)
    except ss.SigningError as e:
        gh = {"ok": False, "error": str(e)}
    return {
        "store_key": j.store_creds_key or "",
        "github": gh,
        "android": {"ready": bool(ks_data and ks_data.get("synced_at")), "created": bool(ks_data),
                    "alias": (ks_data or {}).get("alias", ""), "password": ss.mask((ks_data or {}).get("password", "")),
                    "sha256": (ks_data or {}).get("sha256", ""), "created_at": (ks_data or {}).get("created_at"),
                    "valid_to": (ks_data or {}).get("valid_to"), "synced_at": (ks_data or {}).get("synced_at")},
        "apple": {"selected": sel.get("account_id") or "", "synced_at": sel.get("synced_at"),
                  "accounts": [_acc_public(a) for a in accs]},
        "play": {"ready": bool(play.get("synced_at")), "synced_at": play.get("synced_at"), "client_email": play.get("client_email", "")},
    }


class AndroidSigningIn(BaseModel):
    replace: bool = False
    confirm: str = ""


@api.post("/master/app-studio/{jid}/signing/android")
async def ms_signing_android(jid: str, body: AndroidSigningIn, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    _owner_needed(admin, "change signing keys")
    j = await _shop(db, jid)
    if body.replace and body.confirm.strip().upper() != "REPLACE":
        raise HTTPException(400, "Type REPLACE to confirm - an app already on Play Store can only be updated with its original keystore")
    ks_data = await _create_android(db, j, replace=body.replace)
    await audit(db, "master", admin, "app.signing.android", j.business_name, {"replace": body.replace, "sha256": ks_data["sha256"], "key": j.store_creds_key}, j.id)
    await db.commit()
    return {"ok": True, "message": ("New keystore created" if body.replace else "Android keystore ready") + f" · saved to GitHub as *_{j.store_creds_key}"}


@api.get("/master/app-studio/{jid}/signing/android/backup")
async def ms_signing_backup(jid: str, request: Request, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    _owner_needed(admin, "download a signing key")
    # SECURITY: a keystore + its password together is total signing compromise for a tenant. Throttle so a
    # phished/stolen master token can't bulk-exfiltrate every jeweller's keystore.
    if not _rate_ok("ks-backup", admin.id, 10, 3600):
        raise HTTPException(429, "Keystore download limit reached. Try again later.")
    j = await _shop(db, jid)
    ks_data = await _android_ks(jid)
    if not ks_data:
        raise HTTPException(404, "No keystore yet - it is created on the first build")
    data = ss.keystore_backup_zip(ks_data, j.business_name, j.store_creds_key or "", j.bundle_id or "")
    await audit(db, "master", admin, "app.signing.backup", j.business_name, {"key": j.store_creds_key}, j.id)
    await db.commit()
    fn = f"{(j.bundle_id or 'app').replace('.', '-')}-keystore-backup.zip"
    return Response(content=data, media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{fn}"'})


@api.post("/master/apple-accounts")
async def ms_apple_add(name: str = Form(...), team_id: str = Form(...), key_id: str = Form(...), issuer_id: str = Form(...),
                       jid: str = Form(""), p8: UploadFile = File(...),
                       admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    raw = (await p8.read())[:20000].decode("utf-8", errors="ignore")
    try:
        acc = ss.clean_apple(team_id, key_id, issuer_id, raw)
    except ss.SigningError as e:
        raise HTTPException(e.status, str(e))
    await _signing_call(ss.verify_apple, acc)
    accs = [a for a in await _apple_accounts() if a["key_id"] != acc["key_id"]]
    acc.update(id=uuid.uuid4().hex[:12], name=(name or "").strip()[:80] or acc["team_id"], verified_at=now_iso())
    accs.append(acc)
    await _setting("apple_accounts", ss.seal({"items": accs}))
    await audit(db, "master", admin, "app.signing.apple_add", acc["name"], {"team_id": acc["team_id"], "key_id": acc["key_id"]})
    await db.commit()
    out = {"ok": True, "account": _acc_public(acc), "message": f"Apple key verified for team {acc['team_id']}"}
    if jid:
        out.update(await _attach_apple(db, admin, await _shop(db, jid), acc["id"]))
    return out


async def _attach_apple(db, admin, j, account_id: str):
    key = await _ensure_store_key(db, j)
    gh = _gh_signing()
    if account_id in ("", "default"):  # fall back to the unsuffixed platform secrets
        for n in ss.APPLE_SECRET_NAMES:
            await _signing_call(gh.delete, f"{n}_{key}")
        await _setting(f"signing_apple:{j.id}", json.dumps({"account_id": "default", "synced_at": None}))
        msg = "Using the Vaultra default Apple account"
    else:
        acc = next((a for a in await _apple_accounts() if a["id"] == account_id), None)
        if not acc:
            raise HTTPException(404, "Apple account not found")
        await _signing_call(gh.put_many, ss.apple_secrets(acc, key))
        await _setting(f"signing_apple:{j.id}", json.dumps({"account_id": acc["id"], "synced_at": now_iso()}))
        msg = f"Apple account {acc['name']} connected · saved to GitHub as *_{key}"
    await audit(db, "master", admin, "app.signing.apple", j.business_name, {"account": account_id, "key": key}, j.id)
    await db.commit()
    return {"ok": True, "message": msg}


class AppleSelectIn(BaseModel):
    account_id: str = ""


@api.post("/master/app-studio/{jid}/signing/apple")
async def ms_signing_apple(jid: str, body: AppleSelectIn, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    return await _attach_apple(db, admin, await _shop(db, jid), body.account_id)


@api.post("/master/apple-accounts/{aid}/default")
async def ms_apple_default(aid: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    accs = await _apple_accounts()
    acc = next((a for a in accs if a["id"] == aid), None)
    if not acc:
        raise HTTPException(404, "Apple account not found")
    vals = {k.rsplit("_", 1)[0]: v for k, v in ss.apple_secrets(acc, "X").items()}
    await _signing_call(_gh_signing().put_many, vals)
    for a in accs:
        a["is_default"] = a["id"] == aid
    await _setting("apple_accounts", ss.seal({"items": accs}))
    await audit(db, "master", admin, "app.signing.apple_default", acc["name"], {"team_id": acc["team_id"]})
    await db.commit()
    return {"ok": True, "message": f"{acc['name']} is now the Vaultra default Apple account"}


@api.post("/master/app-studio/{jid}/signing/play")
async def ms_signing_play(jid: str, file: UploadFile = File(...), admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = await _shop(db, jid)
    raw = (await file.read())[:50000].decode("utf-8", errors="ignore")
    try:
        js = ss.clean_play_json(raw)
    except ss.SigningError as e:
        raise HTTPException(e.status, str(e))
    key = await _ensure_store_key(db, j)
    await _signing_call(_gh_signing().put, f"PLAY_SERVICE_ACCOUNT_JSON_{key}", js)
    email = json.loads(js).get("client_email", "")
    await _setting(f"signing_play:{j.id}", json.dumps({"synced_at": now_iso(), "client_email": email}))
    await audit(db, "master", admin, "app.signing.play", j.business_name, {"client_email": email, "key": key}, j.id)
    await db.commit()
    return {"ok": True, "message": f"Play upload key saved for {email}"}


def _find_new_run(headers, gh_repo, since):
    """Newest build-branded-app run created after `since` (the dispatch moment), else None."""
    r = _requests.get(f"https://api.github.com/repos/{gh_repo}/actions/workflows/build-branded-app.yml/runs?event=workflow_dispatch&per_page=10",
                      headers=headers, timeout=15)
    if r.status_code != 200:
        return None
    for run in r.json().get("workflow_runs") or []:
        try:
            created = datetime.fromisoformat((run.get("created_at") or "").replace("Z", "+00:00"))
        except ValueError:
            continue
        if created >= since - timedelta(seconds=20):
            return run.get("id")
    return None


@api.post("/master/app-studio/{jid}/build")
async def ms_trigger_build(jid: str, body: AppBuildTrigger, request: Request, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    if not (j.app_name and j.bundle_id and j.theme_preset):
        raise HTTPException(400, "Save app name, App ID and theme first before building")
    headers = _gh_headers()
    gh_repo = _gh_repo()
    gh_ref = (os.environ.get("GITHUB_REF") or "main").strip()
    public_url = _build_base(request)
    platform = body.platform if body.platform in ("android_apk", "android_bundle", "android", "ios", "all") else "android_apk"
    if body.submit and platform == "android_apk":
        raise HTTPException(400, "Store upload needs a Play Store .AAB or iOS build, not a test APK")
    # Keystore / store key are created automatically; Apple / Play accounts must already be connected
    await _ensure_signing(db, j, platform, body.submit)
    # Every cloud build gets the next version code / build number: Play and App Store Connect reject a repeated one.
    j.app_build_number = int(j.app_build_number or 0) + 1
    inputs = {
        "tenant_id": str(j.id),
        "app_name": str(j.app_name),
        "bundle_id": str(j.bundle_id),
        "theme_preset": str(j.theme_preset if j.theme_preset in wl.THEME_PRESETS else "royal_gold"),
        "app_version": str(j.app_version or "1.0.0"),
        "version_code": str(j.app_build_number),
        "api_base_url": str(public_url),
        "platform": platform,
        "credentials_key": str(j.store_creds_key or ""),
        "submit": "true" if body.submit else "false",
    }
    dispatched_at = datetime.now(timezone.utc)

    def _dispatch_and_find():
        url = f"https://api.github.com/repos/{gh_repo}/actions/workflows/build-branded-app.yml/dispatches"
        r = _requests.post(url, headers=headers, json={"ref": gh_ref, "inputs": inputs}, timeout=20)
        if r.status_code not in (200, 201, 204):
            return r.status_code, r.text, None
        run_id = None
        for _ in range(4):  # GitHub needs a moment to create the run - never pick an older run by mistake
            time.sleep(1.5)
            run_id = _find_new_run(headers, gh_repo, dispatched_at)
            if run_id:
                break
        return r.status_code, "", run_id

    code, err_txt, run_id = await run_in_threadpool(_dispatch_and_find)
    if code not in (200, 201, 204):
        raise HTTPException(502, f"Cloud build trigger failed ({code}): {err_txt[:200]}")
    meta = {
        "run_id": run_id,
        "tenant_id": j.id,
        "app_name": j.app_name,
        "bundle_id": j.bundle_id,
        "app_version": j.app_version or "1.0.0",
        "build_number": j.app_build_number,
        "platform": inputs["platform"],
        "submit": body.submit,
        "credentials_key": inputs["credentials_key"],
        "started_at": now_iso(),
        "dispatched_at": dispatched_at.isoformat(),
    }
    await _setting(f"app_build:{j.id}", json.dumps(meta))
    await audit(db, "master", admin, "app.build_trigger", j.business_name, meta, j.id)
    await db.commit()
    return {
        "ok": True,
        "run_id": run_id,
        "message": f"Cloud build #{j.app_build_number} ({inputs['platform']}) started for {j.app_name}" + (" - will upload to the store when done" if body.submit else "") + "...",
        "row": app_studio_row(j, public_url, await _json_setting(f"store_links:{j.id}")),
    }


@api.post("/master/app-studio/{jid}/cancel")
async def ms_cancel_build(jid: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    raw = await _setting(f"app_build:{jid}")
    meta = json.loads(raw) if raw else {}
    run_id = meta.get("run_id")
    headers = _gh_headers()
    gh_repo = _gh_repo()
    if run_id:
        def _cancel():
            url = f"https://api.github.com/repos/{gh_repo}/actions/runs/{run_id}/cancel"
            return _requests.post(url, headers=headers, timeout=15)
        await run_in_threadpool(_cancel)
    meta["status"] = "cancelled"
    meta["conclusion"] = "cancelled"
    await _setting(f"app_build:{jid}", json.dumps(meta))
    return {"ok": True, "message": "Build cancelled"}


@api.get("/master/app-studio/{jid}/build-status")
async def ms_build_status(jid: str, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    raw = await _setting(f"app_build:{jid}")
    meta = json.loads(raw) if raw else {}
    run_id = meta.get("run_id")
    headers = _gh_headers()
    gh_repo = _gh_repo()
    if not run_id and meta.get("dispatched_at"):
        since = datetime.fromisoformat(meta["dispatched_at"])
        if datetime.now(timezone.utc) - since < timedelta(minutes=20):
            run_id = await run_in_threadpool(_find_new_run, headers, gh_repo, since)
            if run_id:
                meta["run_id"] = run_id
                await _setting(f"app_build:{jid}", json.dumps(meta))

    bundle = j.bundle_id or wl.default_bundle_id(j.business_name)

    def _fetch_status():
        """Live run status with every job's steps. While a run is active only 2 GitHub calls are made per poll
        (run + jobs) so the panel can poll every 3 seconds without hitting GitHub's rate limit."""
        def _artifacts(rid):
            arts = {}
            if rid:
                ar = _requests.get(f"https://api.github.com/repos/{gh_repo}/actions/runs/{rid}/artifacts", headers=headers, timeout=15)
                if ar.status_code == 200:
                    for a in ar.json().get("artifacts", []):
                        if not a.get("expired") and (a.get("name") or "").startswith(bundle):
                            arts[a.get("name")] = {"id": a.get("id"), "size": a.get("size_in_bytes", 0)}
            for suffix in ("-android-builds", "-ios-build", "-store-kit"):
                if f"{bundle}{suffix}" in arts:
                    continue
                ar = _requests.get(f"https://api.github.com/repos/{gh_repo}/actions/artifacts?name={bundle}{suffix}&per_page=3", headers=headers, timeout=15)
                if ar.status_code == 200:
                    for a in ar.json().get("artifacts", []):
                        if not a.get("expired") and a.get("name") == f"{bundle}{suffix}":
                            arts[a.get("name")] = {"id": a.get("id"), "size": a.get("size_in_bytes", 0)}
                            break
            return arts

        if not run_id:
            return {"status": "idle", "conclusion": None, "jobs": [], "artifacts": _artifacts(None)}
        run_r = _requests.get(f"https://api.github.com/repos/{gh_repo}/actions/runs/{run_id}", headers=headers, timeout=15)
        if run_r.status_code != 200:
            return {"status": "idle", "conclusion": None, "jobs": [], "artifacts": _artifacts(None)}
        run_data = run_r.json()
        jobs, failed_job = [], None
        jobs_r = _requests.get(f"https://api.github.com/repos/{gh_repo}/actions/runs/{run_id}/jobs?per_page=20", headers=headers, timeout=15)
        if jobs_r.status_code == 200:
            for jb in jobs_r.json().get("jobs", []):
                steps = [{"name": sp.get("name"), "status": sp.get("status"), "conclusion": sp.get("conclusion"),
                          "started_at": sp.get("started_at"), "completed_at": sp.get("completed_at")}
                         for sp in (jb.get("steps") or [])]
                jobs.append({"id": jb.get("id"), "name": jb.get("name"), "status": jb.get("status"),
                             "conclusion": jb.get("conclusion"), "started_at": jb.get("started_at"),
                             "completed_at": jb.get("completed_at"), "steps": steps})
                if jb.get("conclusion") == "failure" and not failed_job:
                    failed_job = jb
        done = run_data.get("status") == "completed"
        error = ""
        if failed_job:
            an = _requests.get(f"https://api.github.com/repos/{gh_repo}/check-runs/{failed_job.get('id')}/annotations", headers=headers, timeout=15)
            if an.status_code == 200:
                msgs = [a.get("message", "") for a in an.json() if a.get("annotation_level") == "failure"]
                msgs = [m for m in msgs if m and not m.startswith("Process completed with exit code")] or msgs
                error = (msgs[0] if msgs else "")[:600]
            if not error or error.startswith("Process completed with exit code"):
                try:
                    lr = _requests.get(f"https://api.github.com/repos/{gh_repo}/actions/jobs/{failed_job.get('id')}/logs",
                                       headers=headers, allow_redirects=False, timeout=12)
                    loc = lr.headers.get("Location")
                    raw_log = _requests.get(loc, timeout=15).text if loc else (lr.text if lr.status_code == 200 else "")
                    hits = [ln.split("Z ", 1)[-1].strip() for ln in raw_log.splitlines()
                            if any(k in ln for k in ("ERROR:", "AAPT:", "Execution failed for task", "Caused by:", "error: "))]
                    if hits:
                        error = " · ".join(hits[-2:])[:600]
                except Exception:
                    pass
        return {
            "run_id": run_id,
            "status": run_data.get("status"),
            "conclusion": run_data.get("conclusion"),
            "created_at": run_data.get("created_at"),
            "run_started_at": run_data.get("run_started_at"),
            "updated_at": run_data.get("updated_at"),
            "html_url": run_data.get("html_url"),
            "jobs": jobs,
            "error": error,
            "artifacts": _artifacts(run_id) if done else {},
        }

    st = await run_in_threadpool(_fetch_status)
    st["platform"], st["build_number"], st["started_at"] = meta.get("platform"), meta.get("build_number"), meta.get("started_at")
    arts = st.get("artifacts") or {}
    if st.get("status") in ("queued", "in_progress", "waiting", "requested", "pending"):
        prev = meta.get("downloads") or {}
        st["downloads"] = prev
        st["bundle_id"] = bundle
        return st
    has_android = f"{bundle}-android-builds" in arts
    has_ios = f"{bundle}-ios-build" in arts
    has_kit = f"{bundle}-store-kit" in arts
    if (has_android or has_ios) and j.app_status in ("details_pending", "config_ready"):
        j.app_status = "built"
        await db.commit()
    st["downloads"] = {
        "apk": has_android,
        "aab": has_android,
        "ipa": has_ios,
        "kit": True,
    }
    if st.get("status") == "completed" and meta.get("downloads") != st["downloads"]:
        meta["downloads"] = st["downloads"]
        await _setting(f"app_build:{jid}", json.dumps(meta))
    st["bundle_id"] = bundle
    return st


@api.get("/master/app-studio/{jid}/download/{kind}")
async def ms_download_build(jid: str, kind: str, request: Request, creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer), db: AsyncSession = Depends(get_db)):
    # SECURITY: header Bearer only. The panel downloads via fetch()+blob with an Authorization header, so a
    # ?token= query param is not accepted (a token in the URL leaks into access logs, history and Referer).
    admin = await get_master_admin(creds, db)
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    slug = wl.slugify(j.app_name or j.business_name, "-")
    ver = j.app_version or "1.0.0"
    if kind == "kit":
        logo, splash = await _file_bytes(j.logo_url, db), await _file_bytes(j.splash_url, db)
        rates = karat_rates(j.id) | {"silver": silver_rate(j.id)[0]}
        data, _ = await run_in_threadpool(wl.build_app_kit, j, _site_base(request), rates, logo, splash)
        return Response(content=data, media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{slug}-store-kit.zip"'})

    if kind not in ("apk", "aab", "ipa"):
        raise HTTPException(400, "Unknown download kind")

    raw = await _setting(f"app_build:{jid}")
    meta = json.loads(raw) if raw else {}
    run_id = meta.get("run_id")
    headers = _gh_headers()
    gh_repo = _gh_repo()

    def _download_artifact_file():
        nonlocal run_id
        import zipfile, io
        target_suffix = "-android-builds" if kind in ("apk", "aab") else "-ios-build"
        bundle = j.bundle_id or wl.default_bundle_id(j.business_name)
        expected_name = f"{bundle}{target_suffix}"
        art_id = None
        if run_id:
            arts_r = _requests.get(f"https://api.github.com/repos/{gh_repo}/actions/runs/{run_id}/artifacts", headers=headers, timeout=15)
            if arts_r.status_code == 200:
                for a in arts_r.json().get("artifacts", []):
                    aname = a.get("name") or ""
                    if not a.get("expired") and aname == expected_name:
                        art_id = a.get("id")
                        break
        if not art_id:
            ar = _requests.get(f"https://api.github.com/repos/{gh_repo}/actions/artifacts?name={expected_name}&per_page=5", headers=headers, timeout=15)
            if ar.status_code == 200:
                for a in ar.json().get("artifacts", []):
                    if not a.get("expired") and a.get("name") == expected_name:
                        art_id = a.get("id")
                        break
        if not art_id:
            raise HTTPException(404, f"{kind.upper()} build for {j.app_name} is not ready yet. Click the Build button above first.")
        dl_r = _requests.get(f"https://api.github.com/repos/{gh_repo}/actions/artifacts/{art_id}/zip", headers=headers, timeout=180)
        if dl_r.status_code != 200:
            raise HTTPException(502, f"Failed to download {kind.upper()} artifact ({dl_r.status_code})")
        with zipfile.ZipFile(io.BytesIO(dl_r.content)) as zf:
            for name in zf.namelist():
                if name.lower().endswith(f".{kind}"):
                    return zf.read(name)
        raise HTTPException(404, f"No .{kind} file found inside artifact archive")

    file_bytes = await run_in_threadpool(_download_artifact_file)
    mime = {
        "apk": "application/vnd.android.package-archive",
        "aab": "application/octet-stream",
        "ipa": "application/octet-stream",
    }[kind]
    fname = f"{slug}-v{ver}.{kind}"
    return Response(content=file_bytes, media_type=mime, headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@api.get("/master/app-studio/{jid}/kit")
async def ms_kit(jid: str, request: Request, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Shop not found")
    if not (j.app_name and j.bundle_id and j.theme_preset):
        raise HTTPException(400, "Set app name, App ID and theme before exporting")
    logo, splash = await _file_bytes(j.logo_url, db), await _file_bytes(j.splash_url, db)
    rates = karat_rates(j.id) | {"silver": silver_rate(j.id)[0]}
    if RATE_FEED["source"] == "offline" and not PRICE.get("real"):
        rates = {}
    data, _ = await run_in_threadpool(wl.build_app_kit, j, _site_base(request), rates, logo, splash)
    await audit(db, "master", admin, "app.kit_export", j.business_name, {"bundle_id": j.bundle_id}, j.id)
    await db.commit()
    fname = f"{wl.slugify(j.app_name, '-')}-app-kit.zip"
    return Response(content=data, media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@api.get("/tenant/{jid}/config")
async def tenant_public_config(jid: str, request: Request, db: AsyncSession = Depends(get_db)):
    """Runtime branding for a tenant-locked app (no secrets)."""
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid, Jeweller.status == "active"))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Store not found")
    logo_bytes = await _file_bytes(j.logo_url, db) if j.logo_url else None
    splash_bytes = await _file_bytes(j.splash_url, db) if j.splash_url else None
    cfg = wl.tenant_config(j, _public_base(request), logo_bytes, splash_bytes)
    return {k: cfg[k] for k in ("tenantId", "appName", "theme", "homeLayout", "assets", "support", "storeInfo")} | {"business_name": j.business_name}


@app.get("/privacy", response_class=HTMLResponse)
@api.get("/privacy", response_class=HTMLResponse)
async def master_privacy():
    return HTMLResponse(wl.privacy_html(None))


@app.get("/terms", response_class=HTMLResponse)
@api.get("/terms", response_class=HTMLResponse)
async def master_terms():
    return HTMLResponse(wl.privacy_html(None, terms=True))


@app.get("/delete-account", response_class=HTMLResponse)
@api.get("/delete-account", response_class=HTMLResponse)
async def master_delete_account():
    return HTMLResponse(wl.delete_account_html(None))


# ── Each shop's own legal pages (Privacy, Terms, Refund, Delete account): only the shop's name appears on them ──
async def _policy_details(db, j) -> dict:
    saved = await _json_setting(f"policy:{j.id}")
    return pol.details(j, saved, (await _json_setting(f"inv:{j.id}")).get("legal_name", ""))


def _policy_urls(jid: str, base: str) -> dict:
    return {k: f"{base}/api/tenant/{jid}/{k}" for k in pol.DOCS}


async def _tenant_policy_page(jid: str, doc: str, db):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Store not found")
    return HTMLResponse(pol.page(doc, await _policy_details(db, j)), headers={"Cache-Control": "no-cache"})


# Public pages linked from the app and given to Google Play / the App Store (privacy and delete-account URLs).
# One explicit route per page: a catch-all /tenant/{jid}/{doc} would swallow the other /tenant/{jid}/... routes below.
@api.get("/tenant/{jid}/privacy", response_class=HTMLResponse)
async def tenant_privacy(jid: str, db: AsyncSession = Depends(get_db)):
    return await _tenant_policy_page(jid, "privacy", db)


@api.get("/tenant/{jid}/terms", response_class=HTMLResponse)
async def tenant_terms(jid: str, db: AsyncSession = Depends(get_db)):
    return await _tenant_policy_page(jid, "terms", db)


@api.get("/tenant/{jid}/refund", response_class=HTMLResponse)
async def tenant_refund(jid: str, db: AsyncSession = Depends(get_db)):
    return await _tenant_policy_page(jid, "refund", db)


@api.get("/tenant/{jid}/delete-account", response_class=HTMLResponse)
async def tenant_delete_account(jid: str, db: AsyncSession = Depends(get_db)):
    return await _tenant_policy_page(jid, "delete-account", db)


def _render_customer_app_page(j: Jeweller, base: str, links: dict, web_url: str = "", platform: str = "", ref: str = "") -> str:
    """White-label public Customer App page showing live rates, app store links & shop contact (no platform branding)."""
    brand = html_escape(j.app_name or j.business_name)
    shop = html_escape(j.business_name)
    pri = html_escape(j.primary_color or "#B8860B")
    bg = html_escape(j.background_color or "#FBF8F1")
    karats = karat_rates(j.id)
    sv = silver_rate(j.id)[0]
    urls = _shop_app_links(j, "", base, links)
    play_url = html_escape(urls["play_store_url"])
    ios_url = html_escape(urls["app_store_url"])
    logo_html = f'<img src="{html_escape(j.logo_url)}" alt="{brand}" style="width:68px;height:68px;border-radius:16px;object-fit:cover;border:1px solid #e5e0d4">' if j.logo_url else f'<div style="width:68px;height:68px;border-radius:16px;background:{pri};color:#fff;display:grid;place-items:center;font-size:26px;font-weight:700">{html_escape((j.business_name or "G")[:1].upper())}</div>'
    addr = html_escape(", ".join(x for x in (j.address, j.city, j.state, j.pincode) if x) or (j.city or ""))
    ph = html_escape(j.phone or "")
    em = html_escape(j.support_email or (j.email if inv.EMAIL_RE.match(j.email or "") else ""))
    store_btns = []
    if play_url:
        if re.fullmatch(r"[A-Za-z0-9]{4,20}", ref or "") and play_url.startswith("https://play.google.com/") and "referrer=" not in play_url:
            play_url += f"&amp;referrer=ref%3D{ref.upper()}"  # a friend's invite code survives the Play Store install
        store_btns.append(f'<a class="btn primary" href="{play_url}" target="_blank" rel="noopener">Get on Google Play</a>')
    if ios_url:
        store_btns.append(f'<a class="btn" href="{ios_url}" target="_blank" rel="noopener">Download on App Store</a>')
    # Web app: iPhone customers use it until the App Store app is out; Android customers only while there is no Play Store app
    if web_url and not ios_url and platform != "android":
        qr = wa.qr_svg(web_url) if platform == "desktop" else ""
        store_btns.append((f'<div class="qr">{qr}<div><b>iPhone</b><br>Scan with the camera, then add the app to the Home Screen.</div></div>' if qr else "")
                          + f'<a class="btn" href="{html_escape(web_url)}/?app=1">{"Open the web app in this browser" if qr else "Open on iPhone"}</a>')
    elif web_url and not play_url:
        store_btns.append(f'<a class="btn primary" href="{html_escape(web_url)}/?app=1">Open the app</a>')
    btns_html = "".join(store_btns) if store_btns else f'<div class="note">Our mobile app ({html_escape(j.bundle_id or brand)}) is being published to app stores. Contact {shop} for early access or store assistance.</div>'
    pols = _policy_urls(j.id, base)
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{brand} · Digital Gold &amp; Silver</title>
<style>
  body{{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:{bg};color:#171717;line-height:1.5}}
  .wrap{{max-width:520px;margin:28px auto;padding:0 16px}}
  .card{{background:#fff;border:1px solid #e8e2d5;border-radius:18px;padding:24px;box-shadow:0 8px 30px rgba(0,0,0,.05)}}
  .head{{display:flex;gap:14px;align-items:center;margin-bottom:18px}}
  h1{{margin:0;font-size:21px;line-height:1.25}}
  .sub{{color:#6b7280;font-size:13px}}
  .rates{{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:18px 0}}
  .rate{{background:#faf8f3;border:1px solid #ece5d5;border-radius:12px;padding:12px 14px}}
  .rate .k{{font-size:11.5px;color:#6b7280;font-weight:600}}
  .rate .v{{font-size:18px;font-weight:700;color:#111827;margin-top:2px}}
  .btns{{display:flex;flex-direction:column;gap:10px;margin:18px 0}}
  .btn{{display:block;text-align:center;padding:12px 16px;border-radius:11px;text-decoration:none;font-weight:600;font-size:14px;border:1px solid #d6cfc2;color:#111827;background:#fff}}
  .btn.primary{{background:{pri};border-color:{pri};color:#fff}}
  .qr{{display:flex;gap:14px;align-items:center;border:1px solid #ece5d5;border-radius:12px;padding:12px 14px;font-size:13.5px;color:#374151}}
  .qr svg{{width:120px;height:120px;flex-shrink:0}}
  .note{{background:#faf8f3;border:1px dashed #d6cfc2;border-radius:11px;padding:12px 14px;font-size:13px;color:#4b5563;text-align:center}}
  .meta{{margin-top:16px;padding-top:14px;border-top:1px solid #f1ede4;font-size:12.5px;color:#6b7280}}
  .links{{display:flex;gap:12px;flex-wrap:wrap;margin-top:10px;font-size:12px}}
  .links a{{color:#4b5563}}
</style></head><body><div class="wrap"><div class="card">
  <div class="head">{logo_html}<div><h1>{brand}</h1><div class="sub">{shop}{(' · ' + html_escape(j.city)) if j.city else ''}</div></div></div>
  <div class="rates">
    <div class="rate"><div class="k">24K Gold (99.9%)</div><div class="v">&#8377;{karats.get('24K', 0):,.2f}/g</div></div>
    <div class="rate"><div class="k">22K Jewellery</div><div class="v">&#8377;{karats.get('22K', 0):,.2f}/g</div></div>
    <div class="rate"><div class="k">18K Gold</div><div class="v">&#8377;{karats.get('18K', 0):,.2f}/g</div></div>
    <div class="rate"><div class="k">Silver 999</div><div class="v">&#8377;{sv:,.2f}/g</div></div>
  </div>
  <div class="btns">{btns_html}</div>
  <div class="meta">
    {f'<div>{addr}</div>' if addr else ''}
    {f'<div>Support: <a href="tel:{ph}" style="color:inherit">{ph}</a>' + (f' · <a href="mailto:{em}" style="color:inherit">{em}</a>' if em else '') + '</div>' if ph or em else ''}
    <div class="links">
      <a href="{html_escape(pols['privacy'])}">Privacy Policy</a>
      <a href="{html_escape(pols['terms'])}">Terms</a>
      <a href="{html_escape(pols['refund'])}">Refund Policy</a>
    </div>
  </div>
</div></div></body></html>"""


@api.get("/app/{jid}", response_class=HTMLResponse)
async def public_customer_app_page(jid: str, request: Request, db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid, Jeweller.status == "active"))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Store not found")
    links = await _json_setting(f"store_links:{j.id}")
    web = await _web_app_url(j)
    if web and not await _points_here(j.domain):
        web = ""
    return HTMLResponse(_render_customer_app_page(j, _public_base(request), links, web, wa.platform_of(request.headers.get("user-agent"))),
                        headers={"Cache-Control": "no-cache"})


@api.get("/domain-entry")
async def domain_entry(request: Request, db: AsyncSession = Depends(get_db)):
    """Host-aware root handler for Nginx: admin domains → Shop Panel, app domains → the shop's web app on an iPhone,
    and the Customer App Page (Google Play button) on Android and computers."""
    h = request_host(request)
    j = (await db.execute(select(Jeweller).where(Jeweller.status == "active", or_(Jeweller.domain == h, Jeweller.admin_domain == h)))).scalars().first()
    if j and j.domain == h:
        platform, web = wa.platform_of(request.headers.get("user-agent")), await _web_app_url(j)
        if web and (platform == "ios" or request.query_params.get("app") == "1"):
            return await _web_index(request, db, j)
        links = await _json_setting(f"store_links:{j.id}")
        page = _render_customer_app_page(j, _public_base(request), links, _public_base(request) if web else "", platform, request.query_params.get("ref", ""))
        if web:  # an iPad introduces itself as a Mac computer; only the browser can tell
            page = page.replace("</body>", "<script>if(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1)location.replace('/?app=1')</script></body>")
        return HTMLResponse(page, headers={"Cache-Control": "no-cache", "Vary": "User-Agent"})
    if h == "master.vaultragold.com":
        return RedirectResponse("/api/admin/master", status_code=302)
    return RedirectResponse("/api/admin/jeweller", status_code=302)


class PolicyBody(BaseModel):
    brand: str = Field(min_length=2, max_length=60)
    legal_name: str = Field(min_length=2, max_length=120)
    address: str = Field(default="", max_length=300)
    email: str = Field(default="", max_length=120)
    phone: str = Field(default="", max_length=20)
    grievance_officer: str = Field(default="", max_length=80)
    jurisdiction: str = Field(default="", max_length=60)
    effective_date: str = Field(default="", max_length=10)
    extra_privacy: str = Field(default="", max_length=3000)
    extra_terms: str = Field(default="", max_length=3000)
    extra_refund: str = Field(default="", max_length=3000)


@api.get("/jeweller/v3/policies")
async def jp_policies(request: Request, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    d = await _policy_details(db, jeweller)
    return {"details": d, "missing": pol.missing(d), "docs": pol.DOCS, "urls": _policy_urls(jeweller.id, _site_base(request))}


@api.put("/jeweller/v3/policies")
async def jp_policies_save(body: PolicyBody, request: Request, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    v = {k: re.sub(r"[ \t]+", " ", str(getattr(body, k) or "")).strip() for k in pol.FIELDS}
    if v["email"]:
        v["email"] = clean_email(v["email"], label="Support e-mail")
    if v["effective_date"]:
        try:
            datetime.strptime(v["effective_date"], "%Y-%m-%d")
        except ValueError:
            raise HTTPException(400, "Effective date must be a valid date")
    else:
        v["effective_date"] = now_utc().date().isoformat()
    await _setting(f"policy:{jeweller.id}", json.dumps(v))
    await audit(db, "jeweller", jeweller, "policies.update", v["brand"], {}, jeweller.id)
    await db.commit()
    d = await _policy_details(db, jeweller)
    return {"details": d, "missing": pol.missing(d), "docs": pol.DOCS, "urls": _policy_urls(jeweller.id, _site_base(request))}


def _audit_row(a: AuditLog) -> dict:
    det = dict(a.detail or {}) if isinstance(a.detail, dict) else {}
    ip = det.pop("ip", "")
    device = det.pop("device", "")
    return {
        "id": a.id, "actor_type": a.actor_type, "actor": a.actor_name, "jeweller_id": a.jeweller_id or "",
        "action": a.action, "target": a.target, "detail": det, "ip": ip, "device": device,
        "created_at": a.created_at.isoformat() if a.created_at else "",
    }


def _audit_row_hidden(a: AuditLog) -> dict:
    """The same entry for a login with customers hidden: who did what and when stays; anything that can name a customer goes."""
    row = _audit_row(a)
    act = a.action or ""
    open_ = act.startswith(_AUDIT_OPEN) or (a.actor_type == "master" and act.startswith("message."))
    if a.actor_type == "customer":
        row.update(actor=HIDE, ip="", device="")
    if a.actor_type == "customer" or not open_:
        row.update(target=HIDE, detail={})
    return row


@api.get("/master/v3/audit")
async def mp_audit(search: str = "", actor_type: str = "", jeweller_id: str = "", action: str = "", limit: int = 500,
                   admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    q = select(AuditLog)
    if actor_type and actor_type != "all":
        q = q.where(AuditLog.actor_type == actor_type)
    if jeweller_id:
        q = q.where(AuditLog.jeweller_id == jeweller_id)
    if action and action != "all":
        q = q.where(AuditLog.action == action)
    hide = _no_customers(admin)
    if search and search.strip():
        pat = f"%{search.strip()}%"
        q = q.where(AuditLog.action.ilike(pat) if hide else or_(AuditLog.actor_name.ilike(pat), AuditLog.action.ilike(pat), AuditLog.target.ilike(pat)))
    lim = max(1, min(int(limit or 500), 1000))
    rows = (await db.execute(q.order_by(desc(AuditLog.created_at)).limit(lim))).scalars().all()
    return [_audit_row_hidden(a) if hide else _audit_row(a) for a in rows]


@api.delete("/master/v3/audit")
async def mp_audit_clear(jeweller_id: str = "", admin: MasterAdmin = Depends(get_master_owner), db: AsyncSession = Depends(get_db)):
    q = delete(AuditLog)
    if jeweller_id:
        q = q.where(AuditLog.jeweller_id == jeweller_id)
    res = await db.execute(q)
    # SECURITY: leave a permanent record that a purge happened — written AFTER the delete so it survives it.
    await audit(db, "master", admin, "audit.purged", jeweller_id or "ALL SHOPS",
                {"deleted": res.rowcount or 0, "scope": jeweller_id or "all"}, jeweller_id or None)
    await db.commit()
    return {"ok": True, "deleted": res.rowcount or 0}


@api.get("/jeweller/v3/audit")
async def jp_audit(search: str = "", action: str = "", limit: int = 300,
                   jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    q = select(AuditLog).where(or_(AuditLog.jeweller_id == jeweller.id,
                                   and_(AuditLog.actor_type == "jeweller", AuditLog.actor_id == jeweller.id)))
    if action and action != "all":
        q = q.where(AuditLog.action == action)
    if search and search.strip():
        pat = f"%{search.strip()}%"
        q = q.where(or_(AuditLog.actor_name.ilike(pat), AuditLog.action.ilike(pat), AuditLog.target.ilike(pat)))
    lim = max(1, min(int(limit or 300), 500))
    rows = (await db.execute(q.order_by(desc(AuditLog.created_at)).limit(lim))).scalars().all()
    return [_audit_row(a) for a in rows]


@api.delete("/jeweller/v3/audit")
async def jp_audit_clear(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    # SECURITY: the activity log is append-only. A shop must not be able to erase its own — or Master's —
    # audit trail (impersonation, password resets, edits are recorded here). Refuse outright.
    raise HTTPException(403, "The activity log is permanent and cannot be cleared.")


# ─── Automatic Price-Drop (Dip) Push + In-App Bell Alert Engine ───────────────
DIP_DEFAULT_CFG = {
    "enabled": True,
    # Gold rarely moves 5% in a day, so the old 5 / 10 defaults almost never fired. These apply until Master saves its own.
    "gold_thresholds": [1.0, 2.0, 3.0],
    "silver_thresholds": [2.0, 3.0, 5.0],
    "cooldown_hours": 24,
    "quiet_start": 22,  # Indian time, hour of day: no automatic alert from 10 pm ...
    "quiet_end": 8,     # ... to 8 am (a dip that is still there at 8 am is sent then). Same hour twice = no quiet time
    "gold_title": "Gold Dip Alert — {pct}% Off 24h High!",
    "gold_message": "24K Gold just dipped {pct}% (now ₹{rate}/g). Great time to buy the dip or start a Gold SIP!",
    "silver_title": "Silver Dip Alert — {pct}% Off 24h High!",
    "silver_message": "Silver 999 just dipped {pct}% (now ₹{rate}/g). Great time to buy silver or start a Silver SIP!",
    # Sudden rise: the same idea the other way, measured from the 24-hour low. Shares the cooldown and the quiet hours.
    "rise_enabled": True,
    "gold_rise_thresholds": [1.0, 2.0, 3.0],
    "silver_rise_thresholds": [2.0, 3.0, 5.0],
    "gold_rise_title": "Gold Rate Up {pct}% — Now ₹{rate}/g",
    "gold_rise_message": "24K Gold has jumped {pct}% from its 24h low (now ₹{rate}/g). Open the app to see the live rate.",
    "silver_rise_title": "Silver Rate Up {pct}% — Now ₹{rate}/g",
    "silver_rise_message": "Silver 999 has jumped {pct}% from its 24h low (now ₹{rate}/g). Open the app to see the live rate.",
    # The app shows the newest unread rate alert / shop message as a pop-up when the customer opens it
    "popup_enabled": True,
}
DIP_STATE = {
    "gold": {"peak": 0.0, "peak_at": 0.0, "fired": {}, "low": 0.0, "low_at": 0.0, "fired_up": {}},
    "silver": {"peak": 0.0, "peak_at": 0.0, "fired": {}, "low": 0.0, "low_at": 0.0, "fired_up": {}},
}
DIP_LAST_CHECK = {"gold": 0.0, "silver": 0.0}
DIP_LOCK = asyncio.Lock()
DIP_TASKS = set()


async def dip_cfg() -> dict:
    saved = await _json_setting("dip_alerts")
    return DIP_DEFAULT_CFG | (saved if isinstance(saved, dict) else {})


def _dip_quiet_now(cfg: dict) -> bool:
    """True during the configured night hours (Indian time): nobody wants a price alert at 3 am."""
    try:
        qs, qe = int(cfg.get("quiet_start", 22)) % 24, int(cfg.get("quiet_end", 8)) % 24
    except (TypeError, ValueError):
        return False
    if qs == qe:
        return False
    h = (now_utc() + timedelta(hours=5, minutes=30)).hour
    return qs <= h < qe if qs < qe else (h >= qs or h < qe)


def _dip_track(st: dict, current_base: float, now_t: float):
    """Keep the 24-hour high (dips are measured from it) and the 24-hour low (rises are measured from it)."""
    if not st["peak"] or now_t - st["peak_at"] > 86400 or current_base > st["peak"]:
        st["peak"] = float(current_base)
        st["peak_at"] = now_t
    if not st.get("low") or now_t - float(st.get("low_at") or 0.0) > 86400 or current_base < st["low"]:
        st["low"] = float(current_base)
        st["low_at"] = now_t


def _schedule_dip_check(metal: str, current_base: float):
    if not current_base or current_base <= 0:
        return
    now_t = time.time()
    st = DIP_STATE[metal]
    _dip_track(st, current_base, now_t)
    if now_t - DIP_LAST_CHECK[metal] < 30:
        return
    DIP_LAST_CHECK[metal] = now_t
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    t = loop.create_task(_check_dip_safe(metal, float(current_base)))
    DIP_TASKS.add(t)
    t.add_done_callback(DIP_TASKS.discard)


async def _check_dip_safe(metal: str, current_base: float):
    try:
        await evaluate_dip_alerts(metal, current_base)
    except Exception as e:
        logger.warning(f"Dip alert check error ({metal}): {type(e).__name__}: {str(e)[:160]}")


async def _broadcast_dip_notification(db: AsyncSession, metal: str, pct: float, cfg: dict, direction: str = "down") -> int:
    """Create in-app Bell notifications for all active customers of all active shops (push_worker delivers FCM push automatically).
    direction "down" = dip alert (type price_dip), "up" = sudden-rise alert (type price_rise)."""
    shops = (await db.execute(select(Jeweller.id).where(Jeweller.status == "active"))).scalars().all()
    if not shops:
        return 0
    customers = (await db.execute(select(Customer.id, Customer.jeweller_id).where(
        Customer.status == "active", Customer.jeweller_id.in_(shops)))).all()
    if not customers:
        return 0
    pct_str = f"{pct:g}"
    key = f"{metal}_rise" if direction == "up" else metal
    ntype = "price_rise" if direction == "up" else "price_dip"
    title_tpl = cfg.get(f"{key}_title") or DIP_DEFAULT_CFG[f"{key}_title"]
    msg_tpl = cfg.get(f"{key}_message") or DIP_DEFAULT_CFG[f"{key}_message"]
    shop_rate_cache = {}
    count = 0
    for cid, jid in customers:
        if jid not in shop_rate_cache:
            ctl = controls_for(jid)
            if not ctl["rates"]:
                shop_rate_cache[jid] = None
            else:
                r = silver_rate(jid)[0] if metal == "silver" else gold_rate(jid)[0]
                shop_rate_cache[jid] = f"{r:,.2f}"
        rate_str = shop_rate_cache[jid]
        if rate_str is None:
            continue
        title = title_tpl.replace("{pct}", pct_str).replace("{rate}", rate_str)[:120]
        body = msg_tpl.replace("{pct}", pct_str).replace("{rate}", rate_str)[:500]
        db.add(Notification(id=str(uuid.uuid4()), customer_id=cid, type=ntype, title=title, message=body))
        count += 1
    return count


async def evaluate_dip_alerts(metal: str, current_base: float, force_pct: Optional[float] = None, db: Optional[AsyncSession] = None,
                              direction: str = "down") -> dict:
    """Track the 24h high and low for gold/silver. When the price has dropped from the high, or jumped from the low, by a
    configured threshold (outside cooldown and quiet hours), notify all active customers. force_pct sends one now
    (Master's "send alert" buttons) in the given direction."""
    metal = "silver" if metal == "silver" else "gold"
    async with DIP_LOCK:
        cfg = await dip_cfg()
        now_t = time.time()
        st = DIP_STATE[metal]
        _dip_track(st, current_base, now_t)
        peak = st["peak"] or current_base
        low = st.get("low") or current_base
        drop_pct = round(((peak - current_base) / peak) * 100.0, 2) if peak > 0 and current_base < peak else 0.0
        rise_pct = round(((current_base - low) / low) * 100.0, 2) if low > 0 and current_base > low else 0.0
        books = {"down": st["fired"], "up": st.setdefault("fired_up", {})}
        th_keys = {"down": f"{metal}_thresholds", "up": f"{metal}_rise_thresholds"}
        hit = None  # (direction, threshold)
        if force_pct is not None:
            hit = ("up" if direction == "up" else "down", float(force_pct))
        elif not _dip_quiet_now(cfg):
            cooldown = max(1, int(cfg.get("cooldown_hours") or 24)) * 3600
            found = {}
            for d, on, moved in (("down", cfg.get("enabled", True), drop_pct), ("up", cfg.get("rise_enabled", True), rise_pct)):
                if not on:
                    continue
                for th in sorted([float(x) for x in (cfg.get(th_keys[d]) or []) if float(x) > 0], reverse=True):
                    if moved >= th and (now_t - float(books[d].get(str(th), 0.0))) >= cooldown:
                        found[d] = th
                        break
            if len(found) == 2:  # both true at once (a swing day, or the first check after the quiet hours): one alert, for the latest move
                keep = "up" if float(st.get("low_at") or 0.0) > float(st.get("peak_at") or 0.0) else "down"
                hit = (keep, found[keep])
                other = "down" if keep == "up" else "up"
                for th in (cfg.get(th_keys[other]) or []):  # and no opposite alert seconds later
                    if float(th) <= found[other]:
                        books[other][str(float(th))] = now_t
            elif found:
                hit = next(iter(found.items()))
        sent = 0
        if hit is not None:
            d, triggered_th = hit
            if db is not None:
                sent = await _broadcast_dip_notification(db, metal, triggered_th, cfg, d)
            else:
                async with AsyncSessionLocal() as sdb:
                    sent = await _broadcast_dip_notification(sdb, metal, triggered_th, cfg, d)
                    await sdb.commit()
            if force_pct is None:
                books[d][str(triggered_th)] = now_t
                # Also suppress lower thresholds within same cooldown window so a sudden 10% move doesn't double-alert 5% too
                for th in (cfg.get(th_keys[d]) or []):
                    if float(th) <= triggered_th:
                        books[d][str(float(th))] = now_t
            hist = await _json_setting("dip_history")
            items = hist.get("items", []) if isinstance(hist, dict) else []
            items.insert(0, {"metal": metal, "dir": d, "pct": triggered_th, "drop_pct": drop_pct if d == "down" else rise_pct, "rate": r2(current_base),
                             "peak": r2(peak if d == "down" else low), "recipients": sent, "manual": force_pct is not None, "at": now_iso()})
            await _setting("dip_history", json.dumps({"items": items[:30]}))
        await _setting("dip_peaks", json.dumps(DIP_STATE))
        return {"triggered": hit is not None, "threshold": hit[1] if hit else None, "direction": hit[0] if hit else None, "drop_pct": drop_pct,
                "rise_pct": rise_pct, "peak": r2(peak), "low": r2(low), "recipients": sent}


class DipAlertCfgBody(BaseModel):
    enabled: bool = True
    gold_thresholds: List[float] = Field(default_factory=lambda: list(DIP_DEFAULT_CFG["gold_thresholds"]))
    silver_thresholds: List[float] = Field(default_factory=lambda: list(DIP_DEFAULT_CFG["silver_thresholds"]))
    cooldown_hours: int = Field(default=24, ge=1, le=168)
    quiet_start: int = Field(default=22, ge=0, le=23)
    quiet_end: int = Field(default=8, ge=0, le=23)
    gold_title: str = Field(default=DIP_DEFAULT_CFG["gold_title"], max_length=120)
    gold_message: str = Field(default=DIP_DEFAULT_CFG["gold_message"], max_length=500)
    silver_title: str = Field(default=DIP_DEFAULT_CFG["silver_title"], max_length=120)
    silver_message: str = Field(default=DIP_DEFAULT_CFG["silver_message"], max_length=500)
    rise_enabled: bool = True
    gold_rise_thresholds: List[float] = Field(default_factory=lambda: list(DIP_DEFAULT_CFG["gold_rise_thresholds"]))
    silver_rise_thresholds: List[float] = Field(default_factory=lambda: list(DIP_DEFAULT_CFG["silver_rise_thresholds"]))
    gold_rise_title: str = Field(default=DIP_DEFAULT_CFG["gold_rise_title"], max_length=120)
    gold_rise_message: str = Field(default=DIP_DEFAULT_CFG["gold_rise_message"], max_length=500)
    silver_rise_title: str = Field(default=DIP_DEFAULT_CFG["silver_rise_title"], max_length=120)
    silver_rise_message: str = Field(default=DIP_DEFAULT_CFG["silver_rise_message"], max_length=500)
    popup_enabled: bool = True


class DipAlertTestBody(BaseModel):
    metal: str = Field("gold", pattern="^(gold|silver)$")
    pct: float = Field(5.0, gt=0, le=50)
    direction: str = Field("down", pattern="^(down|up)$")


@api.get("/master/v3/dip-alerts")
async def mp_dip_get(admin: MasterAdmin = Depends(get_master_admin)):
    cfg = await dip_cfg()
    hist = await _json_setting("dip_history")
    status = {}
    for metal, cur in (("gold", PRICE["base"]), ("silver", SILVER_PRICE["base"])):
        st = DIP_STATE[metal]
        peak = st["peak"] or cur
        drop = round(((peak - cur) / peak) * 100.0, 2) if peak > 0 and cur < peak else 0.0
        low = st.get("low") or cur
        status[metal] = {
            "current": r2(cur), "peak": r2(peak), "drop_pct": drop,
            "peak_at": datetime.fromtimestamp(st["peak_at"], tz=timezone.utc).isoformat() if st["peak_at"] else "",
            "low": r2(low), "rise_pct": round(((cur - low) / low) * 100.0, 2) if low > 0 and cur > low else 0.0,
        }
    return {"config": cfg, "status": status, "history": (hist.get("items") if isinstance(hist, dict) else []) or []}


@api.put("/master/v3/dip-alerts")
async def mp_dip_put(body: DipAlertCfgBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    data = body.model_dump()
    data["gold_thresholds"] = sorted({round(float(x), 2) for x in data["gold_thresholds"] if 0.1 <= float(x) <= 50})
    data["silver_thresholds"] = sorted({round(float(x), 2) for x in data["silver_thresholds"] if 0.1 <= float(x) <= 50})
    for k in ("gold_rise_thresholds", "silver_rise_thresholds"):
        data[k] = sorted({round(float(x), 2) for x in data[k] if 0.1 <= float(x) <= 50})
    if data["rise_enabled"] and not data["gold_rise_thresholds"] and not data["silver_rise_thresholds"]:
        raise HTTPException(400, "Add at least one rise percentage threshold (between 0.1% and 50%), or switch rise alerts off")
    if not data["gold_thresholds"] and not data["silver_thresholds"]:
        raise HTTPException(400, "Add at least one dip percentage threshold (between 0.1% and 50%)")
    await _setting("dip_alerts", json.dumps(data))
    await audit(db, "master", admin, "dip_alerts.update", "Price-dip alerts",
                {"enabled": data["enabled"], "gold": data["gold_thresholds"], "silver": data["silver_thresholds"], "cooldown_hours": data["cooldown_hours"],
                 "rise_enabled": data["rise_enabled"], "gold_rise": data["gold_rise_thresholds"], "silver_rise": data["silver_rise_thresholds"],
                 "popup_enabled": data["popup_enabled"]})
    await db.commit()
    return {"ok": True, "config": data}


@api.post("/master/v3/dip-alerts/test")
async def mp_dip_test(body: DipAlertTestBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    cur = SILVER_PRICE["base"] if body.metal == "silver" else PRICE["base"]
    res = await evaluate_dip_alerts(body.metal, cur, force_pct=body.pct, db=db, direction=body.direction)
    await audit(db, "master", admin, "dip_alerts.send", f"{body.metal.title()} {body.pct:g}% {'rise' if body.direction == 'up' else 'dip'}",
                {"recipients": res["recipients"]})
    await db.commit()
    return {"ok": True, **res}


@app.get("/api/admin/master")
async def master_panel():
    return FileResponse(TEMPLATES / "master_admin.html", media_type="text/html")


@app.get("/api/admin/jeweller")
async def jeweller_panel():
    return FileResponse(TEMPLATES / "jeweller_admin.html", media_type="text/html")


@app.get("/api/admin/jeweller/s/{jid}")
async def jeweller_panel_for_shop(jid: str):
    """Same Shop panel, opened by the Master for ONE shop. Each shop has its own address and its own per-tab session,
    so several shops can be open side by side without mixing."""
    return FileResponse(TEMPLATES / "jeweller_admin.html", media_type="text/html", headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


PANEL_ASSETS = {
    "panel.css": (TEMPLATES / "panel.css", "text/css"),
    "panel.js": (TEMPLATES / "panel.js", "application/javascript"),
    "panel_ext.js": (TEMPLATES / "panel_ext.js", "application/javascript"),
    "panel_v4.js": (TEMPLATES / "panel_v4.js", "application/javascript"),
    "master_ext.js": (TEMPLATES / "master_ext.js", "application/javascript"),
    "app_studio.js": (TEMPLATES / "app_studio.js", "application/javascript"),
    **{f"Inter-{w}.ttf": (ROOT_DIR.parent / "frontend" / "assets" / "fonts" / f"Inter-{w}.ttf", "font/ttf") for w in (400, 500, 600, 700)},
    **{f"img-{k}.jpg": (ROOT_DIR.parent / "frontend" / "assets" / "dg" / v, "image/jpeg") for k, v in {
        "banner-1": "banner-12.jpg", "banner-2": "banner-11.jpg", "heritage-necklace": "heritage-necklace-24k.jpg",
        "minimalist-bangle": "minimalist-bangle.jpg", "rings": "categories/rings.jpg", "bangles": "categories/bangles.jpg",
        "necklace": "categories/necklace.jpg", "chain": "categories/chain.jpg", "kada": "categories/kada.jpg",
        "pendant-set": "categories/pendant-set.jpg", "watch": "categories/watch.jpg", "tanmaniya": "categories/tanmaniya.jpg"}.items()},
}


@app.get("/api/admin/assets/{name}")
async def panel_asset(name: str):
    if name not in PANEL_ASSETS or not PANEL_ASSETS[name][0].exists():
        raise HTTPException(404, "Not found")
    path, mt = PANEL_ASSETS[name]
    return FileResponse(path, media_type=mt, headers={"Cache-Control": "no-cache"})


# ═══════════════════ STARTUP ══════════════════════════════════════════════════
@app.on_event("startup")
async def startup():
    for attempt in range(30):  # PostgreSQL may still be booting after a pod restart
        try:
            await init_db()
            break
        except Exception as e:
            logger.warning(f"Waiting for PostgreSQL ({attempt + 1}/30): {e}")
            await asyncio.sleep(2)
    else:
        await init_db()
    await seed_data()
    async with AsyncSessionLocal() as db:
        for j in (await db.execute(select(Jeweller))).scalars().all():
            cache_margins(j)
    await load_kyc_cfg()
    await load_kyc_pricing()
    await _mask_stored_aadhaar()
    saved_ctl = await _setting("platform_controls")
    if saved_ctl:
        CONTROLS.update(json.loads(saved_ctl))
    saved_peaks = await _json_setting("dip_peaks")
    if isinstance(saved_peaks, dict):
        for m_key in ("gold", "silver"):
            if isinstance(saved_peaks.get(m_key), dict):
                DIP_STATE[m_key].update(saved_peaks[m_key])
    side = await _setting("rate_side")
    if side in RATE_SIDES:
        RATE_SIDE["v"] = side
    try:
        RATE_PREMIUM.update({k: float(v) for k, v in json.loads(await _setting("rate_premium") or "{}").items() if k in RATE_PREMIUM})
    except (ValueError, TypeError):
        pass
    saved = await _setting("last_live_rates")
    if saved:  # start from the last real MT5 price, not the demo default
        d = json.loads(saved)
        _set_live(PRICE, d["g"], d["gp"])
        _set_live(SILVER_PRICE, d["s"], d["sp"])
        PRICE["updated_at"] = SILVER_PRICE["updated_at"] = d.get("at")
    if MT5_RATES_URL or METAAPI_TOKEN:
        RATE_FEED["source"] = "offline"  # never quote demo prices before the live feed answers
    await restore_contracts()  # before the price loop starts, so its first stream already asks for the rolled contracts
    asyncio.create_task(price_loop())
    asyncio.create_task(sip_scheduler())
    asyncio.create_task(push_worker())
    asyncio.create_task(alert_worker())
    asyncio.create_task(contract_roller())
    asyncio.create_task(web_address_keeper())
    logger.info("Vaultra DigiGold v2.0 started with PostgreSQL")


# ═══════════════════ v4: Master price box, contact links, My Profile, Gold Schemes, product photos ═══════════════════

# ── Master: fixed ₹/g added to the MT5 rate for EVERY shop (MT5 rate + box = shop base; shop margins go on top) ──
class RatePremiumBody(BaseModel):
    gold: float = Field(default=0, ge=0, le=5000)
    silver: float = Field(default=0, ge=0, le=500)


def _premium_payload():
    return {"premium": dict(RATE_PREMIUM),
            "gold": {"mt5": PRICE.get("mt5", r2(PRICE["base"] - RATE_PREMIUM["gold"])), "premium": RATE_PREMIUM["gold"], "base": PRICE["base"]},
            "silver": {"mt5": SILVER_PRICE.get("mt5", r2(SILVER_PRICE["base"] - RATE_PREMIUM["silver"])), "premium": RATE_PREMIUM["silver"], "base": SILVER_PRICE["base"]}}


@api.get("/master/v3/rate-premium")
async def mp_rate_premium(admin: MasterAdmin = Depends(get_master_admin)):
    return _premium_payload()


@api.put("/master/v3/rate-premium")
async def mp_rate_premium_put(body: RatePremiumBody, admin: MasterAdmin = Depends(get_master_admin), db: AsyncSession = Depends(get_db)):
    for metal, state, val in (("gold", PRICE, r2(body.gold)), ("silver", SILVER_PRICE, r2(body.silver))):
        delta = r2(val - RATE_PREMIUM[metal])
        RATE_PREMIUM[metal] = val
        if delta:  # move the live price now, not only on the next tick
            for k in ("base", "open", "prev", "anchor"):
                if k in state and isinstance(state[k], (int, float)):
                    state[k] = r2(state[k] + delta)
    await _setting("rate_premium", json.dumps(RATE_PREMIUM))
    await audit(db, "master", admin, "rates.premium", "platform", dict(RATE_PREMIUM))
    await db.commit()
    schedule_broadcast()
    return _premium_payload()


# ── Contact & social links (Contact button in the app) ──
LINK_KEYS = ("phone", "whatsapp", "email", "website", "instagram", "facebook", "youtube", "x")


class ShopLinksBody(BaseModel):
    phone: str = Field(default="", max_length=15)
    whatsapp: str = Field(default="", max_length=15)
    email: str = Field(default="", max_length=200)
    website: str = Field(default="", max_length=300)
    instagram: str = Field(default="", max_length=300)
    facebook: str = Field(default="", max_length=300)
    youtube: str = Field(default="", max_length=300)
    x: str = Field(default="", max_length=300)


async def shop_links(jid: str, j: Optional[Jeweller] = None) -> dict:
    raw = await _json_setting(f"links:{jid}")
    out = {k: (raw.get(k) or "").strip() for k in LINK_KEYS}
    if j is not None:  # fall back to the shop's own phone so Call / WhatsApp always work
        digits = re.sub(r"\D", "", j.phone or "")[-10:]
        out["phone"] = out["phone"] or digits
        out["whatsapp"] = out["whatsapp"] or digits
        out["email"] = out["email"] or (j.support_email or "")
    return out


def _clean_url(v: str, label: str) -> str:
    v = (v or "").strip()
    if not v:
        return ""
    if not re.match(r"^https?://", v, re.I):
        v = "https://" + v
    if not re.fullmatch(r"https?://[^\s/$.?#][^\s]*\.[^\s]{2,}", v, re.I):
        raise HTTPException(400, f"{label}: enter a full link, e.g. https://instagram.com/yourshop")
    return v


@api.get("/jeweller/v3/links")
async def jp_links(jeweller: Jeweller = Depends(get_current_jeweller)):
    return {"links": await shop_links(jeweller.id), "defaults": await shop_links(jeweller.id, jeweller)}


@api.put("/jeweller/v3/links")
async def jp_links_put(body: ShopLinksBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    rec = {}
    for k in ("phone", "whatsapp"):
        d = re.sub(r"\D", "", getattr(body, k))
        if d and len(d[-10:]) != 10:
            raise HTTPException(400, f"{k.capitalize()} number must be 10 digits")
        rec[k] = d[-10:] if d else ""
    rec["email"] = clean_email(body.email, label="Email") if body.email.strip() else ""
    for k, label in (("website", "Website"), ("instagram", "Instagram"), ("facebook", "Facebook"), ("youtube", "YouTube"), ("x", "X (Twitter)")):
        rec[k] = _clean_url(getattr(body, k), label)
    await _setting(f"links:{jeweller.id}", json.dumps(rec))
    await audit(db, "jeweller", jeweller, "links.saved", jeweller.id, {k: bool(v) for k, v in rec.items()}, jeweller.id)
    await db.commit()
    return {"links": rec, "defaults": await shop_links(jeweller.id, jeweller)}


@api.get("/tenant/{jid}/links")
async def tenant_links(jid: str, db: AsyncSession = Depends(get_db)):
    j = (await db.execute(select(Jeweller).where(Jeweller.id == jid, Jeweller.status == "active"))).scalar_one_or_none()
    if not j:
        raise HTTPException(404, "Store not found")
    return {"links": await shop_links(jid, j), "business_name": j.business_name}


# ── My Profile: photo, address, PAN card and bank details ──
IFSC_RE = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")
PAN_RE = re.compile(r"^[A-Z]{5}[0-9]{4}[A-Z]$")


class ProfileBody(BaseModel):
    first_name: Optional[str] = Field(default=None, max_length=100)
    last_name: Optional[str] = Field(default=None, max_length=100)
    email: Optional[str] = Field(default=None, max_length=200)
    address: Optional[str] = Field(default=None, max_length=300)
    city: Optional[str] = Field(default=None, max_length=80)
    state: Optional[str] = Field(default=None, max_length=60)
    pincode: Optional[str] = Field(default=None, max_length=6)
    country: Optional[str] = Field(default=None, max_length=40)
    pan_number: Optional[str] = Field(default=None, max_length=10)
    bank_name: Optional[str] = Field(default=None, max_length=100)
    bank_branch: Optional[str] = Field(default=None, max_length=100)
    bank_account: Optional[str] = Field(default=None, max_length=20)
    bank_ifsc: Optional[str] = Field(default=None, max_length=11)


# ─── E-mail verification: a 6-digit code to the customer's address, from the shop's mailbox (else the platform's) ───
class EmailCodeBody(BaseModel):
    email: str = Field(min_length=5, max_length=200)


class EmailVerifyBody(BaseModel):
    code: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")


@api.post("/me/email/send-code")
async def me_email_send(body: EmailCodeBody, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    email = clean_email(body.email, required=True)
    if _email_verified(customer) and email.lower() == customer.email.lower():
        return {"ok": True, "already": True, "email": email}
    if not (_rate_ok("emailv", customer.id, 3, 600) and _rate_ok("emailv-day", customer.id, 10, 86400)):
        raise HTTPException(429, "Too many codes requested. Please wait a few minutes and try again.")
    j = await db.get(Jeweller, customer.jeweller_id)
    cfg, shop = await _mail_cfg(customer.jeweller_id), (j.business_name if j else "Your store")
    if not cfg:
        cfg = await _mail_cfg("master")
    if not cfg:
        raise HTTPException(503, "E-mail verification is not available right now. Please try again later.")
    code = f"{secrets.randbelow(1_000_000):06d}"
    send_cfg = {**cfg, "from_name": cfg.get("from_name") or shop}
    who = html_escape(customer.first_name or "there")
    subj = f"{code} is your e-mail verification code · {shop}"
    txt = (f"Hello {customer.first_name or 'there'},\n\nYour code to verify this e-mail address in the {shop} app is: {code}\n\n"
           f"It expires in 10 minutes. If you did not ask for this, you can ignore this e-mail.")
    htm = (f"<div style='font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e6e0d2;border-radius:12px'>"
           f"<h2 style='margin:0 0 8px;color:#111318'>Verify your e-mail</h2>"
           f"<p style='color:#4b5563;font-size:14px;line-height:1.5'>Hello {who}, enter this code in the <b>{html_escape(shop)}</b> app:</p>"
           f"<div style='margin:18px 0;padding:14px 18px;background:#faf7ef;border:1px solid #e2cf98;border-radius:10px;font-size:30px;"
           f"font-weight:700;letter-spacing:8px;text-align:center;color:#111318'>{code}</div>"
           f"<p style='color:#6b7280;font-size:12px'>The code expires in 10 minutes. If you didn't ask for it, ignore this e-mail.</p></div>")
    try:
        await asyncio.to_thread(inv.send_mail, send_cfg, email, subj, txt, htm, (), ALLOW_LOCAL_SMTP)
    except inv.MailError as e:
        logger.warning("E-mail verification send failed for %s: %s", customer.id, e)
        raise HTTPException(502, "Could not send the code to this e-mail. Check the address and try again.")
    await _put_json(db, f"emailv:{customer.id}", {"email": email, "digest": otp_digest(code), "expires_at": int(time.time()) + 600, "attempts": 0})
    await db.commit()
    return {"ok": True, "email": email, "expires_in": 600}


@api.post("/me/email/verify")
async def me_email_verify(body: EmailVerifyBody, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    key = f"emailv:{customer.id}"
    rec = await _locked_json(db, key)  # row lock: parallel guesses share one attempt count
    if not rec or int(rec.get("expires_at") or 0) <= int(time.time()) or int(rec.get("attempts") or 0) >= 5:
        raise HTTPException(400, "This code has expired. Please ask for a new one.")
    if not hmac.compare_digest(str(rec.get("digest", "")), otp_digest(body.code)):
        rec["attempts"] = int(rec.get("attempts") or 0) + 1
        await _put_json(db, key, rec)
        await db.commit()
        left = max(0, 5 - rec["attempts"])
        raise HTTPException(400, f"Incorrect code. {left} attempt{'s' if left != 1 else ''} left" if left else "Incorrect code. Please ask for a new one.")
    customer.email = rec["email"]
    customer.profile = {**(customer.profile if isinstance(customer.profile, dict) else {}), "email_verified": rec["email"]}
    await db.execute(text("DELETE FROM app_settings WHERE key = :k"), {"k": key})
    await audit(db, "customer", customer, "email.verified", rec["email"], {}, customer.jeweller_id)
    await db.commit()
    await db.refresh(customer)
    return customer_dict(customer)


def profile_public(c: Customer) -> dict:
    p = dict(c.profile) if isinstance(getattr(c, "profile", None), dict) else {}
    out = {k: p.get(k, "") for k in ("photo_url", "address", "city", "state", "pincode", "pan_number", "bank_name", "bank_branch", "bank_account", "bank_ifsc")}
    out["country"] = p.get("country") or "India"
    out["has_pan_card"] = bool(p.get("pan_card_id"))
    out["has_cheque"] = bool(p.get("cheque_id"))
    req = [c.first_name, c.email, out["address"], out["city"], out["state"], out["pincode"]]
    out["complete"] = all(bool((x or "").strip()) for x in req)
    return out


@api.get("/me/profile")
async def my_profile(customer: Customer = Depends(get_current_customer)):
    return customer_dict(customer) | {"profile": profile_public(customer)}


@api.put("/me/profile")
async def my_profile_put(body: ProfileBody, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    p = dict(customer.profile) if isinstance(customer.profile, dict) else {}
    if body.first_name is not None:
        full = body.first_name.strip()
        if body.last_name is None and " " in full:  # one "First Last" box in the app
            full, ln = full.split(" ", 1)
            customer.last_name = ln.strip()
        if len(full) < 2:
            raise HTTPException(400, "Enter your name")
        customer.first_name = full
    if body.last_name is not None:
        customer.last_name = body.last_name.strip()
    if body.email is not None:
        customer.email = clean_email(body.email, label="Email") if body.email.strip() else ""
    if body.pincode is not None and body.pincode.strip() and not re.fullmatch(r"\d{6}", body.pincode.strip()):
        raise HTTPException(400, "Pincode must be 6 digits")
    pan = (body.pan_number or "").strip().upper() if body.pan_number is not None else None
    if pan and not PAN_RE.match(pan):
        raise HTTPException(400, "Enter a valid PAN, e.g. ABCDE1234F")
    acct = re.sub(r"\s", "", body.bank_account or "") if body.bank_account is not None else None
    if acct and not re.fullmatch(r"\d{9,18}", acct):
        raise HTTPException(400, "Bank account number must be 9 to 18 digits")
    ifsc = (body.bank_ifsc or "").strip().upper() if body.bank_ifsc is not None else None
    if ifsc and not IFSC_RE.match(ifsc):
        raise HTTPException(400, "Enter a valid IFSC code, e.g. HDFC0001234")
    for k in ("address", "city", "state", "pincode", "country", "bank_name", "bank_branch"):
        v = getattr(body, k)
        if v is not None:
            p[k] = v.strip()
    if pan is not None:
        p["pan_number"] = pan
    if acct is not None:
        p["bank_account"] = acct
    if ifsc is not None:
        p["bank_ifsc"] = ifsc
    customer.profile = p
    await db.commit()
    await db.refresh(customer)
    return customer_dict(customer) | {"profile": profile_public(customer)}


@api.post("/me/upload")
async def my_upload(kind: str = "photo", file: UploadFile = File(...), customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """kind: photo (shown in the app) | pan | cheque (private: only the customer's shop and Master can open them)."""
    if kind not in ("photo", "pan", "cheque"):
        raise HTTPException(400, "Unknown document type")
    owner = f"cust:{customer.id}" if kind == "photo" else f"kyc:doc:{customer.id}"
    res = await _image_upload(file, owner, db, max_side=800 if kind == "photo" else 1600)
    p = dict(customer.profile) if isinstance(customer.profile, dict) else {}
    if kind == "photo":
        p["photo_url"] = res["url"]
    else:
        p[f"{'pan_card' if kind == 'pan' else 'cheque'}_id"] = res["id"]
    customer.profile = p
    await db.commit()
    return {"ok": True, "kind": kind, "url": res["url"] if kind == "photo" else "", "profile": profile_public(customer)}


@api.get("/jeweller/v3/customers/{cid}/profile")
async def jp_customer_profile(cid: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    c = (await db.execute(select(Customer).where(Customer.id == cid, Customer.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not c:
        raise HTTPException(404, "Customer not found")
    return {"profile": profile_public(c)}


@api.get("/jeweller/v3/customers/{cid}/doc/{kind}")
async def jp_customer_doc(cid: str, kind: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    c = (await db.execute(select(Customer).where(Customer.id == cid, Customer.jeweller_id == jeweller.id))).scalar_one_or_none()
    fid = ((c.profile or {}) if c else {}).get({"pan": "pan_card_id", "cheque": "cheque_id"}.get(kind, "-"))
    u = (await db.execute(select(Upload).where(Upload.id == fid))).scalar_one_or_none() if fid else None
    if not u:
        raise HTTPException(404, "Document not uploaded")
    data, ct = await run_in_threadpool(_storage_get, u.path)
    return Response(content=data, media_type=u.content_type or ct, headers={
        "Cache-Control": "private, no-store", "Content-Disposition": f'inline; filename="{kind}-{c.wallet_id}.webp"'})


# ── Gold Schemes: shop's own monthly instalment plans ──
class SchemeBody(BaseModel):
    name: str = Field(min_length=3, max_length=120)
    tagline: str = Field(default="", max_length=160)
    banner_url: str = Field(default="", max_length=500)
    min_installment: float = Field(ge=100, le=1000000)
    installment_step: float = Field(default=500, ge=1, le=100000)
    months: int = Field(ge=1, le=60)
    benefit_pct: float = Field(default=0, ge=0, le=2000)
    redeem_days: int = Field(default=30, ge=0, le=730)
    benefits: List[str] = Field(default_factory=list)
    steps: List[str] = Field(default_factory=list)
    terms: List[str] = Field(default_factory=list)
    is_active: bool = True


def _clean_points(items, label, max_items=30, max_len=600):
    out = [re.sub(r"\s+", " ", str(x or "")).strip() for x in (items or [])]
    out = [x for x in out if x][:max_items]
    if any(len(x) > max_len for x in out):
        raise HTTPException(400, f"Each {label} point must be under {max_len} characters")
    return out


def scheme_quote(installment: float, months: int, benefit_pct: float) -> dict:
    total = r2(installment * months)
    benefit = r2(installment * benefit_pct / 100)
    return {"installment": r2(installment), "months": months, "total_payment": total, "benefit": benefit,
            "benefit_pct": benefit_pct, "worth": r2(total + benefit)}


def scheme_dict(s: GoldScheme) -> dict:
    return {"id": s.id, "jeweller_id": s.jeweller_id, "name": s.name, "tagline": s.tagline or "", "banner_url": s.banner_url or "",
            "min_installment": r2(s.min_installment), "installment_step": r2(s.installment_step or 1), "months": s.months,
            "benefit_pct": r2(s.benefit_pct or 0), "redeem_days": s.redeem_days or 0,
            "benefits": s.benefits or [], "steps": s.steps or [], "terms": s.terms or [], "is_active": bool(s.is_active),
            "sort": s.sort or 0, "example": scheme_quote(s.min_installment, s.months, s.benefit_pct or 0),
            "created_at": s.created_at.isoformat() if s.created_at else ""}


def enrollment_dict(e: SchemeEnrollment, c: Optional[Customer] = None) -> dict:
    q = scheme_quote(e.installment, e.months, e.benefit_pct or 0)
    out = {"id": e.id, "scheme_id": e.scheme_id, "account_no": e.account_no, "installment": r2(e.installment), "months": e.months,
           "benefit_pct": r2(e.benefit_pct or 0), "paid_count": e.paid_count or 0, "paid_total": r2(e.paid_total or 0),
           "remaining": max(0, e.months - (e.paid_count or 0)), "status": e.status, "scheme": e.snapshot or {},
           "benefit": q["benefit"], "worth": q["worth"], "total_payment": q["total_payment"],
           "created_at": e.created_at.isoformat() if e.created_at else ""}
    if c is not None:
        out["customer"] = {"id": c.id, "name": _cname(c), "phone": c.phone, "wallet_id": c.wallet_id}
    return out


def _validate_scheme(body: SchemeBody) -> dict:
    if body.min_installment % body.installment_step:
        raise HTTPException(400, "Minimum instalment must be a multiple of the instalment step")
    return {"name": body.name.strip(), "tagline": body.tagline.strip(), "banner_url": body.banner_url.strip(),
            "min_installment": r2(body.min_installment), "installment_step": r2(body.installment_step), "months": body.months,
            "benefit_pct": r2(body.benefit_pct), "redeem_days": body.redeem_days, "is_active": body.is_active,
            "benefits": _clean_points(body.benefits, "benefit"), "steps": _clean_points(body.steps, "how it works"),
            "terms": _clean_points(body.terms, "terms", 60, 2000)}


def _tenant_id(request: Request, jeweller_id: str = "") -> str:
    return jeweller_id or request.headers.get("x-tenant-id", "")


@api.get("/schemes")
async def public_schemes(request: Request, jeweller_id: str = "", db: AsyncSession = Depends(get_db)):
    jid = _tenant_id(request, jeweller_id)
    if not jid:
        return {"schemes": []}
    rows = (await db.execute(select(GoldScheme).where(GoldScheme.jeweller_id == jid, GoldScheme.is_active == True)
                             .order_by(GoldScheme.sort, GoldScheme.created_at))).scalars().all()
    return {"schemes": [scheme_dict(s) for s in rows]}


@api.get("/schemes/{sid}")
async def public_scheme(sid: str, request: Request, installment: float = 0, db: AsyncSession = Depends(get_db)):
    s = (await db.execute(select(GoldScheme).where(GoldScheme.id == sid, GoldScheme.is_active == True))).scalar_one_or_none()
    tid = _tenant_id(request)
    if not s or (tid and tid != s.jeweller_id):  # another shop's app can never open this shop's scheme
        raise HTTPException(404, "Scheme not found")
    amt = installment if installment >= s.min_installment else s.min_installment
    return scheme_dict(s) | {"quote": scheme_quote(amt, s.months, s.benefit_pct or 0)}


class EnrollBody(BaseModel):
    installment: float = Field(gt=0, le=1000000)
    autopay: bool = True


@api.post("/schemes/{sid}/enroll")
async def scheme_enroll(sid: str, body: EnrollBody, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    require_booking(customer.jeweller_id)
    s = (await db.execute(select(GoldScheme).where(GoldScheme.id == sid, GoldScheme.is_active == True))).scalar_one_or_none()
    if not s or s.jeweller_id != customer.jeweller_id:
        raise HTTPException(404, "Scheme not found")
    amt = r2(body.installment)
    if amt < s.min_installment:
        raise HTTPException(400, f"Minimum monthly instalment is ₹{s.min_installment:,.0f}")
    step = s.installment_step or 1
    if round(amt / step, 6) != int(round(amt / step, 6)):
        raise HTTPException(400, f"Instalment must be in multiples of ₹{step:,.0f}")
    active = (await db.execute(select(func.count()).select_from(SchemeEnrollment).where(
        SchemeEnrollment.customer_id == customer.id, SchemeEnrollment.status == "active"))).scalar() or 0
    if active >= 10:
        raise HTTPException(400, "You already have 10 active schemes")
    e = SchemeEnrollment(id=str(uuid.uuid4()), scheme_id=s.id, jeweller_id=s.jeweller_id, customer_id=customer.id,
                         account_no=f"GS{now_utc().astimezone(inv.IST).strftime('%y%m')}{secrets.randbelow(900000) + 100000}",
                         installment=amt, months=s.months, benefit_pct=s.benefit_pct or 0,
                         snapshot={"name": s.name, "banner_url": s.banner_url, "tagline": s.tagline, "terms": s.terms or [],
                                   "redeem_days": s.redeem_days, "autopay": bool(body.autopay)})
    db.add(e)
    db.add(Notification(id=str(uuid.uuid4()), customer_id=customer.id, type="scheme", title="Scheme started",
                        message=f"You joined {s.name} - ₹{amt:,.0f} x {s.months} months. Pay your first instalment to begin."))
    await db.commit()
    return enrollment_dict(e)


@api.get("/me/schemes")
async def my_schemes(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.customer_id == customer.id, SchemeEnrollment.status != "cancelled")
                             .order_by(desc(SchemeEnrollment.created_at)))).scalars().all()
    return {"enrollments": [enrollment_dict(e) for e in rows]}


def _sp_sig(pid: str) -> str:
    return _order_sig("sp:" + pid)


@api.post("/me/schemes/{eid}/pay")
async def scheme_pay(eid: str, request: Request, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """Next monthly instalment, paid online through the shop's own payment gateway."""
    require_booking(customer.jeweller_id)
    e = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == eid, SchemeEnrollment.customer_id == customer.id))).scalar_one_or_none()
    if not e or e.status != "active":
        raise HTTPException(404, "Active scheme not found")
    if (e.paid_count or 0) >= e.months:
        raise HTTPException(400, "All instalments are already paid")
    cfg = await _pay_cfg(e.jeweller_id)
    if not cfg and not ALLOW_MOCK_PAYMENTS:
        raise HTTPException(503, "Online payments are not set up for this store yet. Please pay at the store.")
    sp = SchemePayment(id=str(uuid.uuid4()), enrollment_id=e.id, jeweller_id=e.jeweller_id, customer_id=customer.id,
                       installment_no=(e.paid_count or 0) + 1, amount=e.installment, method="razorpay" if cfg else "mock")
    db.add(sp)
    await db.commit()
    out = {"payment_id": sp.id, "amount": r2(sp.amount), "installment_no": sp.installment_no, "provider": sp.method}
    m = await _mandate_get("se", e.id)
    if cfg and (e.snapshot or {}).get("autopay", True) and not (m.get("token") and m.get("status") == "active"):
        # first instalment also registers UPI AutoPay; later months are debited automatically
        out["checkout_url"] = await _start_mandate(request, cfg, customer, f"sp:{sp.id}", sp.amount, sp.amount, "monthly",
                                                   {"scheme_payment": sp.id, "enrollment": e.id})
        out["autopay"] = "setup"
        return out
    if cfg:
        rzp = await _rzp_call(cfg, "POST", "/orders", {"amount": int(round(sp.amount * 100)), "currency": "INR", "receipt": ("sp" + sp.id)[:40],
                                                      "notes": {"scheme_payment": sp.id, "enrollment": e.id, "customer_id": customer.id}})
        await _setting(f"rzp_order:sp:{sp.id}", rzp["id"])
        await _setting(f"rzp_map:{rzp['id']}", f"sp:{sp.id}")
        out["checkout_url"] = f"{_public_base(request)}/api/payments/scheme/{sp.id}?sig={_sp_sig(sp.id)}"
    return out


async def _mark_scheme_paid(db, sp: SchemePayment, method: str, reference: str, note: str = ""):
    # SECURITY: lock and re-read the instalment, so the same payment replayed many times at once
    # (callback + webhook + replays) is counted exactly once.
    fresh = {"populate_existing": True}
    sp = (await db.execute(select(SchemePayment).where(SchemePayment.id == sp.id).with_for_update().execution_options(**fresh))).scalar_one()
    if sp.status == "paid":
        return
    e = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == sp.enrollment_id).with_for_update().execution_options(**fresh))).scalar_one()
    sp.status, sp.method, sp.reference, sp.note, sp.paid_at = "paid", method, (reference or "")[:120], (note or "")[:200], now_utc()
    e.paid_count = (e.paid_count or 0) + 1
    e.paid_total = r2((e.paid_total or 0) + sp.amount)
    if e.paid_count >= e.months:
        e.status = "matured"
    name = (e.snapshot or {}).get("name", "Gold Scheme")
    msg = (f"Instalment {e.paid_count}/{e.months} of ₹{sp.amount:,.0f} received for {name}." +
           (f" Plan complete! Visit the store to buy jewellery worth ₹{scheme_quote(e.installment, e.months, e.benefit_pct)['worth']:,.0f}." if e.status == "matured" else ""))
    db.add(Notification(id=str(uuid.uuid4()), customer_id=e.customer_id, type="scheme", title="Scheme payment received", message=msg))
    await db.commit()


@api.post("/me/schemes/payments/{pid}/mock-confirm")
async def scheme_mock_confirm(pid: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    sp = (await db.execute(select(SchemePayment).where(SchemePayment.id == pid, SchemePayment.customer_id == customer.id))).scalar_one_or_none()
    if not sp or sp.method != "mock" or not ALLOW_MOCK_PAYMENTS:
        raise HTTPException(404, "Payment not found")
    await _mark_scheme_paid(db, sp, "mock", "test-" + sp.id[:8])
    return {"ok": True, "status": "paid"}


@api.get("/payments/scheme/{pid}", response_class=HTMLResponse)
async def scheme_checkout_page(pid: str, request: Request, sig: str = "", db: AsyncSession = Depends(get_db)):
    if not hmac.compare_digest(sig, _sp_sig(pid)):
        raise HTTPException(403, "Invalid payment link")
    sp = (await db.execute(select(SchemePayment).where(SchemePayment.id == pid))).scalar_one_or_none()
    if not sp:
        raise HTTPException(404, "Payment not found")
    base = _public_base(request)
    if sp.status == "paid":
        return _pay_page("Paid", "<h2>Already paid ✓</h2><p>You can close this screen.</p>")
    cfg = await _pay_cfg(sp.jeweller_id)
    rzp_order = await _setting(f"rzp_order:sp:{sp.id}")
    if not cfg or not rzp_order:
        return _pay_page("Unavailable", "<h2>Payment unavailable</h2><p>The store's payment gateway is not active right now.</p>")
    j = (await db.execute(select(Jeweller).where(Jeweller.id == sp.jeweller_id))).scalar_one()
    c = (await db.execute(select(Customer).where(Customer.id == sp.customer_id))).scalar_one()
    e = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == sp.enrollment_id))).scalar_one()
    desc_ = f"{(e.snapshot or {}).get('name', 'Gold Scheme')} - instalment {sp.installment_no}/{e.months}"
    opts = {"key": cfg["key_id"], "amount": int(round(sp.amount * 100)), "currency": "INR", "order_id": rzp_order,
            "name": j.app_name or j.business_name, "description": desc_, "prefill": {"contact": c.phone or "", "name": _profile_name(c)},
            "callback_url": f"{base}/api/payments/scheme/{sp.id}/callback?sig={sig}", "redirect": True, "theme": {"color": "#B8860B"}}
    cancel = f"{base}/api/payments/result?status=cancelled"
    return _pay_page("Secure Payment", f"""<h2>{html_escape(j.app_name or j.business_name)}</h2><p>{html_escape(desc_)}</p>
<div class="amt">₹{sp.amount:,.2f}</div><p>Secured by Razorpay</p><button id="pay">Pay now</button>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>var o={json.dumps(opts)};o.modal={{ondismiss:function(){{location.href={json.dumps(cancel)};}}}};
{_WV_INTENT}var rz=new Razorpay(o);document.getElementById('pay').onclick=function(){{rz.open();}};setTimeout(function(){{rz.open();}},300);</script>""")


async def _confirm_scheme_rzp(db, pid: str, payment_id: str) -> bool:
    sp = (await db.execute(select(SchemePayment).where(SchemePayment.id == pid))).scalar_one_or_none()
    if not sp:
        return False
    if sp.status == "paid":
        return True
    cfg = await _pay_cfg(sp.jeweller_id)
    rzp_order = await _setting(f"rzp_order:sp:{sp.id}")
    if not cfg or not rzp_order:
        return False
    pay = await _rzp_call(cfg, "GET", f"/payments/{payment_id}")
    amount = int(round(sp.amount * 100))
    if pay.get("order_id") != rzp_order or int(pay.get("amount", 0)) != amount:
        return False
    if pay.get("status") == "authorized":
        pay = await _rzp_call(cfg, "POST", f"/payments/{payment_id}/capture", {"amount": amount, "currency": "INR"})
    if pay.get("status") != "captured":
        return False
    await _mark_scheme_paid(db, sp, pay.get("method") or "razorpay", payment_id)
    return True


@api.post("/payments/scheme/{pid}/callback")
async def scheme_rzp_callback(pid: str, request: Request, sig: str = "", db: AsyncSession = Depends(get_db)):
    base = _public_base(request)
    fail = Response(status_code=303, headers={"Location": f"{base}/api/payments/result?status=failed"})
    if not hmac.compare_digest(sig, _sp_sig(pid)):
        return fail
    form = await request.form()
    pid_, roid, rsig = form.get("razorpay_payment_id", ""), form.get("razorpay_order_id", ""), form.get("razorpay_signature", "")
    sp = (await db.execute(select(SchemePayment).where(SchemePayment.id == pid))).scalar_one_or_none()
    cfg = await _pay_cfg(sp.jeweller_id) if sp else None
    if not (sp and cfg and pid_ and roid and rsig) or roid != await _setting(f"rzp_order:sp:{pid}"):
        return fail
    expected = hmac.new(cfg["key_secret"].encode(), f"{roid}|{pid_}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, rsig):
        return fail
    try:
        ok = await _confirm_scheme_rzp(db, pid, pid_)
    except HTTPException:
        ok = False
    return Response(status_code=303, headers={"Location": f"{base}/api/payments/result?status={'success' if ok else 'pending'}"})


# shop panel: schemes, enrolments, offline instalments
@api.get("/jeweller/v3/schemes")
async def jp_schemes(jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(GoldScheme).where(GoldScheme.jeweller_id == jeweller.id, GoldScheme.archived != True)
                             .order_by(GoldScheme.sort, GoldScheme.created_at))).scalars().all()
    counts = dict((await db.execute(select(SchemeEnrollment.scheme_id, func.count()).where(
        SchemeEnrollment.jeweller_id == jeweller.id, SchemeEnrollment.status != "cancelled").group_by(SchemeEnrollment.scheme_id))).all())
    return {"schemes": [scheme_dict(s) | {"members": counts.get(s.id, 0)} for s in rows]}


@api.post("/jeweller/v3/schemes")
async def jp_scheme_add(body: SchemeBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    n = (await db.execute(select(func.count()).select_from(GoldScheme).where(GoldScheme.jeweller_id == jeweller.id, GoldScheme.archived != True))).scalar() or 0
    if n >= 20:
        raise HTTPException(400, "You can have up to 20 schemes")
    s = GoldScheme(id=str(uuid.uuid4()), jeweller_id=jeweller.id, sort=n, **_validate_scheme(body))
    db.add(s)
    await audit(db, "jeweller", jeweller, "scheme.add", s.name, {"months": s.months, "benefit_pct": s.benefit_pct}, jeweller.id)
    await db.commit()
    return scheme_dict(s)


@api.put("/jeweller/v3/schemes/{sid}")
async def jp_scheme_edit(sid: str, body: SchemeBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    s = (await db.execute(select(GoldScheme).where(GoldScheme.id == sid, GoldScheme.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not s:
        raise HTTPException(404, "Scheme not found")
    for k, v in _validate_scheme(body).items():  # members keep the terms they joined with (snapshot)
        setattr(s, k, v)
    await audit(db, "jeweller", jeweller, "scheme.edit", s.name, {"months": s.months, "benefit_pct": s.benefit_pct}, jeweller.id)
    await db.commit()
    return scheme_dict(s)


# POST …/delete, not DELETE …/{sid}: the generic DELETE /jeweller/v3/{kind}/{item_id} (banners, FAQs) is registered earlier
# and swallowed the request with "Not found" - that is why Delete did nothing in the Shop panel.
@api.post("/jeweller/v3/schemes/{sid}/delete")
async def jp_scheme_delete(sid: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    s = (await db.execute(select(GoldScheme).where(GoldScheme.id == sid, GoldScheme.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not s:
        raise HTTPException(404, "Scheme not found")
    running = (await db.execute(select(func.count()).select_from(SchemeEnrollment).where(
        SchemeEnrollment.scheme_id == sid, SchemeEnrollment.status == "active"))).scalar() or 0
    if running:
        raise HTTPException(400, f"{running} customer(s) are still paying into this scheme. Cancel or complete their plans first "
                                 "(Members list), or switch the scheme off with Edit so that nobody new can join.")
    ever = (await db.execute(select(func.count()).select_from(SchemeEnrollment).where(SchemeEnrollment.scheme_id == sid))).scalar() or 0
    if ever:
        s.is_active, s.archived = False, True  # past members' records and payments stay; the scheme leaves the panel and the app
    else:
        await db.delete(s)
    await audit(db, "jeweller", jeweller, "scheme.delete", s.name, {"past_members": ever}, jeweller.id)
    await db.commit()
    return {"ok": True}


@api.get("/jeweller/v3/scheme-enrollments")
async def jp_scheme_members(scheme_id: str = "", status: str = "", jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    q = select(SchemeEnrollment, Customer).join(Customer, Customer.id == SchemeEnrollment.customer_id).where(SchemeEnrollment.jeweller_id == jeweller.id)
    if scheme_id:
        q = q.where(SchemeEnrollment.scheme_id == scheme_id)
    if status:
        q = q.where(SchemeEnrollment.status == status)
    rows = (await db.execute(q.order_by(desc(SchemeEnrollment.created_at)).limit(1000))).all()
    return {"enrollments": [enrollment_dict(e, c) for e, c in rows]}


class SchemeCashBody(BaseModel):
    method: str = Field(default="cash", pattern="^(cash|upi_in_store|card_in_store|bank_transfer)$")
    reference: str = Field(default="", max_length=120)
    note: str = Field(default="", max_length=200)


@api.post("/jeweller/v3/scheme-enrollments/{eid}/payments")
async def jp_scheme_record_payment(eid: str, body: SchemeCashBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    """Instalment paid at the shop counter."""
    e = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == eid, SchemeEnrollment.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not e or e.status != "active":
        raise HTTPException(404, "Active enrolment not found")
    sp = SchemePayment(id=str(uuid.uuid4()), enrollment_id=e.id, jeweller_id=e.jeweller_id, customer_id=e.customer_id,
                       installment_no=(e.paid_count or 0) + 1, amount=e.installment, method=body.method)
    db.add(sp)
    await db.flush()
    await audit(db, "jeweller", jeweller, "scheme.payment", e.account_no, {"amount": e.installment, "method": body.method}, jeweller.id)
    await _mark_scheme_paid(db, sp, body.method, body.reference, body.note)
    return enrollment_dict(e)


class SchemeStatusBody(BaseModel):
    status: str = Field(pattern="^(redeemed|cancelled|active)$")


@api.put("/jeweller/v3/scheme-enrollments/{eid}/status")
async def jp_scheme_status(eid: str, body: SchemeStatusBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    e = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == eid, SchemeEnrollment.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not e:
        raise HTTPException(404, "Enrolment not found")
    e.status = body.status
    if body.status in ("cancelled", "redeemed"):
        await _mandate_cancel(e.jeweller_id, "se", e.id)
    await audit(db, "jeweller", jeweller, "scheme.status", e.account_no, {"status": body.status}, jeweller.id)
    await db.commit()
    return enrollment_dict(e)


@api.get("/jeweller/v3/scheme-enrollments/{eid}/payments")
async def jp_scheme_payments(eid: str, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(SchemePayment).where(SchemePayment.enrollment_id == eid, SchemePayment.jeweller_id == jeweller.id,
                                                         SchemePayment.status == "paid").order_by(SchemePayment.installment_no))).scalars().all()
    return {"payments": [{"no": p.installment_no, "amount": r2(p.amount), "method": p.method, "reference": p.reference,
                          "paid_at": p.paid_at.isoformat() if p.paid_at else ""} for p in rows]}


# ═══════════════════ UPI AutoPay (Razorpay recurring) for SIPs and Gold Schemes ═══════════════════
# The first instalment registers the customer's UPI AutoPay mandate through the shop's own Razorpay account
# (Razorpay order with a `token` + Checkout `recurring: 1`). Every later instalment is charged automatically on its
# date with POST /payments/create/recurring; metal is credited / the instalment is marked paid ONLY when Razorpay
# confirms the money (callback or webhook). Shops without Razorpay keep the old test mode (no real money).
# State per plan: app_settings "mandate:sip:<id>" / "mandate:se:<id>" = {customer, token, status, next_due, freq}.
APAY_FREQ = {"daily": "daily", "weekly": "weekly", "monthly": "monthly"}
APAY_DAYS = {"daily": 1, "weekly": 7, "monthly": 30}


def _paise(x: float) -> int:
    return int(round(float(x) * 100))


async def _rzp_customer(cfg: dict, c: Customer) -> str:
    key = f"rzpcust:{c.jeweller_id}:{c.id}"
    cid = await _setting(key)
    if cid:
        return cid
    r = await _rzp_call(cfg, "POST", "/customers", {"name": (_profile_name(c) or "Customer")[:50], "contact": "+91" + re.sub(r"\D", "", c.phone or "")[-10:],
                                                    "email": c.email or f"{(c.wallet_id or c.id[:8]).lower()}@customers.vaultragold.com", "fail_existing": "0"})
    await _setting(key, r["id"])
    return r["id"]


async def _mandate_get(kind: str, oid: str) -> dict:
    return await _json_setting(f"mandate:{kind}:{oid}")


async def _mandate_put(kind: str, oid: str, rec: dict):
    await _setting(f"mandate:{kind}:{oid}", json.dumps(rec))


# UPI AutoPay token states at Razorpay (API field: recurring_details.status). Only "confirmed" can be debited.
# "cancellation_initiated" is NOT final: NPCI has only been asked. The mandate is gone once the status is "cancelled"
# (also sent as the token.cancelled webhook), and a SIP is shown to the customer as cancelled only after that.
MANDATE_DEAD = ("cancelled", "rejected", "expired", "deleted")
MANDATE_BLOCKED = MANDATE_DEAD + ("cancellation_initiated", "paused")
MANDATE_CANCEL_GAP = 75  # seconds: Razorpay refuses a second cancel of one token within 60 s (concurrent_request_in_progress)
MANDATE_CANCEL_RESEND = 1800  # still "cancellation_initiated" after 30 minutes: send the cancel to NPCI again
MANDATE_CANCEL_ESCALATE = 86400  # not confirmed after a day: ask the customer to cancel in the UPI app and alert the shop
MANDATE_RETRY_BACKOFF = (60, 120, 300, 600, 1800, 3600)  # background re-check gaps (seconds) by attempt number
MSG_CANCEL_SENT = ("Cancellation is sent to your bank. This SIP shows as cancelled as soon as the bank / UPI app confirms that "
                   "AutoPay is revoked. No further debits will be made.")
MSG_CANCEL_RETRY = ("We could not get the AutoPay cancellation confirmed by your bank yet. We keep retrying automatically and no "
                    "further debits will be made. You can also cancel it yourself in your UPI app under AutoPay / Mandates.")


class MandateNotUsable(HTTPException):
    """The mandate cannot be debited (cancelled / paused in the customer's UPI app, expired...)."""

    def __init__(self, mandate_status: str):
        super().__init__(400, f"UPI AutoPay mandate is {mandate_status} — cannot debit")
        self.mandate_status = mandate_status


def _token_status(tok) -> str:
    """Mandate state of a Razorpay token: recurring_details.status (API), recurring_status (webhook / order payloads)."""
    if not isinstance(tok, dict):
        return ""
    rd = tok.get("recurring_details")
    st = (rd.get("status") if isinstance(rd, dict) else "") or tok.get("recurring_status") or tok.get("status") or ""
    return str(st).lower()


def _secs_since(iso) -> float:
    try:
        return (now_utc() - datetime.fromisoformat(iso)).total_seconds()
    except (TypeError, ValueError):
        return float("inf")


def _cancel_retry_due(m: dict) -> bool:
    gaps = MANDATE_RETRY_BACKOFF
    return _secs_since(m.get("cancel_checked_at")) >= gaps[min(int(m.get("cancel_attempts") or 0), len(gaps) - 1)]


def _sip_close(db, sip, title: str, message: str):
    """The mandate is confirmed gone: only now does the SIP become "cancelled" (and leave the customer's SIP list)."""
    sip.status, sip.last_status, sip.last_error = "cancelled", "cancelled", ""
    db.add(Notification(id=str(uuid.uuid4()), customer_id=sip.customer_id, type="sip", title=title, message=message))


async def _mandate_cancel(jid: str, kind: str, oid: str) -> dict:
    """Revoke a UPI AutoPay mandate at Razorpay/NPCI and report whether it is REALLY gone.
    Razorpay: PUT /customers/:id/tokens/:id/cancel answers "cancellation_initiated" (DELETE only hides the token and does
    not cancel the mandate). It is revoked once the token status is "cancelled" (GET here, or the token.cancelled webhook).
    Until then 'revoked' is False and the caller keeps the SIP in "cancelling" with every debit blocked.
    Safe to call again and again: it only re-sends the cancel when Razorpay allows it.
    Returns {'ok': bool, 'revoked': bool, 'status': str, 'message': str}."""
    m = await _mandate_get(kind, oid)
    if not m:
        return {"ok": True, "revoked": True, "status": "none", "message": "No active mandate found."}
    if m.get("status") == "cancelled" and m.get("rzp_status") != "cancellation_initiated":
        return {"ok": True, "revoked": True, "status": m.get("rzp_status") or "cancelled", "message": "Mandate already revoked."}
    cfg = await _pay_cfg(jid)
    if not cfg or not m.get("customer"):
        m["status"] = "cancelled"
        m["rzp_status"] = "test"
        await _mandate_put(kind, oid, m)
        return {"ok": True, "revoked": True, "status": "cancelled", "message": "AutoPay mandate stopped."}
    token_id = m.get("token") or ""
    if not token_id:
        # Mandate setup was never completed/confirmed at Razorpay
        m["status"] = "cancelled"
        m["rzp_status"] = "no_token"
        await _mandate_put(kind, oid, m)
        return {"ok": True, "revoked": True, "status": "cancelled", "message": "Mandate was not active; SIP cancelled."}
    path = f"/customers/{m['customer']}/tokens/{token_id}"

    async def live() -> str:
        """Current mandate state at Razorpay; "" when it could not be asked right now."""
        try:
            return _token_status(await _rzp_call(cfg, "GET", path)) or "unknown"
        except HTTPException as e:
            low = str(e.detail or "").lower()
            return "deleted" if ("not found" in low or "does not exist" in low) else ""

    async def revoked(st: str) -> dict:
        m["status"], m["rzp_status"], m["cancelled_at"] = "cancelled", st, now_iso()
        m.pop("cancel_error", None)
        await _mandate_put(kind, oid, m)
        return {"ok": True, "revoked": True, "status": st, "message": "UPI AutoPay mandate cancellation confirmed with Razorpay/NPCI."}

    st = await live()
    if st in MANDATE_DEAD:
        return await revoked(st)
    err = ""
    since = _secs_since(m.get("cancel_requested_at"))
    if since >= MANDATE_CANCEL_GAP and (st != "cancellation_initiated" or since >= MANDATE_CANCEL_RESEND):
        try:
            r = await _rzp_call(cfg, "PUT", path + "/cancel")
            m["cancel_requested_at"] = now_iso()
            m["cancel_requests"] = int(m.get("cancel_requests") or 0) + 1
            st = str((r or {}).get("status") or "").lower() or "cancellation_initiated"
        except HTTPException as e:
            err = str(e.detail or "")
            logger.warning(f"Mandate cancel request failed for {kind}:{oid}: {err[:200]}")
        again = await live()  # some banks answer at once: an instant revoke is shown right away
        st = again or st
        if st in MANDATE_DEAD:
            return await revoked(st)
    m["status"] = "cancelling"
    m["rzp_status"] = st or m.get("rzp_status", "")
    m.setdefault("cancel_started_at", now_iso())
    m["cancel_checked_at"] = now_iso()
    m["cancel_attempts"] = int(m.get("cancel_attempts") or 0) + 1
    if st == "cancellation_initiated":
        m.pop("cancel_error", None)
    else:
        m["cancel_error"] = (err or f"Mandate status is still '{st or 'unknown'}' at Razorpay")[:200]
    await _mandate_put(kind, oid, m)
    return {"ok": False, "revoked": False, "status": "cancelling", "rzp_status": st,
            "message": MSG_CANCEL_SENT if st == "cancellation_initiated" else MSG_CANCEL_RETRY}


async def _mandate_escalate(db, kind: str, oid: str, customer_id: str, jid: str):
    """Once, when NPCI has still not confirmed a cancellation after a day: the customer is told how to cancel it in the
    UPI app (always possible there) and the shop gets a note, so nobody is left waiting on a stuck bank."""
    m = await _mandate_get(kind, oid)
    if not m or m.get("escalated") or _secs_since(m.get("cancel_started_at")) < MANDATE_CANCEL_ESCALATE:
        return
    m["escalated"] = now_iso()
    await _mandate_put(kind, oid, m)
    what = "SIP" if kind == "sip" else "scheme"
    db.add(Notification(id=str(uuid.uuid4()), customer_id=customer_id, type="sip" if kind == "sip" else "scheme",
                        title="Please cancel AutoPay in your UPI app",
                        message=f"Your bank has not yet confirmed the AutoPay cancellation for your {what}. We have stopped all debits "
                                "from our side. To close it fully, open your UPI app (GPay / PhonePe / Paytm) → AutoPay / Mandates "
                                "→ select this mandate → Cancel."))
    await _shop_alert(db, jid, "AutoPay cancellation pending for over 24 hours",
                      f"A customer's {what} AutoPay cancellation (mandate {m.get('token', '')}) is still not confirmed by the bank. "
                      "Debits are blocked. You can also cancel this token in Razorpay Dashboard → Customers → Tokens.")


async def _sip_mandate_lost(db, sip, m: dict, st: str):
    """A debit was refused because the mandate is no longer usable (the token webhook was missed): bring the SIP in line."""
    if st in MANDATE_DEAD:
        m["status"], m["rzp_status"], m["cancelled_at"] = "cancelled", st, now_iso()
        await _mandate_put("sip", sip.id, m)
        _sip_close(db, sip, "SIP stopped: AutoPay is no longer active",
                   "Your UPI AutoPay mandate was cancelled or has expired, so this SIP has been stopped. Your saved metal "
                   "remains safe in your vault. You can start a new SIP any time.")
    elif st == "paused":
        m["status"], m["rzp_status"] = "paused", st
        await _mandate_put("sip", sip.id, m)
        sip.status, sip.last_status, sip.last_error = "paused", "waiting", "AutoPay is paused in your UPI app"
        db.add(Notification(id=str(uuid.uuid4()), customer_id=sip.customer_id, type="sip", title="SIP paused: AutoPay is paused",
                            message="Your UPI AutoPay mandate is paused in your UPI app, so your SIP is paused too. "
                                    "Resume AutoPay in the UPI app, then resume the SIP here."))
    else:  # cancellation_initiated: a cancel is already on its way to the bank
        m["status"], m["rzp_status"] = "cancelling", st
        m.setdefault("cancel_started_at", now_iso())
        await _mandate_put("sip", sip.id, m)
        sip.status, sip.last_status, sip.last_error = "cancelling", "cancelling", MSG_CANCEL_SENT


async def _handle_token_webhook(db: AsyncSession, jid: str, event_name: str, tok_ent: dict):
    """Sync UPI AutoPay token lifecycle events (token.cancelled / token.paused / token.confirmed) from Razorpay/UPI apps."""
    tok_id = tok_ent.get("id") or ""
    if not tok_id:
        return
    rows = (await db.execute(text("SELECT key, value FROM app_settings WHERE key LIKE 'mandate:%'"))).all()
    for key, raw in rows:
        try:
            m = json.loads(raw or "{}")
        except ValueError:
            continue
        if m.get("token") != tok_id or (m.get("jid") and m.get("jid") != jid):
            continue
        parts = key.split(":", 2)
        if len(parts) != 3:
            continue
        _, kind, oid = parts
        if event_name in ("token.cancelled", "token.rejected"):
            asked = m.get("status") == "cancelling"  # the customer cancelled in our app and NPCI has now confirmed it
            m["status"] = "cancelled"
            m["rzp_status"] = event_name.split(".", 1)[1]
            m["cancelled_at"] = now_iso()
            m.pop("cancel_error", None)
            await _mandate_put(kind, oid, m)
            if kind == "sip":
                sip = (await db.execute(select(SIP).where(SIP.id == oid).with_for_update())).scalar_one_or_none()
                if sip and sip.status != "cancelled":
                    if asked or sip.status == "cancelling":
                        _sip_close(db, sip, "SIP cancelled",
                                   "Your bank has confirmed that the UPI AutoPay mandate is revoked. Your SIP is cancelled and no "
                                   "further debits will be made. Your saved metal remains safe in your vault.")
                    else:
                        _sip_close(db, sip, "SIP AutoPay Cancelled",
                                   "Your UPI AutoPay mandate was cancelled and your SIP has been stopped. Your saved metal remains safe in your vault.")
                await db.commit()
            elif kind == "se":
                en = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == oid))).scalar_one_or_none()
                if en and en.status == "active":
                    db.add(Notification(id=str(uuid.uuid4()), customer_id=en.customer_id, type="scheme",
                                        title="Scheme AutoPay Revoked",
                                        message="Your UPI AutoPay mandate was cancelled. You can still pay future instalments manually in the app."))
                    await db.commit()
        elif event_name == "token.paused":
            if m.get("status") in ("cancelled", "cancelling"):
                continue  # a cancel is in progress / done: a late pause event must not undo it
            m["status"] = "paused"
            m["rzp_status"] = "paused"
            await _mandate_put(kind, oid, m)
            if kind == "sip":
                sip = (await db.execute(select(SIP).where(SIP.id == oid))).scalar_one_or_none()
                if sip and sip.status == "active":
                    sip.status = "paused"
                    sip.last_error = "AutoPay is paused in your UPI app"
                    db.add(Notification(id=str(uuid.uuid4()), customer_id=sip.customer_id, type="sip", title="SIP paused: AutoPay is paused",
                                        message="You paused the UPI AutoPay mandate in your UPI app, so your SIP is paused too. "
                                                "Resume AutoPay in the UPI app, then resume the SIP here."))
                    await db.commit()
        elif event_name == "token.confirmed":
            if m.get("status") not in ("cancelled", "cancelling"):
                m["status"] = "active"
                m["rzp_status"] = "confirmed"
                await _mandate_put(kind, oid, m)


async def _retry_cancelling_sips():
    """Background follow-up of every cancellation the bank has not confirmed yet (SIPs and Gold Scheme mandates), with
    growing gaps between checks. The token.cancelled webhook normally closes them first; this covers a missed webhook."""
    async with AsyncSessionLocal() as db:
        sids = (await db.execute(select(SIP.id).where(SIP.status == "cancelling").limit(200))).scalars().all()
        se_rows = (await db.execute(text("SELECT key, value FROM app_settings WHERE key LIKE :k AND value LIKE :v LIMIT 200"),
                                    {"k": "mandate:se:%", "v": '%"cancelling"%'})).all()
    for sid in sids:
        try:
            if not _cancel_retry_due(await _mandate_get("sip", sid)):
                continue
            async with AsyncSessionLocal() as db:
                sip = (await db.execute(select(SIP).where(SIP.id == sid, SIP.status == "cancelling")
                                        .with_for_update(skip_locked=True))).scalar_one_or_none()
                if not sip:
                    continue
                res = await _mandate_cancel(sip.jeweller_id, "sip", sip.id)
                if res.get("revoked"):
                    _sip_close(db, sip, "SIP cancelled",
                               "Your bank has confirmed that the UPI AutoPay mandate is revoked. Your SIP is cancelled and no "
                               "further debits will be made. Your saved metal remains safe in your vault.")
                else:
                    sip.last_error = (res.get("message") or "")[:200]
                    await _mandate_escalate(db, "sip", sip.id, sip.customer_id, sip.jeweller_id)
                await db.commit()
        except Exception as e:
            logger.warning(f"SIP cancel follow-up failed for {sid}: {type(e).__name__}: {str(e)[:200]}")
    for key, raw in se_rows:
        try:
            m = json.loads(raw or "{}")
            oid = key.split(":", 2)[2]
            if m.get("status") != "cancelling" or not m.get("jid") or not _cancel_retry_due(m):
                continue
            res = await _mandate_cancel(m["jid"], "se", oid)
            if not res.get("revoked"):
                async with AsyncSessionLocal() as db:
                    en = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == oid))).scalar_one_or_none()
                    if en:
                        await _mandate_escalate(db, "se", oid, en.customer_id, m["jid"])
                        await db.commit()
        except Exception as e:
            logger.warning(f"Scheme mandate cancel follow-up failed for {key}: {type(e).__name__}: {str(e)[:200]}")


# Since UPI Collect was withdrawn (NPCI, 28 Feb 2026) the only UPI flow on a phone is "intent": Checkout hands the
# payment to GPay / PhonePe / Paytm. Inside an app's WebView Razorpay offers that only when told the WebView can open
# those apps (webview_intent) - without it UPI is hidden and a UPI-only AutoPay order has no method left to show.
# Set only inside a WebView (Android "; wv)", or iOS without "Safari/"), so a normal browser keeps its own flow.
_WV_INTENT = ("var _ua=navigator.userAgent||'';if(/; wv\\)/.test(_ua)||(/iPhone|iPad|iPod/.test(_ua)&&!/Safari\\//.test(_ua)))"
              "{o.webview_intent=true;}")


def _apay_sig(ref: str) -> str:
    return _order_sig("apay:" + ref)


async def _start_mandate(request: Request, cfg: dict, c: Customer, ref: str, amount: float, max_amount: float, freq: str, notes: dict) -> str:
    """Razorpay order that both charges the first instalment and registers UPI AutoPay. Returns the checkout URL."""
    cust = await _rzp_customer(cfg, c)
    order = await _rzp_call(cfg, "POST", "/orders", {
        "amount": _paise(amount), "currency": "INR", "customer_id": cust, "method": "upi", "payment_capture": 1,
        "receipt": ref[:40], "notes": notes,
        "token": {"max_amount": _paise(max_amount), "expire_at": int((now_utc() + timedelta(days=3650)).timestamp()),
                  "frequency": APAY_FREQ.get(freq, "as_presented")}})
    await _setting(f"apay:{ref}", json.dumps({"order": order["id"], "customer": cust, "jid": c.jeweller_id, "amount": amount, "freq": freq}))
    await _setting(f"rzp_map:{order['id']}", f"apay:{ref}")
    return f"{_public_base(request)}/api/payments/autopay/{ref}?sig={_apay_sig(ref)}"


@api.get("/payments/autopay/{ref}", response_class=HTMLResponse)
async def autopay_checkout_page(ref: str, request: Request, sig: str = "", db: AsyncSession = Depends(get_db)):
    if not hmac.compare_digest(sig, _apay_sig(ref)):
        raise HTTPException(403, "Invalid payment link")
    rec = await _json_setting(f"apay:{ref}")
    cfg = await _pay_cfg(rec.get("jid", "")) if rec else None
    if not rec or not cfg:
        return _pay_page("Unavailable", "<h2>Payment unavailable</h2><p>The store's payment gateway is not active right now.</p>")
    if rec.get("done"):
        return _pay_page("Done", "<h2>AutoPay is set up ✓</h2><p>You can close this screen.</p>")
    j = (await db.execute(select(Jeweller).where(Jeweller.id == rec["jid"]))).scalar_one()
    base = _public_base(request)
    what = "Gold Scheme instalment" if ref.startswith("sp:") else "SIP instalment"
    opts = {"key": cfg["key_id"], "order_id": rec["order"], "customer_id": rec["customer"], "recurring": "1",
            "name": j.app_name or j.business_name, "description": f"{what} + UPI AutoPay",
            "callback_url": f"{base}/api/payments/autopay/{ref}/callback?sig={sig}", "redirect": True, "theme": {"color": "#B8860B"}}
    cancel = f"{base}/api/payments/result?status=cancelled"
    return _pay_page("Set up AutoPay", f"""<h2>{html_escape(j.app_name or j.business_name)}</h2><p>{html_escape(what)}</p>
<div class="amt">₹{float(rec['amount']):,.2f}</div><p>Pay now and approve UPI AutoPay in your UPI app.<br>Next instalments are debited automatically ({html_escape(rec.get('freq', 'monthly'))}). Cancel anytime in the app.</p>
<button id="pay">Pay &amp; set up AutoPay</button><script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>var o={json.dumps(opts)};o.modal={{ondismiss:function(){{location.href={json.dumps(cancel)};}}}};
{_WV_INTENT}var rz=new Razorpay(o);document.getElementById('pay').onclick=function(){{rz.open();}};setTimeout(function(){{rz.open();}},300);</script>""")


async def _claim_once(db, key: str, value: str = "1") -> bool:
    """True only for the FIRST caller of this key. It is written in the caller's own transaction, so the claim and the
    credit are saved together (or not at all); a second request arriving at the same moment waits, then gets False."""
    r = await db.execute(text("INSERT INTO app_settings(key, value) VALUES (:k, :v) ON CONFLICT (key) DO NOTHING RETURNING key"), {"k": key, "v": value})
    return r.first() is not None


async def _confirm_autopay(db, ref: str, payment_id: str) -> bool:
    """First instalment paid + mandate approved: store the token, then credit the SIP / mark the scheme instalment paid."""
    rec = await _json_setting(f"apay:{ref}")
    if not rec:
        return False
    if rec.get("done"):
        return True
    cfg = await _pay_cfg(rec["jid"])
    if not cfg:
        return False
    pay = await _rzp_call(cfg, "GET", f"/payments/{payment_id}")
    if pay.get("order_id") != rec["order"] or int(pay.get("amount", 0)) != _paise(rec["amount"]) or (pay.get("currency") or "INR") != "INR":
        return False
    if pay.get("status") == "authorized":
        pay = await _rzp_call(cfg, "POST", f"/payments/{payment_id}/capture", {"amount": _paise(rec["amount"]), "currency": "INR"})
    if pay.get("status") != "captured":
        return False
    if not await _claim_once(db, f"paid:{payment_id}", ref):
        return True  # already credited by the other confirmation (callback / webhook)
    token = pay.get("token_id") or ""
    freq = rec.get("freq", "monthly")
    nxt = (now_utc() + timedelta(days=APAY_DAYS.get(freq, 30))).isoformat()
    if ref.startswith("sp:"):
        sp = (await db.execute(select(SchemePayment).where(SchemePayment.id == ref[3:]))).scalar_one_or_none()
        if not sp:
            return False
        await _mandate_put("se", sp.enrollment_id, {"customer": rec["customer"], "token": token, "status": "active" if token else "missing",
                                                     "next_due": nxt, "freq": "monthly", "jid": rec["jid"]})
        await _mark_scheme_paid(db, sp, pay.get("method") or "upi_autopay", payment_id)
    elif ref.startswith("sipm:"):
        sip = (await db.execute(select(SIP).where(SIP.id == ref[5:]))).scalar_one_or_none()
        if not sip:
            return False
        customer = (await db.execute(select(Customer).where(Customer.id == sip.customer_id))).scalar_one()
        await _mandate_put("sip", sip.id, {"customer": rec["customer"], "token": token, "status": "active" if token else "missing", "jid": rec["jid"]})
        late = sip.status in ("cancelled", "cancelling")  # paid after the customer cancelled the unfinished setup
        if sip.status == "pending":
            sip.status = "active"
        sip.mandate_ref = (token or payment_id)[:40]
        _, metal, grams = await _sip_debit(db, sip, customer, method="upi_autopay", payment_ref=payment_id)
        if late:  # the money is credited as metal above; the mandate that came with it is revoked by the cancel follow-up
            sip.status, sip.last_status, sip.last_error = "cancelling", "cancelling", MSG_CANCEL_SENT
        await db.commit()
        mt5_cover(metal, grams)
    rec["done"] = True
    await _setting(f"apay:{ref}", json.dumps(rec))
    return True


@api.post("/payments/autopay/{ref}/callback")
async def autopay_callback(ref: str, request: Request, sig: str = "", db: AsyncSession = Depends(get_db)):
    base = _public_base(request)
    fail = Response(status_code=303, headers={"Location": f"{base}/api/payments/result?status=failed"})
    if not hmac.compare_digest(sig, _apay_sig(ref)):
        return fail
    form = await request.form()
    pid, roid, rsig = form.get("razorpay_payment_id", ""), form.get("razorpay_order_id", ""), form.get("razorpay_signature", "")
    rec = await _json_setting(f"apay:{ref}")
    cfg = await _pay_cfg(rec.get("jid", "")) if rec else None
    if not (rec and cfg and pid and roid and rsig) or roid != rec.get("order"):
        return fail
    expected = hmac.new(cfg["key_secret"].encode(), f"{roid}|{pid}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, rsig):
        return fail
    try:
        ok = await _confirm_autopay(db, ref, pid)
    except HTTPException:
        ok = False
    return Response(status_code=303, headers={"Location": f"{base}/api/payments/result?status={'success' if ok else 'pending'}"})


async def _recurring_charge(cfg: dict, c: Customer, m: dict, amount: float, receipt: str, notes: dict, map_to: str):
    """Charge one instalment on an approved mandate. Verifies live Razorpay token status first so cancelled mandates never debit."""
    if m.get("customer") and m.get("token"):
        try:
            tok = await _rzp_call(cfg, "GET", f"/customers/{m['customer']}/tokens/{m['token']}")
            rzp_st = _token_status(tok)
            if rzp_st in MANDATE_BLOCKED:
                raise MandateNotUsable(rzp_st)
        except HTTPException as e:
            if e.status_code == 400:
                raise
    order = await _rzp_call(cfg, "POST", "/orders", {"amount": _paise(amount), "currency": "INR", "payment_capture": 1, "receipt": receipt[:40], "notes": notes})
    await _setting(f"rzp_map:{order['id']}", map_to)
    await _rzp_call(cfg, "POST", "/payments/create/recurring", {
        "email": c.email or f"{(c.wallet_id or c.id[:8]).lower()}@customers.vaultragold.com", "contact": "+91" + re.sub(r"\D", "", c.phone or "")[-10:],
        "amount": _paise(amount), "currency": "INR", "order_id": order["id"], "customer_id": m["customer"], "token": m["token"],
        "recurring": "1", "description": notes.get("what", "Instalment"), "notes": notes})
    return order["id"]


async def _confirm_sip_recurring(db, map_val: str, payment_id: str, order_id: str) -> bool:
    """map_val = sipr:<sip_id>. Credit metal for an auto-debited SIP instalment once Razorpay captured the money."""
    if await _setting(f"sippaid:{order_id}"):
        return True
    sip = (await db.execute(select(SIP).where(SIP.id == map_val.split(":", 1)[1]))).scalar_one_or_none()
    if not sip:
        return False
    cfg = await _pay_cfg(sip.jeweller_id)
    pay = await _rzp_call(cfg, "GET", f"/payments/{payment_id}") if cfg else {}
    if pay.get("order_id") != order_id or pay.get("status") != "captured" or (pay.get("currency") or "INR") != "INR":
        return False
    if not await _claim_once(db, f"sippaid:{order_id}", payment_id):
        return True  # the other webhook for the same payment got here first
    customer = (await db.execute(select(Customer).where(Customer.id == sip.customer_id))).scalar_one()
    sip_amount = sip.amount
    sip.amount = int(pay.get("amount", 0)) / 100 or sip_amount  # credit exactly what was collected
    _, metal, grams = await _sip_debit(db, sip, customer, advance=False, method="upi_autopay", payment_ref=payment_id)
    sip.amount = sip_amount
    await db.execute(text("UPDATE app_settings SET value = '{}' WHERE key = :k"), {"k": f"sipretry:{sip.id}"})  # paid: failure count starts again
    await db.commit()
    mt5_cover(metal, grams)
    return True


async def _autopay_due_schemes():
    """Charge Gold Scheme instalments whose date has come, on approved mandates."""
    async with AsyncSessionLocal() as db:
        keys = (await db.execute(text("SELECT key, value FROM app_settings WHERE key LIKE 'mandate:se:%'"))).all()
    for key, raw in keys:
        try:
            m = json.loads(raw or "{}")
        except ValueError:
            continue
        if m.get("status") != "active" or not m.get("token") or not m.get("next_due") or m["next_due"] > now_utc().isoformat():
            continue
        eid = key.split(":", 2)[2]
        try:
            async with AsyncSessionLocal() as db:
                e = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == eid))).scalar_one_or_none()
                if not e or e.status != "active" or (e.paid_count or 0) >= e.months:
                    m["status"] = "completed" if e and e.status == "matured" else m.get("status")
                    if not e or e.status != "active":
                        m["status"] = "stopped"
                    await _mandate_put("se", eid, m)
                    continue
                cfg = await _pay_cfg(e.jeweller_id)
                if not cfg:
                    continue
                c = (await db.execute(select(Customer).where(Customer.id == e.customer_id))).scalar_one()
                sp = SchemePayment(id=str(uuid.uuid4()), enrollment_id=e.id, jeweller_id=e.jeweller_id, customer_id=e.customer_id,
                                   installment_no=(e.paid_count or 0) + 1, amount=e.installment, method="upi_autopay")
                db.add(sp)
                await db.commit()
                m["next_due"] = (now_utc() + timedelta(days=30)).isoformat()  # never charge twice for the same month
                await _mandate_put("se", eid, m)
                await _setting(f"rzp_order:sp:{sp.id}", "pending")
                oid = await _recurring_charge(cfg, c, m, e.installment, "sp" + sp.id, {"scheme_payment": sp.id, "what": f"{(e.snapshot or {}).get('name', 'Gold Scheme')} instalment"}, f"sp:{sp.id}")
                await _setting(f"rzp_order:sp:{sp.id}", oid)
        except Exception as ex:
            logger.warning(f"Scheme auto-debit failed for {eid}: {type(ex).__name__}: {str(ex)[:200]}")


@api.post("/me/schemes/{eid}/cancel")
async def scheme_cancel(eid: str, customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """Customer stops the plan: no more auto-debits. Instalments already paid are settled by the shop as per the scheme terms."""
    e = (await db.execute(select(SchemeEnrollment).where(SchemeEnrollment.id == eid, SchemeEnrollment.customer_id == customer.id))).scalar_one_or_none()
    if not e or e.status not in ("active", "matured"):
        raise HTTPException(404, "Active scheme not found")
    e.status = "cancelled"
    await _mandate_cancel(e.jeweller_id, "se", e.id)
    name = (e.snapshot or {}).get("name", "Gold Scheme")
    msg = f"{name} ({e.account_no}) is cancelled. AutoPay is stopped." + (
        f" You have paid ₹{e.paid_total:,.0f}; visit the store to use or settle it as per the scheme terms." if (e.paid_total or 0) > 0 else "")
    db.add(Notification(id=str(uuid.uuid4()), customer_id=customer.id, type="scheme", title="Scheme cancelled", message=msg))
    await db.commit()
    return enrollment_dict(e) | {"message": msg}


@api.get("/me/autopay")
async def my_autopay(customer: Customer = Depends(get_current_customer), db: AsyncSession = Depends(get_db)):
    """AutoPay status for the customer's SIPs and schemes (shown on their cards)."""
    sips = (await db.execute(select(SIP.id).where(SIP.customer_id == customer.id))).scalars().all()
    ens = (await db.execute(select(SchemeEnrollment.id).where(SchemeEnrollment.customer_id == customer.id))).scalars().all()
    out = {}
    for sid in sips:
        m = await _mandate_get("sip", sid)
        out[sid] = m.get("status", "") if m else ""
    for eid in ens:
        m = await _mandate_get("se", eid)
        out[eid] = (m.get("status", "") if m else "")
    return {"gateway": bool(await _pay_cfg(customer.jeweller_id)), "status": out}


# ── Product photos (up to 5) ──
class ProductImagesBody(BaseModel):
    images: List[str] = Field(default_factory=list, max_length=5)


@api.put("/jeweller/v3/products/{pid}/images")
async def jp_product_images(pid: str, body: ProductImagesBody, jeweller: Jeweller = Depends(get_current_jeweller), db: AsyncSession = Depends(get_db)):
    p = (await db.execute(select(Product).where(Product.id == pid, Product.jeweller_id == jeweller.id))).scalar_one_or_none()
    if not p:
        raise HTTPException(404, "Product not found")
    imgs = [u.strip() for u in body.images if u and u.strip()][:5]
    p.images, p.image_url = imgs, (imgs[0] if imgs else "")
    await audit(db, "jeweller", jeweller, "product.images", p.name, {"count": len(imgs)}, jeweller.id)
    await db.commit()
    return {"ok": True, "images": product_images(p)}


app.include_router(api)


class _WebAppRoute(Route):
    """Last route of all: a shop's web app address. Steps aside for /api, /ws and anything but GET, so those keep
    answering exactly as before on every address."""

    def matches(self, scope):
        path = scope.get("path", "")
        if scope["type"] != "http" or scope["method"] not in ("GET", "HEAD") or path == "/api" or path.startswith(("/api/", "/ws/")):
            return Match.NONE, {}
        return super().matches(scope)


app.router.routes.append(_WebAppRoute("/{path:path}", web_app_get, methods=["GET"]))
# Panels and apps sign in with a bearer token in a header, never a cookie, so browsers are told NOT to send cookies or
# other credentials across sites. Every shop's own domain keeps working without an allow-list to maintain.
app.add_middleware(CORSMiddleware, allow_credentials=False, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
