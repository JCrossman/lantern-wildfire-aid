import type { AidRecord } from "./model.js";

export function normalized(text: string) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/^(?:\s*(?:repost|cross.?post(?:ing)?(?: from [^:]{0,60})?|forwarded|fwd|update|please share)\s*:?\s*)+/u, "")
    .replace(/\b(?:repost|cross.?post|forwarded|update|sms|please share)\b:?/g, "")
    .replace(/\[[^\]]+ removed\]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}
// A later post from the same linked household asking for the same kind of help is a follow-up, not a new request.
export function isFollowUp(a: AidRecord, b: AidRecord) {
  return Boolean(a.household_id && a.household_id === b.household_id) && a.direction === b.direction && a.direction !== "info"
    && a.aid_types.some(aid => b.aid_types.includes(aid));
}
export function isDuplicate(a: AidRecord, b: AidRecord) {
  if (a.household_id && b.household_id && a.household_id !== b.household_id) return false;
  if (isFollowUp(a, b)) return true;
  if (a.first_name && b.first_name && a.first_name !== b.first_name) return false;
  if (a.direction !== b.direction || a.aid_types.slice().sort().join() !== b.aid_types.slice().sort().join()
    || a.region_from !== b.region_from || a.region_to !== b.region_to
    || a.quantity.people !== b.quantity.people || a.quantity.pets !== b.quantity.pets
    || a.accessibility.slice().sort().join() !== b.accessibility.slice().sort().join()
    || a.safety_flag !== b.safety_flag) return false;
  const left = normalized(a.redacted_text), right = normalized(b.redacted_text);
  if (left === right) return true;
  const tokensA = new Set(left.split(" ")), tokensB = new Set(right.split(" "));
  const intersection = [...tokensA].filter(t => tokensB.has(t)).length;
  const similarity = intersection / new Set([...tokensA, ...tokensB]).size;
  return similarity >= 0.86 && tokensA.size >= 8;
}
