from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, User


def audit(session: AsyncSession, actor: User, action: str, details: str, ip: str | None) -> None:
    """Record an audit entry. Actor identity always comes from the authenticated user."""
    session.add(AuditLog(user_id=actor.id, user_name=actor.name, action=action, details=details, ip_address=ip))
