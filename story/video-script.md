# Lantern: two-minute pitch video script

A narrated walkthrough to play if the live demo fails, or to share afterwards. It runs 2:10. It uses screen capture, deck slides and a synthetic voice, with no faces. It follows one household from the chat to the pass, then to the partners who scan it and the government office that funds it. An earlier 90-second cut is kept as a backup, but it doesn't show the wallet pass, the partner scanner app or the government dashboard.

## What the video has to make clear

1. **One pass for the whole evacuation order.** After the chat, the household gets a pass. Priya shows an installation QR, scans it with her mom's iPhone, and the pass goes into Apple Wallet. The same pass is used for reception and lodging, meals, the pharmacy's shared medication list, grocery and fuel allowances, and safe check-in for family. Google Wallet is planned, not built.
2. **Partners use a mobile web app.** Hotels, meal sites and pharmacies use the Pass desk app, and stores use the Lantern Pay cashier app. Both run in a phone browser. Each scans the pass QR and sees only its slice. Charges need the customer's PIN.
3. **Government has a dashboard.** The program office adds funds and sees every sale and decline by category and by store, within seconds.

## Where to record the app shots

Record on an isolated local stack with fresh data, never on the shared hosted demo. Run this from the repository root, with a new data file for each take:

```
APP_PORT=4121 PASS_PORT=4122 PAY_PORT=4123 DATA_FILE=/tmp/lantern-video-1.json PASS_MOCK=off scripts/run-all-local.sh
```

- **Passcodes.** The launcher generates staff passcodes for each run and prints them to its own terminal. Keep that terminal off screen.
- **Wallet shots.** Pass offers Apple Wallet only when its signing settings validate and its base URL is https (see `pass/src/wallet/README.md`). For the rehearsal, give Pass test `WALLET_APPLE_*` settings from a throwaway local certificate authority, plus an `https://localhost` `PASS_URL`, so it can produce a test-signed pass file. A real iPhone would not accept that file, so the video must not show or imply a phone install.
- **Installation QR.** The installation QR flow is on `main` but not yet released on the hosted demo, which is one more reason these shots are a local rehearsal.
- **Starting balances.** A fresh local seed starts Marguerite's household at $200 for groceries, $50 for pharmacy and $0 for fuel. The $43.18 purchase, the $190 decline and the $100 top-up below are true for that rehearsal only.
- **Re-taking money shots.** To re-record the till or the top-up, restart with a new data file so the balance starts again at $200.
- **Hosted demo.** Never charge, top up, void or reset on it for the video.

## Rules for every frame

- Keep the "Prototype for a hackathon. Simulated data. Not a Government of Alberta service." banner visible wherever the app shows it.
- Show fictional people and stores only.
- Blur every QR code, pass code, installation link and the PIN keypad. Keep staff sign-in details out of frame.
- Label every app segment "local rehearsal". Label money "simulated". Label the wallet card as an illustration drawn from the test-signed pass file, not a phone screenshot.
- Don't show or imply a physical iPhone install, an instant push to a phone, Google Wallet, or a clinic or hospital desk.

## Shot list

Captions are burned in and match the voice-over word for word. The yellow label above each caption says where the footage comes from.

