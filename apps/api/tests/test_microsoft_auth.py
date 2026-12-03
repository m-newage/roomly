"""Microsoft Entra sign-in against a mocked OIDC provider (discovery, JWKS, token endpoint)."""
import base64
import hashlib
import json
import time
import uuid
from argparse import Namespace
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import pytest_asyncio
from joserfc import jwt
from joserfc.jwk import OctKey, RSAKey
from sqlalchemy import select, update

from app import cli
from app.core.config import settings
from app.db.session import SessionLocal
from app.models import AuditLog, AuthSession, LoginTransaction, User, UserRole
from app.services import oidc, sessions
from tests.conftest import make_user

TENANT = settings.ms_tenant_id
CLIENT = settings.ms_client_id
OTHER_TENANT = "11111111-2222-4333-8444-555555555555"
AUTHORITY = f"https://login.microsoftonline.com/{TENANT}"
ISSUER = f"{AUTHORITY}/v2.0"


class MockMicrosoft:
    """Plays login.microsoftonline.com for one tenant, with a signing key the tests control."""

    def __init__(self):
        self.key = RSAKey.generate_key(2048, {"kid": "test-key", "use": "sig", "alg": "RS256"})
        self.codes: dict[str, dict] = {}
        self.token_requests: list[dict] = []
        self.jwks_fetches = 0

    def jwks(self, key=None) -> dict:
        return {"keys": [(key or self.key).as_dict(private=False)]}

    def sign(self, claims: dict, key=None, alg="RS256", kid="test-key") -> str:
        return jwt.encode({"alg": alg, "kid": kid}, claims, key or self.key)

    def handler(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == f"{ISSUER}/.well-known/openid-configuration":
            return httpx.Response(200, json={
                "issuer": ISSUER, "authorization_endpoint": f"{AUTHORITY}/oauth2/v2.0/authorize",
                "token_endpoint": f"{AUTHORITY}/oauth2/v2.0/token", "jwks_uri": f"{AUTHORITY}/discovery/v2.0/keys"})
        if url == f"{AUTHORITY}/discovery/v2.0/keys":
            self.jwks_fetches += 1
            return httpx.Response(200, json=self.jwks())
        if url == f"{AUTHORITY}/oauth2/v2.0/token":
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            self.token_requests.append(form)
            entry = self.codes.pop(form.get("code", ""), None)  # a code works once, like the real thing
            if entry is None:
                return httpx.Response(400, json={"error": "invalid_grant"})
            challenge = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest()).rstrip(b"=").decode()
            if (challenge != entry["params"]["code_challenge"] or form.get("client_secret") != "test-client-secret-not-real"
                    or form.get("redirect_uri") != entry["params"]["redirect_uri"]):
                return httpx.Response(400, json={"error": "invalid_grant", "error_description": "PKCE/secret/redirect"})
            return httpx.Response(200, json={"token_type": "Bearer", "access_token": "graph-token", "expires_in": 3600,
                                             "id_token": entry["id_token"]})
        return httpx.Response(404)

    def claims(self, params: dict, object_id: str, **over) -> dict:
        t = int(time.time())
        c = {"iss": ISSUER, "aud": CLIENT, "tid": TENANT, "oid": object_id, "sub": "sub-" + object_id, "iat": t, "nbf": t,
             "exp": t + 3600, "nonce": params["nonce"], "name": "Asha Rao", "preferred_username": "asha@corp.example",
             "email": "asha@corp.example"}
        c.update(over)
        return {k: v for k, v in c.items() if v is not None}

    def issue(self, params: dict, object_id: str, *, key=None, alg="RS256", kid="test-key", **over) -> str:
        code = "code-" + uuid.uuid4().hex
        self.codes[code] = {"params": params, "id_token": self.sign(self.claims(params, object_id, **over), key, alg, kid)}
        return code


