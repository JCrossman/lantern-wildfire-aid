# Lantern wallet module

Apple Wallet (`.pkpass`) and Google Wallet passes for a Lantern household, plus balance refresh. Prototype for a hackathon.
Simulated data. Not a Government of Alberta service.

**Status:** native signing is verified with throwaway test fixtures only (an OpenSSL-made CA and leaf certificate). That is
**not** a device install. A native pass counts as installed only when it is signed with the operator's real Lantern
credentials and has been added on a phone. Until then the **web pass** (same scannable QR) is the demo path and the native
"Add to Wallet" buttons stay hidden.

## Use it (Lantern Pass service)

```ts
import { createWalletRouter, refreshPass } from "./wallet/index.js";

app.use("/api/wallet", createWalletRouter({
  baseUrl: process.env.PASS_URL!,                    // public https origin of lantern-pass, no trailing slash
  getPassView,                                       // household -> { first_name, code, short_code, balances, entitlements } | null
  serviceSecret: process.env.SERVICE_SECRET,         // enables POST /refresh (header x-lantern-service-secret)
  authorize: (req, householdId) => sessionOwns(req, householdId),   // household session; download routes only
  webPassUrl: (householdId) => `${PASS_URL}/pass`,   // optional "Live balances" link on the back (https, no personal data)
  stateFile: "/tmp/lantern-wallet-state.json",       // optional; keeps Apple device registrations across restarts
}));
```

| Route (under the mount) | Who | Result |
|---|---|---|
| `GET /availability` | public | `{apple, google}`: show a native button only when `true` |
| `GET /apple/:householdId.pkpass` | household session (`authorize`) | signed `.pkpass`, or 503 `apple_wallet_unavailable` |
| `GET /google/:householdId[?redirect=1]` | household session (`authorize`) | `{save_url}` (or 302), or 503 `google_wallet_unavailable` |
| `POST /refresh` `{household_id}` | service secret | `{apple:{devices,pushed}, google}`; 404 if no `serviceSecret` |
| `GET /assets/logo.png` | public | the pass picture (no personal data) |
| `/apple/v1/...` | Apple Wallet only, `Authorization: ApplePass <token>` | PassKit web service. **Do not put it behind the session guard.** |

