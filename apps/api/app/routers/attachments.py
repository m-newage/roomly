import os
import re
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import func, select

from app.core.config import settings
from app.core.deps import STAFF_ROLES, CurrentUser, Session
from app.models import Booking, BookingAttachment, UserRole
from app.serializers import attachment_out

router = APIRouter(prefix="/api", tags=["attachments"])

ALLOWED = {
    "application/pdf", "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "image/png", "image/jpeg", "image/gif", "image/webp", "text/plain",
}


def _dir() -> Path:
    d = Path(settings.upload_dir) / "bookings"
    d.mkdir(parents=True, exist_ok=True)
    return d


_MAGIC = {
    "application/pdf": (b"%PDF",),
    "image/png": (b"\x89PNG",),
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/gif": (b"GIF8",),
    "image/webp": (b"RIFF",),
    # Office files are zip containers (docx/xlsx/pptx) or OLE2 (doc/xls/ppt)
    "application/zip": (b"PK\x03\x04",),
}
_ZIP_OFFICE = ("openxmlformats", "opendocument")
_OLE = ("msword", "ms-excel", "ms-powerpoint")


def _sniff_ok(mime: str | None, head: bytes) -> bool:
    """Reject files whose first bytes contradict the declared type. Types with no signature (text, csv) must be printable."""
    mime = mime or ""
    if mime in _MAGIC:
        return head.startswith(_MAGIC[mime])
    if any(t in mime for t in _ZIP_OFFICE):
        return head.startswith(b"PK\x03\x04")
    if any(t in mime for t in _OLE):
        return head.startswith(b"\xd0\xcf\x11\xe0") or head.startswith(b"PK\x03\x04")
    if mime.startswith("text/"):
        return b"\x00" not in head and not head.lstrip().lower().startswith((b"<html", b"<!doctype", b"<script", b"<svg"))
    return True

@router.post("/bookings/{booking_id}/attachments", status_code=201)
async def upload(booking_id: str, files: list[UploadFile], actor: CurrentUser, session: Session):
    booking = await session.get(Booking, booking_id)
    if not booking:
        raise HTTPException(404, "Booking not found")
    if booking.user_id != actor.id and actor.role is not UserRole.ADMIN:
        raise HTTPException(403, "Only the booking creator or admin can add attachments")
    existing = (await session.execute(select(func.count()).select_from(BookingAttachment).where(BookingAttachment.booking_id == booking_id))).scalar_one()
    if existing + len(files) > settings.max_files_per_booking:
        raise HTTPException(400, f"Attachment limit is {settings.max_files_per_booking} files per booking")
    for f in files:
        if f.content_type not in ALLOWED:
            raise HTTPException(400, f"File type not allowed: {f.content_type}")

    for f in files:
        head = await f.read(16)
        await f.seek(0)
        if not _sniff_ok(f.content_type, head):
            raise HTTPException(400, f"File content does not match its type ({f.content_type})")

    saved: list[tuple[Path, BookingAttachment]] = []
    try:
        for f in files:
            ext = re.sub(r"[^a-z0-9.]", "", Path(f.filename or "").suffix.lower())[:10]
            name = f"{uuid.uuid4()}{ext}"
            path = _dir() / name
            size = 0
            with path.open("wb") as out:
                while chunk := await f.read(1024 * 1024):
                    size += len(chunk)
                    if size > settings.max_upload_bytes:
                        out.close()
                        path.unlink(missing_ok=True)
                        raise HTTPException(400, f"File too large (max {settings.max_upload_bytes // 1024 // 1024} MB)")
                    out.write(chunk)
            att = BookingAttachment(booking_id=booking_id, filename=name, original_name=(f.filename or "file")[:500],
                                    size=size, mime_type=f.content_type or "application/octet-stream", uploaded_by=actor.id)
            saved.append((path, att))
            session.add(att)
        await session.commit()
    except BaseException:
        await session.rollback()
        for path, _ in saved:
            path.unlink(missing_ok=True)
        raise
    return [attachment_out(a) for _, a in saved]


@router.get("/attachments/{attachment_id}/download")
async def download(attachment_id: str, actor: CurrentUser, session: Session):
    att = await session.get(BookingAttachment, attachment_id)
    if not att:
        raise HTTPException(404, "Attachment not found")
    booking = await session.get(Booking, att.booking_id)
    if booking.user_id != actor.id and actor.role not in STAFF_ROLES:
        raise HTTPException(403, "Access denied")
    path = _dir() / os.path.basename(att.filename)
    if not path.exists():
        raise HTTPException(404, "File not found on disk")
    return FileResponse(path, media_type=att.mime_type, filename=att.original_name,
                        headers={"X-Content-Type-Options": "nosniff"})


@router.delete("/bookings/{booking_id}/attachments/{attachment_id}")
async def delete(booking_id: str, attachment_id: str, actor: CurrentUser, session: Session):
    booking = await session.get(Booking, booking_id)
    if not booking:
        raise HTTPException(404, "Booking not found")
    if booking.user_id != actor.id and actor.role not in {UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN}:
        raise HTTPException(403, "Only the booking creator, reception, or admin can delete attachments")
    att = await session.get(BookingAttachment, attachment_id)
    if not att or att.booking_id != booking_id:
        raise HTTPException(404, "Attachment not found")
    await session.delete(att)
    await session.commit()
    (_dir() / os.path.basename(att.filename)).unlink(missing_ok=True)
    return {"success": True}
