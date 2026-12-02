"""Booking rules. This module is the single owner of conflict prevention and mode validation."""
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models import (
    BlockedSlot,
    Booking,
    BookingStatus,
    MeetingMode,
    Room,
    User,
    UserRole,
)
from app.schemas.bookings import PLATFORM_FROM_LABEL

PAST_GRACE = timedelta(minutes=5)

HOST_PLATFORMS = (
    ("zoom.us", "ZOOM"),
    ("meet.google.com", "GOOGLE_MEET"),
    ("teams.microsoft.com", "MS_TEAMS"),
    ("teams.live.com", "MS_TEAMS"),
    ("webex.com", "WEBEX"),
)


def detect_platform(link: str | None) -> str | None:
    """Guess the meeting platform from a pasted link so users don't have to pick it twice."""
    if not link:
        return None
    host = (urlparse(link).hostname or "").lower()
    for suffix, platform in HOST_PLATFORMS:
        if host == suffix or host.endswith("." + suffix):
            return platform
    return None


# Statuses that reserve the room. REQUESTED, REJECTED and CANCELLED never do.
BLOCKING_STATUSES = (BookingStatus.PENDING, BookingStatus.CONFIRMED, BookingStatus.COMPLETED)


def conflict(msg: str) -> HTTPException:
    return HTTPException(409, msg)


def bad(msg: str) -> HTTPException:
    return HTTPException(400, msg)


# ── Locking and overlap queries ────────────────────────────────────────────────


async def lock_rooms(session: AsyncSession, *room_ids: str | None) -> dict[str, Room]:
    """Row-lock rooms (sorted, to avoid deadlocks) for the rest of the transaction.

    Every write that can affect a room's calendar (create, reschedule, room change, block creation)
    takes this lock first, so two requests for the same room are serialised and the second one sees
    the first one's committed row. That also covers `blocked_slots`, which lives in a different
    table where a database constraint cannot reach.
    """
    ids = sorted({r for r in room_ids if r})
    if not ids:
        return {}
    rows = (await session.execute(select(Room).where(Room.id.in_(ids)).order_by(Room.id).with_for_update())).scalars()
    return {r.id: r for r in rows}


async def booking_conflicts(
    session: AsyncSession, room_id: str, start: datetime, end: datetime, exclude_id: str | None = None
) -> list[Booking]:
    q = select(Booking).where(
        Booking.room_id == room_id,
        Booking.status.in_(BLOCKING_STATUSES),
        Booking.start_time < end,
        Booking.end_time > start,
    )
    if exclude_id:
        q = q.where(Booking.id != exclude_id)
    return list((await session.execute(q)).scalars())


async def blocked_conflicts(session: AsyncSession, room_id: str, start: datetime, end: datetime) -> list[BlockedSlot]:
    q = select(BlockedSlot).where(
        BlockedSlot.room_id == room_id, BlockedSlot.start_time < end, BlockedSlot.end_time > start
    )
    return list((await session.execute(q)).scalars())


async def ensure_slot_free(
    session: AsyncSession, room_id: str, start: datetime, end: datetime, exclude_id: str | None = None
) -> None:
    """Call only while holding the room lock."""
    if await booking_conflicts(session, room_id, start, end, exclude_id):
        raise conflict("Time slot conflicts with an existing booking.")
    if await blocked_conflicts(session, room_id, start, end):
        raise conflict("Time slot is blocked for maintenance or another reason.")


# ── Portal / policy rules ─────────────────────────────────────────────────────


def local_tz(portal: dict) -> ZoneInfo:
    try:
        return ZoneInfo(portal.get("timezone") or settings.default_timezone)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(settings.default_timezone)


