# Migration Plan: Roomly → Next.js + FastAPI

Status: **Milestones 1–3 and the Next.js frontend are implemented** (`apps/api` with 68 passing tests, `apps/web`, Docker Compose stack). Remaining items are listed at the bottom of this table.

| Step | State |
|---|---|
| `infra` + FastAPI skeleton + Alembic baseline | Done |
| Auth, users, rooms, reference data, blocked slots, audit, portal settings | Done |
| Bookings with locking, DB constraint and meeting modes + concurrency tests | Done |
| Team lead role, room requests (approve/reject/withdraw, audited) | Done |
| `apps/web` (Next.js), Playwright e2e smoke | Done |
| Milestone 2 (IT queue, services, series, attachments) | Done |
| Milestone 3: email (SMTP + Mailpit dev catcher) | Done |
| Milestone 3: automatic Zoom/Meet/Teams/Webex link creation | Future (paste-a-link for now) |
| Microsoft Entra ID sign-in (OIDC + PKCE, approved-user list, server-side sessions, CSRF) | Implemented, mocked-tested; live login unverified. See `docs/MICROSOFT_SIGN_IN.md` |
| Milestone 3: LDAP login | Future (UI shows "Coming soon") |
| Push branch / open PR, org repo description and topics | Pending |

## 1. Decisions

| Topic | Decision |
|---|---|
| Stack | Next.js (App Router, TypeScript, Tailwind) · FastAPI · PostgreSQL · SQLAlchemy 2 + Alembic · Docker Compose |
| Repo layout | Same repo. Add `apps/web`, `apps/api`, `infra`. The existing code stays at the repo root as the reference until the port is done, then moves to `legacy/`. |
| Auth | Local password + JWT. **LDAP is a future feature: no LDAP backend now.** The login page shows an LDAP option marked "Coming soon" (disabled). **Windows SSO is out of scope** (`_authbridge/negotiate.aspx`, `/auth/negotiate`, `/auth/login-sso` are not ported). |
| Data | **Fresh start.** No data is carried over from the Prisma database, so the schema was redesigned rather than mirrored (snake_case columns, one clean Alembic baseline, no `alembic stamp` of old data). |
| Database settings page | Stays in the admin UI as a **read-only** status page (host, database, server version, schema revision; never the password). Connection settings come from environment variables. |
| Office calendar | Monday to Saturday, 09:00–19:00, `Asia/Kolkata`. Sunday is closed and bookings on it are rejected (the rule uses office time, not UTC). Outside 09:00–19:00 the UI shows a warning but the API allows the booking. Configurable in portal settings: `workingDays`, `workStart`, `workEnd`, `timezone`. |
| Booking length | **Maximum 2 hours per booking, for everyone** (portal setting `maxBookingDuration`, default 2; an admin can change it). Applies to in-person, hybrid and virtual meetings, on create and on edit. |
| Who can book rooms | New role **Team Lead** (`TEAM_LEAD`). Only team leads and the staff roles (reception, IT, administration, admin) can reserve a conference room. An employee can still set up a virtual meeting without a room. |
| Room requests | An employee cannot reserve a room directly. Their booking with a room is saved as a **request** (`REQUESTED`) that does **not** block the calendar. A **team lead, administrator or admin** (never the requester) approves it: the slot is re-checked under the room lock and only then blocked (`CONFIRMED`; `409` if it was taken meanwhile). They can instead reject it with a required reason (`REJECTED`, final), and the requester can withdraw it. Two requests for one slot can both exist, but only one can be approved, even simultaneously. Every step is audited: `BOOKING_REQUESTED`, `BOOKING_REQUEST_APPROVED`, `BOOKING_REQUEST_REJECTED`, `BOOKING_REQUEST_WITHDRAWN`. Requests and decisions e-mail the requester, members and approvers. Receptionists and IT cannot approve requests. |
| Meeting members | Team leads and staff can add members to a meeting (`attendeeIds`). Members must be active users other than the organiser, the members plus the organiser cannot exceed the participant count, and members get the meeting e-mails. Employees can list members on a room request (they are applied on approval); an employee's own virtual meeting cannot have members. Members are not checked for clashes with their own other meetings. |
| Calendar visibility | Everyone sees all bookings, including titles. No "Busy" masking. |
| Zoom / Teams links | Paste-a-link only for now, and only when online/VC is planned (it is optional). No Zoom or Azure app registrations needed yet. Automatic link creation for every platform (Google Meet, Webex, Zoom, Teams) is **future scope**, not part of milestones 1–3. |
| Meeting types | In person, virtual and hybrid, with Zoom, Google Meet, Microsoft Teams and Webex. See section 4. |
| API contract | Keep the current `/api/*` paths and JSON shapes (defined by `server/mappers.ts` and `types.ts`) so screens port with minimal change. |
| Ownership | Python owns booking rules, permissions, conflict prevention and approvals. Next.js owns only the UI. |

