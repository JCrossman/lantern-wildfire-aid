# Lantern dispatch and matching demo

Simulated wildfire mutual aid. Not a Government of Alberta service. No real bookings, medical advice or contact exchange.

## Local connected dispatch

Dispatch issues real Lantern Pass records and funds Lantern Pay allowances, so it needs all three services. The connected Pass and Pay releases are on their own branches; the `pass/` and `pay/` folders on this branch do not have the dispatch endpoints.

1. Check out both beside this worktree and install everything (Node 24, npm):

   ```sh
   git worktree add ../lantern-pass origin/jcrossman-microsoft-lantern-pass-gate
   git worktree add ../lantern-pay origin/jcrossman-microsoft-lantern-pay-gate
   for d in app ../lantern-pass/pass ../lantern-pay/pay; do (cd "$d" && npm ci && npm run build); done
   ```

2. Give all three the same `SERVICE_SECRET` (any random string) and `APP_URL=http://localhost:4001`, `PASS_URL=http://pass.localhost:4002`, `PAY_URL=http://pay.localhost:4003`. Use distinct loopback hostnames when testing the access gate: cookies do not isolate services by port. Include those origins in the local gate configuration. For records that survive restarts, create the PostgreSQL databases `lantern_app`, `lantern_pass` and `lantern_pay` and give each service its own `DATABASE_URL` (add `?sslmode=disable` for a local server). Without one, development keeps App and Pay records in memory and Pass in a local file.
3. Start `PORT=4002 npm start` in `../lantern-pass/pass`, `PORT=4003 PASS_MOCK=off npm start` in `../lantern-pay/pay` and `PORT=4001 npm start` in `app/`, then open `http://localhost:4001/dispatch` (or `/about` for the explainer). Pay's local cashier passcode is `2468`.

## Dispatch walkthrough

1. In Government, the initial preset immediately shows its selected households and budget. Choose **Draw boundary**, click/tap corners and **Finish boundary**, or use keyboard-accessible presets. Fixed fictional coordinates determine inclusion, including border points. **Review selected households** moves focus to the roster. Drag corners or focus one and use arrows (Shift for larger steps); Delete removes a corner. Edits refresh the roster and budget and cancel pending confirmation without changing issued passes. Empty, incomplete or self-crossing boundaries cannot dispatch support.
2. Review household support flags. Select a row to tailor its services; check which households to include. Choose 1–7 days and inspect the CAD budget assumptions.
3. Switch to EMS for concise, unverified equipment and assistance handoffs. This view does not dispatch EMS, diagnose or confirm resources.
4. Choose digital or assisted/print handoff, review and confirm. Each household gets a Lantern Pass and one Lantern Pay allowance per service: lodging, food, transport, health reserve (pharmacy) or pet support. A household counts as ready only when both are done. If Pass or Pay fails part-way, the dispatch says so, and **Retry incomplete households** finishes only what is missing, without a second pass, funding or charge. No message is sent.
5. Follow **Next: open the household pass**. The phone-first letter opens that household's actual Lantern Pass, with Apple and Google Wallet choices when configured and an immediate web fallback. The letter and PIN are private; the separately labelled QR is for partners. **View letter** in Program visibility remains an in-place dialog with previous/next household navigation.
6. Continue from Lantern Pass to the same household's checkout choices. Choose support, open the matching store, scan the pass QR (or use the filled-in fallback) and have the resident enter their PIN. A wrong PIN, an unknown code or a charge above the balance is refused. The receipt returns to this program's government outcome, or to the household's balances when starting from a separately delivered letter without government browser context.

Resident intake is a separate human-review workflow: **Your request** is a request status, not an issued or funded pass. The confirmation does not send the visitor to an unrelated seeded household.

The pass QR is the household's ordinary Lantern Pass code; it carries no names or medical details, and Pass, Pay and partners never receive the EMS notes. Event locations name fictional providers, not where a resident is now. Payables are simulated, not settled. **Start a new dispatch** keeps the previous one on record: its passes keep working. Role switching is not authentication. The entire dataset is synthetic.

