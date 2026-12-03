"""Opaque server-side sessions and one-time Microsoft login transactions. Everything lives in PostgreSQL,
so any number of API workers share it. Only SHA-256 hashes of cookie values are stored."""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import Response
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models import AuthSession, LoginTransaction, User

SESSION_COOKIE = "roomly_session"
CSRF_COOKIE = "roomly_csrf"
LOGIN_COOKIE = "roomly_login"
LOGIN_COOKIE_PATH = "/api/auth/microsoft"
_TOUCH_EVERY = timedelta(seconds=60)

# Where a login may send the browser afterwards. Path only: never a host, scheme or query.
ALLOWED_NEXT = ("/", "/calendar", "/my-bookings", "/room-requests", "/admin", "/reports",
                "/admin-services", "/all-bookings", "/it-tasks")


def sha256(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def now() -> datetime:
    return datetime.now(timezone.utc)


def safe_next(path: str | None) -> str:
    if not path or len(path) > 200 or not path.startswith("/") or path.startswith("//") or "\\" in path:
        return "/"
    if any(ord(c) < 32 or ord(c) == 127 for c in path) or "?" in path or "#" in path or "%" in path or ":" in path:
        return "/"
    path = path.rstrip("/") or "/"
    for allowed in ALLOWED_NEXT:
        if path == allowed or (allowed != "/" and path.startswith(allowed + "/")):
            return path
    return "/"


# ── login transactions ──
async def start_transaction(db: AsyncSession, next_path: str) -> tuple[str, str, str, str]:
    """Returns (state, browser_secret, nonce, code_verifier). Only hashes of state/browser_secret are stored."""
    state, browser = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    nonce, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)  # verifier: 86 chars, within RFC 7636's 43-128
    await db.execute(delete(LoginTransaction).where(LoginTransaction.expires_at < now() - timedelta(hours=1)))
    db.add(LoginTransaction(
        state_hash=sha256(state), browser_hash=sha256(browser), nonce=nonce, code_verifier=verifier,
        next_path=safe_next(next_path), expires_at=now() + timedelta(seconds=settings.login_transaction_seconds)))
    await db.commit()
    return state, browser, nonce, verifier


async def consume_transaction(db: AsyncSession, state: str, browser: str) -> LoginTransaction | None:
    """Atomically use up a transaction. Only one caller can ever win it: replays, expired transactions,
    a wrong state and a different browser all get None."""
    row = (await db.execute(
        update(LoginTransaction)
        .where(LoginTransaction.state_hash == sha256(state), LoginTransaction.browser_hash == sha256(browser),
               LoginTransaction.consumed_at.is_(None), LoginTransaction.expires_at > now())
        .values(consumed_at=now()).returning(LoginTransaction))).scalar_one_or_none()
    await db.commit()
    return row


# ── sessions ──
async def create_session(db: AsyncSession, user: User, ip: str | None, user_agent: str | None) -> tuple[str, str]:
    """A brand-new identifier every time: nothing a visitor held before login survives it."""
    token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    db.add(AuthSession(token_hash=sha256(token), user_id=user.id, csrf_token=csrf, ip_address=ip,
                       user_agent=(user_agent or "")[:300] or None,
                       expires_at=now() + timedelta(hours=settings.session_max_hours)))
    await db.execute(delete(AuthSession).where(AuthSession.expires_at < now() - timedelta(days=1)))
    return token, csrf


async def load_session(db: AsyncSession, token: str) -> AuthSession | None:
    s = (await db.execute(select(AuthSession).where(AuthSession.token_hash == sha256(token)))).scalar_one_or_none()
    t = now()
    if s is None or s.revoked_at is not None or s.expires_at <= t:
        return None
    if t - s.last_seen_at > timedelta(minutes=settings.session_idle_minutes):
        return None
    if t - s.last_seen_at > _TOUCH_EVERY:
        s.last_seen_at = t
        await db.commit()
    return s


async def revoke_session(db: AsyncSession, token: str) -> None:
    await db.execute(update(AuthSession).where(AuthSession.token_hash == sha256(token), AuthSession.revoked_at.is_(None))
                     .values(revoked_at=now()))
    await db.commit()


async def revoke_user_sessions(db: AsyncSession, user_id: str) -> None:
    await db.execute(update(AuthSession).where(AuthSession.user_id == user_id, AuthSession.revoked_at.is_(None))
                     .values(revoked_at=now()))


# ── cookies ──
def _cookie(response: Response, name: str, value: str, *, http_only: bool, max_age: int, path: str = "/") -> None:
    response.set_cookie(name, value, max_age=max_age, path=path, httponly=http_only,
                        secure=bool(settings.session_cookie_secure), samesite="lax")


def set_session_cookies(response: Response, token: str, csrf: str) -> None:
    age = settings.session_max_hours * 3600
    _cookie(response, SESSION_COOKIE, token, http_only=True, max_age=age)
    _cookie(response, CSRF_COOKIE, csrf, http_only=False, max_age=age)  # the page reads it and echoes it in X-CSRF-Token


def clear_session_cookies(response: Response) -> None:
    for name in (SESSION_COOKIE, CSRF_COOKIE):
        response.delete_cookie(name, path="/")


def set_login_cookie(response: Response, browser: str) -> None:
    _cookie(response, LOGIN_COOKIE, browser, http_only=True, max_age=settings.login_transaction_seconds,
            path=LOGIN_COOKIE_PATH)


def clear_login_cookie(response: Response) -> None:
    response.delete_cookie(LOGIN_COOKIE, path=LOGIN_COOKIE_PATH)
