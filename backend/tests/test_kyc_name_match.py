"""KYC name matching: the PAN must belong to the Aadhaar holder. Spelling, initials and word order are forgiven, relatives are
not; KYC is approved automatically only when PAN and Aadhaar match; the panel keeps who approved or rejected.
Offline: in-memory SQLite + the app's routes. Run: python -m pytest -c NUL tests/test_kyc_name_match.py -v"""
import pytest

pytest.importorskip("aiosqlite")
from sqlalchemy import select  # noqa: E402
from test_security_fixes import OWNER, SHOP_HASH, run  # noqa: E402  (first: it sets the test environment for server)
import kyc_cashfree as ks  # noqa: E402
import server  # noqa: E402
from models import AuditLog, Customer  # noqa: E402

PAN = "RAKESH LAXMANBHAI CHOKSHI"
SHOP = {"Authorization": "Bearer " + server.make_token("j1", "jeweller", {"pv": server._pw_stamp(SHOP_HASH)}, days=1)}
SHOP_BY_MASTER = {"Authorization": "Bearer " + server.make_token("j1", "jeweller", {"imp": "a1", "msid": "t"}, days=1)}
CUST = {"Authorization": "Bearer " + server.make_token("c1", "customer", days=1)}


@pytest.mark.parametrize("pan,other", [
    (PAN, "Choksi Rakesh"),                                 # one letter less, surname first, no middle name
    (PAN, "Chokshi Rakesh Laxmanbhai"), (PAN, "Rakesh L Chokshi"), (PAN, "RakeshChokshi"),
    ("DINESHBHAI RAMESHBHAI VAGHELA", "Dinesh Vaghela"),
    ("TARUN PARIKH", "Parikh Tarun Bharatbhai"),
    ("DEEPAKKUMAR OMPRAKASH TEJWANI", "Deepak Kumar Tejwani"),
    ("MOHAMMED IRFAN SHAIKH", "Mohd Irfan Shaikh"),
    ("DEEPAK R PATEL", "Dipak Patel"), ("SANJAY AGARWAL", "Sanjay Agrawal"), ("PRITI J ZAVERI", "Preeti Jayesh Javeri"),
    ("S VENKATESH", "Venkatesh Subramanian"), ("RAJESH KUMAR", "Rajesh Kumar"),
])
def test_same_person_passes(pan, other):
    assert ks.name_match(pan, other) >= 0.6


@pytest.mark.parametrize("pan,other", [
    (PAN, "Nilesh Laxmanbhai Chokshi"),                     # brother
    ("BHARAT LAXMAN SHAH", "Bharati Laxman Shah"),          # sister
    ("KIRAN MAHESH PATEL", "Rina Mahesh Patel"),            # wife
    ("RAMESH KANTILAL SHAH", "Kantilal Ramesh Shah"),       # father and son
    ("RAMESH KANTILAL SHAH", "Shah Kantilal Ramesh"),
    ("BHARATBHAI PARIKH", "Parikh Tarun Bharatbhai"), ("LAXMANBHAI CHOKSHI", "Rakesh Laxmanbhai Chokshi"),
    ("PRIYA RAMESH SHAH", "Priya Amit Shah"),               # another father or husband
    ("RAMESH SHAH", "Rakesh Shah"), ("RITESH KUMAR SHAH", "Hitesh Kumar Shah"), ("AMIT PATEL", "Amit Patil"),
    ("RAJESH KUMAR", "Rajesh Kumar Gupta"), ("RAJESH KUMAR", "Kumar"), ("SUNIL", "Sunil"), ("R S", "Rina Shah"), (PAN, ""), ("", PAN),
])
def test_other_people_wait_for_review(pan, other):
    assert ks.name_match(pan, other) < 0.6


def test_app_name_must_be_on_the_pan():
    assert all(ks.name_fits(PAN, n) for n in ("", "Rakesh", "Rakesh Choksi", "Rakeshchokshi"))
    assert not any(ks.name_fits(PAN, n) for n in ("Nilesh Chokshi", "Rakesh Desai"))


@pytest.fixture
def cashfree(monkeypatch):
    """Cashfree answers with these names; `cf["pan"]` and `cf["aadhaar"]` can be changed per test."""
    cf = {"pan": PAN, "aadhaar": "Choksi Rakesh"}

    async def verify_pan(cfg, pan, name="", dob=""):
        return {"valid": True, "name": cf["pan"], "name_match": None, "dob_match": None, "category": "", "aadhaar_linked": False, "message": "", "trace": "1"}

    async def start(cfg, url, vid=""):
        return {"id": vid, "url": "https://digilocker.test", "status": ""}

    async def status(cfg, vid):
        return "authenticated"

    async def aadhaar(cfg, vid):
        return {"pending": False, "name": cf["aadhaar"], "dob": "01/01/1980", "gender": "M", "aadhaar_last4": "1234", "city": "", "state": "", "pincode": ""}

    for name, fn in (("verify_pan", verify_pan), ("digilocker_start", start), ("digilocker_status", status), ("digilocker_aadhaar", aadhaar)):
        monkeypatch.setattr(ks, name, fn)
    for k, v in {"enabled": True, "client_id": "x", "client_secret": "y", "mode": "sandbox", "auto_approve": True, "min_name_match": 0.6}.items():
        monkeypatch.setitem(server.KYC_CFG, k, v)
    return cf


