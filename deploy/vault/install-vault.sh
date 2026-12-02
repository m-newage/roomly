#!/usr/bin/env bash
# Install + run HashiCorp Vault as a systemd service on the DMZ host (Debian/Ubuntu),
# with the default Shamir seal (no cloud dependency).
#
#   sudo VAULT_HOST=10.0.0.5 ./install-vault.sh
#
# VAULT_HOST = this box's IP or DNS that the k3s pods will reach Vault on (goes into the TLS
# cert SAN + api_addr). After this finishes, initialise Vault (the script prints the command).
set -euo pipefail

VAULT_HOST="${VAULT_HOST:?set VAULT_HOST to this box IP/DNS reachable from k3s}"
VAULT_VERSION="${VAULT_VERSION:-}" # empty = latest from the HashiCorp apt repo
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ $EUID -ne 0 ]]; then echo "run as root (sudo)"; exit 1; fi

echo "==> Installing Vault from the HashiCorp apt repo"
apt-get update -y
apt-get install -y wget gpg openssl
install -m 0755 -d /etc/apt/keyrings
wget -qO /tmp/hashicorp.gpg https://apt.releases.hashicorp.com/gpg
gpg --batch --yes --dearmor -o /usr/share/keyrings/hashicorp-archive-keyring.gpg /tmp/hashicorp.gpg
rm -f /tmp/hashicorp.gpg
echo "deb [signed-by=/usr/share/keyrings/hashicorp-archive-keyring.gpg] https://apt.releases.hashicorp.com $(lsb_release -cs) main" \
  > /etc/apt/sources.list.d/hashicorp.list
apt-get update -y
if [[ -n "$VAULT_VERSION" ]]; then apt-get install -y "vault=${VAULT_VERSION}"; else apt-get install -y vault; fi

echo "==> Creating data + TLS dirs"
install -d -o vault -g vault -m 0700 /opt/vault/data
install -d -o vault -g vault -m 0750 /opt/vault/tls

echo "==> Generating a self-signed TLS cert for ${VAULT_HOST}"
SAN="IP:${VAULT_HOST}"; [[ "$VAULT_HOST" =~ ^[0-9.]+$ ]] || SAN="DNS:${VAULT_HOST}"
openssl req -x509 -newkey rsa:4096 -nodes -days 825 \
  -keyout /opt/vault/tls/vault.key -out /opt/vault/tls/vault.crt \
  -subj "/CN=${VAULT_HOST}" -addext "subjectAltName=${SAN}"
chown vault:vault /opt/vault/tls/vault.key /opt/vault/tls/vault.crt
chmod 0640 /opt/vault/tls/vault.key

echo "==> Installing config + systemd unit"
sed -e "s/DMZ_HOST/${VAULT_HOST}/g" \
    "${HERE}/vault-config.hcl" > /etc/vault.d/vault.hcl
chown vault:vault /etc/vault.d/vault.hcl

cat > /etc/systemd/system/vault.service <<'UNIT'
[Unit]
Description=HashiCorp Vault
Requires=network-online.target
After=network-online.target

[Service]
User=vault
Group=vault
ExecStart=/usr/bin/vault server -config=/etc/vault.d/vault.hcl
ExecReload=/bin/kill -HUP $MAINPID
Capabilities=CAP_IPC_LOCK+ep
AmbientCapabilities=CAP_IPC_LOCK
LimitMEMLOCK=infinity
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now vault

cat <<NEXT

==> Vault is running on https://${VAULT_HOST}:8200 (TLS, self-signed).

Next, ON THIS BOX:

  export VAULT_ADDR="https://${VAULT_HOST}:8200"
  export VAULT_CACERT=/opt/vault/tls/vault.crt

  # 1. Initialise + unseal: run ansible's vault_init.yml (`make dmz-vault-init`) instead — it
  #    inits with 3 shares / threshold 2 and unseals once.

  # 2. Log in with the root token, then wire up Kubernetes auth + load secrets:
  vault login <root-token>
  ./setup-k8s-auth.sh
  ./bootstrap-secrets.sh

The self-signed CA is /opt/vault/tls/vault.crt — the VSO VaultConnection needs it
(copy into vso/vaultconnection.yaml or a configmap). See ../README.md.
NEXT
