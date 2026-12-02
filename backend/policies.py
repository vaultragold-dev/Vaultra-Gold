"""Each shop's own legal pages (Privacy Policy, Terms, Refund & Cancellation, Delete Account) for its branded app.

Google Play and the App Store both require a public privacy-policy URL and a public account-deletion URL, and the
payment gateway requires terms and a refund policy. The shop fills in its name and contact details once in the Shop
panel (Policies); the pages are generated from that and carry ONLY the shop's own name - the platform is never named.

The wording is a general template for a jeweller selling digital gold / silver in India. It is not legal advice:
the shop can have it reviewed and add its own clauses in the "extra" boxes.
"""
from datetime import date
from html import escape

DOCS = {
    "privacy": "Privacy Policy",
    "terms": "Terms & Conditions",
    "refund": "Refund & Cancellation Policy",
    "delete-account": "Delete Your Account",
}
FIELDS = ("brand", "legal_name", "address", "email", "phone", "grievance_officer", "jurisdiction", "effective_date",
          "extra_privacy", "extra_terms", "extra_refund")
LIMITS = {"brand": 60, "legal_name": 120, "address": 300, "email": 120, "phone": 20, "grievance_officer": 80, "jurisdiction": 60,
          "effective_date": 10, "extra_privacy": 3000, "extra_terms": 3000, "extra_refund": 3000}


def details(j, saved: dict, legal_name_default: str = "") -> dict:
    """What is printed on the pages: what the shop saved, falling back to its profile."""
    saved = saved or {}
    addr = ", ".join(x for x in (getattr(j, "address", ""), getattr(j, "city", ""), getattr(j, "state", ""), getattr(j, "pincode", "")) if x)
    d = {
        "brand": saved.get("brand") or getattr(j, "app_name", "") or j.business_name,
        "legal_name": saved.get("legal_name") or legal_name_default or j.business_name,
        "address": saved.get("address") or addr,
        "email": saved.get("email") or getattr(j, "support_email", "") or j.email or "",
        "phone": saved.get("phone") or getattr(j, "phone", "") or "",
        "grievance_officer": saved.get("grievance_officer") or getattr(j, "owner_name", "") or "",
        "jurisdiction": saved.get("jurisdiction") or getattr(j, "city", "") or "",
        "effective_date": saved.get("effective_date") or "",
        "extra_privacy": saved.get("extra_privacy", ""), "extra_terms": saved.get("extra_terms", ""), "extra_refund": saved.get("extra_refund", ""),
    }
    d["saved"] = bool(saved)
    return d


def missing(d: dict) -> list:
    """Details the stores expect to see on the pages."""
    need = (("legal_name", "Legal business name"), ("address", "Business address"), ("email", "Support e-mail"),
            ("phone", "Support phone"), ("grievance_officer", "Grievance officer name"), ("jurisdiction", "City for legal jurisdiction"))
    return [label for k, label in need if not (d.get(k) or "").strip()]


def _date(d: dict) -> str:
    try:
        return date.fromisoformat(d.get("effective_date") or "").strftime("%d %B %Y")
    except ValueError:
        return date.today().strftime("%d %B %Y")


def _paras(text: str) -> str:
    return "".join(f"<p>{escape(p.strip())}</p>" for p in (text or "").split("\n") if p.strip())


def _contact(d: dict) -> str:
    e, ph = escape(d["email"]), escape(d["phone"])
    rows = [f"<strong>{escape(d['legal_name'])}</strong>"]
    if d["address"]:
        rows.append(escape(d["address"]))
    if e:
        rows.append(f'E-mail: <a href="mailto:{e}">{e}</a>')
    if ph:
        rows.append(f'Phone: <a href="tel:{ph}">{ph}</a>')
    return "<br>".join(rows)


