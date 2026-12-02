"""Forgot-password, invite links and bulk user import."""
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, update

from app.core.security import verify_password
from app.db.session import SessionLocal
from app.models import PasswordResetToken, User, UserRole
from app.services import email as mail
from tests.conftest import make_user


class Outbox:
    """Captures password e-mails instead of talking to SMTP."""

    def __init__(self):
        self.sent: list[dict] = []

    def token(self) -> str:
        return self.sent[-1]["link"].split("#reset=")[1]




@pytest.fixture
def outbox(monkeypatch):
    box = Outbox()

    async def fake(session_factory, to, name, link, *, invite, minutes):
        box.sent.append({"to": to, "name": name, "link": link, "invite": invite, "minutes": minutes})

    monkeypatch.setattr(mail, "send_password_link", fake)
    return box


async def enable_smtp(client, admin):
    r = await client.put("/api/settings/smtp", json={"enabled": True, "host": "smtp.example.com", "port": 25,
                                                     "useTls": False, "fromAddress": "roomly@example.com"}, headers=admin)
    assert r.status_code == 200, r.text


async def user_row(user_id: str) -> User:
    async with SessionLocal() as s:
        return await s.get(User, user_id)


async def test_forgot_password_sends_a_link_and_reset_logs_in(client, outbox):
    user, _ = await make_user(UserRole.EMPLOYEE)
    r = await client.post("/api/auth/forgot-password", json={"identifier": user.domain_id})
    assert r.status_code == 200 and r.json() == {"success": True}
    assert len(outbox.sent) == 1 and outbox.sent[0]["to"] == "u@example.com" and outbox.sent[0]["invite"] is False

    r = await client.post("/api/auth/reset-password", json={"token": outbox.token(), "newPassword": "brand-new-pass"})
    assert r.status_code == 200
    login = await client.post("/api/auth/login", json={"domainId": user.domain_id, "password": "brand-new-pass"})
    assert login.status_code == 200
    old = await client.post("/api/auth/login", json={"domainId": user.domain_id, "password": "password123"})
    assert old.status_code == 401


async def test_forgot_password_answers_the_same_for_unknown_accounts(client, outbox):
    known, _ = await make_user(UserRole.EMPLOYEE)
    a = await client.post("/api/auth/forgot-password", json={"identifier": known.domain_id})
    b = await client.post("/api/auth/forgot-password", json={"identifier": "nobody-here"})
    assert a.status_code == b.status_code == 200 and a.json() == b.json()
    assert len(outbox.sent) == 1  # nothing is sent for the unknown account


async def test_forgot_password_by_email_only_when_it_is_unambiguous(client, outbox):
    async with SessionLocal() as s:
        for d, e in (("solo", "solo@example.com"), ("twin1", "twin@example.com"), ("twin2", "twin@example.com")):
            s.add(User(name=d, domain_id=d, email=e, role=UserRole.EMPLOYEE))
        await s.commit()
    await client.post("/api/auth/forgot-password", json={"identifier": "Solo@Example.com"})
    assert [m["to"] for m in outbox.sent] == ["solo@example.com"]
    await client.post("/api/auth/forgot-password", json={"identifier": "twin@example.com"})
    assert len(outbox.sent) == 1  # two accounts share it, so nobody is e-mailed


async def test_deactivated_users_get_no_reset_link(client, outbox):
    user, _ = await make_user(UserRole.EMPLOYEE, active=False)
    await client.post("/api/auth/forgot-password", json={"identifier": user.domain_id})
    assert outbox.sent == []


async def test_reset_link_works_only_once(client, outbox):
    user, _ = await make_user(UserRole.EMPLOYEE)
    await client.post("/api/auth/forgot-password", json={"identifier": user.domain_id})
    token = outbox.token()
    assert (await client.post("/api/auth/reset-password", json={"token": token, "newPassword": "first-new-pass"})).status_code == 200
    again = await client.post("/api/auth/reset-password", json={"token": token, "newPassword": "second-new-pass"})
    assert again.status_code == 400
    assert verify_password("first-new-pass", (await user_row(user.id)).password_hash)


