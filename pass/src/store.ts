import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadSeed } from "./seed.js";
import type { Entitlement, Household, PassRecord, Role, State, Tier } from "./types.js";

/** Support a government dispatch can fund. Each one is spent at a matching Lantern Pay partner. */
export const dispatchServices = ["lodging", "groceries", "transport", "pharmacy", "pets"] as const;
export type DispatchService = (typeof dispatchServices)[number];
export interface DispatchHouseholdInput {
  household_id: string;
  program_id: string;
  program_name: string;
  first_name: string;
  lang: "en" | "fr";
  size: number;
  pets: number;
  /** Service-relevant needs a reception desk may see (for example "Step-free room"). Never medical details. */
  accessibility: string[];
  region_from: string;
  services: DispatchService[];
  pin: string;
  claim_secret: string;
}
export type DispatchResult = { household: Household; pass: PassRecord; replayed: boolean } | { conflict: string };
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
/** Dispatched passes last as long as the program's allowances. */
export const dispatchPassDays = 30;

export class PassStore {
  state: State;
  /** Durable mode: called on every change instead of writing the file; the caller commits the state. */
  onChange?: () => void;
  constructor(private seedDir: string, private file?: string, public now = () => Date.now()) {
    const existing = file && existsSync(file);
    this.state = existing ? JSON.parse(readFileSync(file, "utf8")) : loadSeed(seedDir);
    if (!existing) this.save();
  }
  save() {
    if (this.onChange) { this.onChange(); return; }
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.state), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
  reset() { this.state = loadSeed(this.seedDir); this.save(); }
  household(id: string) { return this.state.households.find(h => h.household_id === id); }
  status(pass: PassRecord) {
    return pass.status === "revoked" ? "revoked" : Date.parse(pass.expires_at) <= this.now() ? "expired" : "active";
  }
  find(code: string) {
    return this.state.passes.find(p => p.code === code || p.short_code === code.toUpperCase());
  }
  active(householdId: string) {
    return this.state.passes.find(p => p.household_id === householdId && this.status(p) === "active");
  }
  issue(household: Household, tier: Tier, pin: string, entry: [role: string, actor: string, what: string] = ["holder", "Pass holder", "Created a new pass. Any older pass is now closed."]): PassRecord {
    for (const pass of this.state.passes) if (pass.household_id === household.household_id) pass.status = "revoked";
    const salt = randomBytes(16).toString("hex");
    const short = randomBytes(5).toString("hex").slice(0, 8).toUpperCase();
    const pass: PassRecord = {
      id: randomBytes(16).toString("hex"),
      code: `LP1.${randomBytes(24).toString("base64url")}`,
      short_code: `${short.slice(0, 4)}-${short.slice(4)}`,
      household_id: household.household_id, tier, status: "active",
      expires_at: new Date(this.now() + (household.dispatch ? dispatchPassDays : 7) * 86400000).toISOString(),
    };
    if (this.find(pass.short_code)) return this.issue(household, tier, pin, entry);
    this.state.passes.push(pass);
    this.state.pins[household.household_id] = { salt, hash: scryptSync(pin, salt, 32).toString("hex"), failures: 0, locked_until: 0 };
    household.pass_tier = tier;
    this.log(household, ...entry);
    return pass;
  }
  /**
   * Creates a dispatched household and its pass, once. A retry with the same household id and the same details returns
   * the existing records unchanged (replayed), so a dispatch can be retried without duplicating passes.
   */
  dispatchHousehold(input: DispatchHouseholdInput): DispatchResult {
    const services = [...new Set(input.services)].sort();
    const fingerprint = sha256(JSON.stringify([input.program_id, input.first_name, input.lang, input.size, input.pets, input.accessibility, input.region_from, services, sha256(input.claim_secret)]));
    const existing = this.household(input.household_id);
    if (existing) {
      if (existing.dispatch?.fingerprint !== fingerprint) return { conflict: "This household was already dispatched with different details." };
      const pass = this.active(existing.household_id) ?? this.state.passes.filter(p => p.household_id === existing.household_id).at(-1);
      if (!pass) return { conflict: "This household has no pass on record." };
      return { household: existing, pass, replayed: true };
    }
    const consent: Partial<Record<DispatchService, string[]>> = { lodging: ["reception"], pharmacy: ["pharmacy"] };
    const entitlements: Entitlement[] = services.map(service => ({ service, status: "ready", claimed_count: 0, consented_to_roles: consent[service] ?? [] }));
    entitlements.push({ service: "info", status: "ready", claimed_count: 0, consented_to_roles: [] });
    const at = new Date(this.now()).toISOString();
    const household: Household = {
      household_id: input.household_id, first_name: input.first_name, lang: input.lang, size: input.size, pets: input.pets,
      accessibility: input.accessibility, region_from: input.region_from, region_to: null, pass_tier: "signed_in", entitlements,
      medication_list: [], safe_checkin: { consented: false, audience: [], region: null }, activity_log: [],
      dispatch: { program_id: input.program_id, program_name: input.program_name, created_at: at, fingerprint, claim_hash: sha256(input.claim_secret) },
    };
    this.state.households.push(household);
    const pass = this.issue(household, "signed_in", input.pin, ["government", "Emergency dispatch (simulated)", `${input.program_name} issued this pass for your household.`]);
    return { household, pass, replayed: false };
  }
  /** The dispatched household a delivery link belongs to, if its pass is still active. */
  claim(secret: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) return undefined;
    const hash = Buffer.from(sha256(secret), "hex");
    const household = this.state.households.find(h => h.dispatch && timingSafeEqual(Buffer.from(h.dispatch.claim_hash, "hex"), hash));
    return household && this.active(household.household_id) ? household : undefined;
  }
  /** What a program office may see about its own households: pass state, support status and service scan events. */
  dispatchStatus(householdId: string) {
    const h = this.household(householdId);
    if (!h?.dispatch) return { household_id: householdId, found: false as const };
    const pass = this.active(householdId) ?? this.state.passes.filter(p => p.household_id === householdId).at(-1);
    return {
      household_id: householdId, found: true as const, program_id: h.dispatch.program_id,
      pass: pass ? { status: this.status(pass), tier: pass.tier, short_code: pass.short_code, expires_at: pass.expires_at, replaced: pass.code !== this.state.passes.find(p => p.household_id === householdId)?.code } : null,
      support: h.entitlements.filter(e => e.service !== "info").map(e => ({ service: e.service, status: e.status, claimed_count: e.claimed_count })),
      events: h.activity_log.slice(-25).map(e => ({ at: e.at, role: e.role, actor: e.actor, what: e.what })),
    };
  }
  verifyPin(id: string, pin: string) {
    const record = this.state.pins[id];
    if (!record || !this.active(id)) return { ok: false, attempts_remaining: 0, locked: false };
    if (record.locked_until > this.now()) return { ok: false, attempts_remaining: 0, locked: true };
    if (record.locked_until) { record.failures = 0; record.locked_until = 0; }
    const valid = typeof pin === "string" && /^\d{4}$/.test(pin);
    const ok = valid && timingSafeEqual(scryptSync(pin, record.salt, 32), Buffer.from(record.hash, "hex"));
    if (ok) record.failures = 0;
    else if (++record.failures >= 3) record.locked_until = this.now() + 10 * 60000;
    this.save();
    return { ok, attempts_remaining: Math.max(0, 3 - record.failures), locked: record.locked_until > this.now() };
  }
  log(household: Household, role: string, actor: string, what: string) {
    household.activity_log.push({ role, actor, what, at: new Date(this.now()).toISOString() });
    this.save();
  }
  scope(h: Household, role: Role) {
    const entitlement = (service: string) => h.entitlements.find(e => e.service === service);
    switch (role) {
      case "reception": return { size: h.size, accessibility: h.accessibility, lodging: { status: entitlement("lodging")?.status ?? "not_eligible" } };
      case "food": return { size: h.size, meals: { status: entitlement("food")?.status ?? "not_eligible", claimed_count: entitlement("food")?.claimed_count ?? 0 }, dietary_notes: h.dietary_notes ?? (entitlement("food")?.note ? [entitlement("food")!.note] : []) };
      case "funding": return { identity_verified: h.pass_tier !== "guest", eligibility_verified: h.pass_tier !== "guest", simulated: true, allowances_issued: (entitlement("funding")?.claimed_count ?? 0) > 0 };
      case "pharmacy": return { verified_evacuee: h.pass_tier !== "guest", simulated: true, medication_list: entitlement("pharmacy")?.consented_to_roles.includes("pharmacy") ? h.medication_list.map(m => ({ name: m.name, source: "patient_reported", verified: false })) : [], medical_advice: false };
      case "tracing": return { safe_checkin: h.safe_checkin.consented ? { consented: true, audience: h.safe_checkin.audience, region: h.safe_checkin.region } : { consented: false } };
    }
  }
}
