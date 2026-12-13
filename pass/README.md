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

Open `http://localhost:4002/signin`. Pick a fictional identity, choose a four-digit PIN and create a pass. In a separate browser, open `/desk`, select a simulated role, then scan the QR or type the short code. The QR encodes only an opaque `LP1.` token. A claim and every scan appear in the holder's activity.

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
| `DATABASE_URL` | Optional locally, used in deployment: PostgreSQL connection string. When set, PostgreSQL is the only source of truth (see below). |
| `DEMO_AUTH_ENABLED` | `true`; set `false` to disable simulated citizen and staff sign-in |
| `OIDC_REDIRECT_URIS` | Optional comma-separated exact allowlist; built-in callback is `/oidc/callback` |

Session cookies are HTTP-only, same-site and expire after 12 hours. Cross-origin browser writes are rejected. Simulated sign-in is intentionally a public role/identity chooser, **not production authentication**. Never load real personal information.

With `NODE_ENV=production` and `PASS_URL` configured, requests must use that URL's exact `Host` header; other hosts receive HTTP 421 before any route or body parsing. `X-Forwarded-Host` cannot bypass this guard. Only `GET /healthz` and `GET /api/wallet/availability` allow alternate hosts, so a zero-traffic revision can be checked without exposing its write routes through its revision hostname.

Saved state, in the file or in PostgreSQL, stores salted scrypt PIN hashes, opaque passes, lockout state, claims and activity, not clear-text PINs. Three failed attempts lock all PIN entry paths for that household for 10 minutes. Issuing a replacement pass revokes every previous code without clearing already-recorded claims.

Without `DATABASE_URL` the state file is atomically replaced with private permissions; a container replacement without a mounted volume loses it. With `DATABASE_URL`, households, passes, PINs, claims, Wallet registrations and resident sessions are kept as one versioned `json` document in the `lantern_documents` table (`json`, not `jsonb`, so Wallet registration order is preserved). On first start against an empty database, an existing `DATA_FILE` and Wallet registrations file are imported once; files are never written again. A write that finds a newer version reloads and fails with a retryable `503` instead of overwriting, and API requests first reload any newer version. Nothing expires or reseeds passes, and `GET /healthz` reports `storage`. Sign-in codes, OIDC codes and Wallet install transfers stay in memory. Use **one process / one replica**.

## Pages and endpoints

The shared contract is in [`docs/contract.md`](../docs/contract.md).

- `/signin`: three story identities, or a minimal guest pass using a fictional first name.
- `/pass/:householdId`: owner-only support, category balances, total, opaque QR and activity. Polls every three seconds while visible and refreshes on return to the tab.
- `/p/:code`: no household information until a correct PIN; creates a read-only session. Print view omits medication, activity and allowances; **keep the PIN separate from the paper pass**.
- `/desk` and `/scan`: simulated role sign-in, bundled `jsQR` camera reader, manual fallback and role-scoped claims. Camera pixels stay in the browser; no video/photo uploads.
- Funded dispatch lodging/pharmacy support offers a matching Lantern Pay checkout instead of an impossible desk claim. The handoff contains only the opaque short code, category and return marker, never a household PIN or private letter. Checkout returns the same code and role to `/desk`; rechecking shows current support.
- A desk check is explicitly separate from a provider payment. The desk does not receive a Pay receipt or amount and does not infer the result from a return link; testers confirm it using the provider receipt or household activity. Rechecking does not repeat a charge.
- `/oidc/authorize`, `/oidc/token`, `/oidc/userinfo`: OIDC-shaped simulation with one-time short-lived authorization codes, not an actual identity provider.
- `GET /healthz`: service readiness.
- `POST /api/admin/reset`: re-read seeds and invalidate passes/sessions; service secret required. Answers `409` while PostgreSQL storage is in use.
- `/claim`: opens a dispatched household's pass from its letter. The one-time link secret is in the URL fragment; the page posts it to `POST /api/claim {secret}`, which starts the household session and is then removed from the address bar.

Additional UI endpoints:

