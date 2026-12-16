# Vaultra DigiGold — External-Attacker Security Audit

**Branch audited:** `main` @ `7cd5fee` · **Date:** 2026-12-09
**Method:** 4 parallel code reviews (unauth/injection/SSRF/traversal/DoS · auth/authz/password-reset/IDOR · store-signing/secrets/CI · payments/KYC/money) + direct infra review. Every finding below was verified in source.

> This report references secret values by **location only** and never reproduces them. Treat every value named here as compromised and rotate it.

**Bottom line:** The *application layer* is solid — no unauthenticated endpoint leaks customer PII or allows a sensitive write; injection, SSRF, path-traversal and XSS are all defended; all prior critical money bugs (SIP free-gold, mock payments / OTP defaults, redeem race, wallet, unauth Setu webhook) are **fixed**. The real external exposure is **infrastructure / secrets committed to a PUBLIC repo** plus a few hardening gaps. Fix the CRITICAL/HIGH list and an external attacker has no straight path in.

---

## 🔴 CRITICAL — fix immediately (secrets live in a PUBLIC GitHub repo)

### C1. Master-admin password is hardcoded in a public script — full platform takeover
`scripts/aws_deploy.sh:44` sets a fixed `MASTER_ADMIN_PASS`; line 92 even prints the panel URL `/api/admin/master`. The repo is public → anyone reads the password and logs in as master on any server deployed with this script (the bootstrap only randomises passwords shorter than 10 chars; this one is ≥10 so it is used as-is).
**Fix:** generate the master password with `openssl rand` in the deploy script (as it already does for `JWT_SECRET`); remove the literal; **change the password on every live server now.**

### C2. Production runs over cleartext HTTP (no TLS)
`scripts/aws_deploy.sh` nginx block is `listen 80` only; `certbot` is installed but **never run**. All OTPs, JWTs, PAN/Aadhaar/bank data travel in plaintext.
**Fix:** run certbot, `listen 443 ssl`, redirect 80→443, add HSTS.

### C3. PostgreSQL exposed to the internet with an in-repo password
`docker-compose.yml:13` publishes `5432:5432` on `0.0.0.0`; `:9`/`:26` hardcode the DB password (also in `aws_deploy.sh:41`). If the AWS security group opens 5432, anyone connects with the known password → full DB read/write, bypassing the app. Port `8001` is likewise published (nginx bypass).
**Fix:** bind `127.0.0.1:5432` / drop the `ports:` block, bind `8001` to `127.0.0.1`, set a strong unique DB password from a non-repo secret, and close 5432/8001 in the security group.

### C4. Live MT5 rate-feed API key committed in the public repo
`scripts/aws_deploy.sh:47` contains a live `MT5_RATES_KEY` and the feed URL is plain `http://…` (cleartext).
**Fix:** **rotate this key with the MT5 provider now**, move the feed to HTTPS, keep the key only in `.env` (never in a committed script). After rotating, scrub it + the master/DB passwords from git history (BFG / `git filter-repo`).

---

## 🟠 HIGH

### H1. KYC auto-approval under someone else's PAN (identity/AML bypass)
`server.py:1898` `score = max([...] or [1.0])`. A customer who never set a name (signup defaults to "Gold", treated as empty by `_profile_name`) who submits **only a valid third-party PAN** gets an empty name list → fallback score **1.0** → auto-approved, and the PAN holder's name is written onto the account. PANs are not secret. Cross-store PAN dedupe is `jeweller_id`-scoped only.
**Fix (1 line):** `or [1.0]` → `or [0.0]` (no corroborating name ⇒ stays `pending` for manual review). Also make PAN dedupe global and require name+DOB when no profile name exists.

### H2. CI `credentials_key` is unvalidated → cross-tenant signing-key theft
`.github/workflows/build-branded-app.yml` resolves `secrets[format('ANDROID_KEYSTORE_BASE64_{0}', inputs.credentials_key)]` from free-text input not tied to `tenant_id`. Anyone who can `workflow_dispatch` (token / repo write) sets `credentials_key=<other jeweller>` and pulls that jeweller's keystore, Apple `.p8` and Play JSON.
**Fix:** validate `credentials_key` against the dispatched tenant / an allow-list, or isolate each tenant's secrets into a GitHub **Environment** with required reviewers.

### H3. All signing keys in one repo behind one over-privileged token
One `GITHUB_TOKEN` with repo-wide *Secrets R/W + Actions R/W* holds every jeweller's + the platform's signing material as suffix-named secrets; GitHub exposes every repo secret to any workflow run. A leaked token, or any pushed workflow that `echo`s `secrets`, exfiltrates all keys.
**Fix:** per-tenant GitHub Environments (or separate repos / external KMS); least-privilege token.

