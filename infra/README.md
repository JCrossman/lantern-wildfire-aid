# Lantern deployment

| Service | Public URL | Port | Minimum replicas |
|---|---|---:|---:|
| Needs and offers | https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io | 4001 | 1 |
| Pass and desk | https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io | 4002 | 1 |
| Merchant and government | https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io | 4003 | 1 |
| Paths directory (stateless) | https://lantern-paths.wittywater-928fe7f0.canadacentral.azurecontainerapps.io | 8080 | 1 |

Use synthetic data only. All three new apps and the dedicated registry, model account and Lantern identities live in `rg-lantern-hackathon` in Canada Central. Pass uses the existing `cae-homeward` environment for private Wallet vault access. The other two apps use `cae-poc-factory`. The dedicated Basic registry has admin login disabled; the apps use a managed identity with registry-scoped `AcrPull`. Each service runs at most one replica because the demo stores are not shared across instances. Revisions and restarts can reset in-memory data.

The paths directory is a separate Container App with no demo data or application API. Its image serves a static Vite build through a non-root Node 24 server on port 8080, not NGINX, and links to the live app, Pass and Pay. `/healthz` is public; directory pages and assets require the access gate.

### Paths build context

Rebuild with `VITE_LANTERN_DIRECTORY_ONLY=true` and `VITE_LANTERN_APP_URL`, `VITE_LANTERN_PASS_URL`, and `VITE_LANTERN_PAY_URL` set to the intended origins (without trailing slashes). Build to a separate output directory so the regular app preview is not overwritten. From the repository root, after installing the app's locked dependencies and exporting those URL variables:

```sh
paths_context=$(mktemp -d "${TMPDIR:-/tmp}/lantern-paths-build.XXXXXXXX")
VITE_LANTERN_DIRECTORY_ONLY=true npm --prefix app run build -- --outDir "$paths_context"
cp infra/templates/Dockerfile.paths "$paths_context/Dockerfile"
cp infra/paths/server.ts "$paths_context/server.ts"
cp app/server/gate.ts "$paths_context/gate.ts"
```

The complete build context is `index.html`, `assets/`, `Dockerfile`, `server.ts`, and `gate.ts`. Submit **that directory**, not the repository or `app/`, to the image builder. Node runs the TypeScript directly with type stripping; no server dependencies or credentials belong in the context. Keep all three source files from the same source revision. Remove the temporary build context after the build.

Production startup requires `LANTERN_ACCESS_TOKEN` and `LANTERN_GATE_KEY` (at least 32 characters) through existing secret references. Preserve `LANTERN_GATE_HUB`, the comma-separated `LANTERN_GATE_ORIGINS`, and any `SERVICE_SECRET` reference: these retain hub sign-in, signed host-bound grants/cookies, and the trusted service bypass. Do not copy secret values into the image or build arguments. `PORT` defaults to 8080 and `PATHS_ROOT` to `/srv/paths`. Existing ingress must target 8080, not the former static-server port 80. The source server, gate and Dockerfile are restored unchanged from deployed source commit `a7564e450ef1210b89cc763dd057284512de41c3`; the other services' gate wiring is not part of this reconciliation.

Run `node --test infra/paths/server.test.mjs` with Node 24 or newer to exercise the staged context, access gate and static server locally. With Docker available, `PATHS_TEST_DOCKER=1 node --test infra/paths/server.test.mjs` builds the actual template with fixture assets and runs the same HTTP checks in the non-root Node 24 image. These checks do not contact Azure.

`deploy.sh` does not package or deploy Paths. Any separately authorized publication must update only `lantern-paths`, never the three stateful services. Reconciling this build source neither deploys an image nor establishes clearance of external findings.

## Ship a service