@pytest.fixture
def ms(monkeypatch):
    m = MockMicrosoft()
    oidc.reset_cache()
    monkeypatch.setattr(oidc, "transport", httpx.MockTransport(m.handler))
    yield m
    oidc.reset_cache()


async def approve(oid: str | None = None, role=UserRole.EMPLOYEE, tenant=TENANT, active=True, name="Old Name") -> User:
    async with SessionLocal() as s:
        u = User(name=name, domain_id=f"u-{uuid.uuid4().hex[:8]}", email="old@corp.example", role=role,
                 tenant_id=tenant, object_id=oid or str(uuid.uuid4()), active=active)
        s.add(u)
        await s.commit()
    return u


async def begin(client, next_path: str | None = None) -> dict:
    r = await client.get("/api/auth/microsoft/login", params={"next": next_path} if next_path else None)
    assert r.status_code == 302
    loc = urlparse(r.headers["location"])
    assert f"{loc.scheme}://{loc.netloc}{loc.path}" == f"{AUTHORITY}/oauth2/v2.0/authorize"
    return {k: v[0] for k, v in parse_qs(loc.query).items()}


async def finish(client, params: dict, code: str, state: str | None = None, **extra):
    q = {"code": code, "state": state or params["state"], **extra}
    return await client.get("/api/auth/microsoft/callback", params=q)


def error_of(resp) -> str:
    assert resp.status_code == 303, resp.text
    return parse_qs(urlparse(resp.headers["location"]).query).get("auth_error", [""])[0]


async def sign_in(client, ms, object_id: str, next_path=None, **over):
    params = await begin(client, next_path)
    return params, await finish(client, params, ms.issue(params, object_id, **over))


async def login_as(client, ms, role=UserRole.EMPLOYEE) -> tuple[User, dict]:
    u = await approve(role=role)
    _, r = await sign_in(client, ms, u.object_id)
    assert r.status_code == 303 and not error_of(r)
    return u, {"X-CSRF-Token": client.cookies.get(sessions.CSRF_COOKIE)}


# ── login start ──
async def test_login_redirect_uses_tenant_endpoint_pkce_state_nonce_and_basic_scopes(client, ms):
    r = await client.get("/api/auth/microsoft/login")
    p = {k: v[0] for k, v in parse_qs(urlparse(r.headers["location"]).query).items()}
    assert p["client_id"] == CLIENT and p["response_type"] == "code"
    assert p["scope"] == "openid profile email"
    assert p["code_challenge_method"] == "S256" and len(p["code_challenge"]) >= 43
    assert p["redirect_uri"] == "http://localhost:3000/api/auth/microsoft/callback"
    assert p["state"] and p["nonce"]
    assert "secret" not in r.headers["location"] and "code_verifier" not in r.headers["location"]
    cookie = r.headers["set-cookie"].lower()
    assert "roomly_login=" in cookie and "httponly" in cookie and "samesite=lax" in cookie
    assert "path=/api/auth/microsoft" in cookie


async def test_transaction_secrets_are_server_side_and_state_is_stored_hashed(client, ms):
    p = await begin(client)
    async with SessionLocal() as s:
        t = (await s.execute(select(LoginTransaction))).scalar_one()
    assert t.state_hash == sessions.sha256(p["state"]) and t.state_hash != p["state"]
    assert t.nonce == p["nonce"] and t.code_verifier and t.code_verifier not in json.dumps(p)


async def test_not_configured_fails_closed(client, ms, monkeypatch):
    from pydantic import SecretStr
    monkeypatch.setattr(settings, "ms_client_secret", SecretStr(""))
    r = await client.get("/api/auth/microsoft/login")
    assert r.status_code == 303 and error_of(r) == "unavailable"
    assert error_of(await client.get("/api/auth/microsoft/callback", params={"code": "x", "state": "y"})) == "unavailable"
    assert (await client.get("/api/auth/providers")).json()["microsoft"] is False


