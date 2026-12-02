from datetime import datetime

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, model_validator
from sqlalchemy import select

from app.core.deps import ADMIN, CurrentUser, Session, client_ip
from app.models import BlockedSlot, Room
from app.schemas.common import CamelModel
from app.services.audit import audit
from app.services.booking_rules import booking_conflicts, lock_rooms

router = APIRouter(prefix="/api/blocked-slots", tags=["blocked-slots"])


class BlockedSlotIn(CamelModel):
    room_id: str
    start_time: datetime
    end_time: datetime
    reason: str = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def _times(self) -> "BlockedSlotIn":
        if self.start_time.tzinfo is None or self.end_time.tzinfo is None:
            raise ValueError("Times must include a UTC offset")
        if self.end_time <= self.start_time:
            raise ValueError("End time must be after start time")
        return self


def _out(s: BlockedSlot) -> dict:
    return {"id": s.id, "roomId": s.room_id, "startTime": s.start_time, "endTime": s.end_time,
            "reason": s.reason, "blockedBy": s.blocked_by}


@router.get("")
async def list_slots(_: CurrentUser, session: Session, roomId: str | None = None):
    q = select(BlockedSlot).order_by(BlockedSlot.start_time)
    if roomId:
        q = q.where(BlockedSlot.room_id == roomId)
    return [_out(s) for s in (await session.execute(q)).scalars()]


@router.post("", status_code=201, dependencies=[ADMIN])
async def create_slot(body: BlockedSlotIn, actor: CurrentUser, request: Request, session: Session):
    rooms = await lock_rooms(session, body.room_id)
    room = rooms.get(body.room_id)
    if not room:
        raise HTTPException(404, "Room not found")
    existing = await booking_conflicts(session, body.room_id, body.start_time, body.end_time)
    if existing:
        raise HTTPException(
            409, f"{len(existing)} active booking(s) overlap this period. Cancel or move them first."
        )
    slot = BlockedSlot(
        room_id=body.room_id, start_time=body.start_time, end_time=body.end_time,
        reason=body.reason, blocked_by=actor.name,  # never trust a client-supplied name
    )
    session.add(slot)
    audit(session, actor, "ROOM_BLOCKED", f'Blocked room "{room.name}" — Reason: {body.reason}', client_ip(request))
    await session.commit()
    return _out(slot)


@router.delete("/{slot_id}", dependencies=[ADMIN])
async def delete_slot(slot_id: str, actor: CurrentUser, request: Request, session: Session):
    slot = await session.get(BlockedSlot, slot_id)
    if not slot:
        raise HTTPException(404, "Blocked slot not found")
    room = await session.get(Room, slot.room_id)
    audit(session, actor, "ROOM_UNBLOCKED", f'Unblocked room "{room.name if room else slot.room_id}"', client_ip(request))
    await session.delete(slot)
    await session.commit()
    return {"success": True}
