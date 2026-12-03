"""Microsoft Entra ID sign-in (backend-managed OIDC authorization code flow with PKCE) and logout.

The browser only ever sees redirects and cookies. Every failure ends as a redirect to the sign-in page with a
short `auth_error` code the UI turns into a message; details go to the server log (never tokens or secrets)."""
import logging
from datetime import datetime, timezone
from urllib.parse import urlencode

from fastapi import APIRouter, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import select

from app.core.config import settings
from app.core.deps import CurrentUser, Session, client_ip
from app.models import User
from app.services import oidc, sessions
from app.services.audit import audit

log = logging.getLogger("roomly.auth")
router = APIRouter(prefix="/api/auth", tags=["auth"])


def _to_app(path: str = "/", error: str | None = None, clear_login: bool = True) -> RedirectResponse:
    target = f"{settings.app_url.rstrip('/')}{path}"
    if error:
        target += "?" + urlencode({"auth_error": error})
    resp = RedirectResponse(target, status_code=303)
    resp.headers["Cache-Control"] = "no-store"
    if clear_login:
        sessions.clear_login_cookie(resp)
    return resp


@router.get("/microsoft/login")
async def microsoft_login(db: Session, next: str | None = None):
    if not settings.microsoft_configured:
        log.error("Microsoft sign-in requested but MS_CLIENT_SECRET (or tenant/client id) is not configured")
        return _to_app(error="unavailable", clear_login=False)
    try:
        state, browser, nonce, verifier = await sessions.start_transaction(db, next or "/")
        url = await oidc.authorization_url(state, nonce, verifier)
    except oidc.AuthError as exc:
        log.error("Microsoft login could not start: %s", exc)
        return _to_app(error="unavailable", clear_login=False)
    resp = RedirectResponse(url, status_code=302)
    resp.headers["Cache-Control"] = "no-store"
    sessions.set_login_cookie(resp, browser)
    return resp


@router.get("/microsoft/callback")
async def microsoft_callback(request: Request, db: Session, code: str | None = None, state: str | None = None,
                             error: str | None = None, error_description: str | None = None):
    ip = client_ip(request)
    if not settings.microsoft_configured:
        return _to_app(error="unavailable")
    browser = request.cookies.get(sessions.LOGIN_COOKIE)
    txn = await sessions.consume_transaction(db, state, browser) if state and browser else None
    if txn is None:
        log.warning("Microsoft callback rejected: unknown, expired, replayed or foreign login transaction (ip=%s)", ip)
        return _to_app(error="expired")
    if error:
        log.info("Microsoft returned error=%s", error)  # description can hold user input, so it is not logged
        return _to_app(error="cancelled" if error in ("access_denied", "consent_required") else "failed")
    if not code:
        return _to_app(error="failed")
    try:
        id_token = await oidc.exchange_code(code, txn.code_verifier)
        claims = await oidc.validate_id_token(id_token, txn.nonce)
    except oidc.AuthError as exc:
        log.warning("Microsoft sign-in rejected: %s", exc)
        return _to_app(error="failed")

    # Single-tenant sign-in is not authorisation: the directory holds staff of several companies and guests.
    # Only an employee whose (tenant, object id) pair has been approved in Roomly gets in.
    user = (await db.execute(select(User).where(
        User.tenant_id == claims["tid"], User.object_id == claims["oid"]))).scalar_one_or_none()
    if user is None or not user.active:
        log.warning("Microsoft sign-in denied: oid=%s is not an approved, active Roomly user", claims["oid"])
        return _to_app(error="denied")

    name = claims.get("name")
    mail = claims.get("email") or claims.get("preferred_username")
    if isinstance(name, str) and name.strip():
        user.name = name.strip()[:200]
    if isinstance(mail, str) and "@" in mail:
        user.email = mail.strip()[:320]
    user.last_login = datetime.now(timezone.utc)
    old = request.cookies.get(sessions.SESSION_COOKIE)
    if old:
        await sessions.revoke_session(db, old)  # rotate: a session held before login is dead
    token, csrf = await sessions.create_session(db, user, ip, request.headers.get("user-agent"))
    audit(db, user, "USER_LOGIN", f"Microsoft sign-in — Role: {user.role.value}", ip)
    await db.commit()
    resp = _to_app(txn.next_path)
    sessions.set_session_cookies(resp, token, csrf)
    return resp


@router.post("/logout")
async def logout(request: Request, response: Response, db: Session, user: CurrentUser):
    token = getattr(request.state, "auth_session_token", None)
    if token:
        await sessions.revoke_session(db, token)
        audit(db, user, "USER_LOGOUT", "Signed out", client_ip(request))
        await db.commit()
    sessions.clear_session_cookies(response)
    return {"success": True}
