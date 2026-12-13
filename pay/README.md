# Lantern Pay (simulated)

> Prototype for a hackathon. Simulated data. Not a Government of Alberta service. No real money, payments or settlement. Dollar amounts are illustrative.

Lantern Pay is the allowance part of Lantern. A household evacuated from a wildfire gets small, category-limited allowances (groceries, pharmacy, fuel) on its Lantern pass. A cashier at a participating store scans the pass, sees only what they need, and charges the allowance. The program office watches spending live, adds funds, reviews flags and runs settlement. All stores (Northfield Market, Riverbend Pharmacy, Prairie Fuel) are fictional.

One Express service (port 4003) serves three things:

| Path | Who | What |
| --- | --- | --- |
| `/` | Cashier (mobile-first PWA) | Sign in, scan or type the pass code, see first name + "Verified evacuee (simulated)" + amount available, enter total, holder enters PIN, approved or calm decline, void within 10 minutes, payable to you (simulated), transactions |
| `/gov` | Program officer | Issued, redeemed, remaining, voided and the invariant check, live feed (no names, no baskets, last 3 characters of a pseudonymous pass ref), flags, add funds to a pass, allowances (revoke), settlement batches (approve, pay), pause store, CSV export |
| `/api/...` | Services | Ledger JSON API (see below) |

## Demo

1. Cashier: open `/`, pick **Northfield Market, Store #1**, type a first name, passcode **2468**.
2. Scan the resident's Lantern pass QR (camera, bundled jsQR decoder) or type its code. With the built-in Pass mock (`PASS_MOCK=on`), use `DEMO-0200`, PIN `1234`.
3. Enter **$43.18**, the holder enters the PIN: approved, **$156.82** left. A second charge of **$190.00** is declined: "Up to $156.82 is available." with what to say and what to do; the cashier can use the available amount and take the rest another way.
4. Program office: open `/gov` in another browser, any name, passcode **1357**. The sale and the decline appear on the live feed without a reload.
5. **Add funds to a pass**: type or scan the pass code, pick the category, enter an amount ($1 to $1,000) and a reason. The new balance shows on the gov page, on the cashier's open pass (within about 3 seconds) and on the resident's Lantern pass page (Pass polls every 3 seconds).

Passcodes and PINs are simulated and published on purpose. They are not security controls.

### Guided checkout from a dispatched letter

Step 3 starts the cashier's camera so the household can hold up the QR in Apple Wallet, Google Wallet, Lantern Pass or a printed letter. Like a store till, checkout looks up **whichever valid Lantern pass** is scanned or typed. The letter's short code is filled in underneath as an editable demo shortcut for denied permission, no camera or difficult scanning; the cashier can replace it with any other pass code and **Check pass**. Camera tracks stop after a scan, when using the fallback or when leaving checkout, including a permission request that resolves after leaving. A cashier signed in at a different kind of store can leave the letter's checkout and scan any pass there.

The guided client still sends the letter's code as `expected_code` with `POST /api/merchant/scan`, but it never restricts the scan. Pay resolves the scanned Wallet LP1 or short code through Pass and shows that pass's own first name, category balance and PIN check. When the letter's code can be resolved, the response adds `journey_match: true | false` (compared by household identity; no identifiers are returned); a malformed or unavailable letter code simply omits it. Unknown, revoked, expired and wrong-category passes are declined as before, with no redemption recorded. For another household's pass the cashier sees "A different household from the letter", and the letter's return is not offered after that sale because its update would not include it; **Next customer** keeps the letter's code ready to check.

After approval of the letter's own pass, the return action leads to the government program when its browser bookmark is present, or to the same household's balances for a separately delivered letter (`return_view=resident`). The return origin is still server-configured; no household PIN, letter token or program credential is sent to Pay. The active store and cashier remain visible, receipts include both, and **Print or save receipt** prints only the current receipt. Transactions show their recorded cashier. Checkout steps focus their heading below the sticky header; native GoA store selection stays within the phone width after resizing.

Funded reception and pharmacy desks hand the same pass and category to checkout (`return_view=desk`), then return to the configured Pass `/desk` with that code and role. **Change the support to try** returns a letter journey to its support selector without restarting phone setup. Transactions reopen printable, store-scoped sale records with their original cashier; they do not invent a historical balance. On a phone the rows stack so receipts, cashiers and actions remain visible. A session-only interruption marker contains no pass or PIN and directs a reloaded checkout to Transactions before retrying; a lost payment response is never presented as proof that nothing was charged.

## Ledger rules (no AI in the money path)

