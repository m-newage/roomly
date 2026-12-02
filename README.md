# ConferenceHub: conference room booking portal

An internal portal for booking conference rooms and virtual meetings, with approvals, IT and
administration queues, email notifications and an audit trail.

**Stack:** Next.js (App Router, TypeScript, Tailwind) · FastAPI · PostgreSQL · SQLAlchemy + Alembic · Docker Compose.
The previous Express/Prisma/Vite version is kept in [`legacy/`](legacy) for reference only.

## How it works

- **Office:** Monday to Saturday, 09:00 to 19:00, `Asia/Kolkata`. Sunday is closed. Booking outside
  09:00 to 19:00 shows a warning but is allowed.
- **Maximum 2 hours per booking**, for everyone (admins can change the limit in settings).
- **Meeting types:** in person (room), virtual (Zoom, Google Meet, Teams or Webex link, room optional)
  and hybrid (room plus link). Meeting links are pasted in; creating them automatically is future scope.
- **Who books rooms:** team leads and staff (reception, IT, administration, admin) book directly and can
  add members to the meeting. An employee sends a **room request** with all the details; a team lead or
  administrator approves or rejects it. The room calendar is blocked only after approval.
- **No double booking:** rooms are locked per booking and a PostgreSQL exclusion constraint backs it up.
- **Everything is audited** (admin only): bookings, requests, approvals, rejections, settings, logins.
- **Sign in:** local passwords. LDAP is shown as "coming soon".

Design notes, the bug list from the old app and the full decision log: [docs/MIGRATION_PLAN.md](docs/MIGRATION_PLAN.md).

## Run it with Docker

```bash
cd infra
cp .env.example .env        # set POSTGRES_PASSWORD, JWT_SECRET (32+ random characters), ADMIN_PASSWORD
docker compose up --build
docker compose exec api python -m app.seed --demo     # first admin (user "admin") and demo rooms
```

Open http://localhost:3000.

## Develop

```bash
# API
cd apps/api
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
export JWT_SECRET=<32+ random chars> DATABASE_URL=postgresql+psycopg://user:pass@localhost:5432/smartroom
.venv/bin/alembic upgrade head && .venv/bin/python -m app.seed --demo
.venv/bin/uvicorn app.main:app --reload            # http://localhost:8000/docs

# Web
cd apps/web
npm install && npm run dev                          # http://localhost:3000, proxies /api to :8000 (API_URL)
```

Tests (needs a throwaway Postgres, they rebuild the schema through Alembic):

```bash
docker run -d -p 127.0.0.1:55432:5432 -e POSTGRES_USER=smartroom -e POSTGRES_PASSWORD=smartroom -e POSTGRES_DB=smartroom_test postgres:16
cd apps/api && .venv/bin/pytest
```

## Roles

| Role | Can do |
|---|---|
| Employee | Request a room, hold virtual meetings without a room, see everyone's bookings |
| Team lead | Book rooms directly, add members, approve or reject room requests |
| Reception | Book rooms, approve pending bookings, manage attachments |
| IT | IT queue (links, AV setup), book rooms |
| Administration | Services queue, approve room requests, book rooms |
| Admin | Everything, including users, rooms, settings and the audit log |

## License

MIT. See [LICENSE](LICENSE).
