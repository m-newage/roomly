from app.models import UserRole
from tests.conftest import booking_body, make_room, make_user, slot


async def test_meeting_secrets_are_hidden_from_people_not_in_the_meeting(client):
    room = await make_room()
    _, owner = await make_user(UserRole.TEAM_LEAD)
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, lead2 = await make_user(UserRole.TEAM_LEAD)
    body = booking_body(room.id, *slot(48), agenda="Salary review", notifyEmails=["x@example.com"],
                        itRequirements={"existingLink": "https://zoom.us/j/1?pwd=secret", "meetingPassword": "hunter2"})
    b = (await client.post("/api/bookings", json=body, headers=owner)).json()
    seen = (await client.get(f"/api/bookings/{b['id']}", headers=emp)).json()
    assert seen["title"] == b["title"]  # calendar facts stay visible
    assert seen["itRequirements"]["meetingPassword"] is None and seen["itRequirements"]["existingLink"] is None
    assert seen["agenda"] is None and seen["notifyEmails"] == []
    mine = (await client.get(f"/api/bookings/{b['id']}", headers=owner)).json()
    assert mine["itRequirements"]["meetingPassword"] == "hunter2"
    # lists and conflict checks are redacted the same way
    listed = (await client.get("/api/bookings", headers=emp)).json()
    assert all(x["itRequirements"]["meetingPassword"] is None for x in listed)


async def test_requester_cannot_reschedule_an_approved_room_booking(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    req = (await client.post("/api/bookings", json=booking_body(room.id, *slot(48)), headers=emp)).json()
    await client.patch(f"/api/bookings/{req['id']}/status", json={"status": "CONFIRMED"}, headers=lead)
    start, end = slot(72)
    r = await client.put(f"/api/bookings/{req['id']}", json={"startTime": start, "endTime": end}, headers=emp)
    assert r.status_code == 403


async def test_too_many_notify_emails_are_rejected(client):
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    body = booking_body(room.id, *slot(48), notifyEmails=[f"u{i}@example.com" for i in range(25)])
    assert (await client.post("/api/bookings", json=body, headers=lead)).status_code == 422