def check_portal_rules(portal: dict, start: datetime, end: datetime, *, creating: bool) -> None:
    if portal.get("maintenanceMode"):
        raise HTTPException(503, portal.get("maintenanceMessage") or "Portal is under maintenance.")
    now = datetime.now(timezone.utc)
    if creating and start < now - PAST_GRACE:
        raise bad("Start time must be in the future.")
    working_days = portal.get("workingDays") or [1, 2, 3, 4, 5, 6]
    if portal.get("allowWeekendBookings") is False and start.astimezone(local_tz(portal)).isoweekday() not in working_days:
        raise bad("The office is closed on that day. Bookings are allowed Monday to Saturday.")
    max_hours = portal.get("maxBookingDuration") or 2
    if (end - start) > timedelta(hours=max_hours):
        raise bad(f"Booking duration cannot exceed {max_hours} hour{'s' if max_hours != 1 else ''}.")
    max_days = portal.get("maxAdvanceBookingDays") or 0
    if creating and max_days > 0 and start > now + timedelta(days=max_days):
        raise bad(f"Cannot book more than {max_days} days in advance.")


def needs_approval(portal: dict, participants: int) -> bool:
    threshold = portal.get("requireApprovalAboveCapacity") or 0
    return portal.get("autoApproveBookings") is False or (threshold > 0 and participants > threshold)


# Only team leads (and the staff who run the portal) may reserve a conference room or add attendees.
ROOM_BOOKERS = {UserRole.TEAM_LEAD, UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION, UserRole.ADMIN}


def check_can_book_rooms(actor: User) -> None:
    if actor.role not in ROOM_BOOKERS:
        raise HTTPException(403, "Only team leads can book conference rooms directly. Submit a room request instead, or set up a virtual meeting without a room.")


# Who may approve an employee's room request (a request is never approved by its own author).
REQUEST_APPROVERS = {UserRole.TEAM_LEAD, UserRole.ADMINISTRATION, UserRole.ADMIN}


async def validate_attendees(session: AsyncSession, actor: User, owner_id: str, ids: list[str], participants: int, *, is_request: bool = False) -> list[str]:
    """Attendees must be active users other than the organiser, and may only be added by room bookers."""
    ids = list(dict.fromkeys(i for i in ids if i != owner_id))
    if not ids:
        return []
    if actor.role not in ROOM_BOOKERS and not is_request:
        raise HTTPException(403, "Only team leads can add members to a meeting.")
    found = {u.id for u in (await session.execute(select(User).where(User.id.in_(ids), User.active))).scalars()}
    missing = [i for i in ids if i not in found]
    if missing:
        raise bad("Some attendees were not found or are inactive.")
    if len(ids) + 1 > participants:
        raise bad(f"{len(ids) + 1} people (organiser plus {len(ids)} members) exceed the {participants} participants entered.")
    return ids


def check_room_access(room: Room, owner_id: str, caller: User) -> None:
    if room.restricted and caller.role not in (UserRole.ADMIN, UserRole.RECEPTION, UserRole.IT):
        if owner_id not in room.allowed_user_ids:
            raise HTTPException(403, "You are not authorised to book this room.")


# ── Meeting mode ───────────────────────────────────────────────────────────────


def resolve_meeting(
    *,
    room_id: str | None,
    explicit_mode: MeetingMode | None,
    vc_required: bool,
    platform_label: str | None,
    create_link: bool,
    existing_link: str | None,
    has_services: bool,
) -> tuple[MeetingMode, str | None]:
    """Work out the meeting mode and platform, and validate the combination.

    In person : room required, no online link.
    Virtual   : joins online. A room is optional (e.g. a quiet room for privacy) and, when chosen,
                is reserved like any other. The link is optional.
    Hybrid    : room required, people in the room and others online.
    """
    if explicit_mode is not None:
        mode = explicit_mode
    elif room_id is None:
        mode = MeetingMode.VIRTUAL
    elif vc_required or create_link or existing_link:
        mode = MeetingMode.HYBRID
    else:
        mode = MeetingMode.IN_PERSON

    platform = PLATFORM_FROM_LABEL.get(platform_label) if platform_label else None
    if mode is MeetingMode.IN_PERSON:
        if room_id is None:
            raise bad("In-person meetings need a room.")
        return mode, None

    if room_id is None and mode is MeetingMode.HYBRID:
        raise bad("Hybrid meetings need a room. Choose Virtual if nobody needs a room.")
    if room_id is None and has_services:
        raise bad("Administration services (catering, stationery) need a room. Choose a room to request them.")

    platform = platform or detect_platform(existing_link)
    if create_link and not platform:
        raise bad("Select a meeting platform (Zoom, Google Meet, Teams or Webex).")
    return mode, platform
