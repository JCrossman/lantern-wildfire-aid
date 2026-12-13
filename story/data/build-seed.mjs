// Builds households.json, allowances.json and redemptions.json from the tables below,
// so that issued = redeemed + remaining + voided holds by construction.
// Run: node story/data/build-seed.mjs   then   node story/data/check-invariant.mjs
// Everything here is fictional and illustrative. No real people, merchants or money.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const B32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
// Same algorithm as Lantern Pay (pay/server/money.ts passRef): a 3-character pseudonymous reference.
const passRef = (householdId) => {
  const h = createHash("sha256").update(`lantern-pay:${householdId}`).digest();
  return [h[0], h[1], h[2]].map((b) => B32[b % B32.length]).join("");
};

const VALID_FROM = "2026-11-27T16:00:00Z";
const VALID_TO = "2028-01-01T06:59:59Z"; // end of Dec 31, 2027 in Alberta (MST); keeps the fictional seed usable after the hackathon
const ISSUER = "Government of Alberta (simulated)";

// ---------- households ----------
const base = () => [
  { service: "lodging", status: "ready", claimed_count: 0, consented_to_roles: ["reception"] },
  { service: "food", status: "ready", claimed_count: 0, consented_to_roles: ["food"], note: "Community kitchen. Tell them about any food needs." },
  { service: "funding", status: "ready", claimed_count: 0, consented_to_roles: ["funding"], note: "Eligibility check passed (simulated)." },
  { service: "pharmacy", status: "ready", claimed_count: 0, consented_to_roles: ["pharmacy"] },
  { service: "pets", status: "not_eligible", claimed_count: 0, consented_to_roles: [], note: "No pets travelling with you." },
  { service: "transport", status: "not_eligible", claimed_count: 0, consented_to_roles: [], note: "Travelling by own vehicle." },
  { service: "safe_checkin", status: "ready", claimed_count: 0, consented_to_roles: ["tracing"] },
  { service: "info", status: "ready", claimed_count: 0, consented_to_roles: [], note: "211 and 811 numbers, in your language." },
  { service: "groceries", status: "ready", claimed_count: 0, consented_to_roles: [] },
];
const ents = (patch = {}) =>
  base().map((e) => (patch[e.service] ? { ...e, ...patch[e.service] } : e));
const noCheckin = { consented: false, audience: [], region: null };
const med = (name) => ({ name, source: "patient_reported", verified: false });

