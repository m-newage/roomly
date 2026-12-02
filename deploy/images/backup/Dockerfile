# roomly-backup: the image the pg-backup CronJob and the silo-bootstrap Job run.
# Everything is installed at BUILD time so the Jobs need no root and no internet at runtime
# (the old job ran `apk add aws-cli` as root on every run).
#   postgres:16-alpine -> pg_dump / pg_isready / psql (must match the server's major version)
#   aws-cli            -> S3 uploads/verification (backup job, offsite copy)
#   age                -> encrypts dumps to the offline recipient key before upload
#   minio-client       -> `mcli`, used ONLY by the silo-bootstrap Job for admin calls
#                         (bucket, versioning, lifecycle, policy, user). Alpine names the binary
#                         `mcli` to avoid clashing with Midnight Commander.
# Pinned by digest (index digest, multi-arch); refresh with:
#   docker buildx imagetools inspect postgres:16-alpine
FROM postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d

RUN apk add --no-cache aws-cli age ca-certificates minio-client \
 && update-ca-certificates \
 && adduser -D -H -u 10001 -s /sbin/nologin backup

# The base image's entrypoint starts postgres; Jobs supply their own command.
ENTRYPOINT []
USER 10001:10001
# Read-only root filesystem at runtime: tools that want a home dir (aws, mcli) get /tmp (emptyDir).
ENV HOME=/tmp
WORKDIR /tmp
