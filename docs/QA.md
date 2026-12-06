# Lantern acceptance checks

**Status, 12:49 Central, 28 November:** infrastructure is reachable; this is **not** demo acceptance. The three public `/healthz` endpoints returned 200 with `placeholder:true`. The Playwright gate rejected the merchant placeholder before running axe. No real purchase, funding, native Wallet installation or propagation time is claimed by this checkpoint.

| Scope | Evidence |
|---|---|
| Shared UI kit | Production bundle rendered in headless Chromium: citizen at 390×844, worker at 390×844 and 1280×844. No horizontal overflow or detected WCAG A/AA axe violations in those three views. Replaced the alpha component's fixed official-government-service claim and the example worker menu's inaccessible labels. This does not certify full WCAG compliance or the service owners' pages. |
| Credential hygiene | Gitleaks checked 32 reachable commits with zero findings. Exact-value scan checked 256 Git objects and 61 publishable worktree files for the running owner's token value and private Azure identifiers; no match. A separate disposable repository confirmed both uncommitted and historical synthetic canaries fail without printing values. Scan again on the final revision. |
| Apple Wallet | Access not approved. Dedicated identity has no grants and is not attached; no signing values were fetched. A web pass, a signed download, an accepted Wallet push request, and an observed update on an actual iPhone are four different outcomes. |

**12:52 update:** `lantern-app` served its real revision. Intake, coordinator login and the authenticated board rendered at the requested sizes. The ordinary 404 response passed. All three views had one serious `role-img-alt` finding in the GoA callout's decorative icon (`goa-callout` → `goa-icon` → `.goa-icon`); reported to Session A. Pass and Pay were still pending.

**12:55 update:** Pass public pages and safe errors passed 5/5. Signed-in mobile Pass rendered but its Pay-unavailable callout has the same decorative-icon finding; reported to Session C. A later history scan found 21 repeated matches in mocked Wallet tests. The Wallet owner confirmed they were hand-written synthetic APNs inputs, not device credentials, and replaced inline fixtures. Only the exact historical commit/rule/line fingerprints are baselined; current file contents and all other commits remain scanned.

**12:57 update:** real app revision `ra5f851050087-ee9a2a` passed all three read-only checks, including phone intake, coordinator login, the authenticated coordinator board and the ordinary 404 response. Previous callout findings cleared. The post-fix credentials gate passed across 66 reachable commits, 500 objects and 116 publishable files.

**13:03 update:** real Pass revision from `e5dba5a` cleared the fallback accessibility defect. All five Pass smoke checks passed, including signed-in Marguerite, mobile overflow, axe, and the ordinary/error access paths. A separate reception browser then decoded the resident's rendered QR from a camera video frame and verified the same pass. No code, PIN or camera frame was saved. Pay was not yet deployed, so these checks do not prove a purchase or top-up.

## Run the checks

From `e2e/`: `npm ci && npx playwright install chromium && npm run smoke`. Uses the three deployed URLs by default. Override `APP_URL`, `PASS_URL`, `PAY_URL` for an isolated local stack. The read-only smoke tests check actual service health, visible disclaimer, heading, language, phone overflow, JavaScript errors, axe results and ordinary error responses. Browser traces, screenshots and video are off so test artifacts do not record pass codes, PINs or cookies.

From the repository root, run `python3 scripts/check-secrets.py` with the release operator's repository credential available in the environment and `AZURE_SUBSCRIPTION_ID` / `AZURE_TENANT_ID` set to your subscription and tenant. It refuses to attest if an expected value or Gitleaks is unavailable. Do not copy values into commands committed to Git, capture them in reports, or upload secret material.

## Live acceptance target

Use independent resident and merchant phones and independent desk/officer browser sessions. Start at $200.00. Decode the same opaque pass at the desk and merchant. Capture $43.18, verify $156.82 with no reload and a government audit entry. Decline a subsequent $190.00 without changing the balance. Add $100.00 in government, verify all open web views show $256.82 without reloading, and verify an identical submission does not apply twice. Measure real update times against five seconds. Use only a coordinated, synthetic demo run, not real customer data or money.

## Guided camera checkout, 6 December

Pay source `1172349b6a25e4ebd3ffb9468f7731661804ad9b` is deployed as `lantern-pay--r1172349b6a25-40a758`. App, Pass and Paths resources, traffic and revisions were unchanged; Pay changed only its image and revision metadata. No database migration was needed.

- Local typecheck/build, 46 focused unit/API/persistence/journey checks, seven camera browser checks and the existing checkout smoke passed.
- At 1440 and 390 pixels, native Chromium fake video frames carrying `LP1.mock-aGhfbWFyZ3Vlcml0ZQ` were decoded by the real jsQR path. The actual local scan requests included the journey's expected short code and opened Marguerite's ready screen. No mocked scanner callback was used.
- A different household's Wallet QR returned `409 journey_pass_mismatch`; the journey's fallback then opened Tomas. Denied/unavailable camera fallback, unmount and late-permission stream cleanup passed.
- Read-only live checks at both widths showed camera-first instructions, the same read-only fallback and government return. Camera tracks ended on leaving. A denied-camera check showed the fallback. Browser routing blocked all non-GET/HEAD requests; no writes were attempted. Screenshots redact the pass code and use a blank camera feed.
- No live scan, charge, funding or new household was requested. One QA merchant sign-in occurred before promotion. Physical Wallet installation and scanning an actual phone were not observed.

The build invocation supplied `LANTERN_BUILD_ONLY=1`, but this Pay branch's older deployment script does not support that flag and promoted the image before the intended fresh baseline capture. This was reconciled rather than retried. Full durable-document fingerprints remained identical from the first post-promotion read through live verification, and PostgreSQL's authoritative last-write timestamps all precede the resource promotion at `2026-12-06T06:13:54.732736Z`:

| Document | Version | Last write (UTC) | SHA-256 of version, document and metadata |
|---|---|---|---|
| App | 239 | 2026-12-05T23:26:43.479Z | `14d9eac8a14f8f73e171186d4a04caeff861395d057cc36bc764847f66da0065` |
| Pass | 287 | 2026-12-06T04:55:47.840Z | `38a3d5c11dd1839e7b9f4aca04c06e57ccd2731cc44e8ac1ca35460d3518a2f2` |
| Pay | 161 | 2026-12-06T06:13:10.233Z | `93dfaf47d827e82768f5adcecbab31e913803d9b3dad658437f6c461b2f83409` |

Pass retained 128 households, 117 passes, 117 PIN records and two registered Wallet devices for one pass. Pay reported `storage: durable` and `invariant_ok: true`; all four service health endpoints were healthy.
