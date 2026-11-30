# Lantern Pass

Wildfire-assistance **hackathon prototype**. All identities, entitlements, merchants and money are simulated. This is not a Government of Alberta service or a real Alberta.ca Account connection.

## Run

Node 24 is recommended (Node 20+ supported).

```sh
cd pass
npm ci
npm run build
npm start
```

Open `http://localhost:4002/signin`. Pick a fictional identity, choose a four-digit PIN and create a pass. In a separate browser, open `/desk`, enter the desk passcode (`DESK_PASSCODE`; printed at start-up for local runs), select a simulated role, then scan the QR or type the short code. The QR encodes only an opaque `LP1.` token. A claim and every scan appear in the holder's activity.

For development, run `npm run dev` and `npm run dev:web` in separate terminals. The Vite page uses port 4102 and proxies API calls to 4002.

```sh
npm test
npm run build
```

Tests cover all five role allowlists (including negative cross-role assertions), consent, PIN lockout, revocation, expiry, short codes, simultaneous duplicate claims, service authentication, resident ownership, guest restrictions, printed read-only access, persistence and simulated OIDC.

## Configuration

Set environment variables outside version control; never commit `.env` files, keys or certificates.

| Variable | Default / purpose |
|---|---|
| `PORT` | `4002` |
| `PASS_URL` | Public origin; locally `http://localhost:4002`. HTTPS enables secure session cookies. |
| `APP_URL` | `http://localhost:4001`, source for lodging status |
| `PAY_URL` | `http://localhost:4003`, authoritative allowance ledger |
| `SERVICE_SECRET` | Required for service-to-service and reset calls. Missing configuration fails closed. |
| `SEED_DIR` | `../story/data` relative to the service root |
| `DATA_FILE` | `.data/pass.json` under the service root |
| `DESK_PASSCODE` | Desk sign-in. Production refuses to start without at least 12 characters (unless `DEMO_AUTH_ENABLED=false`); local runs without it print a random one. |
| `DEMO_AUTH_ENABLED` | `true`; set `false` to disable simulated citizen and staff sign-in |
| `OIDC_REDIRECT_URIS` | Optional comma-separated exact allowlist; built-in callback is `/oidc/callback` |

Session cookies are HTTP-only, same-site and expire after 12 hours. Cross-origin browser writes are rejected. Resident sign-in is intentionally a public identity chooser. Desks share one passcode, with 30 wrong passcodes per address allowed per 15 minutes. Neither is **production authentication**. Never load real personal information.

With `NODE_ENV=production` and `PASS_URL` configured, requests must use that URL's exact `Host` header; other hosts receive HTTP 421 before any route or body parsing. `X-Forwarded-Host` cannot bypass this guard. Only `GET /healthz` and `GET /api/wallet/availability` allow alternate hosts, so a zero-traffic revision can be checked without exposing its write routes through its revision hostname.

The state file is atomically replaced with private permissions. It stores salted scrypt PIN hashes, opaque passes, lockout state, claims and activity, not clear-text PINs. Three failed attempts lock all PIN entry paths for that household for 10 minutes. Issuing a replacement pass revokes every previous code without clearing already-recorded claims.

Use **one process / one replica** for this JSON-backed hackathon service. A mounted durable volume is required to survive container replacement; without one, redeployment resets the demonstration. Sessions and OIDC codes are in memory. This is not a production distributed datastore.

## Pages and endpoints

The shared contract is in [`docs/contract.md`](../docs/contract.md).

- `/signin`: three story identities, or a minimal guest pass using a fictional first name.
- `/pass/:householdId`: owner-only support, category balances, total, a **one-time code** (QR and `XXXXX-XXXXX`) for desks and checkout, and activity. Polls every three seconds while visible and refreshes on return to the tab. The durable `LP1.` QR appears only on the printed copy.
- `/p/:code`: no household information until a correct PIN; creates a read-only session. Print view omits medication, activity and allowances; **keep the PIN separate from the paper pass**.
- `/desk` and `/scan`: simulated role sign-in, bundled `jsQR` camera reader (one-time `LT1.` or printed `LP1.` codes), manual fallback, a holder-PIN step for printed codes, and role-scoped claims. Camera pixels stay in the browser; no video/photo uploads.
- `/oidc/authorize`, `/oidc/token`, `/oidc/userinfo`: OIDC-shaped simulation with one-time short-lived authorization codes, not an actual identity provider.
- `GET /healthz`: service readiness.
- `POST /api/admin/reset`: re-read seeds and invalidate passes/sessions; service secret required.

