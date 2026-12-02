import io

from app.models import UserRole
from app.services import email as mail
from tests.conftest import booking_body, make_room, make_user, slot


async def make_booking(client, h, room_id, hours=48, **kw):
    r = await client.post("/api/bookings", json=booking_body(room_id, *slot(hours), **kw), headers=h)
    assert r.status_code == 201, r.text
    return r.json()


# ── IT queue ─────────────────────────────────────────────────────────────────────────────


async def test_it_status_roles_and_link(client):
    room = await make_room()
    _, h = await make_user()
    _, it = await make_user(UserRole.IT)
    b = await make_booking(client, h, room.id, itRequirements={"vcRequired": True, "createMeetingLink": True, "platform": "Zoom"})
    assert (await client.patch(f"/api/bookings/{b['id']}/it-status", json={"status": "COMPLETED"}, headers=h)).status_code == 403
    r = await client.patch(f"/api/bookings/{b['id']}/it-status", headers=it,
                           json={"status": "COMPLETED", "generatedLink": "https://zoom.us/j/999", "meetingNumber": "999", "meetingPassword": "pw"})
    assert r.status_code == 200
    it_req = r.json()["itRequirements"]
    assert it_req["status"] == "COMPLETED" and it_req["generatedLink"] == "https://zoom.us/j/999" and it_req["meetingNumber"] == "999"
    bad = await client.patch(f"/api/bookings/{b['id']}/it-status", json={"status": "COMPLETED", "generatedLink": "javascript:alert(1)"}, headers=it)
    assert bad.status_code == 422


async def test_it_cannot_touch_cancelled_booking_and_archive(client):
    room = await make_room()
    _, h = await make_user()
    _, it = await make_user(UserRole.IT)
    b = await make_booking(client, h, room.id)
    a = await client.patch(f"/api/bookings/{b['id']}/it-archive", json={"archived": True}, headers=it)
    assert a.json()["itRequirements"]["archived"] is True
    await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CANCELLED"}, headers=h)
    assert (await client.patch(f"/api/bookings/{b['id']}/it-status", json={"status": "IN_PROGRESS"}, headers=it)).status_code == 409


# ── Recurring series ─────────────────────────────────────────────────────────────────────


async def test_cancel_series(client):
    room = await make_room()
    _, h = await make_user()
    _, other = await make_user()
    rid = "11111111-1111-1111-1111-111111111111"
    ids = [(await make_booking(client, h, room.id, hours=48 + 24 * i, recurrenceId=rid))["id"] for i in range(3)]
    assert (await client.patch(f"/api/bookings/series/{rid}/cancel", json={}, headers=other)).status_code == 403
    r = await client.patch(f"/api/bookings/series/{rid}/cancel", json={"cancellationReason": "no longer needed"}, headers=h)
    assert r.status_code == 200 and r.json()["cancelled"] == 3 and set(r.json()["ids"]) == set(ids)
    assert (await client.patch(f"/api/bookings/series/{rid}/cancel", json={}, headers=h)).status_code == 404


# ── Service requests ─────────────────────────────────────────────────────────────────────


async def test_service_request_queue(client):
    room = await make_room()
    _, h = await make_user()
    _, adm = await make_user(UserRole.ADMINISTRATION)
    b = await make_booking(client, h, room.id, serviceRequests=[{"category": "FOOD_BEVERAGE", "items": ["Tea"], "quantity": 4}])
    assert (await client.get("/api/service-requests", headers=h)).status_code == 403
    rows = (await client.get("/api/service-requests?status=PENDING", headers=adm)).json()
    assert len(rows) == 1 and rows[0]["booking"]["id"] == b["id"]
    sid = rows[0]["id"]
    r = await client.patch(f"/api/service-requests/{sid}/status", json={"status": "COMPLETED"}, headers=adm)
    assert r.json()["status"] == "COMPLETED" and r.json()["handledByName"] and r.json()["completedAt"]
    assert (await client.patch(f"/api/service-requests/{sid}/status", json={"status": "PENDING"}, headers=adm)).status_code == 409
    assert (await client.patch(f"/api/service-requests/{sid}/status", json={"status": "bogus"}, headers=adm)).status_code == 422


