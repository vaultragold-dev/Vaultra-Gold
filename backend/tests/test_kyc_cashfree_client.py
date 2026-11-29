# Unit tests for the Cashfree Secure ID client (kyc_cashfree.py). No network and no backend needed:
# Cashfree's documented responses are replayed through an httpx mock transport.
import asyncio, base64, json, os, sys

import httpx, pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import kyc_cashfree as ks

CFG = {"mode": "sandbox", "client_id": "CF_TEST_ID", "client_secret": "cfsk_ma_test_x", "public_key": "", "pan_api": "auto"}
RealClient = httpx.AsyncClient


def run(monkeypatch, handler, coro_fn):
    """Runs coro_fn() with every Cashfree call answered by handler(request) -> (status, json)."""
    seen = []

    def transport(request):
        seen.append(request)
        status, body = handler(request)
        return httpx.Response(status, json=body)

    monkeypatch.setattr(ks.httpx, "AsyncClient", lambda **kw: RealClient(transport=httpx.MockTransport(transport)))
    return asyncio.run(coro_fn()), seen


def test_pan_only_returns_registered_name(monkeypatch):
    # responses as returned by the Cashfree sandbox
    ok = {"pan": "ABCPV1234D", "type": "Individual", "reference_id": 1475116, "name_provided": "", "registered_name": "JOHN DOE", "father_name": "", "valid": True, "message": "PAN verified successfully"}
    r, seen = run(monkeypatch, lambda q: (200, ok), lambda: ks.verify_pan(CFG, "ABCPV1234D"))
    assert str(seen[0].url) == "https://sandbox.cashfree.com/verification/pan" and json.loads(seen[0].content) == {"pan": "ABCPV1234D"}
    assert r["valid"] and r["name"] == "JOHN DOE" and r["name_match"] is None and r["category"] == "Individual" and r["trace"] == "1475116"
    r, _ = run(monkeypatch, lambda q: (200, {"pan": "DEFPV0126D", "reference_id": 1475121, "valid": False, "message": "Invalid PAN"}), lambda: ks.verify_pan(CFG, "DEFPV0126D"))
    assert not r["valid"] and r["name"] == "" and r["message"] == "Invalid PAN"
    _, seen = run(monkeypatch, lambda q: (200, ok), lambda: ks.verify_pan(CFG, "ABCPV1234D", "John Doe"))  # a name without DOB is not enough for PAN Lite
    assert seen[0].url.path.endswith("/pan")


def test_pan_lite_sends_iso_dob_and_maps_result(monkeypatch):
    ok = {"reference_id": 12345, "verification_id": "x", "pan": "ABCPV1234D", "name": "JOHN DOE", "dob": "1993-06-30", "name_match": "Y",
          "dob_match": "Y", "pan_status": "E", "status": "VALID", "aadhaar_seeding_status": "Y", "aadhaar_seeding_status_desc": "Aadhaar is linked to PAN"}
    r, seen = run(monkeypatch, lambda q: (200, ok), lambda: ks.verify_pan(CFG, "ABCPV1234D", "John Doe", "30/06/1993"))
    req = seen[0]
    body = json.loads(req.content)
    assert str(req.url) == "https://sandbox.cashfree.com/verification/pan-lite"
    assert body["dob"] == "1993-06-30" and body["pan"] == "ABCPV1234D" and len(body["verification_id"]) <= 50
    assert req.headers["x-client-id"] == "CF_TEST_ID" and "x-cf-signature" not in req.headers
    assert r["valid"] and r["name_match"] is True and r["dob_match"] is True and r["aadhaar_linked"] and r["trace"] == "12345"


def test_pan_lite_mismatch_and_invalid(monkeypatch):
    r, _ = run(monkeypatch, lambda q: (200, {"status": "VALID", "name_match": "N", "dob_match": "Y"}), lambda: ks.verify_pan(CFG, "ABCPV1234D", "Someone Else", "30/06/1993"))
    assert r["valid"] and r["name_match"] is False
    r, _ = run(monkeypatch, lambda q: (200, {"status": "INVALID", "name_match": None, "dob_match": None}), lambda: ks.verify_pan(CFG, "DEFPV0126D", "John Doe", "30/06/1993"))
    assert not r["valid"] and r["name_match"] is None


def test_setup_problems_are_hidden_from_customers(monkeypatch):
    blocked = {"type": "authentication_error", "code": "ip_validation_failed", "message": "IP not whitelisted. Your current ip is 1.2.3.4."}
    with pytest.raises(ks.KycError) as e:
        run(monkeypatch, lambda q: (403, blocked), lambda: ks.verify_pan(CFG, "ABCPV1234D", "John Doe", "30/06/1993"))
    assert e.value.status == 503 and "1.2.3.4" not in str(e.value) and "1.2.3.4" in e.value.admin
    with pytest.raises(ks.KycError) as e:
        run(monkeypatch, lambda q: (422, {"type": "validation_error", "code": "insufficient_balance", "message": "Insufficient balance"}), lambda: ks.bank_rpd_start(CFG, "kid-1"))
    assert e.value.status == 503


def test_signature_header_decrypts_to_client_id_and_time(monkeypatch):
    priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = priv.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    _, seen = run(monkeypatch, lambda q: (200, {"status": "PENDING"}), lambda: ks.digilocker_status({**CFG, "public_key": pem}, "kid-1"))
    plain = priv.decrypt(base64.b64decode(seen[0].headers["x-cf-signature"]),
                         padding.OAEP(mgf=padding.MGF1(hashes.SHA1()), algorithm=hashes.SHA1(), label=None)).decode()
    cid, ts = plain.split(".")
    assert cid == "CF_TEST_ID" and ts.isdigit()
    with pytest.raises(ks.KycError) as e:
        run(monkeypatch, lambda q: (200, {}), lambda: ks.digilocker_status({**CFG, "public_key": "not a key"}, "kid-1"))
    assert e.value.status == 503


