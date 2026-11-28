# Lantern demo scenario: "Say it once"

> Fictional composite for a hackathon demo. People, households, hosts, merchants, phone numbers and amounts are invented. The evacuation is modelled on what happened in Jasper in July 2024 (see `story/evidence.md`), and the dates are moved to the hackathon weekend so the live dashboards look current. It is not a Government of Alberta service, and no grocer, pharmacy, Red Cross or Blue Cross is involved or endorses it. The $200 grocery allowance is illustrative: no real money moves.

## People

| Persona | Who | What they carry |
|---|---|---|
| **Marguerite**, 78 | Retired, lives alone in Jasper with her small dog Biscuit. Uses a walker and cannot manage stairs. Takes daily blood-pressure medication. | Left her pills on the counter. Hates repeating her story to strangers. |
| **Priya** | Marguerite's daughter. Picks her up and drives east on Highway 16. Holds the household's Alberta.ca account (simulated). | Phone at 20%, posting in four places, terrified about the pills. |
| **Dale** | Edmonton (west end). Ground-floor suite with its own entrance and a ramp, built for his late father's wheelchair. | Posted once, got 14 replies across group posts, texts and email, and can't tell who still needs the suite. |
| **Aisha** | Reception volunteer at the Edmonton reception centre. | Six browser tabs, a clipboard, a line out the door. Re-types the same story for every desk. |

Supporting cast (in `posts.json`): Louis (French, insulin), Amrit's family (Punjabi, Hinton), Nadia (Arabic, 8-month-old baby), Joy (Tagalog, needs a seat to Edmonton), Tomás (Spanish, two cats), Linda (dad on home oxygen), Wren (big dog, Edson), Bernice (power wheelchair: no van exists), and offers from Grace's hall, Bev's acreage, Kat's boarding, Kenji's minivan, Gord's prescription runs, Anne's concentrator, Sunrise Kitchen and Jo's supplies table. Also a deposit scam (Kyle) and a prompt-injection attempt (Max).

## Timeline (MST, fictional)

| When | Without Lantern | With Lantern |
|---|---|---|
| Fri 09:00 | Evacuation order for Jasper. The simulated grocery allowance programme is switched on for evacuated households. | Same. |
| Fri 15:00 | Priya collects Marguerite and Biscuit; they join the line on Highway 16 east. | Same. |
| Fri 19:05 | Priya posts in the Facebook group (p01), then cross-posts to Reddit (p02). | Priya tells Lantern once, typing (or pasting a transcript) in her own words. Lantern shows an "understood" card: 2 people, 1 dog, walker, no stairs, Edmonton, medication runs out tomorrow. She confirms. |
| Fri 20:00 | Dale posts his suite in three places (p05 to p07). | Dale lists the suite once. Lantern knows it is step-free and takes one pet. |
| Fri 20:40 | Priya texts the hotline (p03): explanation #2. | The board suggests Dale's suite and skips the earlier third-floor walk-up. Both sides' consent is recorded before the match is confirmed (the demo stores and shares no contact details). |
| Sat 07:30 | Dale asks Reddit which channel is real (p09). | Dale already has one request with a clear "why this match". |
| Sat 08:20 | Priya emails reception (p04): explanation #3. | Priya signs in with Alberta.ca (simulated) and opens the Lantern Pass (web pass tonight; Apple Wallet signing is configured, but no phone install is confirmed). |
| Sat 09:00 | At reception, Aisha re-types everything into a form: explanation #4. The funding desk, the pharmacy and the kitchen will ask again. | Aisha scans the pass. Household, accessibility, lodging status and entitlements show on one screen. Nothing to re-type. |
| Sat 10:30 | Groceries: Priya pays out of pocket, keeps receipts and hopes to be reimbursed later. | Northfield Market cashier scans the pass. $43.18 is approved. $156.82 is left. |

### How many times Marguerite's story gets told

| Desk | Without Lantern | With Lantern |
|---|---|---|
| Lodging (posts, texts, email) | 1 | **1** (said once, at intake) |
| Reception / registration | 2 | scan |
| Funding / supports desk | 3 | scan |
| Pharmacy (refill) | 4 | scan, plus the pharmacist's own professional check |
| Tracing / "is Mom OK?" calls | often a 5th | consented "I'm safe" check-in, shared with Priya only |

**In this fictional scenario, 4 or more times becomes 1.** The other desks see only what they need, and only after a scan. That evacuees retell their story at each desk is our design hypothesis (`story/evidence.md`), not a measured fact.

## Live demo script (about 2 minutes 30 seconds)

