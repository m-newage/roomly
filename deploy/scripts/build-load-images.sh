#!/usr/bin/env bash
# Build the api, web and backup images on THIS machine and import them straight into k3s on the DMZ
# box over SSH — no registry. Run from anywhere:   deploy/scripts/build-load-images.sh [ssh-alias]
# Then roll them out:                              make dmz-app   (from deploy/)
# The tag is the git short SHA (plus -dirty), written into the overlay's kustomization.yaml, so
# every deploy is a distinct, reviewable tag and a rollback is "set the old tag, make dmz-app".
set -euo pipefail
HOST="${1:-roomly-dmz}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
TAG="$(git -C "$ROOT" rev-parse --short=8 HEAD)$(git -C "$ROOT" diff --quiet HEAD -- apps infra deploy/images || echo -dirty)"
OVERLAY="$ROOT/deploy/k8s/overlays/staging/kustomization.yaml"

build() { # name dockerfile [build-arg]
  echo "==> building roomly-$1:$TAG"
  docker build -t "roomly-$1:$TAG" -f "$ROOT/$2" ${3:+--build-arg "$3"} "$ROOT"
  echo "==> importing into k3s on $HOST"
  docker save "roomly-$1:$TAG" | ssh "$HOST" 'sudo k3s ctr images import -'
}
build api infra/Dockerfile.api
# API_URL is baked into the Next.js rewrites at build time; the in-cluster Service is `api`.
build web infra/Dockerfile.web API_URL=http://api:8000

# Backup image (aws-cli + age + pg_dump + mcli, non-root): context is its own directory.
echo "==> building roomly-backup:$TAG"
docker build -t "roomly-backup:$TAG" "$ROOT/deploy/images/backup"
echo "==> importing into k3s on $HOST"
docker save "roomly-backup:$TAG" | ssh "$HOST" 'sudo k3s ctr images import -'

python3 - "$OVERLAY" "$TAG" <<'PY'
import re, sys
p, tag = sys.argv[1:]
s = open(p).read()
for name in ("roomly-api", "roomly-web", "roomly-backup"):
    s = re.sub(rf"(- name: {name}\n    newName: {name}\n    newTag: )\S+", rf"\g<1>{tag}", s)
open(p, "w").write(s)
PY
echo "==> overlay now pins tag $TAG. Commit it, then: make dmz-app"