# ── success ──
async def test_successful_login_creates_session_and_updates_profile(client, ms):
    u = await approve()
    params, r = await sign_in(client, ms, u.object_id, next_path="/calendar")
    assert r.status_code == 303 and r.headers["location"] == "http://localhost:3000/calendar"
    set_cookies = " ".join(r.headers.get_list("set-cookie")).lower()
    assert "roomly_session=" in set_cookies and "httponly" in set_cookies
    me = (await client.get("/api/auth/me")).json()
    assert me["id"] == u.id and me["role"] == "EMPLOYEE"
    assert me["name"] == "Asha Rao" and me["email"] == "asha@corp.example"  # profile refreshed from the token
    tok = ms.token_requests[-1]
    assert tok["grant_type"] == "authorization_code" and tok["code_verifier"]  # PKCE verifier was sent
    async with SessionLocal() as s:
        assert (await s.execute(select(AuditLog).where(AuditLog.action == "USER_LOGIN"))).scalars().first()
        stored = (await s.execute(select(AuthSession))).scalar_one()
    assert stored.token_hash == sessions.sha256(client.cookies.get(sessions.SESSION_COOKIE))  # raw token is never stored


@pytest.mark.parametrize("nxt,expected", [
    ("/calendar", "/calendar"), ("/admin/users", "/admin/users"), ("//evil.example", "/"),
    ("https://evil.example", "/"), ("/\\evil.example", "/"), ("/calendar?x=1", "/"), ("/unknown", "/"),
    ("/%2f%2fevil", "/"), ("javascript:alert(1)", "/"), ("/adminx", "/")])
async def test_post_login_redirect_is_restricted_to_approved_paths(client, ms, nxt, expected):
    u = await approve()
    _, r = await sign_in(client, ms, u.object_id, next_path=nxt)
    assert r.headers["location"] == f"http://localhost:3000{expected}"


# ── token validation ──
@pytest.mark.parametrize("label,over", [
    ("wrong audience", {"aud": "00000000-0000-0000-0000-000000000000"}),
    ("wrong issuer", {"iss": f"https://login.microsoftonline.com/{OTHER_TENANT}/v2.0"}),
    ("wrong tenant claim", {"tid": OTHER_TENANT}),
    ("expired", {"exp": int(time.time()) - 3600}),
    ("not yet valid", {"nbf": int(time.time()) + 3600}),
    ("nonce mismatch", {"nonce": "attacker-nonce"}),
    ("missing nonce", {"nonce": None}),
    ("missing oid", {"oid": None}),
])
async def test_invalid_id_token_claims_are_rejected(client, ms, label, over):
    u = await approve()
    _, r = await sign_in(client, ms, u.object_id, **over)
    assert error_of(r) == "failed", label
    assert sessions.SESSION_COOKIE not in client.cookies


async def test_wrong_tenant_user_is_rejected_even_if_their_oid_is_approved(client, ms):
    u = await approve()
    _, r = await sign_in(client, ms, u.object_id, tid=OTHER_TENANT, iss=f"https://login.microsoftonline.com/{OTHER_TENANT}/v2.0")
    assert error_of(r) == "failed"


async def test_token_signed_with_an_unknown_key_is_rejected(client, ms):
    u = await approve()
    params = await begin(client)
    rogue = RSAKey.generate_key(2048, {"kid": "test-key"})
    assert error_of(await finish(client, params, ms.issue(params, u.object_id, key=rogue))) == "failed"


async def test_hmac_or_unsigned_tokens_cannot_bypass_signature_check(client, ms):
    u = await approve()
    params = await begin(client)
    code = ms.issue(params, u.object_id, key=OctKey.import_key("x" * 32), alg="HS256")
    assert error_of(await finish(client, params, code)) == "failed"


async def test_signing_key_rotation_refetches_jwks_once(client, ms):
    u = await approve()
    p1 = await begin(client)
    assert not error_of_ok(await finish(client, p1, ms.issue(p1, u.object_id)))
    ms.key = RSAKey.generate_key(2048, {"kid": "rotated", "use": "sig", "alg": "RS256"})
    p2 = await begin(client)
    r = await finish(client, p2, ms.issue(p2, u.object_id, kid="rotated"))
    assert not error_of_ok(r) and ms.jwks_fetches == 2


