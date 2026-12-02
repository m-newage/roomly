from fastapi import APIRouter, Query
from sqlalchemy import select

from app.core.deps import ADMIN, Session
from app.models import AuditLog

router = APIRouter(prefix="/api/audit", tags=["audit"], dependencies=[ADMIN])


@router.get("")
async def list_audit(session: Session, limit: int = Query(200, ge=1, le=1000), offset: int = Query(0, ge=0)):
    rows = (await session.execute(select(AuditLog).order_by(AuditLog.timestamp.desc()).limit(limit).offset(offset))).scalars()
    return [
        {"id": a.id, "userId": a.user_id, "userName": a.user_name, "action": a.action,
         "details": a.details, "ipAddress": a.ip_address, "timestamp": a.timestamp}
        for a in rows
    ]
