"""Ring and bangle sizes of the app's sizing tools (frontend/src/components/tools/sizes.ts), run with Node.
Run: python -m pytest -c NUL tests/test_jewellery_sizes.py -v"""
import json
import math
import shutil
import subprocess
from pathlib import Path

import pytest

SIZES = Path(__file__).resolve().parents[2] / "frontend/src/components/tools/sizes.ts"
TS = Path(__file__).resolve().parents[2] / "frontend/node_modules/typescript"
JS = """
const ts = require(process.argv[1]), fs = require('fs'), m = {exports: {}};
new Function('exports', 'module', ts.transpileModule(fs.readFileSync(process.argv[2], 'utf8'), {compilerOptions: {module: 'commonjs'}}).outputText)(m.exports, m);
const s = m.exports, ring = {}, bangle = {};
for (let d = 120; d <= 240; d++) ring[d / 10] = s.indianRingSize(d / 10).label;
for (let d = 400; d <= 780; d++) bangle[d / 10] = s.nearestBangle(d / 10).label;
console.log(JSON.stringify({rings: s.RING_TABLE, bangles: s.BANGLE_TABLE, ring, bangle, hand: [170, 189, 199, 240].map((h) => s.bangleForHand(h).label)}));
"""


@pytest.fixture(scope="module")
def sizes():
    if not shutil.which("node") or not TS.exists():
        pytest.skip("needs node and frontend/node_modules")
    r = subprocess.run(["node", "-e", JS, str(TS), str(SIZES)], capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_ring_size_is_the_inner_circumference_minus_40(sizes):
    rows = {x["indian"]: x for x in sizes["rings"]}
    assert list(rows) == list(range(1, 31))
    # diameters published by nivara.diamonds and, within 0.1 mm, sizechart.com
    for size, mm in {1: 13.1, 5: 14.3, 8: 15.3, 10: 15.9, 12: 16.6, 14: 17.2, 16: 17.8, 18: 18.5, 20: 19.1, 22: 19.7, 25: 20.7, 28: 21.6, 30: 22.3}.items():
        assert rows[size]["diameter"] == mm and rows[size]["circumference"] == 40 + size
        assert sizes["ring"][f"{mm:g}"] == str(size)  # measuring that ring gives that size (20 used to read as 19, 30 as 29)
    assert rows[12]["us"] == "6"


def test_every_measured_ring_gets_the_nearest_size(sizes):
    for d, label in sizes["ring"].items():
        n = round(math.pi * float(d) - 40)
        assert label == ("Below 1" if n < 1 else "Above 30" if n > 30 else str(n)), d


def test_bangle_sizes_are_written_like_the_shops_gauge(sizes):
    rows = {x["size"]: x["diameter"] for x in sizes["bangles"]}
    assert list(rows) == ["1.12", "1.13", "1.14", "1.15"] + [f"2.{n}" for n in range(15)]
    for size, mm in {"1.12": 44.5, "2.0": 50.8, "2.2": 54.0, "2.4": 57.2, "2.6": 60.3, "2.8": 63.5, "2.10": 66.7, "2.12": 69.9}.items():
        assert abs(rows[size] - mm) < 0.11 and sizes["bangle"][f"{mm:g}"] == size
    assert sizes["bangle"]["40"] == "Below 1.12" and sizes["bangle"]["78"] == "Above 2.14"
    assert sizes["hand"] == ["2.2", "2.6", "2.8", "Above 2.14 (custom size)"]