def error_of_ok(resp) -> str:
    return parse_qs(urlparse(resp.headers["location"]).query).get("auth_error", [""])[0]


async def test_token_endpoint_failure_is_reported_without_leaking_details(client, ms):
    u = await approve()
    params = await begin(client)
    r = await finish(client, params, "code-that-was-never-issued")
    assert error_of(r) == "failed" and "invalid_grant" not in r.headers["location"]


# ── state / transaction ──
async def test_state_mismatch_is_rejected(client, ms):
    u = await approve()
    params = await begin(client)
    assert error_of(await finish(client, params, ms.issue(params, u.object_id), state="forged-state")) == "expired"
    assert sessions.SESSION_COOKIE not in client.cookies


async def test_callback_cannot_be_replayed(client, ms):
    u = await approve()
    params = await begin(client)
    code = ms.issue(params, u.object_id)
    assert not error_of_ok(await finish(client, params, code))
    client.cookies.delete(sessions.SESSION_COOKIE)
    assert error_of(await finish(client, params, ms.issue(params, u.object_id))) == "expired"  # same state again
    async with SessionLocal() as s:
        assert len((await s.execute(select(AuthSession))).scalars().all()) == 1


async def test_expired_login_transaction_is_rejected(client, ms):
    u = await approve()
    params = await begin(client)
    async with SessionLocal() as s:
        await s.execute(update(LoginTransaction).values(expires_at=sessions.now() - sessions.timedelta(seconds=1)))
        await s.commit()
    assert error_of(await finish(client, params, ms.issue(params, u.object_id))) == "expired"


async def test_transaction_is_bound_to_the_initiating_browser(client, ms):
    u = await approve()
    params = await begin(client)  # victim's browser starts the login
    code = ms.issue(params, u.object_id)
    transport = httpx.ASGITransport(app=client._transport.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as attacker:  # no roomly_login cookie
        assert error_of(await finish(attacker, params, code)) == "expired"
    async with httpx.AsyncClient(transport=transport, base_url="http://test", cookies={sessions.LOGIN_COOKIE: "guess"}) as other:
        assert error_of(await finish(other, params, code)) == "expired"
    assert not error_of_ok(await finish(client, params, code))  # the right browser still succeeds


async def test_user_cancelling_at_microsoft_gets_a_cancelled_message(client, ms):
    params = await begin(client)
    r = await client.get("/api/auth/microsoft/callback", params={"error": "access_denied", "state": params["state"],
                                                                  "error_description": "user cancelled"})
    assert error_of(r) == "cancelled"


# ── approval ──
async def test_unapproved_directory_user_is_denied(client, ms):
    _, r = await sign_in(client, ms, str(uuid.uuid4()))
    assert error_of(r) == "denied" and sessions.SESSION_COOKIE not in client.cookies
    async with SessionLocal() as s:
        assert (await s.execute(select(AuthSession))).first() is None
        assert (await s.execute(select(User).where(User.object_id.is_not(None)))).first() is None  # nobody is auto-provisioned


async def test_same_oid_in_another_tenant_is_not_approved(client, ms):
    u = await approve(tenant=OTHER_TENANT)  # approved for a different tenant only
    _, r = await sign_in(client, ms, u.object_id)
    assert error_of(r) == "denied"


async def test_deactivated_user_is_denied_and_email_alone_never_grants_access(client, ms):
    u = await approve(active=False)
    assert error_of((await sign_in(client, ms, u.object_id))[1]) == "denied"
    await approve()  # approved employee with the e-mail address the attacker's token carries
    assert error_of((await sign_in(client, ms, str(uuid.uuid4()), email="old@corp.example"))[1]) == "denied"


# ── roles & live account state ──
async def test_role_enforcement_uses_current_database_role(client, ms):
    u, csrf = await login_as(client, ms, UserRole.EMPLOYEE)
    body = {"name": "N", "domainId": "new1", "email": "n@x.io", "role": "EMPLOYEE"}
    assert (await client.post("/api/users", json=body, headers=csrf)).status_code == 403
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.id == u.id).values(role=UserRole.ADMIN))
        await s.commit()
    assert (await client.post("/api/users", json=body, headers=csrf)).status_code == 201  # same session, new role, no re-login


