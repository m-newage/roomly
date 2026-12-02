"""DB model -> JSON in the shape the existing Roomly frontend expects (camelCase)."""
from app.models import Booking, BookingAttachment, Room, ServiceRequest, User
from app.schemas.bookings import PLATFORM_LABELS

ROOM_TYPE_LABELS = {"CONFERENCE": "Conference", "BOARD": "Board Room"}
ROOM_TYPE_FROM_LABEL = {"Conference": "CONFERENCE", "Board Room": "BOARD", "CONFERENCE": "CONFERENCE", "BOARD": "BOARD"}


def room_out(r: Room) -> dict:
    return {
        "id": r.id, "name": r.name, "type": ROOM_TYPE_LABELS[r.type.value], "block": r.block,
        "capacity": r.capacity, "facilities": r.facilities, "imageUrl": r.image_url,
        "notifyEmail": r.notify_email or "", "restricted": r.restricted,
        "allowedUserIds": r.allowed_user_ids,
    }


def user_out(u: User) -> dict:
    return {
        "id": u.id, "name": u.name, "domainId": u.domain_id, "email": u.email, "role": u.role.value,
        "companyId": u.company_id, "departmentId": u.department_id, "designationId": u.designation_id,
        "active": u.active, "lastLogin": u.last_login, "isLocal": bool(u.password_hash),
    }


def service_request_out(s: ServiceRequest) -> dict:
    return {
        "id": s.id, "bookingId": s.booking_id, "category": s.category.value, "items": s.items,
        "quantity": s.quantity, "notes": s.notes, "status": s.status.value, "handledBy": s.handled_by,
        "handledByName": s.handled_by_name, "completedAt": s.completed_at, "createdAt": s.created_at,
    }


def attachment_out(a: BookingAttachment) -> dict:
    return {
        "id": a.id, "bookingId": a.booking_id, "originalName": a.original_name, "size": a.size,
        "mimeType": a.mime_type, "uploadedBy": a.uploaded_by, "createdAt": a.created_at,
    }


def booking_out(b: Booking) -> dict:
    return {
        "id": b.id, "roomId": b.room_id, "userId": b.user_id, "userName": b.user_name, "title": b.title,
        "startTime": b.start_time, "endTime": b.end_time, "status": b.status.value,
        "meetingMode": b.meeting_mode.value,
        "participants": b.participants, "company": b.company, "department": b.department,
        "chairPerson": b.chair_person, "agenda": b.agenda, "notifyEmails": b.notify_emails, "attendeeIds": b.attendee_ids,
        "recurrenceId": b.recurrence_id, "editedAt": b.edited_at, "statusNote": b.status_note,
        "itRequirements": {
            "vcRequired": b.meeting_mode.value != "IN_PERSON",
            "createMeetingLink": b.create_meeting_link, "existingLink": b.existing_link,
            "generatedLink": b.generated_link, "meetingNumber": b.meeting_number,
            "meetingPassword": b.meeting_password,
            "platform": PLATFORM_LABELS[b.platform.value] if b.platform else None,
            "avSetup": b.av_setup, "supportStandby": b.support_standby, "notes": b.it_notes,
            "status": b.it_status.value, "archived": b.it_archived,
            "vcAccountRef": b.vc_account_ref, "vcUpdatable": bool(b.vc_external_event_id),
        },
        "serviceRequests": [service_request_out(s) for s in b.service_requests],
        "attachments": [attachment_out(a) for a in b.attachments],
    }


def booking_view(b: Booking, viewer: User) -> dict:
    """booking_out for a specific viewer. Everyone sees the calendar facts (who, when, where, title);
    meeting passwords, links, member lists, agenda and IT notes only go to people involved in the meeting."""
    from app.core.deps import STAFF_ROLES
    from app.models.enums import UserRole

    out = booking_out(b)
    if b.user_id == viewer.id or viewer.id in (b.attendee_ids or []) or viewer.role in STAFF_ROLES or viewer.role is UserRole.TEAM_LEAD:
        return out
    out["notifyEmails"] = []
    out["agenda"] = None
    it = out["itRequirements"]
    for k in ("existingLink", "generatedLink", "meetingNumber", "meetingPassword", "notes"):
        it[k] = None
    out["attachments"] = []
    return out