| Time | Shot (screen) | Voice-over | On-screen label |
|---|---|---|---|
| 0:00–0:10 | Deck slide 1. Slow zoom onto Priya's quote. | "There's an evacuation order on Highway 16. Priya is getting her mom, Marguerite, out. 78, a walker, and her pills still on the counter." | Pitch deck · fictional scenario (personas are composites) |
| 0:10–0:14 | Deck slide 2. Zoom onto the four red circles and the one green circle. | "In our story, Priya tells it four times." | Same |
| 0:14–0:19 | Deck slide 3, the verified problem. | "The organisers' data says the gap is information, not goodwill." | Same |
| 0:19–0:27 | Deck slide 4: Lantern, Pass and Pay. | "So Lantern does three things: a chat to say it once, a pass for your phone's wallet, and a web app for partners and government." | Same |
| 0:27–0:43 | App, phone-sized: Priya types her message once and gets "Does this look right?" Then the coordinator board: the health-critical item under "Check with a person first", then the suggestion "Priya → Dale · A place to stay", step-free required and offered. | "Priya types it once, like a text. Lantern reads it back: does this look right? On the coordinator board, the health flag goes to a person first. Then Lantern suggests Dale's ground-floor suite: step-free, as Marguerite needs." | Lantern App · local rehearsal, fresh fictional data · AI off (rules mode) |
| 0:43–0:56 | Pass, desktop: "Your pass, Marguerite" with the QR blurred. Scroll to what's ready (room, meals, prescriptions), then to the funds ($200 groceries, $50 pharmacy, $0 fuel). Tap "Show installation QR"; the QR is blurred. | "After the chat, Marguerite's household gets one pass: a room, meals, prescriptions, and allowances for groceries, pharmacy and fuel. Priya taps 'Show installation QR' and scans it with her mom's iPhone." | Lantern Pass · local rehearsal · QR and pass codes blurred |
| 0:56–1:00 | Phone-sized browser: "Add your Lantern Pass", "Open Apple Wallet". | "The pass goes into Apple Wallet. Google Wallet is planned." | Local rehearsal · test-signed pass, not a phone install · Google Wallet planned |
| 1:00–1:04 | Wallet card illustration drawn from the test-signed pass file (name, groceries balance, lodging and meals ready, blurred QR), with the list of places to show it. | "One pass, for the whole evacuation order." | Illustration drawn from the test-signed pass file · not a phone screenshot |
| 1:04–1:25 | Pass desk app, phone-sized. Reception scans with the camera (code blurred) and sees people, access needs (walker, no stairs, ground floor) and lodging. Then the food desk sees meals. The pharmacy sees the patient-reported medication list, unverified. Safe check-in shows consent and "Share only with Priya". | "Hotels, meal sites and pharmacies just open a web app on a phone, and scan the pass. Reception sees lodging and access needs. The meal desk sees just meals. The pharmacy sees only her medication list, for a pharmacist to review. And with her consent, safe check-in tells Priya her mom is safe." | Pass desk web app · local rehearsal · simulated roles |
| 1:25–1:41 | Lantern Pay cashier, phone-sized, at Northfield Market (fictional): scan (blurred), Marguerite, $200 groceries. $43.18, PIN keypad blurred, "Approved (simulated)", $156.82 left. Then $190: "Not approved. Up to $156.82 is available." | "At Northfield Market, the cashier scans the same pass: a first name and a balance. $43.18. Marguerite enters her PIN. Approved. $190? Declined. Nothing taken." | Lantern Pay · local rehearsal · starting balance $200 (simulated) · no real money |
| 1:41–1:53 | Program office: ledger totals and live activity (the sale and the decline), then spending by store and category. Then a split screen: the officer adds $100 to Marguerite's groceries ("Now available: $256.82"), and the till beside it updates to $256.82. | "Government gets a dashboard: every sale and decline, within seconds, by category and by store. An officer adds $100 to groceries, and the till sees it in seconds." | Program office · local rehearsal · simulated funds |
| 1:53–1:58 | Deck slide 8, privacy and security. | "The QR holds no personal data, and each partner sees only their slice." | Pitch deck |
| 1:58–2:06 | "Next, not built yet" card: clinic and hospital visits, pets, rides, Google Wallet; then what real use needs first. | "Clinic visits, pets and rides are next. Real use needs a privacy impact assessment, and the money is simulated." | Not built yet: concept only |
| 2:06–2:10 | Deck slide 1 title: "Say it once. Carry it everywhere. Spend it with dignity." | "Lantern. Say it once." | Pitch video · simulated data · not a Government of Alberta service |

## Honest limits stated in the video

- **Wallet.** Apple Wallet only; Google Wallet is planned. The wallet card is an illustration of the test-signed pass, not a phone screenshot, and no physical iPhone install is shown.
- **Partners.** There is no clinic or hospital desk, and no pet-care desk yet. Rides and accessible transport are next.
- **Fuel.** Fuel is an allowance category, but Marguerite's fuel balance is $0.00 in this scenario, so the voice-over says "allowances for groceries, pharmacy and fuel", not money for fuel.
- **Money.** All of it is simulated. The $200 and the $100 top-up are illustrative program amounts.

## Production notes

- **Voice.** Azure AI Speech HD voice `en-US-Ava:DragonHDLatestNeural`, called with Microsoft Entra ID sign-in (no keys). One line per shot, written to fit the shot rather than sped up.
- **Audio.** Mixed to about −16 LUFS integrated, with true peak at or below −1.5 dBFS.
- **Captions.** Burned in, timed to each spoken line.
- **Checks before sharing.** Play it through end to end. Run speech-to-text on each line to catch slurred words. Inspect a contact sheet of frames for blur and labels. Have someone listen to it before it's shown.

## Capture checklist

- Use a phone-sized browser (390×844) for the resident, desk and cashier views, and a desktop window for the board, the pass and the program office.
- Record each app segment separately and cut on the beat.
- Don't show real email addresses, phone numbers or account names.
- Hide bookmarks and the address bar.
- Export as MP4 at 1080p, 30 fps, with AAC audio.