def _privacy(d: dict) -> str:
    b, legal = escape(d["brand"]), escape(d["legal_name"])
    officer = escape(d["grievance_officer"] or "The Grievance Officer")
    return f"""
<p class="lead">This Privacy Policy explains what information the <strong>{b}</strong> mobile app and website (the &ldquo;App&rdquo;) collect,
why, and the choices you have. The App is operated by <strong>{legal}</strong> (&ldquo;we&rdquo;, &ldquo;us&rdquo;). It is published under the
Information Technology Act, 2000, the IT (Reasonable Security Practices and Procedures and Sensitive Personal Data or Information) Rules, 2011
and the Digital Personal Data Protection Act, 2023.</p>

<h2>1. Information we collect</h2>
<table><tr><th>What</th><th>Why we need it</th></tr>
<tr><td>Mobile number, name, e-mail, date of birth, gender</td><td>To create your account, sign you in with an OTP and send invoices</td></tr>
<tr><td>PAN, Aadhaar details received through DigiLocker, and your photo</td><td>KYC (identity verification) required for buying and redeeming gold or silver</td></tr>
<tr><td>Bank account number and IFSC, name at the bank</td><td>To verify that the account belongs to you</td></tr>
<tr><td>Address</td><td>For invoices and for delivery or collection of jewellery and coins</td></tr>
<tr><td>Purchases, SIP and scheme instalments, redemptions, vault balance</td><td>To keep your passbook and tax invoices</td></tr>
<tr><td>Photos or camera pictures you choose to upload</td><td>Profile photo and KYC documents only; we do not read your gallery</td></tr>
<tr><td>Device notification token, app version, device model</td><td>To send you alerts you asked for and to fix problems</td></tr>
</table>
<p>We do <strong>not</strong> collect your contacts, SMS, call log or precise location, and we do not store your card number, UPI PIN or
net-banking password: payments are handled by our RBI-authorised payment gateway on its own secure page. Your MPIN and biometric unlock stay on
your phone and are never sent to us.</p>

<h2>2. How we use it</h2>
<ul><li>To run your account, complete purchases, SIPs, scheme instalments and redemptions</li>
<li>To verify your identity and meet legal, tax (GST) and anti-fraud obligations</li>
<li>To send OTPs, invoices, payment confirmations and service messages</li>
<li>To answer your questions and resolve complaints</li></ul>
<p>We do not sell or rent your personal information, and we do not use it for third-party advertising.</p>

<h2>3. Who we share it with</h2>
<ul><li><strong>Payment gateway</strong> - to collect payments and UPI AutoPay mandates</li>
<li><strong>KYC verification providers and DigiLocker</strong> - to verify PAN, Aadhaar and bank account, with your consent</li>
<li><strong>SMS / WhatsApp / e-mail / notification providers</strong> - to deliver OTPs, invoices and alerts</li>
<li><strong>Technology and hosting providers</strong> who run the App for us under confidentiality obligations</li>
<li><strong>Government or courts</strong> - only when the law requires it</li></ul>

<h2>4. Security</h2>
<p>All data travels over encrypted connections (HTTPS/TLS). Sensitive details are stored encrypted, access is limited to authorised staff, and
login is protected by OTP and an optional MPIN / biometric lock. No system is perfectly secure; please keep your phone and OTPs private.</p>

<h2>5. How long we keep it</h2>
<p>We keep your information while your account is open. After you delete your account we remove your profile and KYC documents, and keep only
what the law requires us to keep - tax invoices and transaction records - for the period required (currently up to 8 years), after which they are deleted.</p>

<h2>6. Your choices and rights</h2>
<ul><li>See and correct your details in the App under Profile</li>
<li>Withdraw consent or ask for a copy of your data by writing to us</li>
<li><strong>Delete your account</strong> at any time: in the App go to <em>Profile &rarr; Delete account</em>, or follow the steps on our
<a href="delete-account">Delete Your Account</a> page</li>
<li>Switch notifications off in your phone settings</li></ul>

<h2>7. Children</h2>
<p>The App is meant for persons aged 18 or above. We do not knowingly collect information from anyone under 18.</p>

<h2>8. Changes</h2>
<p>If we change this policy we will post the new version here with a new date, and tell you in the App when the change is important.</p>
{_paras(d['extra_privacy'])}
<h2>9. Grievance officer and contact</h2>
<div class="box"><strong>{officer}</strong> (Grievance Officer)<br>{_contact(d)}<br>We acknowledge complaints within 48 hours and resolve them within 30 days.</div>
"""


