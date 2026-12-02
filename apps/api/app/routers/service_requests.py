from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import select

from app.core.deps import STAFF, CurrentUser, Session, client_ip
from app.models import Booking, ServiceRequest, ServiceStatus
from app.schemas.common import CamelModel
from app.serializers import service_request_out
from app.services.audit import audit

router = APIRouter(prefix="/api/service-requests", tags=["service-requests"], dependencies=[STAFF])


class ServiceStatusIn(CamelModel):
    status: Literal["PENDING", "IN_PROGRESS", "COMPLETED", "CANCELLED"]


@router.get("")
async def list_requests(session: Session, status: str | None = None, bookingId: str | None = None):
    q = select(ServiceRequest, Booking).join(Booking, Booking.id == ServiceRequest.booking_id).order_by(ServiceRequest.created_at.desc())
    if status:
        try:
            q = q.where(ServiceRequest.status == ServiceStatus(status))
        except ValueError:
            raise HTTPException(400, "Invalid status")
    if bookingId:
        q = q.where(ServiceRequest.booking_id == bookingId)
    return [
        {**service_request_out(sr), "booking": {
            "id": b.id, "title": b.title, "userName": b.user_name, "roomId": b.room_id, "company": b.company,
            "department": b.department, "chairPerson": b.chair_person, "startTime": b.start_time,
            "endTime": b.end_time, "participants": b.participants, "status": b.status.value}}
        for sr, b in (await session.execute(q)).all()
    ]


@router.patch("/{request_id}/status")
async def set_status(request_id: str, body: ServiceStatusIn, actor: CurrentUser, request: Request, session: Session):
    sr = await session.get(ServiceRequest, request_id)
    if not sr:
        raise HTTPException(404, "Service request not found")
    if sr.status in (ServiceStatus.CANCELLED, ServiceStatus.COMPLETED) and sr.status.value != body.status:
        raise HTTPException(409, f"A {sr.status.value.lower()} request cannot be changed.")
    sr.status = ServiceStatus(body.status)
    if body.status in ("IN_PROGRESS", "COMPLETED"):
        sr.handled_by, sr.handled_by_name = actor.id, actor.name
    if body.status == "COMPLETED":
        sr.completed_at = datetime.now(timezone.utc)
    audit(session, actor, "SERVICE_UPDATED", f"Service request ({sr.category.value}) → {body.status}", client_ip(request))
    await session.commit()
    return service_request_out(sr)
