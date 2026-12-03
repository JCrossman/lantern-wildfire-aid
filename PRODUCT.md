# Lantern

<!-- impeccable:product-schema 1 -->

## Platform
web

## Users and purpose
Government response staff identify an affected wildfire area and review household-specific support. Residents carry one pass to access that support. Partner providers scan it for their service; government sees service use and spending. EMS needs a separate, concise view of reported support needs, not a merchant's view.

## Capabilities and constraints
The dispatch demonstration uses a fictional map and deterministic synthetic households. Planning runs in the browser. Demo passes, provider QR scans and service events are held in the demo app server's memory, so a pass opened or scanned on another device stays in step; they reset when the server restarts. No resident lookup, outreach, EMS dispatch, payment or infrastructure integration is performed.

The existing intake/matching, Pass and Pay applications are separate prototypes. Accessible lodging is one support example alongside food, transport, pharmacy and other needs. Existing service contracts and wallet integrations must remain unchanged.

Real identity, area-to-resident matching, consented outreach, clinical handoff, provider agreements and settlement are future integrations requiring authorization and review. Program eligibility and amounts are not established by this prototype.

## Product principles
- Start with government-to-household support, not a lodging marketplace.
- Make synthetic data and illustrative rates recognizable without obscuring the task.
- Show service scan events, never imply continuous resident tracking.
- Keep sensitive needs out of partner views. Demo role switching is not authentication.
- A smartphone or a pass must not become a prerequisite for asking for help.

## Evidence on hand
The repository contains synthetic fixtures, deterministic matching and ledger tests, an HTML pitch deck, and references in `story/evidence.md`. Hosted-service observations in existing documents are historical, not evidence that the new dispatch demo is deployed.
