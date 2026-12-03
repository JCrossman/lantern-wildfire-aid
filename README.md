# Lantern: government support, one household pass

Built for the **U of A Climate + Health Hackathon: Mutual Aid for Wildfire Evacuation** (Nov 28, 2026).

> **Prototype for a hackathon. Simulated data. Not a Government of Alberta service.** No real money, no real payments, no real settlement. Dollar amounts are illustrative. Merchants are fictional.

## What it is
Government identifies an affected area, reviews each household's needs and allowances, and proactively offers one pass. Residents use that pass with providers; government sees service use and spending. Accessible lodging is one example alongside food, transport, health support and pet care.

1. **Dispatch portal** (`app/`, route `/dispatch`): draw and edit an affected-area border, generate synthetic households, tailor support and review a response budget. Dispatch then issues each household a real Lantern Pass record and funds its support as Lantern Pay allowances. Government, EMS, Resident and Provider perspectives follow the same records.
2. **Lantern intake and matching** (`app/`, `/` and `/board`): complementary requests and offers, with English/French screens and human review for sensitive needs. No live channel feeds.
3. **Lantern Pass**: household passes, PINs, the service desk, guest passes and Apple/Google Wallet. A dispatched pass is an ordinary Lantern Pass record. Sign-in is simulated and not connected to Alberta.ca.
4. **Lantern Pay**: allowances, the cashier checkout and the government program ledger. Scanning a dispatched pass at checkout charges its allowance, lowers the household balance and records a payable. Settlement is simulated.

Lodging, food, transport, the health reserve (pharmacy) and pet support are all funded the same way: one allowance per household and service, each redeemable at its fictional partner. Medical flags stay in the portal's EMS view and never reach the pass QR, Lantern Pass, Lantern Pay or partners.

**Run dispatch locally.** Dispatch needs Lantern Pass and Lantern Pay running with the connected releases, which live on their own branches (see [Source branches](#source-branches)); [`app/README.md`](app/README.md#local-connected-dispatch) has the steps. `/about` is the explainer and `/paths` the story-first directory; the existing `/` intake route is preserved.

The map is fictional terrain, not an evacuation map. Its 15 households have fixed synthetic coordinates; point-in-polygon selection determines the roster and budget. Draw a border with clicks/taps, finish it, then drag corners or adjust them with arrow keys. Keyboard-friendly presets select the same coordinates. Border points count as inside; invalid or empty areas cannot be dispatched. Funding is illustrative CAD; a reserve is not a booking or medical clearance. EMS gets unverified coordination prompts, not clinical triage. The provider sees only its service balance. Service scan events are not continuous location tracking.

The pass QR is the household's Lantern Pass code: the same code opens the pass on a phone, adds it to Apple or Google Wallet, checks it at the Lantern Pass service desk and pays at a Lantern Pay checkout with the household PIN. It carries no names or medical details. A printed letter carries the same QR and PIN for assisted handoff. Every charge lowers the balance in Lantern Pay and appears in the Resident and Government views. Role switching is a demo perspective selector, **not access control**.

App, Pass and Pay each keep their state in their own PostgreSQL database: dispatch programs, households, passes, PINs, Wallet registrations, allowances and transactions survive closing the browser, restarting a service and deploying a new release. Nothing expires or reseeds them automatically. Dispatch is idempotent: a retried or partly failed dispatch is reported as incomplete, never as done, and retrying it issues and funds only what is missing, without duplicate passes, funding or charges.

Real area-to-resident lookup, approved identity, consented outreach, clinical handoff and provider payment are **envisioned, not connected**. The demo does not send messages, contact EMS or move money.

## Existing hosted companions (shared, simulated data)
Start with the [Lantern paths directory](https://lantern-paths.wittywater-928fe7f0.canadacentral.azurecontainerapps.io/) to choose any demo role.

| Part | Start here |
|---|---|
| Lantern (intake and matching) | https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (board: `/board`) |
| Lantern Pass (resident and desks) | https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io (`/signin`, `/desk`) |
| Lantern Pay (cashier and government view) | https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (government view: `/gov`) |

The 16-slide Innovation briefing and dispatch walkthrough script are in [`story/`](story/README.md), alongside historical evidence and Q&A. Open the offline `story/deck/index.html` in a browser, then use local `/dispatch` for the working flow. Do not reset or transact against shared services to rehearse.

Staff pages (`/board`, `/desk`, Pay cashier and `/gov`) need passcodes that the demo host holds; none is published. Local runs print their own. See [`infra/README.md`](infra/README.md).

The `/paths` page introduces dispatch first, then the six companion entry points. Links to Pass and Pay use the app's configured `PASS_URL` and `PAY_URL`; intake does not create a Pass account. The public directory is a separate stateless build; see [`infra/README.md`](infra/README.md).

## Source branches
Each hosted service is built from its own branch; none is merged to `main`.

| Service | Branch | Folder built |
|---|---|---|
| App (dispatch, intake, explainer) and Paths | `jcrossman-microsoft-lantern-dispatch-story-portal` (this branch) | `app/` |
| Lantern Pass | `jcrossman-microsoft-lantern-pass-gate` | `pass/` |
| Lantern Pay | `jcrossman-microsoft-lantern-pay-gate` | `pay/` |

The `pass/` and `pay/` folders on this branch follow `main` and do not have the dispatch issuance and funding endpoints. Use the Pass and Pay branches for those services.

## Repo map
`docs/PLAN.md` the plan and verified evidence · `docs/contract.md` shared contract · `docs/GOA-DESIGN.md` design system setup · `app/` · `pass/` · `pay/` · `story/` (scenario, data, deck, evidence) · `ui-kit/` · `infra/` (Azure, Canada Central).

## Honest limits
Problem evidence, what is verified and what is not, and the path to real use are in `docs/PLAN.md` and the evidence one-pager in `story/`. Funding, eligibility and amounts are program-policy decisions this project does not make.

## Run
Each service has its own README with `npm install && npm run dev`. Ports: app 4001, pass 4002, pay 4003.
