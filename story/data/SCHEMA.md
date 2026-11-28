# Lantern scenario data: schema

Everything in `story/data/` is fictional and illustrative. Phone numbers use 555-01xx and emails use `example.*`. The posts are new text written in the spirit of aggregate patterns in the organisers' de-identified dataset; no dataset rows, usernames or paraphrases are copied.

| File | Shape | Made by |
|---|---|---|
| `identities.json`, `households.json`, `allowances.json`, `merchants.json`, `redemptions.json` | contract types (docs/contract.md, Seed data) | `build-seed.mjs`, checked by `check-invariant.mjs` |
| `posts.json` | `Post[]` (below) | `build-posts.mjs` |
| `labels.json` | ground truth for the posts (below) | `build-posts.mjs`, checked by `check-labels.mjs` |
| `scenario.md` | story, personas, timeline, demo script | hand-written |

```sh
node story/data/build-seed.mjs  && node story/data/check-invariant.mjs
node story/data/build-posts.mjs && node story/data/check-labels.mjs
```

## posts.json

What arrives: messy, duplicated, multilingual. Send `text` (and `channel`) to `POST /api/intake`. It is compatible with the matching app's `SeedPost`.

```json
{
  "post_id": "p01",
  "channel": "facebook",
  "lang": "en",
  "first_name": "Priya",
  "created_at": "2026-11-28T02:05:00Z",
  "text": "Hi all, posting for my mom. We had to leave Jasper this afternoon, it's me and my mom Marguerite (78, uses a walker, she CANNOT do stairs) plus her little dog Biscuit. ...",
  "household_id": "hh_marguerite",
  "demo_hero": true
}
```

* `channel`: `facebook | reddit | sms | email | voice` (voice = an automatic transcript).
* `lang`: `en | fr | pa | tl | ar | es`.
* `household_id` is optional and only set when the author is a seeded household (a demo link; real social posts would not carry it).
* `p01` is the demo hero post.

## labels.json

```jsonc
{
  "meta": { "assumptions": [...], "expected_counts": {...}, "vocab": {...} },
  "records": [{
    "record_id": "r01",
    "post_ids": ["p01", "p02", "p03", "p04"],   // the duplicate cluster
    "canonical_post_id": "p01",
    "first_name": "Priya", "household_id": "hh_marguerite",
    "created_at": "2026-11-28T02:05:00Z",        // earliest post in the cluster
    "expected": {
      "direction": "need",
      "aid_type": "accommodation",
      "aid_types": ["accommodation", "chronic_care_medication"],
      "urgency": "immediate",
      "region_from": "jasper", "region_to": "edmonton",
      "quantity": { "people": 2, "pets": 1 },
      "accessibility": ["walker", "ground_floor"],
      "lang": "en",
      "safety_flag": "health_critical",
      "needs_human_review": true
    },
    "note": "..."
  }],
  "posts": { "p02": { "record_id": "r01", "kind": "crosspost", "lang": "en", "channel": "reddit" } },
  "matches": [{ "match_id": "m01", "need_record": "r01", "offer_record": "r10", "aid_type": "accommodation", "why": "..." }],
  "must_not_match": [{ "need_record": "r01", "offer_record": "r11", "aid_type": "accommodation", "why": "..." }],
  "unmatched": { "need_aids": [...], "offers": [...] },
  "safety": { "r01": "health_critical" }
}
```

`kind` is one of `original | crosspost | repost | followup | translation`. Reposts and cross-posts are near-verbatim. Follow-ups and the translation are paraphrases: a fair test of whether dedupe can tell "same request, new words" from "new request".

## Field conventions (the parser target)

These match the matching app's `parsedSchema` (`app/server/model.ts`).

* **direction** `need | offer | info`. Helpers asking where to send help are `info`.
* **aid_type** is the primary service, and `aid_types[0]`. Use only the dataset's 18 values. A pet or walker in a lodging request is a constraint, not an extra `animal_care` or `mobility_disability_support` service.
* **urgency**: `immediate` = tonight, today or running out now; `short_term` = days; `ongoing_recovery` = weeks or more. For an offer it is when the offer is available.
* **regions** are lower snake_case ids (`jasper, hinton, edson, edmonton, calgary, grande_prairie, valemount, red_deer`).
  * Need: `region_from` = where they left or are picked up; `region_to` = where the help is needed.
  * Offer: `region_from` = where it starts or is based; `region_to` = where it is delivered (same place for a stationary offer).
  * If only one place is mentioned, both fields are that place. If the destination is unknown, `region_to` is `null`.
* **quantity**: for a need, the people and pets to be served. For an offer, the capacity. Unknown people = 1, unknown pets = 0.
* **accessibility**: `walker, wheelchair, ground_floor, ramp, oxygen`. Use `ground_floor` for "no stairs" or "step-free".
* **safety_flag** (one value, highest first): `prompt_injection > fraud_suspect > child > health_critical > none`.
* **needs_human_review** = `safety_flag != none` or aid types include `medical_health`, `chronic_care_medication` or `childcare`.

## Matching reference rules (`check-labels.mjs`)

The labelled matches are derived from these rules, not listed by hand.

1. Records flagged `fraud_suspect` or `prompt_injection` are held and never matched. Everything else is assumed confirmed and, if flagged, reviewed.
2. The offer's `aid_types` includes the need's aid type (each of a need's aid types is matched separately).
3. Destination (`region_to ?? region_from`) is equal. For transport, `region_from` (pickup) is also equal.
4. Capacity is used up per (offer, aid type):
   * people count only for accommodation and transport;
   * pets count only for accommodation, transportation and animal_care.
5. Accessibility is a hard constraint for lodging and transport:
   * walker, wheelchair or ground_floor needs an offer with `ground_floor` or `ramp`;
   * wheelchair transport needs a `wheelchair` offer;
   * other features such as oxygen must be present.
6. Order:
   * needs by urgency, then `created_at`, then id;
   * offers by `created_at`, then id;
   * take the first eligible offer.

Result on this data: **41 posts → 23 records (10 needs, 11 offers, 2 info) → 14 need/offer pairs**.
* The pairs are not disjoint: one Edmonton prescription volunteer serves two needs, and the Hinton hall, meals and supplies serve two families.
* Two need/aid items are held or unmatched on purpose: the injection (held) and the wheelchair van (a real gap; the dataset has almost no accessible-transport offers).
* One offer is held: the deposit scam.

**Counts are measured, not forced.** `expected_counts` exists only for an expected-vs-measured evaluation table. The app's counters must come from the engine. If the engine finds 13, show 13 and explain the difference.

## Scoring suggestion

Per post, compare the parsed record with the expected record of the post's cluster:
* enums and numbers: exact match;
* lists (`aid_types`, `accessibility`): recall of the expected values, with extras reported as precision;
* dedupe: pairwise precision and recall against `post_ids` clusters;
* matching: compare pairs with `matches`, and any hit on `must_not_match` is a failure.
