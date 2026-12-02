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
                      pg-backup CronJob 02:00 ─► age-encrypt ─► Silo (S3 API, PVC) bucket roomly-backups
                                              └ optional: ─► off-box S3 (HTTPS)
Secrets: Vault (on-host, Shamir seal) ─► Vault Secrets Operator ─► k8s Secret roomly-app
```

## Layout
| Path | What |
| --- | --- |
| `ansible/` | `site.yml` (k3s, Vault, VSO, TLS, app deploy), `vault_init.yml`, `unseal.yml` |
| `vault/`, `vso/` | Vault install/config/policy/secret loading; VSO connection, auth, secret sync |
| `k8s/base/` | db, api, web, Silo (S3 store), NetworkPolicies, backup CronJob, storage |
| `k8s/overlays/staging/` | Ingress, hostname config, image names/tags, Traefik config |
| `images/backup/` | `roomly-backup` image (pg_dump, aws-cli, age, mcli; non-root) used by `pg-backup` and `silo-bootstrap` |
| `scripts/` | `build-load-images.sh`, `check-host.sh`, `restore-rehearsal.sh` |
| `../.github/workflows/validate.yml` | Renders manifests, checks Ansible/shell, scans for secrets |

## Bring-up (fresh box) — see `docs/PREREQUISITES.md` first
```
cp ansible/group_vars/dmz/vault.yml.example ansible/group_vars/dmz/vault.yml   # make gen-secrets
ansible-vault encrypt ansible/group_vars/dmz/vault.yml
make dmz-base         # k3s + Vault
make dmz-vault-init   # one-time; store the 3 unseal shares + root token OFF the box
make dmz-secrets      # Vault auth + secrets, VSO, TLS secret
make images           # build api+web+backup here, import into k3s on the box
make dmz-app          # apply the overlay, wait for db/silo/api/web
```
Don't run bare `ansible-playbook site.yml` on a fresh box; always pass tags.

## Operating it
- **Deploy a new version**: `make images` (rewrites the overlay's tags to the git SHA), commit the
  tag change, `make dmz-app`. **Roll back**: set the previous tag in the overlay, `make dmz-app`.
- **After a reboot**: Vault starts sealed. `make dmz-unseal` (two of three shares), then
  `make dmz-restart` so the pods pick up secrets again.
- **Rotate a secret**: edit `vault.yml`, `make dmz-secrets`, `make dmz-restart`.
- **Backups**: see "Backups" below. `pg-backup` runs 02:00 daily; rehearse a restore monthly
  (`make restore-rehearsal` on the box).
- **Silo console**: not exposed. `kubectl -n roomly port-forward svc/silo 9001:9001`.

## Backups
**Flow.** `make dmz-app` first runs the one-shot `silo-bootstrap` Job (uses the Silo *root* keys, the
only place that does): it creates bucket `roomly-backups` with versioning, a 35-day lifecycle rule,
policy `roomly-backup-rw` (only `s3:PutObject`/`s3:GetObject` on the objects and `s3:ListBucket` on
the bucket) and a user from `BACKUP_S3_KEY`/`BACKUP_S3_SECRET`. All steps are upserts, so it is safe
to re-run (ansible deletes and re-creates the Job on each deploy because Jobs are immutable; if you
`kubectl apply -k` by hand, `kubectl -n roomly delete job silo-bootstrap --ignore-not-found` first).
`pg-backup` then streams `pg_dump | gzip | age | aws s3 cp` to `backups/pg/roomly-<ts>.sql.gz.age`
using only that least-privilege user, runs as non-root (uid 10001, read-only root fs) in the
`roomly-backup` image (built by `make images`; nothing is installed at runtime). Because the user
cannot delete, an undersized dump (<1 KiB) fails the job but is left in place: remove it with the root user.

**New Secret keys** (Vault `secret/roomly/staging/app`, from `vault.yml` via `make dmz-secrets`):

| Key | Required | Meaning |
| --- | --- | --- |
| `BACKUP_S3_KEY`, `BACKUP_S3_SECRET` | yes | Silo user for backup/restore (key != root user, secret 8+ chars) |
| `BACKUP_AGE_RECIPIENT` | yes | age **public** key (`age1...`). The job fails if it is missing: no plaintext backups |
| `BACKUP_OFFSITE_ENDPOINT`, `_BUCKET`, `_KEY`, `_SECRET` | no (all four together) | Off-box S3 copy of the encrypted dump; `https://` only |

