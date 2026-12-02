"""Public status page (`/`) and machine-readable status (`/api/status`).

Neither endpoint needs auth and neither exposes secrets: only versions, uptime and
reachability of the database.
"""
import asyncio
import os
import platform
import time
from pathlib import Path
from datetime import datetime, timezone

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy import text

from app.core.config import settings
from app.db.session import engine

router = APIRouter()
templates = Jinja2Templates(directory=Path(__file__).resolve().parent.parent / "templates")
_started = time.monotonic()
_started_at = datetime.now(timezone.utc)


_probe: dict = {"at": 0.0, "db": None}


async def _probe_db() -> dict:
    """The page is public and polls every 5 s, so share one probe between callers and bound its time."""
    if _probe["db"] is not None and time.monotonic() - _probe["at"] < 5:
        return _probe["db"]
    db: dict = {"ok": False, "latency_ms": None, "error": None}
    t0 = time.perf_counter()
    try:
        async def ping():
            async with engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
        await asyncio.wait_for(ping(), timeout=2)
        db.update(ok=True, latency_ms=round((time.perf_counter() - t0) * 1000, 1))
    except Exception as exc:  # report, never raise: the page must be able to show the failure
        db["error"] = type(exc).__name__
    _probe.update(at=time.monotonic(), db=db)
    return db


async def collect(request: Request) -> dict:
    db = await _probe_db()
    app = request.app
    routes = [
        {"path": path, "methods": sorted(m.upper() for m in ops if m.upper() not in ("HEAD", "OPTIONS")),
         "tag": (next(iter(ops.values())).get("tags") or ["other"])[0]}
        for path, ops in app.openapi()["paths"].items() if path.startswith("/api")
    ]
    out = {
        "status": "ok" if db["ok"] else "degraded",
        "service": app.title,
        "version": app.version,
        "started_at": _started_at.isoformat(),
        "uptime_seconds": round(time.monotonic() - _started),
        "server_time": datetime.now(timezone.utc).isoformat(),
        "database": {"ok": db["ok"], "latency_ms": db["latency_ms"]},
    }
    if settings.status_details:  # off by default: don't publish the route list, PID or driver errors
        out.update(pid=os.getpid(), python=platform.python_version(), database=db,
                   endpoints=sorted(routes, key=lambda r: (r["tag"], r["path"])))
    return out


@router.get("/api/status", tags=["health"], summary="Detailed service status")
async def status(request: Request):
    """Always answers 200 while the process is alive; `status` is `degraded` if the database is unreachable."""
    return await collect(request)


@router.get("/", response_class=HTMLResponse, include_in_schema=False)
async def status_page(request: Request):
    """Server-rendered with Jinja2; the page's script re-fetches this URL every 5 s and swaps the content."""
    s = await collect(request)
    by_tag: dict[str, list] = {}
    for e in s.get("endpoints", []):
        by_tag.setdefault(e["tag"], []).append(e)
    return templates.TemplateResponse(request, "status.html", {"s": s, "by_tag": by_tag})
