"""Admin & settings regressions: account takeover through the e-mail endpoint, and partial portal updates."""
from sqlalchemy import select

from app.db.session import SessionLocal
from app.models import AuditLog, User, UserRole
from tests.conftest import make_user


async def _set_email(user_id: str, email: str):
    async with SessionLocal() as s:
        (await s.get(User, user_id)).email = email
        await s.commit()


async def test_staff_cannot_replace_an_existing_email(client):
    admin, _ = await make_user(UserRole.ADMIN)
    _, it = await make_user(UserRole.IT)
    r = await client.patch(f"/api/users/{admin.id}/email", json={"email": "attacker@example.com"}, headers=it)
    assert r.status_code == 403
    emp, _ = await make_user(UserRole.EMPLOYEE)  # has an address already
    r = await client.patch(f"/api/users/{emp.id}/email", json={"email": "attacker@example.com"}, headers=it)
    assert r.status_code == 403


async def test_staff_can_fill_in_a_missing_email_but_not_for_staff_accounts(client):
    _, reception = await make_user(UserRole.RECEPTION)
    emp, _ = await make_user(UserRole.EMPLOYEE)
    await _set_email(emp.id, "")
    r = await client.patch(f"/api/users/{emp.id}/email", json={"email": "new@example.com"}, headers=reception)
    assert r.status_code == 200 and r.json()["email"] == "new@example.com"
    admin, _ = await make_user(UserRole.ADMIN)
    await _set_email(admin.id, "")
    r = await client.patch(f"/api/users/{admin.id}/email", json={"email": "x@example.com"}, headers=reception)
    assert r.status_code == 403


async def test_admin_can_change_email_and_audit_records_old_and_new(client):
    _, admin = await make_user(UserRole.ADMIN)
    emp, _ = await make_user(UserRole.EMPLOYEE)
    r = await client.patch(f"/api/users/{emp.id}/email", json={"email": "changed@example.com"}, headers=admin)
    assert r.status_code == 200
    async with SessionLocal() as s:
        details = (await s.execute(select(AuditLog.details))).scalars().all()
    assert any("u@example.com" in d and "changed@example.com" in d for d in details)


async def test_partial_portal_update_keeps_other_settings(client):
    _, admin = await make_user(UserRole.ADMIN)
    assert (await client.put("/api/settings/portal", json={"maxBookingDuration": 5, "timezone": "Asia/Kolkata"}, headers=admin)).status_code == 200
    assert (await client.put("/api/settings/portal", json={"maintenanceMode": True}, headers=admin)).status_code == 200
    saved = (await client.get("/api/settings/portal", headers=admin)).json()
    assert saved["maintenanceMode"] is True
    assert saved["maxBookingDuration"] == 5 and saved["timezone"] == "Asia/Kolkata"


async def test_portal_validation(client):
    _, admin = await make_user(UserRole.ADMIN)
    for body in ({"workStart": "99:99"}, {"workStart": "18:00", "workEnd": "09:00"}, {"workEnd": "08:00"},
                 {"workingDays": [True]}, {"workingDays": [1, 1]}, {"portalName": "x" * 101}, {"portalName": "  "},
                 {"maintenanceMessage": "x" * 501}):
        r = await client.put("/api/settings/portal", json=body, headers=admin)
        assert r.status_code == 400, body
    # nothing from the rejected requests was stored
    assert (await client.get("/api/settings/portal", headers=admin)).json()["workEnd"] == "19:00"


async def test_portal_update_is_audited_with_changed_fields(client):
    _, admin = await make_user(UserRole.ADMIN)
    await client.put("/api/settings/portal", json={"maxBookingDuration": 4}, headers=admin)
    async with SessionLocal() as s:
        details = (await s.execute(select(AuditLog.details).where(AuditLog.action == "SETTINGS_UPDATED"))).scalars().all()
    assert any("maxBookingDuration" in d and "4" in d for d in details)