1. Sign in with `az login`, then set `AZURE_SUBSCRIPTION_ID` to your subscription (or select it with `az account set` and check `az account show`). The script passes that subscription on every Azure call.
2. Commit a `Dockerfile` and lockfile in `app/`, `pass/`, or `pay/`. Start with [the Node template](templates/Dockerfile.node). The **build context is the service directory**, assembled from committed files, with `story/data/` and `ui-kit/` added inside it. `COPY package*.json ./` works; do not use `COPY app/` or `COPY ../`. The template also puts the kit at `/srv/ui-kit` for `file:../ui-kit` dependencies and sets `SEED_DIR=/srv/story/data`. Keep credentials outside all build contexts and Docker build arguments.
3. From the repository run `./infra/deploy.sh app` (or `pay`). The environment is validated per service; optionally set `LANTERN_ENVIRONMENT` to the expected environment name. ACR builds Linux AMD64, and the script updates only the selected app's image, preserving identities, Wallet secret references and environment variables. Success requires the new revision to be ready and its public `/healthz` to return 200. No local Docker installation is required. `LANTERN_REF=<commit>` builds a pushed commit instead of `HEAD`; `LANTERN_BUILD_ONLY=1` stops after the image build. **`pass` refuses a direct update** (see below) unless `LANTERN_ALLOW_PASS_STATE_RESET=1`.

Archives are written inside a private temporary directory, outside the upload context, before extraction. This avoids macOS tar closing a pipeline early and causing Git to exit with SIGPIPE (141). Archives are removed before upload; temporary files are cleaned on success or failure. Run `bash infra/test-deploy.sh` to check packaging and cleanup locally with a stub Azure CLI.

An unshipped service intentionally responds **503** to page requests and marks `/healthz` with `"placeholder":true`. That is infrastructure readiness, not a working demo.

## Sign-in passcodes

| Service | Environment variable | Container Apps secret | Protects |
|---|---|---|---|
| app | `COORDINATOR_PASSCODE` | `coordinator-passcode` | `/board` and coordinator actions |
| pass | `DESK_PASSCODE` | `desk-passcode` | `/desk` and `/scan` |
| pay | `MERCHANT_PASSCODE` | `merchant-passcode` | cashier sign-in |
| pay | `GOV_PASSCODE` | `gov-passcode` | `/gov` |

There are no default values. With `NODE_ENV=production` a service refuses to start if its passcode is missing or shorter than 12 characters; longer than 128 is refused everywhere. Local runs without one generate a random passcode and print it.

Keep the values in a private file outside the repository, one `NAME=value` per line (other lines are ignored), `chmod 600`. `deploy.sh` and `pass-lossless.sh stage` read each value from the environment, else from `LANTERN_SECRETS_FILE`, store it as a Container Apps secret and reference it from the new revision. If neither supplies a value, the secret already on the app is kept; if there is none, the script stops before building or staging.

```sh
LANTERN_SECRETS_FILE=/path/to/private-file ./infra/deploy.sh app
```

To rotate, change the file and deploy again (for `pass`, use the lossless rollout). Deploying `app` or `pay` restarts it and re-seeds its in-memory data.

Wrong passcodes are limited to 30 per client address per 15 minutes on each service; everyone behind one network shares that count, so sign in before presenting. Restarting clears it, but never restart `pass` for that (see below). A board filled to its 2,000 record limit with confirmed records is recovered with **Reload fictional scenario**. Intake allows 30 messages per address per 10 minutes (`INTAKE_LIMIT_PER_ADDRESS`), and at most 300 AI parsing calls per hour in total (`AI_CALLS_PER_HOUR`), after which intake uses the local rules. Counters are in memory and reset on restart.

## Lossless Pass rollout

`lantern-pass` keeps issued passes, PINs, claims and Apple Wallet registrations in `/srv/pass/.data/pass.json` and `wallet-registrations.json` on its single running replica. A new revision starts empty and reseeds, so a plain image update loses every holder's pass. Sessions, sign-in codes and install transfers live in memory and are always lost: holders sign in again.

`infra/pass-lossless.sh` moves the exact files to a new revision. Set `LANTERN_PRIVATE_DIR` to a private folder **outside** the repository; it prints only hashes and counts.