## 2. What exists today (measured)

- Frontend: React + Vite SPA. No router: `App.tsx` plus `context/AppContext.tsx`. About 35 components in `components/`. API client in `services/api.ts`.
- Backend: Express + Prisma, 5,444 lines. The largest pieces: `routes/bookings.ts` (1,107), `services/email.ts` (936), `routes/settings.ts` (605), `routes/auth.ts` (411), `services/ldap.ts` (329).
- Database: 13 models, 7 enums, 20 Prisma migrations.
- Integrations: SMTP email, LDAP, Webex, Google Meet.
- Deployment: Windows/IIS (`web.config`, PowerShell scripts, Windows service installer).

## 3. Bugs found in the Express app, and how the port fixes them

| # | Bug in current code | Fix in `apps/api` |
|---|---|---|
| 1 | **Double booking race.** `POST /bookings` reads overlaps then inserts in a default-isolation transaction. | Per-room row lock (`SELECT ... FOR UPDATE`) taken before the overlap check, plus a Postgres exclusion constraint `ex_bookings_no_overlap` (`btree_gist`, `tstzrange`) as a backstop. |
| 2 | **Edits race too.** `PUT /bookings/:id` checks conflicts outside any transaction. | Same lock, taken on the old and new room in sorted order (no deadlocks). |
| 3 | **Anyone can approve their own booking.** `PATCH /:id/status` lets the owner set any status. | State machine: only reception, administration or admin approve; owner or approvers cancel. |
| 4 | **Cancelled bookings can be reopened** with no conflict check, which double-books the room. | `CANCELLED` and `COMPLETED` are final. Users create a new booking. |
| 5 | **Clients choose the initial status**, including `CANCELLED`. | Server decides the status from portal rules. |
| 6 | **Spoofable audit trail.** `blockedBy`, `currentUserId` and `userName` come from the request body. | Actor is always the authenticated user. |
| 7 | **Blocking a room ignores existing bookings.** | Block creation takes the room lock and returns 409 if active bookings overlap. |
| 8 | **Book on behalf is silently ignored** for non-staff, and the target is not validated. | 403 for non-staff, 404 for unknown or inactive target. |
| 9 | **Capacity is never enforced.** | 400 when participants exceed room capacity. |
| 10 | **Weekend rule uses server-local time.** | Uses office time (`Asia/Kolkata` by default) and a configurable list of working days (Mon–Sat). |
| 11 | **Stale JWT payload.** Role is copied into the token. | The token carries only the user id. Role and active flag are read from the DB on every request. |
| 12 | **No login throttling distinct from the global limiter; account enumeration** via different error messages. | Per-IP login throttle; one error message for unknown user, no password and wrong password. |
| 13 | **Admin can demote or delete themselves**, locking the portal out. | Rejected with 400. |
| 14 | **Naive timestamps** accepted and interpreted in server time. | Timestamps must carry a UTC offset (422 otherwise). |
| 15 | **Magic virtual room row** (`vc-only-virtual-room`) with a fake capacity of 999, special-cased in every route. | Replaced by `meetingMode = VIRTUAL` and a nullable `room_id`, so a virtual meeting can still reserve a real room (section 4). |

