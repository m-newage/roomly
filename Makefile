# Roomly monorepo — run `make help`. Deployment targets live in deploy/Makefile.
API := apps/api
VENV := $(API)/.venv
COMPOSE := docker compose -f infra/docker-compose.yml

.DEFAULT_GOAL := help
.PHONY: help install install-web install-api dev dev-web dev-api build typecheck test test-api test-e2e \
        migrate seed up redeploy-web down logs clean version changeset release tag

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

install: install-web install-api ## Install web (pnpm) and API (venv) dependencies

install-web: ## pnpm install
	pnpm install --frozen-lockfile

install-api: ## Create API venv and install with dev extras
	test -d $(VENV) || python3 -m venv $(VENV)
	$(VENV)/bin/pip install -e '$(API)[dev]'

dev: ## Run API and web together (Ctrl-C stops both)
	$(MAKE) -j2 dev-api dev-web

dev-web: ## Next.js dev server on :3000
	pnpm dev

dev-api: ## FastAPI with reload on :8000 (needs DATABASE_URL, JWT_SECRET)
	cd $(API) && .venv/bin/uvicorn app.main:app --reload

build: ## Production build of the web app
	pnpm build

typecheck: ## TypeScript check
	pnpm typecheck

test: test-api ## Run API tests (needs a test Postgres, see README)

test-api:
	cd $(API) && .venv/bin/pytest

test-e2e: ## Playwright suite against a running stack
	pnpm test:e2e

migrate: ## Apply Alembic migrations
	cd $(API) && .venv/bin/alembic upgrade head

seed: ## Seed admin + demo rooms
	cd $(API) && .venv/bin/python -m app.seed --demo

up: ## docker compose up --build (detached)
	$(COMPOSE) up --build -d

redeploy-web: ## Rebuild and restart only the local web container
	$(COMPOSE) up -d --build --no-deps web

down: ## docker compose down
	$(COMPOSE) down

logs: ## Tail compose logs
	$(COMPOSE) logs -f

clean: ## Remove web build output and node_modules
	git clean -fdX apps/web node_modules

version: ## Print the current version
	@cat VERSION

changeset: ## Add a changeset describing your change (run in your PR)
	pnpm changeset

release: ## Apply pending changesets: bump version, update CHANGELOG, sync VERSION/pyproject
	pnpm changeset version
	node scripts/sync-version.mjs

tag: ## Create git tag vX.Y.Z from VERSION (does not push)
	git tag -a v$$(cat VERSION) -m "Release v$$(cat VERSION)"
