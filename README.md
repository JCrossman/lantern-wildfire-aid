# Lantern: say it once, carry it everywhere, spend it with dignity

Built for the **U of A Climate + Health Hackathon: Mutual Aid for Wildfire Evacuation** (Nov 28, 2026).

> **Prototype for a hackathon. Simulated data. Not a Government of Alberta service.** No real money, no real payments, no real settlement. Dollar amounts are illustrative. Merchants are fictional.

## What it is
Three parts, one story:
1. **Lantern** (`app/`): AI triage and matching of messy needs and offers from the channels people already use.
2. **Lantern Pass** (`pass/`): sign in once (simulated Alberta.ca Account), scan a QR, and a pass lands in Apple/Google Wallet showing what is allocated to you and where you can use it. Reception, lodging, pharmacy, funding and "I'm safe" desks each scan it and see only their slice.
3. **Lantern Pay** (`pay/`): a mobile web app for merchants. A cashier scans the pass, sees a government-funded grocery allowance, charges it (holder PIN), and the amount is deducted, visible to the government in real time, and added to the merchant's payable. Settlement is simulated.

## Repo map
`docs/PLAN.md` the plan and verified evidence · `docs/contract.md` shared contract · `docs/GOA-DESIGN.md` design system setup · `app/` · `pass/` · `pay/` · `story/` (scenario, data, deck, evidence) · `ui-kit/` · `infra/` (Azure, Canada Central).

## Honest limits
Problem evidence, what is verified and what is not, and the path to real use are in `docs/PLAN.md` and the evidence one-pager in `story/`. Funding, eligibility and amounts are program-policy decisions this project does not make.

## Run
Each service has its own README with `npm install && npm run dev`. Ports: app 4001, pass 4002, pay 4003.
