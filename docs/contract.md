# Lantern contract (single source of truth for all sessions)

Every session builds against this file with mocks of its neighbours and swaps in the real service when it ships. **If you must change the contract, edit this file in a tiny commit, push, and say so in your report. Additive changes only.** Full spec and story: `docs/PLAN.md`.

## Services, ports, env vars
| Service | Folder | Local port | Owner | Public path (Azure Container Apps, Canada Central) |
|---|---|---|---|---|
| `lantern-app` (needs, offers, AI matching, board) | `app/` | 4001 | Session A | `https://lantern-app.<aca-domain>` |
| `lantern-pass` (sign-in stand-in, pass, wallet, desk) | `pass/` | 4002 | Sessions C, W | `https://lantern-pass.<aca-domain>` |
| `lantern-pay` (ledger, merchant PWA, gov dashboard) | `pay/` | 4003 | Session D | `https://lantern-pay.<aca-domain>` |

Env vars every service reads (none is committed; local dev uses `.env`, which is git-ignored; Azure uses Container Apps secrets):
`PORT`, `APP_URL`, `PASS_URL`, `PAY_URL` (base URLs of neighbours; default to the local ports above), `SERVICE_SECRET` (shared secret for service-to-service calls), `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT`, `SEED_DIR` (default `./story/data`), and the sign-in passcodes `COORDINATOR_PASSCODE` (app), `DESK_PASSCODE` (pass), `MERCHANT_PASSCODE` and `GOV_PASSCODE` (pay): required in production, no defaults. Failed sign-ins and AI intake are rate limited (429). The shared access gate in front of every service reads `LANTERN_ACCESS_TOKEN`, `LANTERN_GATE_KEY`, `LANTERN_GATE_HUB` and `LANTERN_GATE_ORIGINS` (see `infra/README.md`); without a token it is off, except in production, where a service refuses to start. Service-to-service calls carrying the service secret pass the gate.

Service-to-service auth: header `x-lantern-service-secret: <SERVICE_SECRET>`. Anything under `/api/internal/*` and `/api/ledger/*` requires it. Human-facing endpoints require the role session described below.

All services: Node 20+ (Node 24 is fine), TypeScript, `GET /healthz` → `200 {"ok":true,"service":"<name>"}`, `POST /api/admin/reset` (requires `x-lantern-service-secret`) re-seeds from `SEED_DIR`, JSON in/out, money is **integer cents only** (never floats), timestamps are ISO-8601 UTC, ids are opaque strings.

## Look and feel (all UIs)
Government of Alberta Design System, via the **GoA Design System MCP** (`npx -y @abgov/design-system-mcp`) and skills (`npx skills add GovAlta/ui-components --skill using-goa-design-system`, `content-design`, `component-search`). Fallback: `https://design.alberta.ca/llms.txt` and `/components/{slug}.md`. React + Vite + `@abgov/react-components`. **Public form** layout for citizen pages; **Workspace** layout for desk, merchant, gov and coordinator pages. WCAG 2.2 AA, mobile-first, grade-6 plain language. See `docs/GOA-DESIGN.md`.

**Every page shows a persistent banner:** "Prototype for a hackathon. Simulated data. Not a Government of Alberta service." Use the Microsite header alpha tag. Fictional merchants only (Northfield Market, Riverbend Pharmacy, Prairie Fuel). No real merchant marks. "(simulated)" on sign-in, ledger and settlement.

