# Unit tests verifying WebP/JPEG uploads produce genuine PNG assets inside app-kit.zip (Android AAPT2 safe).
import io
import os
import sys
import zipfile
from types import SimpleNamespace

from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import white_label as wl  # noqa: E402

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def _encode(img: Image.Image, fmt: str) -> bytes:
    buf = io.BytesIO()
    img.save(buf, fmt)
    return buf.getvalue()


def _make_shop():
    return SimpleNamespace(
        id="shop-webp-test",
        business_name="Pratik Jewellers",
        app_name="PRATIK Gold",
        bundle_id="in.pratikjewellers.gold",
        theme_preset="glass_sage",
        app_version="1.0.0",
        app_build_number=9,
        logo_url="/api/files/logo1",
        splash_url="/api/files/splash1",
        city="Ahmedabad",
        phone="9876543210",
        email="owner@pratik.test",
        support_email="support@pratik.test",
        store_short="",
        store_long="",
        store_keywords="",
        address="CG Road",
        state="Gujarat",
        pincode="380009",
        owner_name="Pratik",
        primary_color="",
        secondary_color="",
        accent_color="",
        background_color="",
        text_color="",
        app_font="classic",
        font_scale=1.05,
        button_color="",
        store_lat=None,
        store_lng=None,
        store_hours="",
    )


def test_build_app_kit_converts_webp_and_jpeg_uploads_to_valid_pngs():
    webp_logo = _encode(Image.new("RGBA", (512, 512), (180, 140, 60, 200)), "WEBP")
    webp_splash = _encode(Image.new("RGB", (1080, 1920), (24, 34, 48)), "WEBP")
    assert webp_logo[:4] == b"RIFF" and webp_splash[:4] == b"RIFF"

    kit_bytes, cfg = wl.build_app_kit(_make_shop(), "https://master.vaultragold.com", {}, webp_logo, webp_splash)
    assert cfg["assets"]["splashMode"] == "poster"
    assert cfg["theme"]["fontScale"] == 1.05

    with zipfile.ZipFile(io.BytesIO(kit_bytes)) as zf:
        for asset in ("assets/icon.png", "assets/adaptive-icon.png", "assets/splash.png",
                      "assets/logo-original.png", "assets/splash-original.png"):
            raw = zf.read(asset)
            assert raw.startswith(PNG_MAGIC), f"{asset} is not a real PNG (starts with {raw[:12]!r})"
            im = Image.open(io.BytesIO(raw))
            assert im.format == "PNG"
            im.verify()

    # Also verify JPEG splash + opaque logo work identically
    jpg_logo = _encode(Image.new("RGB", (512, 512), (200, 170, 90)), "JPEG")
    jpg_splash = _encode(Image.new("RGB", (1080, 1920), (15, 20, 30)), "JPEG")
    kit2, _ = wl.build_app_kit(_make_shop(), "https://master.vaultragold.com", {}, jpg_logo, jpg_splash)
    with zipfile.ZipFile(io.BytesIO(kit2)) as zf:
        for asset in ("assets/logo-original.png", "assets/splash-original.png"):
            assert zf.read(asset).startswith(PNG_MAGIC)
