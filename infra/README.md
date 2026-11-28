# Lantern deployment

| Service | Public URL | Port | Minimum replicas |
|---|---|---:|---:|
| Needs and offers | https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io | 4001 | 0 |
| Pass and desk | https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io | 4002 | 1 |
| Merchant and government | https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io | 4003 | 1 |

Use synthetic data only. All three new apps and the dedicated registry, model account and Lantern identities live in `rg-lantern-hackathon` in Canada Central. Pass uses the existing `cae-homeward` environment for private Wallet vault access. The other two apps use `cae-poc-factory`. The dedicated Basic registry has admin login disabled; the apps use a managed identity with registry-scoped `AcrPull`. Each service runs at most one replica because the demo stores are not shared across instances. Revisions and restarts can reset in-memory data.

## Ship a service

1. Sign in with `az login`, then set `AZURE_SUBSCRIPTION_ID` to your subscription (or select it with `az account set` and check `az account show`). The script passes that subscription on every Azure call.
2. Commit a `Dockerfile` and lockfile in `app/`, `pass/`, or `pay/`. Start with [the Node template](templates/Dockerfile.node). The **build context is the service directory**, assembled from committed files, with `story/data/` and `ui-kit/` added inside it. `COPY package*.json ./` works; do not use `COPY app/` or `COPY ../`. The template also puts the kit at `/srv/ui-kit` for `file:../ui-kit` dependencies and sets `SEED_DIR=/srv/story/data`. Keep credentials outside all build contexts and Docker build arguments.
3. From the repository run `./infra/deploy.sh pass` (or `app`, `pay`). The environment is validated per service; optionally set `LANTERN_ENVIRONMENT` to the expected environment name. ACR builds Linux AMD64, and the script updates only the selected app's image, preserving identities, Wallet secret references and environment variables. Success requires the new revision to be ready and its public `/healthz` to return 200. No local Docker installation is required.

An unshipped service intentionally responds **503** to page requests and marks `/healthz` with `"placeholder":true`. That is infrastructure readiness, not a working demo.

## Configuration and local development

`PORT`, `APP_URL`, `PASS_URL`, `PAY_URL` are set on all three apps. `SERVICE_SECRET` references the same random ACA secret. The new OpenAI account disables key authentication: **no `AZURE_OPENAI_API_KEY` is configured**. Only `lantern-app` gets the identity with `Cognitive Services OpenAI User` scoped to this account, plus `AZURE_CLIENT_ID`, `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_DEPLOYMENT=lantern-chat`. Request a token for `https://cognitiveservices.azure.com/.default` with `DefaultAzureCredential`. The small model uses **Global Standard**: the Azure resource is Canadian, but global inference is not a Canadian-only processing guarantee.

Wallet signing material belongs **only on lantern-pass**, as Container Apps secret references or Key Vault references. The Wallet owner supplies the exact names and real values separately. Do not write private keys, pass certificates, passphrases, `.env` files or signed passes to source control, build context, CLI output or tickets. No signing material is required for basic web passes.

On macOS/Linux with Node 24 and npm, run `./scripts/run-all-local.sh` after all three services land. It installs and builds each package, starts the three processes on the ports above, and stops the group on Ctrl-C or a service exit. A root, git-ignored `.env` can hold optional AI settings. The runner generates an ephemeral shared secret if one was not supplied.

[The Bicep template](apps.bicep) is for **first provisioning only**, after creating the new registry, pull identity/grant, model account, `lantern-chat` deployment and [placeholder image](placeholder/Dockerfile). Running it again would replace live images and rotate the service secret. Use the deploy script for normal shipping. Do not modify the shared Container Apps environment or its other services.
