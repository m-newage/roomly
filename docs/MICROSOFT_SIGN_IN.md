# Microsoft Entra ID sign-in

Status: **implemented and tested against a mocked Microsoft. Live sign-in with the real tenant is UNVERIFIED** until
someone completes a browser login with the real client secret.

## How it works

```
Browser ──GET /api/auth/microsoft/login──▶ Next.js (rewrite) ──▶ FastAPI
        ◀── 302 to login.microsoftonline.com/<tenant>/oauth2/v2.0/authorize  (+ HttpOnly roomly_login cookie)
Browser ──(signs in at Microsoft)──▶ GET /api/auth/microsoft/callback?code&state ──▶ Next.js ──▶ FastAPI
        FastAPI: consume one-time transaction → exchange code (client secret + PKCE) → validate ID token
                 → look up approved user by (tid, oid) → new session → 303 to the app + session cookies
```

* OIDC authorization code flow with PKCE (S256), tenant-specific discovery
  `https://login.microsoftonline.com/ebd44379-62c4-41c8-8741-80fadcf2379e/v2.0/.well-known/openid-configuration`.
  Libraries: **Authlib** (OAuth client, PKCE) and **joserfc** (JWT/JWKS; Authlib's own JOSE successor).
* Scopes: `openid profile email` only. No Graph, mail, calendar or Teams (future work).
* ID token checks: RS256 signature against the tenant JWKS (refetched once on key rotation), `iss` =
  `https://login.microsoftonline.com/<tenant>/v2.0`, `aud` = client ID, `exp`/`nbf`/`iat` (60 s leeway), `nonce`,
  `tid` = configured tenant, `oid` and `sub` present. Discovery is rejected if it points outside the tenant.
* Login transactions (table `login_transactions`): random `state`, `nonce`, PKCE verifier. State and the browser-binding
  cookie are stored as SHA-256 hashes; nonce and verifier never leave the server. Expire after 10 minutes, usable once
  (atomic `UPDATE … WHERE consumed_at IS NULL`), only by the browser that started them.
* Post-login redirect: path only, from an allowlist (`app/services/sessions.py: ALLOWED_NEXT`); everything else becomes `/`.
* Microsoft access/refresh tokens are discarded, not stored. The client secret exists only in the backend environment.

## Access and roles

Directory membership is **not** access. A user may sign in only if Roomly has an **active** user row whose
`(tenant_id, object_id)` equals the token's `(tid, oid)`. Nobody is auto-created. Names and e-mails from the token only
refresh the profile; an e-mail address never grants access.

Roles: `EMPLOYEE`, `TEAM_LEAD`, `RECEPTION`, `IT`, `ADMINISTRATION`, `ADMIN` (`TEAM_LEAD` kept: room requests depend on it).
Role and `active` are read from the database on every request, so a change applies immediately to open sessions.

### Approve users / create the first administrator

Find the person's **user Object ID**: Entra admin center → Identity → Users → *the person* → **Object ID**.
This is *not* the Object ID on the Roomly app registration (that identifies the application); the command rejects the
application/client ID and tenant ID.

```bash
cd apps/api && source .venv/bin/activate
python -m app.cli approve-user --object-id <USER_OBJECT_ID> --email first.admin@company.com --name "First Admin" --role ADMIN
python -m app.cli approve-user --object-id <ID> --email a@company.com --name "A B"                 # EMPLOYEE
python -m app.cli approve-user --object-id <ID> --link-login-id jdoe                               # attach to an existing Roomly user
python -m app.cli deactivate-user --object-id <ID>                                                   # block + revoke sessions
python -m app.cli list-users
```
In Docker: `docker compose -f infra/docker-compose.yml exec api python -m app.cli approve-user …`

## Sessions and CSRF

* Opaque 256-bit session id in cookie `roomly_session` (HttpOnly, SameSite=Lax, `Secure` in production / when `APP_URL` is https).
  Only its SHA-256 is stored (`auth_sessions`). A fresh id is issued at every login; the previous one is revoked.
* Idle timeout 120 min, absolute 12 h (`SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS`). Logout, `deactivate-user` and a role
  change through the CLI revoke sessions; a deactivated account fails the next request.
* CSRF: state-changing requests with a cookie session need header `X-CSRF-Token` equal to the session's secret
  (readable cookie `roomly_csrf`, which the frontend echoes) and, when present, an `Origin` from `APP_URL`/`CORS_ORIGINS`.
* Multiple workers: all state is in PostgreSQL (the Docker image already runs 2 uvicorn workers).

## Password login (kept behind a flag)

`PASSWORD_LOGIN_ENABLED` — unset means **on in development, off in production**. When off, `/api/auth/login`,
forgot/reset password return 403 and bearer tokens are no longer accepted. Turn it off once everyone is approved and has
signed in with Microsoft. (The password login throttle is still in-memory per process; irrelevant once disabled.)

## Configuration

See `apps/api/.env.example` (and `infra/.env.example` for Docker). Required for Microsoft sign-in: `MS_CLIENT_SECRET`.
While it is empty the button leads to "Microsoft sign-in is not available" (fail closed).

## Microsoft portal steps (exact values)

Tenant: Bilakhia Holdings Private Limited — `ebd44379-62c4-41c8-8741-80fadcf2379e`. App: Roomly — `21c2f85f-955a-4fc8-a97e-b54f40e4d71d`.

1. **Entra admin center → App registrations → Roomly → Authentication → Add a platform → Web.**
   Redirect URI: `http://localhost:3000/api/auth/microsoft/callback` → Configure. Leave the implicit-grant checkboxes
   (access tokens / ID tokens) **unchecked**. (Use "Web", not "Single-page application".)
2. **Certificates & secrets → Client secrets → New client secret.** Pick an expiry (e.g. 12 months, and diarise the
   rotation). Copy the **Value** (shown once; not the Secret ID) into `MS_CLIENT_SECRET` in `apps/api/.env`
   or `infra/.env`. Never commit it or paste it in chat/tickets.
3. **API permissions:** keep only the default *Microsoft Graph → User.Read (delegated)*. Do not add anything else.
   `openid`, `profile`, `email` need no extra permission.
4. **Enterprise applications → Roomly → Properties → Assignment required? = Yes**, then **Users and groups → Add
   user/group** for the intended employees. *Group assignment needs Microsoft Entra ID P1 or higher; check your
   licensing first. With the Free tier assign users directly.* This is an extra Microsoft-side gate; Roomly's own
   approval list (above) stays the authority.
5. **Production:** when the HTTPS address is known, add a second Web redirect URI
   `https://<your-host>/api/auth/microsoft/callback`, and set `APP_URL=https://<your-host>`, `ENVIRONMENT=production`
   (and `MS_REDIRECT_URI` if it differs). The registered URI must match `MS_REDIRECT_URI` exactly. Set
   `TRUSTED_PROXY_HOPS` to the number of proxies in front of the API.

## Run and verify locally

```bash
# API (apps/api)                                  # Web (apps/web)
alembic upgrade head                              API_URL=http://localhost:8000 pnpm dev   # http://localhost:3000
uvicorn app.main:app --port 8000
python -m pytest                                  pnpm build
```
Try the whole flow without the secret (fake Microsoft, dev only): `python -m scripts.demo_mock_entra`
(see the docstring). This does **not** verify the real tenant.

## Not done / remaining

* Live sign-in with the real tenant (needs the secret and a browser login).
* Admin UI for approving users by object ID (CLI only for now). Existing user-edit screens do not show/edit the identity.
* Outlook calendar, mail and Teams integrations (would need extra Graph permissions and token storage).
* Single sign-out at Microsoft (Roomly logout ends the Roomly session only).
* Moving the password-login throttle to PostgreSQL (only matters while password login is enabled with several workers).
* Feature migration items: see `docs/MIGRATION_PLAN.md`.