1. `(umask 022; LANTERN_BUILD_ONLY=1 LANTERN_REF=<sha> ./infra/deploy.sh pass)` builds the image. Archive extraction respects the caller's umask; a restrictive `077` makes source files unreadable to the image's non-root runtime. Keep snapshot operations private; the rollout script sets `umask 077` itself. Set `LANTERN_SECRETS_FILE` (or `DESK_PASSCODE`) for the `stage` step. For a release that still uses one-click simulated desk sign-in, set `LANTERN_NO_DESK_PASSCODE=1` instead: `stage` then neither stores nor references a desk passcode.
2. `prepare` switches to Multiple revision mode with 100% pinned to the serving revision (no restart).
3. `snapshot` copies both files, checking the replica's hashes before and after and against the copy.
4. `arm` stores them as two Lantern-only Container Apps secrets and confirms the stored values.
5. `stage IMAGE` creates a candidate at 0% traffic. Its start-up wrapper restores each file only if absent, refuses to start on a hash mismatch, and then runs the normal server. With `NODE_ENV=production` and `PASS_URL`, Pass answers **421** to any host but the main one (only `GET /healthz` and `/api/wallet/availability` are exempt), so the candidate's own revision address cannot take writes.
6. `verify` checks candidate and incumbent hashes against the snapshot, health, `apple:true`, the main host, and the 421 guard.
7. Pause every writer: residents, desk, cashiers and Pay top-ups (Pay calls Pass to resolve, verify PINs, log activity and refresh Wallet passes) and Wallet adds or removes. If the incumbent changed since the snapshot, run `snapshot`, `arm`, `restage`, `verify` inside the pause.
Container Apps throttles `exec` (HTTP 429), so each in-container read can take 20–90 s; plan on a pause of about 10 minutes.
8. `LANTERN_PAUSE_CONFIRMED=yes ... promote` re-checks both hashes, switches traffic, drains 45 s and checks both again. It never overwrites or rolls back automatically: any mismatch stops for an operator decision.
9. `release` once the promotion is confirmed good. Until then every older revision stays active and answers on its own address, and revisions built before the passcodes (or before the main-host guard) accept desk sign-in without one. `release` deactivates all but the promoted revision, which ends the option to roll back. Never reactivate or route traffic to a revision from before the passcodes, on any of the three apps.
10. `disarm` afterwards, so an unexpected replica restart fails closed instead of silently restoring an older snapshot.

## Configuration and local development

`PORT`, `APP_URL`, `PASS_URL`, `PAY_URL` are set on all three apps, plus the passcodes above. `SERVICE_SECRET` references the same random ACA secret. The new OpenAI account disables key authentication: **no `AZURE_OPENAI_API_KEY` is configured**. Only `lantern-app` gets the identity with `Cognitive Services OpenAI User` scoped to this account, plus `AZURE_CLIENT_ID`, `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_DEPLOYMENT=lantern-chat`. Request a token for `https://cognitiveservices.azure.com/.default` with `DefaultAzureCredential`. The small model uses **Global Standard**: the Azure resource is Canadian, but global inference is not a Canadian-only processing guarantee.

Wallet signing material belongs **only on lantern-pass**, as Container Apps secret references or Key Vault references. The Wallet owner supplies the exact names and real values separately. Do not write private keys, pass certificates, passphrases, `.env` files or signed passes to source control, build context, CLI output or tickets. No signing material is required for basic web passes.

On macOS/Linux with Node 24 and npm, run `./scripts/run-all-local.sh` after all three services land. It installs and builds each package, starts the three processes on the ports above, and stops the group on Ctrl-C or a service exit. A root, git-ignored `.env` can hold optional AI settings. The runner generates an ephemeral shared secret if one was not supplied.

[The Bicep template](apps.bicep) is for **first provisioning only**, after creating the new registry, pull identity/grant, model account, `lantern-chat` deployment and [placeholder image](placeholder/Dockerfile). Running it again would replace live images and rotate the service secret. Use the deploy script for normal shipping. Do not modify the shared Container Apps environment or its other services.