## Records
```ts
type Tier = "guest" | "signed_in" | "desk_verified";
type EntitlementService = "lodging"|"food"|"funding"|"pharmacy"|"pets"|"transport"|"safe_checkin"|"info"|"groceries";
type EntitlementStatus = "ready"|"in_progress"|"done"|"not_eligible";

interface Household {
  household_id: string; first_name: string; lang: "en"|"fr"|"pa"|"tl"|"ar"|"es";
  size: number; pets: number; accessibility: string[];   // e.g. "ground_floor","walker","oxygen"
  region_from: string; region_to: string | null;           // gazetteer ids, e.g. "jasper","edmonton"
  pass_tier: Tier;
  entitlements: { service: EntitlementService; status: EntitlementStatus; claimed_count: number; consented_to_roles: string[]; note?: string }[];
  medication_list: { name: string; source: "patient_reported"; verified: false }[];   // opt-in
  safe_checkin: { consented: boolean; audience: string[]; region: string | null };
  activity_log: { role: string; actor: string; what: string; at: string }[];
}

interface Allowance {
  allowance_id: string; household_id: string; category: "groceries"|"pharmacy"|"fuel";
  amount_cents: number; remaining_cents: number; valid_from: string; valid_to: string;
  voided_cents?: number; // Unspent funds cancelled on revocation; a voided sale instead restores remaining.
  issued_by: "Government of Alberta (simulated)"; status: "active"|"paused"|"revoked"|"expired";
}
interface Merchant { merchant_id: string; name: string; category: "groceries"|"pharmacy"|"fuel"; store: string; region: string; status: "active"|"paused"; lat?: number; lng?: number }
interface Redemption {
  redemption_id: string; allowance_id: string; merchant_id: string; cashier: string;
  amount_cents: number; requested_cents: number; idempotency_key: string;
  status: "authorized"|"captured"|"voided"|"declined"; decline_reason?: string;
  at: string; void_deadline?: string; receipt_no?: string; pass_ref: string;   // pass_ref = last 3 chars, pseudonymous
}
interface SettlementBatch { batch_id: string; merchant_id: string; redemption_ids: string[]; total_cents: number; status: "pending"|"approved"|"paid"; reference: string; created_at: string }
```
**Invariant (shown on `/gov`, asserted in tests):** `issued = redeemed + remaining + voided`, per allowance and in total.

## Pass codes and QR
* Code format: `LP1.<base64url opaque>`; for printed/manual fallback also a short 8-character code `XXXX-XXXX` that maps to the same pass.
* The QR encodes **only the code string**. It contains no personal data, no balance, no household id. It is revocable and every resolve is logged.
* Spending needs a 4-digit PIN chosen at pass issue (hashed in `lantern-pass`, lockout after 3 wrong tries for 10 minutes).