Still open from the old code, to be handled when the screens are ported: the meeting number and password are returned to every authenticated user, and `GET /bookings` returns every booking with full details to every role (the calendar needs occupancy, but not necessarily titles and agendas).

The acceptance test for the race fix is `apps/api/tests/test_concurrency.py`: 20 users book one slot at once and exactly one gets 201. It was checked against a build with the lock and the constraint removed, where 3 of the 20 bookings succeeded, so the test does detect the bug.

## 4. Meeting types: office meetings and virtual meetings

Conference rooms are used for office meetings; some meetings are held online instead, using Zoom, Google Meet or Microsoft Teams (Webex is kept because the current app supports it). The booking has one `meetingMode`:

| Mode | Room | Online link | Conflict check | Use |
|---|---|---|---|---|
| `IN_PERSON` | required | none (stray link fields are dropped) | yes | Office meeting in a room |
| `VIRTUAL` | **optional** | **optional** (paste one, or ask IT to create it) | only if a room is chosen | Online call. With no room, nothing is blocked and any number may overlap. With a room (for example a quiet room for privacy), the room is reserved like any other booking. |
| `HYBRID` | required | optional | yes | People in the room and others online |

Rules enforced by the API (and, where possible, the database):
- `IN_PERSON` and `HYBRID` without a room are rejected (400). A database check constraint allows a null `room_id` only for `VIRTUAL` (migration `0002`).
- A `VIRTUAL` booking that has a room is conflict-checked, capacity-checked and access-checked like any room booking. Catering and stationery requests need a room, so they are rejected on a virtual booking without one.
- The mode is derived when not sent: no room means virtual; a room plus VC fields means hybrid; a room alone means in person. On edit, a virtual meeting stays virtual when a room is added or removed, and removing the room from any meeting makes it virtual.
- The platform is detected from a pasted link (`zoom.us`, `meet.google.com`, `teams.microsoft.com` / `teams.live.com`, `webex.com`). Asking IT to create a link still requires choosing a platform.
- Platform values: `ZOOM`, `GOOGLE_MEET`, `MS_TEAMS`, `WEBEX`, `OTHER`. The API uses the labels the UI already knows: `Zoom`, `Google Meet`, `Teams`, `Webex`, `Other`.
- The response keeps the existing `itRequirements` object (so `vcRequired` is true for virtual and hybrid) and adds `meetingMode`.

Link creation by platform. **Future scope.** For now every platform is paste-a-link, and a link is optional:

| Platform | Auto-create link | How |
|---|---|---|
| Google Meet | future | Port of `services/googleMeet.ts` (Calendar API) |
| Webex | future | Port of `services/webex.ts` |
| Zoom | later | Not planned yet: paste-a-link. Would need a Zoom Server-to-Server OAuth app. |
| Microsoft Teams | later | Not planned yet: paste-a-link. Would need an Azure app registration. |

Until those are configured, a user pastes a link, or IT creates it by hand from the IT queue. The old frontend only offered platforms with auto-generation configured per company; keep that behaviour, but always allow "I have a link".

## 5. Target layout

```
apps/
  api/
    app/
      main.py            # FastAPI app, routers, CORS, error handlers
      core/              # config, security (JWT, password hashing), deps
      db/                # engine, session, base
      models/            # SQLAlchemy models (one file per entity)
      schemas/           # Pydantic v2 request/response models (camelCase aliases)
      routers/           # one module per current route file
      services/          # booking rules, email, ldap, webex, google_meet
    alembic/
    tests/
    pyproject.toml
  web/
    app/                 # App Router pages
    components/          # ported from ../components
    lib/api.ts           # ported from services/api.ts
infra/
  docker-compose.yml     # postgres, api, web
  Dockerfile.api
  Dockerfile.web
```

