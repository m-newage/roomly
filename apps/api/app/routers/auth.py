import time
from collections import defaultdict, deque
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.core.config import settings
from app.core.deps import CurrentUser, Session, client_ip
from app.core.security import create_token, hash_password, verify_password
from app.db.session import SessionLocal
from app.models import User
from app.schemas.common import CamelModel
from app.serializers import user_out
from app.services import email as mail
from app.services import password_reset as pwreset
from app.services.audit import audit

router = APIRouter(prefix="/api/auth", tags=["auth"])

# Simple login throttle per IP + account (single process). Put a real limiter in front for multi-worker deploys.
# Verified against when the account doesn't exist, so timing is the same either way.
_DUMMY_HASH = hash_password("not-a-real-password")
_attempts: dict[str, deque[float]] = defaultdict(deque)


def _throttle(key: str, limit: int | None = None) -> None:
    now = time.monotonic()
    q = _attempts[key]
    while q and now - q[0] > settings.login_rate_window_seconds:
        q.popleft()
    if len(q) >= (limit or settings.login_rate_limit):
        raise HTTPException(429, "Too many attempts. Try again later.")
    q.append(now)
    if len(_attempts) > 10_000:  # unauthenticated callers choose the keys, so cap memory
        for k in [k for k, v in _attempts.items() if not v or now - v[-1] > settings.login_rate_window_seconds]:
            _attempts.pop(k, None)


class LoginIn(CamelModel):
    domain_id: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=1, max_length=200)


class ChangePasswordIn(CamelModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=200)


class ForgotIn(CamelModel):
    identifier: str = Field(min_length=1, max_length=320)  # login ID or e-mail address


class ResetIn(CamelModel):
    token: str = Field(min_length=20, max_length=200)
    new_password: str = Field(min_length=8, max_length=200)


class ProfileIn(CamelModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    company_id: str | None = None
    department_id: str | None = None
    designation_id: str | None = None


class EmailIn(CamelModel):
    email: str = Field(max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _require_password_login() -> None:
    if not settings.password_login_enabled:
        raise HTTPException(403, "Password sign-in is disabled. Sign in with Microsoft.")


@router.get("/providers")
async def providers():
    """What the sign-in page may offer. Public, and never reveals configuration values."""
    return {"microsoft": settings.microsoft_configured, "password": bool(settings.password_login_enabled)}


@router.post("/login")
async def login(body: LoginIn, request: Request, session: Session):
    _require_password_login()
    ip = client_ip(request) or "unknown"
    # Keyed by IP and account, so one person guessing passwords is slowed down without locking out
    # everybody who shares the office's public IP address.
    # A per-IP cap stops one address spraying many accounts; the per-account key slows guessing at one account.
    _throttle(f"ip:{ip}", settings.login_rate_limit * 5)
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
    await pwreset.revoke_tokens(session, user)
    audit(session, user, "PASSWORD_CHANGED", "Password changed", client_ip(request))
    await session.commit()
    return {"success": True}


@router.put("/profile")
async def update_profile(body: ProfileIn, user: CurrentUser, request: Request, session: Session):
    # Role is deliberately not editable here.
    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(user, field, value)
    audit(session, user, "PROFILE_UPDATED", "Profile updated", client_ip(request))
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(400, "Unknown company, department or designation")
    return user_out(user)


@router.put("/email")
async def update_email(body: EmailIn, user: CurrentUser, request: Request, session: Session):
    user.email = body.email
    audit(session, user, "PROFILE_UPDATED", "Email updated", client_ip(request))
    await session.commit()
    return user_out(user)


@router.post("/forgot-password")
async def forgot_password(body: ForgotIn, request: Request, session: Session, bg: BackgroundTasks):
    """Always answers the same way, so it cannot be used to find out which accounts exist."""
    _require_password_login()
    ip = client_ip(request) or "unknown"
    ident = body.identifier.strip().lower()
    # Per IP (stops one source mailing many accounts), per account (stops many sources flooding one inbox
    # and endlessly invalidating its link) and per IP + account.
    _throttle(f"forgot-ip|{ip}", settings.reset_rate_limit * 4)
    _throttle(f"forgot-acct|{ident}", settings.reset_rate_limit * 2)
    _throttle(f"forgot|{ip}|{ident}", settings.reset_rate_limit)
    user = (await session.execute(select(User).where(User.domain_id == ident))).scalar_one_or_none()
    if user is None and "@" in ident:
        # E-mail is not unique, so only act when it identifies exactly one account.
        matches = (await session.execute(select(User).where(func.lower(User.email) == ident).limit(2))).scalars().all()
        user = matches[0] if len(matches) == 1 else None
    if user is not None and user.active and user.email:
        # The writes happen after the response, so a known account takes no longer to answer than an unknown one.
        bg.add_task(_send_reset, user.id, ip)
    return {"success": True}


async def _send_reset(user_id: str, ip: str) -> None:
    async with SessionLocal() as session:
        user = await session.get(User, user_id)
        if user is None or not user.active:
            return
        token = await pwreset.issue_token(session, user)
        audit(session, user, "PASSWORD_RESET_REQUESTED", f"Password reset requested for {user.domain_id}", ip)
        await session.commit()
        await mail.send_password_link(SessionLocal, user.email, user.name, pwreset.reset_link(token),
                                      invite=False, minutes=settings.password_reset_minutes)


@router.post("/reset-password")
async def reset_password(body: ResetIn, request: Request, session: Session):
    _require_password_login()
    ip = client_ip(request) or "unknown"
    _throttle(f"reset|{ip}", settings.login_rate_limit)
    found = await pwreset.find_valid(session, body.token)
    if found is None:
        raise HTTPException(400, "This link is invalid or has expired. Request a new one.")
    row, user = found
    user.password_hash = hash_password(body.new_password)
    row.used_at = datetime.now(timezone.utc)
    audit(session, user, "PASSWORD_CHANGED", "Password set using an e-mailed link", ip)
    await session.commit()
    return {"success": True}
