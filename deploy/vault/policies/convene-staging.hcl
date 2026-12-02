# Read-only access to Roomly's staging secrets (KV v2 -> data/ + metadata/ paths).
# Bound to the roomly-vso ServiceAccount via the `roomly` Kubernetes auth role.
path "secret/data/roomly/staging/*" {
  capabilities = ["read"]
}

path "secret/metadata/roomly/staging/*" {
  capabilities = ["read", "list"]
}