def test_digilocker_flow(monkeypatch):
    def handler(q):
        if q.method == "POST":
            b = json.loads(q.content)
            return 200, {"verification_id": b["verification_id"], "reference_id": 9, "url": "https://verification.cashfree.com/dgl?shortCode=x", "status": "PENDING"}
        if q.url.path.endswith("/digilocker"):
            return 200, {"status": "AUTHENTICATED", "verification_id": "kid-1"}
        return 200, {"status": "SUCCESS", "uid": "xxxxxxxx5647", "name": "John Doe", "dob": "02-02-1995", "gender": "M",
                     "split_address": {"dist": "Bengaluru", "state": "Karnataka", "pincode": 560001, "vtc": "Bengaluru"}}
    start, seen = run(monkeypatch, handler, lambda: ks.digilocker_start(CFG, "https://shop.example/api/kyc/cashfree/callback?kid=kid-1", vid="kid-1"))
    sent = json.loads(seen[0].content)
    assert start["id"] == "kid-1" and start["url"].startswith("https://") and sent["document_requested"] == ["AADHAAR"] and sent["redirect_url"].endswith("kid=kid-1")
    _, seen = run(monkeypatch, handler, lambda: ks.digilocker_start(CFG, "http://localhost:8001/cb", vid="kid-2"))
    assert "redirect_url" not in json.loads(seen[0].content)  # Cashfree refuses http redirects
    st, _ = run(monkeypatch, handler, lambda: ks.digilocker_status(CFG, "kid-1"))
    a, seen = run(monkeypatch, handler, lambda: ks.digilocker_aadhaar(CFG, "kid-1"))
    assert st == "authenticated" and seen[0].url.path.endswith("/digilocker/document/AADHAAR")
    assert a == {"pending": False, "name": "John Doe", "dob": "02-02-1995", "gender": "M", "aadhaar_last4": "5647", "city": "Bengaluru", "state": "Karnataka", "pincode": "560001"}
    a, _ = run(monkeypatch, lambda q: (202, {"code": "validation_pending", "message": "Validation in process check after some time"}), lambda: ks.digilocker_aadhaar(CFG, "kid-1"))
    assert a == {"pending": True}
    with pytest.raises(ks.KycError):
        run(monkeypatch, lambda q: (200, {"status": "AADHAAR_NOT_LINKED", "message": "Aadhaar not linked"}), lambda: ks.digilocker_aadhaar(CFG, "kid-1"))


def test_reverse_penny_drop(monkeypatch):
    created = {"verification_id": "kid-1", "ref_id": 49, "valid_upto": "2026-11-29 22:10:00", "upi_link": "upi://pay?pa=cf@upi&am=1.00", "gpay": "tez://upi/pay?pa=cf@upi",
               "phonepe": "phonepe://pay?pa=cf@upi", "paytm": "paytmmp://pay?pa=cf@upi", "bhim": "bhim://pay?pa=cf@upi", "qr_code": "iVBORw0KGgo="}
    r, seen = run(monkeypatch, lambda q: (200, created), lambda: ks.bank_rpd_start(CFG, vid="kid-1"))
    assert json.loads(seen[0].content) == {"verification_id": "kid-1"} and r["id"] == "kid-1" and r["hosted_url"] == ""
    assert set(r["pay"]) == set(ks.PAY_KEYS) and r["pay"]["upi_link"].startswith("upi://")
    paid = {"bank_account": "026291800001191", "ifsc": "YESB0000262", "upi": "success@upi", "name_at_bank": "BHARATHTEST GKUMARUT", "verification_id": "kid-1",
            "ref_id": "49", "utr": "49", "status": "SUCCESS", "reversal_status": "PENDING", "account_type": "SAVINGS"}
    p, seen = run(monkeypatch, lambda q: (200, paid), lambda: ks.bank_rpd_status(CFG, "kid-1"))
    assert seen[0].url.path.endswith("/remitter/status") and seen[0].url.params["verification_id"] == "kid-1"
    assert p["success"] and not p["failed"] and p["name"] == "BHARATHTEST GKUMARUT" and p["account_masked"] == "XXXXXXXXXXX1191" and p["ifsc"] == "YESB0000262"
    for status, failed in (("CREATED", False), ("EXPIRED", True), ("FAILURE", True)):
        p = ks.parse_rpd({"status": status, "verification_id": "kid-1"})
        assert not p["success"] and p["failed"] is failed


def test_ping(monkeypatch):
    ok, _ = run(monkeypatch, lambda q: (404, {"type": "not_found_error", "code": "verification_id_value_invalid", "message": "not found"}), lambda: ks.ping(CFG))
    assert ok is True
    with pytest.raises(ks.KycError) as e:
        run(monkeypatch, lambda q: (401, {"type": "authentication_error", "code": "authentication_failed", "message": "Invalid clientId and clientSecret combination"}), lambda: ks.ping(CFG))
    assert "Invalid clientId" in e.value.admin
    with pytest.raises(ks.KycError):
        asyncio.run(ks.ping({**CFG, "client_secret": ""}))


def test_name_match_and_mask():
    assert ks.name_match("NIRAJ ASWANI", "Mr. Niraj Aswani") == 1.0
    assert ks.name_match("N Aswani", "Niraj Aswani") >= 0.6
    assert ks.name_match("John Doe", "Jane Roe") == 0.0
    assert ks.mask("ABCPV1234D") == "XXXXXX234D" and ks.mask("") == ""
