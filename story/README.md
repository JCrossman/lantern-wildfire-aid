# Lantern: dispatch support, carry one pass

> **Government selects the support. One household pass carries it. Providers record its use.**
> A hackathon prototype for the U of A Climate + Health Hackathon: Mutual Aid for Wildfire Evacuation. All data is simulated; no real money moves. Not a Government of Alberta service and not endorsed by any government, grocer, pharmacy, the Canadian Red Cross or Alberta Blue Cross.

## Start with the dispatch story

The 16-slide Innovation briefing follows government activation → tailored household support → proactive pass → provider service → program visibility. It uses the newer Azure Daylight briefing's visual system, official icons and presentation engine, not the retired 13-slide pitch. The supplied source briefing is preserved unchanged. The app's `/about` route explains the complete story; `/paths` puts dispatch first.

Open `/dispatch` (to run it locally, see [`app/README.md`](../app/README.md#local-connected-dispatch)). Draw and finish a border around Pine Crossing, or use its keyboard-accessible preset. Generate the synthetic households, then drag a corner to see coordinate-based selection change the roster and budget. Review needs and support, then dispatch: each household gets a Lantern Pass and its support is funded as Lantern Pay allowances. Open Resident and scan the letter's phone QR to open the same pass in Lantern Pass. In Provider, open the Lantern Pay checkout, scan the pass QR and charge a service with the household PIN. Back in Government, see the event and the lower balance. The EMS perspective separates verification prompts from funding. The printed letter carries the same QR and PIN for a no-phone handoff.

Dispatch, Lantern Pass and Lantern Pay share these records, and they survive restarts and new releases. Dispatch does not call Alberta.ca, real resident records, EMS, messaging or payment services. A service event is not continuous location tracking. Actual proactive outreach and provider settlement are envisioned integrations, not implemented services.

The updated [video script](video-script.md) is a recording-ready dispatch-first walkthrough; no new video recording is included. The previous cut's script is explicitly archived there.

## Existing hosted companions

| App | Who it's for | Start here |
|---|---|---|
| **Lantern** (needs and offers) | Priya posts once; Dale's offer is matched; volunteers see the board | https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (board: `/board`) |
| **Lantern Pass** (pass and desks) | Priya signs in (simulated Alberta.ca Account) and gets the household pass; desks scan it | https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io/signin (desks: `/desk`) |
| **Lantern Pay** (merchant and government) | The Northfield Market cashier redeems the allowance; government sees it live | https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (government: `/gov`) |

The current briefing starts at local `/dispatch`; it does not direct the audience to a hosted intake QR. Historical companion identities and scenarios are in [data/scenario.md](data/scenario.md). Do not reset or transact against the shared services to rehearse.

## What's in this folder

| File | What it is |
|---|---|
| [deck/index.html](deck/index.html) | The 16-slide Innovation walkthrough: self-contained, offline, 16:9, responsive, light/dark themes, chapter navigation and an animated service flow. No pitch, ask or limits sections. |
| [evidence.md](evidence.md) | Every claim with its source URL, split into **Verified**, **Partly verified** and **Not verified (never claimed)**; dataset counts and caveats; prototype numbers kept separate from facts. |
| [qa.md](qa.md) | Hard questions from judges, with honest answers. |
| [video-script.md](video-script.md) | Current dispatch-first recording script, with the previous 2:47 cut's script retained as an explicitly historical appendix. A revised video has not been rendered. |
| [data/scenario.md](data/scenario.md) | The fictional personas, timeline and demo script. |
| [data/SCHEMA.md](data/SCHEMA.md) | Shapes of the seed files, posts and labels, plus the reference matching rules. |
| `data/*.json` | Synthetic seed data: identities, households, allowances, merchants, redemptions, 41 labelled posts and their ground truth. |
| `data/check-invariant.mjs`, `data/check-labels.mjs` | Checks: `node story/data/check-invariant.mjs && node story/data/check-labels.mjs` |

## Presenting the revised story

Open the deck locally and use Previous/Next or arrow keys. **M** opens the slide menu, **F** toggles full screen, and Home/End reach the first/last slides. Named hashes such as `#affected-area` and `#provider-service` link to individual scenes. Phones reflow the slides, and print produces one slide per page. The theme button switches light/dark; the initial theme follows the viewer's system.

Keep `/dispatch` in another tab. Slides 4–7 cover boundary selection, tailored support, the budget and EMS prompts; slides 9–10 cover the household pass and assisted access; slides 12–14 cover service use, the ledger and task-specific visibility. The service-flow player has Play/Pause and Replay controls. The illustrated six-household, three-day plan is $6,245 CAD; Maya's default food allowance is $210, leaving $166.82 after a $43.18 event. Other selections produce different amounts: narrate the current on-screen values.

The final slide links to the local implementation and three official context sources. Context is not evidence of a connected government service or endorsement. Proactive notifications, Wallet delivery and settlement are labelled at their point of use rather than framed as a pitch or a limits section.

## Historical hosted-demo context

The notes below describe the retired pitch and its separately seeded companions, not the current deck or dispatch walkthrough. Their slide numbers and historical measurements do not apply to the revised briefing. See [evidence.md](evidence.md) and [data/scenario.md](data/scenario.md) for the original context. Do not rehearse mutations against shared services.

### Historical rubric map (5 criteria × 5 points)

| Criterion | How Lantern earns it | Where to see it |
|---|---|---|
| **Creativity and Innovation** | One household record carried three ways. AI turns a messy post into a structured record and shows "here's what I understood" (English and French screens; the fictional test set spans six languages and five channel styles). A pass that every desk scans, each seeing only its own slice. A closed-loop relief allowance: the cashier scans, the holder confirms with a PIN, the balance drops and government sees it live. | Slides 4–7; all three apps |
| **Feasibility and Practicality** | Three live services on Azure (Canada Central) with managed identities and no model keys; Apple Wallet signing through three scoped Key Vault references. The Alberta design system. The AI is never in the money path: a deterministic ledger whose invariant (issued = redeemed + remaining + voided) is checked in code, and a rules fallback when the model is down. Each piece has precedent: BC's ERA register-once tool, Alberta's 2016 preloaded debit cards, US D-SNAP retailer redemption, Wallet emergency passes. | Slides 4, 8, 10; [evidence.md](evidence.md) |
| **Problem-Solving and Relevance** | Built on the organisers' dataset. 41% of 208 records involve information and navigation; about half of the requests are people asking where they can help; chronic medication is the second most common need in household records; only 1 of 208 records mentions accessible transport (a sample limit, not proof of low need). The full loop runs: post → match → consent → pass → desk scan → spend → government view. | Slides 3, 5–7 |
| **Health Equity Impact** | The pass is never a prerequisite: printed and guest passes exist, and reception can assist. Hard accessibility constraints (no stairs, a walker) are matched as hard, not as nice-to-haves. Medication needs are flagged to a human, aiming for no missed doses; the AI gives no medical advice and the pharmacist decides. At the till the cashier sees a first name, "verified" and a balance, nothing else. Safe check-in goes only to the person the evacuee chose (Priya). Intake and the Pass are in English and French, and the test set includes Punjabi, Tagalog, Arabic, Spanish and French posts. Automated axe checks were run; no formal accessibility audit yet. | Slides 6, 8, 9 |
| **Pitch Presentation** | A human story first (Marguerite, Priya, Dale, Aisha; a fictional scenario), a live demo on hosted apps using the balances on screen, a government dashboard updating while the cashier charges, and an honest verified / not-claimed slide. | The deck; [qa.md](qa.md) |

## Measured on the hosted demo earlier today (prototype numbers, not program facts)

A historical sequence (13:23 Central, `docs/QA.md`). The shared balance has moved since; live, say what is on screen.

- An illustrative $200 grocery allowance; a $43.18 purchase leaves $156.82.
- A $190 charge is declined, nothing is debited, and "up to $156.82 available" is shown.
- A +$100 top-up gives $256.82 for groceries, plus $50 for pharmacy.
- The pass and government views update within about 3 seconds.
- **Wallet status, Dec 1:** both Apple and Google Wallet badges are live. The public availability endpoint reports `apple:true, google:true`. A user-approved browser check saved the fictional **[TEST ONLY]** pass to Google Wallet web; access remains limited to issuer users/test accounts pending publishing approval. Apple signing and its desktop installation QR are live; the funded Apple pass file was previously verified at $256.82 groceries and $50 pharmacy. Physical phone installation, Android QR handoff and live push receipt remain unverified. The unchanged video says "phone's built-in wallet" and labels its wallet card as an illustration, not a physical installation. See [evidence.md](evidence.md#5-prototype-numbers-not-facts-about-the-world).
- The reference test set is 41 posts → 23 unique records → 14 need-to-offer matches under our reference rules. The live board shows whatever the engine actually finds.

## Honesty rules we kept

- Every person, household, merchant and post is fictional. Northfield Market, Riverbend Pharmacy and Prairie Fuel do not exist.
- No organisers' dataset row, username or paraphrase is reproduced here. Our posts are new writing in its spirit.
- Sign-in, staff roles and settlement are simulated. The $200 is illustrative; we found no current Alberta grocery allowance and claim none.
- Built in one day with GitHub Copilot (GHCP) agents.
