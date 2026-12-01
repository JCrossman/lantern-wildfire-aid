# Lantern: story, data and pitch

> **Help that finds you. One pass that carries it. Spend it with dignity.**
> A hackathon prototype for the U of A Climate + Health Hackathon: Mutual Aid for Wildfire Evacuation. All data is simulated; no real money moves. Not a Government of Alberta service and not endorsed by any government, grocer, pharmacy, the Canadian Red Cross or Alberta Blue Cross.

## Live demo

| App | Who it's for | Start here |
|---|---|---|
| **Lantern** (needs and offers) | Priya posts once; Dale's offer is matched; volunteers see the board | https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (board: `/board`) |
| **Lantern Pass** (pass and desks) | Priya signs in (simulated Alberta.ca Account) and gets the household pass; desks scan it | https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io/signin (desks: `/desk`) |
| **Lantern Pay** (merchant and government) | The Northfield Market cashier redeems the allowance; government sees it live | https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io (government: `/gov`) |

The QR on the last slide of the deck opens the Lantern app. Demo identities, PINs and the click-by-click script are in [data/scenario.md](data/scenario.md). Do not reset the shared demo during judging.

## What's in this folder

| File | What it is |
|---|---|
| [deck/index.html](deck/index.html) | The pitch: 12 slides plus a clickable Sources appendix (slide 13), 16:9, self-contained, with timed speaker notes. |
| [evidence.md](evidence.md) | Every claim with its source URL, split into **Verified**, **Partly verified** and **Not verified (never claimed)**; dataset counts and caveats; prototype numbers kept separate from facts. |
| [qa.md](qa.md) | Hard questions from judges, with honest answers. |
| [video-script.md](video-script.md) | The 2:47 pitch video: chat, phone-wallet pass, grocery till and government dashboard, plus labelled concepts for outreach, hotel check-in, Alberta Health medication access and zone-wide top-ups. Framing, setup and shot list. |
| [data/scenario.md](data/scenario.md) | The fictional personas, timeline and demo script. |
| [data/SCHEMA.md](data/SCHEMA.md) | Shapes of the seed files, posts and labels, plus the reference matching rules. |
| `data/*.json` | Synthetic seed data: identities, households, allowances, merchants, redemptions, 41 labelled posts and their ground truth. |
| `data/check-invariant.mjs`, `data/check-labels.mjs` | Checks: `node story/data/check-invariant.mjs && node story/data/check-labels.mjs` |

## Presenting

1. Open `story/deck/index.html` in Chrome, full screen (**F**).
2. Use **←/→**, Space or click to move between slides. **N** shows the speaker notes, and the header shows the slide number and the target time.
3. Keep three tabs ready behind the deck: the Lantern board, the Pass desk, and Pay with `/gov` side by side, each already signed in with its passcode (held privately by the demo host; none is in this repository). Open the App about a minute before presenting: it scales to zero when idle, so the first load can take more than 10 s, and idling resets its board to the seed (`docs/QA.md`).
4. In Pay, use the balance on screen: charge a small amount under both the balance and the $150 cap, then try an amount above the balance for the decline. Do not replay $43.18 and $190 on the shared pass, and never reset it.
5. If the network fails, narrate from the demo slides (5–7); slide 7 shows the sequence measured earlier today.
6. To rehearse charges or top-ups, use an isolated local stack with fresh data (`docs/QA.md`), never the hosted demo.

**Run sheet (5:15):** 0:00 hook · 0:10 the people · 0:25 verified problem · 1:05 help that finds you (Lantern) · 1:35 carry it (Pass) · 2:20 desks · 2:50 spend it (Pay) · 3:50 privacy, security and equity · 4:30 honest limits · 4:40 path and ask · rubric map on screen for questions.

## Rubric map (5 criteria × 5 points)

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
