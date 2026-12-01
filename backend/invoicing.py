"""Tax invoice PDF and e-mail delivery for shops.

Everything a customer sees is the shop's own: its legal name, address and GSTIN on the invoice, and its own mailbox
(SMTP login the shop saves in its panel) as the sender. Nothing here names the platform.
"""
import ipaddress
import logging
import re
import smtplib
import socket
import ssl
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from pathlib import Path

from fpdf import FPDF

logging.getLogger("fontTools").setLevel(logging.WARNING)  # font subsetting is chatty on every PDF
FONTS = Path(__file__).parent / "fonts"
IST = timezone(timedelta(hours=5, minutes=30))
GSTIN_RE = re.compile(r"^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$")
EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")

# First two digits of a GSTIN → state (place of supply)
GST_STATES = {
    "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
    "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland",
    "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
    "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra & Nagar Haveli and Daman & Diu",
    "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
    "35": "Andaman & Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
}

# Mail servers a shop is likely to use. security: ssl = port 465, starttls = port 587.
SMTP_PRESETS = {
    "gmail": {"label": "Gmail / Google Workspace", "host": "smtp.gmail.com", "port": 587, "security": "starttls",
              "help": "Turn on 2-Step Verification in your Google account, then create an App Password (Google Account → Security → App passwords) and paste it here. Your normal Gmail password will not work."},
    "zoho": {"label": "Zoho Mail", "host": "smtp.zoho.in", "port": 465, "security": "ssl",
             "help": "In Zoho Mail → Settings → Security → App Passwords, generate a password and paste it here."},
    "outlook": {"label": "Outlook / Microsoft 365", "host": "smtp.office365.com", "port": 587, "security": "starttls",
                "help": "Use your full e-mail address as the username. SMTP AUTH must be enabled for the mailbox by your Microsoft 365 admin."},
    "godaddy": {"label": "GoDaddy / Titan e-mail", "host": "smtpout.secureserver.net", "port": 465, "security": "ssl",
                "help": "Use the e-mail address and password of your GoDaddy mailbox."},
    "custom": {"label": "Other (enter server details)", "host": "", "port": 587, "security": "starttls",
               "help": "Ask your e-mail provider for the SMTP server name, port and whether it uses SSL (465) or STARTTLS (587)."},
}
SMTP_PORTS = (465, 587, 2525)


def fy_label(when: datetime) -> str:
    """Indian financial year (April–March) of a date, e.g. 26-27."""
    d = when.astimezone(IST)
    y = d.year if d.month >= 4 else d.year - 1
    return f"{y % 100:02d}-{(y + 1) % 100:02d}"


def gst_state(gstin: str) -> str:
    return GST_STATES.get((gstin or "")[:2], "")


_ONES = ("", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen",
         "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen")
