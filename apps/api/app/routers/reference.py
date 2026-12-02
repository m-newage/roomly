"""Small admin-managed lookup tables: companies, departments, designations, facilities, room blocks."""
from fastapi import APIRouter, HTTPException, Request
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core.deps import ADMIN, CurrentUser, Session, client_ip
from app.models import Company, Department, Designation, Facility, RoomBlockConfig
from app.schemas.common import CamelModel
from app.services.audit import audit


def build_router(prefix: str, model, schema, label: str, audit_prefix: str | None, to_out) -> APIRouter:
    router = APIRouter(prefix=f"/api/{prefix}", tags=[prefix])

    @router.get("")
    async def list_items(_: CurrentUser, session: Session):
        return [to_out(i) for i in (await session.execute(select(model).order_by(model.name))).scalars()]

    @router.post("", status_code=201, dependencies=[ADMIN])
    async def create_item(body: schema, actor: CurrentUser, request: Request, session: Session):  # type: ignore[valid-type]
        item = model(**body.model_dump())  # type: ignore[attr-defined]
        session.add(item)
        if audit_prefix:
            audit(session, actor, f"{audit_prefix}_CREATED", f'Created {label} "{item.name}"', client_ip(request))
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            raise HTTPException(409, f"A {label} with that name or code already exists")
        return to_out(item)

    @router.put("/{item_id}", dependencies=[ADMIN])
    async def update_item(item_id: str, body: schema, actor: CurrentUser, request: Request, session: Session):  # type: ignore[valid-type]
        item = await session.get(model, item_id)
        if not item:
            raise HTTPException(404, f"{label.capitalize()} not found")
        for k, v in body.model_dump().items():  # type: ignore[attr-defined]
            setattr(item, k, v)
        if audit_prefix:
            audit(session, actor, f"{audit_prefix}_UPDATED", f'Updated {label} "{item.name}"', client_ip(request))
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            raise HTTPException(409, f"A {label} with that name or code already exists")
        return to_out(item)

    @router.delete("/{item_id}", dependencies=[ADMIN])
    async def delete_item(item_id: str, actor: CurrentUser, request: Request, session: Session):
        item = await session.get(model, item_id)
        if not item:
            raise HTTPException(404, f"{label.capitalize()} not found")
        if audit_prefix:
            audit(session, actor, f"{audit_prefix}_DELETED", f'Deleted {label} "{item.name}"', client_ip(request))
        await session.delete(item)
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            raise HTTPException(409, f"This {label} is in use and cannot be deleted")
        return {"success": True}

    return router


class CompanyIn(CamelModel):
    name: str = Field(min_length=1, max_length=200)
    code: str = Field(min_length=1, max_length=50)
    active: bool = True


class ScopedIn(CompanyIn):
    company_ids: list[str] = []


class FacilityIn(CamelModel):
    name: str = Field(min_length=1, max_length=100)
    active: bool = True


class BlockIn(CamelModel):
    name: str = Field(min_length=1, max_length=100)
    code: str = Field(min_length=1, max_length=50)
    active: bool = True
    it_email: str = Field(default="", max_length=500)
    reception_email: str = Field(default="", max_length=500)
    admin_email: str = Field(default="", max_length=500)


def _base(i) -> dict:
    return {"id": i.id, "name": i.name, "code": i.code, "active": i.active}


routers = [
    build_router("companies", Company, CompanyIn, "company", "COMPANY", _base),
    build_router("departments", Department, ScopedIn, "department", "DEPARTMENT",
                 lambda i: {**_base(i), "companyIds": i.company_ids}),
    build_router("designations", Designation, ScopedIn, "designation", "DESIGNATION",
                 lambda i: {**_base(i), "companyIds": i.company_ids}),
    build_router("facilities", Facility, FacilityIn, "facility", None,
                 lambda i: {"id": i.id, "name": i.name, "active": i.active}),
    build_router("blocks", RoomBlockConfig, BlockIn, "room block", None,
                 lambda i: {**_base(i), "itEmail": i.it_email, "receptionEmail": i.reception_email, "adminEmail": i.admin_email}),
]
