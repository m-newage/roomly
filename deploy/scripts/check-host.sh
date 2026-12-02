#!/usr/bin/env bash
# The public hostname is declared in three places; fail if they disagree.
set -euo pipefail
cd "$(dirname "$0")/.."
vars_host="$(sed -n 's/^public_host: *//p' ansible/group_vars/dmz/vars.yml)"
ing_host="$(sed -n 's/^ *- host: *//p' k8s/overlays/staging/ingress.yaml | sort -u)"
cors="$(sed -n 's#.*CORS_ORIGINS=https://##p' k8s/overlays/staging/kustomization.yaml)"
echo "vars.yml: $vars_host | ingress: $ing_host | CORS_ORIGINS: $cors"
[[ "$vars_host" == "$ing_host" && "$vars_host" == "$cors" ]] || { echo "hostname mismatch" >&2; exit 1; }
echo "OK"