# ── Attachments ──────────────────────────────────────────────────────────────────────────


async def test_attachments(client, tmp_path, monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    room = await make_room()
    _, h = await make_user()
    _, stranger = await make_user()
    _, it = await make_user(UserRole.IT)
    b = await make_booking(client, h, room.id)
    url = f"/api/bookings/{b['id']}/attachments"
    pdf = ("files", ("agenda.pdf", io.BytesIO(b"%PDF-1.4 hello"), "application/pdf"))
    assert (await client.post(url, files=[pdf], headers=stranger)).status_code == 403
    exe = ("files", ("evil.exe", io.BytesIO(b"MZ"), "application/x-msdownload"))
    assert (await client.post(url, files=[exe], headers=h)).status_code == 400
    r = await client.post(url, files=[pdf], headers=h)
    assert r.status_code == 201
    att = r.json()[0]
    assert att["originalName"] == "agenda.pdf" and att["size"] == 14 and "filename" not in att
    assert (await client.get(f"/api/attachments/{att['id']}/download", headers=h)).content == b"%PDF-1.4 hello"
    assert (await client.get(f"/api/attachments/{att['id']}/download", headers=it)).status_code == 200
    assert (await client.get(f"/api/attachments/{att['id']}/download", headers=stranger)).status_code == 403
    assert (await client.delete(f"{url}/{att['id']}", headers=stranger)).status_code == 403
    assert (await client.delete(f"{url}/{att['id']}", headers=h)).status_code == 200
    assert list((tmp_path / "bookings").iterdir()) == []


async def test_attachment_size_limit(client, tmp_path, monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    monkeypatch.setattr(settings, "max_upload_bytes", 10)
    room = await make_room()
    _, h = await make_user()
    b = await make_booking(client, h, room.id)
    big = ("files", ("a.txt", io.BytesIO(b"x" * 100), "text/plain"))
    assert (await client.post(f"/api/bookings/{b['id']}/attachments", files=[big], headers=h)).status_code == 400
    assert list((tmp_path / "bookings").iterdir()) == []


# ── SMTP settings and e-mail content ─────────────────────────────────────────────────────


async def test_smtp_password_is_encrypted_and_never_returned(client):
    _, admin = await make_user(UserRole.ADMIN)
    r = await client.put("/api/settings/smtp", json={"enabled": True, "host": "smtp.example.com", "port": 587,
                                                    "username": "bot", "password": "s3cret", "fromAddress": "hub@example.com"}, headers=admin)
    assert r.json()["password"] == mail.MASK and "s3cret" not in r.text
    again = await client.put("/api/settings/smtp", json={"host": "smtp2.example.com", "password": mail.MASK}, headers=admin)
    assert again.json()["host"] == "smtp2.example.com"
    from app.db.session import SessionLocal
    from app.services.settings import get_setting
    async with SessionLocal() as s:
        stored = await get_setting(s, "smtp")
    assert stored["password"] != "s3cret" and mail.decrypt(stored["password"]) == "s3cret"
    _, h = await make_user()
    assert (await client.get("/api/settings/smtp", headers=h)).status_code == 403


def test_email_template_escapes_html_and_lists_recipients():
    info = {"title": "<script>x</script>", "status": "CONFIRMED", "when": "now", "room": None, "mode": "Virtual", "platform": "Zoom",
            "link": "https://zoom.us/j/1", "meeting_number": None, "meeting_password": None, "chair": "Pat", "participants": 3,
            "user": "Sam", "agenda": None, "block": None, "user_email": "a@x.com", "notify_emails": ["b@x.com", "a@x.com"],
            "room_notify_email": "c@x.com; d@x.com"}
    subject, body = mail.render("confirmation", info)
    assert "<script>" not in body and "&lt;script&gt;" in body and "No room (virtual)" in body
    import asyncio
    to = asyncio.run(mail.recipients("confirmation", info, {}))
    assert to == ["a@x.com", "b@x.com", "c@x.com", "d@x.com"]


async def test_validation_errors_use_the_error_key(client):
    _, h = await make_user()
    r = await client.post("/api/bookings", json={"title": ""}, headers=h)
    assert r.status_code == 422 and "error" in r.json()