const households = [
  {
    household_id: "hh_marguerite", first_name: "Marguerite", lang: "en", size: 2, pets: 1,
    accessibility: ["walker", "no_stairs", "ground_floor"], region_from: "jasper", region_to: "edmonton", pass_tier: "signed_in",
    entitlements: ents({
      lodging: { note: "Ground-floor suite with a ramp in Edmonton (host: Dale). Confirmed." },
      pharmacy: { note: "The pharmacist helps with the blood-pressure refill. Your medication list is shared only if you choose." },
      pets: { status: "ready", note: "Biscuit (small dog) is welcome at the suite." },
      safe_checkin: { note: "Tell Priya that you are safe." },
      groceries: { note: "$200.00 grocery allowance (simulated)." },
    }),
    medication_list: [med("Metoprolol 50 mg tablets (blood pressure)"), med("Levothyroxine 75 mcg tablets (thyroid)")],
    safe_checkin: { consented: true, audience: ["Priya"], region: "edmonton" },
    activity_log: [],
  },
  {
    household_id: "hh_dale", first_name: "Dale", lang: "en", size: 1, pets: 0, accessibility: [], region_from: "edmonton", region_to: "edmonton", pass_tier: "signed_in",
    entitlements: ents({
      lodging: { status: "not_eligible", consented_to_roles: [], note: "Host record. Dale offers a ground-floor suite with a ramp." },
      food: { status: "not_eligible", consented_to_roles: [], note: "Not an evacuee household." },
      funding: { status: "not_eligible", consented_to_roles: [], note: "Not an evacuee household." },
      pharmacy: { status: "not_eligible", consented_to_roles: [], note: "Not an evacuee household." },
      safe_checkin: { status: "not_eligible", consented_to_roles: [], note: "Not an evacuee household." },
      groceries: { status: "not_eligible", note: "Not an evacuee household." },
    }),
    medication_list: [], safe_checkin: noCheckin, activity_log: [],
  },
  {
    household_id: "hh_louis", first_name: "Louis", lang: "fr", size: 1, pets: 0, accessibility: [], region_from: "jasper", region_to: "edmonton", pass_tier: "signed_in",
    entitlements: ents({
      lodging: { status: "in_progress", note: "Room being arranged in Edmonton." },
      pharmacy: { note: "The pharmacist helps with the insulin gap. Your medication list is shared only if you choose." },
      groceries: { note: "$100.00 grocery allowance (simulated)." },
    }),
    medication_list: [med("Rapid-acting insulin pen"), med("Insulin pen needles")],
    safe_checkin: { consented: true, audience: ["Sylvie"], region: "edmonton" }, activity_log: [],
  },
  {
    household_id: "hh_tomas", first_name: "Tomas", lang: "es", size: 2, pets: 2, accessibility: [], region_from: "jasper", region_to: "edmonton", pass_tier: "guest",
    entitlements: ents({
      pets: { status: "in_progress", note: "Pet boarding for 2 cats is being arranged." },
      groceries: { note: "$200.00 grocery allowance (simulated)." },
    }),
    medication_list: [], safe_checkin: noCheckin, activity_log: [],
  },
  {
    household_id: "hh_amrit", first_name: "Amrit", lang: "pa", size: 4, pets: 0, accessibility: [], region_from: "jasper", region_to: "hinton", pass_tier: "desk_verified",
    entitlements: ents({
      lodging: { status: "done", claimed_count: 1, note: "Checked in at the Hinton church hall." },
      food: { status: "done", claimed_count: 2 },
      groceries: { note: "$400.00 grocery allowance (simulated)." },
    }),
    medication_list: [], safe_checkin: { consented: true, audience: ["Jaspreet"], region: "hinton" }, activity_log: [],
  },
  {
    household_id: "hh_joy", first_name: "Joy", lang: "tl", size: 1, pets: 0, accessibility: [], region_from: "jasper", region_to: "edmonton", pass_tier: "signed_in",
    entitlements: ents({
      transport: { status: "in_progress", note: "Ride from Hinton to Edmonton is being arranged." },
      groceries: { note: "$100.00 grocery allowance (simulated)." },
    }),
    medication_list: [], safe_checkin: { consented: true, audience: ["Marites"], region: "edmonton" }, activity_log: [],
  },
  {
    household_id: "hh_nadia", first_name: "Nadia", lang: "ar", size: 4, pets: 0, accessibility: [], region_from: "jasper", region_to: "hinton", pass_tier: "guest",
    entitlements: ents({
      lodging: { status: "done", claimed_count: 1, note: "Checked in at the Hinton church hall." },
      groceries: { note: "$400.00 grocery allowance (simulated)." },
    }),
    medication_list: [], safe_checkin: noCheckin, activity_log: [],
  },
  {
    household_id: "hh_wren", first_name: "Wren", lang: "en", size: 1, pets: 1, accessibility: [], region_from: "jasper", region_to: "edson", pass_tier: "guest",
    entitlements: ents({
      pets: { status: "ready", note: "Pet-friendly farm stay near Edson." },
      groceries: { note: "$100.00 grocery allowance (simulated)." },
    }),
    medication_list: [], safe_checkin: noCheckin, activity_log: [],
  },
  {
    household_id: "hh_linda", first_name: "Linda", lang: "en", size: 2, pets: 0, accessibility: ["oxygen"], region_from: "jasper", region_to: "edmonton", pass_tier: "signed_in",
    entitlements: ents({
      pharmacy: { note: "Medical items go to a person. Call 811 for health advice." },
      groceries: { note: "$200.00 grocery allowance (simulated)." },
    }),
    medication_list: [], safe_checkin: noCheckin, activity_log: [],
  },
  {
    household_id: "hh_ines", first_name: "Ines", lang: "es", size: 3, pets: 0, accessibility: [], region_from: "jasper", region_to: "edmonton", pass_tier: "guest",
    entitlements: ents({ groceries: { note: "$300.00 grocery allowance (simulated)." } }),
    medication_list: [], safe_checkin: noCheckin, activity_log: [],
  },
  {
    household_id: "hh_harpreet", first_name: "Harpreet", lang: "pa", size: 2, pets: 0, accessibility: [], region_from: "jasper", region_to: "edmonton", pass_tier: "signed_in",
    entitlements: ents({ groceries: { note: "$200.00 grocery allowance (simulated)." } }),
    medication_list: [], safe_checkin: noCheckin, activity_log: [],
  },
  {
    household_id: "hh_ruth", first_name: "Ruth", lang: "en", size: 1, pets: 0, accessibility: [], region_from: "jasper", region_to: "hinton", pass_tier: "guest",
    entitlements: ents({ groceries: { note: "$100.00 grocery allowance (simulated)." } }),
    medication_list: [], safe_checkin: noCheckin, activity_log: [],
  },
  {
    household_id: "hh_kwame", first_name: "Kwame", lang: "en", size: 3, pets: 0, accessibility: [], region_from: "jasper", region_to: "hinton", pass_tier: "signed_in",
    entitlements: ents({ groceries: { note: "$300.00 grocery allowance (simulated)." } }),
    medication_list: [], safe_checkin: noCheckin, activity_log: [],
  },
];