async def _pan(c):
    r = await c.post("/api/kyc/pan", json={"pan": "ABCPV1234D"}, headers=CUST)
    assert r.status_code == 200, r.text
    return r.json()


async def _aadhaar(c):
    kid = (await c.post("/api/kyc/digilocker/start", json={}, headers=CUST)).json()["kid"]
    r = await c.post(f"/api/kyc/digilocker/{kid}/complete", headers=CUST)
    assert r.status_code == 200, r.text
    return r.json()


async def _app_name(S, first, last=""):
    async with S() as db:
        cu = await db.get(Customer, "c1")
        cu.first_name, cu.last_name = first, last
        await db.commit()


def test_spelling_difference_is_approved_only_after_aadhaar(cashfree):
    async def sc(c, S):
        await _app_name(S, "Gold")
        s = await _pan(c)
        assert s["kyc_status"] == "pending" and "verify Aadhaar" in s["note"] and "RAKESH" not in s["note"]
        s = await _aadhaar(c)
        assert s["kyc_status"] == "approved" and s["note"] == ""
        async with S() as db:
            cu = await db.get(Customer, "c1")
            assert (cu.first_name, cu.last_name) == ("Rakesh", "Laxmanbhai Chokshi")
            assert cu.kyc_data["reviewed_by"].startswith("Auto") and cu.kyc_data["auto"]["name_score"] == 0.8
    run(sc)


def test_typing_the_pan_holders_name_is_not_enough(cashfree):
    async def sc(c, S):
        await _app_name(S, "Rakesh", "Chokshi")
        assert (await _pan(c))["kyc_status"] == "pending"
    run(sc)


def test_brothers_pan_waits_and_both_names_are_in_the_note(cashfree):
    async def sc(c, S):
        cashfree["aadhaar"] = "Nilesh Laxmanbhai Chokshi"
        await _app_name(S, "Nilesh", "Chokshi")
        await _pan(c)
        s = await _aadhaar(c)
        assert s["kyc_status"] == "pending" and "Nilesh Laxmanbhai Chokshi" in s["note"] and PAN not in s["note"]
        row = (await c.get("/api/jeweller/kyc-queue", headers=SHOP)).json()[0]
        assert PAN in row["kyc"]["note"] and row["kyc"]["auto"]["name_score"] == 0.5
    run(sc)


def test_other_app_name_waits(cashfree):
    async def sc(c, S):
        await _app_name(S, "Rakesh", "Desai")
        await _pan(c)
        s = await _aadhaar(c)
        assert s["kyc_status"] == "pending" and "Rakesh Desai" in s["note"]
    run(sc)


@pytest.mark.parametrize("who,path,by", [
    (SHOP, "/api/jeweller/kyc/c1/decide", "O (shop)"),
    (SHOP_BY_MASTER, "/api/jeweller/kyc/c1/decide", "Master (opened the shop panel)"),
    (OWNER, "/api/master/v3/kyc/c1/decide", "Boss (Master)"),
])
@pytest.mark.parametrize("approve", [True, False])
def test_who_decided_is_saved(cashfree, who, path, by, approve):
    async def sc(c, S):
        await _app_name(S, "Gold")
        await _pan(c)
        r = await c.post(f"{path}?approve={str(approve).lower()}", headers=who)
        assert r.status_code == 200, r.text
        async with S() as db:  # read again from the database, not the object in memory
            cu = await db.get(Customer, "c1")
            assert cu.kyc_status == ("approved" if approve else "rejected")
            assert cu.kyc_data["reviewed_by"] == by and cu.kyc_data["reviewed_at"] and cu.kyc_data["note"] == ""
            assert cu.kyc_data["auto"]["pan"]["name"] == PAN
            assert cu.first_name == ("Rakesh" if approve else "Gold")
            log = (await db.execute(select(AuditLog).where(AuditLog.action.like("kyc.%")))).scalars().all()
            assert [x.action for x in log] == ["kyc.approved" if approve else "kyc.rejected"]
    run(sc)


# ─── Names in the panels ("Gold" used to stand in for a missing name) ───
def _names(rows):
    return {r["id"]: r["name"] for r in rows}


def test_missing_name_is_never_gold(cashfree):
    async def sc(c, S):
        await _app_name(S, "Gold")
        assert _names((await c.get("/api/jeweller/customers", headers=SHOP)).json())["c1"] == "Name not added"
        me = (await c.get("/api/me", headers=CUST)).json()
        assert me["name"] == "" and me["first_name"] == ""  # the app asks for a name on an empty first_name
        await _pan(c)
        for path, who in (("/api/jeweller/customers", SHOP), ("/api/jeweller/kyc-queue", SHOP), ("/api/master/v3/kyc", OWNER), ("/api/master/customers", OWNER)):
            r = await c.get(path, headers=who)
            assert r.status_code == 200, r.text
            row = next(x for x in r.json() if x["id"] == "c1")
            assert row["name"] == PAN.title(), path
            assert row["first_name"] == ""  # the review screen still shows that the app has no name
        # whoever typed the PAN does not get its holder's name as their own
        assert (await c.get("/api/me", headers=CUST)).json()["name"] == ""
    run(sc)


def test_own_name_wins_over_pan(cashfree):
    async def sc(c, S):
        await _app_name(S, "Rocky", "Choksi")
        await _pan(c)
        assert _names((await c.get("/api/jeweller/customers", headers=SHOP)).json())["c1"] == "Rocky Choksi"
    run(sc)