| Endpoint | Purpose |
|---|---|
| `GET /api/auth/identities` | Fictional demo identity choices |
| `POST /api/auth/demo {identity_id}` | Create the simulated resident session |
| `GET /api/auth/session` | Current resident or staff session |
| `POST /api/auth/logout` | End session |
| `POST /api/desk/login {role}` | Create a simulated staff session; verification rejects body-role spoofing |
| `POST /api/desk/upgrade {code,role:"reception"}` | Mark the existing pass desk-verified without changing its code/PIN or issuing funds |
| `GET /api/pass/:householdId` | Owner-only household, pass, QR SVG, ledger and lodging |
| `POST /api/printed/unlock {code,pin}` | PIN-protected read-only resident session |
| `GET /api/wallet/availability` | Independent Apple/Google enablement; no fake download buttons |

Ledger responses are never used to authorize spending. Pay does that. If Pay becomes unavailable after a successful read, the pass preserves the **last known balance**, its timestamp and a stale warning. On first connection failure, any seed amounts are visibly **illustrative examples**, not current funds. Lodging fallback is also labelled, never presented as a confirmed live match.

All five desks receive explicit allowlists, not a household object with fields removed. The pharmacy receives only verified-event status and consented patient-reported, unverified medication names. Tracing gets only the consented region-level check-in. Food never gets medication, funding or lodging data.

Apple/Google Wallet integration is owned by `src/wallet/`. Native save actions are hidden unless that router reports the corresponding platform as `true`; a failed availability check leaves the web/printed pass usable with a retry message. Wallet download authorization is household-scoped and separate from Apple's token-authenticated device-update endpoints.

On iPhone, the official **Add to Apple Wallet** badge downloads the signed pass directly; tap **Add** in Apple's preview. A signed download is not proof of installation: only the holder can confirm the pass was added on their phone. Funding and purchase updates use Pay's current ledger; native updates depend on Apple/device delivery, while the web pass refreshes independently.

The native front shows the **category-restricted total remaining** and every applicable category balance, not just groceries. Apple uses one primary total, at most four secondary/auxiliary fields and, for five/six categories, separate header slots; the holder's name sits beside the Lantern icon. Google uses the same balances in an explicit two-row class template. Legacy passes retain the web pass's Groceries/Pharmacy/Fuel categories, including Fuel **$0** when the current ledger has no fuel allowance. Dispatched passes show their program's categories; expired/paused/revoked or spent support contributes zero. A service marked **Ready** is not money and never adds to the total. Downloads require a current successful Pay ledger response: unavailable, stale and illustrative fallback amounts are not signed as current funds.

Already-saved Apple passes retain their pass type, household serial, authentication token and LP1 barcode. A restart makes the new layout available on the device's next update check without rewriting registrations. Delivery timing is device-dependent; if an old layout remains, open the same household's web pass and select **Add to Apple Wallet** again to update the same pass, rather than issuing another household pass. Google save/refresh updates the existing class template and stable object ID before returning a save link; a rejected update returns an explicit unavailable response. Neither platform is evidence of a physical installation or successful background sync merely because signing or the save redirect succeeded.

### Scan from a computer to add on iPhone

On a computer, the signed-in owner selects the same **Add to Apple Wallet** badge. A dialog shows a **one-phone code** (an HTTPS link in a QR) with four steps: open the iPhone Camera, point at the code, tap the link, tap **Add**. The phone does not find the site, choose a household, sign in or enter the PIN. The **Desk and checkout QR** stays an opaque `LP1.` code for staff scanners; it never installs Wallet.

The code lasts three minutes, is bound to the exact active pass and can be claimed by **one phone only**. Opening or previewing the link claims nothing; the phone page claims it with a POST. The claiming phone may retry for at least two more minutes; any other phone sees "already used". The dialog shows live status (waiting, opened on your iPhone, sent), replaces an unclaimed expired code by itself, and cancels an unclaimed code when closed. Showing a new code ends older codes for that household. Expiry, revocation or pass replacement ends every code. Only an owner browser session may create, watch or cancel a code; a service secret or printed read-only session cannot.