## API: `lantern-pass` (Session C, wallet pieces from Session W)
Citizen side
* `GET /signin` simulated **"Alberta.ca Account (simulated, not connected)"**; three demo identities from `story/data/identities.json`. OIDC-shaped: `GET /oidc/authorize`, `POST /oidc/token`, `GET /oidc/userinfo` (all fake, config-switchable).
* `GET /pass/:householdId` "Your pass" page (allocations, where to use them, live balance, QR, activity log). `GET /p/:code` public read-only landing from a scan of a printed pass (shows nothing sensitive; asks for PIN to unlock details).
* `POST /api/pass` issue a pass `{household_id, tier, pin}` → `{code, short_code, household_id}`.
* `POST /api/pass/:id/revoke`.
* `GET /api/wallet/apple/:householdId.pkpass`, `GET /api/wallet/google/:householdId` → save URL.
* `POST /api/wallet/refresh {household_id}` (service secret) → pushes a Wallet update (balance). Call it after funds are added and after a charge is captured. Wallet only asks the phone to refresh; the web pass is always current.
* `GET /api/wallet/availability` (public) → `{apple:boolean, google:boolean}`; show a native "Add to Wallet" button only when `true`. Download routes answer `503` while signing is not configured. Apple's PassKit web service lives at `/api/wallet/apple/v1/*` and must not sit behind the session guard. Env: `WALLET_*` (see `pass/src/wallet/README.md`); Google stays off unless `WALLET_GOOGLE_ENABLED=true`.
Desk side (`/desk`, simulated role login: `reception`, `food`, `funding`, `pharmacy`, `tracing`)
* `POST /api/desk/verify {code, role}` → role-scoped view (negative tests: no other role's fields).
* `POST /api/desk/claim {code, role, item}` double-claim blocked; scans go to `activity_log`.
Service-to-service (header `x-lantern-service-secret`)
* `POST /api/internal/resolve {code}` → `200 {household_id, tier, status:"active"|"revoked"|"expired", first_name, lang}` or `404`.
* `POST /api/internal/verify-pin {household_id, pin}` → `{ok:boolean, attempts_remaining:number, locked:boolean}`.
* `GET /api/internal/households/:id/summary` (also served to `lantern-app`) → role-agnostic minimum `{household_id, first_name, size, pets, accessibility, lodging:{status, host_first_name?}}`.
* `POST /api/internal/activity {household_id, role, actor, what}` append to the holder's activity log (Pay posts here after each capture/void).

### Pass browser sessions and live-balance metadata (additive)
* `POST /api/wallet/install-transfers {household_id}` requires an owner browser session (not service-secret-only or printed read-only access); returns `{install_url,qr_svg,expires_at}` for a separate Apple installation QR. Its opaque bearer is in `/wallet/install#<token>`, never an HTTP path/query, expires after five minutes and is bound to the exact active pass.
* The phone page exchanges the fragment using `POST /api/wallet/install/exchange {token}` for a short-lived, HTTP-only cookie scoped to `/api/wallet/install`, then opens `GET /api/wallet/install/apple.pkpass`. This delegates to the existing signed renderer with current ledger balances. Retries are allowed until expiry; revoke/reissue invalidates the transfer. It grants no household API, Google or ordinary native-download access. The permanent checkout/native QR remains unchanged `LP1.`.
* One-phone install codes (additive; supersedes the five-minute retry window above): the mint response also returns `handle`; codes last three minutes, minting ends the household's older codes, and the first phone to exchange claims the code (others get 410 `{status:"used"}`; the claiming phone keeps at least two minutes to retry). The owner may poll `GET /api/wallet/install-transfers/:handle` → `{status: waiting|opened|downloaded|expired|replaced|cancelled, expires_at}` and end an unclaimed code with `POST /api/wallet/install-transfers/:handle/cancel`. No phone PIN.
* `GET /api/auth/identities` → `{identities:[{identity_id,display_name,household_id}],simulated:true}`; `POST /api/auth/demo {identity_id}` creates the HTTP-only simulated resident session and returns `{household_id,redirect,simulated:true}`.
* `POST /api/desk/login {role,passcode}` (shared `DESK_PASSCODE`) creates the simulated staff session. `/api/desk/verify` and `/api/desk/claim` reject a body `role` different from that session's role.
* `POST /api/desk/upgrade {code,role:"reception"}` marks an active pass `desk_verified` after a simulated reception check. The code/PIN stay the same; it does not grant an entitlement or create funds.
* `GET /api/pass/:householdId` requires the household session (or service secret) and returns `{household,pass,qr_svg,ledger,lodging,read_only,simulated:true}`. `ledger` includes the existing `{allowances,recent}` plus `source:"live"|"stale"|"demo_fallback"` and `refreshed_at:string|null`. Stale means a last-known live snapshot, not a current balance; initial demo fallback amounts are explicitly illustrative. The resident page polls every three seconds while visible and on returning to the tab.
* `POST /api/printed/unlock {code,pin}` shares the household's PIN lockout and creates a read-only session. No public route returns household details before PIN verification.
* `POST /api/pass` requires household ownership or the reception role. A no-account guest can instead send `{tier:"guest",first_name,pin}` to create a new opaque household with food/information only. Only reception or an authenticated internal service may issue `desk_verified`.
* `GET /api/auth/session`, `POST /api/auth/logout`, `GET /api/wallet/availability` support browser session and independent native-platform state. Native downloads use household authorization; Apple device-update endpoints retain their own pass-token authentication.

### One-time codes and holder checks (additive; supersedes the install "retries" and desk `{code}` lines above)
* Expiring a one-time code never revokes the household's pass, PIN, balances or claims. `LP1.`/short codes stay valid for print and Wallet, but alone they release nothing.
* `POST /api/pass/:id/use-code` (owner or PIN-unlocked read-only session) → `201 {code:"XXXXX-XXXXX", value:"LT1.<10 Crockford chars>", handle, expires_at, lifetime_seconds:180, qr_svg}`. At most four are outstanding; issuing a fifth marks the oldest `replaced`. `GET /api/pass/:id/use-code/:handle` → `{status:"ready"|"used"|"expired"|"replaced", used_where?}` or `404`.
* `POST /api/internal/resolve {code, purpose?:"redeem"|"lookup", consumer?, pin?}` (default `redeem`). Success adds `credential:"one_time"|"static_pin"|"static"` and, for a one-time code, `replay:boolean`.
  * `lookup`: read-only, never uses a code, no PIN (`credential:"static"` or `"one_time"`).
  * `redeem` + `LT1.`: atomically used by `svc:<consumer>`. The same consumer gets the same answer for 10 minutes (`replay:true`); others get `409 {code_status:"used"}`. Also `404 {code_status:"unknown"}`, `410 {code_status:"expired"}`, `409 {code_status:"changed"}` (pass replaced/revoked).
  * `redeem` + static code: `428 {holder_check:"pin"}` without a PIN, `401 {attempts_remaining,locked:false}` wrong, `429 {locked:true}` locked (shared 3-try/10-minute lockout). An inactive pass returns its status without a PIN.
* Desk: `POST /api/desk/verify {code, role, pin?}` uses an `LT1.` code as this desk or needs the PIN (`428`/`401`/`429`) for a static code; it adds `{check_id, check_expires_at, credential}`. `POST /api/desk/claim {check_id, role, item}` and `POST /api/desk/upgrade {check_id, role}` accept only a `check_id` from the same desk session within 10 minutes (`410 {check:"expired"}` otherwise).
* Install transfer: `POST /api/wallet/install/exchange {token, pin}` is **single-claim**. Opening or previewing the link uses nothing; the first device with the right PIN claims it (`428` asks for the PIN), and another device gets `410 {status:"used"}`. The claiming device may retry the download until expiry.
* Install transfer update (additive; supersedes the PIN step in the line above): the phone sends only `{token}` and no longer gets `428`. The first phone to exchange claims the code; see "One-phone install codes" above for handle, status and cancel.
* Pay: `POST /api/merchant/scan {code, pin?}` resolves with `purpose:"redeem"`, `consumer:"pay:<merchant_id>"`. New decline reasons `holder_check` (ask the customer for their PIN, then rescan with `pin`), `code_used`, `code_expired`; `bad_pin` may include `attempts_remaining`. Government lookup uses `purpose:"lookup"`. The PIN at `charge` is unchanged.
* No offline redemption: a disconnected reader cannot enforce single use. Live codes, desk checks and install transfers are in memory and end on restart. Deploy Pay before Pass.

## API: `lantern-app` (Session A)
* `POST /api/intake {text, lang?, channel}` → parsed record (see "Parsed record") + `{understood_card, confidence, needs_human_review, safety_flag}`.
* `POST /api/ingest/seed` load the scenario posts; `GET /api/board` ranked next actions and counters; `POST /api/matches/:id/accept {side}`; `GET /api/households/:id/summary` (same shape as above, A is the source for `lodging`).
* Parsed record: `direction` need|offer|info; `aid_type` + `aid_types[]` from the dataset's 18 values; `urgency` immediate|short_term|ongoing_recovery; `region_from`, `region_to`; `quantity {people, pets}`; `accessibility[]` (an offer may carry `no_visit_needed` when deterministic rules find the help comes to the person, e.g. a prescription drop-off; it relaxes step-free access only for non-lodging, non-transport aid and is never set by AI); `time_window`; `channel`; `lang`; `safety_flag` none|health_critical|child|fraud_suspect|prompt_injection; `confidence` 0-1; `needs_human_review`; `summary_plain` (in the user's language); `pii_redacted`; `dedupe_cluster_id`.
* AI parses, translates, dedupes tie-breaks and explains. **Matching is deterministic and unit-tested.** Rule-based fallback parser when AI is down, with a visible banner.
* `POST /api/intake` creates a private, unconfirmed draft and also returns `id`, `intake_token`, `redacted_text`, and `parser_mode` (`azure|rules`). `POST /api/intake/:id/confirm {}` and `POST /api/intake/:id/correct {text,lang?,channel}` require `x-lantern-intake-token`. Corrections replace the redacted draft and require confirmation again. Drafts do not appear on the board. (Additive, guided intake:) `POST /api/intake` and `/correct` also return `reply {lines[], next_field}`; `/correct` accepts `latest` (the newest chat message). An unrelated first message (or `latest`) returns `200 {off_topic:true, kind:"off_topic"|"greeting", lang, reply}` and creates or changes no record. Confirm also returns `outcome {record_id, direction, confirmed, human_check, held, simulated:true, services[{service, aid_type, status: human_check|requested|suggested|awaiting_consent|confirmed|ready, match?{region, people, pets, step_free, first_name only once both sides agree}}]}`; `GET /api/intake/:id/outcome` (intake token, 404 until confirmed) returns the same. Outcomes are simulated and never mutate Pass or Pay.
* `POST /api/coordinator/login {passcode}` (shared `COORDINATOR_PASSCODE`) starts an explicitly **simulated**, same-site HttpOnly coordinator session. Board, seed ingestion, accept, decline, override, and manual-review endpoints require this cookie. This is a fictional-data demo, not real staff identity verification.
* Same-request walkthrough: outcomes additionally include owner-only `request {region_from, region_to, quantity, accessibility, time_window, human_reviewed, safety_flag, redacted_text}` and match `id`, `reason`, `demo`, `access {required[],offered[]}` (mobility/access essentials only), and `consent {need,offer}`. No owner token is included. `POST /api/matches/:id/request {}` requires the coordinator cookie and moves a suggestion to `awaiting_consent` with neither agreement assumed and no messages sent. `POST /api/intake/:id/matches/:matchId/agree {}` requires that intake's owner token and records only its own side; another match, another token or a suggestion not yet requested is refused. The separately labelled other-person simulation uses the existing coordinator `/accept` endpoint.
* `POST /api/records/:id/demo-counterpart {aid}` requires coordinator access and an explicitly requested ride/stay walkthrough example. It refuses held or unreviewed records and unsupported/oversize scenarios. Generated records carry `demo_for` and may match only that exact record; they never deduplicate with ordinary intake. Existing suitable matches are reused. This is a fictional example, not discovery of a real resource. The reception continuation is a prefilled handoff only: no actual registration, booking, Pass issuance or Pay funding.
* `POST /api/records/:id/review {note}` records a manual safety check; `POST /api/matches/:id/decline {}` releases a suggestion; `POST /api/matches/:id/override {reason}` requests assisted handoff but never bypasses hard constraints or both consents. No contact details are stored or disclosed.
* `GET /api/households/:id/summary` requires `x-lantern-service-secret`. Lodging is `done` only after both parties' consent is recorded; otherwise it is `in_progress` for a pending suggestion or `ready` when still unmatched. `host_first_name` is returned only for a confirmed match.
* Board counters are measured: `posts_received`, `unique_records`, `duplicates_collapsed`, `suggested_matches`, `confirmed_matches`, `unmatched_needs`, `needs_human_review`, and `channels`. Do not present suggestions as confirmed placements or force narrative target numbers.
* The 18 aid values are: `accommodation`, `transportation`, `accessible_transport`, `food_water`, `supplies_goods`, `financial_donation`, `in_kind_donation`, `volunteer_labour`, `animal_care`, `childcare`, `employment`, `information_navigation`, `emotional_social_support`, `medical_health`, `chronic_care_medication`, `mobility_disability_support`, `equipment_tools`, `other`.

