# Roomly deployment — run from deploy/. Ansible brings the box up and deploys (manual, no registry).
ANSIBLE = cd ansible && ansible-playbook --ask-vault-pass --ask-become-pass
TAGS ?=
HOST ?= roomly-dmz

.PHONY: help render check-host gen-secrets images dmz-base dmz-vault-init dmz-unseal dmz-secrets dmz-app dmz-restart dmz-play restore-rehearsal
help:
	@grep -E '^[a-z-]+:.*##' Makefile | sed 's/:.*## /\t/'

render: ## Render the staging overlay locally (what Argo CD will apply)
	kubectl kustomize k8s/overlays/staging

check-host: ## Fail if the public hostname differs between vars.yml, the Ingress and CORS
	bash scripts/check-host.sh

gen-secrets: ## Print fresh random values for vault.yml
	@echo "vault_db_password: \"$$(openssl rand -hex 24)\""; \
	 echo "vault_jwt_secret: \"$$(openssl rand -hex 32)\""; \
	 echo "vault_admin_password: \"$$(openssl rand -hex 12)\""

dmz-base: ## 1. k3s + Vault install
	$(ANSIBLE) site.yml --tags k3s,vault

dmz-vault-init: ## 2. ONE-TIME Vault init + first unseal (save shares off-box!)
	$(ANSIBLE) vault_init.yml

dmz-secrets: ## 3. Vault auth, secrets, VSO, TLS
	$(ANSIBLE) site.yml --tags vault-auth,vault-secrets,vso,tls

images: ## Build api+web locally and import into k3s over SSH (HOST=ssh-alias)
	bash scripts/build-load-images.sh $(HOST)

dmz-unseal: ## Unseal Vault after a reboot (prompts for 2 of 3 key shares)
	$(ANSIBLE) unseal.yml

dmz-app: ## 4. Deploy: apply the staging overlay and wait for rollouts
	$(ANSIBLE) site.yml --tags app

dmz-restart: ## Restart api/web after rotating a Vault secret
	$(ANSIBLE) site.yml --tags restart-app

dmz-play: ## Any tag: make dmz-play TAGS=tls
	$(ANSIBLE) site.yml --tags $(TAGS)

restore-rehearsal: ## ON THE BOX: restore the newest dump into a scratch DB and check it
	bash scripts/restore-rehearsal.sh
