"""Android notification icon: always a 96x96 white shape on transparent, made from the shop's logo, never a solid square.
Run: python -m pytest -c NUL tests/test_notification_icon.py -v"""
import io
import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import white_label as wl  # noqa: E402


def _icon(name, logo):
    im = Image.open(io.BytesIO(wl.make_notification_icon(name, logo))).convert("RGBA")
    assert im.size == (96, 96)
    colours = {px[:3] for px in im.getdata() if px[3] > 0}
    assert colours <= {(255, 255, 255)}            # one colour only: Android tints it
    opaque = sum(1 for px in im.getdata() if px[3] > 128) / (96 * 96)
    assert 0.03 < opaque < 0.8                     # a shape, not empty and not a square block
    return im


def test_logo_on_a_coloured_background():
    logo = Image.new("RGB", (400, 400), (120, 30, 50))
    ImageDraw.Draw(logo).ellipse((100, 100, 300, 300), fill=(220, 180, 90))
    _icon("MVZA Jewels", logo)


def test_transparent_logo_uses_its_outline():
    logo = Image.new("RGBA", (300, 300), (0, 0, 0, 0))
    ImageDraw.Draw(logo).polygon([(150, 20), (280, 280), (20, 280)], fill=(10, 10, 10, 255))
    _icon("Shop", logo)


def test_photo_or_solid_logo_falls_back_to_the_name():
    _icon("MVZA Jewels", Image.new("RGB", (300, 300), (200, 200, 200)))
    _icon("Shree Balaji Jewellers", None)


def test_the_app_kit_carries_the_icon():
    assert "notification-icon.png" in Path(wl.__file__).read_text(encoding="utf-8")