Additional UI endpoints:

| Endpoint | Purpose |
|---|---|
| `GET /api/auth/identities` | Fictional demo identity choices |
| `POST /api/auth/demo {identity_id}` | Create the simulated resident session |
| `GET /api/auth/session` | Current resident or staff session |
| `POST /api/auth/logout` | End session |
| `POST /api/desk/login {role,passcode}` | Create a simulated staff session; verification rejects body-role spoofing |
| `POST /api/desk/verify {code,pin?}` | Use up a one-time code as this desk, or check a printed code with the holder's PIN (428 asks for it). Returns the role-scoped view and a `check_id` for 10 minutes |
| `POST /api/desk/upgrade {check_id}` | Reception marks the checked pass desk-verified without changing its code/PIN or issuing funds |
| `POST /api/desk/claim {check_id,item}` | Record this desk's support once, only for the pass this desk just checked |
| `GET /api/pass/:householdId` | Owner-only household, pass, printable QR SVG, ledger and lodging |
| `POST /api/pass/:householdId/use-code` | Owner or PIN-unlocked session; returns the next one-time code, its QR and a status handle |
| `GET /api/pass/:householdId/use-code/:handle` | Owner; whether that code is ready, used (and where), expired or replaced |
| `POST /api/internal/resolve {code,purpose,consumer?,pin?}` | Service secret. `redeem` uses up a one-time code as `consumer` or needs the PIN for a printed code; `lookup` does neither |
| `POST /api/printed/unlock {code,pin}` | PIN-protected read-only resident session |
| `GET /api/wallet/availability` | Independent Apple/Google enablement; no fake download buttons |

Ledger responses are never used to authorize spending. Pay does that. If Pay becomes unavailable after a successful read, the pass preserves the **last known balance**, its timestamp and a stale warning. On first connection failure, any seed amounts are visibly **illustrative examples**, not current funds. Lodging fallback is also labelled, never presented as a confirmed live match.

All five desks receive explicit allowlists, not a household object with fields removed. The pharmacy receives only verified-event status and consented patient-reported, unverified medication names. Tracing gets only the consented region-level check-in. Food never gets medication, funding or lodging data.

Apple/Google Wallet integration is owned by `src/wallet/`. Native save actions are hidden unless that router reports the corresponding platform as `true`; a failed availability check leaves the web/printed pass usable with a retry message. Wallet download authorization is household-scoped and separate from Apple's token-authenticated device-update endpoints.

When Apple availability is enabled, open `/signin` in iPhone Safari, select the simulated identity, open its pass, tap **Add to Apple Wallet**, then tap **Add** in Apple's preview. A signed download is not proof of installation: only the holder can confirm the pass was added on their phone. Funding and purchase updates use Pay's current ledger; native updates depend on Apple/device delivery, while the web pass refreshes independently.

### Scan from a computer to add on iPhone

On the signed-in owner's pass page, choose **Show installation QR** under **Add on your iPhone**. Scan that **installation QR** with iPhone Camera, open its link, enter the **pass PIN** on the phone, then confirm **Add** in Apple's pass preview. The phone does not repeat sign-in. The one-time checkout code and the printed `LP1.` code do not install Wallet.

Installation authorization lasts five minutes and is bound to the exact active pass. **One device claims it**, and only after the correct PIN: opening or previewing the link uses nothing, and a second device gets "already used". The claiming phone may retry the download until expiry. Expiry, revocation or pass replacement invalidates it. Only an owner browser session may create it; a service secret or printed read-only session cannot. Wrong PINs count toward the household's shared three-try lockout.

The installation URL carries a random bearer in its **fragment**, not the HTTP path/query. `/wallet/install` removes the fragment from browser history and exchanges it in a same-origin JSON POST for an HTTP-only, secure-on-HTTPS cookie scoped to `/api/wallet/install`. The cookie opens only the dedicated Apple download; it is not a resident session and cannot read household APIs or ordinary Apple/Google downloads. Server memory stores token hashes only; a process restart expires transfers without changing stored passes. Neither token nor pass/PIN data is logged. Failed/expired scans offer a new QR or the web pass.

| Endpoint | Access |
|---|---|
| `POST /api/wallet/install-transfers {household_id}` | Signed-in owner; returns installation URL, QR SVG and expiry |
| `POST /api/wallet/install/exchange {token,pin}` | Valid unexpired, unclaimed transfer plus the PIN (428 asks for it); omitting token retries this device's install cookie |
| `GET /api/wallet/install/apple.pkpass` | Valid install cookie; uses the existing real signed renderer and live ledger |

