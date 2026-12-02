from fastapi import APIRouter, HTTPException, Request
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core.deps import ADMIN, STAFF, CurrentUser, Session, client_ip
from app.core.security import hash_password
from app.models import User, UserRole
from app.schemas.common import CamelModel
from app.serializers import user_out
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


@router.post("", status_code=201, dependencies=[ADMIN])
async def create_user(body: UserIn, actor: CurrentUser, request: Request, session: Session):
    user = User(
        name=body.name, domain_id=body.domain_id.strip().lower(), email=body.email, role=body.role,
        manual_role=True, company_id=body.company_id, department_id=body.department_id,
        designation_id=body.designation_id, active=body.active,
        password_hash=hash_password(body.password) if body.password else None,
    )
    session.add(user)
    audit(session, actor, "USER_CREATED", f'Created user "{body.name}" — Domain: {user.domain_id}, Role: {body.role.value}', client_ip(request))
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "A user with that domain ID already exists")
    return user_out(user)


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
    if "domain_id" in data:
        data["domain_id"] = data["domain_id"].strip().lower()
    for k, v in data.items():
        setattr(user, k, v)
    audit(session, actor, "USER_UPDATED", f'Updated user "{user.name}" — Role: {old_role.value} -> {user.role.value}, Active: {old_active} -> {user.active}', client_ip(request))
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "A user with that domain ID already exists")
    return user_out(user)


@router.put("/{user_id}/reset-password", dependencies=[ADMIN])
async def reset_password(user_id: str, body: PasswordIn, actor: CurrentUser, request: Request, session: Session):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "User not found")
    user.password_hash = hash_password(body.new_password)
    audit(session, actor, "PASSWORD_CHANGED", f'Password reset for "{user.name}"', client_ip(request))
    await session.commit()
    return {"success": True}


@router.patch("/{user_id}/email", dependencies=[STAFF])
async def update_user_email(user_id: str, body: EmailPatch, actor: CurrentUser, request: Request, session: Session):
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "User not found")
    user.email = body.email
    audit(session, actor, "USER_UPDATED", f'Email updated for "{user.name}"', client_ip(request))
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
