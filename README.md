# Lantern: government support, one household pass

Built for the **U of A Climate + Health Hackathon: Mutual Aid for Wildfire Evacuation** (Nov 28, 2026).

> **Prototype for a hackathon. Simulated data. Not a Government of Alberta service.** No real money, no real payments, no real settlement. Dollar amounts are illustrative. Merchants are fictional.

## What it is
Government identifies an affected area, reviews each household's needs and allowances, and proactively offers one pass. Residents use that pass with providers; government sees service use and spending. Accessible lodging is one example alongside food, transport, health support and pet care.

1. **Dispatch portal** (`app/`, route `/dispatch`): a working demo served by the Lantern app server. Draw and edit an affected-area border, generate synthetic households, tailor support, review a response budget and dispatch demo passes with scannable QR codes. A provider scans a pass with a phone camera (or types its code) and records service use. Government, EMS, Resident and Provider perspectives keep the story connected.
2. **Lantern intake and matching** (`app/`, `/` and `/board`): complementary requests and offers, with English/French screens and human review for sensitive needs. No live channel feeds.
3. **Lantern Pass** (`pass/`): a separate seeded household-pass and desk prototype, including existing wallet work. Sign-in is simulated and not connected to Alberta.ca.
4. **Lantern Pay** (`pay/`): a separate provider/merchant and program ledger prototype. A cashier uses the relevant allowance, the balance changes and a payable is recorded. Settlement is simulated.

**Start locally with dispatch.** Run `npm ci --prefix app`, start the app server with `npm run dev --prefix app` (port 4001), then run `npm run dev:ui --prefix app` in a second terminal and open the printed local Vite URL at `/dispatch` (or `/about` for the explainer). The dispatch loop needs the app server but no AI, Pass, Pay or Azure credentials. `/paths` is the story-first directory; the existing `/` intake route is preserved.

The map is fictional terrain, not an evacuation map. Its 15 households have fixed synthetic coordinates; point-in-polygon selection determines the roster and budget. Draw a border with clicks/taps, finish it, then drag corners or adjust them with arrow keys. Keyboard-friendly presets select the same coordinates. Border points count as inside; invalid or empty areas cannot be dispatched. Funding is illustrative CAD; a reserve is not a booking or medical clearance. EMS gets unverified coordination prompts, not clinical triage. The provider sees only its service balance. Service scan events are not continuous location tracking.

Dispatch programs, passes and service events are held in the app server's memory for up to 48 hours and reset when it restarts; the browser keeps only its program ID. Handoff QR codes open the same pass or the provider scanner on another phone, and every device reads and writes through the server. A pass QR carries only a random scan token, never names or medical details. Print provides an assisted pass option. Role switching is a demo perspective selector, **not access control**. Ending a program stops its passes on every device. Codes do not work in the separate Pass or Pay apps.

Real area-to-resident lookup, approved identity, consented outreach, clinical handoff, Pass/Pay integration and provider payment are **envisioned, not connected**. The demo does not send messages, contact EMS or move money.

## Existing hosted companions (shared, simulated data)
Start with the [Lantern paths directory](https://lantern-paths.wittywater-928fe7f0.canadacentral.azurecontainerapps.io/) to choose any demo role.

| Part | Start here |
|---|---|
| Lantern (intake and matching) | https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (board: `/board`) |
| Lantern Pass (resident and desks) | https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io (`/signin`, `/desk`) |
| Lantern Pay (cashier and government view) | https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (government view: `/gov`) |

The 16-slide Innovation briefing and dispatch walkthrough script are in [`story/`](story/README.md), alongside historical evidence and Q&A. Open the offline `story/deck/index.html` in a browser, then use local `/dispatch` for the working flow. Do not reset or transact against shared services to rehearse.

Staff pages (`/board`, `/desk`, Pay cashier and `/gov`) need passcodes that the demo host holds; none is published. Local runs print their own. See [`infra/README.md`](infra/README.md).

The updated `/paths` page introduces local dispatch first, then the six existing companion entry points. Links to Pass and Pay use the app's configured `PASS_URL` and `PAY_URL`; intake does not create a Pass account. The public directory is a separate stateless build; see [`infra/README.md`](infra/README.md). The new dispatch/story changes have not been deployed by this work.

## Repo map
`docs/PLAN.md` the plan and verified evidence · `docs/contract.md` shared contract · `docs/GOA-DESIGN.md` design system setup · `app/` · `pass/` · `pay/` · `story/` (scenario, data, deck, evidence) · `ui-kit/` · `infra/` (Azure, Canada Central).

## Honest limits
Problem evidence, what is verified and what is not, and the path to real use are in `docs/PLAN.md` and the evidence one-pager in `story/`. Funding, eligibility and amounts are program-policy decisions this project does not make.

## Run
Each service has its own README with `npm install && npm run dev`. Ports: app 4001, pass 4002, pay 4003.