async def test_expired_and_unknown_tokens_are_rejected(client, outbox):
    user, _ = await make_user(UserRole.EMPLOYEE)
    await client.post("/api/auth/forgot-password", json={"identifier": user.domain_id})
    async with SessionLocal() as s:
        await s.execute(update(PasswordResetToken).values(expires_at=datetime.now(timezone.utc) - timedelta(minutes=1)))
        await s.commit()
    assert (await client.post("/api/auth/reset-password", json={"token": outbox.token(), "newPassword": "long-enough-pw"})).status_code == 400
    assert (await client.post("/api/auth/reset-password", json={"token": "x" * 43, "newPassword": "long-enough-pw"})).status_code == 400


async def test_a_new_request_invalidates_the_previous_link(client, outbox):
    user, _ = await make_user(UserRole.EMPLOYEE)
    await client.post("/api/auth/forgot-password", json={"identifier": user.domain_id})
    first = outbox.token()
    await client.post("/api/auth/forgot-password", json={"identifier": user.domain_id})
    assert (await client.post("/api/auth/reset-password", json={"token": first, "newPassword": "long-enough-pw"})).status_code == 400
    assert (await client.post("/api/auth/reset-password", json={"token": outbox.token(), "newPassword": "long-enough-pw"})).status_code == 200


async def test_tokens_are_stored_hashed(client, outbox):
    user, _ = await make_user(UserRole.EMPLOYEE)
    await client.post("/api/auth/forgot-password", json={"identifier": user.domain_id})
    async with SessionLocal() as s:
        rows = (await s.execute(select(PasswordResetToken))).scalars().all()
    assert len(rows) == 1 and rows[0].token_hash != outbox.token() and len(rows[0].token_hash) == 64


async def test_weak_password_is_rejected_and_keeps_the_link_usable(client, outbox):
    user, _ = await make_user(UserRole.EMPLOYEE)
    await client.post("/api/auth/forgot-password", json={"identifier": user.domain_id})
    assert (await client.post("/api/auth/reset-password", json={"token": outbox.token(), "newPassword": "short"})).status_code == 422
    assert (await client.post("/api/auth/reset-password", json={"token": outbox.token(), "newPassword": "long-enough-pw"})).status_code == 200


async def test_forgot_password_is_rate_limited_per_account(client, outbox, monkeypatch):
    from app.core.config import settings
    from app.routers import auth
    monkeypatch.setattr(settings, "reset_rate_limit", 2)
    auth._attempts.clear()
    codes = [(await client.post("/api/auth/forgot-password", json={"identifier": "ratelimited"})).status_code for _ in range(3)]
    assert codes == [200, 200, 429]


# ── Invites ───────────────────────────────────────────────────────────────────────────

NEW = {"name": "Nia New", "domainId": "nia", "email": "nia@example.com", "role": "TEAM_LEAD"}


async def test_creating_a_user_without_password_sends_an_invite_when_smtp_is_on(client, outbox):
    _, admin = await make_user(UserRole.ADMIN)
    await enable_smtp(client, admin)
    r = await client.post("/api/users", json=NEW, headers=admin)
    assert r.status_code == 201 and r.json()["inviteSent"] is True
    assert outbox.sent[0]["invite"] is True and outbox.sent[0]["to"] == "nia@example.com"
    assert (await client.post("/api/auth/reset-password", json={"token": outbox.token(), "newPassword": "my-own-password"})).status_code == 200
    assert (await client.post("/api/auth/login", json={"domainId": "nia", "password": "my-own-password"})).status_code == 200


async def test_no_invite_without_smtp_or_when_a_password_is_given(client, outbox):
    _, admin = await make_user(UserRole.ADMIN)
    assert (await client.post("/api/users", json=NEW, headers=admin)).json()["inviteSent"] is False
    await enable_smtp(client, admin)
    r = await client.post("/api/users", json={**NEW, "domainId": "nia2", "password": "given-password"}, headers=admin)
    assert r.json()["inviteSent"] is False and outbox.sent == []


# ── Bulk import ───────────────────────────────────────────────────────────────────────