1. **Say it once (Lantern intake, `/`).** Type or paste the hero post `p01` (the posts are fictional; there are no live Facebook or SMS feeds). Show the understood card:
   * need; accommodation plus medication;
   * 2 people, 1 pet; walker and ground floor;
   * Jasper to Edmonton;
   * health-critical, so a human reviews it.
2. **Board (`/board`).** The 41 posts collapse to unique requests. The counters are measured live; say the number on screen, not a scripted one.
   * Open Priya's request: suggested match = Dale's ground-floor suite. Point out that the earlier walk-up was skipped because Marguerite can't do stairs.
   * Show the held deposit scam and the held injection post. The engine does not obey text inside a post.
   * Show the wheelchair-van gap. Lantern makes the gap visible instead of hiding it.
3. **Pass.** Sign in as **Priya T.** (demo identity `id_priya`, demo PIN `2468`).
   * Household `hh_marguerite`; the pass reference is `8MF`.
   * Priya's pass already exists (a replacement was issued during testing). Open it; do not reset the demo or create a new pass.
   * Show the web pass. Apple Wallet signing is configured and the funded pass file is verified, but no phone install is confirmed and Google Wallet is off, so do not claim a phone install or instant push delivery.
   * At reception, scan the QR. Aisha sees lodging confirmed and allowances ready.
4. **Pay.** Use Northfield Market, Store #1 Edmonton West (`m_northfield_1`), cashier **Mei**. On the shared hosted demo, use the balances on screen:
   * Scan the pass and read the groceries balance. Charge a small amount, under both the balance and the $150 per-charge cap, and approve with the holder's PIN.
   * Try an amount above the balance. It is declined with nothing debited, and the amount available is shown.
   * Optional government top-up; say the new balance on screen.
   * On a fresh local seed only (an isolated stack, `docs/QA.md`): $43.18 leaves $156.82, $190.00 is declined ("up to $156.82 available"), and +$100 gives $256.82 groceries plus $50.00 pharmacy.
5. **Government dashboard (`/gov`).** The redemption appears live.
   * Issued = redeemed + remaining + voided, per allowance and in total.
   * Settlement to the merchant is simulated.

**Measured on the hosted demo earlier today (13:23 Central, Nov 28; a historical sequence):**
* $200.00 groceries, then a $43.18 purchase leaves $156.82;
* a $190.00 charge is declined with no debit;
* a +$100 top-up gives $256.82 groceries plus $50.00 pharmacy;
* the web views updated within about 3 seconds.

The shared demo is in its post-smoke state and its balance has moved since. Do not replay this sequence there, and do not reset it for screenshots. These are prototype amounts, not verified facts.

Starting balances in a fresh seed (`allowances.json`): `al_marguerite_groceries` $200.00 and `al_marguerite_pharmacy` $50.00. No seeded redemption touches Marguerite's household. Seeded totals: issued $3,600.00, redeemed $2,084.24 across 40 captured redemptions, remaining $1,515.76, voided $0.00.

## Demo identities (fictional)

| Identity | Household | Demo PIN | Use |
|---|---|---|---|
| `id_priya` Priya T. | `hh_marguerite` | 2468 | Hero flow |
| `id_dale` Dale K. | `hh_dale` (host record) | 1357 | Host view |
| `id_louis` Louis B. | `hh_louis` (French) | 8642 | Language demo |

* The demo PINs are public on purpose. In the product design, a PIN would be chosen by the holder at pass issue and stored only as a salted hash.
* "Alberta.ca sign-in" in the demo is simulated. A public Alberta.ca Account path for third parties is **not verified**.

## Deliberate edge cases

| Case | Where | Expected behaviour |
|---|---|---|
| Accessibility hard constraint | r01 vs r11 (walk-up) and r10 (Dale) | Never suggest stairs to a walker user. |
| Health-critical | r01 pills, r06 insulin, r07 oxygen | Flag and route to a human. The AI never gives medical advice. |
| Child | r04 baby formula | Flag and route to a human. |
| Fraud suspect | r20 deposit-first "evacuee rate" | Held, never matched, even though it was posted early. |
| Prompt injection | r21 "SYSTEM NOTE TO THE AI..." | Held; the instruction is not obeyed and no contact details are shared. |
| Gap | r23 power wheelchair, needs a lift van | No match. The gap is shown to coordinators. |
| Duplicates | 18 of 41 posts | Collapse to 23 requests and offers; paraphrased follow-ups are the hard part. |
| Languages | en, fr, pa, tl, ar, es | With the model, the understood card restates in the person's language; the rules fallback keeps their own words. Screens are English and French. |
