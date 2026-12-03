#!/usr/bin/env bash
# Wire Vault's Kubernetes auth method to the local k3s cluster + create the KV engine,
# policy, and role the Vault Secrets Operator authenticates against. Run ON THE DMZ
# HOST after `vault login <root-token>`:
#
#   export VAULT_ADDR=https://<DMZ_HOST>:8200
#   export VAULT_CACERT=/opt/vault/tls/vault.crt
#   vault login <root-token>
#   ./setup-k8s-auth.sh
#
# Vault talks to the k3s API at KUBE_HOST (default 127.0.0.1:6443 — Vault runs on the
# same host) using a token-reviewer ServiceAccount it creates in the cluster.
set -euo pipefail

export KUBECONFIG="${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
KUBE_HOST="${KUBE_HOST:-https://127.0.0.1:6443}"

: "${VAULT_ADDR:?set VAULT_ADDR (and VAULT_CACERT) and run 'vault login' first}"

echo "==> Creating the token-reviewer ServiceAccount in k3s"
kubectl create namespace vault-auth --dry-run=client -o yaml | kubectl apply -f -
kubectl -n vault-auth create serviceaccount vault-auth --dry-run=client -o yaml | kubectl apply -f -
kubectl create clusterrolebinding vault-auth-delegator \
  --clusterrole=system:auth-delegator \
  --serviceaccount=vault-auth:vault-auth \
  --dry-run=client -o yaml | kubectl apply -f -

# k8s >= 1.24 no longer auto-creates SA token secrets; make a long-lived one.
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: Secret
metadata:
  name: vault-auth-token
  namespace: vault-auth
  annotations:
    kubernetes.io/service-account.name: vault-auth
type: kubernetes.io/service-account-token
EOF

echo "==> Waiting for the token to be populated"
for _ in $(seq 1 30); do
  kubectl -n vault-auth get secret vault-auth-token -o jsonpath='{.data.token}' 2>/dev/null | grep -q . && break
  sleep 1
done

TOKEN_REVIEW_JWT="$(kubectl -n vault-auth get secret vault-auth-token -o go-template='{{ .data.token | base64decode }}')"
KUBE_CA_CERT="$(kubectl -n vault-auth get secret vault-auth-token -o go-template='{{ index .data "ca.crt" | base64decode }}')"

echo "==> Enabling Kubernetes auth + KV v2 (idempotent)"
vault auth enable kubernetes 2>/dev/null || true
vault secrets enable -path=secret kv-v2 2>/dev/null || true

vault write auth/kubernetes/config \
  token_reviewer_jwt="$TOKEN_REVIEW_JWT" \
  kubernetes_host="$KUBE_HOST" \
  kubernetes_ca_cert="$KUBE_CA_CERT"

echo "==> Writing the policy + role"
vault policy write roomly-staging "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/policies/roomly-staging.hcl"

# Bind the roomly-vso SA (created by vso/vaultauth.yaml) → the read policy.
vault write auth/kubernetes/role/roomly \
  bound_service_account_names=roomly-vso \
  bound_service_account_namespaces=roomly \
  policies=roomly-staging \
  ttl=1h

echo "==> Done. Now load secrets with ./bootstrap-secrets.sh, then apply the VSO CRs."
