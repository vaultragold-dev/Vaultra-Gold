"""The browser version of the customer app ("web app") that every shop gets.

One build (backend/webapp, made by scripts/build_web_app.py) serves all shops: the shop is known from the address the
customer opened, and its name, colours, logo and icons are written into the page here. iPhone customers add it to their
Home Screen until the shop's App Store app is out.
"""
import gzip
import hashlib
import io
import json
import mimetypes
import os
import re
from html import escape
from pathlib import Path

from PIL import Image

import white_label as wl

DIST = Path(__file__).parent / "webapp"
ICON_SIZES = (32, 180, 192, 512)
# Names under our own domain that are, or may become, something else than a shop's web app
RESERVED = {"master", "admin", "shop", "gold", "www", "api", "app", "mail", "smtp", "imap", "pop", "ftp", "ns1", "ns2", "web",
            "test", "demo", "staging", "dev", "cdn", "static", "support", "help", "blog", "status"}
_CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; "
        "font-src 'self' https: data:; connect-src 'self' https: wss: data: blob:; media-src 'self' https: data: blob:; "
        "frame-src 'self' https:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'")

for _ext, _mt in ((".js", "application/javascript"), (".ttf", "font/ttf"), (".json", "application/json"), (".woff2", "font/woff2")):
    mimetypes.add_type(_mt, _ext)


def ready() -> bool:
    return (DIST / "index.html").is_file()


# ── address ──
def root_domain(public_base: str) -> str:
    """Domain the automatic addresses live under: WEB_APP_DOMAIN in .env, else the platform's own (master.x.com -> x.com)."""
    own = (os.environ.get("WEB_APP_DOMAIN") or "").strip().lower().strip(".")
    if own:
        return own
    host = re.sub(r"^[a-z]+://", "", (public_base or "").strip().lower()).split("/")[0].split(":")[0]
    parts = host.split(".")
    if len(parts) < 2 or all(p.isdigit() for p in parts):
        return ""
    return ".".join(parts[1:]) if len(parts) > 2 else host


def address_candidates(business_name: str, root: str):
    """mvzajewels.<root>, mvzajewels2.<root>, ... (never a reserved name)."""
    slug = wl.slugify(business_name)[:40]
    for n in range(1, 60):
        name = slug if n == 1 else f"{slug}{n}"
        if name not in RESERVED:
            yield f"{name}.{root}"


# ── who is asking ──
def platform_of(user_agent: str) -> str:
    ua = user_agent or ""
    if re.search(r"iPhone|iPad|iPod", ua):
        return "ios"
    return "android" if "Android" in ua else "desktop"


# ── page ──
# No "status-bar-style" tag on purpose: with "black-translucent" iOS 26 blurs the top of the app and makes the page shorter
# than the screen by the height of the status bar. Without it the app starts below the status bar, which takes the page's
# own background colour (frontend/src/webApp.ts: setPageEdges). Icons added while the tag was there keep the old way until
# they are added again; for those the .vdg-app height below closes the gap at the bottom (elsewhere the inset is 0).
_CSS = ("html,body{background:BG;overscroll-behavior:none;-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}"
        "input,textarea{min-width:0}"  # a browser's text box refuses to get narrower than ~150px
        "body{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}"  # like an app: a long press selects nothing
        "input,textarea,[contenteditable]{-webkit-user-select:text;user-select:text}"
        # keeps iOS 26 from blurring the top of the installed app; src/webApp.ts swaps it for one in the app's colour
        "#vdg-top{position:fixed;top:0;left:0;right:0;height:12px;z-index:2147483647;pointer-events:none;background-color:BG;"
        "-webkit-background-clip:text;background-clip:text}"
        "html.vdg-app{touch-action:pan-x pan-y;height:min(100lvh,calc(100% + env(safe-area-inset-top)))}")


def index_html(cfg: dict) -> str:
    """dist/index.html with the shop's name, icons and config in place of the platform's."""
    html = (DIST / "index.html").read_text(encoding="utf-8")
    name = escape(cfg.get("appName") or "")
    theme = cfg.get("theme") or {}
    bg = theme.get("splashBackground") or theme.get("accentColor") or "#000000"
    bg = bg if re.fullmatch(r"#[0-9A-Fa-f]{6}", bg) else "#000000"
    html = re.sub(r"<title>.*?</title>", lambda _: f"<title>{name}</title>", html, count=1, flags=re.S)
    html = re.sub(r'<link rel="icon"[^>]*>', "", html)
    # maximum-scale=1: iPhones zoom the whole page when a small text box is tapped; pinch zoom still works with it
    html = re.sub(r'<meta name="viewport"[^>]*>', '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover" />', html, count=1)
    v = icon_version(cfg)
    # A data block, not a script: it is never executed, and "<" is escaped so no shop text can close it
    data = json.dumps(cfg, ensure_ascii=False).replace("<", "\\u003c")
    head = f"""<meta name="robots" content="noindex" />
<meta name="theme-color" content="{bg}" />
<meta name="mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-title" content="{name}" />
<meta name="format-detection" content="telephone=no" />
<link rel="manifest" href="/manifest.webmanifest" />
<link rel="icon" type="image/png" href="/app-icon-32.png?v={v}" />
<link rel="apple-touch-icon" href="/app-icon-180.png?v={v}" />
<style>{_CSS.replace("BG", bg)}</style>
<script type="application/json" id="vdg-tenant">{data}</script>
"""
    html = html.replace("</head>", head + "</head>", 1)
    return re.sub(r"<body[^>]*>", lambda m: m.group(0) + '<div id="vdg-top" aria-hidden="true"></div>', html, count=1)