_TENS = ("", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety")


def _words(n: int) -> str:
    if n < 20:
        return _ONES[n]
    if n < 100:
        return (_TENS[n // 10] + " " + _ONES[n % 10]).strip()
    if n < 1000:
        return (_ONES[n // 100] + " Hundred " + _words(n % 100)).strip()
    for size, name in ((10000000, "Crore"), (100000, "Lakh"), (1000, "Thousand")):
        if n >= size:
            return (_words(n // size) + f" {name} " + _words(n % size)).strip()
    return ""


def amount_in_words(amount: float) -> str:
    """12345.50 → 'Rupees Twelve Thousand Three Hundred Forty Five and Fifty Paise Only' (Indian numbering)."""
    paise = int(round(float(amount or 0) * 100))
    rupees, p = divmod(paise, 100)
    out = "Rupees " + (_words(rupees) or "Zero")
    if p:
        out += " and " + _words(p) + " Paise"
    return out + " Only"


def _inr(n: float, dec: int = 2) -> str:
    """Indian digit grouping: 1,23,456.78"""
    s = f"{abs(float(n or 0)):.{dec}f}"
    whole, _, frac = s.partition(".")
    head, tail = whole[:-3], whole[-3:]
    head = re.sub(r"(\d)(?=(\d\d)+$)", r"\1,", head)
    out = (head + "," if head else "") + tail + ("." + frac if frac else "")
    return ("-" if (n or 0) < 0 else "") + out


class _Pdf(FPDF):
    def __init__(self):
        super().__init__(format="A4", unit="mm")
        self.set_auto_page_break(True, margin=16)
        self.set_margins(15, 15, 15)
        self.add_font("FreeSans", "", str(FONTS / "FreeSans.ttf"))
        self.add_font("FreeSans", "B", str(FONTS / "FreeSansBold.ttf"))
        self.footer_text = ""

    def footer(self):
        self.set_y(-12)
        self.set_font("FreeSans", "", 7.5)
        self.set_text_color(120, 120, 120)
        self.cell(0, 4, self.footer_text, align="C")


def build_invoice_pdf(d: dict) -> bytes:
    """d: title, invoice_no, date (datetime), place_of_supply, seller{name,address,gstin,pan,phone,email,state},
    buyer{name,phone,email,address,customer_id,pan}, items[{desc,hsn,qty,rate,amount}], taxable, taxes[(label, amount)],
    total, paid_via, payment_ref, status, terms, signatory."""
    seller, buyer = d["seller"], d["buyer"]
    pdf = _Pdf()
    pdf.footer_text = "This is a computer-generated invoice and does not need a signature."
    pdf.set_title(f"{d['title']} {d['invoice_no']}")
    pdf.set_author(seller["name"])
    pdf.set_creator(seller["name"])
    pdf.add_page()
    W = pdf.w - 30
    ink, mute, line = (25, 25, 25), (105, 105, 105), (215, 215, 215)

    def text(size, bold=False, color=ink):
        pdf.set_font("FreeSans", "B" if bold else "", size)
        pdf.set_text_color(*color)

    # ── seller (left) and document title (right)
    y0 = pdf.get_y()
    text(15, True)
    pdf.multi_cell(W * 0.62, 7, seller["name"], new_x="LMARGIN", new_y="NEXT")
    text(9, color=mute)
    for ln in (seller.get("address"), " · ".join(x for x in (seller.get("phone"), seller.get("email")) if x)):
        if ln:
            pdf.multi_cell(W * 0.62, 4.6, ln, new_x="LMARGIN", new_y="NEXT")
    text(9)
    for label, val in (("GSTIN", seller.get("gstin")), ("PAN", seller.get("pan"))):
        if val:
            pdf.multi_cell(W * 0.62, 4.6, f"{label}: {val}", new_x="LMARGIN", new_y="NEXT")
    y_left = pdf.get_y()

    pdf.set_xy(15 + W * 0.62, y0)
    text(14, True)
    pdf.cell(W * 0.38, 7, d["title"].upper(), align="R", new_x="LEFT", new_y="NEXT")
    meta = [("Invoice no.", d["invoice_no"]), ("Date", d["date"].astimezone(IST).strftime("%d %b %Y, %I:%M %p")),
            ("Place of supply", d.get("place_of_supply") or "")]
    if d.get("status") and d["status"] != "completed":
        meta.append(("Status", d["status"].title()))
    for label, val in meta:
        if val:
            text(9, color=mute)
            pdf.cell(W * 0.38, 4.8, f"{label}: {val}", align="R", new_x="LEFT", new_y="NEXT")
    pdf.set_y(max(y_left, pdf.get_y()) + 4)
    pdf.set_draw_color(*line)
    pdf.line(15, pdf.get_y(), 15 + W, pdf.get_y())
    pdf.ln(4)

    # ── buyer
    text(8, True, mute)
    pdf.cell(0, 4.5, "BILLED TO", new_x="LMARGIN", new_y="NEXT")
    text(11, True)
    pdf.multi_cell(W, 5.5, buyer["name"], new_x="LMARGIN", new_y="NEXT")
    text(9, color=mute)
    for ln in (buyer.get("address"), " · ".join(x for x in (buyer.get("phone") and "+91 " + buyer["phone"], buyer.get("email")) if x),
               " · ".join(x for x in (buyer.get("customer_id") and "Customer ID: " + buyer["customer_id"], buyer.get("pan") and "PAN: " + buyer["pan"]) if x)):
        if ln:
            pdf.multi_cell(W, 4.6, ln, new_x="LMARGIN", new_y="NEXT")
    pdf.ln(5)

    # ── items
    cols = (("Description", W * 0.40, "L"), ("HSN", W * 0.10, "C"), ("Quantity", W * 0.16, "R"), ("Rate / g", W * 0.16, "R"), ("Amount (₹)", W * 0.18, "R"))
    pdf.set_fill_color(244, 244, 244)
    text(8.5, True)
    for name, w, align in cols:
        pdf.cell(w, 7.5, name, border="TB", align=align, fill=True)
    pdf.ln()
    text(9.5)
    for it in d["items"]:
        row = (it["desc"], it.get("hsn") or "", f"{float(it['qty']):.4f} g", _inr(it["rate"]), _inr(it["amount"]))
        for (name, w, align), val in zip(cols, row):
            pdf.cell(w, 8, str(val), border="B", align=align)
        pdf.ln()
    pdf.ln(3)

    # ── totals
    def total_row(label, val, bold=False, size=9.5):
        pdf.set_x(15 + W * 0.52)
        text(size, bold, ink if bold else mute)
        pdf.cell(W * 0.28, 6.4, label)
        text(size, bold)
        pdf.cell(W * 0.20, 6.4, val, align="R", new_x="LMARGIN", new_y="NEXT")

    total_row("Taxable value", _inr(d["taxable"]))
    for label, amt in d["taxes"]:
        total_row(label, _inr(amt))
    pdf.set_x(15 + W * 0.52)
    pdf.line(15 + W * 0.52, pdf.get_y() + 0.8, 15 + W, pdf.get_y() + 0.8)
    pdf.ln(1.6)
    total_row("Total", "₹ " + _inr(d["total"]), True, 11.5)
    pdf.ln(3)
    text(9, color=mute)
    pdf.multi_cell(W, 4.8, "Amount in words: " + amount_in_words(d["total"]), new_x="LMARGIN", new_y="NEXT")
    paid = " · ".join(x for x in (d.get("paid_via") and "Paid via " + d["paid_via"], d.get("payment_ref") and "Ref: " + d["payment_ref"]) if x)
    if paid:
        pdf.multi_cell(W, 4.8, paid, new_x="LMARGIN", new_y="NEXT")

    # ── terms + signatory
    if d.get("terms"):
        pdf.ln(5)
        text(8, True, mute)
        pdf.cell(0, 4.5, "TERMS", new_x="LMARGIN", new_y="NEXT")
        text(8.5, color=mute)
        pdf.multi_cell(W, 4.4, d["terms"], new_x="LMARGIN", new_y="NEXT")
    pdf.ln(10)
    text(9)
    pdf.cell(W, 5, "For " + seller["name"], align="R", new_x="LMARGIN", new_y="NEXT")
    if d.get("signatory"):
        text(8.5, color=mute)
        pdf.cell(W, 4.6, d["signatory"], align="R", new_x="LMARGIN", new_y="NEXT")
    return bytes(pdf.output())


def build_register_pdf(shop: dict, period: str, rows: list, totals: dict, customers: list) -> bytes:
    """GST sales register for a period: one line per invoice with the tax split, totals, then a customer-wise summary.
    shop{name,gstin,address}; rows as produced by the server's invoice export (invoice_no, date, customer, phone, metal,
    grams, taxable, cgst, sgst, igst, total)."""
    pdf = _Pdf()
    pdf.footer_text = f"{shop.get('name', '')} · GST sales register · {period}"
    pdf.set_title(f"GST sales register {period}")
    pdf.set_author(shop.get("name", ""))
    pdf.add_page(orientation="L")
    W = pdf.w - 30
    ink, mute = (25, 25, 25), (105, 105, 105)

    def text(size, bold=False, color=ink):
        pdf.set_font("FreeSans", "B" if bold else "", size)
        pdf.set_text_color(*color)

    text(15, True)
    pdf.cell(W * 0.6, 7, shop.get("name", ""))
    text(13, True)
    pdf.cell(W * 0.4, 7, "GST SALES REGISTER", align="R", new_x="LMARGIN", new_y="NEXT")
    text(9, color=mute)
    pdf.cell(W * 0.6, 5, " · ".join(x for x in (shop.get("gstin") and "GSTIN: " + shop["gstin"], shop.get("address")) if x)[:150])
    pdf.cell(W * 0.4, 5, f"Period: {period} · {totals['count']} invoices", align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(4)

    cols = (("#", 0.04, "C"), ("Date", 0.08, "L"), ("Invoice no.", 0.13, "L"), ("Customer", 0.17, "L"), ("Phone", 0.09, "L"),
            ("Metal", 0.06, "L"), ("Qty (g)", 0.07, "R"), ("Taxable", 0.09, "R"), ("CGST", 0.065, "R"), ("SGST", 0.065, "R"),
            ("IGST", 0.065, "R"), ("Total", 0.075, "R"))

    def header():
        pdf.set_fill_color(244, 244, 244)
        text(8, True)
        for name, w, align in cols:
            pdf.cell(W * w, 7, name, border="TB", align=align, fill=True)
        pdf.ln()

    header()
    for i, r in enumerate(rows, 1):
        if pdf.get_y() > pdf.h - 24:
            pdf.add_page(orientation="L")
            header()
        text(8)
        vals = (str(i), r["date"], r["invoice_no"], r["customer"][:30], r["phone"], r["metal"], f"{float(r['grams']):.4f}",
                _inr(r["taxable"]), _inr(r["cgst"]), _inr(r["sgst"]), _inr(r["igst"]), _inr(r["total"]))
        for (name, w, align), v in zip(cols, vals):
            pdf.cell(W * w, 6, v, border="B", align=align)
        pdf.ln()
    text(8.5, True)
    tot_vals = ("", "", "", "TOTAL", "", "", f"{float(totals['gold_g']) + float(totals['silver_g']):.4f}", _inr(totals["taxable"]),
                _inr(totals["cgst"]), _inr(totals["sgst"]), _inr(totals["igst"]), _inr(totals["total"]))
    for (name, w, align), v in zip(cols, tot_vals):
        pdf.cell(W * w, 7, v, border="TB", align=align)
    pdf.ln(10)

    text(9, color=mute)
    pdf.multi_cell(W, 4.8, f"Gold {float(totals['gold_g']):.4f} g · Silver {float(totals['silver_g']):.4f} g · "
                           f"GST collected ₹ {_inr(totals['gst'])} · Invoice value ₹ {_inr(totals['total'])}", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(4)

    # customer-wise summary
    if pdf.get_y() > pdf.h - 50:
        pdf.add_page(orientation="L")
    text(11, True)
    pdf.cell(0, 7, "Customer-wise summary", new_x="LMARGIN", new_y="NEXT")
    ccols = (("Customer", 0.26, "L"), ("Phone", 0.12, "L"), ("Customer ID", 0.12, "L"), ("Invoices", 0.08, "R"), ("Gold (g)", 0.09, "R"),
             ("Silver (g)", 0.09, "R"), ("Taxable", 0.08, "R"), ("GST", 0.07, "R"), ("Total", 0.09, "R"))

    def cheader():
        pdf.set_fill_color(244, 244, 244)
        text(8, True)
        for name, w, align in ccols:
            pdf.cell(W * w, 7, name, border="TB", align=align, fill=True)
        pdf.ln()

    cheader()
    for c in customers:
        if pdf.get_y() > pdf.h - 24:
            pdf.add_page(orientation="L")
            cheader()
        text(8)
        vals = (c["customer"][:44], c["phone"], c["customer_id"], str(c["count"]), f"{float(c['gold_g']):.4f}", f"{float(c['silver_g']):.4f}",
                _inr(c["taxable"]), _inr(c["gst"]), _inr(c["total"]))
        for (name, w, align), v in zip(ccols, vals):
            pdf.cell(W * w, 6, v, border="B", align=align)
        pdf.ln()
    return bytes(pdf.output())


# ─── E-mail through the shop's own mailbox ─────────────────────────────────
class MailError(Exception):
    pass


def _one_line(v: str) -> str:
    return re.sub(r"[\r\n]+", " ", str(v or "")).strip()


def check_smtp_target(host: str, port: int, allow_local: bool = False):
    """The shop types the server name, so only real mail ports on public addresses are accepted."""
    host = (host or "").strip().lower()
    if not re.fullmatch(r"[a-z0-9]([a-z0-9.\-]{0,251}[a-z0-9])?", host) or "." not in host and not allow_local:
        raise MailError("Enter a valid mail server name, e.g. smtp.gmail.com")
    if int(port) not in SMTP_PORTS and not allow_local:
        raise MailError("Port must be 465 (SSL) or 587 (STARTTLS)")
    try:
        infos = socket.getaddrinfo(host, int(port), type=socket.SOCK_STREAM)
    except OSError:
        raise MailError(f"Mail server {host} was not found. Check the server name.")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not allow_local and (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified):
            raise MailError("This mail server address is not allowed")


def send_mail(cfg: dict, to: str, subject: str, text: str, html: str = "", attachments=(), allow_local: bool = False):
    """cfg: host, port, security (ssl|starttls|none), username, password, from_email, from_name, reply_to. Blocking: run it in a thread."""
    to = _one_line(to)
    if not EMAIL_RE.match(to):
        raise MailError("The customer's e-mail address is not valid")
    host, port, security = cfg["host"].strip(), int(cfg["port"]), cfg.get("security") or "starttls"
    check_smtp_target(host, port, allow_local)
    sender = _one_line(cfg.get("from_email") or cfg.get("username"))
    msg = EmailMessage()
    msg["From"] = formataddr((_one_line(cfg.get("from_name")), sender))
    msg["To"] = to
    msg["Subject"] = _one_line(subject)[:200]
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=sender.split("@")[-1] or None)
    if cfg.get("reply_to"):
        msg["Reply-To"] = _one_line(cfg["reply_to"])
    msg.set_content(text)
    if html:
        msg.add_alternative(html, subtype="html")
    for name, data, subtype in attachments:
        msg.add_attachment(data, maintype="application", subtype=subtype, filename=name)
    try:
        if security == "ssl":
            server = smtplib.SMTP_SSL(host, port, timeout=25, context=ssl.create_default_context())
        else:
            server = smtplib.SMTP(host, port, timeout=25)
        with server:
            server.ehlo()
            if security == "starttls":
                server.starttls(context=ssl.create_default_context())
                server.ehlo()
            if cfg.get("username"):
                server.login(cfg["username"], cfg.get("password") or "")
            server.send_message(msg)
    except smtplib.SMTPAuthenticationError:
        raise MailError("The mail server rejected the username or password. For Gmail or Zoho use an App Password, not your normal password.")
    except smtplib.SMTPRecipientsRefused:
        raise MailError(f"The mail server refused to deliver to {to}")
    except smtplib.SMTPSenderRefused:
        raise MailError(f"The mail server does not allow sending as {sender}. Use the same address as the login.")
    except (smtplib.SMTPException, ssl.SSLError) as e:
        raise MailError(f"The mail server reported an error: {str(e)[:160]}")
    except (OSError, socket.timeout) as e:
        raise MailError(f"Could not connect to {host}:{port} ({type(e).__name__}). Check the server name, port and SSL setting.")