Pydantic schemas use `alias_generator=to_camel` with `populate_by_name=True` so responses match the current camelCase JSON.

## 6. Data model

Fresh start, so the schema is not a mirror of Prisma. `apps/api/app/models/entities.py` is the source of truth and `apps/api/alembic/versions/0001_baseline.py` creates it.

- Same 13 tables, snake_case columns, native Postgres enums, `ARRAY(text)` for list fields, `JSONB` for `app_settings`, `timestamptz` everywhere.
- `bookings.room_id` is nullable (virtual meetings). `bookings.meeting_mode` and `bookings.platform` are new enums.
- Constraints: `end_time > start_time`; `meeting_mode = 'VIRTUAL' OR room_id IS NOT NULL`; exclusion constraint `ex_bookings_no_overlap` on non-cancelled bookings with a room; `capacity > 0`.
- `audit_logs.action` is plain text, so adding an audit action does not need a migration.
- The baseline migration creates the `btree_gist` extension and its downgrade drops the enum types, so `upgrade`, `downgrade` and `upgrade` again works.
- IDs are UUID strings generated by the app.

## 7. API porting checklist

Order below is the build order. "Role" is the current guard in `server/index.ts` or the route.

### Milestone 1: core booking
| Router | Endpoints | Notes |
|---|---|---|
| auth | `POST /auth/login`, `GET /auth/me`, `POST /auth/change-password`, `PUT /auth/profile`, `PUT /auth/email` | **Done.** bcrypt, JWT with user id only, role and `active` read from the DB on each request, per-IP login throttle. |
| users | `GET /users`, `GET /users/{id}`, `POST /users`, `PUT /users/{id}`, `PUT /users/{id}/reset-password`, `DELETE /users/{id}` | **Done.** LDAP endpoints (`search-directory`, `sync-ldap`, `sync-ldap-all`) deferred to milestone 3. |
| rooms | CRUD | **Done.** |
| blocks, facilities | CRUD | **Done.** |
| companies, departments, designations | CRUD | **Done.** |
| blocked-slots | `GET`, `POST`, `DELETE` | **Done.** Creating a block takes the room lock and returns 409 if active bookings overlap. |
| bookings | `GET /`, `GET /{id}`, `POST /`, `PUT /{id}`, `PATCH /{id}/status`, `GET /conflicts/check` | **Done.** Locking, meeting modes (section 4), restricted rooms, capacity, blocked slots, book on behalf, approval state machine, 5-minute past-start grace, portal rules, edit tracking. The office-hours warning (10:00–19:00) is UI-only and stays in the frontend. |
| audit | `GET /audit` | **Done.** Admin-only read; rows written from the authenticated actor. |
| seed | `POST /seed` | **Done** as `python -m app.seed [--demo]`: creates the admin (random password printed once unless `ADMIN_PASSWORD` is set) and optional demo rooms. |

### Milestone 2: support queues and series (done)
| Router | Endpoints |
|---|---|
| bookings | `PATCH /{id}/it-status`, `PATCH /{id}/it-archive`, `PATCH /series/{recurrenceId}/cancel`, recurring creation (`recurrenceId`) |
| service-requests | `GET /`, `PATCH /{id}/status` |
| attachments | `POST /bookings/{id}/attachments`, `GET /attachments/{id}/download`, `DELETE /bookings/{id}/attachments/{id}` (preserve the MIME and size limits in `attachments.ts`). Store files on a Docker volume. |
| vc-availability | **Dropped.** It served the old virtual-room model; `meetingMode` replaced it. |
| reports | Computed on the frontend from bookings data. Server-side aggregation is not planned. |