def page_headers() -> dict:
    return {"Cache-Control": "no-cache", "Content-Security-Policy": _CSP, "X-Frame-Options": "SAMEORIGIN", "Vary": "User-Agent"}


def manifest(cfg: dict) -> dict:
    theme = cfg.get("theme") or {}
    bg = theme.get("splashBackground") or theme.get("accentColor") or "#000000"
    name = cfg.get("appName") or "App"
    return {"id": "/", "name": name, "short_name": name[:30], "start_url": "/?app=1", "scope": "/", "display": "standalone",
            "orientation": "portrait", "background_color": bg, "theme_color": bg,
            "icons": [{"src": f"/app-icon-{s}.png?v={icon_version(cfg)}", "sizes": f"{s}x{s}", "type": "image/png"} for s in (192, 512)]}


_ICONS: dict = {}


def _icon_key(cfg: dict) -> tuple:
    theme = cfg.get("theme") or {}
    return (cfg.get("tenantId"), cfg.get("appName"), (cfg.get("assets") or {}).get("logoUrl"),
            *(theme.get(k) or "#B8860B" for k in ("primaryColor", "secondaryColor", "accentColor", "backgroundColor")))


def icon_version(cfg: dict) -> str:
    """Goes into the icon's address, so a phone never adds an old picture it still has stored. "2" = how icons are drawn."""
    return hashlib.sha256(repr(("2", _icon_key(cfg))).encode()).hexdigest()[:10]


def _full_bleed(logo):
    """A square logo that brings its own artwork up to the edges (gradient, pattern) fills the icon: drawn smaller on one
    colour, as wl.make_icon does, it looks like a box inside the icon. None = the logo has a plain or no background."""
    if not 0.85 <= logo.width / logo.height <= 1.15 or wl._is_transparent(logo):
        return None
    side = min(logo.size)
    x, y = (logo.width - side) // 2, (logo.height - side) // 2
    sq = logo.convert("RGB").crop((x, y, x + side, y + side))
    t = sq.resize((32, 32), Image.Resampling.BOX)
    edge = [t.getpixel((a, b)) for i in range(32) for a, b in ((i, 0), (i, 31), (0, i), (31, i))]
    spread = max(max(c) - min(c) for c in zip(*edge))
    return sq.resize((1024, 1024), Image.Resampling.LANCZOS) if spread > 14 else None


def icon(cfg: dict, size: int, logo_bytes=None) -> bytes:
    """The shop's own app icon (the one its phone app has), as an opaque square PNG."""
    base = _icon_key(cfg)
    if (size, base) not in _ICONS:
        p = dict(zip(("primaryColor", "secondaryColor", "accentColor", "backgroundColor"), base[3:]))
        logo = None
        try:
            logo = Image.open(io.BytesIO(logo_bytes)) if logo_bytes else None
        except Exception:
            pass
        big = (_full_bleed(logo) if logo else None) or Image.open(io.BytesIO(wl.make_icon(cfg.get("appName") or "App", p, logo))).convert("RGB")
        if len(_ICONS) >= 80:
            _ICONS.clear()
        for s in ICON_SIZES:  # drawing the big icon is the slow part: keep every size of it
            out = io.BytesIO()
            big.resize((s, s), Image.Resampling.LANCZOS).save(out, "PNG", optimize=True)
            _ICONS[(s, base)] = out.getvalue()
    return _ICONS[(size, base)]


# ── files of the build ──
_GZ: dict = {}
_TEXT = {".js", ".css", ".json", ".ttf", ".svg", ".html", ".map"}


def file_of(path: str):
    """A file inside the build for this address, or None. Paths that try to leave the folder are refused."""
    if not path or "\\" in path or "\0" in path:
        return None
    try:
        f = (DIST / path).resolve()
        f.relative_to(DIST.resolve())
    except (ValueError, OSError):
        return None
    return f if f.is_file() and f.name not in ("index.html", "metadata.json") else None


def file_response(f: Path, accept_encoding: str):
    """(body, headers). Names carry a content hash, so browsers keep them; text files go out compressed (4.6 MB -> ~1.2 MB)."""
    st = f.stat()
    headers = {"Content-Type": mimetypes.guess_type(f.name)[0] or "application/octet-stream",
               "Cache-Control": "public, max-age=31536000, immutable"}
    if f.suffix in _TEXT:
        headers["Vary"] = "Accept-Encoding"
        if "gzip" in (accept_encoding or ""):
            key = str(f)
            if _GZ.get(key, (None,))[0] != st.st_mtime_ns:
                _GZ[key] = (st.st_mtime_ns, gzip.compress(f.read_bytes(), 9))
            headers["Content-Encoding"] = "gzip"
            return _GZ[key][1], headers
    return f.read_bytes(), headers


def qr_svg(url: str) -> str:
    """QR code of the web address for the panels ("" when the segno package is missing)."""
    try:
        import segno
    except ImportError:
        return ""
    out = io.BytesIO()
    segno.make(url, error="m").save(out, kind="svg", border=4, dark="#111827", light="#ffffff", xmldecl=False, svgns=True, omitsize=True)
    return out.getvalue().decode()
