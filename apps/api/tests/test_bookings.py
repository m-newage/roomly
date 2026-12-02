from app.models import UserRole
from tests.conftest import booking_body, make_room, make_user, slot


async def post(client, h, room_id, hours=48, **kw):
    return await client.post("/api/bookings", json=booking_body(room_id, *slot(hours), **kw), headers=h)


# ── Meeting modes: office (in person), online (Zoom / Meet / Teams), hybrid ──────────────


async def test_in_person_office_meeting(client):
    room = await make_room()
    _, h = await make_user()
    r = await post(client, h, room.id)
    assert r.status_code == 201
    b = r.json()
    assert b["meetingMode"] == "IN_PERSON" and b["roomId"] == room.id
    assert b["itRequirements"]["vcRequired"] is False and b["itRequirements"]["platform"] is None


async def test_virtual_meeting_needs_no_room_and_can_overlap(client):
    _, h = await make_user()
    link = {"itRequirements": {"existingLink": "https://zoom.us/j/123456789"}}
    first = await post(client, h, None, **link)
    second = await post(client, h, None, **link)  # same slot: virtual meetings never collide
    assert first.status_code == second.status_code == 201
    assert first.json()["meetingMode"] == "VIRTUAL" and first.json()["roomId"] is None
    assert first.json()["itRequirements"]["platform"] == "Zoom"  # detected from the link


async def test_platform_detected_for_meet_and_teams(client):
    _, h = await make_user()
    for url, label in [("https://meet.google.com/abc-defg-hij", "Google Meet"),
                       ("https://teams.microsoft.com/l/meetup-join/xyz", "Teams")]:
        r = await post(client, h, None, itRequirements={"existingLink": url})
        assert r.json()["itRequirements"]["platform"] == label


async def test_virtual_meeting_can_ask_it_to_create_link(client):
    _, h = await make_user()
    r = await post(client, h, None, itRequirements={"createMeetingLink": True, "platform": "Teams"})
    assert r.status_code == 201 and r.json()["itRequirements"]["platform"] == "Teams"
    r = await post(client, h, None, itRequirements={"createMeetingLink": True})
    assert r.status_code == 400  # platform required


async def test_virtual_meeting_link_is_optional(client):
    _, h = await make_user()
    r = await post(client, h, None, meetingMode="VIRTUAL")
    assert r.status_code == 201 and r.json()["itRequirements"]["existingLink"] is None


async def test_virtual_meeting_can_reserve_a_private_room_and_it_blocks_the_room(client):
    room = await make_room(capacity=2)
    _, h = await make_user()
    r = await post(client, h, room.id, meetingMode="VIRTUAL", participants=1,
                   itRequirements={"existingLink": "https://meet.google.com/abc-defg-hij"})
    assert r.status_code == 201
    b = r.json()
    assert b["meetingMode"] == "VIRTUAL" and b["roomId"] == room.id
    assert b["itRequirements"]["platform"] == "Google Meet"
    assert (await post(client, h, room.id, participants=1)).status_code == 409  # the room really is reserved
    assert (await post(client, h, room.id, meetingMode="VIRTUAL", participants=3, hours=60)).status_code == 400  # capacity


async def test_virtual_meeting_services_need_a_room(client):
    room = await make_room()
    _, h = await make_user()
    svc = [{"category": "FOOD_BEVERAGE"}]
    assert (await post(client, h, None, meetingMode="VIRTUAL", serviceRequests=svc)).status_code == 400
    assert (await post(client, h, room.id, meetingMode="VIRTUAL", serviceRequests=svc)).status_code == 201


async def test_hybrid_and_in_person_still_need_a_room(client):
    _, h = await make_user()
    assert (await post(client, h, None, meetingMode="HYBRID")).status_code == 400
    assert (await post(client, h, None, meetingMode="IN_PERSON")).status_code == 400