### Milestone 3: integrations and admin (email and settings done; links and LDAP are future scope)
| Area | Notes |
|---|---|
| Email | Port `services/email.ts` (936 lines). Use `aiosmtplib` or `smtplib` in a background task. Reuse the HTML templates. Endpoints: `POST /bookings/{id}/send-confirmation`, `settings/smtp`. |
| Automatic meeting links | **Future scope.** Not ported in milestones 1–3. When picked up: Webex, Google Meet, then Zoom and Teams (section 4), with `generate-vc-link`, `update-vc-link-time`, `settings/vc-integration`, `vcExternalEventId` and `vcAccountRef`. The IT queue still lets IT paste a link by hand. |
| LDAP | **Deferred, future feature.** Do not port now. Frontend: a disabled "Sign in with LDAP — coming soon" option on the login page and a "Coming soon" LDAP settings page. |
| Settings | `portal` and the read-only `database` page are **done**. Export/import and "clear database" are not ported until reviewed for security (with no data to migrate they are low priority). |

Secrets in settings (SMTP password, LDAP bind password, VC client secrets) are stored in `app_settings`. Review how they are stored and masked in `settings.ts`, and encrypt at rest in the new version.

## 8. Frontend migration

1. Scaffold `apps/web` with `create-next-app` (TypeScript, Tailwind, App Router). Copy `tailwind.config.js` theme and `index.css`.
2. Port `components/ui/*`, `components/common/*` and `components/shared/*` first. They have no routing concerns.
3. Port `services/api.ts` to `lib/api.ts`. Point it at the FastAPI base URL via `NEXT_PUBLIC_API_URL` or a Next.js rewrite for `/api/*`. A rewrite avoids CORS and keeps relative URLs.
4. Replace the `App.tsx` view switch with routes:
   `/login`, `/` (dashboard), `/calendar`, `/bookings`, `/bookings/[id]`, `/my-bookings`, `/it`, `/reports`, `/admin/{users,rooms,services,settings,audit,...}`.
5. `AppContext` becomes a client-side provider in `app/layout.tsx`. Mark interactive components `'use client'`. Start with nearly everything as client components. Move to server components only where it pays off.
6. Auth: keep the JWT in memory plus an httpOnly cookie set by the API or a Next.js route handler. Avoid `localStorage` for the token if possible. Add route protection with `middleware.ts`.
7. Do the calendar and booking modal last. They are the most complex components.

## 9. Testing

- API: `pytest` + `httpx.AsyncClient` against a real Postgres (Docker or `testcontainers`). Do not use SQLite, since the overlap constraint, enums and arrays are Postgres-specific.
- Written so far (`apps/api/tests`, 71 tests): the concurrency suite (create race, double submit, parallel rooms, concurrent reschedule, raw-SQL constraint check), all three meeting modes, platform detection, blocked slots, capacity, restricted rooms, approval state machine, book on behalf, login, role guards, deactivated user with a valid token, the read-only database page, room requests, and `test_review_fixes.py` (redaction of meeting secrets, no reschedule of approved bookings by the requester, notify-email cap).
- Run them with a throwaway Postgres: `docker run -d -p 127.0.0.1:55432:5432 -e POSTGRES_USER=smartroom -e POSTGRES_PASSWORD=smartroom -e POSTGRES_DB=smartroom_test postgres:16`, then `cd apps/api && .venv/bin/pytest`. The suite rebuilds the schema through Alembic.
- Frontend: Playwright smoke tests in `apps/web/e2e`.
- Contract check: the Express app is the reference for response shapes. The new API keeps them except for `meetingMode`, `roomId` being null for virtual meetings, and the removal of `isVirtual` on rooms.

## 10. Deployment

