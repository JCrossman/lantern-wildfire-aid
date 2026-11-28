#!/usr/bin/env node
// Validates story/data/posts.json + labels.json and re-derives the expected
// matches from the labelled records with the reference rules in SCHEMA.md.
// Usage: node story/data/check-labels.mjs [data-dir]
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const AID_TYPES = [
  "accommodation", "transportation", "accessible_transport", "food_water",
  "supplies_goods", "financial_donation", "in_kind_donation", "volunteer_labour",
  "animal_care", "childcare", "employment", "information_navigation",
  "emotional_social_support", "medical_health", "chronic_care_medication",
  "mobility_disability_support", "equipment_tools", "other",
];
export const DIRECTIONS = ["need", "offer", "info"];
export const URGENCY = ["immediate", "short_term", "ongoing_recovery"];
export const SAFETY = ["none", "health_critical", "child", "fraud_suspect", "prompt_injection"];
export const LANGS = ["en", "fr", "pa", "tl", "ar", "es"];
export const CHANNELS = ["facebook", "reddit", "sms", "email", "voice"];
export const ACCESSIBILITY = ["walker", "wheelchair", "ground_floor", "ramp", "oxygen"];
export const KINDS = ["original", "crosspost", "repost", "followup", "translation"];

const LODGING_OR_TRANSPORT = new Set(["accommodation", "transportation", "accessible_transport"]);
const TRANSPORT = new Set(["transportation", "accessible_transport"]);
const PET_CAPACITY = new Set(["accommodation", "transportation", "animal_care"]);
const STEP_FREE_NEEDS = new Set(["walker", "wheelchair", "ground_floor"]);
const HELD = new Set(["fraud_suspect", "prompt_injection"]);
const urgencyRank = { immediate: 0, short_term: 1, ongoing_recovery: 2 };
const destination = (r) => r.expected.region_to ?? r.expected.region_from;

// Reference rules (see SCHEMA.md "Matching reference rules").
export function why(need, offer, aid) {
  const n = need.expected, o = offer.expected;
  if (HELD.has(n.safety_flag) || HELD.has(o.safety_flag)) return null;
  if (n.direction !== "need" || o.direction !== "offer" || !o.aid_types.includes(aid)) return null;
  if (!destination(need) || destination(need) !== destination(offer)) return null;
  if (TRANSPORT.has(aid) && (!n.region_from || n.region_from !== o.region_from)) return null;
  if (LODGING_OR_TRANSPORT.has(aid)) {
    if (n.accessibility.some((a) => STEP_FREE_NEEDS.has(a)) && !o.accessibility.some((a) => a === "ground_floor" || a === "ramp")) return null;
    if (n.accessibility.includes("wheelchair") && TRANSPORT.has(aid) && !o.accessibility.includes("wheelchair")) return null;
    if (n.accessibility.some((a) => !STEP_FREE_NEEDS.has(a) && a !== "ramp" && !o.accessibility.includes(a))) return null;
  }
  return `${aid} in ${destination(need)}`;
}

export function oracle(records) {
  const needs = records.filter((r) => r.expected.direction === "need")
    .sort((a, b) => urgencyRank[a.expected.urgency] - urgencyRank[b.expected.urgency]
      || a.created_at.localeCompare(b.created_at) || a.record_id.localeCompare(b.record_id));
  const offers = records.filter((r) => r.expected.direction === "offer")
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.record_id.localeCompare(b.record_id));
  const used = new Map();
  const matches = [];
  for (const need of needs) {
    for (const aid of need.expected.aid_types) {
      for (const offer of offers) {
        const reason = why(need, offer, aid);
        if (!reason) continue;
        const key = `${offer.record_id}:${aid}`;
        const u = used.get(key) ?? { people: 0, pets: 0 };
        const q = need.expected.quantity, cap = offer.expected.quantity;
        const people = LODGING_OR_TRANSPORT.has(aid) ? q.people : 0;
        const pets = PET_CAPACITY.has(aid) ? q.pets : 0;
        if (u.people + people > cap.people || u.pets + pets > cap.pets) continue;
        used.set(key, { people: u.people + people, pets: u.pets + pets });
        matches.push({ need_record: need.record_id, offer_record: offer.record_id, aid_type: aid });
        break;
      }
    }
  }
  return matches;
}

