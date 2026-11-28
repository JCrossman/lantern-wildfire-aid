import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadSeed } from "./seed.js";
import type { Household, PassRecord, Role, State, Tier } from "./types.js";

export class PassStore {
  state: State;
  constructor(private seedDir: string, private file?: string, public now = () => Date.now()) {
    const existing = file && existsSync(file);
    this.state = existing ? JSON.parse(readFileSync(file, "utf8")) : loadSeed(seedDir);
    if (!existing) this.save();
  }
  save() {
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
  issue(household: Household, tier: Tier, pin: string): PassRecord {
    for (const pass of this.state.passes) if (pass.household_id === household.household_id) pass.status = "revoked";
    const salt = randomBytes(16).toString("hex");
    const short = randomBytes(5).toString("hex").slice(0, 8).toUpperCase();
    const pass: PassRecord = {
      id: randomBytes(16).toString("hex"),
      code: `LP1.${randomBytes(24).toString("base64url")}`,
      short_code: `${short.slice(0, 4)}-${short.slice(4)}`,
      household_id: household.household_id, tier, status: "active",
      expires_at: new Date(this.now() + 7 * 86400000).toISOString(),
    };
    if (this.find(pass.short_code)) return this.issue(household, tier, pin);
    this.state.passes.push(pass);
    this.state.pins[household.household_id] = { salt, hash: scryptSync(pin, salt, 32).toString("hex"), failures: 0, locked_until: 0 };
    household.pass_tier = tier;
    this.log(household, "holder", "Pass holder", "Created a new pass. Any older pass is now closed.");
    return pass;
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
