from fastapi import APIRouter, HTTPException, Request
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core.deps import ADMIN, CurrentUser, Session, client_ip
from app.models import Room, RoomType
from app.schemas.common import CamelModel
from app.serializers import ROOM_TYPE_FROM_LABEL, room_out
from app.services.audit import audit
from pydantic import model_validator

router = APIRouter(prefix="/api/rooms", tags=["rooms"])


class RoomIn(CamelModel):
    name: str = Field(min_length=1, max_length=200)
    type: str
    block: str = Field(min_length=1, max_length=100)
    capacity: int = Field(ge=1, le=10000)
    facilities: list[str] = []
    image_url: str | None = None
    notify_email: str = Field(default="", max_length=500)
    restricted: bool = False
    allowed_user_ids: list[str] = []

    @model_validator(mode="after")
    def _type(self) -> "RoomIn":
        if self.type not in ROOM_TYPE_FROM_LABEL:
            raise ValueError("type must be 'Conference' or 'Board Room'")
        return self


def _apply(room: Room, body: RoomIn) -> None:
    room.name, room.block, room.capacity = body.name, body.block, body.capacity
    room.type = RoomType(ROOM_TYPE_FROM_LABEL[body.type])
    room.facilities, room.image_url = body.facilities, body.image_url
    room.notify_email, room.restricted, room.allowed_user_ids = body.notify_email.strip(), body.restricted, body.allowed_user_ids


@router.get("")
async def list_rooms(_: CurrentUser, session: Session):
    return [room_out(r) for r in (await session.execute(select(Room).order_by(Room.name))).scalars()]


@router.get("/{room_id}")
async def get_room(room_id: str, _: CurrentUser, session: Session):
    room = await session.get(Room, room_id)
    if not room:
        raise HTTPException(404, "Room not found")
    return room_out(room)


@router.post("", status_code=201, dependencies=[ADMIN])
async def create_room(body: RoomIn, actor: CurrentUser, request: Request, session: Session):
    room = Room()
    _apply(room, body)
    session.add(room)
    audit(session, actor, "ROOM_CREATED", f'Created room "{body.name}" — Block: {body.block}, Capacity: {body.capacity}', client_ip(request))
    await session.commit()
    return room_out(room)


@router.put("/{room_id}", dependencies=[ADMIN])
async def update_room(room_id: str, body: RoomIn, actor: CurrentUser, request: Request, session: Session):
    room = await session.get(Room, room_id)
    if not room:
        raise HTTPException(404, "Room not found")
    if body.capacity < room.capacity:
        from datetime import datetime, timezone

        from sqlalchemy import func, select

        from app.models import Booking
        from app.models.enums import BookingStatus

        biggest = (await session.execute(
            select(func.max(Booking.participants)).where(
                Booking.room_id == room.id, Booking.end_time > datetime.now(timezone.utc),
                Booking.status.in_((BookingStatus.REQUESTED, BookingStatus.PENDING, BookingStatus.CONFIRMED))))).scalar()
        if biggest and biggest > body.capacity:
            raise HTTPException(409, f"An upcoming booking or request needs {biggest} seats. Move it before lowering the capacity.")
    _apply(room, body)
    audit(session, actor, "ROOM_UPDATED", f'Updated room "{room.name}"', client_ip(request))
    await session.commit()
    return room_out(room)


@router.delete("/{room_id}", dependencies=[ADMIN])
async def delete_room(room_id: str, actor: CurrentUser, request: Request, session: Session):
    room = await session.get(Room, room_id)
    if not room:
        raise HTTPException(404, "Room not found")
    audit(session, actor, "ROOM_DELETED", f'Deleted room "{room.name}"', client_ip(request))
    await session.delete(room)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "Room has bookings or blocked slots and cannot be deleted")
    return {"success": True}