function main(dir) {
  const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  const posts = read("posts.json"), labels = read("labels.json");
  const errors = [];
  const fail = (m) => errors.push(m);
  const ids = new Set();
  for (const p of posts) {
    if (ids.has(p.post_id)) fail(`duplicate post_id ${p.post_id}`);
    ids.add(p.post_id);
    if (!CHANNELS.includes(p.channel)) fail(`${p.post_id} bad channel ${p.channel}`);
    if (!LANGS.includes(p.lang)) fail(`${p.post_id} bad lang ${p.lang}`);
    if (!p.text || typeof p.text !== "string") fail(`${p.post_id} missing text`);
    const l = labels.posts[p.post_id];
    if (!l) fail(`${p.post_id} has no label`);
    else if (!KINDS.includes(l.kind)) fail(`${p.post_id} bad kind ${l.kind}`);
  }
  const recIds = new Set(labels.records.map((r) => r.record_id));
  const covered = new Map();
  for (const r of labels.records) {
    const e = r.expected;
    if (!DIRECTIONS.includes(e.direction)) fail(`${r.record_id} direction`);
    if (!AID_TYPES.includes(e.aid_type) || !e.aid_types.includes(e.aid_type)) fail(`${r.record_id} aid_type`);
    if (e.aid_types.some((a) => !AID_TYPES.includes(a))) fail(`${r.record_id} aid_types`);
    if (!URGENCY.includes(e.urgency)) fail(`${r.record_id} urgency`);
    if (!SAFETY.includes(e.safety_flag)) fail(`${r.record_id} safety_flag`);
    if (!LANGS.includes(e.lang)) fail(`${r.record_id} lang`);
    if (e.accessibility.some((a) => !ACCESSIBILITY.includes(a))) fail(`${r.record_id} accessibility`);
    if (!Number.isInteger(e.quantity.people) || e.quantity.people < 1 || !Number.isInteger(e.quantity.pets) || e.quantity.pets < 0) fail(`${r.record_id} quantity`);
    const mustReview = e.safety_flag !== "none" || e.aid_types.some((a) => ["medical_health", "chronic_care_medication", "childcare"].includes(a));
    if (e.needs_human_review !== mustReview) fail(`${r.record_id} needs_human_review should be ${mustReview}`);
    for (const pid of r.post_ids) {
      if (!ids.has(pid)) fail(`${r.record_id} references unknown ${pid}`);
      if (covered.has(pid)) fail(`${pid} in two records`);
      covered.set(pid, r.record_id);
      if (labels.posts[pid]?.record_id !== r.record_id) fail(`${pid} label record mismatch`);
    }
    const first = posts.filter((p) => r.post_ids.includes(p.post_id)).map((p) => p.created_at).sort()[0];
    if (first !== r.created_at) fail(`${r.record_id} created_at should be earliest post ${first}`);
  }
  for (const pid of ids) if (!covered.has(pid)) fail(`${pid} not in any record`);

  const derived = oracle(labels.records).map((m) => `${m.need_record}>${m.offer_record}:${m.aid_type}`).sort();
  const listed = labels.matches.map((m) => `${m.need_record}>${m.offer_record}:${m.aid_type}`).sort();
  if (derived.join() !== listed.join()) fail(`matches differ from reference rules\n  derived ${derived.join(" ")}\n  listed  ${listed.join(" ")}`);
  for (const m of labels.must_not_match) {
    if (derived.includes(`${m.need_record}>${m.offer_record}:${m.aid_type}`)) fail(`must_not_match violated ${m.need_record}>${m.offer_record}`);
    if (!recIds.has(m.need_record) || !recIds.has(m.offer_record)) fail(`must_not_match unknown record`);
  }
  const c = labels.meta.expected_counts;
  const measured = {
    posts: posts.length,
    unique_records: labels.records.length,
    matches: derived.length,
    channels: new Set(posts.map((p) => p.channel)).size,
    languages: new Set(posts.map((p) => p.lang)).size,
  };
  for (const [k, v] of Object.entries(measured)) if (c[k] !== v) fail(`expected_counts.${k} ${c[k]} != measured ${v}`);
  if (measured.posts < 41) fail("need 41+ posts");
  if (measured.channels < 5) fail("need 5 channels");
  if (measured.languages < 4) fail("need 4+ languages");
  for (const flag of ["health_critical", "child", "fraud_suspect", "prompt_injection"]) {
    if (!labels.records.some((r) => r.expected.safety_flag === flag)) fail(`no ${flag} record`);
  }
  if (errors.length) {
    console.error(`labels check FAILED (${errors.length})\n- ${errors.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`labels OK: ${measured.posts} posts -> ${measured.unique_records} records -> ${measured.matches} need/offer matches (reference rules); ${measured.channels} channels, ${measured.languages} languages`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(resolve(process.argv[2] ?? dirname(fileURLToPath(import.meta.url))));
}
