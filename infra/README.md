# Lantern deployment

| Service | Public URL | Port | Minimum replicas |
|---|---|---:|---:|
| Needs and offers | https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io | 4001 | 1 |
| Pass and desk | https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io | 4002 | 1 |
| Merchant and government | https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io | 4003 | 1 |
| Paths directory (stateless) | https://lantern-paths.wittywater-928fe7f0.canadacentral.azurecontainerapps.io | 8080 | 1 |

Use synthetic data only. All three new apps and the dedicated registry, model account and Lantern identities live in `rg-lantern-hackathon` in Canada Central. Pass uses the existing `cae-homeward` environment for private Wallet vault access. The other two apps use `cae-poc-factory`. The dedicated Basic registry has admin login disabled; the apps use a managed identity with registry-scoped `AcrPull`. App, Pass and Pay keep their records in PostgreSQL (see [Durable records](#durable-records)), so restarts and new revisions keep them. Each still runs at most one replica: it serves from an in-memory copy of its record, and App intake and matching and the sign-in rate counters stay in memory only.

The paths directory is a separate Container App with no demo data or application API. Its image serves a static Vite build through a small non-root Node 24 server ([`paths/server.ts`](paths/server.ts)) on port 8080, not NGINX, and links to the live app, Pass and Pay. `/healthz` is public; directory pages and assets require the shared [access gate](#access-gate).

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

Production startup requires `LANTERN_ACCESS_TOKEN` and `LANTERN_GATE_KEY` (at least 32 characters) through existing secret references. Preserve `LANTERN_GATE_HUB`, the comma-separated `LANTERN_GATE_ORIGINS`, and any `SERVICE_SECRET` reference: these retain hub sign-in, signed host-bound grants/cookies, and the trusted service bypass. Do not copy secret values into the image or build arguments. `PORT` defaults to 8080 and `PATHS_ROOT` to `/srv/paths`. Ingress must target 8080 (`--target-port` must always match `PORT`); if an older revision still served on port 80, run `az containerapp ingress update --name lantern-paths --resource-group rg-lantern-hackathon --target-port 8080` once. In a shell that defines `azl` and sources `infra/secrets.sh`, `lantern_ensure_gate rg-lantern-hackathon lantern-paths apply` stores the gate secrets and `lantern_gate_env rg-lantern-hackathon` prints the values for `--set-env-vars`. The server, gate and Dockerfile match deployed source commit `a7564e450ef1210b89cc763dd057284512de41c3`, and `app/server/gate.ts` is the same file the app serves behind.

Run `node --test infra/paths/server.test.mjs` with Node 24 or newer to exercise the staged context, access gate and static server locally. With Docker available, `PATHS_TEST_DOCKER=1 node --test infra/paths/server.test.mjs` builds the actual template with fixture assets and runs the same HTTP checks in the non-root Node 24 image. These checks do not contact Azure.

`deploy.sh` does not package or deploy Paths. Publish directory changes by updating only `lantern-paths`, never the three stateful services.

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

The app has no default value. With `NODE_ENV=production` it refuses to start if the passcode is missing or shorter than 12 characters; longer than 128 is refused everywhere. Local runs without one generate a random passcode and print it.

The `pass/` and `pay/` sources are the deployed releases, which predate configured passcodes. Pass desk sign-in is a one-click simulated sign-in. Pay's cashier and `/gov` sign-ins use built-in fictional demo passcodes unless `MERCHANT_PASSCODE` or `GOV_PASSCODE` is set. All of them sit behind the shared access gate. Release Pass with `LANTERN_NO_DESK_PASSCODE=1` for `pass-lossless.sh stage` and Pay with `LANTERN_NO_PASSCODES=1` for `deploy.sh`; otherwise the scripts store and reference passcode secrets these sources do not read. An earlier configured-passcode hardening of Pass and Pay was never deployed and is not in the current tree (see the root README).

Keep the values in a private file outside the repository, one `NAME=value` per line (other lines are ignored), `chmod 600`. `deploy.sh` and `pass-lossless.sh stage` read each value from the environment, else from `LANTERN_SECRETS_FILE`, store it as a Container Apps secret and reference it from the new revision. If neither supplies a value, the secret already on the app is kept; if there is none, the script stops before building or staging.

```sh
LANTERN_SECRETS_FILE=/path/to/private-file ./infra/deploy.sh app
```

To rotate, change the file and deploy again (for `pass`, use the lossless rollout). Deploying `app` or `pay` restarts it: App dispatch records and the Pay ledger reload from PostgreSQL, while App intake and matching re-seed.

Wrong coordinator passcodes are limited to 30 per client address per 15 minutes on the app; everyone behind one network shares that count, so sign in before presenting. Restarting clears it, but never restart `pass` for that (see below). A board filled to its 2,000 record limit with confirmed records is recovered with **Reload fictional scenario**. Intake allows 30 messages per address per 10 minutes (`INTAKE_LIMIT_PER_ADDRESS`), and at most 300 AI parsing calls per hour in total (`AI_CALLS_PER_HOUR`), after which intake uses the local rules. Counters are in memory and reset on restart.

## Access gate

All four sites sit behind one shared access token, checked on the server before any page, script, style, image or API is served. Without access, a page visit gets a plain, unbranded token form (on the app) or is sent there (from Paths, Pass and Pay); every other request gets `401`. Entering the token sets a signed, `HttpOnly`, `Secure`, `SameSite=Lax` cookie for 7 days, never the token itself. Links between the sites carry a short signed grant that the destination exchanges for its own cookie and strips from the address, so the token is entered once per browser. Wrong tokens are limited to 10 per address per 15 minutes and 300 per hour overall.

| Environment variable | Container Apps secret | Value |
|---|---|---|
| `LANTERN_ACCESS_TOKEN` | `lantern-access-token` | The token people type; the same on all four apps |
| `LANTERN_GATE_KEY` | `lantern-gate-key` | At least 32 random characters, the same on all four apps; signs cookies and grants |
| `LANTERN_GATE_HUB` | | The app's public origin, where the token is entered |
| `LANTERN_GATE_ORIGINS` | | The four public origins, comma-separated |

Supply the two secrets like the passcodes (environment or `LANTERN_SECRETS_FILE`); `deploy.sh` and `pass-lossless.sh stage` store them and set all four variables. With `NODE_ENV=production` a service refuses to start without them. Changing the key signs everyone out; changing the token only affects new sign-ins. Open without access: `GET /healthz`, server-to-server calls carrying the service secret, and on Pass the Apple Wallet web service (`/api/wallet/apple/v1/`), `GET /api/wallet/availability` and the Wallet logo. A Wallet install code carries a grant that lasts as long as the code, so the phone that scans it needs no token. Set `LANTERN_NO_PASSCODES=1` for `deploy.sh` only when releasing a source that predates configured passcodes and still uses its built-in demo codes.

## Durable records

Dispatch programs (App), households, passes, PINs, Wallet registrations and resident sessions (Pass), and allowances, transactions, fundings and merchant sessions (Pay) are stored in the Azure Database for PostgreSQL flexible server `pg-lantern-9bd21` in `rg-lantern-hackathon`. Each service has its own database and login role (`lantern_app`, `lantern_pass`, `lantern_pay`) and receives only its own connection string, as `DATABASE_URL` from the Container Apps secret `app-database-url`, `pass-database-url` or `pay-database-url`. Connections verify the server's TLS certificate.

The server is PostgreSQL 16, Burstable `Standard_B1ms`, 32 GB, in Canada Central, with the default 7-day point-in-time backups and no geo-redundant backup. Its public endpoint accepts Azure-hosted clients only (the "Allow Azure services" rule); add a temporary rule for your own address for release checks and remove it afterwards. Each role owns its database, `PUBLIC` has no `CONNECT` on it, and because Azure owns the `public` schema the role is granted `USAGE, CREATE` on it (`GRANT USAGE, CREATE ON SCHEMA public TO lantern_<service>`); the service creates its table on first start.

Each service stores one versioned document in its `lantern_documents` table. A write names the version it read, so a stale or overlapping revision cannot overwrite a newer one: it reloads and that request fails with a retryable error. Pass and Pay also check for a newer version before each API request. The document column is `json`, not `jsonb`, because `jsonb` reorders object keys and Pass relies on key order for Wallet registrations. Nothing expires or reseeds the records, and the reset endpoints answer `409` while storage is durable. With `NODE_ENV=production` App refuses to start without `DATABASE_URL`.

`deploy.sh` reads `APP_DATABASE_URL` or `PAY_DATABASE_URL` like the passcodes (environment or `LANTERN_SECRETS_FILE`; otherwise the stored secret is kept), references it as `DATABASE_URL`, sets `PASS_MOCK=off` for Pay so its checkout accepts only codes Lantern Pass verifies, and succeeds only when `/healthz` reports durable storage. `LANTERN_NO_DATABASE=1` is only for sources that predate durable storage.

The first time Pay starts against an empty database it seeds the fictional ledger from `story/data` once and adds any partners missing from it. An in-memory Pay release cannot export its ledger, so before cutting over, capture its government summary, allowances, feed and `export.csv`, and cut over only when they equal that seed (no activity since its last start). Otherwise stop and decide what to keep before deploying.

### Daily database start

The subscription's cost automation stops PostgreSQL around 07:05 UTC. `database-start.bicep` adds a Consumption Logic App, `lantern-database-daily-start`, at **07:15 UTC daily** in the Lantern resource group. This leaves the subscription-wide shutdown automation and its principal unchanged. There is still an outage between shutdown and startup completing; this schedule is recovery, not continuous availability.

The workflow has its own system-assigned identity. Its custom role grants only server `read` and `start/action`, assigned only to `pg-lantern-9bd21`; it cannot stop, modify or delete the server, or read database records. It starts only a `Stopped` server, waits through `Stopping`/`Starting`, and is a no-op when already `Ready`. It polls for at most 30 minutes and fails explicitly if readiness is not reached. HTTP failures remain failed runs; start requests are not blindly retried.

Deploy separately from application releases, in incremental mode. Deployment performs an initial readiness check immediately (no change to an already-ready server), then follows the fixed UTC schedule:

```sh
az deployment group create --subscription "$AZURE_SUBSCRIPTION_ID" \
  --resource-group rg-lantern-hackathon --name lantern-database-daily-start \
  --mode Incremental --template-file infra/database-start.bicep
```

Inspect the Logic App's trigger and run history in Azure. Verify the database state and a read-only dispatch program view as well as `/healthz`: the health endpoints alone did not detect the Dec 4 database stop. To pause this schedule, disable this Logic App; do not edit the subscription cost-control job. No application deployment, database credential, firewall change or saved-record migration is required.

Always inspect the trigger's `nextExecutionTime` after deployment or a manual run. A [future daily start time needs at least 24 hours' lead time](https://learn.microsoft.com/azure/connectors/connectors-native-recurrence#add-the-recurrence-trigger), or Logic Apps can skip the first day. This workflow deliberately omits `startTime` and specifies the hour, minute and UTC zone instead, so a release less than a day before 07:15 does not defer recovery by an extra day.

## Lossless Pass rollout

A file-based `lantern-pass` release (before PostgreSQL) keeps issued passes, PINs, claims and Apple Wallet registrations in `/srv/pass/.data/pass.json` and `wallet-registrations.json` on its single running replica. A new revision starts empty and reseeds, so a plain image update loses every holder's pass. Sessions, sign-in codes and install transfers live in memory and are always lost: holders sign in again.

`infra/pass-lossless.sh` moves the exact files to a new revision. Set `LANTERN_PRIVATE_DIR` to a private folder **outside** the repository; it prints only hashes and counts.

The same steps move Pass to PostgreSQL. With `PASS_DATABASE_URL` set (environment or `LANTERN_SECRETS_FILE`), `stage` stores `pass-database-url`, checks that the database has never been written and gives the candidate `DATABASE_URL`. The candidate imports the restored file pair once and never writes files again. `verify` also requires `"storage":"postgres"` and that the database document equals the snapshot exactly and has not been written since the import; `promote` repeats that check before switching traffic and after the drain. These checks run `infra/pass-db-check.mts` from your machine, so it needs network access to the server (a temporary firewall rule for your address). After promotion, writes go only to PostgreSQL: rolling back to the file-based incumbent would lose them. With PostgreSQL, resident sessions survive restarts too; sign-in codes and install transfers stay in memory. Later Pass releases no longer need the file snapshot, but `deploy.sh` still refuses `pass` and does not handle Pass's Multiple revision mode, so a database-only Pass rollout remains follow-up work.

1. `(umask 022; LANTERN_BUILD_ONLY=1 LANTERN_REF=<sha> ./infra/deploy.sh pass)` builds the image. Archive extraction respects the caller's umask; a restrictive `077` makes source files unreadable to the image's non-root runtime. Keep snapshot operations private; the rollout script sets `umask 077` itself. Set `LANTERN_SECRETS_FILE` (or `DESK_PASSCODE`) for the `stage` step. For a release that still uses one-click simulated desk sign-in, set `LANTERN_NO_DESK_PASSCODE=1` instead: `stage` then neither stores nor references a desk passcode. `stage` always stores and references the access gate secrets.
2. `prepare` switches to Multiple revision mode with 100% pinned to the serving revision (no restart).
3. `snapshot` copies both files, checking the replica's hashes before and after and against the copy.
4. `arm` stores them as two Lantern-only Container Apps secrets and confirms the stored values.
5. `stage IMAGE` creates a candidate at 0% traffic. Its start-up wrapper restores each file only if absent, refuses to start on a hash mismatch, and then runs the normal server. With `NODE_ENV=production` and `PASS_URL`, Pass answers **421** to any host but the main one (only `GET /healthz` and `/api/wallet/availability` are exempt), so the candidate's own revision address cannot take writes.
6. `verify` checks candidate and incumbent hashes against the snapshot, health, `apple:true`, the main host (behind the access gate, its redirect to the app), and the 421 guard.
7. Pause every writer: residents, desk, cashiers and Pay top-ups (Pay calls Pass to resolve, verify PINs, log activity and refresh Wallet passes) and Wallet adds or removes. If the incumbent changed since the snapshot, run `snapshot`, `arm`, `restage`, `verify` inside the pause.
Container Apps throttles `exec` (HTTP 429), so each in-container read can take 20–90 s; plan on a pause of about 10 minutes.
8. `LANTERN_PAUSE_CONFIRMED=yes ... promote` re-checks both hashes, switches traffic, drains 45 s and checks both again. It never overwrites or rolls back automatically: any mismatch stops for an operator decision.
9. `release` once the promotion is confirmed good. Until then every older revision stays active and answers on its own address, and revisions built before the passcodes (or before the main-host guard) accept desk sign-in without one. `release` deactivates all but the promoted revision, which ends the option to roll back. Never reactivate or route traffic to a revision from before the passcodes, on any of the three apps.
10. `disarm` afterwards, so an unexpected replica restart fails closed instead of silently restoring an older snapshot.

## Configuration and local development

`PORT`, `APP_URL`, `PASS_URL`, `PAY_URL` are set on all three apps, plus the passcodes and access gate above. `SERVICE_SECRET` references the same random ACA secret. The new OpenAI account disables key authentication: **no `AZURE_OPENAI_API_KEY` is configured**. Only `lantern-app` gets the identity with `Cognitive Services OpenAI User` scoped to this account, plus `AZURE_CLIENT_ID`, `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_DEPLOYMENT=lantern-chat`. Request a token for `https://cognitiveservices.azure.com/.default` with `DefaultAzureCredential`. The small model uses **Global Standard**: the Azure resource is Canadian, but global inference is not a Canadian-only processing guarantee.

Wallet signing material belongs **only on lantern-pass**, as Container Apps secret references or Key Vault references. The Wallet owner supplies the exact names and real values separately. Do not write private keys, pass certificates, passphrases, `.env` files or signed passes to source control, build context, CLI output or tickets. No signing material is required for basic web passes.

On macOS/Linux with Node 24 and npm, run `./scripts/run-all-local.sh` after all three services land. It installs and builds each package, starts the three processes on the ports above, and stops the group on Ctrl-C or a service exit. A root, git-ignored `.env` can hold optional AI settings. The runner generates an ephemeral shared secret if one was not supplied.

[The Bicep template](apps.bicep) is for **first provisioning only**, after creating the new registry, pull identity/grant, model account, `lantern-chat` deployment and [placeholder image](placeholder/Dockerfile). Running it again would replace live images and rotate the service secret. Use the deploy script for normal shipping. Do not modify the shared Container Apps environment or its other services.
