# Lantern: say it once, carry it everywhere, spend it with dignity

Built for the **U of A Climate + Health Hackathon: Mutual Aid for Wildfire Evacuation** (Nov 28, 2026).

> **Prototype for a hackathon. Simulated data. Not a Government of Alberta service.** No real money, no real payments, no real settlement. Dollar amounts are illustrative. Merchants are fictional.

## What it is
Three parts, one story:
1. **Lantern** (`app/`): AI triage and matching of messy needs and offers, typed, pasted or transcribed in English or French screens (six languages understood). The test posts are fictional examples in the style of Facebook, Reddit, SMS, email and voice; there are no live channel integrations.
2. **Lantern Pass** (`pass/`): sign in once (simulated Alberta.ca Account), scan a QR, and get a web pass (Apple Wallet signing is configured and the funded pass file is verified; no phone install is confirmed yet) showing what is allocated to you and where you can use it. Reception, lodging, pharmacy, funding and "I'm safe" desks each scan it and see only their slice.
3. **Lantern Pay** (`pay/`): a mobile web app for merchants. A cashier scans the pass, sees a government-funded grocery allowance, charges it (holder PIN), and the amount is deducted, visible to the government in real time, and added to the merchant's payable. Settlement is simulated.

## Live demo (shared, simulated data)
Start with the [Lantern paths directory](https://lantern-paths.wittywater-928fe7f0.canadacentral.azurecontainerapps.io/) to choose any demo role.

| Part | Start here |
|---|---|
| Lantern (intake and matching) | https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (board: `/board`) |
| Lantern Pass (resident and desks) | https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io (`/signin`, `/desk`) |
| Lantern Pay (cashier and government view) | https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (government view: `/gov`) |

The pitch deck, run sheet, evidence one-pager, judges' Q&A and demo script are in [`story/`](story/README.md). Open `story/deck/index.html` in a browser. Do not reset the shared demo; for rehearsals that charge or top up, use an isolated local stack (see `docs/QA.md`).

Staff pages (`/board`, `/desk`, Pay cashier and `/gov`) need passcodes that the demo host holds; none is published. Local runs print their own. See [`infra/README.md`](infra/README.md).

The Lantern app's `/paths` page also brings the six demo entry points together when deployed. The existing `/` intake address remains unchanged. Links to Pass and Pay use the app's configured `PASS_URL` and `PAY_URL`; the page does not create a pass from an intake request. The public directory is a separate stateless build; see [`infra/README.md`](infra/README.md).

## Repo map
`docs/PLAN.md` the plan and verified evidence · `docs/contract.md` shared contract · `docs/GOA-DESIGN.md` design system setup · `app/` · `pass/` · `pay/` · `story/` (scenario, data, deck, evidence) · `ui-kit/` · `infra/` (Azure, Canada Central).

## Honest limits
Problem evidence, what is verified and what is not, and the path to real use are in `docs/PLAN.md` and the evidence one-pager in `story/`. Funding, eligibility and amounts are program-policy decisions this project does not make.

## Run
Each service has its own README with `npm install && npm run dev`. Ports: app 4001, pass 4002, pay 4003.
