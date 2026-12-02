from datetime import datetime, time, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, Request
from pydantic import Field, field_validator
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError

from app.core.deps import APPROVERS, STAFF_ROLES, CurrentUser, Session, client_ip, require_roles
from app.db.session import SessionLocal
from app.models import Room, UserRole
from app.services import email as mail
from app.models import (
    Booking,
    BookingStatus,
    ITStatus,
    MeetingMode,
    ServiceRequest,
    ServiceStatus,
    User,
    VcPlatform,
)
from app.schemas.common import CamelModel
from app.schemas.bookings import BookingCreate, BookingUpdate, ITRequirementsIn, StatusChange
from app.serializers import booking_out, booking_view
from app.services import booking_rules as rules
from app.services.audit import audit
from app.services.settings import get_portal

router = APIRouter(prefix="/api/bookings", tags=["bookings"])

OPEN_SERVICE = (ServiceStatus.CANCELLED, ServiceStatus.COMPLETED)


def _fmt(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%MZ")


async def _load(session: Session, booking_id: str, *, lock: bool = False) -> Booking:
    q = select(Booking).where(Booking.id == booking_id).execution_options(populate_existing=True)
    if lock:
        q = q.with_for_update(of=Booking)
    booking = (await session.execute(q)).scalar_one_or_none()
    if not booking:
        raise HTTPException(404, "Booking not found")
    return booking


async def _complete_past(session: Session) -> None:
    await session.execute(
        update(Booking)
        .where(Booking.status == BookingStatus.CONFIRMED, Booking.end_time < func.now())
        .values(status=BookingStatus.COMPLETED)
    )


@router.get("")
async def list_bookings(
    actor: CurrentUser,
    session: Session,
    userId: str | None = None,
    roomId: str | None = None,
    status: str | None = None,
    date: str | None = None,
    page: int | None = Query(None, ge=1),
    limit: int | None = Query(None, ge=1, le=100),
):
    await _complete_past(session)
    await session.commit()
    q = select(Booking).order_by(Booking.start_time)
    if userId:
        q = q.where(Booking.user_id == userId)
    if roomId:
        q = q.where(Booking.room_id == roomId)
    if status:
        try:
            q = q.where(Booking.status == BookingStatus(status))
        except ValueError:
            raise HTTPException(400, "Invalid status")
    if date:
        portal = await get_portal(session)
        try:
            day = datetime.combine(datetime.fromisoformat(date[:10]).date(), time.min, rules.local_tz(portal))
        except ValueError:
            raise HTTPException(400, "date must be YYYY-MM-DD")
        q = q.where(Booking.start_time >= day, Booking.start_time < day + timedelta(days=1))
    if page and limit:
        total = (await session.execute(select(func.count()).select_from(q.order_by(None).subquery()))).scalar_one()
        rows = (await session.execute(q.offset((page - 1) * limit).limit(limit))).scalars().all()
        return {"data": [booking_view(b, actor) for b in rows], "total": total, "page": page, "limit": limit}
    return [booking_view(b, actor) for b in (await session.execute(q)).scalars()]


@router.get("/conflicts/check")
async def check_conflicts(
    actor: CurrentUser,
    session: Session,
    roomId: str,
    startTime: datetime,
    endTime: datetime,
    excludeBookingId: str | None = None,
):
    """Advisory only: the create/update endpoints re-check under a lock."""
    if startTime.tzinfo is None or endTime.tzinfo is None:
        raise rules.bad("Times must include a UTC offset")
    conflicts = await rules.booking_conflicts(session, roomId, startTime, endTime, excludeBookingId)
    blocked = await rules.blocked_conflicts(session, roomId, startTime, endTime)
    return {
        "hasConflict": bool(conflicts or blocked),
        "conflicts": [booking_view(b, actor) for b in conflicts],
        "blocked": [{"id": s.id, "reason": s.reason} for s in blocked],
    }


@router.get("/{booking_id}")
async def get_booking(booking_id: str, actor: CurrentUser, session: Session):
    return booking_view(await _load(session, booking_id), actor)


@router.post("", status_code=201)
async def create_booking(body: BookingCreate, actor: CurrentUser, request: Request, session: Session, bg: BackgroundTasks, deferEmail: int = 0):
    portal = await get_portal(session)
    rules.check_portal_rules(portal, body.start_time, body.end_time, creating=True)

    owner = actor
    if body.book_for_user_id and body.book_for_user_id != actor.id:
        if actor.role not in STAFF_ROLES:
            raise HTTPException(403, "You cannot book on behalf of another user")
        owner = await session.get(User, body.book_for_user_id)
        if not owner or not owner.active:
            raise HTTPException(404, "User to book for was not found or is inactive")

    it = body.it_requirements or ITRequirementsIn()
    mode, platform = rules.resolve_meeting(
        room_id=body.room_id, explicit_mode=body.meeting_mode,
        vc_required=bool(it.vc_required or it.create_meeting_link),
        platform_label=it.platform, create_link=bool(it.create_meeting_link),
        existing_link=it.existing_link, has_services=bool(body.service_requests),
    )

    # An employee cannot reserve a room directly. Their booking becomes a REQUEST that a team lead or
    # administrator must approve; it does not block the room until then.
    is_request = bool(body.room_id) and actor.role not in rules.ROOM_BOOKERS
    attendees = await rules.validate_attendees(session, actor, owner.id, body.attendee_ids, body.participants, is_request=is_request)

    # Everything from here runs under the room lock; the lock is released at commit/rollback.
    room = None
    if body.room_id:
        room = (await rules.lock_rooms(session, body.room_id)).get(body.room_id)
        if not room:
            raise HTTPException(404, "Room not found")
        rules.check_room_access(room, owner.id, actor)
        if body.participants > room.capacity:
            raise rules.bad(f"This room seats {room.capacity}; {body.participants} participants requested.")
        # For a request this is a courtesy check (the slot is only really reserved on approval).
        await rules.ensure_slot_free(session, room.id, body.start_time, body.end_time)

    if body.recurrence_id:
        other = (await session.execute(select(Booking.id).where(Booking.recurrence_id == body.recurrence_id, Booking.user_id != owner.id).limit(1))).first()
        if other:
            raise rules.bad("That recurrence ID already belongs to another user's series.")
    online = mode is not MeetingMode.IN_PERSON
    booking = Booking(
        room_id=body.room_id, user_id=owner.id, user_name=owner.name, title=body.title,
        start_time=body.start_time, end_time=body.end_time,
        status=(BookingStatus.REQUESTED if is_request else
                BookingStatus.PENDING if rules.needs_approval(portal, body.participants) else BookingStatus.CONFIRMED),
        participants=body.participants, company=body.company, department=body.department,
        chair_person=body.chair_person, agenda=body.agenda, notify_emails=list(body.notify_emails),
        attendee_ids=attendees, recurrence_id=body.recurrence_id, meeting_mode=mode,
        platform=VcPlatform(platform) if platform else None,
        create_meeting_link=bool(it.create_meeting_link) if online else False,
        existing_link=it.existing_link if online else None,
        generated_link=it.generated_link if online else None,
        meeting_number=it.meeting_number if online else None,
        meeting_password=it.meeting_password if online else None,
        av_setup=bool(it.av_setup), support_standby=bool(it.support_standby), it_notes=it.notes,
        it_status=ITStatus.PENDING if portal.get("itAutoAssign") is not False else ITStatus.COMPLETED,
        service_requests=[
            ServiceRequest(category=s.category, items=s.items, quantity=s.quantity, notes=s.notes)
            for s in body.service_requests
        ],
    )
    session.add(booking)
    try:
        await session.flush()
    except IntegrityError as e:  # exclusion constraint: last line of defence
        await session.rollback()
        if "ex_bookings_no_overlap" in str(e.orig):
            raise rules.conflict("Time slot conflicts with an existing booking.")
        raise
    where = f"Room: {room.name} ({room.block})" if room else "Virtual"
    audit(
        session, actor, "BOOKING_REQUESTED" if is_request else "BOOKING_CREATED",
        f'{"Requested room for" if is_request else "Booked"} "{body.title}"{" on behalf of " + owner.name if owner.id != actor.id else ""} — {where}, '
        f"Mode: {mode.value}{', Platform: ' + platform if platform else ''}, "
        f"Time: {_fmt(body.start_time)} – {_fmt(body.end_time)}",
        client_ip(request),
    )
    await session.commit()
    created = await _load(session, booking.id)
    if is_request:
        await _queue_request_mail(session, bg, created, room, owner, rules.local_tz(portal))
    elif not deferEmail:
        await _queue_creation_mail(session, bg, created, room, owner, rules.local_tz(portal))
    return booking_out(created)


async def _queue_request_mail(session, bg: BackgroundTasks, b: Booking, room: Room | None, owner: User, tz) -> None:
    """Tell everyone who can approve (team leads, administration, admins) that a room was requested."""
    approvers = (await session.execute(select(User).where(User.active, User.role.in_(rules.REQUEST_APPROVERS)))).scalars()
    info = await _info(session, b, room, owner, tz)
    info["approver_emails"] = [u.email for u in approvers if u.id != owner.id]
    bg.add_task(mail.notify, SessionLocal, "requested", info)


async def _info(session, b: Booking, room: Room | None, owner: User, tz, **kw) -> dict:
    """Mail snapshot, including the e-mail addresses of the members added to the meeting."""
    attendees = []
    if b.attendee_ids:
        attendees = [u.email for u in (await session.execute(select(User).where(User.id.in_(b.attendee_ids)))).scalars()]
    info = mail.build_info(b, room, owner, tz, **kw)
    info["notify_emails"] = list(dict.fromkeys([*info["notify_emails"], *attendees]))
    return info


async def _queue_creation_mail(session, bg: BackgroundTasks, b: Booking, room: Room | None, owner: User, tz, series_count: int | None = None) -> None:
    info = await _info(session, b, room, owner, tz)
    if series_count and series_count > 1:
        # One mail for the whole series: the title carries the occurrence count (subject + "Meeting" row)
        info["title"] = f'{info["title"]} (recurring series, {series_count} occurrences; first shown)'
        info["series_count"] = series_count
    bg.add_task(mail.notify, SessionLocal, "confirmation", info)
    if b.meeting_mode is not MeetingMode.IN_PERSON or b.av_setup or b.support_standby:
        bg.add_task(mail.notify, SessionLocal, "it", info)
    if b.service_requests:
        svc = [f"{s.category.value.replace('_', ' ').title()}: {', '.join(s.items) or '-'} x{s.quantity}" for s in b.service_requests]
        bg.add_task(mail.notify, SessionLocal, "service", {**info, "services": svc})


@router.post("/{booking_id}/send-confirmation")
async def send_confirmation(booking_id: str, actor: CurrentUser, session: Session, bg: BackgroundTasks, series: bool = False):
    """Used by the client after it has uploaded attachments (create with ?deferEmail=1)."""
    b = await _load(session, booking_id)
    if b.user_id != actor.id and actor.role not in STAFF_ROLES:
        raise HTTPException(403, "Not allowed")
    if b.status not in (BookingStatus.PENDING, BookingStatus.CONFIRMED):
        raise rules.conflict("Confirmation emails are only sent for confirmed bookings.")
    room, owner = (await session.get(Room, b.room_id)) if b.room_id else None, await session.get(User, b.user_id)
    count = None
    if series and b.recurrence_id:
        count = (await session.execute(select(func.count()).select_from(Booking).where(
            Booking.recurrence_id == b.recurrence_id, Booking.user_id == b.user_id,
            Booking.status.in_((BookingStatus.PENDING, BookingStatus.CONFIRMED))))).scalar_one()
    await _queue_creation_mail(session, bg, b, room, owner, rules.local_tz(await get_portal(session)), series_count=count)
    return {"success": True}


@router.put("/{booking_id}")
async def update_booking(booking_id: str, body: BookingUpdate, actor: CurrentUser, request: Request, session: Session):
    booking = await _load(session, booking_id, lock=True)
    if booking.user_id != actor.id and actor.role not in STAFF_ROLES:
        raise HTTPException(403, "You can only edit your own bookings")
    if booking.status not in (BookingStatus.REQUESTED, BookingStatus.PENDING, BookingStatus.CONFIRMED):
        raise rules.conflict(f"A {booking.status.value.lower()} booking cannot be edited.")

    sent = body.model_fields_set
    portal = await get_portal(session)
    new_room_id = body.room_id if "room_id" in sent else booking.room_id
    if booking.status is BookingStatus.REQUESTED and new_room_id is None:
        raise rules.bad("A room request needs a room. Cancel the request to hold a virtual meeting instead.")
    new_start = body.start_time or booking.start_time
    new_end = body.end_time or booking.end_time
    if new_start.tzinfo is None or new_end.tzinfo is None:
        raise rules.bad("Times must include a UTC offset")
    if new_end <= new_start:
        raise rules.bad("End time must be after start time")
    time_changed = (new_start, new_end) != (booking.start_time, booking.end_time)
    room_changed = new_room_id != booking.room_id
    participants = body.participants or booking.participants

    if time_changed and booking.room_id and booking.status is not BookingStatus.REQUESTED \
            and actor.role not in rules.ROOM_BOOKERS:
        raise HTTPException(403, "An approved room booking can't be rescheduled by the requester. Withdraw it and send a new room request.")
    if portal.get("maintenanceMode"):
        raise HTTPException(503, portal.get("maintenanceMessage") or "Portal is under maintenance.")
    if time_changed:
        rules.check_portal_rules(portal, new_start, new_end, creating=True)  # also rejects a start in the past

    it = body.it_requirements or ITRequirementsIn()
    vc_required = it.vc_required if "vc_required" in it.model_fields_set and it.vc_required is not None \
        else booking.meeting_mode is not MeetingMode.IN_PERSON
    existing_link = it.existing_link if "existing_link" in it.model_fields_set else booking.existing_link
    create_link = it.create_meeting_link if it.create_meeting_link is not None else booking.create_meeting_link
    platform_label = it.platform or (
        {"ZOOM": "Zoom", "GOOGLE_MEET": "Google Meet", "MS_TEAMS": "Teams", "WEBEX": "Webex", "OTHER": "Other"}[
            booking.platform.value] if booking.platform else None
    )
    has_services = any(s.status not in OPEN_SERVICE for s in booking.service_requests)
    # A virtual meeting stays virtual when a room is added (a private room to join from). Removing the
    # room from any meeting makes it virtual. Otherwise the mode follows the VC fields.
    explicit_mode = body.meeting_mode
    if explicit_mode is None and (booking.meeting_mode is MeetingMode.VIRTUAL or new_room_id is None):
        explicit_mode = MeetingMode.VIRTUAL
    mode, platform = rules.resolve_meeting(
        room_id=new_room_id, explicit_mode=explicit_mode, vc_required=bool(vc_required),
        platform_label=platform_label, create_link=bool(create_link),
        existing_link=existing_link, has_services=has_services,
    )

    owner_id = booking.user_id
    rooms = await rules.lock_rooms(session, booking.room_id, new_room_id)
    new_room = rooms.get(new_room_id) if new_room_id else None
    if new_room_id and not new_room:
        raise HTTPException(404, "Room not found")
    if new_room:
        if room_changed:
            if booking.status is not BookingStatus.REQUESTED:
                rules.check_can_book_rooms(actor)
            rules.check_room_access(new_room, owner_id, actor)
        if (room_changed or body.participants) and participants > new_room.capacity:
            raise rules.bad(f"This room seats {new_room.capacity}; {participants} participants requested.")
        if room_changed or time_changed:
            await rules.ensure_slot_free(session, new_room.id, new_start, new_end, exclude_id=booking.id)

    for field in ("title", "company", "department", "chair_person", "agenda"):
        if field in sent and getattr(body, field) is not None:
            setattr(booking, field, getattr(body, field))
    if body.notify_emails is not None:
        booking.notify_emails = list(body.notify_emails)
    if body.attendee_ids is None and body.participants is not None and len(booking.attendee_ids or []) + 1 > participants:
        raise rules.bad("Participants must include the organiser and all members.")
    if body.attendee_ids is not None:
        booking.attendee_ids = await rules.validate_attendees(session, actor, booking.user_id, body.attendee_ids, participants,
                                                              is_request=booking.status is BookingStatus.REQUESTED)
    booking.room_id, booking.start_time, booking.end_time = new_room_id, new_start, new_end
    booking.participants, booking.meeting_mode = participants, mode
    online = mode is not MeetingMode.IN_PERSON
    booking.platform = VcPlatform(platform) if platform else None
    booking.create_meeting_link = bool(create_link) if online else False
    booking.existing_link = existing_link if online else None
    if online:
        for src, dst in (("generated_link", "generated_link"), ("meeting_number", "meeting_number"),
                         ("meeting_password", "meeting_password")):
            if src in it.model_fields_set:
                setattr(booking, dst, getattr(it, src))
    else:
        booking.generated_link = booking.meeting_number = booking.meeting_password = None
    if it.av_setup is not None:
        booking.av_setup = it.av_setup
    if it.support_standby is not None:
        booking.support_standby = it.support_standby
    if "notes" in it.model_fields_set:
        booking.it_notes = it.notes
    # it_status is owned by the IT-status endpoint (milestone 2), never by this one.
    booking.edited_at = datetime.now(timezone.utc)

    try:
        await session.flush()
    except IntegrityError as e:
        await session.rollback()
        if "ex_bookings_no_overlap" in str(e.orig):
            raise rules.conflict("Updated time conflicts with an existing booking.")
        raise
    audit(session, actor, "BOOKING_EDITED", f'Edited "{booking.title}" — Mode: {mode.value}, Time: {_fmt(new_start)} – {_fmt(new_end)}', client_ip(request))
    await session.commit()
    return booking_out(await _load(session, booking.id))


@router.patch("/{booking_id}/status")
async def change_status(booking_id: str, body: StatusChange, actor: CurrentUser, request: Request, session: Session, bg: BackgroundTasks):
    """State machine.

    REQUESTED -> CONFIRMED  team lead / administration / admin, never the requester. Re-checks the slot
                            under the room lock; only now does the room's calendar get blocked.
    REQUESTED -> REJECTED   same approvers, with a reason.
    REQUESTED -> CANCELLED  the requester withdraws (or an approver).
    PENDING   -> CONFIRMED  reception / administration / admin (portal approval rule).
    PENDING/CONFIRMED -> CANCELLED  owner or approvers.

    CANCELLED, REJECTED and COMPLETED are final. Re-opening one would bypass the conflict check, so
    the user creates a new booking or request instead.
    """
    booking = await _load(session, booking_id, lock=True)
    target = BookingStatus(body.status)
    is_owner = booking.user_id == actor.id
    is_approver = actor.role in APPROVERS
    portal = await get_portal(session)
    tz = rules.local_tz(portal)

    if booking.status == target:
        return booking_view(booking, actor)  # idempotent
    if booking.status in (BookingStatus.CANCELLED, BookingStatus.COMPLETED, BookingStatus.REJECTED):
        raise rules.conflict(f"A {booking.status.value.lower()} booking cannot be changed. Create a new booking instead.")

    was_request = booking.status is BookingStatus.REQUESTED
    if was_request:
        can_decide = actor.role in rules.REQUEST_APPROVERS and not is_owner
        if target is BookingStatus.CONFIRMED:
            if not can_decide:
                raise HTTPException(403, "Only a team lead or administrator (not the requester) can approve a room request")
            rooms = await rules.lock_rooms(session, booking.room_id)
            if booking.room_id not in rooms:
                raise HTTPException(404, "Room not found")
            requester = await session.get(User, booking.user_id)
            if not requester or not requester.active:
                raise rules.conflict("The requester's account is deactivated. Reject the request instead.")
            # The slot may have been taken or blocked since the request was made.
            portal_now = await get_portal(session)
            if portal_now.get("maintenanceMode"):
                raise HTTPException(503, portal_now.get("maintenanceMessage") or "Portal is under maintenance.")
            rules.check_portal_rules(portal_now, booking.start_time, booking.end_time, creating=True)
            if booking.participants > rooms[booking.room_id].capacity:
                raise rules.bad("The room no longer has enough capacity for this request.")
            await rules.ensure_slot_free(session, booking.room_id, booking.start_time, booking.end_time, exclude_id=booking.id)
            action, verb = "BOOKING_REQUEST_APPROVED", "Approved room request for"
        elif target is BookingStatus.REJECTED:
            if not can_decide:
                raise HTTPException(403, "Only a team lead or administrator (not the requester) can reject a room request")
            if not (body.cancellation_reason or "").strip():
                raise rules.bad("Please give a reason for rejecting the request.")
            action, verb = "BOOKING_REQUEST_REJECTED", "Rejected room request for"
        else:  # CANCELLED: withdraw
            if not (is_owner or can_decide):
                raise HTTPException(403, "You can only withdraw your own requests")
            action, verb = "BOOKING_REQUEST_WITHDRAWN", "Withdrew room request for"
    else:
        if target is BookingStatus.REJECTED:
            raise rules.bad("Only room requests can be rejected. Cancel the booking instead.")
        if target is BookingStatus.CONFIRMED:
            if booking.status is not BookingStatus.PENDING:
                raise rules.bad("Only pending bookings can be approved.")
            if not is_approver:
                raise HTTPException(403, "Only reception, administration or admin can approve bookings")
            rules.check_portal_rules(portal, booking.start_time, booking.end_time, creating=True)
            action, verb = "BOOKING_APPROVED", "Approved"
        else:
            if not (is_owner or is_approver):
                raise HTTPException(403, "You can only cancel your own bookings")
            action, verb = "BOOKING_CANCELLED", "Cancelled"

    if target in (BookingStatus.CANCELLED, BookingStatus.REJECTED):
        booking.it_status = ITStatus.CANCELLED
        for sr in booking.service_requests:
            if sr.status not in OPEN_SERVICE:
                sr.status = ServiceStatus.CANCELLED
    booking.status = target
    if body.cancellation_reason and target in (BookingStatus.CANCELLED, BookingStatus.REJECTED):
        booking.status_note = body.cancellation_reason.strip()[:500]
    try:
        await session.flush()
    except IntegrityError as e:
        await session.rollback()
        if "ex_bookings_no_overlap" in str(e.orig):
            raise rules.conflict("Time slot conflicts with an existing booking.")
        raise
    audit(session, actor, action,
          f'{verb} "{booking.title}" by {booking.user_name} — Time: {_fmt(booking.start_time)} – {_fmt(booking.end_time)}'
          + (f", Reason: {body.cancellation_reason}" if body.cancellation_reason else ""), client_ip(request))
    await session.commit()
    done = await _load(session, booking.id)
    room = await session.get(Room, done.room_id) if done.room_id else None
    owner = await session.get(User, done.user_id)
    if was_request and target is BookingStatus.CONFIRMED:
        # Now it is a real booking: send the normal confirmation, IT and service notifications.
        await _queue_creation_mail(session, bg, done, room, owner, tz)
    else:
        kind = {BookingStatus.CONFIRMED: "approved", BookingStatus.REJECTED: "rejected"}.get(target, "cancelled")
        bg.add_task(mail.notify, SessionLocal, kind, await _info(session, done, room, owner, tz, reason=body.cancellation_reason))
    return booking_out(done)


IT_STAFF = require_roles(UserRole.IT, UserRole.ADMIN)


class ITStatusIn(CamelModel):
    status: Literal["PENDING", "IN_PROGRESS", "COMPLETED", "CANCELLED"]
    generated_link: str | None = Field(default=None, max_length=2000)
    meeting_number: str | None = Field(default=None, max_length=100)
    meeting_password: str | None = Field(default=None, max_length=100)

    @field_validator("generated_link")
    @classmethod
    def _url(cls, v: str | None) -> str | None:
        if v and not v.lower().startswith(("https://", "http://")):
            raise ValueError("Meeting link must be an http(s) URL")
        return v or None


class ArchiveIn(CamelModel):
    archived: bool


@router.patch("/{booking_id}/it-status", dependencies=[IT_STAFF])
async def set_it_status(booking_id: str, body: ITStatusIn, actor: CurrentUser, request: Request, session: Session, bg: BackgroundTasks):
    booking = await _load(session, booking_id, lock=True)
    if booking.status in (BookingStatus.CANCELLED, BookingStatus.REJECTED):
        raise rules.conflict(f"This booking is {booking.status.value.lower()}.")
    if booking.status is BookingStatus.REQUESTED:
        raise rules.conflict("This is an unapproved room request. IT work starts once it is approved.")
    booking.it_status = ITStatus(body.status)
    if body.generated_link and body.generated_link != booking.generated_link:
        booking.generated_link = body.generated_link
        # A hand-pasted link is no longer the one behind any pooled account / calendar event.
        booking.vc_account_ref = booking.vc_external_event_id = None
        if booking.platform is None and (p := rules.detect_platform(body.generated_link)):
            booking.platform = VcPlatform(p)
    if body.meeting_number is not None:
        booking.meeting_number = body.meeting_number or None
    if body.meeting_password is not None:
        booking.meeting_password = body.meeting_password or None
    audit(session, actor, "IT_STATUS_CHANGED",
          f'IT status for "{booking.title}" changed to {body.status}' + (f" — Link: {body.generated_link}" if body.generated_link else ""),
          client_ip(request))
    await session.commit()
    done = await _load(session, booking.id)
    if body.status == "COMPLETED" and (done.generated_link or done.existing_link):
        room = await session.get(Room, done.room_id) if done.room_id else None
        owner = await session.get(User, done.user_id)
        bg.add_task(mail.notify, SessionLocal, "link", await _info(session, done, room, owner, rules.local_tz(await get_portal(session))))
    return booking_out(done)


@router.patch("/{booking_id}/it-archive", dependencies=[IT_STAFF])
async def archive_it(booking_id: str, body: ArchiveIn, actor: CurrentUser, request: Request, session: Session):
    booking = await _load(session, booking_id)
    booking.it_archived = body.archived
    audit(session, actor, "IT_STATUS_CHANGED", f'{"Archived" if body.archived else "Unarchived"} IT task for "{booking.title}"', client_ip(request))
    await session.commit()
    return booking_out(await _load(session, booking_id))


class SeriesCancelIn(CamelModel):
    from_now: bool = False
    cancellation_reason: str | None = Field(default=None, max_length=500)


@router.patch("/series/{recurrence_id}/cancel")
async def cancel_series(recurrence_id: str, body: SeriesCancelIn, actor: CurrentUser, request: Request, session: Session, bg: BackgroundTasks):
    q = select(Booking).where(Booking.recurrence_id == recurrence_id, Booking.status.in_((BookingStatus.REQUESTED, BookingStatus.PENDING, BookingStatus.CONFIRMED))) \
        .order_by(Booking.start_time).with_for_update(of=Booking)
    if body.from_now:
        q = q.where(Booking.start_time >= datetime.now(timezone.utc))
    items = list((await session.execute(q.execution_options(populate_existing=True))).scalars())
    if not items:
        raise HTTPException(404, "No upcoming bookings found for this series")
    if any(b.user_id != actor.id for b in items) and actor.role not in APPROVERS:
        raise HTTPException(403, "You can only cancel your own bookings")
    for b in items:
        b.status = BookingStatus.CANCELLED
        b.it_status = ITStatus.CANCELLED
        for sr in b.service_requests:
            if sr.status not in OPEN_SERVICE:
                sr.status = ServiceStatus.CANCELLED
    audit(session, actor, "BOOKING_CANCELLED",
          f'Cancelled {"remaining future occurrences of" if body.from_now else "entire"} recurring series "{items[0].title}" ({len(items)} occurrences: {", ".join(b.id for b in items)})',
          client_ip(request))
    await session.commit()
    tz = rules.local_tz(await get_portal(session))
    for b in items:
        room = await session.get(Room, b.room_id) if b.room_id else None
        owner = await session.get(User, b.user_id)
        bg.add_task(mail.notify, SessionLocal, "cancelled", await _info(session, b, room, owner, tz, reason=body.cancellation_reason))
    return {"cancelled": len(items), "ids": [b.id for b in items]}
