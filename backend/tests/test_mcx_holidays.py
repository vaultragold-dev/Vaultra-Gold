"""On an MCX holiday buying stays open at the last closing rate; on a trading day a frozen feed still pauses it.
Run: python -m pytest -c NUL tests/test_mcx_holidays.py -v
"""
import os
import sys
from datetime import date, datetime
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
os.environ.setdefault("JWT_SECRET", "unit-test-secret-0123456789abcdef")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import server  # noqa: E402
from fastapi import HTTPException  # noqa: E402


def ist(y, m, d, hh, mm=0):
    return datetime(y, m, d, hh, mm, tzinfo=server.MARKET_TZ)


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    saved = [(d, dict(d)) for d in (server.RATE_MOVE, server.RATE_FEED, server.PRICE, server.SILVER_PRICE)]
    monkeypatch.setitem(server.CONTROLS["global"], "freeze_guard", True)
    yield
    for d, old in saved:
        d.clear()
        d.update(old)


def frozen_at(now, last_move):
    server.RATE_MOVE.update(at=last_move)
    return server.rates_frozen(now)


def test_christmas_is_open_all_day_at_the_last_rate():
    close = ist(2026, 12, 24, 23, 55)
    for hh in (0, 9, 10, 15, 17, 20, 23):
        assert frozen_at(ist(2026, 12, 25, hh, 20), close) is False


def test_monday_after_christmas_pauses_again_when_the_feed_stands_still():
    close = ist(2026, 12, 24, 23, 55)
    assert frozen_at(ist(2026, 12, 28, 9, 1), close) is False   # first minutes of the session
    assert frozen_at(ist(2026, 12, 28, 9, 10), close) is True   # market open, no movement: feed problem
    assert frozen_at(ist(2026, 12, 24, 15), ist(2026, 12, 24, 14, 50)) is True


def test_morning_holiday_opens_at_five():
    close = ist(2027, 3, 9, 23, 30)
    assert frozen_at(ist(2027, 3, 10, 12), close) is False
    assert frozen_at(ist(2027, 3, 10, 17, 1), close) is False
    assert frozen_at(ist(2027, 3, 10, 17, 10), close) is True


def test_new_year_evening_is_shut():
    assert frozen_at(ist(2027, 1, 1, 12), ist(2027, 1, 1, 11, 50)) is True
    assert frozen_at(ist(2027, 1, 1, 19), ist(2027, 1, 1, 16, 59)) is False


def test_buying_reopens_by_itself_at_the_same_price(monkeypatch):
    """The state the live server was in on 25 Dec 2026: feed marked offline because nothing moved since the close."""
    now = ist(2026, 12, 25, 15)
    monkeypatch.setattr(server, "now_utc", lambda: now)
    server.PRICE.update(base=12538.4, real=True)
    server.SILVER_PRICE.update(base=150.14)
    server.RATE_MOVE.update(at=ist(2026, 12, 24, 23, 55), sig=(12538.4, 150.14), frozen=True)
    server.RATE_FEED.update(source="offline", error="frozen")
    with pytest.raises(HTTPException):
        server.require_live_rates()
    server._mark_live()  # next heartbeat of the rate script
    server.require_live_rates()
    p = server.price_payload(None)
    assert p["offline"] is False and p["base_rate"] == 12538.4


def test_feed_script_down_still_pauses_on_a_holiday():
    server.RATE_FEED.update(source="offline")
    server.RATE_MOVE.update(frozen=False)
    with pytest.raises(HTTPException):
        server.require_live_rates()


def test_list_is_well_formed():
    for day, kind in server.MCX_HOLIDAYS.items():
        assert date.fromisoformat(day).weekday() < 5, day  # weekends are closed anyway
        assert kind in ("full", "morning", "evening")
