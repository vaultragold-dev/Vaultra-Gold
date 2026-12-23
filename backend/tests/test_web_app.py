# Unit tests for the web app every shop gets: automatic address, page per shop, platform split, file serving.
import asyncio
import json
import os
import re
import sys
from types import SimpleNamespace

import pytest

os.environ.setdefault("JWT_SECRET", "unit-test-jwt-secret-01234567890123456789")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://u:p@localhost:5432/vaultra_test")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import server  # noqa: E402
import web_app as wa  # noqa: E402

IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1"
ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36"
DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36"
CFG = {"tenantId": "j1", "appName": 'Shah & "Sons" </script><b>', "theme": {"splashBackground": "#112233"}, "assets": {}}


@pytest.fixture
def dist(tmp_path, monkeypatch):
    d = tmp_path / "webapp"
    (d / "_expo").mkdir(parents=True)
    (d / "index.html").write_text('<html><head><title>Vaultra</title><meta name="viewport" content="width=device-width" />'
                                  '<link rel="icon" href="/favicon.ico" /></head><body><div id="root"></div></body></html>', encoding="utf-8")
    (d / "_expo" / "app-1a2b.js").write_text("console.log(1);" * 200, encoding="utf-8")
    (tmp_path / "secret.env").write_text("X=1", encoding="utf-8")
    monkeypatch.setattr(wa, "DIST", d)
    return d


def test_root_domain(monkeypatch):
    monkeypatch.delenv("WEB_APP_DOMAIN", raising=False)
    assert wa.root_domain("https://master.vaultragold.com") == "vaultragold.com"
    assert wa.root_domain("https://vaultragold.com/") == "vaultragold.com"
    assert wa.root_domain("http://13.233.54.98:8001") == "" and wa.root_domain("http://localhost") == "" and wa.root_domain("") == ""
    monkeypatch.setenv("WEB_APP_DOMAIN", "Apps.Example.com.")
    assert wa.root_domain("https://master.vaultragold.com") == "apps.example.com"


def test_address_candidates_are_numbered_and_never_reserved():
    names = list(wa.address_candidates("MVZA Jewels", "x.com"))
    assert names[:2] == ["mvzajewels.x.com", "mvzajewels2.x.com"]
    assert next(wa.address_candidates("Master", "x.com")) == "master2.x.com"
    assert all(re.fullmatch(r"[a-z0-9-]{1,45}\.x\.com", n) for n in wa.address_candidates("श्री Ganesh  Jewellers & Sons Private Limited Ahmedabad Gujarat", "x.com"))


def test_platform_of():
    assert [wa.platform_of(u) for u in (IPHONE, ANDROID, DESKTOP, None)] == ["ios", "android", "desktop", "desktop"]


def test_index_page_is_the_shops_own_and_shop_text_cannot_break_out(dist):
    html = wa.index_html(CFG)
    assert "<title>Vaultra</title>" not in html and "&lt;/script&gt;&lt;b&gt;" in html
    assert "</script><b>" not in html  # neither in the title nor inside the data block
    data = re.search(r'<script type="application/json" id="vdg-tenant">(.*?)</script>', html, re.S).group(1)
    assert json.loads(data) == CFG
    assert "status-bar-style" not in html and "html.vdg-app{" in html  # iOS 26 blurs and shortens the app with that tag
    assert html.count('id="vdg-top"') == 1 and "<body><div" in html and "background-color:#112233" in html  # the bar against the blur
    assert "maximum-scale=1" in html and 'content="#112233"' in html and "/manifest.webmanifest" in html and 'href="/favicon.ico"' not in html
    bad = wa.index_html(CFG | {"theme": {"splashBackground": "red;}</style><script>"}})
    assert "red;}" not in bad.split('id="vdg-tenant"')[0]


