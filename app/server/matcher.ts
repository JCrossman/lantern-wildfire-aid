import { createHash } from "node:crypto";
import type { AidRecord, AidType, Match } from "./model.js";

const urgencyRank = { immediate: 0, short_term: 1, ongoing_recovery: 2 };
const stepFree = new Set(["walker", "wheelchair", "ground_floor", "ramp"]);
const destination = (record: AidRecord) => record.region_to ?? record.region_from;
const transport = new Set<AidType>(["transportation", "accessible_transport"]);
const lodgingOrTransport = (aid: AidType) => aid === "accommodation" || transport.has(aid);
// Pet capacity means room to house, carry or care for animals; a meal or prescription drop-off has no pet spaces.
const countsPets = (aid: AidType) => lodgingOrTransport(aid) || aid === "animal_care";
// Suspected fraud and instruction attacks are held: a human handles them directly, never through a suggestion.
export const held = (record: AidRecord) => record.safety_flag === "fraud_suspect" || record.safety_flag === "prompt_injection";
export function demand(need: AidRecord, aid: AidType) {
  return { people: need.quantity.people, pets: countsPets(aid) ? need.quantity.pets : 0 };
}
export function eligible(need: AidRecord, offer: AidRecord, aid: AidType): string | null {
  if ((need.demo_for && need.demo_for !== offer.id) || (offer.demo_for && offer.demo_for !== need.id)) return null;
  if (!need.confirmed || !offer.confirmed || held(need) || held(offer)) return null;
  if ((need.needs_human_review && !need.human_reviewed) || (offer.needs_human_review && !offer.human_reviewed)) return null;
  if (need.direction !== "need" || offer.direction !== "offer" || !offer.aid_types.includes(aid)) return null;
  if (!destination(need) || destination(need) !== destination(offer)) return null;
  if (transport.has(aid) && (!need.region_from || need.region_from !== offer.region_from)) return null;
  const wanted = demand(need, aid);
  if (wanted.people > offer.quantity.people || wanted.pets > offer.quantity.pets) return null;
  // Step-free access is a hard constraint wherever the person must be there: always for a bed or a ride,
  // and for any other service unless the offer comes to them (drop-off, delivery, phone or online).
  const stepFreeNeeded = need.accessibility.some(a => stepFree.has(a));
  const comesToThem = !lodgingOrTransport(aid) && offer.accessibility.includes("no_visit_needed");
  if (stepFreeNeeded && !comesToThem && !offer.accessibility.some(a => a === "ground_floor" || a === "ramp")) return null;
  if (need.accessibility.includes("wheelchair") && transport.has(aid) && !offer.accessibility.includes("wheelchair")) return null;
  if (need.accessibility.some(a => !stepFree.has(a) && !offer.accessibility.includes(a)) && (lodgingOrTransport(aid) || aid === "medical_health")) return null;
  const pets = countsPets(aid) ? ` and ${wanted.pets} ${wanted.pets === 1 ? "pet" : "pets"}` : "";
  const access = !stepFreeNeeded ? "" : comesToThem ? " They come to you, so no stairs are involved." : " Step-free access is required and offered.";
  return `Same ${aid.replaceAll("_", " ")} service in ${destination(need)?.replaceAll("_", " ")}. Room for ${wanted.people} ${wanted.people === 1 ? "person" : "people"}${pets}.${access} Both sides must agree.`;
}

export function matchRecords(records: AidRecord[], prior: Match[] = []): Match[] {
  const byId = new Map(records.map(r => [r.id, r]));
  const matches: Match[] = [];
  const used = new Map<string, { people: number; pets: number }>();
  const matchedNeeds = new Set<string>();
  const reserve = (match: Match) => {
    const wanted = demand(byId.get(match.need_id)!, match.aid_type);
    const key = `${match.offer_id}:${match.aid_type}`;
    const current = used.get(key) ?? { people: 0, pets: 0 };
    used.set(key, { people: current.people + wanted.people, pets: current.pets + wanted.pets });
    matchedNeeds.add(`${match.need_id}:${match.aid_type}`);
    matches.push(match);
  };
  // Keep accepted reservations stable when a higher-urgency request arrives later.
  for (const match of prior.filter(m => m.status === "confirmed" || m.status === "awaiting_consent")) {
    const need = byId.get(match.need_id), offer = byId.get(match.offer_id);
    if (need && offer && eligible(need, offer, match.aid_type)) reserve(match);
  }
  const needs = records.filter(r => r.direction === "need").sort((a, b) => urgencyRank[a.urgency] - urgencyRank[b.urgency] || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const offers = records.filter(r => r.direction === "offer").sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  for (const need of needs) {
    for (const aid of need.aid_types) {
      if (matchedNeeds.has(`${need.id}:${aid}`)) continue;
      for (const offer of offers) {
        const reason = eligible(need, offer, aid);
        if (!reason) continue;
        const id = `match_${createHash("sha256").update(`${need.id}:${offer.id}:${aid}`).digest("hex").slice(0, 20)}`;
        const previous = prior.find(m => m.id === id);
        if (previous?.status === "declined") continue;
        const consumed = used.get(`${offer.id}:${aid}`) ?? { people: 0, pets: 0 };
        const wanted = demand(need, aid);
        if (consumed.people + wanted.people > offer.quantity.people || consumed.pets + wanted.pets > offer.quantity.pets) continue;
        reserve({ id, need_id: need.id, offer_id: offer.id, aid_type: aid, reason, status: "suggested", consent: { need: false, offer: false }, contact_shared: false, contact_sharing_authorized: false });
        break;
      }
    }
  }
  return [...matches, ...prior.filter(m => m.status === "declined")];
}