def _terms(d: dict) -> str:
    b, legal = escape(d["brand"]), escape(d["legal_name"])
    where = escape(d["jurisdiction"] or "the city of our registered office")
    return f"""
<p class="lead">These Terms &amp; Conditions are an agreement between you and <strong>{legal}</strong> (&ldquo;we&rdquo;, &ldquo;us&rdquo;) for the use of
the <strong>{b}</strong> mobile app and website (the &ldquo;App&rdquo;). By creating an account or buying through the App you accept them.</p>

<h2>1. Who can use the App</h2>
<p>You must be 18 or older, resident in India and able to enter into a contract. One mobile number is one account. You are responsible for
everything done from your account; keep your OTP and MPIN private.</p>

<h2>2. What we offer</h2>
<p>Through the App you can buy 24K (99.9%) gold and 999 silver from us in small amounts, save regularly through a SIP or a savings scheme,
see your balance in a digital vault, and redeem it as coins or jewellery at our store. The metal you buy is sold to you by us and held by us
on your behalf until you redeem it.</p>

<h2>3. Prices</h2>
<p>Prices shown in the App follow live market rates and include our margin. The rate is locked for a few minutes when you start a purchase;
if payment arrives after the lock ends, the quantity is calculated at the rate when the payment is received. GST and other taxes apply as per law
and are shown before you pay. Jewellery prices include making charges shown on the product page.</p>

<h2>4. Payments</h2>
<p>Payments are taken through an RBI-authorised payment gateway. Gold or silver is added to your vault only after the payment is confirmed
by the gateway. For SIPs and schemes you authorise a UPI AutoPay mandate for the amount and frequency you choose; you can pause or cancel it
at any time in the App or in your UPI app. If an auto-debit fails no money is taken and nothing is added.</p>

<h2>5. KYC</h2>
<p>Identity verification (PAN, and Aadhaar / bank account where asked) is required by us before buying above the permitted limit and before
redemption. Giving false details may lead to the account being closed.</p>

<h2>6. Savings schemes</h2>
<p>Each scheme has its own terms (instalment, number of months, benefit and conditions) shown in the App before you join. Benefits are given
only when the scheme's conditions are met, and scheme amounts can be used only to buy jewellery or metal from us unless the scheme says otherwise.</p>

<h2>7. Redemption and delivery</h2>
<p>You can redeem your vault balance as coins or jewellery at our store after KYC, by showing the pickup OTP from the App. Making charges and
any price difference are payable at the time of redemption. Minimum quantities may apply.</p>

<h2>8. Cancellations and refunds</h2>
<p>See our <a href="refund">Refund &amp; Cancellation Policy</a>, which forms part of these Terms.</p>

<h2>9. Market risk</h2>
<p>Gold and silver prices go up and down. We do not promise any return and nothing in the App is investment advice. Past prices do not
indicate future prices.</p>

<h2>10. Acceptable use</h2>
<p>Do not misuse the App: no fraud, no use of another person's identity or payment method, no attempts to break or overload the service.
We may suspend an account where we reasonably suspect misuse, and will tell you why unless the law prevents it.</p>

<h2>11. Closing your account</h2>
<p>You can delete your account at any time (see <a href="delete-account">Delete Your Account</a>). Please redeem or settle your balance
first; any remaining balance is settled as per law.</p>

<h2>12. Liability</h2>
<p>We are responsible for the metal you have bought from us. We are not liable for losses caused by market price changes, by delays or
failures of banks, payment gateways, telecom networks or your device, or by events outside our reasonable control.</p>

<h2>13. Law and disputes</h2>
<p>These Terms are governed by the laws of India. Courts at {where} have exclusive jurisdiction. Please contact us first; most issues are
resolved quickly through our support team.</p>
{_paras(d['extra_terms'])}
<h2>14. Contact</h2>
<div class="box">{_contact(d)}</div>
"""


def _refund(d: dict) -> str:
    b = escape(d["brand"])
    return f"""
<p class="lead">This policy explains cancellations and refunds for purchases made in the <strong>{b}</strong> app.</p>

<h2>1. Digital gold and silver purchases</h2>
<p>Because the price is locked at the live market rate when you pay, a completed purchase of digital gold or silver <strong>cannot be
cancelled or refunded</strong> once the metal is added to your vault. You can redeem it at our store at any time as per the Terms.</p>

<h2>2. Payment taken but metal not added</h2>
<p>If money left your bank account but the purchase does not show in your vault within 30 minutes, it is usually reversed automatically by
your bank or the payment gateway within <strong>5 to 7 working days</strong>. If it is not, write to us with the date, amount and UPI / bank
reference number and we will trace it and either add the metal at the rate of the payment time or refund the amount to the same payment method.</p>

<h2>3. Duplicate or wrong amount</h2>
<p>If you were charged twice for the same purchase, the extra payment is refunded in full to the original payment method within 7 working
days of our confirming it.</p>

<h2>4. SIP and UPI AutoPay</h2>
<p>You can pause or cancel a SIP at any time in the App; no further instalments are debited after that. Instalments already debited and
credited as metal are not refundable. A failed auto-debit takes no money.</p>

<h2>5. Savings schemes</h2>
<p>You can stop a scheme at any time. Instalments already paid are settled as written in that scheme's own terms shown in the App -
normally by buying jewellery or metal of that value at our store.</p>

<h2>6. Jewellery and coins collected from the store</h2>
<p>Please check the item, weight and purity at the counter. Exchange or return of jewellery and coins after collection follows our store
exchange policy, available at the store.</p>

<h2>7. How refunds are paid</h2>
<p>Approved refunds go back to the same UPI ID, card or bank account used for the payment. When a payment is refunded, the gold or silver
that was added for it is removed from the vault.</p>
{_paras(d['extra_refund'])}
<h2>8. Contact</h2>
<div class="box">{_contact(d)}</div>
"""


