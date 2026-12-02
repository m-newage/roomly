# Prerequisites (do these before `make dmz-base`)

Roomly runs on its **own** DMZ box with its own k3s, Vault, Postgres and Silo (an S3-compatible store). Nothing is
shared with RegClaw or any other app, and no cloud account is needed.

## 1. The box
- Ubuntu 22.04/24.04, 2 vCPU / 4 GB RAM / 60 GB disk is enough for staging (Postgres, uploads and
  backups all live on its disk).
- SSH access with an alias `roomly-dmz` in your `~/.ssh/config` (see `ansible/inventory.ini`),
  and passwordless-or-prompted `sudo` for that user.
- Outbound HTTPS to get.k3s.io, apt.releases.hashicorp.com, Docker Hub / quay.io (postgres,
  python, the Silo image). The Alpine package mirror is needed only on the workstation that
  builds the `roomly-backup` image (`make images`); the backup job installs nothing at runtime.
  An optional off-box backup target needs outbound HTTPS to that endpoint.
- Set `vault_host` in `ansible/group_vars/dmz/vars.yml` to the box's LAN IP.

## 2. Your workstation
- Docker (to build the images), `ssh` to the box, `ansible`, `kubectl`, `python3`, and `age`
  (`age-keygen` to create the backup key pair once; also needed on the box to restore).

## 3. DNS and TLS
- `regulatory.nuvoai.io` (temporary name) must resolve to the new box, or to the edge that forwards
  to it. The name was RegClaw's original hostname and its DNS record may still exist: **repoint it
  at the new box and confirm nothing else depends on the old target.**
- The `*.nuvoai.io` wildcard cert, chain and key must be on the box at the paths in `vars.yml`
  (the `tls` tag verifies key match, chain, expiry and hostname coverage before applying).
- Changing the hostname later: edit `public_host`/`edge_hostnames` in vars.yml,
  `k8s/overlays/staging/ingress.yaml`, and the `CORS_ORIGINS`/`APP_URL` literals in
  `k8s/overlays/staging/kustomization.yaml`, then `make check-host`.

## 4. Secrets and Vault
- `make gen-secrets` prints values for the DB, JWT and admin passwords; add `minio_root_password`
  and `backup_s3_secret` (`openssl rand -hex 24`), set `backup_age_recipient` (public key from
  `age-keygen`; keep the private key offline) and encrypt `vault.yml` with `ansible-vault`.
- Vault uses the default Shamir seal (3 shares, any 2 unseal). Decide now who holds each share;
  losing two of them means losing every secret.

## 5. S3 store image
MinIO Inc. no longer publishes community images. The overlay pins Silo (`docker.io/pgsty/silo`),
an open-source AGPLv3 fork; the box must be able to pull it (or mirror it into a registry you
control). Alternative: AIStor Free (single-node, licensed software; needs a license file mounted
into the pod and acceptance of MinIO's license), not used here because it isn't open source.