def test_manifest_opens_the_app_not_the_landing_page():
    m = wa.manifest(CFG)
    assert m["start_url"] == "/?app=1" and m["display"] == "standalone" and {i["sizes"] for i in m["icons"]} == {"192x192", "512x512"}


def test_icon_is_filled_by_artwork_and_framed_for_a_plain_logo():
    import io
    from PIL import Image, ImageDraw
    def png(img):
        out = io.BytesIO(); img.save(out, "PNG"); return out.getvalue()
    def icon(logo, name):
        return Image.open(io.BytesIO(wa.icon({"tenantId": name, "appName": "X", "theme": {}, "assets": {"logoUrl": name}}, 180, png(logo))))
    art = Image.linear_gradient("L").resize((600, 600)).convert("RGB")
    got = icon(art, "art")
    assert got.size == (180, 180) and got.getpixel((90, 1))[0] < 12 and got.getpixel((90, 178))[0] > 240  # reaches both edges
    plain = Image.new("RGB", (600, 600), "white")
    ImageDraw.Draw(plain).rectangle((0, 250, 599, 350), fill="white")
    ImageDraw.Draw(plain).rectangle((40, 250, 560, 350), fill="black")
    got = icon(plain, "plain")
    assert got.getpixel((16, 90)) == (255, 255, 255) and got.getpixel((90, 90))[0] < 20  # keeps its breathing room


def test_icon_address_changes_with_the_logo(dist):
    a, b = CFG | {"assets": {"logoUrl": "/a.png"}}, CFG | {"assets": {"logoUrl": "/b.png"}}
    assert wa.icon_version(a) != wa.icon_version(b) and f"/app-icon-180.png?v={wa.icon_version(a)}" in wa.index_html(a)
    assert wa.manifest(a)["icons"][0]["src"].endswith(wa.icon_version(a))


def test_files_stay_inside_the_build(dist):
    assert wa.file_of("_expo/app-1a2b.js")
    for p in ("", "../secret.env", "_expo/../../secret.env", "..\\secret.env", "/etc/passwd", "C:/Windows/win.ini", "index.html", "_expo", "a\0b"):
        assert wa.file_of(p) is None, p


def test_files_are_compressed_and_cached(dist):
    import gzip
    f = wa.file_of("_expo/app-1a2b.js")
    body, h = wa.file_response(f, "gzip, br")
    assert h["Content-Encoding"] == "gzip" and gzip.decompress(body) == f.read_bytes() and "immutable" in h["Cache-Control"]
    body, h = wa.file_response(f, "")
    assert body == f.read_bytes() and "Content-Encoding" not in h and h["Content-Type"] == "application/javascript"


class _Rows:
    def __init__(self, rows): self.rows = rows
    def first(self): return self.rows[0] if self.rows else None
    def scalars(self): return self


class _Db:
    """Answers "is this address taken?" from a list, and counts commits."""
    def __init__(self, taken=()): self.taken, self.commits, self.rolled = set(taken), 0, 0
    async def execute(self, q):
        vals = set(map(str, q.compile().params.values()))
        return _Rows([("x",)] if vals & self.taken else [])
    async def commit(self): self.commits += 1
    async def rollback(self): self.rolled += 1
    async def refresh(self, j): self.refreshed = j


def _shop(**kw):
    return SimpleNamespace(**({"id": "j9", "business_name": "Shah Jewellers", "domain": "", "admin_domain": "", "status": "active"} | kw))


@pytest.fixture
def env(monkeypatch, dist):
    state = {"points": True, "setting": {}}
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://master.vaultragold.com")
    monkeypatch.delenv("WEB_APP_DOMAIN", raising=False)

    async def points(host): return state["points"]
    async def setting(key): return state["setting"]
    monkeypatch.setattr(server, "_points_here", points)
    monkeypatch.setattr(server, "_json_setting", setting)
    return state


def _ensure(db, j): return asyncio.run(server._ensure_web_address(db, j))


