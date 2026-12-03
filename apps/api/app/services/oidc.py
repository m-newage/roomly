"""Microsoft Entra ID OpenID Connect: tenant-specific discovery, authorization URL, code exchange, ID token validation.

Uses Authlib for the OAuth 2.0 client (authorization code + PKCE S256) and joserfc (Authlib's JOSE
library) to verify the ID token signature and claims. Microsoft access/refresh tokens are discarded:
Roomly only needs to know who signed in. No secret is ever logged.
"""
import logging
import time
from dataclasses import dataclass

import httpx
from authlib.integrations.httpx_client import AsyncOAuth2Client
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet

from app.core.config import settings

log = logging.getLogger("roomly.auth")

AUTHORITY_HOST = "https://login.microsoftonline.com"
SCOPE = "openid profile email"  # basic sign-in only. No Graph, mail, calendar or Teams permissions.
_CACHE_SECONDS = 3600

# Tests replace this with an httpx.MockTransport that plays Microsoft.
transport: httpx.AsyncBaseTransport | None = None


class AuthError(Exception):
    """`code` is what the browser is told: unavailable | cancelled | expired | denied | failed."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(detail or code)
        self.code = code


@dataclass
class _Cache:
    value: dict | None = None
    at: float = 0.0


_metadata = _Cache()
_jwks = _Cache()


def reset_cache() -> None:
    _metadata.value = _jwks.value = None


def _tenant() -> str:
    return settings.ms_tenant_id


def expected_issuer() -> str:
    return f"{AUTHORITY_HOST}/{_tenant()}/v2.0"


def _http() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=transport, timeout=10, follow_redirects=False)


async def _get_json(url: str) -> dict:
    async with _http() as c:
        r = await c.get(url)
        r.raise_for_status()
        return r.json()


async def get_metadata() -> dict:
    now = time.monotonic()
    if _metadata.value is not None and now - _metadata.at < _CACHE_SECONDS:
        return _metadata.value
    try:
        meta = await _get_json(f"{expected_issuer()}/.well-known/openid-configuration")
    except (httpx.HTTPError, ValueError) as exc:
        raise AuthError("failed", f"discovery failed: {type(exc).__name__}") from exc
    prefix = f"{AUTHORITY_HOST}/{_tenant()}/"
    if meta.get("issuer") != expected_issuer():
        raise AuthError("failed", "discovery issuer does not match the configured tenant")
    for key in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
        if not str(meta.get(key, "")).startswith(prefix):
            raise AuthError("failed", f"discovery {key} is not a tenant endpoint")
    _metadata.value, _metadata.at = meta, now
    return meta


async def get_jwks(force: bool = False) -> dict:
    now = time.monotonic()
    if not force and _jwks.value is not None and now - _jwks.at < _CACHE_SECONDS:
        return _jwks.value
    meta = await get_metadata()
    try:
        keys = await _get_json(meta["jwks_uri"])
    except (httpx.HTTPError, ValueError) as exc:
        raise AuthError("failed", f"jwks fetch failed: {type(exc).__name__}") from exc
    _jwks.value, _jwks.at = keys, now
    return keys


def _oauth_client() -> AsyncOAuth2Client:
    return AsyncOAuth2Client(
        client_id=settings.ms_client_id,
        client_secret=settings.ms_client_secret.get_secret_value(),
        scope=SCOPE,
        redirect_uri=settings.ms_redirect_uri,
        code_challenge_method="S256",
        token_endpoint_auth_method="client_secret_post",
        transport=transport,
        timeout=10,
    )


async def authorization_url(state: str, nonce: str, code_verifier: str) -> str:
    meta = await get_metadata()
    async with _oauth_client() as client:
        url, _ = client.create_authorization_url(
            meta["authorization_endpoint"], state=state, nonce=nonce, code_verifier=code_verifier,
            response_mode="query",
        )
    return url


async def exchange_code(code: str, code_verifier: str) -> str:
    """Trade the authorization code (plus PKCE verifier) for tokens and return the raw ID token."""
    meta = await get_metadata()
    try:
        async with _oauth_client() as client:
            token = await client.fetch_token(
                meta["token_endpoint"], code=code, code_verifier=code_verifier, grant_type="authorization_code")
    except Exception as exc:  # Authlib and httpx raise several types. Never include the response body: it may echo secrets
        raise AuthError("failed", f"code exchange failed: {type(exc).__name__}") from exc
    id_token = token.get("id_token")
    if not id_token:
        raise AuthError("failed", "token response had no id_token")
    return id_token


async def validate_id_token(id_token: str, nonce: str, now: int | None = None) -> dict:
    """Verify signature (RS256 only), issuer, audience, exp/nbf/iat, nonce and tenant. Returns the claims."""
    async def check(keys: dict) -> dict:
        decoded = jwt.decode(id_token, KeySet.import_key_set(keys), algorithms=["RS256"])
        registry = jwt.JWTClaimsRegistry(
            now=now, leeway=60,
            iss={"essential": True, "value": expected_issuer()},
            aud={"essential": True, "value": settings.ms_client_id},
            exp={"essential": True}, iat={"essential": True}, nbf={},
            nonce={"essential": True, "value": nonce},
            tid={"essential": True, "value": settings.ms_tenant_id},
            oid={"essential": True}, sub={"essential": True},
        )
        registry.validate(decoded.claims)
        return decoded.claims

    try:
        try:
            claims = await check(await get_jwks())
        except JoseError as exc:
            # Microsoft rotates signing keys. If the key id is unknown, refetch once before giving up.
            if "kid" in str(exc).lower() or "key" in str(exc).lower():
                claims = await check(await get_jwks(force=True))
            else:
                raise
    except AuthError:
        raise
    except (JoseError, ValueError, KeyError, TypeError) as exc:
        raise AuthError("failed", f"id_token rejected: {type(exc).__name__}: {exc}") from exc
    return claims
