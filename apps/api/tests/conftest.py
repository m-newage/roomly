import os

os.environ["JWT_SECRET"] = "test-secret-0123456789-0123456789-0123456789"
os.environ["DATABASE_URL"] = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+psycopg://smartroom:smartroom@127.0.0.1:55432/smartroom_test"
)
os.environ["LOGIN_RATE_LIMIT"] = "1000"
os.environ["RESET_RATE_LIMIT"] = "1000"
os.environ["PASSWORD_LOGIN_ENABLED"] = "true"
os.environ["MS_CLIENT_SECRET"] = "test-client-secret-not-real"
os.environ["APP_URL"] = "http://localhost:3000"
os.environ["ENVIRONMENT"] = "development"

from datetime import datetime, timedelta, timezone  # noqa: E402

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from sqlalchemy import create_engine, text  # noqa: E402

from app.core.security import create_token, hash_password  # noqa: E402
from app.db.session import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Room, RoomType, User, UserRole  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def _migrate():
    """Build the schema through the real Alembic migration, so tests cover the constraints."""
    engine = create_engine(os.environ["DATABASE_URL"])
    with engine.begin() as c:
        c.execute(text("DROP SCHEMA public CASCADE"))
        c.execute(text("CREATE SCHEMA public"))
    engine.dispose()
    command.upgrade(Config("alembic.ini"), "head")


@pytest_asyncio.fixture(autouse=True)
async def _clean():
    yield
    async with SessionLocal() as s:
        await s.execute(text(
            "TRUNCATE login_transactions, auth_sessions, audit_logs, service_requests, booking_attachments, bookings, blocked_slots, "
            "rooms, users, password_reset_tokens, app_settings, companies, departments, designations CASCADE"))
        await s.commit()


@pytest_asyncio.fixture
async def client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


async def make_user(role: UserRole = UserRole.TEAM_LEAD, name: str | None = None, active: bool = True) -> tuple[User, dict]:
    async with SessionLocal() as s:
        u = User(name=name or f"{role.value.title()} User", domain_id=f"{role.value.lower()}-{os.urandom(3).hex()}",
                 email="u@example.com", role=role, password_hash=hash_password("password123"), active=active)
        s.add(u)
        await s.commit()
    return u, {"Authorization": f"Bearer {create_token(u.id)}"}


async def make_room(name="Room A", capacity=10, **kw) -> Room:
    async with SessionLocal() as s:
        r = Room(name=name, type=RoomType.CONFERENCE, block="Main", capacity=capacity, **kw)
        s.add(r)
        await s.commit()
    return r


def slot(hours_from_now: int = 48, length: int = 1) -> tuple[str, str]:
    """A future slot that is always on a working day (the office is closed on Sunday).

    Offsets of 48h or more are measured from the next Monday 10:00 Asia/Kolkata (minus 48h), so
    slot(48), slot(49), slot(72)... keep their relative spacing whatever day the tests run on.
    Negative offsets are real past times.
    """
    from zoneinfo import ZoneInfo

    if hours_from_now < 0:
        start = (datetime.now(timezone.utc) + timedelta(hours=hours_from_now)).replace(minute=0, second=0, microsecond=0)
    else:
        d = datetime.now(ZoneInfo("Asia/Kolkata")).replace(hour=10, minute=0, second=0, microsecond=0) + timedelta(days=3)
        while d.isoweekday() != 1:
            d += timedelta(days=1)
        start = d + timedelta(hours=hours_from_now - 48)
    return start.isoformat(), (start + timedelta(hours=length)).isoformat()


def booking_body(room_id: str | None, start: str, end: str, **kw) -> dict:
    body = {"roomId": room_id, "title": "Weekly sync", "startTime": start, "endTime": end, "participants": 4,
            "company": "Acme", "department": "Ops", "chairPerson": "Pat"}
    body.update(kw)
    return body


@pytest.fixture
def employee():
    return make_user(UserRole.EMPLOYEE)
