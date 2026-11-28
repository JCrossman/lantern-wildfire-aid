import { createHash } from "node:crypto";
import type { AidRecord, AidType, Match } from "./model.js";

const urgencyRank = { immediate: 0, short_term: 1, ongoing_recovery: 2 };
const stepFree = new Set(["walker", "wheelchair", "ground_floor", "ramp"]);
const destination = (record: AidRecord) => record.region_to ?? record.region_from;
export function eligible(need: AidRecord, offer: AidRecord, aid: AidType): string | null {
  if (!need.confirmed || !offer.confirmed) return null;
  if ((need.needs_human_review && !need.human_reviewed) || (offer.needs_human_review && !offer.human_reviewed)) return null;
  if (need.direction !== "need" || offer.direction !== "offer" || !offer.aid_types.includes(aid)) return null;
  if (!destination(need) || destination(need) !== destination(offer)) return null;
  if (["transportation", "accessible_transport"].includes(aid) && (!need.region_from || need.region_from !== offer.region_from)) return null;
  if (need.quantity.people > offer.quantity.people || need.quantity.pets > offer.quantity.pets) return null;
  if (need.accessibility.some(a => stepFree.has(a)) && !offer.accessibility.some(a => a === "ground_floor" || a === "ramp")) return null;
  if (need.accessibility.includes("wheelchair") && ["transportation", "accessible_transport"].includes(aid) && !offer.accessibility.includes("wheelchair")) return null;
  if (need.accessibility.some(a => !stepFree.has(a) && !offer.accessibility.includes(a))) return null;
  return `Same ${aid.replaceAll("_", " ")} service in ${destination(need)?.replaceAll("_", " ")}. Space for ${need.quantity.people} ${need.quantity.people === 1 ? "person" : "people"} and ${need.quantity.pets} ${need.quantity.pets === 1 ? "pet" : "pets"}.${need.accessibility.some(a => stepFree.has(a)) ? " Step-free access is required and offered." : ""} Both sides must agree.`;
}

export function matchRecords(records: AidRecord[], prior: Match[] = []): Match[] {
  const byId = new Map(records.map(r => [r.id, r]));
  const matches: Match[] = [];
  const used = new Map<string, { people: number; pets: number }>();
  const matchedNeeds = new Set<string>();
  const reserve = (match: Match) => {
    const need = byId.get(match.need_id)!;
    const key = `${match.offer_id}:${match.aid_type}`;
    const current = used.get(key) ?? { people: 0, pets: 0 };
    used.set(key, { people: current.people + need.quantity.people, pets: current.pets + need.quantity.pets });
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
        if (consumed.people + need.quantity.people > offer.quantity.people || consumed.pets + need.quantity.pets > offer.quantity.pets) continue;
        reserve({ id, need_id: need.id, offer_id: offer.id, aid_type: aid, reason, status: "suggested", consent: { need: false, offer: false }, contact_shared: false, contact_sharing_authorized: false });
        break;
      }
    }
  }
  return [...matches, ...prior.filter(m => m.status === "declined")];
}