## API: `lantern-pay` (Session D)
Merchant (mobile PWA at `/`, simulated merchant login `POST /api/merchant/login {merchant_id, cashier, passcode}` → session cookie)
* `POST /api/merchant/scan {code}` → `{redemption_context_id, first_name, verified:true, category, available_cents, tier}` **and nothing else** (no household id, no other allowances). Unknown/revoked/expired → calm decline object `{declined:true, reason, message}`.
* `POST /api/merchant/charge {redemption_context_id, total_cents, idempotency_key, pin}` → `{status:"captured", covered_cents, remaining_cents, pay_other_cents, receipt_no, void_deadline}` or `{status:"declined", reason, message, available_cents?}`.
* `POST /api/merchant/void {redemption_id}` within 10 minutes. `GET /api/merchant/payable`, `GET /api/merchant/transactions`.
Government (`/gov`, simulated "program officer" login)
* `GET /api/gov/summary` issued/redeemed/remaining/voided + invariant check; `GET /api/gov/feed` (SSE or polling) live redemptions; `GET /api/gov/flags`; `POST /api/gov/settlement/run` → batches; `POST /api/gov/settlement/:batchId/{approve|pay}`; `POST /api/gov/merchants/:id/pause`; `POST /api/gov/allowances/:id/revoke`; `GET /api/gov/export.csv`.
Service-to-service
* `GET /api/ledger/households/:id/allowances` (service secret) → `{allowances: Allowance[], recent: Redemption[]}` for the pass page.
* Pay calls `pass` `POST /api/internal/resolve`, `verify-pin`, `activity`, `wallet/refresh`.
Rules: authorize → PIN → capture; idempotency keys; atomic balance updates (two simultaneous $120 charges vs $200 → exactly one succeeds); per-transaction cap (default $150, config); velocity rule (same pass at two merchants within 10 min, or 3 declines) → review flag; decline reasons `revoked|expired|paused_merchant|wrong_category|over_cap|pin_locked|bad_pin|unknown_pass|insufficient`. **No AI in the money path.** AI only writes the calm decline message and the one-line flag explanations.

