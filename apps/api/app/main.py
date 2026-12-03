from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.core.config import settings
from app.db.session import engine
from app.routers import (attachments, audit, auth, auth_microsoft, blocked_slots, bookings, reference, rooms, service_requests,
                         settings as settings_router, status, users)


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
    await engine.dispose()


app = FastAPI(
    title="Roomly API",
    version="0.1.0",
    description="Meeting-room booking backend. Status page at `/`, health probe at `/api/health`, "
                "detailed status at `/api/status`. Sign in with Microsoft at `GET /api/auth/microsoft/login` (cookie session + `X-CSRF-Token`); "
                "password login (`POST /api/auth/login`, bearer token) only while PASSWORD_LOGIN_ENABLED.",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

for r in (auth.router, auth_microsoft.router, users.router, rooms.router, blocked_slots.router, bookings.router,
          audit.router, settings_router.router, service_requests.router, attachments.router, status.router, *reference.routers):
    app.include_router(r)


@app.get("/api/health", tags=["health"])
async def health():
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    return {"status": "ok"}


# The existing frontend reads `{ error: "..." }`, so keep that shape for every failure.
@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    return JSONResponse({"error": exc.detail, "detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    fields = {".".join(str(p) for p in e["loc"][1:]) or "body": e["msg"] for e in exc.errors()}
    first = next(iter(fields.items()), ("body", "invalid"))
    return JSONResponse({"error": f"{first[0]}: {first[1]}", "details": fields}, status_code=422)
