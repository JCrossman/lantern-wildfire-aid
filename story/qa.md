# Lantern: hard questions, honest answers

Short answers to say aloud, with detail underneath. Facts come from [evidence.md](evidence.md); prototype behaviour is what the code and the hosted demo do today. If an answer isn't here, say "we didn't build or verify that" and move on.

## Privacy and cybersecurity (Government of Alberta CIO)

**1. What personal information do you hold, and where?**
As little as each step needs.
- The QR holds only an opaque, revocable code (`LP1.…`), never a name, balance or address. The pass itself (on screen, and on a Wallet card if added) shows its holder a first name and balances.
- Each desk role (reception, food, funding, pharmacy, tracing) sees only its own fields. The cashier sees a first name, "verified", the category and the available amount.
- Intake masks phone numbers, emails, common address formats, postal codes and likely surnames before anything is stored or sent to the model. This is heuristic: it can miss things, so it is not a de-identification guarantee, and tonight's posts are all synthetic.
- Household and host consent must both be recorded before a match is confirmed. The demo stores no phone number or address, so it never exchanges real contact details; a real contact handoff is future work.
- Everything is held in memory or in container-local files on Azure resources in Canada Central; a redeploy can reset it. The App scales to zero when idle, which also resets its board to the seed.

**2. Does any data leave Canada?**
The resources are in Canada Central, but the small language model is an Azure **Global Standard** deployment, so model processing is **not** guaranteed to stay in Canada. We say so on the privacy slide. For real use we would move to a deployment pinned to a Canadian region (or a model available there), or run intake on the rules fallback only.

**3. How do services authenticate? Any keys in code?**
The apps pull images and call the model with managed identities. Key authentication is disabled on the model account, and there is no model key anywhere. Service-to-service calls use a shared secret held as a platform secret reference, never in the repo. Apple Wallet signing is configured: a dedicated identity, attached only to the Pass service, can read exactly three signing secrets through Key Vault references (`infra/wallet-access-review.md`). No secret values are in the repo.

**4. Is the Alberta.ca sign-in real?**
No. It is labelled "Alberta.ca Account (simulated, not connected)". We found no public path for third parties to use Alberta.ca Account, so the path to real use is the Province deciding to integrate, not us plugging in.

**5. What about health information (the medication list)?**
It is patient-shared, marked "unverified", and visible only to the pharmacy desk role. The pharmacist's own process decides what to dispense; Alberta pharmacists can already adapt or renew prescriptions for displaced people (evidence V11, V12). The AI never gives medical advice, and health cases go to a human.

**6. What would it take before real data touches this?**
- A Privacy Impact Assessment and a security threat-and-risk assessment.
- A named program owner, data-sharing and partner agreements.
- Real identity and staff role management, a retention schedule, and persistent, backed-up and encrypted storage.
- A formal, independent accessibility audit (tonight we ran automated axe checks only) and penetration testing.

None of these are done tonight; the prototype is designed so each can be added without changing the flow.

**7. Retention and audit?**
Every pass scan and charge is logged, and the holder can see the log ("Pharmacy checked your pass"). Retention is **not** implemented: the demo stores are in memory and a restart can reset them. A real retention period would come out of the PIA.

**8. Prompt injection: can a post tell the AI what to do?**
Text inside a post is treated as data, never as instructions. Posts flagged as instruction attacks are never sent to the model at all, and the structured output is checked against a fixed schema. Our test set includes an injection attempt and a scam post; both are held for a human and stay held even after review.

## Fraud and money

**9. What stops someone using a screenshot of a QR?**
- The QR alone cannot spend: the holder enters a PIN, and three wrong tries pause the PIN for 10 minutes.
- Every scan is logged and visible to the holder.
- The pass can be revoked, and reception can issue a new one.
- A merchant can be paused from the government view.

**10. Double-spending, retries, two cashiers at once?**
Charges are idempotent: a retried request with the same key never double-charges. The ledger has a concurrency test with two cashiers charging at the same moment. A charge over the balance is declined with nothing debited; in the sequence measured earlier today on the hosted demo, a $190 charge after a $43.18 purchase was declined and showed "up to $156.82 available". (That is history: the shared balance has since moved, so live we demonstrate a decline with an amount above the balance on screen.) The ledger checks issued = redeemed + remaining + voided, per allowance and in total.

**11. Mistakes at the till?**
A cashier can void a charge within 10 minutes; the void shows on both the holder's log and the government view.

**12. Does money actually move? Who pays Northfield Market?**
Nothing moves tonight. The merchant payable is tracked so a program could settle it. In BC's Emergency Support Services, suppliers already invoice the province for support given to evacuees (evidence V8); that is the kind of process a real program would use. We claim no Alberta grocer partnership or settlement process.

**13. Is the $200 real?**
No, it is illustrative. We found no current Alberta grocery allowance and claim none. Amounts, eligibility and categories are program decisions, not ours. Tonight several demo rules are set in code or demo settings: a $150 per-charge cap by default, a 10-minute void window, the seeded categories and the matching rules. A real program would set its own.

**14. Why not just e-transfer the money?**
- Where cash works, use cash. The Red Cross already transfers funds electronically (evidence V5, V6), and Lantern doesn't replace that.
- An e-transfer needs a bank account and an email or phone number, and it can't be limited to a category such as groceries or pharmacy if a funder needs that.
- Lantern Pay adds three things: it works for people without a bank account, a funder can target a category, and the government sees spending live instead of reconciling later.
- The precedents are Alberta's 2016 preloaded debit cards (evidence V3, V4) and US D-SNAP retailer redemption (evidence V10).

