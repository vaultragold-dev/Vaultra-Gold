"""Build the web app (browser version of the customer app) into backend/webapp.

    python scripts/build_web_app.py

One build serves every shop: the server writes the shop's name, colours and logo into the page (backend/web_app.py).
Run it after any change in frontend/ that web app customers should get, then commit backend/webapp and deploy: the live
server has no Node.js, it only serves these files. Takes about 2 minutes. Phone builds are not affected.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FRONT, OUT = ROOT / "frontend", ROOT / "backend" / "webapp"

if json.loads((FRONT / "tenant.config.json").read_text(encoding="utf-8")).get("tenantId"):
    sys.exit("frontend/tenant.config.json belongs to one shop. Restore the base file first (git checkout frontend/tenant.config.json).")

env = {k: v for k, v in os.environ.items() if not k.startswith("EXPO_PUBLIC_")}  # the web app talks to its own address
env |= {"CI": "1", "EXPO_NO_TELEMETRY": "1", "EXPO_NO_DOTENV": "1", "NODE_ENV": "production"}
with tempfile.TemporaryDirectory() as tmp:
    new = Path(tmp) / "webapp"
    subprocess.run(["npx", "expo", "export", "--platform", "web", "--output-dir", str(new)], cwd=FRONT, env=env, check=True,
                   shell=os.name == "nt")
    if "/_expo/static/js/web/" not in (new / "index.html").read_text(encoding="utf-8"):
        sys.exit("The build has no app script in index.html; backend/webapp was left as it was.")
    (new / "metadata.json").unlink(missing_ok=True)
    (new / "favicon.ico").unlink(missing_ok=True)  # every shop shows its own icon
    if OUT.exists():
        shutil.rmtree(OUT)
    shutil.copytree(new, OUT)
size = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file())
print(f"backend/webapp ready: {sum(1 for f in OUT.rglob('*') if f.is_file())} files, {size / 1e6:.1f} MB")
