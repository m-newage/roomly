"""Booking e-mail via SMTP. Settings live in app_settings['smtp']; the password is encrypted at rest."""
import asyncio
import base64
import hashlib
import html
import logging
import smtplib
import ssl
from email.message import EmailMessage

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.services.settings import get_portal, get_setting

log = logging.getLogger("roomly.email")
MASK = "********"


def _fernet() -> Fernet:
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256((settings.smtp_encryption_key or settings.jwt_secret).encode()).digest()))


def encrypt(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def decrypt(value: str) -> str:
    try:
        return _fernet().decrypt(value.encode()).decode()
    except InvalidToken:
        log.error("Cannot decrypt the stored SMTP password (was JWT_SECRET/SMTP_ENCRYPTION_KEY changed?). Re-enter it in Admin > SMTP.")
        return ""


def split_emails(*values: str | list[str] | None) -> list[str]:
    out: list[str] = []
    for v in values:
        items = v if isinstance(v, list) else (v or "").replace(";", ",").split(",")
        for e in items:
            e = e.strip()
            if e and "@" in e and e.lower() not in (x.lower() for x in out):
                out.append(e)
    return out


def _send_sync(cfg: dict, to: list[str], subject: str, body_html: str) -> None:
    msg = EmailMessage()
    sender = cfg.get("fromAddress") or cfg.get("username")
    msg["From"] = f'{cfg.get("fromName")} <{sender}>' if cfg.get("fromName") else sender
    if cfg.get("replyToAddress"):
        msg["Reply-To"] = cfg["replyToAddress"]
    msg["To"] = ", ".join(to)
    msg["Subject"] = subject
    msg.set_content("This message needs an HTML-capable mail client.")
    msg.add_alternative(body_html, subtype="html")
    host, port = cfg["host"], int(cfg.get("port") or 587)
    mode = ("ssl" if port == 465 else "starttls") if cfg.get("useTls", True) else "none"
    ctx = ssl.create_default_context()
    if mode == "ssl":
        server: smtplib.SMTP = smtplib.SMTP_SSL(host, port, timeout=20, context=ctx)
    else:
        server = smtplib.SMTP(host, port, timeout=20)
    with server:
        if mode == "starttls":
            server.starttls(context=ctx)
        if cfg.get("username"):
            server.login(cfg["username"], decrypt(cfg.get("password", "")))
        server.send_message(msg)


async def smtp_config(session: AsyncSession) -> dict | None:
    cfg = await get_setting(session, "smtp")
    return cfg if cfg and cfg.get("enabled") and cfg.get("host") else None


async def send_test(cfg: dict, to: str) -> None:
    await asyncio.to_thread(_send_sync, cfg, [to], "Roomly test e-mail", "<p>SMTP is configured correctly.</p>")


async def deliver(cfg: dict, to: list[str], subject: str, body_html: str) -> None:
    """Fire-and-forget safe: never raises, so a mail outage cannot fail a booking."""
    if not to:
        return
    try:
        await asyncio.to_thread(_send_sync, cfg, to, subject, body_html)
    except Exception as e:  # noqa: BLE001
        log.error("E-mail to %s failed: %s", to, e)


# ── Templates ──────────────────────────────────────────────────────────────────


def _row(label: str, value: object) -> str:
    if value in (None, "", False):
        return ""
    return f'<tr><td style="padding:4px 12px 4px 0;color:#64748b">{html.escape(label)}</td><td style="padding:4px 0"><b>{html.escape(str(value))}</b></td></tr>'


def render(kind: str, b: dict) -> tuple[str, str]:
    """b: plain dict built by build_info(). Returns (subject, html)."""
    heads = {
        "confirmation": ("Booking confirmed" if b["status"] == "CONFIRMED" else "Booking received (awaiting approval)", "#4f46e5"),
        "approved": ("Booking approved", "#059669"),
        "cancelled": ("Booking cancelled", "#dc2626"),
        "requested": ("Room request awaiting approval", "#d97706"),
        "rejected": ("Room request rejected", "#dc2626"),
        "link": ("Meeting link ready", "#4f46e5"),
        "it": ("New IT task", "#d97706"),
        "service": ("New service request", "#d97706"),
    }
    title, color = heads[kind]
    rows = "".join([
        _row("Meeting", b["title"]), _row("When", b["when"]), _row("Room", b["room"] or "No room (virtual)"),
        _row("Mode", b["mode"]), _row("Platform", b["platform"]), _row("Link", b["link"]),
        _row("Meeting number", b["meeting_number"]), _row("Password", b["meeting_password"]),
        _row("Chair", b["chair"]), _row("Participants", b["participants"]), _row("Booked by", b["user"]),
        _row("Agenda", b["agenda"]), _row("Reason", b.get("reason")),
    ])
    if kind == "service" and b.get("services"):
        rows += _row("Services", "; ".join(b["services"]))
    body = (f'<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px">'
            f'<h2 style="color:{color};margin:0 0 12px">{html.escape(title)}</h2>'
            f'<table style="font-size:14px;border-collapse:collapse">{rows}</table>'
            f'<p style="margin-top:16px"><a href="{html.escape(settings.app_url)}">Open Roomly</a></p></div>')
    return f'{title}: {b["title"]}', body


async def recipients(kind: str, b: dict, blocks: dict) -> list[str]:
    cfg = blocks.get(b["block"] or "", {})
    if kind == "requested":
        return split_emails(b.get("approver_emails"), b["user_email"])
    if kind == "it":
        return split_emails(cfg.get("it_email"))
    if kind == "service":
        return split_emails(cfg.get("admin_email"), cfg.get("reception_email"))
    base = split_emails(b["user_email"], b["notify_emails"], b["room_notify_email"])
    if kind in ("confirmation", "cancelled") and blocks.get("__ccReception__", True):
        base = split_emails(base, cfg.get("reception_email"))
    return base


async def send_password_link(session_factory, to: str, name: str, link: str, *, invite: bool, minutes: int) -> None:
    """Background task: e-mail a set/reset-password link. Silently skipped when SMTP is not configured."""
    async with session_factory() as s:
        cfg = await smtp_config(s)
    if not cfg:
        log.warning("Password link for %s not sent: SMTP is not configured (Admin > SMTP).", to)
        return
    hours, rest = divmod(minutes, 60)
    valid = f"{hours} hour{'s' if hours != 1 else ''}" if not rest and hours else f"{minutes} minutes"
    title = "Welcome to Roomly" if invite else "Reset your Roomly password"
    intro = ("An account has been created for you. Choose a password to get started." if invite
             else "We received a request to reset your password. If it was not you, ignore this e-mail.")
    body = (f'<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px">'
            f'<h2 style="color:#4f46e5;margin:0 0 12px">{html.escape(title)}</h2>'
            f'<p>Hi {html.escape(name)},</p><p>{html.escape(intro)}</p>'
            f'<p><a href="{html.escape(link)}" style="display:inline-block;background:#4f46e5;color:#fff;'
            f'padding:10px 18px;border-radius:8px;text-decoration:none">Set password</a></p>'
            f'<p style="color:#64748b;font-size:13px">This link works once and expires in {valid}.</p></div>')
    await deliver(cfg, [to], title, body)


async def notify(session_factory, kind: str, info: dict) -> None:
    """Background task: loads SMTP settings itself, so it can outlive the request session."""
    from sqlalchemy import select
    from app.models import RoomBlockConfig

    async with session_factory() as s:
        portal = await get_portal(s)
        cfg = await smtp_config(s)
        if not cfg or portal.get("emailNotifications") is False:
            return
        blocks = {r.name: {"it_email": r.it_email, "reception_email": r.reception_email, "admin_email": r.admin_email}
                  for r in (await s.execute(select(RoomBlockConfig).where(RoomBlockConfig.active))).scalars()}
    toggle = {"confirmation": "sendBookingConfirmation", "approved": "sendBookingConfirmation",
              "cancelled": "sendCancellationNotice", "requested": "sendBookingConfirmation", "rejected": "sendCancellationNotice", "it": "sendITTaskNotification", "link": "sendITTaskNotification"}.get(kind)
    if toggle and cfg.get(toggle) is False:
        return
    blocks["__ccReception__"] = cfg.get("ccReception", True)
    to = await recipients(kind, info, blocks)
    subject, body = render(kind, info)
    await deliver(cfg, to, subject, body)


def build_info(booking, room, owner, tz, *, reason: str | None = None, services: list[str] | None = None) -> dict:
    """Snapshot of a booking as plain data (safe to use after the DB session is closed)."""
    from app.schemas.bookings import PLATFORM_LABELS

    fmt = "%a %d %b %Y, %H:%M"
    return {
        "id": booking.id, "title": booking.title, "status": booking.status.value,
        "when": f"{booking.start_time.astimezone(tz).strftime(fmt)} – {booking.end_time.astimezone(tz).strftime('%H:%M')} ({tz.key})",
        "room": f"{room.name} ({room.block})" if room else None, "block": room.block if room else None,
        "room_notify_email": room.notify_email if room else None,
        "mode": booking.meeting_mode.value.replace("_", " ").title(),
        "platform": PLATFORM_LABELS[booking.platform.value] if booking.platform else None,
        "link": booking.generated_link or booking.existing_link, "meeting_number": booking.meeting_number,
        "meeting_password": booking.meeting_password, "chair": booking.chair_person,
        "participants": booking.participants, "user": booking.user_name, "user_email": owner.email,
        "notify_emails": list(booking.notify_emails), "agenda": booking.agenda, "reason": reason,
        "services": services or [],
    }