async def test_hybrid_meeting_uses_room_and_link_and_blocks_the_room(client):
    room = await make_room()
    _, h = await make_user()
    r = await post(client, h, room.id, itRequirements={"vcRequired": True, "existingLink": "https://teams.microsoft.com/l/x"})
    assert r.status_code == 201 and r.json()["meetingMode"] == "HYBRID"
    assert (await post(client, h, room.id)).status_code == 409  # the room is still taken


async def test_in_person_meeting_drops_stray_link_fields(client):
    room = await make_room()
    _, h = await make_user()
    r = await post(client, h, room.id, meetingMode="IN_PERSON", itRequirements={"existingLink": "https://zoom.us/j/1"})
    assert r.json()["itRequirements"]["existingLink"] is None


async def test_adding_or_removing_a_room_on_a_virtual_meeting(client):
    room = await make_room()
    _, h = await make_user()
    b = (await post(client, h, None, itRequirements={"existingLink": "https://zoom.us/j/1"})).json()
    r = await client.put(f"/api/bookings/{b['id']}", json={"roomId": room.id}, headers=h)
    assert r.status_code == 200 and r.json()["meetingMode"] == "VIRTUAL" and r.json()["roomId"] == room.id
    r = await client.put(f"/api/bookings/{b['id']}", json={"roomId": None}, headers=h)
    assert r.status_code == 200 and r.json()["roomId"] is None


async def test_in_person_meeting_loses_its_room_and_becomes_virtual(client):
    room = await make_room()
    _, h = await make_user()
    b = (await post(client, h, room.id)).json()
    r = await client.put(f"/api/bookings/{b['id']}", json={"roomId": None}, headers=h)
    assert r.status_code == 200 and r.json()["meetingMode"] == "VIRTUAL"


# ── Conflicts, blocks, capacity, access ─────────────────────────────────────────────────


async def test_overlap_rules(client):
    room = await make_room()
    _, h = await make_user()
    assert (await post(client, h, room.id, 48)).status_code == 201
    assert (await post(client, h, room.id, 48)).status_code == 409
    assert (await post(client, h, room.id, 49)).status_code == 201  # back-to-back is fine


