import secrets
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import decode_token
from app.db.session import get_session
from app.models import User, UserRole
from app.services import sessions

bearer = HTTPBearer(auto_error=False)
Session = Annotated[AsyncSession, Depends(get_session)]


SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def _allowed_origins() -> set[str]:
    origins = {o.strip().rstrip("/") for o in settings.cors_origins.split(",") if o.strip()}
    origins.add(settings.app_url.rstrip("/"))
    return origins


def _enforce_csrf(request: Request, session_csrf: str) -> None:
    """Cookie sessions are sent automatically by the browser, so state-changing requests must prove they
    came from our page: the X-CSRF-Token header must match this session's secret, and a browser-supplied
    Origin must be one of ours."""
    origin = request.headers.get("origin")
    if origin and origin.rstrip("/") not in _allowed_origins():
        raise HTTPException(403, "Cross-site request blocked")
    sent = request.headers.get("x-csrf-token") or ""
    if not secrets.compare_digest(sent.encode(), session_csrf.encode()):
        raise HTTPException(403, "Missing or invalid CSRF token")


async def current_user(
    request: Request,
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    session: Session,
) -> User:
    cookie = request.cookies.get(sessions.SESSION_COOKIE)
    user: User | None = None
    auth_session = await sessions.load_session(session, cookie) if cookie else None
    if auth_session is not None:
        if request.method not in SAFE_METHODS:
            _enforce_csrf(request, auth_session.csrf_token)
        user = await session.get(User, auth_session.user_id)
        request.state.auth_session_token = cookie
    elif creds is not None and settings.password_login_enabled:
        user_id = decode_token(creds.credentials)
        user = await session.get(User, user_id) if user_id else None
    elif cookie:
        raise HTTPException(401, "Your session has expired. Please sign in again.")
    else:
        raise HTTPException(401, "Authentication required")
    # Role and active status are always read from the database, so a demoted or deactivated user loses access at once.
    if user is None or not user.active:
        raise HTTPException(401, "Invalid session or account deactivated")
    return user


CurrentUser = Annotated[User, Depends(current_user)]


def require_roles(*roles: UserRole):
    allowed = set(roles)

    async def checker(user: CurrentUser) -> User:
        if user.role not in allowed:
            raise HTTPException(403, "Insufficient permissions")
        return user

    return Depends(checker)


def client_ip(request: Request) -> str | None:
    # Proxies append to X-Forwarded-For, so the real client is `trusted_proxy_hops` entries from the right.
    # Entries a client puts at the front of the header are never used.
    fwd = [p.strip() for p in (request.headers.get("x-forwarded-for") or "").split(",") if p.strip()]
    hops = settings.trusted_proxy_hops
    if fwd and hops > 0:
        return fwd[-hops] if len(fwd) >= hops else fwd[0]
    return request.client.host if request.client else None


# Role groups used across routers.
ADMIN = require_roles(UserRole.ADMIN)
STAFF = require_roles(UserRole.IT, UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN)
APPROVERS = {UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN}
STAFF_ROLES = {UserRole.IT, UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN}
