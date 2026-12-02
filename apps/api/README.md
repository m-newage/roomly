# Roomly API (FastAPI)

```bash
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
export JWT_SECRET=<32+ random chars> DATABASE_URL=postgresql+psycopg://user:pass@localhost:5432/smartroom
.venv/bin/alembic upgrade head
.venv/bin/python -m app.seed --demo        # creates the admin and demo rooms
.venv/bin/uvicorn app.main:app --reload    # docs at /docs
.venv/bin/pytest                           # needs a Postgres, see docs/MIGRATION_PLAN.md section 9
```

See `docs/MIGRATION_PLAN.md` for design decisions, the bug list and the meeting-mode rules.

## Checking that the server is running

With the Docker stack (`infra/docker-compose.yml`) the API listens on `http://localhost:${API_PORT}` (8300 here).

| URL | What it is |
| --- | --- |
| `/` | Status page: up/down, DB connectivity and latency, uptime, version, endpoint list. Polls every 5 s and turns red if the API stops answering. |
| `/docs`, `/redoc`, `/openapi.json` | Interactive API docs and the OpenAPI schema. |
| `/api/health` | Liveness/readiness probe. Returns `{"status":"ok"}`, or 500 if the database is unreachable. Use for Docker/k8s checks. |
| `/api/status` | JSON detail for the status page. Always 200 while the process lives; `status` is `degraded` when the DB is down. |

```bash
curl -s localhost:8300/api/health
curl -s localhost:8300/api/status | python3 -m json.tool
docker compose -f infra/docker-compose.yml ps api
docker compose -f infra/docker-compose.yml logs -f api
```

None of these need authentication and none expose secrets. After changing API code, rebuild with
`docker compose -f infra/docker-compose.yml up -d --build api`.

### Troubleshooting

- **Page won't load**: container stopped. Check `docker compose ps` and `logs api`; a missing `JWT_SECRET` makes startup fail.
- **Status "degraded"**: the API is up but Postgres is not. Check `docker compose ps db`.
- **CORS errors from the web app**: add the web origin to `CORS_ORIGINS`.
