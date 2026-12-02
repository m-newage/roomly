"""python -m app.seed  — create the first admin (and optional demo data with --demo)."""
import asyncio
import secrets
import sys

from sqlalchemy import select

from app.core.config import settings
from app.core.security import hash_password
from app.db.session import SessionLocal
from app.models import Company, Department, Designation, Facility, Room, RoomType, User, UserRole


async def main(demo: bool) -> None:
    async with SessionLocal() as s:
        if not (await s.execute(select(User).where(User.domain_id == settings.admin_domain_id))).scalar_one_or_none():
            password = settings.admin_password or secrets.token_urlsafe(12)
            s.add(User(name="Administrator", domain_id=settings.admin_domain_id, email="admin@example.com",
                       role=UserRole.ADMIN, manual_role=True, password_hash=hash_password(password)))
            print(f"Created admin '{settings.admin_domain_id}'" + ("" if settings.admin_password else f" with password: {password}"))
        if demo and not (await s.execute(select(Room))).first():
            acme = Company(name="Acme Corp", code="ACME")
            s.add(acme)
            await s.flush()
            s.add_all([Department(name="Operations", code="OPS", company_ids=[acme.id]),
                       Designation(name="Manager", code="MGR", company_ids=[acme.id])]
                      + [Facility(name=n) for n in ("Projector", "Whiteboard", "Video Conferencing")])
            s.add_all([Room(name="Boardroom", type=RoomType.BOARD, block="Main", capacity=16, facilities=["Projector", "Video Conferencing"]),
                       Room(name="Meeting Room 1", type=RoomType.CONFERENCE, block="Main", capacity=8, facilities=["Whiteboard"])])
            print("Created demo company, facilities and rooms")
        await s.commit()


asyncio.run(main("--demo" in sys.argv))
