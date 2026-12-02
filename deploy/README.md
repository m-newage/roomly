# Roomly — DMZ deployment (k3s + Ansible, manual deploys)

Deployment code for the conference-room booking app (`apps/api` FastAPI, `apps/web` Next.js,
Postgres). It follows the RegClaw-infra approach (Ansible bring-up, k3s, Vault + Vault Secrets
Operator, Kustomize, nightly DB backups) but is **fully independent**: its own box, namespace,
Vault, Postgres and secrets. **No AWS or other cloud service is used.** Public name (temporary):
`https://regulatory.nuvoai.io`.

```
your workstation                              DMZ box (k3s)
  make images  ── docker save | ssh ──────►  k3s containerd (no registry)
  make dmz-app ── ansible ─ kubectl apply ─►  namespace roomly
                                                Traefik (TLS, wildcard cert)
Browser ─► Traefik ─► web:3000 ─/api─► api:8000 ─► db:5432 (Postgres 16, PVC)
                                         └ uploads PVC
                      pg-backup CronJob 02:00 ─► Silo (S3 API, PVC) bucket roomly-backups
Secrets: Vault (on-host, Shamir seal) ─► Vault Secrets Operator ─► k8s Secret roomly-app
```

## Layout
| Path | What |
| --- | --- |
| `ansible/` | `site.yml` (k3s, Vault, VSO, TLS, app deploy), `vault_init.yml`, `unseal.yml` |
| `vault/`, `vso/` | Vault install/config/policy/secret loading; VSO connection, auth, secret sync |
| `k8s/base/` | db, api, web, Silo (S3 store), NetworkPolicies, backup CronJob, storage |
| `k8s/overlays/staging/` | Ingress, hostname config, image names/tags, Traefik config |
| `scripts/` | `build-load-images.sh`, `check-host.sh`, `restore-rehearsal.sh` |
| `../.github/workflows/validate.yml` | Renders manifests, checks Ansible/shell, scans for secrets |

## Bring-up (fresh box) — see `docs/PREREQUISITES.md` first
```
cp ansible/group_vars/dmz/vault.yml.example ansible/group_vars/dmz/vault.yml   # make gen-secrets
ansible-vault encrypt ansible/group_vars/dmz/vault.yml
make dmz-base         # k3s + Vault
make dmz-vault-init   # one-time; store the 3 unseal shares + root token OFF the box
make dmz-secrets      # Vault auth + secrets, VSO, TLS secret
make images           # build api+web here, import into k3s on the box
make dmz-app          # apply the overlay, wait for db/silo/api/web
```
Don't run bare `ansible-playbook site.yml` on a fresh box; always pass tags.

## Operating it
- **Deploy a new version**: `make images` (rewrites the overlay's tags to the git SHA), commit the
  tag change, `make dmz-app`. **Roll back**: set the previous tag in the overlay, `make dmz-app`.
- **After a reboot**: Vault starts sealed. `make dmz-unseal` (two of three shares), then
  `make dmz-restart` so the pods pick up secrets again.
- **Rotate a secret**: edit `vault.yml`, `make dmz-secrets`, `make dmz-restart`.
- **Backups**: `pg-backup` runs 02:00 daily into Silo (`backups/pg/`, 35-day retention rule, set by the job).
  Rehearse a restore monthly: `make restore-rehearsal` on the box.
- **Silo console**: not exposed. `kubectl -n roomly port-forward svc/silo 9001:9001`.

## Known limits
- **Backups are on the same box by default.** Silo runs in-cluster, so a lost disk loses the data
  and the backups together. For a real off-box copy, run an S3 store on another machine and set
  `S3_ENDPOINT` in `k8s/base/kustomization.yaml` (and drop the in-cluster `silo.yaml`), or copy the
  Silo volume off-box regularly.
- **S3 store image**: MinIO Inc. archived the community edition (April 2026) and its free tier,
  AIStor Free, is licensed software, not open source. The overlay uses **Silo**
  (`docker.io/pgsty/silo`, Pigsty's AGPLv3 fork) pinned to `RELEASE.2026-10-26T00-00-00Z`. It is a
  small third-party project: watch its releases, and re-test the backup and restore rehearsal after
  any image bump. It has not been run on a real box yet.
- Vault is Shamir-sealed (no cloud KMS), so a reboot needs a human with two key shares.
- API runs 1 replica: migrations run in an initContainer and uploads sit on a RWO volume.
- Traefik behind Klipper hides client source IPs; add an SNI proxy before relying on IP allowlists.
- Images run as a non-numeric user, so `runAsNonRoot` can't be enforced; a fixed UID in
  `infra/Dockerfile.*` would allow it.

## Later: AWS ECR and Argo CD
Set `newName` in the overlay `images:` to the ECR repository, add an image-pull secret (e.g. synced
from Vault), and build/push from CI instead of `make images`. Argo CD (as in RegClaw-infra) can then
reconcile `k8s/overlays/staging` from git; the manifests need no change for that.
