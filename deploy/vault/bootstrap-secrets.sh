#!/usr/bin/env bash
# Load Roomly's staging secrets into Vault at secret/roomly/staging/app. The Vault Secrets
# Operator syncs it into the `roomly-app` k8s Secret (see vso/vaultstaticsecret.yaml).
# Everything comes from env vars (ansible/site.yml passes them from the encrypted
# group_vars/dmz/vault.yml). Run after `vault login`:
#
#   export VAULT_ADDR=https://<DMZ_HOST>:8200 VAULT_CACERT=/opt/vault/tls/vault.crt
#   export DB_PASSWORD=... JWT_SECRET=... ADMIN_PASSWORD=... \
#          MINIO_ROOT_USER=... MINIO_ROOT_PASSWORD=... \
#          BACKUP_S3_KEY=... BACKUP_S3_SECRET=... BACKUP_AGE_RECIPIENT=age1...
#   # optional off-box copy (all four, HTTPS only; omit to disable):
#   #   BACKUP_OFFSITE_ENDPOINT=https://... BACKUP_OFFSITE_BUCKET=... \
#   #   BACKUP_OFFSITE_KEY=... BACKUP_OFFSITE_SECRET=...
#   ./bootstrap-secrets.sh
#
# DB_PASSWORD goes into a URL, so use hex: `openssl rand -hex 24`. JWT_SECRET must be 32+ chars.
# MINIO_ROOT_PASSWORD must be 8+ chars. Changing DB_PASSWORD does NOT change the password of an
# BACKUP_S3_KEY/SECRET are the least-privilege Silo user the backup job and restore script use (created
# by the silo-bootstrap Job; key 3+ chars, secret 8+ chars, key != MINIO_ROOT_USER).
# BACKUP_AGE_RECIPIENT is the age PUBLIC key (`age-keygen` prints it); keep the private key offline.
# Changing DB_PASSWORD does NOT change the password of an
# already-initialised Postgres volume (ALTER ROLE it too); changing JWT_SECRET signs everyone out.
set -euo pipefail

: "${VAULT_ADDR:?set VAULT_ADDR (+ VAULT_CACERT) and 'vault login' first}"
: "${DB_PASSWORD:?required}"
: "${JWT_SECRET:?required (32+ random characters)}"
: "${ADMIN_PASSWORD:?required — initial admin password}"
: "${MINIO_ROOT_USER:?required}"
: "${MINIO_ROOT_PASSWORD:?required (8+ characters)}"
: "${BACKUP_S3_KEY:?required — least-privilege backup user (not the root user)}"
: "${BACKUP_S3_SECRET:?required (8+ characters)}"
: "${BACKUP_AGE_RECIPIENT:?required — age public key (age1...); backups are refused without it}"

[[ "$DB_PASSWORD" =~ ^[A-Za-z0-9]+$ ]] || { echo "DB_PASSWORD must be alphanumeric (it is embedded in DATABASE_URL)" >&2; exit 1; }
[[ ${#JWT_SECRET} -ge 32 ]] || { echo "JWT_SECRET must be at least 32 characters" >&2; exit 1; }
[[ ${#MINIO_ROOT_PASSWORD} -ge 8 ]] || { echo "MINIO_ROOT_PASSWORD must be at least 8 characters" >&2; exit 1; }

[[ ${#BACKUP_S3_KEY} -ge 3 ]] || { echo "BACKUP_S3_KEY must be at least 3 characters" >&2; exit 1; }
[[ ${#BACKUP_S3_SECRET} -ge 8 ]] || { echo "BACKUP_S3_SECRET must be at least 8 characters" >&2; exit 1; }
[[ "$BACKUP_S3_KEY" != "$MINIO_ROOT_USER" ]] || { echo "BACKUP_S3_KEY must differ from MINIO_ROOT_USER" >&2; exit 1; }
[[ "$BACKUP_AGE_RECIPIENT" =~ ^age1[a-z0-9]+$ ]] || { echo "BACKUP_AGE_RECIPIENT must be an age public key (age1...), never the AGE-SECRET-KEY private key" >&2; exit 1; }

# Optional off-box copy: all-or-nothing, HTTPS only. Unset/empty values are simply not written,
# so the Secret keys are absent and the backup job skips the offsite step.
OFFSITE_ARGS=()
if [[ -n "${BACKUP_OFFSITE_ENDPOINT:-}" ]]; then
  [[ "$BACKUP_OFFSITE_ENDPOINT" == https://* ]] || { echo "BACKUP_OFFSITE_ENDPOINT must start with https://" >&2; exit 1; }
  : "${BACKUP_OFFSITE_BUCKET:?required with BACKUP_OFFSITE_ENDPOINT}"
  : "${BACKUP_OFFSITE_KEY:?required with BACKUP_OFFSITE_ENDPOINT}"
  : "${BACKUP_OFFSITE_SECRET:?required with BACKUP_OFFSITE_ENDPOINT}"
  OFFSITE_ARGS=(BACKUP_OFFSITE_ENDPOINT="$BACKUP_OFFSITE_ENDPOINT" BACKUP_OFFSITE_BUCKET="$BACKUP_OFFSITE_BUCKET" \
                BACKUP_OFFSITE_KEY="$BACKUP_OFFSITE_KEY" BACKUP_OFFSITE_SECRET="$BACKUP_OFFSITE_SECRET")
elif [[ -n "${BACKUP_OFFSITE_BUCKET:-}${BACKUP_OFFSITE_KEY:-}${BACKUP_OFFSITE_SECRET:-}" ]]; then
  echo "BACKUP_OFFSITE_BUCKET/KEY/SECRET set without BACKUP_OFFSITE_ENDPOINT" >&2; exit 1
fi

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
  MINIO_ROOT_PASSWORD="$MINIO_ROOT_PASSWORD" \
  BACKUP_S3_KEY="$BACKUP_S3_KEY" \
  BACKUP_S3_SECRET="$BACKUP_S3_SECRET" \
  BACKUP_AGE_RECIPIENT="$BACKUP_AGE_RECIPIENT" \
  ${OFFSITE_ARGS[@]+"${OFFSITE_ARGS[@]}"}

echo "==> Done. Next make dmz-app creates the backup user in Silo (silo-bootstrap Job)."
echo "==> Done. Verify with: vault kv list secret/roomly/staging"