`refreshPass(householdId)` (and `router.refreshPass`) never throws. Call it after Pay captures a charge **and** after funds are
added, so the pass shows the new balance. Balances always come from `getPassView` (Pay's ledger through Pass); this module has
no ledger of its own. Apple is sent a push (`apns-priority: 10`, Apple's "deliver immediately"; priority 5 lets Apple group, delay or
drop it) that asks the iPhone to refresh the pass. Delivery is still up to Apple and the device, so do not promise it is instant.
Google is updated through the Wallet Objects API. The web link on the pass is always current.

Each refresh logs one line of counts and fixed codes, e.g. `Lantern Wallet refresh: {"devices":2,"apns":{"sent":2},"google":"skipped"}`,
and each Wallet call logs `Lantern Wallet PassKit: <method> <devices|passes|log> <status>`. A `GET passes 200` after a refresh means a
device fetched the new pass. No id, serial, token or body is ever logged.

If `getPassView` **throws** (the live ledger is not available), the download routes and Apple's pass fetch answer `503 balance_unavailable`
with `Retry-After: 30`. Wallet keeps the pass it already has, and nothing is built from stale funds. Returning `null` means no such pass (404).

`router.availability()` also returns fixed `problems` reason codes (for example `certificate_missing`), never values.

## Configuration (all `WALLET_*`, Lantern's own)

| Variable | Purpose |
|---|---|
| `WALLET_APPLE_PASS_TYPE_ID`, `WALLET_APPLE_TEAM_ID` | The Pass Type ID and Team ID the certificate is issued for (operator-provided; must match the certificate subject) |
| `WALLET_APPLE_PASS_CERT`, `WALLET_APPLE_PASS_KEY` (`_PASSPHRASE` optional), `WALLET_APPLE_WWDR_CERT` | PEM (or base64 of the PEM). Store as container secrets, never in the repo |
| `WALLET_TOKEN_KEY` | Lantern-only random 32 bytes, base64url (`openssl rand -base64 32 \| tr '+/' '-_' \| tr -d '='`). Required when `NODE_ENV=production`; never reuse another product's |
| `WALLET_GOOGLE_ENABLED=true`, `WALLET_GOOGLE_ISSUER_ID`, `WALLET_GOOGLE_SERVICE_ACCOUNT` | Google Wallet. **Off by default.** An issuer still in demo mode lets only listed test users save the pass |

Apple is offered only when the certificate, key and WWDR all validate (chain, expiry, subject matches the Pass Type ID and Team
ID) and `baseUrl` is https. Anything else turns that platform off with a reason code and the app keeps running. The pass
content, serials, Google class (`<issuer>.lantern_pass_v1`) and tokens are Lantern's own.

Deployment needs: the three Apple secrets as container secrets (Key Vault references or direct), the env above, `NODE_ENV=production`,
`minReplicas: 1` (Apple device registrations are held in memory, plus `stateFile` if set), and a public https URL.

## What is on the pass

- `generic` pass titled **Lantern Pass**. QR holds **only the `LP1.` code** (no name, balance or address); the printed short code is under it.
- Front: first name, **groceries allowance remaining** (for example `$200.00`), the first ready services. Back: where to use each service
  (fictional merchants), balances, the live balances link, the privacy note and the prototype disclaimer.
- No official Alberta wordmark: a neutral lantern glyph drawn in code. Apple NFC is not possible: QR only.

## Live demo: how a judge adds the pass

1. **Default (always works): web pass.** Sign in on the simulated Alberta.ca portal, open the Lantern Pass page; the QR on screen is
   the same code the vendor scans. Nothing to install.
2. **Apple Wallet (only when `GET /api/wallet/availability` says `apple: true`).** On the iPhone, open the pass page in Safari, tap
   **Add to Apple Wallet**, then **Add**. On a Mac, the downloaded `lantern-pass.pkpass` opens in Wallet / Pass Viewer.
   The button appears only for the signed-in holder of that household; a signed-out or other-household request gets 403.
   A guest or unfunded household shows the status "Ready" instead of a dollar balance; funded households show the groceries balance.
3. **Google Wallet (only when `google: true`).** Open the page on an Android phone and tap **Add to Google Wallet**. While the issuer is in
   demo mode only listed test users can save it.
4. A charge or a funding top-up calls `refreshPass`; Wallet updates the balance when the phone next syncs. The live balances link on the
   back is always current.

## What is verified, and what is not

- **Verified over HTTP on the deployed service (a synthetic guest household, no money writes):** `apple: true`; owner download returns
  `200`, `application/vnd.apple.pkpass`, `attachment; filename="lantern-pass.pkpass"`, `no-store`; signed-out and cross-household
  requests return `403`; the CMS detached signature verifies over `manifest.json`; the leaf and WWDR certificates are embedded, the leaf
  chains to the WWDR certificate, is not expired, and its pass type id and team id match `pass.json`; the QR carries only an `LP1.` code;
  the PassKit web service registers, lists, serves (`304` when unchanged) and unregisters a device and rejects bad tokens with `401`;
  deployed logs contain no key, certificate, token or `LP1.` code.
- **Funded holder pass, read-only on the same revision:** the front shows the groceries balance and the back shows the pharmacy
  balance, both matching Pay's current ledger; the QR is the active `LP1.` code only; the signature and manifest are valid.
- **Hosted refresh trace (20:18 UTC, read-only):** after a real grocery purchase, Pass's state shows the pass's update tag moved at
  20:13:35 (Pay's refresh callback ran) and 2 devices are registered for that pass; from the deployed container, APNs production
  accepted the Lantern certificate, topic and priority 10 (a fake all-zero token got `400 BadDeviceToken`; no real device was pushed).
  The deployed revision (image `687b488`) still sends priority 5 and logs nothing, so whether those devices fetched the update is **not known**.
- **Not verified:** push-driven refresh reaching a real device is not confirmed (Apple only requests a refresh; delivery is not
  instant). Google Wallet is off. Mocked or HTTP checks are not a phone install.

## Security notes

- Logs carry fixed reason codes and counts only (see above); no code, name, id, token or key is ever printed.
- Signing material is read only from `WALLET_*` env, validated, and never written to disk or the repo. `.gitignore` excludes `*.pem`, `*.p12`, `*.key`, `*.pkpass` and `.env`.
- Download routes are guarded by `deps.authorize` (fail closed); `/refresh` needs the service secret (constant-time compare); Apple web-service calls need a per-pass HMAC token.

## Tests

`npx vitest run src/wallet` (needs the `openssl` CLI for throwaway fixtures; tests skip without it). Dependencies: `express`, `pkijs`, `asn1js`.