### Pay live balance and funding (additive)
* `GET /api/merchant/merchants` lists fictional stores for sign-in; `GET /api/merchant/me` returns the signed-in store and `cap_cents`. `GET /api/merchant/scan/:id` refreshes a scanned balance without another scan. A decline includes cashier guidance (`say`, `next`); an explicit split tender sends `use_available:true`. Capture returns `redemption_id` for voiding.
* `POST /api/gov/login {officer,passcode}` starts a simulated officer session, separate from merchant sessions. `POST /api/gov/lookup {code}` selects a pass and returns `lookup_id`; `GET /api/gov/lookup/:id` refreshes that officer's selected balances.
* `POST /api/gov/fund {lookup_id,category,amount_cents,idempotency_key,reason?}` accepts 100–100000 integer cents; it increases issued and remaining equally. A new funding returns `201` with `{status:"funded",replayed:false,funding,allowance,totals}`. An identical retry returns `200` with `replayed:true`; key reuse with a changed request returns `409`. A new key for the same pass, category and amount within 60 seconds requires `confirm_duplicate:true`.
* `GET /api/gov/fundings` lists the funding audit. `/api/gov/feed` returns JSON or an SSE stream (`hello`, `redemption`, `change`, `flag`). `POST /api/gov/merchants/:id/pause {paused:false}` resumes a store.
* After capture, void or funding, Pay notifies Pass via `/api/internal/activity` (role `merchant` or `government`) and `/api/wallet/refresh`, best effort. Resident balances still come from the ledger endpoint.

