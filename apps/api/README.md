# ConferenceHub API (FastAPI)

```bash
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
export JWT_SECRET=<32+ random chars> DATABASE_URL=postgresql+psycopg://user:pass@localhost:5432/smartroom
.venv/bin/alembic upgrade head
.venv/bin/python -m app.seed --demo        # creates the admin and demo rooms
.venv/bin/uvicorn app.main:app --reload    # docs at /docs
.venv/bin/pytest                           # needs a Postgres, see docs/MIGRATION_PLAN.md section 9
```

See `docs/MIGRATION_PLAN.md` for design decisions, the bug list and the meeting-mode rules.