Deployments for this flow must preserve the existing Pass state file and Wallet registration file losslessly. Do not reconstruct households, reset/reissue passes, or replay Pay transactions as a migration. Browser sessions may require sign-in again; the existing checkout QR, PIN, claims and balances must remain unchanged.

## One-time codes and holder checks

The pass has three separate protections. Expiring a one-time code never cancels the household's pass, PIN, balances or claims.

| Protection | How it works |
|---|---|
| Authenticity | Codes are random and unguessable. Only Lantern Pass can say which household a code belongs to. |
| Holder check | The **PIN**. A printed, saved or Wallet code (`LP1.` or short code) opens nothing until the holder enters it. |
| Replay check (online) | The **one-time code** on the holder's phone: `LT1.` plus 10 characters, shown as `XXXXX-XXXXX`, valid for three minutes. Using it is atomic on the server. A retry from the same desk or store within 10 minutes returns the same result; anyone else gets "already used". The holder's screen shows the next code by itself. |

Where each code is checked:

- **Desks.** `/api/desk/verify` uses up the one-time code, or asks the holder for their PIN. Claims and the reception upgrade need the `check_id` it returns, from the same desk, within 10 minutes.
- **Pay.** Pay scans with `purpose: "redeem"` and `consumer: "pay:<store>"`, so a checkout code works at one store only. A printed code asks the customer for their PIN on the cashier's device. The purchase PIN at charge still applies, so printed and Wallet holders enter their PIN twice.
- **Program office lookup.** Uses `purpose: "lookup"`. It is read-only, never uses up a code and releases nothing.

What this does and does not guarantee:

- One-time use stops **replay** of a code someone saw or photographed. It cannot stop someone who uses a stolen code **first**; the PIN limits that for printed codes, and stores still ask for the PIN at purchase.
- Wallet passes and printed copies cannot rotate. Apple Wallet refreshes only when the device is online and accepts the update, so the Wallet barcode stays the durable `LP1.` code and always needs the PIN.
- Live codes, desk checks and install transfers are kept **in memory**. A restart ends them; the holder just shows the next code. `pass.json` is unchanged.
- Three wrong PINs from any path (desk, Pay, printed unlock, phone install) pause PIN entry for that household for 10 minutes. Anyone holding a copy of the pass number can trigger that pause; it protects the funds but can delay the real holder.

### When the network is down

Single use can only be enforced by an online check: a reader with no connection cannot know whether a code was already used elsewhere. So:

- There is **no offline redemption**. Pay and the desks refuse to release funds or record claims without reaching Lantern Pass.
- If the holder's phone cannot get a new code, it says so and shows the **pass number**. A connected desk or checkout can then check that number with the holder's PIN. Staff can still help in person, but nothing is released or recorded until a connected device checks the pass.
- A paper pass plus the PIN, or a Wallet pass, still identifies the holder when their phone has no data. It does not move money until a connected device checks it.

Deploy order: **Pay first, then Pass.** An older Pay talking to this Pass reads "PIN needed" as an unknown pass.

Pay's `PASS_MOCK` defaults to `auto`: if Lantern Pass is unreachable, Pay can fall back to its built-in demo households (demo code plus demo PIN). Set `PASS_MOCK=off` for any hosted demo so an outage refuses sales instead.

## Government of Alberta design

Uses the official React/web component packages and GoA Design System MCP guidance. Citizen pages follow the Public form/task-list pattern; the desk uses `GoabWorkspaceLayout`. An English/French switch covers the interface; seed/activity text retains its source language.

The stock `GoabMicrositeHeader` alpha text says it is a government service and has no supported text override. To avoid a false affiliation claim, this prototype uses an official `GoabBadge` in an honest alpha strip instead, plus the required persistent prototype banner. The header logo is supplied by the unmodified official component, not recreated.

Status notices use semantic text-only markup with GoA colors: the packaged callout icon was flagged by accessibility checks for an unnamed `role="img"`. No essential information depends on an icon or color.

## Deploy

From the repository root, after committing, use the work subscription explicitly:

```sh
AZURE_SUBSCRIPTION_ID="<approved work subscription>" ./infra/deploy.sh pass
```

The deployment script builds with the **service folder as Docker context**, overlaying `story/data/` and `ui-kit/`. The Dockerfile follows that layout. The deployed pass targets the wallet-compatible Container Apps environment selected by infrastructure.
