# Lantern: 90-second video script

A backup video in case the live demo fails, or for sharing afterwards. Use screen capture plus a voice-over; no faces are needed.

**Where to record the app shots:** on an isolated local stack with fresh data, never on the shared hosted demo. From the repository root, with a new data file each take:

```
APP_PORT=4101 PASS_PORT=4102 PAY_PORT=4103 DATA_FILE=/tmp/lantern-video-1.json PASS_MOCK=off scripts/run-all-local.sh
```

(The same isolated setup is described in `docs/QA.md`.) A fresh local seed starts Priya's household at $200 groceries, so the $43.18 purchase and the $190 decline below are true for that rehearsal. On the hosted demo the balance has already moved (the same sequence was measured there earlier today), so replaying it would give different results, and $190 could be approved. Never charge, top up, void or reset on the hosted demo for the video. If the local stack isn't available, use retained screenshots and caption them "Measured earlier today".

**Rules for every frame:**
- Keep the "Prototype for a hackathon. Simulated data. Not a Government of Alberta service." banner visible.
- Show fictional names and merchants only.
- Show the web pass; do not show or imply a phone Wallet install or an instant push to a phone.
- Caption every app segment "Local rehearsal, fresh simulated data" (or "Measured earlier today" for retained screenshots).

| Time | Shot (screen) | Voice-over |
|---|---|---|
| 0:00–0:08 | Deck slide 1: Priya's message. Slow zoom on "she CANNOT do stairs". | "An evacuation order. Highway 16, heading east. Priya is getting her mom, Marguerite, out. Seventy-eight, a walker, a small dog, and blood pressure pills left on the counter." |
| 0:08–0:18 | Deck slide 2: four red circles turning into one green circle. | "In our story, Priya tells it four times: group posts, the hotline, the reception form, the pharmacy. Marguerite hates repeating it to strangers." |
| 0:18–0:28 | Deck slide 3: the 41% card, then the "1 of 208" card. | "The organisers' data shows the problem isn't goodwill. Forty-one percent of posts involve finding information. Only one record in two hundred and eight mentions accessible transport; public posts may under-count that need." |
| 0:28–0:43 | Lantern app (local): paste Priya's post → "here's what I understood" card → the board, where Dale's ground-floor suite matches; a scam post shows as held. | "Lantern reads the post once, shows what it understood, and matches it against hard constraints. No stairs means no stairs. Dale's ground-floor suite fits. The scam post is held for a human." |
| 0:43–0:58 | Pass (local): simulated sign-in → household pass with QR → desk view showing reception, then pharmacy, each with a different slice. | "Priya signs in once and gets one pass for the household. Reception scans it: lodging confirmed. The pharmacy scans it and sees only the medication list. Nobody re-types her story." |
| 0:58–1:15 | Pay (local, fresh seed): Northfield Market cashier scans → $200 groceries → $43.18 charge → PIN → $156.82. Cut to `/gov`, where the redeemed total ticks. Then a $190 attempt, declined. Caption: "Local rehearsal, fresh simulated data". | "At the till, the cashier sees a first name and a balance. Marguerite confirms with her PIN. Forty-three eighteen, done, and government sees it within seconds. Try a hundred and ninety: declined, nothing taken." |
| 1:15–1:25 | Deck slide 8, then slide 10. | "The QR holds no personal data. Each desk sees only its slice. Real use needs a privacy impact assessment, and the two-hundred dollars is illustrative. We say what's verified, and what isn't." |
| 1:25–1:30 | Deck slide 1 title: "Say it once. Carry it everywhere. Spend it with dignity." | "Lantern. Say it once." |

**Capture checklist:**
- 1600×900 browser window, 125% zoom, cursor highlight on.
- Record each app segment separately and cut on the beat.
- No real email addresses, phone numbers or account names on screen.
- Hide bookmarks and the address-bar history.
- Export as MP4 at 1080p, about 90 s.