- `infra/docker-compose.yml`: `postgres`, `api` (uvicorn behind gunicorn workers), `web` (Next.js standalone output). One `.env` file. A volume for attachments.
- Replace `web.config`, the PowerShell deploy scripts and the Windows service installer. Decide whether IIS is still a requirement. If it is, run the containers behind IIS as a reverse proxy.
- No data migration: this is a fresh start. The API container runs `alembic upgrade head` on start; run `python -m app.seed` once to create the admin.
- `infra/docker-compose.yml` and `infra/Dockerfile.api` exist and build. The `web` service and a dev-only Mailpit exist. Windows SSO and IIS-specific files are dropped.

## 11. Open questions

Decided: no Windows SSO, fresh start, read-only database page, `meetingMode` instead of a virtual room, Asia/Kolkata with Monday–Saturday 09:00–19:00, everyone sees all bookings, Zoom and Teams are paste-a-link, LDAP is coming soon.

Also decided: bookings outside 09:00–19:00 are allowed with a warning only; automatic link creation is future scope and paste-a-link is enough for every platform.

Reports stay client-side. Nothing is open.

### Code review follow-ups (December 2026)
Fixed: meeting passwords, links, agenda and member emails are redacted for people not in the meeting; a requester can't reschedule an approved room booking; approval re-checks maintenance mode, portal rules and capacity; `send-confirmation` only for PENDING/CONFIRMED; `notifyEmails` capped at 20; login runs bcrypt for unknown accounts; the SMTP test never sends the saved password to a changed host; a 401 logs the UI out and clears cached data; the members picker follows the backend rule; no silent room auto-pick; reject reasons survive an API error; requesters don't see approve buttons on their own request.

Also fixed since: ESLint, route-level role guards, dialog accessibility, recurring limits and skipped-date reporting, dead-code cleanup, `X-Forwarded-For` hop counting plus a per-IP login cap, optional `SMTP_ENCRYPTION_KEY`, audit gaps, attachment content sniffing, a minimal public status page (`STATUS_DETAILS=true` for the detail), the API pod only receiving the secrets it needs, and secret scanning on every PR.

Bug hunt (API tests in `apps/api/tests/test_bughunt.py`, 117 API tests in total): fixed leaks through idempotent status calls, past reschedules/approvals, participant/member counts, foreign recurrence IDs, several 500s and portal-setting validation. Web: portal-timezone handling, edit/recurring attachments and services, reminders, IT/report counts, utilisation, user create/edit, request tabs, poll races.

Also done: least-privilege Silo backup user via a bootstrap Job, `age`-encrypted dumps, optional HTTPS off-site copy (`BACKUP_OFFSITE_*`), a non-root `roomly-backup` image, base images pinned by digest, default-deny ingress NetworkPolicy, portal-timezone handling across the calendar, reschedule and dashboard, one confirmation email per recurring series, team leads no longer see others' meeting secrets, room capacity guard.

Open: the new backup Jobs and NetworkPolicy need a real cluster to verify (Silo admin calls, multipart uploads may need `s3:AbortMultipartUpload`, kubelet probes under default-deny); the Silo image is tag-pinned only; the Playwright landing, sidebar and dark-text specs are mocked and pass (9/9); only `admin.spec.ts` needs a live API plus `ROOMLY_E2E_LOGIN_ID`/`ROOMLY_E2E_PASSWORD`. Future scope (not started): LDAP login, automatic Zoom/Meet/Teams/Webex link creation.

## 12. Suggested sequence

1. ~~`infra` + `apps/api` skeleton + Alembic baseline.~~ Done.
2. ~~Auth, users and reference data.~~ Done.
3. ~~Bookings, blocked slots, audit, concurrency test.~~ Done (milestone 1 backend).
4. ~~Scaffold `apps/web`, then port the layout, login, dashboard, calendar and booking flow.~~ Done.
5. ~~Milestones 2 and 3 (automatic links and LDAP are future scope).~~ Done.
6. ~~Move the old code to `legacy/`, update README.~~ Done.
7. Work through the review follow-ups above, push the branch and open a PR.