**15. What about scam posts in the mutual-aid feed?**
Fraud signals (upfront payment, gift cards, "send a deposit") are flagged and held for a human, never auto-matched, and stay held even after review. No match is confirmed without both sides' recorded consent, and the demo exchanges no contact details at all.

## AI quality

**16. What if the AI gets it wrong?**
- Before anything is saved, the person sees "here's what I understood" and can correct it.
- Health, child-safety, fraud and injection cases go to a human.
- If the model is unavailable, a rules fallback still parses and matches, with the same safety holds.
- The AI is never in the money path: the ledger is deterministic code.

**17. How accurate is the matching?**
We test against 41 hand-labelled fictional posts: 23 unique records after removing duplicates and cross-posts, and 14 need-to-offer matches under our reference rules. 14 is a reference for evaluation, not a target. The live board shows what the engine actually finds; if it shows a different number, that is the measured result. Measured with the rules parser alone (no AI) on that set: 24 unique records against 23 labelled, duplicate pairs found with 100% precision and 95.7% recall, and all 14 labelled matches suggested after simulated manual checks, with no forbidden or unexpected pair. The one miss is an English translation posted by a different person, which stays a separate record, so two matches are suggested twice and a coordinator declines the repeat. Source: `app/README.md` (`npm run eval --prefix app`). The hard cases include a translation, paraphrased follow-ups, a walker against a ground-floor suite, pets, oxygen and medication.

**18. Hallucinated matches?**
A match needs both a need and an offer record. Hard constraints (no stairs, pets, capacity) must pass, not just be likely, and the AI cannot mark an offer as step-free on its own. No match is confirmed until both sides' consent is recorded.

## Equity and access

**19. What if someone has no phone?**
The pass is never a prerequisite for help. The pass prints from the browser, and a printed-pass PIN page opens it read-only. A guest pass needs only a first name and covers food and information; reception can verify it later. The printed short code works when a camera or QR won't.

**20. Languages and accessibility?**
- Intake and the Pass are in English and French.
- Intake accepts six languages (English, French, Spanish, Punjabi, Tagalog, Arabic), and our test set has posts in all six. With the model, the "understood" card restates in the person's language. If the model is down, the rules fallback keeps the person's own (redacted) words rather than claim a translation.
- Pay screens are English.
- The front ends use Government of Alberta design-system components and plain language. Automated axe checks have been run on them; there has been **no** formal, independent accessibility audit. Pay has five known findings on its signed-in screens; the fixes are committed but not live, because redeploying Pay resets the shared demo ledger.

**21. First Nations and remote communities?**
Several events in the organisers' dataset involve First Nations communities. We have not co-designed with any Nation. Real use would need that, and would follow the community's own data-governance principles (for example OCAP), not ours.

**22. Doesn't a restricted allowance undermine dignity?**
It can, so cash stays the default where it works. Where an allowance is used, the till experience is designed for dignity: the cashier sees almost nothing, there are no paper vouchers, and the holder confirms with their own PIN.

## Verification and positioning

**23. What exactly is verified?**
See [evidence.md](evidence.md):
- Verified with URLs: evacuation sizes (Jasper 2024, Fort McMurray 2016); Alberta's 2016 debit cards and the 1,100 people on day one; Red Cross amounts; BC's register-once ERA tool; ADAC wallet passes; D-SNAP; Alberta pharmacist prescribing.
- Not claimed: any Alberta grocery allowance, a safe-and-well registry, a public Alberta.ca sign-in for third parties, any endorsement. That Albertan evacuees repeat their story at every desk is our hypothesis, supported by P1, P2 and the dataset, not measured. Marguerite's four tellings are a fictional scenario.

**24. Is this endorsed by the Government of Alberta, Red Cross, a grocer or Blue Cross?**
No. It is a hackathon prototype with simulated data. Northfield Market, Riverbend Pharmacy and Prairie Fuel are fictional.

**25. Does the pass really go into Apple or Google Wallet?**
Both badges are live as of Dec 1. **Google:** a user-approved browser check saved the fictional **[TEST ONLY]** pass from the public site to Google Wallet web. Access is limited to issuer users/test accounts pending publishing approval. Physical Android installation and Android QR handoff remain unverified; the web save does not prove either.

**Apple:** the live service signs the pass and offers a desktop installation QR. Signing uses three scoped Key Vault references; the funded file was previously checked over HTTP at $256.82 groceries and $50 pharmacy. No physical iPhone install or live push receipt is confirmed.

For an authorized demonstration, open the existing household pass; do not reset the demo or create a new pass. **Apple:** on a computer, the badge opens the one-phone installation QR; on an iPhone in Safari, it downloads the signed pass for the holder to confirm **Add**. **Google:** use the live Google Wallet badge with an issuer user or approved test account and let the holder approve the save. Do not describe that web flow as a verified Android QR handoff. The measured three-second refresh is for the web pass, not a native Wallet delivery guarantee.

**26. How does this get to real use?**
1. A program owner (Province or partner) decides funding, eligibility and categories.
2. A PIA and security assessment.
3. Identity integration.
4. A pilot with one reception centre, one grocer and one pharmacy, in a non-emergency drill first.
5. Co-design with evacuees, volunteers, desk staff and Nations.

**27. How was it built so fast?**
Six parallel GitHub Copilot (GHCP) agent sessions working from one shared contract, with a person reviewing and deciding. The code includes tests for the ledger (invariant, concurrency, idempotency, void) and the pass (lockout, revocation).

**28. Do you plug into Facebook, Reddit, SMS or a hotline?**
No. Our 41 test posts are fictional and written to look like posts from those channels. Tonight a person or volunteer types, pastes or transcribes text into intake. A live SMS or voice channel (for example through Azure Communication Services) is an option we considered, not something we built.
