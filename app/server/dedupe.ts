import type { AidRecord } from "./model.js";

export function normalized(text: string) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/\b(?:repost|cross.?post|forwarded|update|sms|please share)\b:?/g, "")
    .replace(/\[[^\]]+ removed\]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}
export function isDuplicate(a: AidRecord, b: AidRecord) {
  if (a.household_id && b.household_id && a.household_id !== b.household_id) return false;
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