async def test_deactivating_the_account_ends_access_immediately(client, ms):
    u, _ = await login_as(client, ms)
    assert (await client.get("/api/auth/me")).status_code == 200
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.id == u.id).values(active=False))
        await s.commit()
    assert (await client.get("/api/auth/me")).status_code == 401


# ── sessions ──
async def test_unauthenticated_me_is_401(client):
    assert (await client.get("/api/auth/me")).status_code == 401


async def test_session_absolute_expiry(client, ms):
    await login_as(client, ms)
    async with SessionLocal() as s:
        await s.execute(update(AuthSession).values(expires_at=sessions.now() - sessions.timedelta(seconds=1)))
        await s.commit()
    r = await client.get("/api/auth/me")
    assert r.status_code == 401 and "expired" in r.json()["error"]


async def test_session_idle_expiry(client, ms):
    await login_as(client, ms)
    async with SessionLocal() as s:
        await s.execute(update(AuthSession).values(
            last_seen_at=sessions.now() - sessions.timedelta(minutes=settings.session_idle_minutes + 1)))
        await s.commit()
    assert (await client.get("/api/auth/me")).status_code == 401


async def test_session_identifier_rotates_on_login(client, ms):
    u = await approve()
    _, r = await sign_in(client, ms, u.object_id)
    first = client.cookies.get(sessions.SESSION_COOKIE)
    _, r = await sign_in(client, ms, u.object_id)  # signing in again while holding a session
    second = client.cookies.get(sessions.SESSION_COOKIE)
    assert first != second
    async with SessionLocal() as s:
        old = (await s.execute(select(AuthSession).where(AuthSession.token_hash == sessions.sha256(first)))).scalar_one()
    assert old.revoked_at is not None
    stale = httpx.AsyncClient(transport=httpx.ASGITransport(app=client._transport.app), base_url="http://test",
                              cookies={sessions.SESSION_COOKIE: first})
    async with stale:
        assert (await stale.get("/api/auth/me")).status_code == 401


async def test_session_cookie_secure_flag_follows_configuration(client, ms, monkeypatch):
    u = await approve()
    monkeypatch.setattr(settings, "session_cookie_secure", True)
    _, r = await sign_in(client, ms, u.object_id)
    assert all("secure" in c.lower() for c in r.headers.get_list("set-cookie") if "roomly_session" in c)


# ── CSRF ──
async def test_csrf_protection_on_state_changing_requests(client, ms):
    _, csrf = await login_as(client, ms)
    assert (await client.get("/api/auth/me")).status_code == 200  # reads need no token
    assert (await client.put("/api/auth/profile", json={})).status_code == 403  # no token
    assert (await client.put("/api/auth/profile", json={}, headers={"X-CSRF-Token": "wrong"})).status_code == 403
    evil = {**csrf, "Origin": "https://evil.example"}
    assert (await client.put("/api/auth/profile", json={}, headers=evil)).status_code == 403  # right token, foreign origin
    ok = {**csrf, "Origin": "http://localhost:3000"}
    assert (await client.put("/api/auth/profile", json={}, headers=ok)).status_code == 200