The installation URL carries a random bearer in its **fragment**, not the HTTP path/query, so link previews and server logs never receive it. `/wallet/install` removes the fragment from browser history and exchanges it in a same-origin JSON POST for an HTTP-only, secure-on-HTTPS cookie scoped to `/api/wallet/install`. The cookie holds a separate random claim secret, opens only the dedicated Apple download and is not a resident session: it cannot read household APIs or ordinary Apple/Google downloads. Server memory stores hashes only; a process restart expires codes without changing stored passes. Neither tokens nor pass/PIN data are logged.

Security trade-off: anyone who scans the holder's screen first, within three minutes, could add the pass to their own Wallet. The holder sees "Opened on your iPhone" when that happens and can close the pass; the desk QR on the same screen already identifies the pass, and spending still needs the PIN at checkout.

| Endpoint | Access |
|---|---|
| `POST /api/wallet/install-transfers {household_id}` | Signed-in owner; returns `{install_url, handle, expires_at, qr_svg}` and ends older codes |
| `GET /api/wallet/install-transfers/:handle` | Same owner; `{status: waiting \| opened \| downloaded \| expired \| replaced \| cancelled, expires_at}` |
| `POST /api/wallet/install-transfers/:handle/cancel` | Same owner; ends an unclaimed code. A phone that already claimed it keeps its window; close the pass to stop it |
| `POST /api/wallet/install/exchange {token}` | First phone claims; another phone gets 410 `{status:"used"}`; omitting token retries this phone's claim |
| `GET /api/wallet/install/apple.pkpass` | This phone's claim cookie for an Apple code; uses the existing real signed renderer and live ledger |
| `GET /api/wallet/install/google` | This phone's claim cookie for a Google code; 302 to Google's save page with the existing signed save link |

### Google Wallet

When the wallet router reports Google as available, the official **Add to Google Wallet** badge sits next to Apple's at the same height. On Android it opens the existing signed save link directly (`/api/wallet/google/:household?redirect=1`). On a computer it opens the same one-phone dialog for an Android phone: the mint body adds `platform: "google"` and the QR is `/wallet/install?wallet=google#<token>`. The phone claims the code exactly as above and is redirected to Google's save page. The same code rules apply: three minutes, one phone, live status, new code ends older codes of either Wallet. An Apple code opens only the Apple download, and a Google code opens only the Google save link. The token never reaches Google. iPhones see only the Apple badge; Android phones see only the Google badge. With Google off, no Google badge or code is shown (only the footer's trademark credit) and the Apple flow is unchanged.

Google Wallet needs `WALLET_GOOGLE_ENABLED=true`, a numeric `WALLET_GOOGLE_ISSUER_ID`, `WALLET_GOOGLE_SERVICE_ACCOUNT` (JSON or base64 JSON, stored as a secret) and an HTTPS `PASS_URL`. Until the issuer is approved for publishing, Google lets only the issuer's users and test accounts save the pass, and labels it as a test. Saving is not proof of installation: only the holder can confirm the pass is on their phone.

The badges in `src/web/wallet-badges/` are Apple's and Google's official artwork, used unmodified under their brand guidelines; see `NOTICE.md` there. Pages carry the trademark credit lines.

Deployments for this flow must preserve the existing Pass state file and Wallet registration file losslessly. Do not reconstruct households, reset/reissue passes, or replay Pay transactions as a migration. Browser sessions may require sign-in again; the existing checkout QR, PIN, claims and balances must remain unchanged.

## Emergency dispatch

The dispatch portal (`lantern-app`) creates real households here through two service-secret endpoints described in [`docs/contract.md`](../docs/contract.md#dispatch-additive). Each dispatched household gets an ordinary pass: the same QR, short code, PIN lockout, desk checks, Wallet options and printed access as any other. Dispatch sends no medical details; only non-medical accessibility needs reach Pass. A dispatched pass is valid for 30 days.

The full holder can continue from the web pass to that same household's checkout choices without finding the original browser tab. `GET /api/pass/:householdId/letter` looks up the existing letter through App's service-secret-protected `GET /api/internal/dispatch/households/:id/letter`, validates the returned household and token, and returns a fixed-origin App link with a short-lived gate grant. It creates no pass, funding or ledger entry. PIN-only read-only sessions and other households cannot obtain the letter. An unavailable or mismatched response gives a retryable error, never a different demo household. The private letter remains the source of the PIN; partners receive only the pass QR and category-relevant checkout details.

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
