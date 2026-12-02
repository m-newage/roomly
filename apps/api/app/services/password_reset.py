"""One-time password reset and invite links.

The raw token only ever exists in the e-mailed link; the database keeps its SHA-256, so a leaked
database cannot be used to take over accounts.
"""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models import PasswordResetToken, User


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def issue_token(session: AsyncSession, user: User, *, minutes: int | None = None) -> str:
    """Create a fresh token for the user, invalidating any earlier unused ones. Caller commits."""
    await revoke_tokens(session, user)
    # Housekeeping: used or expired rows are of no use to anyone.
    await session.execute(delete(PasswordResetToken).where(PasswordResetToken.expires_at < datetime.now(timezone.utc)))
    token = secrets.token_urlsafe(32)
    ttl = minutes or settings.password_reset_minutes
    session.add(PasswordResetToken(user_id=user.id, token_hash=_hash(token),
                                   expires_at=datetime.now(timezone.utc) + timedelta(minutes=ttl)))
    return token


async def revoke_tokens(session: AsyncSession, user: User) -> None:
    """Drop every outstanding link, e.g. after the password was changed another way. Caller commits."""
    await session.execute(delete(PasswordResetToken).where(PasswordResetToken.user_id == user.id))


def reset_link(token: str) -> str:
    return f"{settings.app_url.rstrip('/')}/#reset={token}"


async def find_valid(session: AsyncSession, token: str) -> tuple[PasswordResetToken, User] | None:
    row = (await session.execute(
        select(PasswordResetToken).where(PasswordResetToken.token_hash == _hash(token)).with_for_update()
    )).scalar_one_or_none()
    if row is None or row.used_at is not None or row.expires_at <= datetime.now(timezone.utc):
        return None
    user = await session.get(User, row.user_id)
    if user is None or not user.active:
        return None
    return row, user
