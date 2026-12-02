from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AppSetting

PORTAL_DEFAULTS = {
    "portalName": "ConferenceHub",
    "maxBookingDuration": 2,  # hours; applies to everyone
    "maxAdvanceBookingDays": 365,
    "autoApproveBookings": True,
    "requireApprovalAboveCapacity": 0,
    "allowWeekendBookings": False,  # False = bookings only on workingDays
    "workingDays": [1, 2, 3, 4, 5, 6],  # ISO weekday, 1 = Monday ... 7 = Sunday (Mon-Sat)
    "workStart": "09:00",
    "workEnd": "19:00",  # outside these hours the UI shows a warning; the API does not block
    "maintenanceMode": False,
    "maintenanceMessage": "",
    "emailNotifications": True,
    "itAutoAssign": True,
    "timezone": None,  # falls back to DEFAULT_TIMEZONE
}


async def get_setting(session: AsyncSession, key: str) -> dict | None:
    row = await session.get(AppSetting, key)
    return row.value if row else None


async def set_setting(session: AsyncSession, key: str, value: dict) -> None:
    row = await session.get(AppSetting, key)
    if row:
        row.value = value
    else:
        session.add(AppSetting(key=key, value=value))


async def get_portal(session: AsyncSession) -> dict:
    return {**PORTAL_DEFAULTS, **(await get_setting(session, "portal") or {})}
