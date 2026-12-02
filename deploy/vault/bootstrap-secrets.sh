#!/usr/bin/env bash
# Load Roomly's staging secrets into Vault at secret/roomly/staging/app. The Vault Secrets
# Operator syncs it into the `roomly-app` k8s Secret (see vso/vaultstaticsecret.yaml).
# Everything comes from env vars (ansible/site.yml passes them from the encrypted
# group_vars/dmz/vault.yml). Run after `vault login`:
#
#   export VAULT_ADDR=https://<DMZ_HOST>:8200 VAULT_CACERT=/opt/vault/tls/vault.crt
#   export DB_PASSWORD=... JWT_SECRET=... ADMIN_PASSWORD=... \
#          MINIO_ROOT_USER=... MINIO_ROOT_PASSWORD=...
#   ./bootstrap-secrets.sh
#
# DB_PASSWORD goes into a URL, so use hex: `openssl rand -hex 24`. JWT_SECRET must be 32+ chars.
# MINIO_ROOT_PASSWORD must be 8+ chars. Changing DB_PASSWORD does NOT change the password of an
# already-initialised Postgres volume (ALTER ROLE it too); changing JWT_SECRET signs everyone out.
set -euo pipefail

: "${VAULT_ADDR:?set VAULT_ADDR (+ VAULT_CACERT) and 'vault login' first}"
: "${DB_PASSWORD:?required}"
: "${JWT_SECRET:?required (32+ random characters)}"
: "${ADMIN_PASSWORD:?required — initial admin password}"
: "${MINIO_ROOT_USER:?required}"
: "${MINIO_ROOT_PASSWORD:?required (8+ characters)}"

[[ "$DB_PASSWORD" =~ ^[A-Za-z0-9]+$ ]] || { echo "DB_PASSWORD must be alphanumeric (it is embedded in DATABASE_URL)" >&2; exit 1; }
[[ ${#JWT_SECRET} -ge 32 ]] || { echo "JWT_SECRET must be at least 32 characters" >&2; exit 1; }
[[ ${#MINIO_ROOT_PASSWORD} -ge 8 ]] || { echo "MINIO_ROOT_PASSWORD must be at least 8 characters" >&2; exit 1; }

DB_USER="${DB_USER:-roomly}"
DB_NAME="${DB_NAME:-roomly}"

echo "==> Enabling KV v2 at secret/ (idempotent)"
vault secrets enable -path=secret kv-v2 2>/dev/null || true

echo "==> Writing secret/roomly/staging/app"
vault kv put secret/roomly/staging/app \
  DATABASE_URL="postgresql+psycopg://${DB_USER}:${DB_PASSWORD}@db:5432/${DB_NAME}" \
  POSTGRES_PASSWORD="$DB_PASSWORD" \
  JWT_SECRET="$JWT_SECRET" \
  ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  MINIO_ROOT_USER="$MINIO_ROOT_USER" \
  MINIO_ROOT_PASSWORD="$MINIO_ROOT_PASSWORD"

echo "==> Done. Verify with: vault kv list secret/roomly/staging"