**Encryption keys.** Generate once, on a trusted machine (not the box): `age-keygen -o roomly-backup.agekey`.
It prints the public key (`age1...`): put that in `vault.yml` as `backup_age_recipient`. Keep
`roomly-backup.agekey` (the private identity) **offline** (password manager + printed/USB copy in a safe).
It is never stored in the cluster or Vault, so a compromised box cannot read old backups, and
**losing it makes every backup unrecoverable**. Rotating: generate a new key, change the recipient,
keep the old identity for as long as old dumps (35 days + any offsite retention) matter.

**Restore.** Supply the identity only at restore time, as a file path (not a literal key):
`BACKUP_AGE_IDENTITY=/mnt/usb/roomly-backup.agekey make restore-rehearsal` (needs `aws` and `age` on
the box). To pick a specific dump: `bash scripts/restore-rehearsal.sh --key backups/pg/<file>`. A manual restore is `aws s3 cp s3://roomly-backups/<key> - | age -d -i <identity> | gunzip | psql`.

**Off-box copy (optional).** Set the four `backup_offsite_*` variables in `vault.yml` (uncomment
them), `make dmz-secrets`. After the local upload is verified, the job re-streams the same
encrypted object to the offsite bucket, compares sizes and logs `offsite copy OK` or
`offsite copy FAILED`; a configured-but-failing offsite copy makes the job exit non-zero (the local
backup stays). The endpoint must be HTTPS and the offsite credentials should be put-only/write-scoped
for that bucket. Leave them unset and the job logs that no offsite copy is configured.
Dumps are encrypted before leaving the pod, so the offsite store never sees plaintext.

**NetworkPolicy.** The namespace is default-deny for ingress; explicit allows exist for
traefik->web:3000, web->api:8000, api and pg-backup->db:5432, pg-backup and silo-bootstrap->silo:9000.
Silo's console (9001) is allowed from nowhere (use `kubectl port-forward`). Egress is unrestricted.
Any new pod needs its own allow policy.

## Known limits
- **Backups are on the same box unless the off-box copy is configured** (see Backups). Silo runs
  in-cluster, so a lost disk loses the data and the backups together. Set the `backup_offsite_*`
  variables for a real off-box copy.
- **S3 store image**: MinIO Inc. archived the community edition (April 2026) and its free tier,
  AIStor Free, is licensed software, not open source. The overlay uses **Silo**
  (`docker.io/pgsty/silo`, Pigsty's AGPLv3 fork) pinned to `RELEASE.2026-10-26T00-00-00Z`. It is a
  small third-party project: watch its releases, and re-test the backup and restore rehearsal after
  any image bump. It has not been run on a real box yet.
- Vault is Shamir-sealed (no cloud KMS), so a reboot needs a human with two key shares.
- API runs 1 replica: migrations run in an initContainer and uploads sit on a RWO volume.
- Traefik behind Klipper hides client source IPs; add an SNI proxy before relying on IP allowlists.
- Image digests: `postgres:16`, `postgres:16-alpine`, `python:3.12-slim`, `node:22-alpine` and
  `axllent/mailpit:v1.21` are pinned by digest (refresh with `docker buildx imagetools inspect <tag>`).
  The Silo image is pinned by tag only (digest not resolved here) and the `roomly-api/web/backup`
  images are built locally.
- Images run as a non-numeric user, so `runAsNonRoot` can't be enforced; a fixed UID in
  `infra/Dockerfile.*` would allow it.

## Later: AWS ECR and Argo CD
Set `newName` in the overlay `images:` to the ECR repository, add an image-pull secret (e.g. synced
from Vault), and build/push from CI instead of `make images`. Argo CD (as in RegClaw-infra) can then
reconcile `k8s/overlays/staging` from git; the manifests need no change for that.