def test_new_shop_gets_an_address_and_a_taken_one_is_skipped(env):
    j, db = _shop(), _Db()
    assert _ensure(db, j) and j.domain == "shahjewellers.vaultragold.com" and db.commits == 1
    j2 = _shop(id="j10")
    assert _ensure(_Db({"shahjewellers.vaultragold.com"}), j2) and j2.domain == "shahjewellers2.vaultragold.com"


def test_address_is_left_alone_when_it_should_be(env):
    own = _shop(domain="app.shah.com")
    assert not _ensure(_Db(), own) and own.domain == "app.shah.com"
    env["points"] = False  # the DNS record is not there yet
    j = _shop()
    assert not _ensure(_Db(), j) and j.domain == ""
    env["points"], env["setting"] = True, {"enabled": False}
    assert not _ensure(_Db(), j) and j.domain == ""
    env["setting"] = {}
    off = _shop(status="suspended")
    assert not _ensure(_Db(), off) and off.domain == ""


def test_a_failure_never_reaches_shop_creation(env, monkeypatch):
    async def boom(host): raise OSError("dns down")
    monkeypatch.setattr(server, "_points_here", boom)
    db = _Db()
    j = _shop()
    assert _ensure(db, j) is False and db.rolled == 1 and db.refreshed is j


def test_landing_page_per_platform():
    j = SimpleNamespace(id="j1", business_name="MVZA Jewels", app_name="MVZA Jewels", logo_url="", primary_color="#D4AF37", background_color="#FBF8F1",
                        support_email="", phone="9876543210", support_phone="", city="Ahmedabad", state="Gujarat", address="", pincode="", bundle_id="in.mvzajewels.gold",
                        email="a@b.c", domain="app.mvzajewels.in", admin_domain="", theme_preset="", secondary_color="", accent_color="", app_status="live", splash_url="", tagline="")
    play = {"play_store_url": "https://play.google.com/store/apps/details?id=in.mvzajewels.gold"}
    web = "https://app.mvzajewels.in"
    android = server._render_customer_app_page(j, web, play, web, "android", "asha2026")
    assert "referrer=ref%3DASHA2026" in android and "?app=1" not in android
    assert "referrer=" not in server._render_customer_app_page(j, web, play, web, "android", '"><script>')
    j.app_status = "submitted"  # no Google Play app yet: Android customers may use the web app too
    assert f"{web}/?app=1" in server._render_customer_app_page(j, web, {}, web, "android")
    j.app_status = "live"
    assert f"{web}/?app=1" in server._render_customer_app_page(j, web, play, web, "desktop")
    with_ios = server._render_customer_app_page(j, web, play | {"app_store_url": "https://apps.apple.com/app/id1"}, web, "desktop")
    assert "?app=1" not in with_ios
    assert "?app=1" not in server._render_customer_app_page(j, web, play)  # web app off: page as it always was


def test_api_and_sockets_are_never_answered_by_the_web_app():
    from starlette.routing import Match
    r = next(x for x in server.app.router.routes if isinstance(x, server._WebAppRoute))
    assert server.app.router.routes[-1] is r
    hit = lambda path, method="GET": r.matches({"type": "http", "method": method, "path": path, "headers": []})[0]
    assert hit("/api/price") == hit("/api") == hit("/ws/rates") == hit("/kyc", "POST") == Match.NONE
    assert hit("/kyc") == hit("/_expo/static/a.js") == Match.FULL


def test_payment_pages_lead_back_to_the_web_app():
    page = server._pay_page("T", "<p>x</p>").body.decode()
    assert "vdg_web_pay" in page and "/?app=1" in page and "pay=" not in page.split("var res")[1].split("</script>")[0].replace("pay=JSON", "")


def test_qr_code_scales_with_its_box():
    pytest.importorskip("segno")
    assert "viewBox=" in wa.qr_svg("https://mvza.vaultragold.com")  # without it the panels cut the code off
