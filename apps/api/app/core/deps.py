from typing import Annotated

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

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
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else None


# Role groups used across routers.
ADMIN = require_roles(UserRole.ADMIN)
STAFF = require_roles(UserRole.IT, UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN)
APPROVERS = {UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN}
STAFF_ROLES = {UserRole.IT, UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN}