- Integer cents only. Records: `Allowance`, `Merchant`, `Redemption`, `SettlementBatch`, `Funding` (see `docs/contract.md`).
- Flow: authorize, verify PIN (with Pass), capture. Every write takes an idempotency key: a replay returns the first result, a different body under the same key is `409 idempotency_conflict`.
- Balance checks and updates are atomic: two simultaneous $120 charges against $200, exactly one succeeds.
- Per-transaction cap (default $150, `PER_TXN_CAP_CENTS`). The balance check runs before the cap check.
- Void within 10 minutes restores the balance.
- Decline reasons: `revoked`, `expired`, `paused_merchant`, `wrong_category`, `over_cap`, `pin_locked`, `bad_pin`, `unknown_pass`, `insufficient`.
- Flags (rules decide, a sentence only explains): the same pass at two stores within 10 minutes, or 3 declines.
- Adding funds: amount 100 to 100000 cents, idempotency key required, the same pass, category and amount within 60 seconds needs an explicit confirmation (`possible_duplicate`), every top-up is kept as an audit entry (officer, reason, time).
- Invariant, per allowance and in total: **issued = redeemed + remaining + voided**, where issued includes funds added and voided is balance cancelled by revoking an allowance (a voided sale returns to remaining). Asserted in tests, shown on `/gov` and in `/healthz`.

## API

Merchant (cookie `lp_merchant`): `GET /api/merchant/merchants`, `POST /api/merchant/login|logout`, `GET /api/merchant/me`, `POST /api/merchant/scan`, `GET /api/merchant/scan/:id`, `POST /api/merchant/charge`, `POST /api/merchant/void`, `GET /api/merchant/payable`, `GET /api/merchant/transactions`.

Government (cookie `lp_gov`, a merchant session gets 401): `POST /api/gov/login|logout`, `GET /api/gov/me|summary|allowances|flags|fundings|settlement|export.csv`, `GET /api/gov/feed` (SSE: `hello`, `redemption`, `change`, `flag`), `POST /api/gov/lookup`, `GET /api/gov/lookup/:id`, `POST /api/gov/fund`, `POST /api/gov/flags/:id/review`, `POST /api/gov/settlement/run`, `POST /api/gov/settlement/:batchId/approve|pay`, `POST /api/gov/merchants/:id/pause`, `POST /api/gov/allowances/:id/revoke`.

Service (header `x-lantern-service-secret`): `GET /api/ledger/households/:id/allowances` returns `{ allowances, recent }`; `POST /api/internal/dispatch/fund` and `POST /api/internal/dispatch/ledger` serve the dispatch portal (see [`docs/contract.md`](../docs/contract.md#dispatch-additive)); `POST /api/admin/reset` re-seeds an in-memory ledger and answers `409` while the ledger is durable. `GET /healthz` is public and reports `storage` (`durable`, `unavailable` or `memory`) and `invariant_ok`.

After a capture, void or top-up, Pay calls Pass `POST /api/internal/activity` and `POST /api/wallet/refresh`, best effort; a Pass outage never blocks a sale.

## Configuration

| Env var | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4003` | HTTP port |
| `SERVICE_SECRET` | none | Shared service-to-service secret (Container Apps secret, never committed). Without it the service endpoints are off. |
| `PASS_URL` | `http://localhost:4002` | Lantern Pass base URL |
| `PASS_MOCK` | `auto` | `on` = in-process Pass mock, `off` = real Pass only, `auto` = mock only when Pass is unreachable |
| `SEED_DIR` | `../story/data` | Seed JSON (`allowances`, `merchants`, `households`, `redemptions`); falls back to `seed-stub/` |
| `PER_TXN_CAP_CENTS` | `15000` | Per-transaction cap |
| `DATABASE_URL` | none | PostgreSQL connection string; required for a durable ledger. Deployment sets it with `PASS_MOCK=off`. |

Without `DATABASE_URL`, state is in memory and re-seeds on start and on `POST /api/admin/reset` (development and tests). With it, allowances, transactions, fundings, flags, settlement and merchant/officer sessions are kept as one versioned `json` document in the `lantern_documents` table. The first start against an empty database seeds the fictional ledger once; later starts load it and add only partners missing from it. A write that finds a newer version reloads and fails with a retryable `503` instead of overwriting, and API requests first reload any newer version. Nothing expires or reseeds the ledger. Run one replica.

## Develop and test

```sh
npm install            # installs ../ui-kit as a copied package (.npmrc install-links)
npm run dev            # API on 4003 + Vite
npm test               # Vitest: ledger rules, concurrency, idempotency, void window, caps, flags, invariant, role separation, funding
npm run build && npm run test:e2e   # Playwright phone smoke test (Pass mock): $43.18, $156.82 left, $190 declined, gov feed, add $50 live
APP_URL=http://127.0.0.1:4581 SEED_DIR=./seed-stub npm run test:e2e -- e2e/wallet-camera.spec.ts --workers=1
```

Run the smoke test against a deployment with `E2E_BASE_URL=https://... npm run test:e2e` only when the deployment uses the Pass mock, because it writes to the ledger.

The camera suite is local-only. It feeds an encoded Wallet-style LP1 QR through Chromium's native fake video input and the real jsQR decoder, and covers the same-household guard, denied/unavailable cameras and normal/late-permission cleanup. It does not prove scanning a physical phone or installing a Wallet pass.

Deploy: `infra/deploy.sh pay` from the repo root (Container Apps, minReplicas 1). This branch's script builds **and deploys**; it does not support `LANTERN_BUILD_ONLY`. Capture the durable-state baseline and resource configuration before invoking it, not after the build.