async def test_cancelled_booking_frees_the_slot(client):
    room = await make_room()
    _, h = await make_user()
    b = (await post(client, h, room.id)).json()
    assert (await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CANCELLED"}, headers=h)).status_code == 200
    assert (await post(client, h, room.id)).status_code == 201


async def test_blocked_slot_rejects_booking_and_cannot_cover_existing_booking(client):
    room = await make_room()
    _, admin = await make_user(UserRole.ADMIN)
    _, h = await make_user()
    start, end = slot(72)
    r = await client.post("/api/blocked-slots", json={"roomId": room.id, "startTime": start, "endTime": end, "reason": "Painting"}, headers=admin)
    assert r.status_code == 201 and r.json()["blockedBy"] != ""
    assert (await post(client, h, room.id, 72)).status_code == 409
    await post(client, h, room.id, 96)
    r = await client.post("/api/blocked-slots", json={"roomId": room.id, "startTime": slot(96)[0], "endTime": slot(96)[1], "reason": "x"}, headers=admin)
    assert r.status_code == 409


async def test_capacity_enforced(client):
    room = await make_room(capacity=4)
    _, h = await make_user()
    assert (await post(client, h, room.id, participants=5)).status_code == 400


async def test_restricted_room(client):
    allowed, ha = await make_user()
    _, hb = await make_user()
    room = await make_room(restricted=True, allowed_user_ids=[allowed.id])
    assert (await post(client, ha, room.id)).status_code == 201
    assert (await post(client, hb, room.id, 60)).status_code == 403


async def test_past_start_rejected(client):
    room = await make_room()
    _, h = await make_user()
    assert (await post(client, h, room.id, -5)).status_code == 400


async def test_naive_timestamps_rejected(client):
    room = await make_room()
    _, h = await make_user()
    r = await client.post("/api/bookings", json=booking_body(room.id, "2099-01-01T10:00:00", "2099-01-01T11:00:00"), headers=h)
    assert r.status_code == 422


# ── Approval and status ─────────────────────────────────────────────────────────────────


async def _require_approval(client, admin_h):
    r = await client.put("/api/settings/portal", json={"autoApproveBookings": False}, headers=admin_h)
    assert r.status_code == 200


async def test_owner_cannot_approve_own_booking_but_reception_can(client):
    room = await make_room()
    _, admin = await make_user(UserRole.ADMIN)
    _, reception = await make_user(UserRole.RECEPTION)
    _, h = await make_user()
    await _require_approval(client, admin)
    b = (await post(client, h, room.id)).json()
    assert b["status"] == "PENDING"
    assert (await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CONFIRMED"}, headers=h)).status_code == 403
    r = await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CONFIRMED"}, headers=reception)
    assert r.status_code == 200 and r.json()["status"] == "CONFIRMED"


async def test_client_cannot_choose_initial_status(client):
    room = await make_room()
    _, admin = await make_user(UserRole.ADMIN)
    _, h = await make_user()
    await _require_approval(client, admin)
    assert (await post(client, h, room.id, status="CONFIRMED")).json()["status"] == "PENDING"


async def test_cancelled_booking_cannot_be_reopened(client):
    room = await make_room()
    _, h = await make_user()
    _, other = await make_user()
    b = (await post(client, h, room.id)).json()
    await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CANCELLED"}, headers=h)
    await post(client, other, room.id)  # someone else takes the slot
    r = await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CONFIRMED"}, headers=h)
    assert r.status_code == 409


async def test_only_owner_or_approver_can_cancel_and_edit(client):
    room = await make_room()
    _, h = await make_user()
    _, stranger = await make_user()
    b = (await post(client, h, room.id)).json()
    assert (await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CANCELLED"}, headers=stranger)).status_code == 403
    assert (await client.put(f"/api/bookings/{b['id']}", json={"title": "hijack"}, headers=stranger)).status_code == 403


async def test_cancelling_cascades_to_services_and_it(client):
    room = await make_room()
    _, h = await make_user()
    b = (await post(client, h, room.id, serviceRequests=[{"category": "FOOD_BEVERAGE", "items": ["tea"]}])).json()
    r = (await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CANCELLED"}, headers=h)).json()
    assert r["serviceRequests"][0]["status"] == "CANCELLED" and r["itRequirements"]["status"] == "CANCELLED"


async def test_book_on_behalf(client):
    room = await make_room()
    target, _ = await make_user()
    _, staff = await make_user(UserRole.RECEPTION)
    _, h = await make_user()
    assert (await post(client, h, room.id, bookForUserId=target.id)).status_code == 403
    r = await post(client, staff, room.id, bookForUserId=target.id)
    assert r.status_code == 201 and r.json()["userId"] == target.id


# ── Auth and roles ──────────────────────────────────────────────────────────────────────


async def test_login_and_token_flow(client):
    user, _ = await make_user()
    assert (await client.post("/api/auth/login", json={"domainId": user.domain_id, "password": "nope"})).status_code == 401
    r = await client.post("/api/auth/login", json={"domainId": user.domain_id.upper(), "password": "password123"})
    assert r.status_code == 200
    me = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {r.json()['token']}"})
    assert me.json()["id"] == user.id and "passwordHash" not in me.json()


async def test_requests_without_valid_token_are_rejected(client):
    assert (await client.get("/api/rooms")).status_code == 401
    assert (await client.get("/api/rooms", headers={"Authorization": "Bearer junk"})).status_code == 401


async def test_deactivated_user_is_locked_out_despite_valid_token(client):
    _, admin = await make_user(UserRole.ADMIN)
    victim, vh = await make_user()
    assert (await client.get("/api/rooms", headers=vh)).status_code == 200
    r = await client.put(f"/api/users/{victim.id}", json={"active": False}, headers=admin)
    assert r.status_code == 200
    assert (await client.get("/api/rooms", headers=vh)).status_code == 401


async def test_role_guards(client):
    _, h = await make_user()
    room = {"name": "X", "type": "Conference", "block": "Main", "capacity": 4}
    assert (await client.post("/api/rooms", json=room, headers=h)).status_code == 403
    assert (await client.get("/api/audit", headers=h)).status_code == 403
    assert (await client.put("/api/settings/portal", json={}, headers=h)).status_code == 403
    assert (await client.post("/api/companies", json={"name": "A", "code": "A"}, headers=h)).status_code == 403


async def test_admin_cannot_demote_self_and_audit_uses_real_identity(client):
    admin_user, admin = await make_user(UserRole.ADMIN, name="Real Admin")
    r = await client.put(f"/api/users/{admin_user.id}", json={"role": "EMPLOYEE"}, headers=admin)
    assert r.status_code == 400
    room = {"name": "X", "type": "Conference", "block": "Main", "capacity": 4}
    assert (await client.post("/api/rooms", json=room, headers=admin)).status_code == 201
    log = (await client.get("/api/audit", headers=admin)).json()
    assert log[0]["userName"] == "Real Admin"


async def test_database_settings_page_is_read_only_and_hides_password(client):
    _, admin = await make_user(UserRole.ADMIN)
    r = await client.get("/api/settings/database", headers=admin)
    assert r.status_code == 200 and r.json()["readOnly"] is True
    assert "password" not in str(r.json()).lower().replace("passwordhash", "")
    assert (await client.put("/api/settings/database", json={}, headers=admin)).status_code == 405


# ── Working days: Monday to Saturday, Asia/Kolkata ──────────────────────────────────────


def _day_slot(iso_weekday: int, hour_ist: int = 10) -> tuple[str, str]:
    """Next date with the given ISO weekday, at `hour_ist` Asia/Kolkata."""
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo

    d = datetime.now(ZoneInfo("Asia/Kolkata")).replace(hour=hour_ist, minute=0, second=0, microsecond=0) + timedelta(days=2)
    while d.isoweekday() != iso_weekday:
        d += timedelta(days=1)
    return d.isoformat(), (d + timedelta(hours=1)).isoformat()


async def test_saturday_allowed_sunday_closed(client):
    room = await make_room()
    _, h = await make_user()
    sat = await client.post("/api/bookings", json=booking_body(room.id, *_day_slot(6)), headers=h)
    sun = await client.post("/api/bookings", json=booking_body(room.id, *_day_slot(7)), headers=h)
    assert sat.status_code == 201
    assert sun.status_code == 400 and "Monday to Saturday" in sun.json()["detail"]


async def test_working_day_is_judged_in_office_time_not_utc(client):
    """Sunday 00:30 IST is still Saturday in UTC; it must be rejected as Sunday."""
    room = await make_room()
    _, h = await make_user()
    start, end = _day_slot(7, hour_ist=0)
    from datetime import datetime, timedelta
    s = datetime.fromisoformat(start) + timedelta(minutes=30)
    r = await client.post("/api/bookings", json=booking_body(room.id, s.isoformat(), (s + timedelta(minutes=30)).isoformat()), headers=h)
    assert r.status_code == 400


async def test_portal_defaults_expose_office_hours(client):
    _, h = await make_user()
    p = (await client.get("/api/settings/portal", headers=h)).json()
    assert p["workingDays"] == [1, 2, 3, 4, 5, 6] and p["workStart"] == "09:00" and p["workEnd"] == "19:00"


# ── Two-hour limit, team leads, attendees ───────────────────────────────────────────────


async def test_two_hour_maximum_applies_to_everyone(client):
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    _, admin = await make_user(UserRole.ADMIN)
    for h in (lead, admin):
        ok = await client.post("/api/bookings", json=booking_body(room.id, *slot(48, 2)), headers=h)
        assert ok.status_code == 201, ok.text
        await client.patch(f"/api/bookings/{ok.json()['id']}/status", json={"status": "CANCELLED"}, headers=h)
        too_long = await client.post("/api/bookings", json=booking_body(room.id, *slot(48, 3)), headers=h)
        assert too_long.status_code == 400 and "2 hours" in too_long.json()["error"]
    assert (await client.get("/api/settings/portal", headers=lead)).json()["maxBookingDuration"] == 2


async def test_two_hour_limit_also_applies_to_virtual_and_edits(client):
    room = await make_room()
    _, h = await make_user()
    link = {"existingLink": "https://zoom.us/j/1"}
    assert (await post(client, h, None, itRequirements=link, **{})).status_code == 201
    r = await client.post("/api/bookings", json=booking_body(None, *slot(48, 3), itRequirements=link), headers=h)
    assert r.status_code == 400
    b = (await post(client, h, room.id, 72)).json()
    start, _ = slot(72)
    from datetime import datetime, timedelta
    end = (datetime.fromisoformat(start) + timedelta(hours=3)).isoformat()
    assert (await client.put(f"/api/bookings/{b['id']}", json={"endTime": end}, headers=h)).status_code == 400


async def test_employee_can_hold_a_virtual_meeting_but_not_reserve_a_room_directly(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    assert (await post(client, emp, None, meetingMode="VIRTUAL")).status_code == 201
    v = (await post(client, emp, None, meetingMode="VIRTUAL", hours=60)).json()
    r = await client.put(f"/api/bookings/{v['id']}", json={"roomId": room.id}, headers=emp)
    assert r.status_code == 403 and "room request" in r.json()["error"]


async def test_staff_roles_can_still_book_rooms(client):
    room = await make_room()
    for i, role in enumerate((UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION, UserRole.ADMIN)):
        _, h = await make_user(role)
        assert (await post(client, h, room.id, 48 + i * 3)).status_code == 201


async def test_team_lead_adds_members_to_a_meeting(client):
    room = await make_room()
    lead, h = await make_user(UserRole.TEAM_LEAD)
    a, _ = await make_user(UserRole.EMPLOYEE)
    b, _ = await make_user(UserRole.EMPLOYEE)
    r = await post(client, h, room.id, participants=3, attendeeIds=[a.id, b.id, a.id, lead.id])
    assert r.status_code == 201
    assert r.json()["attendeeIds"] == [a.id, b.id]  # de-duplicated, organiser excluded
    upd = await client.put(f"/api/bookings/{r.json()['id']}", json={"attendeeIds": [a.id]}, headers=h)
    assert upd.json()["attendeeIds"] == [a.id]


async def test_attendee_rules(client):
    room = await make_room()
    lead, h = await make_user(UserRole.TEAM_LEAD)
    emp, eh = await make_user(UserRole.EMPLOYEE)
    gone, _ = await make_user(UserRole.EMPLOYEE, active=False)
    assert (await post(client, h, room.id, attendeeIds=["nope"])).status_code == 400
    assert (await post(client, h, room.id, attendeeIds=[gone.id])).status_code == 400
    assert (await post(client, h, room.id, participants=1, attendeeIds=[emp.id])).status_code == 400  # too many people
    # an employee cannot add members, even to their own virtual meeting
    assert (await post(client, eh, None, meetingMode="VIRTUAL", attendeeIds=[lead.id], participants=2)).status_code == 403


async def test_attendees_receive_the_meeting_email():
    from app.services import email as mail
    info = {"title": "x", "status": "CONFIRMED", "when": "", "room": None, "mode": "", "platform": None, "link": None,
            "meeting_number": None, "meeting_password": None, "chair": "", "participants": 2, "user": "", "agenda": None,
            "block": None, "user_email": "lead@x.com", "notify_emails": ["lead@x.com", "member@x.com"], "room_notify_email": None}
    assert await mail.recipients("confirmation", info, {}) == ["lead@x.com", "member@x.com"]