### H4. Secret reuse — `JWT_SECRET` is the single blast radius
`JWT_SECRET` signs all auth tokens + OTP digests + payment/invoice HMACs + impersonation tokens, **and** by default derives both `PAYMENT_ENC_KEY` (`server.py:2572`) and `STORE_SECRETS_KEY` (`store_signing.py:43-54`). One leak → forge a master token **and** decrypt every stored Razorpay secret + keystore backup + Apple `.p8`. `.env.example` ships a placeholder `JWT_SECRET`.
**Fix:** require independent `PAYMENT_ENC_KEY` and `STORE_SECRETS_KEY`; refuse to start if `JWT_SECRET` is the placeholder or < 32 chars.

### H5. Audit log can be erased by the actor it records
`DELETE /jeweller/v3/audit` (`server.py:8196`) lets a shop wipe its own activity **and** records of Master impersonating/resetting it (shared `AuditLog` table, keyed by `jeweller.id`). `DELETE /master/v3/audit` (`:8171`) truncates the whole log. Neither deletion is itself audited.
**Fix:** make audit append-only — remove the jeweller DELETE; replace master purge with time-based rotation and write an un-deletable "audit.cleared" marker.

### H6. Unauthenticated DoS — `/api/quote` + no rate limiting anywhere
`server.py:2356` inserts+commits a `Quote` row with no auth and no body; there is **no rate limiter in the whole app**. A loop grows the DB unbounded.
**Fix:** add a per-IP/global throttle (e.g. slowapi) app-wide, require auth or cap/expire quote rows. (Rate limiting also protects login/OTP/forgot-password and the keystore-backup download, none of which are throttled today.)

---

## 🟡 MEDIUM

- **M1. Image-upload memory DoS** — `_image_upload` (`server.py:5267`) does `await file.read()` *before* the 20 MB check; customer-reachable via `/api/me/upload`, `/api/kyc/photo`. No `PIL.Image.MAX_IMAGE_PIXELS` ⇒ decompression-bomb. **Fix:** streamed byte cap + set `MAX_IMAGE_PIXELS`.
- **M2. Account enumeration** — `/jeweller/forgot-password` (`:4042`) returns distinct 404/403/200 for missing/suspended/active. **Fix:** one generic 200 always.
- **M3. Host-header trust** — `_public_base`/`request_host` read `X-Forwarded-Host` unvalidated and feed payment callbacks / app-page / KYC links. **Fix:** set `PUBLIC_BASE_URL` in prod + validate Host against an allow-list.
- **M4. `?token=` in download URLs** — `/master/app-studio/{jid}/download/{kind}` (`:7862`) accepts the 14-day master JWT as a query param → leaks to logs/history/Referer. (Auth itself is correct; the keystore-*backup* endpoint is header-only and safe.) **Fix:** header-only or short-lived one-time link.
- **M5. Keystore password via `keytool` argv** in CI (`build-branded-app.yml:317`) — visible in the runner process list. **Fix:** `-storepass:env`/stdin.
- **M6. Keystore-backup download** (`:7539`) is master-only + audited (good) but un-throttled and returns keystore + plaintext password together. **Fix:** rate-limit + step-up re-auth.

## 🟢 LOW

