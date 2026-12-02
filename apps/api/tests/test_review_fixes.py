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


async def test_attachment_content_must_match_its_declared_type(client, tmp_path, monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    b = (await client.post("/api/bookings", json=booking_body(room.id, *slot(48)), headers=lead)).json()
    url = f"/api/bookings/{b['id']}/attachments"
    bad = await client.post(url, files={"files": ("x.pdf", b"<html><script>alert(1)</script>", "application/pdf")}, headers=lead)
    assert bad.status_code == 400
    ok = await client.post(url, files={"files": ("x.pdf", b"%PDF-1.4 hello", "application/pdf")}, headers=lead)
    assert ok.status_code in (200, 201)


async def test_public_status_page_hides_internals(client):
    s = (await client.get("/api/status")).json()
    assert s["status"] in ("ok", "degraded") and "endpoints" not in s and "pid" not in s
    assert (await client.get("/")).status_code == 200


async def test_spoofed_forwarded_for_prefix_does_not_reset_the_login_throttle(client, monkeypatch):
    from app.core.config import settings
    from app.routers import auth
    monkeypatch.setattr(settings, "login_rate_limit", 5)
    auth._attempts.clear()
    codes = []
    for i in range(14):
        r = await client.post("/api/auth/login", json={"domainId": "nobody", "password": "x"},
                              headers={"X-Forwarded-For": f"10.9.9.{i}, 203.0.113.7"})
        codes.append(r.status_code)
    assert 429 in codes  # the real client (rightmost entry) is the same every time


async def test_team_lead_does_not_see_other_peoples_meeting_secrets(client):
    room = await make_room()
    _, owner = await make_user(UserRole.TEAM_LEAD)
    _, other_lead = await make_user(UserRole.TEAM_LEAD)
    body = booking_body(room.id, *slot(48), itRequirements={"meetingPassword": "hunter2"})
    b = (await client.post("/api/bookings", json=body, headers=owner)).json()
    seen = (await client.get(f"/api/bookings/{b['id']}", headers=other_lead)).json()
    assert seen["itRequirements"]["meetingPassword"] is None


async def test_cannot_lower_room_capacity_below_an_upcoming_booking(client):
    room = await make_room()
    _, owner = await make_user(UserRole.TEAM_LEAD)
    _, admin = await make_user(UserRole.ADMIN)
    await client.post("/api/bookings", json=booking_body(room.id, *slot(48), participants=8), headers=owner)
    r = await client.put(f"/api/rooms/{room.id}", json={"name": room.name, "type": "Conference", "block": room.block, "capacity": 4}, headers=admin)
    assert r.status_code == 409
