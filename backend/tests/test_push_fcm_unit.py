# Unit tests for push_fcm.py (Firebase Cloud Messaging sender). No network: Google's answers are replayed through a mock transport.
import asyncio, json, os, sys

import httpx, jwt, pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import push_fcm as push

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
SA_FILE = json.dumps({"type": "service_account", "project_id": "mvza-gold", "private_key_id": "abc", "private_key": PEM,
                      "client_email": "firebase-adminsdk@mvza-gold.iam.gserviceaccount.com", "token_uri": "https://evil.example/token"})
GS_FILE = json.dumps({"project_info": {"project_number": "1", "project_id": "mvza-gold"},
                      "client": [{"client_info": {"mobilesdk_app_id": "1:1:android:abc", "android_client_info": {"package_name": "in.mvzajewels.gold"}}}]})
RealClient = httpx.AsyncClient


def run(monkeypatch, handler, coro_fn):
    seen = []

    def transport(request):
        seen.append(request)
        status, body = handler(request)
        return httpx.Response(status, json=body)

    monkeypatch.setattr(push.httpx, "AsyncClient", lambda **kw: RealClient(transport=httpx.MockTransport(transport)))
    push._TOKENS.clear()
    return asyncio.run(coro_fn()), seen


def google(send_status=200, send_body=None):
    def handler(q):
        if str(q.url) == push.TOKEN_URL:
            return 200, {"access_token": "ya29.test", "expires_in": 3600}
        return send_status, send_body if send_body is not None else {"name": "projects/mvza-gold/messages/1"}
    return handler


def test_service_account_file_is_checked_and_trimmed():
    sa = push.parse_service_account(SA_FILE)
    assert set(sa) == {"project_id", "client_email", "private_key"}  # token_uri from the file is never used
    for bad in ("not json", "{}", json.dumps({"type": "service_account", "project_id": "p", "client_email": "e", "private_key": "not a key"}),
                GS_FILE, json.dumps({"type": "authorized_user", "project_id": "p", "client_email": "e", "private_key": PEM})):
        with pytest.raises(push.PushError):
            push.parse_service_account(bad)


def test_google_services_file_must_match_the_app_package():
    assert push.parse_google_services(GS_FILE, "in.mvzajewels.gold") == {"project_id": "mvza-gold", "packages": ["in.mvzajewels.gold"]}
    with pytest.raises(push.PushError) as e:
        push.parse_google_services(GS_FILE, "com.other.app")
    assert "com.other.app" in str(e.value) and "in.mvzajewels.gold" in str(e.value)
    for bad in ("nope", "{}", SA_FILE, json.dumps({"project_info": {"project_id": "p"}, "client": []})):
        with pytest.raises(push.PushError):
            push.parse_google_services(bad)


def test_send_signs_a_google_token_request_and_posts_the_message(monkeypatch):
    sa = push.parse_service_account(SA_FILE)
    out, seen = run(monkeypatch, google(), lambda: push.send(sa, "device-token-1", "Diwali offer", "Zero making charges", {"type": "message", "n": 5}))
    assert out == "sent" and len(seen) == 2
    tok, msg = seen
    assert str(tok.url) == push.TOKEN_URL and "evil.example" not in str(tok.url)
    form = dict(x.split("=", 1) for x in tok.content.decode().split("&"))
    claims = jwt.decode(form["assertion"], KEY.public_key(), algorithms=["RS256"], audience="https://oauth2.googleapis.com/token")
    assert claims["iss"] == sa["client_email"] and claims["scope"] == push.SCOPE and claims["exp"] - claims["iat"] == 3600
    assert str(msg.url) == "https://fcm.googleapis.com/v1/projects/mvza-gold/messages:send" and msg.headers["authorization"] == "Bearer ya29.test"
    body = json.loads(msg.content)
    assert body["validate_only"] is False and body["message"]["token"] == "device-token-1"
    assert body["message"]["notification"] == {"title": "Diwali offer", "body": "Zero making charges"} and body["message"]["data"] == {"type": "message", "n": "5"}


def test_access_token_is_reused(monkeypatch):
    sa = push.parse_service_account(SA_FILE)

    async def twice():
        await push.send(sa, "t1", "a", "b")
        await push.send(sa, "t2", "a", "b")
    _, seen = run(monkeypatch, google(), twice)
    assert sum(1 for q in seen if str(q.url) == push.TOKEN_URL) == 1 and len(seen) == 3


@pytest.mark.parametrize("status,body,expected", [
    (404, {"error": {"code": 404, "message": "Requested entity was not found.", "status": "NOT_FOUND", "details": [{"errorCode": "UNREGISTERED"}]}}, "gone"),
    (400, {"error": {"code": 400, "message": "The registration token is not a valid FCM registration token", "status": "INVALID_ARGUMENT", "details": [{"errorCode": "INVALID_ARGUMENT"}]}}, "gone"),
])
def test_dead_phone_tokens_are_reported_as_gone(monkeypatch, status, body, expected):
    sa = push.parse_service_account(SA_FILE)
    out, _ = run(monkeypatch, google(status, body), lambda: push.send(sa, "old-token", "a", "b"))
    assert out == expected


@pytest.mark.parametrize("status,body,code", [
    (403, {"error": {"code": 403, "message": "Firebase Cloud Messaging API has not been used in project 1 before or it is disabled.", "status": "PERMISSION_DENIED"}}, "forbidden"),
    (401, {"error": {"code": 401, "message": "Request had invalid authentication credentials.", "status": "UNAUTHENTICATED"}}, "auth"),
    (503, {"error": {"code": 503, "message": "The service is currently unavailable.", "status": "UNAVAILABLE"}}, "retry"),
    (429, {"error": {"code": 429, "message": "Quota exceeded", "status": "RESOURCE_EXHAUSTED"}}, "retry"),
])
def test_setup_and_temporary_errors_are_told_apart(monkeypatch, status, body, code):
    sa = push.parse_service_account(SA_FILE)
    with pytest.raises(push.PushError) as e:
        run(monkeypatch, google(status, body), lambda: push.send(sa, "token", "a", "b"))
    assert e.value.code == code


def test_check_passes_when_google_accepts_the_key_and_fails_when_it_does_not(monkeypatch):
    sa = push.parse_service_account(SA_FILE)
    invalid_token = {"error": {"code": 400, "message": "The registration token is not a valid FCM registration token", "status": "INVALID_ARGUMENT"}}
    _, seen = run(monkeypatch, google(400, invalid_token), lambda: push.check(sa))
    assert json.loads(seen[1].content)["validate_only"] is True  # nobody is notified by the check
    with pytest.raises(push.PushError):
        run(monkeypatch, lambda q: (400, {"error": "invalid_grant", "error_description": "Invalid JWT Signature."}), lambda: push.check(sa))
    with pytest.raises(push.PushError) as e:
        run(monkeypatch, google(403, {"error": {"code": 403, "message": "disabled", "status": "PERMISSION_DENIED"}}), lambda: push.check(sa))
    assert "Cloud Messaging" in str(e.value)
