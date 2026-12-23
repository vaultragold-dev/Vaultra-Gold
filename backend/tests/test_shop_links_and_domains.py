# Unit tests for per-shop Customer App links, showcase page, and custom domain validation.
import asyncio
import json
import os
import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

os.environ.setdefault("JWT_SECRET", "unit-test-jwt-secret-01234567890123456789")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://u:p@localhost:5432/vaultra_test")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import server  # noqa: E402


def _make_shop(**kw):
    defaults = dict(
        id="b5898211-ce3c-4cb1-82fa-10063c5c7c77",
        business_name="MVZA Jewels",
        app_name="MVZA Gold",
        owner_name="Meet Suthar",
        phone="9876543210",
        email="admin",
        support_email="support@mvzajewels.in",
        city="Ahmedabad",
        state="Gujarat",
        address="CG Road",
        pincode="380009",
        logo_url="",
        primary_color="#D4AF37",
        background_color="#FBF8F1",
        bundle_id="in.mvzajewels.gold",
        domain="",
        admin_domain="shop.mvzajewels.in",
        app_status="submitted",
        min_redemption_grams=1.0,
        gold_commission_per_g=0.0,
        gold22_commission_per_g=0.0,
        gold18_commission_per_g=0.0,
        silver_commission_per_g=0.0,
        status="active",
        created_at=None,
    )
    defaults.update(kw)
    return SimpleNamespace(**defaults)


def test_app_link_never_exposes_master_domain_as_customer_link():
    # Case 1: no customer web domain, submitted app -> uses shop's admin_domain + /api/app/{id}
    j = _make_shop()
    links = server._shop_app_links(j, "master.vaultragold.com", "https://master.vaultragold.com", {})
    assert links["app_link"] == f"https://shop.mvzajewels.in/api/app/{j.id}"
    assert links["admin_link"] == "https://shop.mvzajewels.in"
    assert links["app_link"] != "https://master.vaultragold.com"

    # Case 2: even with no admin_domain and no web domain, points to /api/app/{id}, never bare master root
    j2 = _make_shop(admin_domain="")
    links2 = server._shop_app_links(j2, "master.vaultragold.com", "https://master.vaultragold.com", {})
    assert links2["app_link"] == f"https://master.vaultragold.com/api/app/{j2.id}"
    assert links2["admin_link"] == "https://master.vaultragold.com/api/admin/jeweller"

    # Case 3: Play Store link takes priority when configured or live
    links3 = server._shop_app_links(j, "master.vaultragold.com", "", {"play_store_url": "https://play.google.com/store/apps/details?id=in.mvzajewels.gold"})
    assert links3["app_link"] == "https://play.google.com/store/apps/details?id=in.mvzajewels.gold"
    j_live = _make_shop(app_status="live")
    assert server._shop_app_links(j_live, "master.vaultragold.com")["app_link"] == "https://play.google.com/store/apps/details?id=in.mvzajewels.gold"

    # Case 4: Custom web domain takes priority over fallback showcase path
    j_web = _make_shop(domain="gold.mvzajewels.in")
    assert server._shop_app_links(j_web, "master.vaultragold.com")["app_link"] == "https://gold.mvzajewels.in"


def test_clean_store_url_validation():
    assert server._clean_store_url("") == ""
    assert server._clean_store_url("  https://play.google.com/store/apps/details?id=in.mvza.gold  ") == "https://play.google.com/store/apps/details?id=in.mvza.gold"
    with pytest.raises(HTTPException) as exc:
        server._clean_store_url("javascript:alert(1)")
    assert exc.value.status_code == 400
    with pytest.raises(HTTPException):
        server._clean_store_url("http://insecure.example.com")


def test_render_customer_app_page_hides_platform_name():
    j = _make_shop()
    html = server._render_customer_app_page(j, "https://shop.mvzajewels.in", {"play_store_url": "https://play.google.com/store/apps/details?id=in.mvzajewels.gold"})
    assert "MVZA Gold" in html
    assert "Get on Google Play" in html
    assert "in.mvzajewels.gold" in html
    assert "vaultra" not in html.lower()


def test_domain_entry_routes_admin_app_and_master(monkeypatch):
    shop = _make_shop(domain="gold.mvzajewels.in", admin_domain="shop.mvzajewels.in")

    class _Scalars:
        def __init__(self, row):
            self._row = row

        def first(self):
            return self._row

    class _Res:
        def __init__(self, row):
            self._row = row

        def scalars(self):
            return _Scalars(self._row)

    class _DB:
        async def execute(self, stmt):
            return _Res(shop)

    async def fake_json_setting(k):
        return {}

    monkeypatch.setattr(server, "_json_setting", fake_json_setting)

    def _req(host):
        return SimpleNamespace(headers={"host": host}, url=SimpleNamespace(scheme="https", netloc=host), query_params={})

    # Admin custom domain -> 302 Shop Panel
    r_adm = asyncio.run(server.domain_entry(_req("shop.mvzajewels.in"), _DB()))
    assert r_adm.status_code == 302 and r_adm.headers["location"] == "/api/admin/jeweller"

    # App custom domain -> 200 branded Customer App Showcase Page
    r_app = asyncio.run(server.domain_entry(_req("gold.mvzajewels.in"), _DB()))
    assert r_app.status_code == 200 and b"MVZA Gold" in r_app.body

    # Master domain fallback when no tenant matches
    class _EmptyDB:
        async def execute(self, stmt):
            return _Res(None)

    r_mst = asyncio.run(server.domain_entry(_req("master.vaultragold.com"), _EmptyDB()))
    assert r_mst.status_code == 302 and r_mst.headers["location"] == "/api/admin/master"
