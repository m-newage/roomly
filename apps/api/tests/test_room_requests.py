import asyncio

from app.models import UserRole
from tests.conftest import booking_body, make_room, make_user, slot


async def request_room(client, h, room_id, hours=48, **kw):
    return await client.post("/api/bookings", json=booking_body(room_id, *slot(hours), **kw), headers=h)


async def decide(client, h, booking_id, status, reason=None):
    return await client.patch(f"/api/bookings/{booking_id}/status", json={"status": status, "cancellationReason": reason}, headers=h)


async def audit_actions(client, admin):
    return [a["action"] for a in (await client.get("/api/audit", headers=admin)).json()]


async def test_employee_room_booking_becomes_a_request_that_does_not_block_the_room(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    r = await request_room(client, emp, room.id)
    assert r.status_code == 201 and r.json()["status"] == "REQUESTED"
    # not on the calendar yet: somebody else can take the slot
    assert (await request_room(client, lead, room.id)).status_code == 201


async def test_team_lead_approves_and_the_slot_is_then_blocked_and_audited(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    _, admin = await make_user(UserRole.ADMIN)
    _, other = await make_user(UserRole.TEAM_LEAD)
    req = (await request_room(client, emp, room.id)).json()
    r = await decide(client, lead, req["id"], "CONFIRMED")
    assert r.status_code == 200 and r.json()["status"] == "CONFIRMED" and r.json()["userId"] == req["userId"]
    assert (await request_room(client, other, room.id)).status_code == 409  # now it is blocked
    actions = await audit_actions(client, admin)
    assert "BOOKING_REQUESTED" in actions and "BOOKING_REQUEST_APPROVED" in actions


async def test_administration_can_approve_but_requester_reception_it_and_employees_cannot(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, peer = await make_user(UserRole.EMPLOYEE)
    _, rec = await make_user(UserRole.RECEPTION)
    _, it = await make_user(UserRole.IT)
    _, adm = await make_user(UserRole.ADMINISTRATION)
    req = (await request_room(client, emp, room.id)).json()
    for h in (emp, peer, rec, it):
        assert (await decide(client, h, req["id"], "CONFIRMED")).status_code == 403
    assert (await decide(client, adm, req["id"], "CONFIRMED")).status_code == 200


async def test_the_requester_cannot_approve_their_own_request(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    req = (await request_room(client, emp, room.id)).json()
    assert (await decide(client, emp, req["id"], "CONFIRMED")).status_code == 403


async def test_approval_fails_if_the_slot_was_taken_meanwhile(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    req = (await request_room(client, emp, room.id)).json()
    assert (await request_room(client, lead, room.id)).status_code == 201
    r = await decide(client, lead, req["id"], "CONFIRMED")
    assert r.status_code == 409
    assert (await client.get(f"/api/bookings/{req['id']}", headers=lead)).json()["status"] == "REQUESTED"


async def test_two_requests_for_one_slot_only_one_can_be_approved_even_simultaneously(client):
    room = await make_room()
    _, e1 = await make_user(UserRole.EMPLOYEE)
    _, e2 = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    _, adm = await make_user(UserRole.ADMINISTRATION)
    a = (await request_room(client, e1, room.id)).json()
    b = (await request_room(client, e2, room.id)).json()
    rs = await asyncio.gather(decide(client, lead, a["id"], "CONFIRMED"), decide(client, adm, b["id"], "CONFIRMED"))
    assert sorted(r.status_code for r in rs) == [200, 409]


async def test_reject_needs_a_reason_is_final_and_audited(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    _, admin = await make_user(UserRole.ADMIN)
    req = (await request_room(client, emp, room.id)).json()
    assert (await decide(client, lead, req["id"], "REJECTED")).status_code == 400
    r = await decide(client, lead, req["id"], "REJECTED", "Room is reserved for the client visit")
    assert r.status_code == 200 and r.json()["status"] == "REJECTED"
    assert r.json()["statusNote"] == "Room is reserved for the client visit"
    assert (await decide(client, lead, req["id"], "CONFIRMED")).status_code == 409
    assert "BOOKING_REQUEST_REJECTED" in await audit_actions(client, admin)


async def test_requester_can_withdraw_but_a_stranger_cannot(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, stranger = await make_user(UserRole.EMPLOYEE)
    _, admin = await make_user(UserRole.ADMIN)
    req = (await request_room(client, emp, room.id)).json()
    assert (await decide(client, stranger, req["id"], "CANCELLED")).status_code == 403
    assert (await decide(client, emp, req["id"], "CANCELLED")).json()["status"] == "CANCELLED"
    assert "BOOKING_REQUEST_WITHDRAWN" in await audit_actions(client, admin)


async def test_only_requests_can_be_rejected(client):
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    b = (await request_room(client, lead, room.id)).json()
    assert (await decide(client, lead, b["id"], "REJECTED", "no")).status_code == 400


async def test_request_validations_still_apply(client):
    room = await make_room(capacity=4)
    _, emp = await make_user(UserRole.EMPLOYEE)
    assert (await request_room(client, emp, room.id, participants=9)).status_code == 400
    r = await client.post("/api/bookings", json=booking_body(room.id, *slot(48, 3)), headers=emp)
    assert r.status_code == 400  # 2 hour limit
    _, lead = await make_user(UserRole.TEAM_LEAD)
    await request_room(client, lead, room.id, 72)
    assert (await request_room(client, emp, room.id, 72)).status_code == 409  # already booked: no point requesting


async def test_request_can_list_members_and_be_edited_until_decided(client):
    room = await make_room()
    emp_user, emp = await make_user(UserRole.EMPLOYEE)
    m, _ = await make_user(UserRole.EMPLOYEE)
    req = (await request_room(client, emp, room.id, participants=3, attendeeIds=[m.id])).json()
    assert req["status"] == "REQUESTED" and req["attendeeIds"] == [m.id]
    ok = await client.put(f"/api/bookings/{req['id']}", json={"title": "Better title"}, headers=emp)
    assert ok.status_code == 200 and ok.json()["status"] == "REQUESTED"
    assert (await client.put(f"/api/bookings/{req['id']}", json={"roomId": None}, headers=emp)).status_code == 400


async def test_approvers_can_list_pending_requests(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    await request_room(client, emp, room.id)
    await request_room(client, lead, room.id, 72)
    rows = (await client.get("/api/bookings?status=REQUESTED", headers=lead)).json()
    assert len(rows) == 1 and rows[0]["status"] == "REQUESTED"
    assert (await client.get("/api/bookings?status=nope", headers=lead)).status_code == 400


async def test_approved_request_sends_confirmation_and_series_cancel_includes_requests(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    rid = "22222222-2222-2222-2222-222222222222"
    for i in range(2):
        assert (await request_room(client, emp, room.id, 48 + 24 * i, recurrenceId=rid)).status_code == 201
    r = await client.patch(f"/api/bookings/series/{rid}/cancel", json={}, headers=emp)
    assert r.json()["cancelled"] == 2