- **L1.** Cashfree webhook (`:2177`) has no signature check — **safe today** (status is always re-read from Cashfree with server keys; forged calls can't approve anything), but add `x-webhook-signature` verification for cost/abuse control.
- **L2.** CORS `allow_origins=["*"]` (`:9501`) — low impact (credentials off, Bearer auth), still tighten to known origins.
- **L3.** CI branding step fetches `logoUrl`/`splashUrl` server-side with no scheme/host check (`build-branded-app.yml:146-185`) — SSRF-to-metadata during a build. **Fix:** require public `https://`.
- **L4.** `/auth/otp/request` leaks `is_new_user`; `/jewellers/list` leaks `support_phone`; KYC `_safe_return` open redirect (self-directed). Minor.
- **L5.** No explicit `permissions:` block in the workflow — tighten the Actions `GITHUB_TOKEN` to least privilege. Legacy PKCS12 PBE is weak but mitigated by a 24-char random password.

---

## ✅ Verified safe (no action)

Path traversal (`/fonts` regex, `/files` UUID + containment, `_storage_*` resolve-containment) · SSRF (`_file_bytes` regex-locked; `domain-check` needs master) · SQL injection (only bound params; the one `text()` uses a literal WHERE) · server-rendered HTML all `html_escape`d · JWT HS256 pinned, no `alg=none`/`verify=False`, `exp` + role + live-status enforced, `X-Tenant-ID` bound to customer · OTP & password-reset use `secrets`, HMAC-at-rest, single-use, attempt caps, per-phone/IP throttle, `jeweller_id` frozen across request/verify · password changes verify current password (bcrypt), jeweller change blocks impersonation tokens · tenant isolation holds on every `/v3` endpoint (keyed by caller id) · Razorpay callback+webhook verify HMAC over raw body, re-fetch & re-check amount/order/currency, `_claim_once` idempotent, webhook fails closed with no secret · SIP/schemes/wallet credit **no** metal without captured payment · invoice/checkout/scheme/autopay pages HMAC+expiry gated · google-services.json returns only the non-secret blob · frontend bundle ships **no** secrets (only the public API URL) · CI never echoes secrets, no `set -x`, keystore/`.p8`/Play-JSON kept out of artifacts, GitHub secrets via PyNaCl sealed box, Apple `.p8` verified before storage.

---

## Admin panels (Master + Shop) — client-side

Audited `master_admin.html`, `jeweller_admin.html`, `app_studio.js`, `master_ext.js`, `panel_ext.js`, `panel.js`, `panel_v4.js`.

**The jeweller → master stored-XSS → token-theft chain does NOT exist.** Every jeweller/customer string the Master panel renders goes through `esc()` (escapes `& < > " '`): business_name, owner, email, city, gstin, domains, address, support fields, app_name, broadcast messages, full audit log (incl. device/User-Agent), KYC name/PAN/Aadhaar/DOB. Jeweller-controlled policy pages render via `policies.py`, which `html.escape`s every field (brand, legal_name, address, email, phone, jurisdiction, extra_* paragraphs). No `eval`/`new Function`/string-`setTimeout`; CSRF-immune (Bearer header, no auth cookies); impersonation token read from URL `#t=` then stripped from history. So **a jeweller given a Shop panel cannot execute JS in the Master's browser or break out of their tenant.**

Residual (hardening, not escalation):
- **MEDIUM** — `panel_ext.js:429` loads Google Translate JS into the Master origin (no SRI possible). Only on non-English selection. Supply-chain/MITM of that endpoint = token theft. Fix: don't load it in the Master console.
- **LOW** — `app_studio.js:1188` interpolates colour values into a `style=` with no hex check (not reachable today: colour inputs are `type="color"`, jeweller has no free-text colour field); `master_admin.html:365` unescaped `d.kind` (fixed enum); `target="_blank"` without `rel="noopener"`; `white_label.py privacy_html` has no escaping but is only called with platform defaults (`j=None`) or master-set fields baked into the static store-kit zip — not jeweller-reachable. Escape these defensively.

**The real "giving access" risk is the Master panel itself:** whoever holds master = full platform control by design, and the master password is currently public (C1). Fix C1 and never share master credentials.

## Store readiness (Apple App Store + Google Play) — current `main`

Technical blockers are satisfied on `main` @ 7cd5fee (the PR-#1 work is present):
- ✅ Android release signing per jeweller (auto keystore) + unique `versionCode`; iOS App Store Connect signing + unique `buildNumber`, both auto-incremented per cloud build.
- ✅ `NSFaceIDUsageDescription`, `ITSAppUsesNonExemptEncryption:false`, `expo-local-authentication` plugin.
- ✅ Store builds forced HTTPS (`usesCleartextTraffic` only for non-store http); cleartext baked only when the backend URL is plain http.
- ✅ In-app account deletion (`DELETE /api/me` + public `/delete-account` page) — Apple 5.1.1(v) / Google requirement.
- ✅ Privacy + Terms + Refund pages per tenant for the store listing URLs.
- ✅ Review-account login path (`server.py:1611`) so Apple/Google reviewers can sign in without a live OTP provider.

Remaining for actual approval/launch:
- Connect a real OTP provider for live customers (you are handling this).
- **Publish each branded app from the jeweller's own developer account** (Apple 4.2.6/4.3, Google "created apps") — process, not code; covered earlier.
- **Store approval ≠ safe to launch.** Apple/Google will likely not catch the CRITICAL infra issues (cleartext HTTP, exposed DB, public master password, leaked MT5 key), but a fintech handling KYC/Aadhaar/payments must fix those before real customers — and shipping over plain HTTP makes your Play Data-Safety / Apple privacy declarations inaccurate.

## Action split

**You (ops) — do now, cannot be done in code:** rotate the MT5 key (C4); change the master password (C1) + DB password (C3) on live servers; close 5432/8001 in the AWS security group (C3); scrub secrets from git history (C4); move signing secrets to per-tenant GitHub Environments (H2/H3).

**Code / CI / config — can go in one PR:** C1 (random master pass + TLS in deploy script), C2, C3 (compose bind), C4 (key out of script), H1 (`or [0.0]`), H4 (key-separation + startup guard), H5 (audit append-only), H6 (rate limiting), M1–M6, L1, L3, L5.
