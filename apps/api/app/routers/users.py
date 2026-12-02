import asyncio
import re
import secrets
import string

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core.config import settings
from app.core.deps import ADMIN, STAFF, CurrentUser, Session, client_ip
from app.core.security import hash_password
from app.db.session import SessionLocal
from app.models import Company, Department, Designation, User, UserRole
from app.schemas.common import CamelModel
from app.serializers import user_out
from app.services import email as mail
from app.services import password_reset as pwreset
from app.services.audit import audit

router = APIRouter(prefix="/api/users", tags=["users"])


class UserIn(CamelModel):
    name: str = Field(min_length=1, max_length=200)
    domain_id: str = Field(min_length=1, max_length=200)
    email: str = Field(max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    role: UserRole = UserRole.EMPLOYEE
    password: str | None = Field(default=None, min_length=8, max_length=200)
    company_id: str | None = None
    department_id: str | None = None
    designation_id: str | None = None
    active: bool = True
    send_invite: bool = True  # no password given + SMTP on: e-mail a set-your-password link


class UserPatch(CamelModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    domain_id: str | None = Field(default=None, min_length=1, max_length=200)
    email: str | None = Field(default=None, max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    role: UserRole | None = None
    company_id: str | None = None
    department_id: str | None = None
    designation_id: str | None = None
    active: bool | None = None


class PasswordIn(CamelModel):
    new_password: str = Field(min_length=8, max_length=200)


class EmailPatch(CamelModel):
    email: str = Field(max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@router.get("")
async def list_users(_: CurrentUser, session: Session):
    users = (await session.execute(select(User).order_by(User.name))).scalars()
    return [user_out(u) for u in users]


@router.get("/{user_id}")
async def get_user(user_id: str, _: CurrentUser, session: Session):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "User not found")
    return user_out(user)


async def _invite(session, bg: BackgroundTasks, user: User) -> bool:
    """Queue a set-your-password e-mail. Returns False (nothing queued) when SMTP is not configured."""
    if not await mail.smtp_config(session):
        return False
    token = await pwreset.issue_token(session, user, minutes=settings.invite_minutes)
    bg.add_task(mail.send_password_link, SessionLocal, user.email, user.name, pwreset.reset_link(token),
                invite=True, minutes=settings.invite_minutes)
    return True


@router.post("", status_code=201, dependencies=[ADMIN])
async def create_user(body: UserIn, actor: CurrentUser, request: Request, session: Session, bg: BackgroundTasks):
    user = User(
        name=body.name, domain_id=body.domain_id.strip().lower(), email=body.email, role=body.role,
        manual_role=True, company_id=body.company_id, department_id=body.department_id,
        designation_id=body.designation_id, active=body.active,
        password_hash=(await asyncio.to_thread(hash_password, body.password)) if body.password else None,
    )
    session.add(user)
    audit(session, actor, "USER_CREATED", f'Created user "{body.name}" — Domain: {user.domain_id}, Role: {body.role.value}', client_ip(request))
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        if "domain_id" in str(exc.orig):
            raise HTTPException(409, "A user with that user ID already exists")
        raise HTTPException(400, "Unknown company, department or designation")
    invite_sent = bool(not body.password and body.send_invite and body.active and await _invite(session, bg, user))
    await session.commit()
    return {**user_out(user), "inviteSent": invite_sent}


class BulkRow(CamelModel):
    name: str = Field(default="", max_length=200)
    domain_id: str = Field(default="", max_length=200)
    email: str = Field(default="", max_length=320)
    role: str = Field(default="", max_length=50)
    password: str | None = Field(default=None, max_length=200)
    company: str = Field(default="", max_length=200)  # name or code
    department: str = Field(default="", max_length=200)
    designation: str = Field(default="", max_length=200)


class BulkIn(CamelModel):
    users: list[BulkRow] = Field(min_length=1, max_length=200)
    send_invite: bool = True


def _temp_password() -> str:
    # Letters and digits only, so it survives being pasted into a spreadsheet or chat unchanged.
    return "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(12))


_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _lookup(items) -> dict[str, str]:
    out: dict[str, str] = {}
    for it in items:
        out[it.name.strip().lower()] = it.id
        out[it.code.strip().lower()] = it.id
    return out


@router.post("/bulk", dependencies=[ADMIN])
async def bulk_create(body: BulkIn, actor: CurrentUser, request: Request, session: Session, bg: BackgroundTasks):
    """Create many users at once. Rows are independent: bad rows are reported, good rows are created.

    A row with no password gets an e-mailed set-password link when SMTP is on (and `sendInvite`),
    otherwise a generated temporary password, returned once in the response.
    """
    companies = _lookup((await session.execute(select(Company).where(Company.active))).scalars())
    departments = _lookup((await session.execute(select(Department).where(Department.active))).scalars())
    designations = _lookup((await session.execute(select(Designation).where(Designation.active))).scalars())
    existing = set((await session.execute(select(User.domain_id))).scalars())
    smtp_on = bool(await mail.smtp_config(session))
    roles = {r.value.lower(): r for r in UserRole} | {r.name.lower(): r for r in UserRole}

    errors: list[dict] = []
    ready: list[tuple[int, BulkRow, UserRole, str, dict]] = []
    seen: set[str] = set()
    for i, r in enumerate(body.users, start=1):
        domain = r.domain_id.strip().lower()
        problem = None
        role = roles.get(r.role.strip().lower().replace(" ", "_") or "employee")
        if not r.name.strip() or not domain:
            problem = "Name and user ID are required"
        elif not _EMAIL_RE.match(r.email.strip()):
            problem = "Invalid e-mail address"
        elif role is None:
            problem = f"Unknown role \"{r.role}\" (use {', '.join(x.value for x in UserRole)})"
        elif r.password and (len(r.password) < 8 or not r.password.strip()):
            problem = "Password must be at least 8 characters"
        elif domain in existing or domain in seen:
            problem = "User ID already exists" if domain in existing else "Duplicate user ID in this file"
        refs = {}
        for field, table, label in (("company", companies, "company"), ("department", departments, "department"),
                                    ("designation", designations, "designation")):
            value = getattr(r, field).strip().lower()
            if problem or not value:
                continue
            if value not in table:
                problem = f'Unknown {label} "{getattr(r, field)}"'
            else:
                refs[f"{field}_id"] = table[value]
        if problem:
            errors.append({"row": i, "domainId": domain, "error": problem})
            continue
        seen.add(domain)
        ready.append((i, r, role, domain, refs))

    # bcrypt is slow and blocks a thread, so hash every row that needs it concurrently, off the event loop.
    temp: dict[int, str] = {}
    plain: dict[int, str] = {}
    for i, r, *_ in ready:
        if r.password:
            plain[i] = r.password
        elif not (smtp_on and body.send_invite):
            temp[i] = _temp_password()
    needs_hash = {**plain, **temp}
    hashes = dict(zip(needs_hash, await asyncio.gather(*(asyncio.to_thread(hash_password, p) for p in needs_hash.values()))))

    created: list[dict] = []
    for i, r, role, domain, refs in ready:
        user = User(name=r.name.strip(), domain_id=domain, email=r.email.strip(), role=role, manual_role=True,
                    password_hash=hashes.get(i), active=True, **refs)
        try:
            async with session.begin_nested():
                session.add(user)
                await session.flush()
        except IntegrityError:
            errors.append({"row": i, "domainId": domain, "error": "User ID already exists"})
            continue
        invited = i not in hashes and await _invite(session, bg, user)
        created.append({"row": i, "domainId": domain, "name": user.name, "inviteSent": invited,
                        "tempPassword": temp.get(i)})
    audit(session, actor, "USERS_IMPORTED", f"Bulk import: {len(created)} created, {len(errors)} skipped", client_ip(request))
    await session.commit()
    return {"created": created, "errors": sorted(errors, key=lambda e: e["row"])}


@router.put("/{user_id}", dependencies=[ADMIN])
async def update_user(user_id: str, body: UserPatch, actor: CurrentUser, request: Request, session: Session):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "User not found")
    data = body.model_dump(exclude_unset=True)
    if user.id == actor.id and (data.get("active") is False or data.get("role", actor.role) != UserRole.ADMIN):
        raise HTTPException(400, "You cannot deactivate or demote your own account")
    old_role, old_active = user.role, user.active
    if "role" in data and data["role"] != user.role:
        user.manual_role = True
    if data.get("domain_id") is None:
        data.pop("domain_id", None)  # null means "unchanged"
    else:
        data["domain_id"] = data["domain_id"].strip().lower()
    for k in ("name", "role", "active"):
        if k in data and data[k] is None:
            data.pop(k)
    for k, v in data.items():
        setattr(user, k, v)
    audit(session, actor, "USER_UPDATED", f'Updated user "{user.name}" — Role: {old_role.value} -> {user.role.value}, Active: {old_active} -> {user.active}', client_ip(request))
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "A user with that user ID already exists")
    return user_out(user)


@router.put("/{user_id}/reset-password", dependencies=[ADMIN])
async def reset_password(user_id: str, body: PasswordIn, actor: CurrentUser, request: Request, session: Session):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "User not found")
    user.password_hash = await asyncio.to_thread(hash_password, body.new_password)
    await pwreset.revoke_tokens(session, user)
    audit(session, actor, "PASSWORD_CHANGED", f'Password reset for "{user.name}"', client_ip(request))
    await session.commit()
    return {"success": True}


