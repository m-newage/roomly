import time
from collections import defaultdict, deque
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field
from sqlalchemy import select

from app.core.config import settings
from app.core.deps import CurrentUser, Session, client_ip
from app.core.security import create_token, hash_password, verify_password
from app.models import User
from app.schemas.common import CamelModel
from app.serializers import user_out
from app.services.audit import audit

router = APIRouter(prefix="/api/auth", tags=["auth"])

# Simple login throttle per IP + account (single process). Put a real limiter in front for multi-worker deploys.
# Verified against when the account doesn't exist, so timing is the same either way.
_DUMMY_HASH = hash_password("not-a-real-password")
_attempts: dict[str, deque[float]] = defaultdict(deque)


def _throttle(ip: str) -> None:
    now = time.monotonic()
    q = _attempts[ip]
    while q and now - q[0] > settings.login_rate_window_seconds:
        q.popleft()
    if len(q) >= settings.login_rate_limit:
        raise HTTPException(429, "Too many login attempts. Try again later.")
    q.append(now)


class LoginIn(CamelModel):
    domain_id: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=1, max_length=200)


class ChangePasswordIn(CamelModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=200)


class ProfileIn(CamelModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    company_id: str | None = None
    department_id: str | None = None
    designation_id: str | None = None


class EmailIn(CamelModel):
    email: str = Field(max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@router.post("/login")
async def login(body: LoginIn, request: Request, session: Session):
    ip = client_ip(request) or "unknown"
    # Keyed by IP and account, so one person guessing passwords is slowed down without locking out
    # everybody who shares the office's public IP address.
    _throttle(f"{ip}|{body.domain_id.strip().lower()}")
    user = (
        await session.execute(select(User).where(User.domain_id == body.domain_id.strip().lower()))
    ).scalar_one_or_none()
    # Same message for unknown user, no password and wrong password: no account enumeration.
    # Always spend the bcrypt time so response timing does not reveal which accounts exist.
    if user is None or not user.password_hash:
        verify_password(body.password, _DUMMY_HASH)
        raise HTTPException(401, "Invalid credentials")
    if not verify_password(body.password, user.password_hash):
        audit(session, user, "LOGIN_FAILED", f"Wrong password for {user.domain_id}", ip)
        await session.commit()
        raise HTTPException(401, "Invalid credentials")
    if not user.active:
        raise HTTPException(403, "Account is deactivated. Please contact your administrator.")
    user.last_login = datetime.now(timezone.utc)
    audit(session, user, "USER_LOGIN", f"Local login — Domain: {user.domain_id}, Role: {user.role.value}", ip)
    await session.commit()
    return {**user_out(user), "token": create_token(user.id)}


@router.get("/me")
async def me(user: CurrentUser):
    return user_out(user)


@router.post("/change-password")
async def change_password(body: ChangePasswordIn, user: CurrentUser, request: Request, session: Session):
    if not user.password_hash or not verify_password(body.current_password, user.password_hash):
        raise HTTPException(400, "Current password is incorrect")
    user.password_hash = hash_password(body.new_password)
    audit(session, user, "PASSWORD_CHANGED", "Password changed", client_ip(request))
    await session.commit()
    return {"success": True}


@router.put("/profile")
async def update_profile(body: ProfileIn, user: CurrentUser, request: Request, session: Session):
    # Role is deliberately not editable here.
    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(user, field, value)
    audit(session, user, "PROFILE_UPDATED", "Profile updated", client_ip(request))
    await session.commit()
    return user_out(user)


@router.put("/email")
async def update_email(body: EmailIn, user: CurrentUser, request: Request, session: Session):
    user.email = body.email
    audit(session, user, "PROFILE_UPDATED", "Email updated", client_ip(request))
    await session.commit()
    return user_out(user)
