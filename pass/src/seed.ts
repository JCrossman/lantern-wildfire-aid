import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Household, Identity, State } from "./types.js";

const defaultEntitlements: Household["entitlements"] = [
  { service: "lodging", status: "in_progress", claimed_count: 0, consented_to_roles: ["reception"] },
  { service: "food", status: "ready", claimed_count: 0, consented_to_roles: ["food"], note: "Ask the kitchen about dietary needs." },
  { service: "funding", status: "ready", claimed_count: 0, consented_to_roles: ["funding"] },
  { service: "pharmacy", status: "ready", claimed_count: 0, consented_to_roles: ["pharmacy"] },
  { service: "pets", status: "ready", claimed_count: 0, consented_to_roles: [] },
  { service: "transport", status: "in_progress", claimed_count: 0, consented_to_roles: [] },
  { service: "safe_checkin", status: "ready", claimed_count: 0, consented_to_roles: ["tracing"] },
  { service: "info", status: "ready", claimed_count: 0, consented_to_roles: [] },
  { service: "groceries", status: "ready", claimed_count: 0, consented_to_roles: [] },
];

export function fallbackHouseholds(): Household[] {
  return [
    { household_id: "hh-marguerite", first_name: "Marguerite", size: 2, pets: 1, accessibility: ["ground_floor", "walker"], lang: "en", region_from: "jasper", region_to: "edmonton", pass_tier: "signed_in", entitlements: structuredClone(defaultEntitlements), medication_list: [{ name: "Demo medication - ask the pharmacist", source: "patient_reported", verified: false }], safe_checkin: { consented: true, audience: ["Priya"], region: "edmonton" }, activity_log: [] },
    { household_id: "hh-dale", first_name: "Dale", size: 1, pets: 0, accessibility: [], lang: "en", region_from: "edmonton", region_to: "edmonton", pass_tier: "guest", entitlements: structuredClone(defaultEntitlements).map(e => ({ ...e, status: e.service === "funding" || e.service === "groceries" ? "not_eligible" : e.status })), medication_list: [], safe_checkin: { consented: false, audience: [], region: null }, activity_log: [] },
    { household_id: "hh-samira", first_name: "Samira", size: 3, pets: 0, accessibility: [], lang: "fr", region_from: "jasper", region_to: "edmonton", pass_tier: "signed_in", entitlements: structuredClone(defaultEntitlements), medication_list: [], safe_checkin: { consented: false, audience: [], region: null }, activity_log: [] },
  ];
}

export function loadSeed(seedDir: string): State {
  const householdsPath = resolve(seedDir, "households.json");
  const identitiesPath = resolve(seedDir, "identities.json");
  const households: Household[] = existsSync(householdsPath)
    ? JSON.parse(readFileSync(householdsPath, "utf8"))
    : fallbackHouseholds();
  const identities: Identity[] = existsSync(identitiesPath)
    ? JSON.parse(readFileSync(identitiesPath, "utf8"))
    : households.map((h, i) => ({ identity_id: `demo-${i + 1}`, display_name: i === 0 ? "Priya, helping Marguerite" : h.first_name, household_id: h.household_id }));
  if (!existsSync(householdsPath)) console.warn("Lantern Pass: story seed unavailable; using labelled fictional fallback households.");
  return { households, identities, passes: [], pins: {}, claims: [] };
}