The dispatch and explainer routes are currently English-only; existing English/French intake, directory and Pass behavior remains. Real resident data, outreach, identity, clinical and payment integrations remain future work.

Unit coverage is in `test/dispatch.test.ts` and `test/dispatch-api.test.ts` (against fake Pass and Pay services). Browser journeys in `e2e/tests/dispatch.spec.mjs` and `continuity.spec.mjs` run against the three local services: from `e2e/`, after `npm ci`, run `APP_URL=http://localhost:4001 PASS_URL=http://pass.localhost:4002 PAY_URL=http://pay.localhost:4003 DISPATCH_PREVIEW_URL=http://localhost:4001 MERCHANT_PASSCODE=2468 npx playwright test dispatch.spec.mjs continuity.spec.mjs`. With the gate enabled, also set `LANTERN_ACCESS_TOKEN` and `GATE_SITES` to the three local origins. To run the partial-failure test, set `DISPATCH_SERVICES` to a script that takes `start|stop app|pass|pay` and restarts those local services.

## Run

Node 20.19+ (24 recommended). From the repo root:

```sh
npm ci --prefix app
npm run build --prefix app
npm start --prefix app
```

Open `http://localhost:4001/` for the English/French conversational intake and `/board` for the simulated coordinator workspace. Resident intake is a message transcript with clearly labelled automated replies, starter options, a composer, relevant missing-fact questions, contextual quick replies and an editable confirmation. With Azure OpenAI on, the first line of each reply is a short warm acknowledgement written by the model from the redacted, extracted record; the questions, chips and every decision stay deterministic. Messages unrelated to wildfire help (coding, poems, trivia) get a kind redirect in the writer's language and create no record; vague distress ("help, we had to leave") is always in scope and gets a "what kind of help" question. After confirmation, **See what happens next** opens the coordinator focused on the same non-secret request reference, with the public simulated access code prefilled. `/your-pass` remains this tab's request status, not a funded pass. It does not create a Pass account or touch Pass/Pay state. It is not a general chatbot. Enter sends; Shift+Enter adds a line; errors preserve the draft. The coordinator workspace needs the shared `COORDINATOR_PASSCODE` (printed at start-up for local runs); it is not production identity verification. Only fictional data belongs here. The same Express server serves the UI and API.

The focused coordinator checks any safety flag and reviews the match's route, capacity and access constraints. If no ride/stay matches, an explicit **Add a fictional driver/host/household** action can create a small walkthrough counterpart (up to eight people/four pets), fenced to this one request and excluded from deduplication. It is visibly a generated example, not a found real-world resource. **Ask both people** reserves the suggestion with neither agreement assumed. The tester returns to their own request to agree, then separately enters the other person's labelled simulated role to record that agreement. First names remain hidden from the resident until both agree. A confirmed card gives a fictional handoff plan and a link back to release the match if plans change. Held messages remain held after review; other support requests can carry their details to a human-support handoff.

Arrival ends with a prefilled reception handoff for the same household, including people, pets, explicit access needs, requested time, child-related review flag, agreed counterpart and the original redacted request. The destination is a clearly fictional town-specific demo reception team, not a real address. It intentionally stops before eligibility, registration in a real service or government Pass issuance/funding: matching consent cannot authorize those operations. The handoff can be printed without a private pass code. Transport intake warns that volunteer matching is not emergency response and directs immediate danger or inability to leave safely to 911 or municipal assisted-evacuation instructions.

`npm test --prefix app` runs the privacy, parser, dedupe, matching, auth and consent tests. `npm run dev:ui --prefix app` starts Vite with an API proxy to port 4001; run `npm run dev --prefix app` alongside it.

Confirmed intake and the coordinator's candidate/review/table views share the full, non-secret request UUID. It is only a reference: reading an outcome still requires the separate owner token. Resident conversation and request-status views refresh every five seconds while visible and on return to the tab, showing the recorded household/provider consent and whose agreement remains. An interrupted refresh is labelled as last-known status. References and simulated agreement never issue a funded pass or book a stay.

The resident letter's support picker uses the same current Pay `available` values as its table. It updates the selected label without resetting selection or focus; unknown or failed balance reads disable checkout rather than presenting the initial allocation as available.