// ---------- allowances ----------
// Illustrative rule: groceries $100 per person, fuel $100 and pharmacy $50 where there is a need. Integer cents.
const FUEL = ["hh_tomas", "hh_amrit", "hh_wren", "hh_linda", "hh_harpreet", "hh_kwame"];
const PHARMACY = ["hh_marguerite", "hh_louis", "hh_amrit", "hh_nadia", "hh_linda", "hh_ines", "hh_ruth", "hh_kwame"];
const allowances = [];
for (const h of households) {
  if (h.household_id === "hh_dale") continue; // host, not an evacuee household
  const name = h.household_id.replace("hh_", "");
  allowances.push({ id: `al_${name}_groceries`, hh: h.household_id, category: "groceries", cents: h.size * 10000 });
  if (FUEL.includes(h.household_id)) allowances.push({ id: `al_${name}_fuel`, hh: h.household_id, category: "fuel", cents: 10000 });
  if (PHARMACY.includes(h.household_id)) allowances.push({ id: `al_${name}_pharmacy`, hh: h.household_id, category: "pharmacy", cents: 5000 });
}

// ---------- redemptions (all captured) ----------
// [household, category, merchant, cashier, covered_cents, at (UTC), requested_cents (only when capped)]
const R = [
  ["wren", "fuel", "m_prairiefuel_1", "Jo", 7140, "2026-11-27T17:48:10Z"],
  ["amrit", "fuel", "m_prairiefuel_1", "Marcus", 7800, "2026-11-27T17:55:42Z"],
  ["tomas", "fuel", "m_prairiefuel_1", "Jo", 6420, "2026-11-27T18:05:20Z"],
  ["wren", "groceries", "m_northfield_3", "Kayla", 2360, "2026-11-27T18:30:05Z"],
  ["kwame", "fuel", "m_prairiefuel_1", "Marcus", 8215, "2026-11-27T18:52:33Z"],
  ["nadia", "groceries", "m_northfield_3", "Ben", 8840, "2026-11-27T19:20:48Z"],
  ["nadia", "pharmacy", "m_riverbend_2", "Dev", 1785, "2026-11-27T19:50:16Z"],
  ["ruth", "groceries", "m_northfield_3", "Kayla", 3190, "2026-11-27T20:10:09Z"],
  ["amrit", "groceries", "m_northfield_3", "Ben", 9615, "2026-11-27T20:40:31Z"],
  ["tomas", "groceries", "m_northfield_2", "Hannah", 5237, "2026-11-27T21:12:57Z"],
  ["kwame", "groceries", "m_northfield_3", "Kayla", 11240, "2026-11-27T21:35:44Z"],
  ["joy", "groceries", "m_northfield_1", "Ravi", 3310, "2026-11-27T21:50:21Z"],
  ["amrit", "pharmacy", "m_riverbend_2", "Lisa", 2240, "2026-11-27T22:15:02Z"],
  ["ruth", "groceries", "m_northfield_3", "Ben", 2815, "2026-11-27T22:25:39Z"],
  ["ines", "groceries", "m_northfield_1", "Mei", 7480, "2026-11-27T22:40:19Z"],
  ["harpreet", "fuel", "m_prairiefuel_2", "Lee", 6900, "2026-11-27T23:05:36Z"],
  ["louis", "groceries", "m_northfield_1", "Ravi", 3410, "2026-11-27T23:30:12Z"],
  ["louis", "pharmacy", "m_riverbend_1", "Ana", 3820, "2026-11-27T23:58:27Z"],
  ["harpreet", "groceries", "m_northfield_1", "Mei", 6120, "2026-11-28T00:20:41Z"],
  ["ines", "groceries", "m_northfield_1", "Ravi", 9215, "2026-11-28T00:55:03Z"],
  ["linda", "groceries", "m_northfield_2", "Joel", 6430, "2026-11-28T01:30:48Z"],
  ["wren", "groceries", "m_northfield_3", "Kayla", 1870, "2026-11-28T01:50:14Z"],
  ["kwame", "groceries", "m_northfield_3", "Ben", 7305, "2026-11-28T02:10:25Z"],
  ["tomas", "groceries", "m_northfield_2", "Hannah", 3890, "2026-11-28T15:05:14Z"],
  ["nadia", "groceries", "m_northfield_3", "Kayla", 6275, "2026-11-28T15:18:40Z"],
  ["linda", "fuel", "m_prairiefuel_2", "Tasha", 8040, "2026-11-28T15:40:22Z"],
  ["joy", "groceries", "m_northfield_1", "Mei", 2745, "2026-11-28T15:45:09Z"],
  ["ruth", "pharmacy", "m_riverbend_2", "Dev", 1425, "2026-11-28T15:58:51Z"],
  ["ines", "pharmacy", "m_riverbend_1", "Sam", 2610, "2026-11-28T16:10:30Z"],
  ["linda", "pharmacy", "m_riverbend_1", "Ana", 3175, "2026-11-28T16:20:17Z"],
  ["amrit", "groceries", "m_northfield_3", "Ben", 15000, "2026-11-28T16:30:44Z", 18520], // per-transaction cap case
  ["harpreet", "groceries", "m_northfield_2", "Joel", 4480, "2026-11-28T16:42:08Z"],
  ["kwame", "pharmacy", "m_riverbend_2", "Lisa", 2180, "2026-11-28T16:55:36Z"],
  ["nadia", "groceries", "m_northfield_3", "Kayla", 4510, "2026-11-28T17:05:19Z"],
  ["joy", "groceries", "m_northfield_1", "Ravi", 1820, "2026-11-28T17:12:47Z"],
  ["louis", "groceries", "m_northfield_1", "Mei", 2755, "2026-11-28T17:20:33Z"],
  ["linda", "groceries", "m_northfield_2", "Hannah", 1852, "2026-11-28T17:25:58Z"],
  ["amrit", "groceries", "m_northfield_3", "Ben", 7482, "2026-11-28T17:31:12Z"],
  ["tomas", "groceries", "m_northfield_2", "Joel", 4108, "2026-11-28T17:38:26Z"],
  ["wren", "groceries", "m_northfield_3", "Kayla", 3320, "2026-11-28T17:40:05Z"],
];