async def test_bulk_import_creates_good_rows_and_reports_bad_ones(client, outbox):
    _, admin = await make_user(UserRole.ADMIN)
    rows = [
        {"name": "A One", "domainId": "a1", "email": "a1@example.com", "role": "team lead"},
        {"name": "B Two", "domainId": "b2", "email": "b2@example.com", "role": "IT", "password": "supplied-pass"},
        {"name": "Bad Mail", "domainId": "bad", "email": "not-an-email"},
        {"name": "Dup", "domainId": "A1", "email": "dup@example.com"},
        {"name": "Odd Role", "domainId": "odd", "email": "odd@example.com", "role": "BOSS"},
        {"name": "Short", "domainId": "short", "email": "s@example.com", "password": "abc"},
    ]
    r = await client.post("/api/users/bulk", json={"users": rows}, headers=admin)
    assert r.status_code == 200, r.text
    out = r.json()
    assert [c["domainId"] for c in out["created"]] == ["a1", "b2"]
    assert [(e["row"], e["domainId"]) for e in out["errors"]] == [(3, "bad"), (4, "a1"), (5, "odd"), (6, "short")]
    a1, b2 = out["created"]
    assert a1["tempPassword"] and a1["inviteSent"] is False  # no SMTP: temp password handed back once
    assert b2["tempPassword"] is None
    assert (await client.post("/api/auth/login", json={"domainId": "a1", "password": a1["tempPassword"]})).status_code == 200
    assert (await client.post("/api/auth/login", json={"domainId": "b2", "password": "supplied-pass"})).status_code == 200
    users = {u["domainId"]: u for u in (await client.get("/api/users", headers=admin)).json()}
    assert users["a1"]["role"] == "TEAM_LEAD" and users["b2"]["role"] == "IT"


async def test_bulk_import_sends_invites_instead_of_temp_passwords_when_smtp_is_on(client, outbox):
    _, admin = await make_user(UserRole.ADMIN)
    await enable_smtp(client, admin)
    r = await client.post("/api/users/bulk", json={"users": [NEW]}, headers=admin)
    created = r.json()["created"][0]
    assert created["inviteSent"] is True and created["tempPassword"] is None and len(outbox.sent) == 1


async def test_bulk_import_resolves_company_department_designation_by_name_or_code(client, outbox):
    _, admin = await make_user(UserRole.ADMIN)
    co = (await client.post("/api/companies", json={"name": "Acme Ltd", "code": "ACME", "active": True}, headers=admin)).json()
    dep = (await client.post("/api/departments", json={"name": "Ops", "code": "OPS", "companyIds": [co["id"]], "active": True}, headers=admin)).json()
    rows = [{**NEW, "company": "acme", "department": "Ops"},
            {**NEW, "domainId": "nia2", "company": "Nope Inc"}]
    out = (await client.post("/api/users/bulk", json={"users": rows}, headers=admin)).json()
    assert len(out["created"]) == 1 and out["errors"][0]["error"] == 'Unknown company "Nope Inc"'
    user = next(u for u in (await client.get("/api/users", headers=admin)).json() if u["domainId"] == "nia")
    assert user["companyId"] == co["id"] and user["departmentId"] == dep["id"]


async def test_bulk_import_is_admin_only_and_capped(client, outbox):
    _, lead = await make_user(UserRole.TEAM_LEAD)
    _, admin = await make_user(UserRole.ADMIN)
    assert (await client.post("/api/users/bulk", json={"users": [NEW]}, headers=lead)).status_code == 403
    too_many = [{**NEW, "domainId": f"u{i}"} for i in range(201)]
    assert (await client.post("/api/users/bulk", json={"users": too_many}, headers=admin)).status_code == 422


async def test_changing_the_password_revokes_outstanding_links(client, outbox):
    user, headers = await make_user(UserRole.EMPLOYEE)
    await client.post("/api/auth/forgot-password", json={"identifier": user.domain_id})
    r = await client.post("/api/auth/change-password", json={"currentPassword": "password123", "newPassword": "changed-password"}, headers=headers)
    assert r.status_code == 200
    assert (await client.post("/api/auth/reset-password", json={"token": outbox.token(), "newPassword": "long-enough-pw"})).status_code == 400


async def test_whitespace_only_bulk_password_is_rejected(client, outbox):
    _, admin = await make_user(UserRole.ADMIN)
    out = (await client.post("/api/users/bulk", json={"users": [{**NEW, "password": " " * 8}]}, headers=admin)).json()
    assert out["created"] == [] and out["errors"][0]["error"].startswith("Password")