Coordinator human-check and unmatched-source rows offer **See translation / Hide translation** for non-English messages. The original redacted text remains visible, with its language and automatic RTL direction. An inline English draft is labelled **not verified**; opening it never checks the review box, records consent or writes a record. Exact seeded multilingual messages have local demo translations, keyed to their redacted source text rather than a household, name or neighbour's paraphrase. New recognized non-English messages use the existing configured Azure deployment and shared AI call limit, sending only the redacted displayed source. Missing configuration, unavailable AI or uncertain output is explicitly unavailable; no external browser translation service is used. Translations are kept only in the open component, not persisted.

## Configuration

Read from environment, never committed: `PORT` (4001), `PASS_URL`, `PAY_URL`, `SERVICE_SECRET`, `DATABASE_URL` (PostgreSQL for dispatch records; required in production), `SEED_DIR`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_DEPLOYMENT`, `AZURE_CLIENT_ID`, optional `AZURE_OPENAI_API_KEY`, `COORDINATOR_PASSCODE` (required in production, at least 12 characters), `INTAKE_LIMIT_PER_ADDRESS` (30 per 10 minutes), `AI_CALLS_PER_HOUR` (300; beyond it intake uses local rules). At 2,000 records the oldest unconfirmed draft is dropped to make room.

For the hosted fictional demo, the user-approved coordinator code is intentionally public: `lantern-demo`. It is displayed on `/board`, and the paths directory points there; configure the same value through the App's Container Apps secret, not a server-side default. It provides no confidentiality or real staff identity verification. Pass and Pay keep their own unchanged sign-in flows.

Azure uses `DefaultAzureCredential` with the user-assigned managed identity selected by `AZURE_CLIENT_ID`, including the Container Apps identity endpoint. API-key authentication is also supported for compatible development resources. Structured output is validated at runtime. Missing credentials, malformed output or a failed AI request switches to explicit local-rule mode. Seed loading always uses rules for a repeatable demonstration.

Deploy from the repository root with `AZURE_SUBSCRIPTION_ID` set to the authorized subscription:

```sh
./infra/deploy.sh app
```

The script assembles a service-directory container context with `story/data` and `ui-kit` staged inside it. Do not use the repository root as the Docker context. Azure uses Global Standard inference; a Canada Central resource is **not** a guarantee of Canada-only processing. Synthetic text only.

## Behavior and privacy

- Raw intake is redacted locally before any Azure call or storage. Contact numbers, email, common street-address formats, postal codes and likely surnames are masked. Conservative heuristics can over-redact and cannot guarantee removal of every international name or address. **This is not a production de-identification guarantee. Use synthetic text only.**
- Browser dictation is opt-in and may use the browser vendor's speech service before text reaches Lantern. The UI warns users not to dictate personal information. Typed input works without it.
- Six language codes are accepted. Azure restates text in the detected/supplied language. Local rules recognize some English, French, Spanish, Tagalog, Punjabi and Arabic cues, but preserve the redacted source text rather than claim reliable translation.
- Off-topic redirects are available in all six languages, including when Azure is unavailable. An unrelated first message creates no record or board entry; an unrelated follow-up leaves the existing draft unchanged and hides question chips until the person returns to their request. Vague distress and safety flags still follow the normal intake path.
- Drafts are private and cannot match until the holder confirms. A random intake token protects confirm/correct actions. Staff APIs require a same-site HttpOnly simulated-role cookie. Service summaries and reset require `x-lantern-service-secret`; missing configuration fails closed.
- Health/medication, children, suspected fraud and instruction attacks require manual review. Instruction attacks never reach Azure. Suspected fraud and instruction attacks stay held from matching even after review. Every match is deterministic: service, destination, transport origin, people/pet capacity, hard step-free and other access requirements, urgency, then age. A reviewed safety flag is retained on the record.
- Step-free access (walker, wheelchair, ground floor, ramp) is always required for lodging and transport, and for any in-person service. It is waived only when local rules find the offer comes to the person (`no_visit_needed`, e.g. prescription drop-off); AI output can never set that tag. Pet capacity applies to lodging, transport and animal care; people capacity applies to every service.
- Household follow-ups (same household, same direction, overlapping services) merge into one record by union: constraints are never loosened.
- One need may request multiple services. Offers reserve capacity per service; suggestions never exceed that service's people or pet capacity. Accepted reservations survive later urgent arrivals. Declining releases capacity.
- Both household and host consent must be recorded before a match is confirmed. After the coordinator asks both people, an intake holder can record only their own agreement with their owner token; the other person's separately labelled demo agreement still requires the simulated coordinator session. Existing coordinator consent controls remain available. An assisted-handoff override does **not** bypass consent or access constraints. No phone/address is stored, so the demo never reveals actual contact information.
- Exact normalized reposts and high-similarity text with equal structured constraints collapse across channels. Known distinct households/first names stay separate. Counters are measured, not hardcoded to the narrative target; suggestions and confirmed matches are separate.
- Intake and matching state is in-memory, single-replica and deliberately disposable on restart/reset; dispatch records are kept in PostgreSQL instead. No production persistence or real identity authentication. The browser uses per-tab sessionStorage for the redacted conversation and holder token, so page reloads retain them when storage is available. Starting a new conversation clears that state; server restarts still discard its record.

## Scenario evaluation

`npm run eval --prefix app` (add `--misses` for per-field errors) loads Story's 41 fictional posts with the rules parser (no AI) and compares against `story/data/labels.json`. Measured on this commit:

| Measure | Result | Labels |
|---|---|---|
| Unique records | 24 | 23 |
| Dedupe post pairs | precision 100%, recall 95.7% | |
| Fields (per post) | direction 100%, aid_type 95.1%, urgency 92.7%, regions 97.6%, people 97.6%, pets 100%, safety flag 100% | |
| Suggestions before manual checks | 6, all labelled | |
| Suggestions after simulated manual checks | 16: all 14 labelled pairs, 0 unexpected, 0 forbidden | 14 |

The one missed merge is p15, a neighbour's English paraphrase of p14 with additional location/contact details; it stays a separate record, so two labelled pairs are suggested twice. It is not used as the translation of Nadia's Arabic original. A coordinator would see and decline the repeat. `test/scenario.test.ts` fails if any forbidden or unlabelled pair appears.

## API additions

The shared endpoints are implemented as documented in `docs/contract.md`. The UI also uses:

- `GET /api/config`
- `POST /api/coordinator/login {passcode}` (30 wrong passcodes per address per 15 minutes)
- `POST /api/intake/:id/confirm` and `/correct` with `x-lantern-intake-token`; confirm also returns `outcome` (simulated pass services and their status; see `docs/contract.md`)
- `GET /api/intake/:id/outcome` with `x-lantern-intake-token`; 404 until confirmed
- `POST /api/intake/:id/matches/:matchId/agree` with the intake owner token; only this record's side, after **Ask both people**
- `POST /api/records/:id/demo-counterpart {aid}` (coordinator); explicit, request-fenced ride/stay example, blocked while human review is outstanding or the record is held
- `POST /api/matches/:id/request` (coordinator); moves a suggestion to awaiting agreement without recording consent or sending messages
- `GET /api/records/:id/translation` (coordinator, confirmed records only); English draft from the exact redacted source, `not_needed` for English, or explicit 503 unavailability; no record/review/consent writes
- `POST /api/records/:id/review {note}` (coordinator); notes are validated then discarded to avoid storing new personal data
- `POST /api/matches/:id/decline` and `/override {reason}` (coordinator)

`GET /api/households/:id/summary` exposes only the contract minimum and reports lodging `done` only after both consents. The pass demonstration uses its own fictional household identities; ordinary intake does not silently create a pass account.

The official GoA design MCP supplied the Public form and Workspace guidance and component APIs. UI uses the shipped GoA React/web components and assets, an alpha tag and persistent prototype banner. The microsite strip is rendered locally because the packaged component unconditionally claims this is a government service; that would be untrue for this prototype. Callouts use semantic HTML and GoA colours because the shipped callout's decorative shadow icon failed the `role-img-alt` accessibility check.