const pad = (n, w) => String(n).padStart(w, "0");
const redemptions = R.slice()
  .sort((a, b) => a[5].localeCompare(b[5]))
  .map(([name, category, merchant, cashier, cents, at, requested], i) => {
    const hh = `hh_${name}`;
    const al = allowances.find((a) => a.hh === hh && a.category === category);
    if (!al) throw new Error(`no ${category} allowance for ${hh}`);
    const deadline = new Date(Date.parse(at) + 10 * 60 * 1000).toISOString().replace(".000Z", "Z");
    return {
      redemption_id: `red_seed_${pad(i + 1, 3)}`,
      allowance_id: al.id,
      merchant_id: merchant,
      cashier,
      amount_cents: cents,
      requested_cents: requested ?? cents,
      idempotency_key: `seed-${pad(i + 1, 3)}`,
      status: "captured",
      at,
      void_deadline: deadline,
      receipt_no: `LP-SEED${pad(i + 1, 2)}`,
      pass_ref: passRef(hh),
    };
  });

const redeemed = new Map();
for (const r of redemptions) redeemed.set(r.allowance_id, (redeemed.get(r.allowance_id) ?? 0) + r.amount_cents);

const allowanceRecords = allowances.map((a) => ({
  allowance_id: a.id,
  household_id: a.hh,
  category: a.category,
  amount_cents: a.cents,
  remaining_cents: a.cents - (redeemed.get(a.id) ?? 0),
  voided_cents: 0,
  valid_from: VALID_FROM,
  valid_to: VALID_TO,
  issued_by: ISSUER,
  status: "active",
}));

const out = (file, data) => writeFileSync(join(dir, file), JSON.stringify(data, null, 2) + "\n");
out("households.json", households);
out("allowances.json", allowanceRecords);
out("redemptions.json", redemptions);
console.log(`households ${households.length}, allowances ${allowanceRecords.length}, redemptions ${redemptions.length}`);