## Seed data (`story/data/`, Session B owns; every service reads from `SEED_DIR`)
`identities.json` (3 demo Alberta.ca identities incl. Priya for Marguerite's household), `households.json` (Household[]; Marguerite, Dale's host record, a few others), `allowances.json` (Allowance[]; Marguerite's household has **$200 groceries**, all amounts illustrative), `merchants.json` (Merchant[], fictional), `redemptions.json` (~40 seeded captured redemptions across merchants and hours so `/gov` is alive; the invariant holds), `posts.json` (41+ labelled messy posts, 5 channels, 4 languages, with ground-truth labels), `labels.json` (expected parse and clusters), `scenario.md` (story, personas, timeline). Until B ships, sessions create a minimal stub of the file they need and B's version replaces it (same shape).
Post and label shapes, field conventions and the reference matching rules are in `story/data/SCHEMA.md` (additive; verify with `node story/data/check-labels.mjs` and `node story/data/check-invariant.mjs`).

## Honesty rules (apply to every UI string and doc)
No real money, payment rail or settlement. $200 is illustrative. No claim that any grocer, pharmacy, Red Cross, Blue Cross or the Government of Alberta endorses or operates this. Only verified facts in evidence docs (see `docs/PLAN.md`, "NOT verified" list). Never write "Copilot" alone: "GitHub Copilot" or "GHCP".
