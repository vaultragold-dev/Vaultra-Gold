# Unit tests for invoicing.py (invoice PDF, amount in words, financial year, mail-server checks). No network, no backend.
import os, sys
from datetime import datetime, timezone

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import invoicing as inv

DOC = {
    "title": "Tax Invoice", "invoice_no": "MVZ/26-27/00001", "date": datetime(2026, 11, 29, 18, 23, tzinfo=timezone.utc), "status": "completed",
    "place_of_supply": "Maharashtra",
    "seller": {"name": "MVZA Jewels Private Limited", "address": "12 MG Road, Fort, Mumbai 400001", "gstin": "27ABCDE1234F1Z5", "pan": "ABCDE1234F",
               "phone": "+91 9820012345", "email": "accounts@mvza.test"},
    "buyer": {"name": "John Doe", "phone": "9876543210", "email": "john@customer.test", "address": "", "customer_id": "VW12AB34CD", "pan": "XXXXXX234D"},
    "items": [{"desc": "Gold 24K 99.9% (digital)", "hsn": "7108", "qty": 0.683, "rate": 14202.0, "amount": 9700.0}],
    "taxable": 9700.0, "taxes": [("CGST", 150.0), ("SGST", 150.0)], "total": 10000.0,
    "paid_via": "UPI", "payment_ref": "pay_123", "terms": "Gold is held in your digital vault.", "signatory": "Authorised Signatory",
}


def test_invoice_pdf_is_a_one_page_pdf():
    pdf = inv.build_invoice_pdf(DOC)
    assert pdf[:5] == b"%PDF-" and pdf.rstrip().endswith(b"%%EOF") and 3000 < len(pdf) < 400000
    assert b"/Count 1" in pdf
    # a rupee sign, a long shop name and missing optional fields must not break the layout
    long_doc = {**DOC, "seller": {**DOC["seller"], "name": "Shree Mahalaxmi Gold & Diamond Jewellers Private Limited (Zaveri Bazaar Branch)", "pan": "", "email": ""},
                "buyer": {"name": "A", "phone": "", "email": "", "address": "", "customer_id": "", "pan": ""}, "taxes": [], "terms": "", "payment_ref": ""}
    assert inv.build_invoice_pdf(long_doc)[:5] == b"%PDF-"


@pytest.mark.parametrize("amount,words", [
    (0, "Rupees Zero Only"), (1, "Rupees One Only"), (19, "Rupees Nineteen Only"), (10000, "Rupees Ten Thousand Only"),
    (123456.5, "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Fifty Paise Only"),
    (10000000, "Rupees One Crore Only"), (99.99, "Rupees Ninety Nine and Ninety Nine Paise Only"), (2500.05, "Rupees Two Thousand Five Hundred and Five Paise Only"),
])
def test_amount_in_words(amount, words):
    assert inv.amount_in_words(amount) == words


def test_indian_grouping_and_financial_year():
    assert inv._inr(1234567.891) == "12,34,567.89" and inv._inr(999) == "999.00" and inv._inr(100000) == "1,00,000.00" and inv._inr(-1500) == "-1,500.00"
    assert inv.fy_label(datetime(2026, 3, 31, 12, tzinfo=timezone.utc)) == "25-26"
    assert inv.fy_label(datetime(2026, 4, 1, 12, tzinfo=timezone.utc)) == "26-27"
    assert inv.fy_label(datetime(2026, 3, 31, 19, 0, tzinfo=timezone.utc)) == "26-27"  # already 1 April in India
    assert inv.gst_state("27ABCDE1234F1Z5") == "Maharashtra" and inv.gst_state("99ABCDE1234F1Z5") == "" and inv.gst_state("") == ""
    assert inv.GSTIN_RE.match("27ABCDE1234F1Z5") and not inv.GSTIN_RE.match("27ABCDE1234F1Z")


def test_mail_server_must_be_a_public_host_on_a_mail_port():
    for host, port in (("127.0.0.1", 587), ("localhost", 587), ("10.0.0.5", 465), ("169.254.169.254", 587), ("smtp.gmail.com", 22), ("bad host", 587), ("", 587)):
        with pytest.raises(inv.MailError):
            inv.check_smtp_target(host, port)
    inv.check_smtp_target("127.0.0.1", 8025, allow_local=True)  # tests only


def test_send_mail_rejects_bad_recipient_and_header_injection():
    cfg = {"host": "127.0.0.1", "port": 587, "security": "starttls", "username": "a@b.test", "password": "x", "from_email": "a@b.test", "from_name": "Shop\r\nBcc: evil@x.test"}
    with pytest.raises(inv.MailError):
        inv.send_mail(cfg, "not-an-address", "Hi", "body")
    with pytest.raises(inv.MailError):  # stopped by the host check before anything is sent
        inv.send_mail(cfg, "c@d.test", "Hi\r\nBcc: evil@x.test", "body")
    assert inv._one_line("Shop\r\nBcc: evil@x.test") == "Shop Bcc: evil@x.test"