async def test_csrf_token_of_another_session_is_useless(client, ms):
    await login_as(client, ms)
    other = await approve()
    transport = httpx.ASGITransport(app=client._transport.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c2:
        _, r = await sign_in(c2, ms, other.object_id)
        other_csrf = c2.cookies.get(sessions.CSRF_COOKIE)
    assert (await client.put("/api/auth/profile", json={}, headers={"X-CSRF-Token": other_csrf})).status_code == 403


# ── logout ──
async def test_logout_invalidates_the_session_everywhere(client, ms):
    _, csrf = await login_as(client, ms)
    token = client.cookies.get(sessions.SESSION_COOKIE)
    assert (await client.post("/api/auth/logout")).status_code == 403  # logout is CSRF-protected too
    r = await client.post("/api/auth/logout", headers=csrf)
    assert r.status_code == 200 and "max-age=0" in " ".join(r.headers.get_list("set-cookie")).lower()
    replay = httpx.AsyncClient(transport=httpx.ASGITransport(app=client._transport.app), base_url="http://test",
                               cookies={sessions.SESSION_COOKIE: token})
    async with replay:  # an attacker who copied the cookie earlier gets nothing
        assert (await replay.get("/api/auth/me")).status_code == 401
    async with SessionLocal() as s:
        assert (await s.execute(select(AuthSession))).scalar_one().revoked_at is not None


# ── password login flag ──
async def test_password_login_can_be_disabled(client, monkeypatch):
    u, headers = await make_user(UserRole.EMPLOYEE)
    assert (await client.get("/api/auth/me", headers=headers)).status_code == 200
    monkeypatch.setattr(settings, "password_login_enabled", False)
    assert (await client.get("/api/auth/me", headers=headers)).status_code == 401  # bearer tokens stop working
    r = await client.post("/api/auth/login", json={"domainId": u.domain_id, "password": "password123"})
    assert r.status_code == 403
    assert (await client.post("/api/auth/forgot-password", json={"identifier": "x"})).status_code == 403
    assert (await client.get("/api/auth/providers")).json()["password"] is False


def test_production_defaults_are_safe(monkeypatch):
    from app.core.config import Settings
    monkeypatch.delenv("PASSWORD_LOGIN_ENABLED")
    s = Settings(environment="production", jwt_secret="x" * 40, app_url="https://rooms.example.com")
    assert s.password_login_enabled is False and s.session_cookie_secure is True
    assert s.ms_redirect_uri == "https://rooms.example.com/api/auth/microsoft/callback"
    assert Settings(environment="production", jwt_secret="x" * 40, password_login_enabled=True).password_login_enabled is True


# ── management command ──
async def test_cli_provisions_the_initial_admin_who_can_then_sign_in(client, ms):
    oid = str(uuid.uuid4())
    await cli.approve(Namespace(object_id=oid, tenant_id=None, email="boss@corp.example", name="The Boss", role="ADMIN",
                                login_id=None, link_login_id=None))
    async with SessionLocal() as s:
        u = (await s.execute(select(User).where(User.object_id == oid))).scalar_one()
    assert u.role == UserRole.ADMIN and u.tenant_id == TENANT and u.manual_role
    _, r = await sign_in(client, ms, oid)
    assert not error_of_ok(r) and (await client.get("/api/auth/me")).json()["role"] == "ADMIN"


async def test_cli_rejects_the_application_id_and_links_existing_users(client):
    with pytest.raises(SystemExit):
        await cli.approve(Namespace(object_id=CLIENT, tenant_id=None, email="a@b.co", name="A", role="ADMIN",
                                    login_id=None, link_login_id=None))
    existing, _ = await make_user(UserRole.IT)
    oid = str(uuid.uuid4())
    await cli.approve(Namespace(object_id=oid, tenant_id=None, email=None, name=None, role=None,
                                login_id=None, link_login_id=existing.domain_id))
    async with SessionLocal() as s:
        u = await s.get(User, existing.id)
    assert u.object_id == oid and u.role == UserRole.IT  # role untouched when not given


async def test_cli_deactivate_revokes_sessions(client, ms):
    u, _ = await login_as(client, ms)
    await cli.deactivate(Namespace(object_id=u.object_id, tenant_id=None))
    assert (await client.get("/api/auth/me")).status_code == 401