@router.patch("/{user_id}/email", dependencies=[STAFF])
async def update_user_email(user_id: str, body: EmailPatch, actor: CurrentUser, request: Request, session: Session):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "User not found")
    if actor.role != UserRole.ADMIN:
        # Password reset links go to the stored address, so changing it is a way to take over the account.
        # Staff may only fill in a missing address (booking on behalf of someone), never replace one.
        if user.email or user.role in (UserRole.ADMIN, UserRole.IT, UserRole.RECEPTION, UserRole.ADMINISTRATION):
            raise HTTPException(403, "Only an administrator can change an existing e-mail address")
    old = user.email
    user.email = body.email
    audit(session, actor, "USER_UPDATED", f'Email updated for "{user.name}" ({old or "none"} -> {body.email})', client_ip(request))
    await session.commit()
    return user_out(user)


@router.delete("/{user_id}", dependencies=[ADMIN])
async def delete_user(user_id: str, actor: CurrentUser, request: Request, session: Session):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "User not found")
    if user.id == actor.id:
        raise HTTPException(400, "You cannot delete your own account")
    audit(session, actor, "USER_DELETED", f'Deleted user "{user.name}"', client_ip(request))
    await session.delete(user)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "User has bookings or history. Deactivate the account instead.")
    return {"success": True}
