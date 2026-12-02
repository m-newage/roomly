#!/usr/bin/env bash
# Rehearse a restore of the newest nightly dump into a THROWAWAY database inside the running
# db pod, assert it is coherent, then drop it. Never writes to the live `roomly` database.
# An untested backup is a belief, not a control — run this monthly, and after any backup change.
#
#   ./restore-rehearsal.sh                      # newest dump
#   ./restore-rehearsal.sh --key backups/pg/roomly-20261201T020000Z.sql.gz
#   ./restore-rehearsal.sh --keep               # leave the scratch DB for inspection
#
# Runs on the DMZ box (kubectl against k3s, `aws` CLI installed). It port-forwards the in-cluster
# MinIO to localhost for the duration; credentials come from the roomly-app Secret.
set -euo pipefail

NAMESPACE="${NAMESPACE:-roomly}"
SCRATCH_DB="${SCRATCH_DB:-roomly_restore_rehearsal}"
KEY=""; KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --key) KEY="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
k() { kubectl -n "$NAMESPACE" "$@"; }
secret() { k get secret roomly-app -o "jsonpath={.data.$1}" | base64 -d; }

DB_POD="$(k get pod -l app=db -o jsonpath='{.items[0].metadata.name}')"
[ -n "$DB_POD" ] || { echo "ERROR - no db pod in $NAMESPACE" >&2; exit 1; }
BUCKET="${S3_BACKUP_BUCKET:-roomly-backups}"
export AWS_ACCESS_KEY_ID="$(secret MINIO_ROOT_USER)" AWS_SECRET_ACCESS_KEY="$(secret MINIO_ROOT_PASSWORD)"
export AWS_DEFAULT_REGION=us-east-1
k port-forward svc/minio 19000:9000 >/dev/null 2>&1 &
PF=$!
sleep 3
aws() { command aws --endpoint-url http://127.0.0.1:19000 "$@"; }
command aws --version >/dev/null 2>&1 || { echo "ERROR - install the aws CLI on this box to run the rehearsal" >&2; exit 1; }

if [ -z "$KEY" ]; then
  KEY="$(aws s3api list-objects-v2 --bucket "$BUCKET" --prefix backups/pg/ \
        --query 'sort_by(Contents,&LastModified)[-1].Key' --output text)"
fi
[ -n "$KEY" ] && [ "$KEY" != "None" ] || { echo "ERROR - no dump found in s3://$BUCKET/backups/pg/" >&2; exit 1; }
echo "==> restoring s3://$BUCKET/$KEY into $SCRATCH_DB on $DB_POD"

psql_db() { k exec -i "$DB_POD" -- psql -U roomly -v ON_ERROR_STOP=1 -tA "$@"; }
cleanup() { kill "$PF" 2>/dev/null || true; [ "$KEEP" = 1 ] || psql_db -d postgres -c "DROP DATABASE IF EXISTS $SCRATCH_DB" >/dev/null; }
trap cleanup EXIT

psql_db -d postgres -c "DROP DATABASE IF EXISTS $SCRATCH_DB" -c "CREATE DATABASE $SCRATCH_DB" >/dev/null
aws s3 cp "s3://$BUCKET/$KEY" - | gunzip | k exec -i "$DB_POD" -- psql -U roomly -d "$SCRATCH_DB" -v ON_ERROR_STOP=1 -q >/dev/null

tables="$(psql_db -d "$SCRATCH_DB" -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")"
rev="$(psql_db -d "$SCRATCH_DB" -c "SELECT version_num FROM alembic_version")"
echo "==> tables: $tables, alembic revision: $rev"
[ "$tables" -ge 5 ] || { echo "FAIL - only $tables tables restored" >&2; exit 1; }
[ -n "$rev" ] || { echo "FAIL - alembic_version is empty" >&2; exit 1; }
echo "OK - restore rehearsal passed"
