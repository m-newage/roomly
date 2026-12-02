from typing import Annotated

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import decode_token
from app.db.session import get_session
from app.models import User, UserRole

bearer = HTTPBearer(auto_error=False)
Session = Annotated[AsyncSession, Depends(get_session)]


async def current_user(
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)], session: Session
) -> User:
    if creds is None:
        raise HTTPException(401, "Authentication required")
    user_id = decode_token(creds.credentials)
    user = await session.get(User, user_id) if user_id else None
    if user is None or not user.active:
        raise HTTPException(401, "Invalid token or account deactivated")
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