def _delete(d: dict) -> str:
    b, e = escape(d["brand"]), escape(d["email"])
    mail = (f'<li>Or send an e-mail from your registered e-mail address, or mentioning your registered mobile number, to '
            f'<a href="mailto:{e}?subject=Delete%20my%20{b.replace(" ", "%20")}%20account">{e}</a> with the subject &ldquo;Delete my account&rdquo;. '
            f'We verify the request with an OTP and delete the account within 7 working days.</li>') if e else ""
    return f"""
<p class="lead">You can delete your <strong>{b}</strong> account and the personal data linked to it at any time.</p>

<h2>How to delete your account</h2>
<ol><li>Open the {b} app and sign in.</li>
<li>Go to <strong>Profile</strong> and tap <strong>Delete account</strong>.</li>
<li>Confirm. Your account is closed immediately and you are signed out.</li>{mail}</ol>

<h2>Before you delete</h2>
<p>Please redeem or settle any gold, silver or scheme balance first. A deleted account cannot be restored, and active SIPs and UPI AutoPay
mandates are cancelled.</p>

<h2>What is deleted</h2>
<ul><li>Your profile: name, e-mail, date of birth, address, photo</li>
<li>KYC details and documents: PAN, Aadhaar details, bank details</li>
<li>Saved preferences, price alerts, goals, wishlist and notification tokens</li></ul>

<h2>What we must keep, and for how long</h2>
<ul><li>Tax invoices and transaction records (purchases, instalments, redemptions) - kept as required by tax and accounting law, currently up to
<strong>8 years</strong>, then deleted. They are not used for any other purpose.</li></ul>

<h2>Contact</h2>
<div class="box">{_contact(d)}</div>
"""


_BODY = {"privacy": _privacy, "terms": _terms, "refund": _refund, "delete-account": _delete}

_CSS = """
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;background:#f6f5f2;color:#1c1b19;line-height:1.65;font-size:16px}
header{background:#1c1917;color:#fff;padding:30px 20px 26px;text-align:center}
header .b{font-size:13px;letter-spacing:2.5px;text-transform:uppercase;color:#d9bc7a;font-weight:700}
header h1{margin:8px 0 4px;font-size:25px;font-family:Georgia,"Times New Roman",serif;font-weight:700}
header .d{font-size:13px;color:#cfc9bd}
nav{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;padding:12px 12px 0;max-width:820px;margin:0 auto}
nav a{font-size:13px;padding:7px 12px;border-radius:999px;border:1px solid #d8d2c4;color:#3a3833;text-decoration:none;background:#fff}
nav a.on{background:#1c1917;color:#fff;border-color:#1c1917}
main{max-width:820px;margin:16px auto 40px;background:#fff;border:1px solid #e7e3d9;border-radius:14px;padding:26px 22px}
h2{font-size:18px;margin:26px 0 8px;font-family:Georgia,"Times New Roman",serif}
p,li{color:#33312c}.lead{font-size:16.5px}
table{width:100%;border-collapse:collapse;margin:10px 0;font-size:14.5px}th,td{border:1px solid #e7e3d9;padding:9px 10px;text-align:left;vertical-align:top}th{background:#faf8f3}
.box{background:#faf8f3;border:1px solid #e7e3d9;border-left:4px solid #b8963f;border-radius:10px;padding:14px 16px;margin-top:8px}
a{color:#8a6a1c}footer{text-align:center;font-size:12.5px;color:#7a766c;padding:0 16px 34px}
"""


def page(doc: str, d: dict) -> str:
    """Complete HTML page for one document, in the shop's own name."""
    title = DOCS[doc]
    b = escape(d["brand"])
    nav = "".join(f'<a href="{k}" class="{"on" if k == doc else ""}">{escape(v)}</a>' for k, v in DOCS.items())
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="index,follow"><title>{escape(title)} - {b}</title><style>{_CSS}</style></head><body>
<header><div class="b">{b}</div><h1>{escape(title)}</h1><div class="d">Effective {_date(d)}</div></header>
<nav>{nav}</nav><main>{_BODY[doc](d)}</main>
<footer>&copy; {date.today().year} {escape(d['legal_name'])}. All rights reserved.</footer></body></html>"""
