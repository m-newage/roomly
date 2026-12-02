import re
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import text

from app.core.config import settings as cfg
from app.core.deps import ADMIN, CurrentUser, Session, client_ip
from app.services.audit import audit
from app.services import email as mail
from app.services.settings import get_portal, get_setting, set_setting

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("/portal")
async def read_portal(_: CurrentUser, session: Session):
    return await get_portal(session)


def _validate_portal(c: dict) -> None:
    from zoneinfo import ZoneInfo

    def bad(msg: str):
        raise HTTPException(400, msg)

    for k in ("maxBookingDuration",):
        if k in c and not (isinstance(c[k], (int, float)) and not isinstance(c[k], bool) and 0 < c[k] <= 24):
            bad(f"{k} must be a number of hours between 0 and 24")
    for k in ("maxAdvanceBookingDays", "requireApprovalAboveCapacity"):
        if k in c and not (isinstance(c[k], int) and not isinstance(c[k], bool) and 0 <= c[k] <= 3650):
            bad(f"{k} must be a whole number of 0 or more")
    for k in ("autoApproveBookings", "allowWeekendBookings", "maintenanceMode", "emailNotifications", "itAutoAssign"):
        if k in c and not isinstance(c[k], bool):
            bad(f"{k} must be true or false")
    if "workingDays" in c and not (isinstance(c["workingDays"], list) and c["workingDays"]
                                   and all(type(d) is int and 1 <= d <= 7 for d in c["workingDays"])
                                   and len(set(c["workingDays"])) == len(c["workingDays"])):
        bad("workingDays must be a list of different weekday numbers 1 (Monday) to 7 (Sunday)")
    for k in ("workStart", "workEnd"):
        if k in c and not (isinstance(c[k], str) and re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", c[k])):
            bad(f"{k} must be a time between 00:00 and 23:59, like 09:00")
    if "workStart" in c and "workEnd" in c and c["workStart"] >= c["workEnd"]:
        bad("workStart must be earlier than workEnd")
    if c.get("timezone"):
        try:
            ZoneInfo(c["timezone"])
        except Exception:
            bad("timezone must be a valid IANA name such as Asia/Kolkata")
    for k, limit in (("portalName", 100), ("maintenanceMessage", 500)):
        if k in c and not (isinstance(c[k], str) and len(c[k]) <= limit):
            bad(f"{k} must be text of at most {limit} characters")
    if "portalName" in c and not c["portalName"].strip():
        bad("portalName cannot be empty")


@router.put("/portal", dependencies=[ADMIN])
async def write_portal(body: dict, actor: CurrentUser, request: Request, session: Session):
    from app.services.settings import PORTAL_DEFAULTS

    clean = {k: body[k] for k in PORTAL_DEFAULTS if k in body}
    _validate_portal(clean)
    # Merge into what is stored: a partial update must not reset the settings that were not sent
    current = await get_portal(session)
    merged = {**current, **clean}
    if merged["workStart"] >= merged["workEnd"]:
        raise HTTPException(400, "workStart must be earlier than workEnd")
    changed = [f"{k}: {current.get(k)!r} -> {v!r}" for k, v in clean.items() if current.get(k) != v]
    await set_setting(session, "portal", merged)
    audit(session, actor, "SETTINGS_UPDATED",
          "Portal settings updated" + (f" ({'; '.join(changed)[:900]})" if changed else " (no changes)"), client_ip(request))
    await session.commit()
    return merged


@router.get("/database", dependencies=[ADMIN])
async def database_info(session: Session):
    """Read-only connection details for the admin page. The password is never returned."""
    url = urlparse(cfg.database_url.replace("postgresql+psycopg", "postgresql"))
    version = (await session.execute(text("SHOW server_version"))).scalar_one()
    revision = (await session.execute(text("SELECT version_num FROM alembic_version"))).scalar_one_or_none()
    return {
        "host": url.hostname, "port": url.port or 5432, "database": url.path.lstrip("/"),
        "user": url.username, "serverVersion": version, "schemaRevision": revision, "readOnly": True,
    }


SMTP_FIELDS = ("enabled", "host", "port", "useTls", "username", "fromAddress", "fromName", "replyToAddress",
               "sendBookingConfirmation", "sendCancellationNotice", "sendITTaskNotification", "sendDailyDigest", "ccReception")
SMTP_DEFAULTS = {"enabled": False, "host": "", "port": 587, "useTls": True, "username": "", "fromAddress": "",
                 "fromName": "Roomly", "replyToAddress": "", "sendBookingConfirmation": True,
                 "sendCancellationNotice": True, "sendITTaskNotification": True, "sendDailyDigest": False, "ccReception": True}


def _smtp_public(cfg: dict | None) -> dict:
    cfg = cfg or {}
    out = {k: cfg.get(k, SMTP_DEFAULTS[k]) for k in SMTP_FIELDS}
    out["password"] = mail.MASK if cfg.get("password") else ""
    return out


async def _merged_smtp(session, body: dict) -> dict:
    old = await get_setting(session, "smtp") or {}
    cfg = {k: body[k] for k in SMTP_FIELDS if k in body}
    if "port" in cfg and not (isinstance(cfg["port"], int) and 0 < cfg["port"] < 65536):
        raise HTTPException(400, "port must be 1-65535")
    pw = body.get("password")
    cfg["password"] = old.get("password", "") if pw in (None, mail.MASK) else (mail.encrypt(pw) if pw else "")
    return {**old, **cfg}


@router.get("/smtp", dependencies=[ADMIN])
async def read_smtp(session: Session):
    return _smtp_public(await get_setting(session, "smtp"))


@router.put("/smtp", dependencies=[ADMIN])
async def write_smtp(body: dict, actor: CurrentUser, request: Request, session: Session):
    cfg = await _merged_smtp(session, body)
    await set_setting(session, "smtp", cfg)
    audit(session, actor, "SETTINGS_UPDATED", "SMTP settings updated", client_ip(request))
    await session.commit()
    return _smtp_public(cfg)


@router.post("/smtp/test", dependencies=[ADMIN])
async def test_smtp(body: dict, session: Session):
    to = (body.get("recipientEmail") or "").strip()
    if "@" not in to:
        raise HTTPException(400, "recipientEmail is required")
    incoming = body.get("settings") or body
    saved = await get_setting(session, "smtp") or {}
    cfg = await _merged_smtp(session, incoming)
    # Never send the saved password to a different server than the one it was saved for.
    if any(k in incoming and incoming[k] != saved.get(k) for k in ("host", "port", "username", "useTls")) \
            and incoming.get("password") in (None, mail.MASK):
        cfg["password"] = ""
    if not cfg.get("host"):
        raise HTTPException(400, "SMTP host is required")
    try:
        await mail.send_test(cfg, to)
    except Exception as e:  # noqa: BLE001
        return {"success": False, "message": f"Failed: {e}"}
    return {"success": True, "message": f"Test e-mail sent to {to}"}
