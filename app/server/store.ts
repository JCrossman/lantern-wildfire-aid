import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { isDuplicate } from "./dedupe.js";
import { held, matchRecords } from "./matcher.js";
import { languages, type AidRecord, type AidType, type Parsed, type HouseholdSummary, type Match, type SeedPost } from "./model.js";
import { detectLanguage, parseIntake, type AIConfig, type IntakeOptions } from "./parser.js";
import { redact } from "./privacy.js";

export const seedSchema = z.array(z.object({
  id: z.string().optional(), post_id: z.string().optional(), text: z.string().min(1).max(6000),
  channel: z.string().max(60).optional(), lang: z.enum(languages).optional(),
  household_id: z.string().max(100).optional(), first_name: z.string().max(100).optional(),
  created_at: z.string().datetime().optional(),
}));
export const RECORD_LIMIT = 2000;
export type PassService = "lodging" | "transport" | "food" | "pharmacy" | "pets" | "info" | "support";
const serviceOf: Partial<Record<AidType, PassService>> = {
  accommodation: "lodging", transportation: "transport", accessible_transport: "transport", food_water: "food",
  chronic_care_medication: "pharmacy", medical_health: "pharmacy", animal_care: "pets",
  information_navigation: "info", emotional_social_support: "info",
};
export interface OutcomeService {
  service: PassService; aid_type: AidType;
  status: "human_check" | "requested" | "suggested" | "awaiting_consent" | "confirmed" | "ready";
  /** The other side of a suggested match; a first name only once both sides have agreed. */
  match?: { id?: string; region: string | null; people: number; pets: number; step_free: boolean; first_name?: string;
    reason?: string; demo?: boolean;
    access?: { required: string[]; offered: string[] };
    /** Older tab-cached previews may not include consent details yet. */
    consent?: { need: boolean; offer: boolean } };
}
export interface Outcome {
  record_id: string; direction: AidRecord["direction"]; confirmed: boolean; human_check: boolean; held: boolean;
  services: OutcomeService[]; simulated: true;
  request?: Pick<AidRecord, "region_from" | "region_to" | "quantity" | "accessibility" | "time_window" | "human_reviewed" | "safety_flag" | "redacted_text">;
}
export class RecordLimitError extends Error {
  constructor() { super("Demo record limit reached. Ask a coordinator to reset the scenario."); }
}
export class Store {
  recordLimit = RECORD_LIMIT;
  records: AidRecord[] = [];
  matches: Match[] = [];
  posts = 0;
  households = new Map<string, HouseholdSummary>();
  access = new Map<string, string>();
  audit: { at: string; action: string; record_id: string }[] = [];
  seedSource = "Small local example";
  constructor(public ai: AIConfig = {}) {}

  async intake(post: SeedPost, confirmed = false, rulesOnly = false, takeCall?: () => boolean) {
    return (await this.receive(post, { confirmed, rulesOnly, takeCall })).record!;
  }
  /** Reads one message. A message outside Lantern's job (gate) creates no record and is not counted. */
  async receive(post: SeedPost, options: IntakeOptions & { confirmed?: boolean; rulesOnly?: boolean; takeCall?: () => boolean } = {}) {
    const { confirmed = false, rulesOnly = false, takeCall, ...intakeOptions } = options;
    // Refuse before any AI call when nothing could be dropped to make room.
    if (this.records.length >= this.recordLimit && this.oldestDraft() < 0) throw new RecordLimitError();
    const { parsed, redacted, mode, off_topic, reply_ack } = await parseIntake(post.text, post.lang, rulesOnly ? {} : this.ai, takeCall, intakeOptions);
    if (off_topic) return { off_topic, mode };
    return { record: this.add(post, parsed, redacted, mode, confirmed), reply_ack, mode };
  }
  private add(post: SeedPost, parsed: Parsed, redacted: { text: string; changed: boolean }, mode: AidRecord["parser_mode"], confirmed: boolean, demoFor?: string) {
    const id = randomUUID();
    const record: AidRecord = {
      ...parsed, id, household_id: post.household_id, first_name: post.first_name ? redact(post.first_name).text.split(/\s/)[0] : undefined,
      redacted_text: redacted.text, pii_redacted: redacted.changed,
      channel: redact(post.channel ?? "web").text,
      dedupe_cluster_id: id, created_at: post.created_at ?? new Date().toISOString(), confirmed,
      source_ids: [post.id ?? post.post_id ?? id], channels: [redact(post.channel ?? "web").text],
      parser_mode: mode, human_reviewed: false,
      ...(demoFor ? { demo_for: demoFor } : {}),
    };
    this.posts++;
    // Drafts remain private until confirmed; one household cannot learn another draft by dedupe.
    const duplicate = confirmed && !demoFor ? this.records.find(r => r.confirmed && !r.demo_for && isDuplicate(r, record)) : undefined;
    if (duplicate) {
      duplicate.source_ids.push(...record.source_ids);
      duplicate.channels = [...new Set([...duplicate.channels, record.channel])];
      // A follow-up can only add needs and constraints, or raise a safety flag; it never loosens anything.
      if (duplicate.direction === "need") {
        duplicate.aid_types = [...new Set([...duplicate.aid_types, ...record.aid_types])];
        duplicate.accessibility = [...new Set([...duplicate.accessibility, ...record.accessibility])];
        duplicate.quantity = { people: Math.max(duplicate.quantity.people, record.quantity.people), pets: Math.max(duplicate.quantity.pets, record.quantity.pets) };
        duplicate.region_from ??= record.region_from;
        duplicate.region_to ??= record.region_to;
      }
      if (duplicate.safety_flag === "none" && record.safety_flag !== "none") { duplicate.safety_flag = record.safety_flag; duplicate.human_reviewed = false; }
      duplicate.needs_human_review ||= record.needs_human_review;
      if (record.needs_human_review && !duplicate.human_reviewed) duplicate.human_reviewed = false;
      this.refresh();
      return duplicate;
    }
    this.makeRoom();
    this.records.push(record);
    this.refresh();
    return record;
  }
  private held = new Map<string, number>();
  /** Keeps a draft from being dropped while a change to it is in progress. Call the result when done. */
  hold(id: string) {
    this.held.set(id, (this.held.get(id) ?? 0) + 1);
    return () => {
      const left = this.held.get(id)! - 1;
      if (left) this.held.set(id, left); else this.held.delete(id);
    };
  }
  /** A draft that was never confirmed and is not being changed: private, unmatched and safe to drop. */
  private oldestDraft() { return this.records.findIndex(r => !r.confirmed && !r.household_id && !this.held.has(r.id)); }
  /** At the limit, abandoned drafts give way so that they cannot block new requests. Confirmed records are kept. */
  private makeRoom() {
    if (this.records.length < this.recordLimit) return;
    const index = this.oldestDraft();
    if (index < 0) throw new RecordLimitError();
    const [dropped] = this.records.splice(index, 1);
    this.access.delete(dropped.id);
  }
  refresh() { this.matches = matchRecords(this.records, this.matches); }
  addDemoCounterpart(record: AidRecord, aid: AidType) {
    const direction = record.direction === "offer" ? "need" : "offer";
    const accessibility = [...record.accessibility];
    if (direction === "offer" && accessibility.some(a => a === "walker" || a === "wheelchair")
      && !accessibility.some(a => a === "ground_floor" || a === "ramp")) accessibility.push(aid === "accommodation" ? "ground_floor" : "ramp");
    const text = "Fictional walkthrough example, configured for this request only. Not a real person or available service.";
    return this.add({ text, first_name: direction === "offer" ? "Alex" : "Robin", channel: "walkthrough fixture" }, {
      direction, aid_type: aid, aid_types: [aid], urgency: record.urgency,
      region_from: record.region_from, region_to: record.region_to,
      quantity: { ...record.quantity }, accessibility,
      time_window: record.time_window, lang: "en", safety_flag: "none", confidence: 1,
      needs_human_review: false, summary_plain: text,
    }, { text, changed: false }, "rules", true, record.id);
  }
  log(action: string, record_id: string) {
    this.audit.push({ at: new Date().toISOString(), action, record_id });
    if (this.audit.length > 1000) this.audit.shift();
  }
  board() {
    const records = this.records.filter(r => r.confirmed);
    const active = this.matches.filter(m => m.status !== "declined");
    const review = records.filter(r => r.needs_human_review && !r.human_reviewed);
    const unmatched = records.filter(r => r.direction === "need" && !held(r) && !active.some(m => m.need_id === r.id));
    return {
      records: records.map(record => ({ ...record, source_language: detectLanguage(record.redacted_text) })), matches: this.matches,
      next_actions: [
        ...review.map(r => ({ kind: "review", record_id: r.id, title: "A person needs to check this", reason: r.safety_flag === "none" ? "Some details are unclear." : r.safety_flag.replaceAll("_", " ") })),
        ...active.filter(m => m.status !== "confirmed").map(m => ({ kind: "consent", match_id: m.id, title: "Ask both sides to agree", reason: m.reason })),
        ...unmatched.filter(r => !review.includes(r)).map(r => ({ kind: "unmatched", record_id: r.id, title: "Find a suitable offer", reason: r.summary_plain })),
      ],
      counters: {
        posts_received: this.posts,
        unique_records: records.length,
        duplicates_collapsed: records.reduce((sum, r) => sum + r.source_ids.length - 1, 0),
        suggested_matches: active.filter(m => m.status !== "confirmed").length,
        confirmed_matches: active.filter(m => m.status === "confirmed").length,
        unmatched_needs: unmatched.length, needs_human_review: review.length, held_from_matching: records.filter(held).length,
        channels: new Set(records.flatMap(r => r.channels)).size,
      },
      ai_mode: records.some(r => r.parser_mode === "rules") || !this.ai.endpoint ? "rules" : "azure",
      seed_source: this.seedSource,
      simulated: true,
    };
  }
  /** What a person sees after confirming: each service, where it stands, and only what is safe to share before both sides agree. */
  outcome(record: AidRecord): Outcome {
    const human_check = held(record) || (record.needs_human_review && !record.human_reviewed);
    const services: OutcomeService[] = [];
    for (const aid of record.aid_types) {
      const service = serviceOf[aid] ?? "support";
      if (services.some(s => s.service === service)) continue;
      const match = this.matches.find(m => m.status !== "declined" && m.aid_type === aid && (m.need_id === record.id || m.offer_id === record.id));
      const other = match && this.records.find(r => r.id === (match.need_id === record.id ? match.offer_id : match.need_id));
      services.push({
        service, aid_type: aid,
        status: human_check ? "human_check" : match ? match.status as OutcomeService["status"] : service === "info" ? "ready" : "requested",
        ...(other && !human_check ? { match: {
          id: match!.id, reason: match!.reason, demo: other.demo_for === record.id,
          access: {
            required: (record.direction === "need" ? record : other).accessibility.filter(a => ["wheelchair", "walker", "ground_floor", "ramp"].includes(a)),
            offered: (record.direction === "offer" ? record : other).accessibility.filter(a => ["wheelchair", "walker", "ground_floor", "ramp"].includes(a)),
          },
          region: other.region_to ?? other.region_from, people: other.quantity.people, pets: other.quantity.pets,
          step_free: other.accessibility.some(a => a === "ground_floor" || a === "ramp"),
          consent: { ...match!.consent },
          ...(match!.status === "confirmed" && other.first_name ? { first_name: other.first_name } : {}),
        } } : {}),
      });
    }
    return { record_id: record.id, direction: record.direction, confirmed: record.confirmed, human_check, held: held(record), services, simulated: true,
      request: { region_from: record.region_from, region_to: record.region_to, quantity: { ...record.quantity },
        accessibility: [...record.accessibility], time_window: record.time_window, human_reviewed: record.human_reviewed,
        safety_flag: record.safety_flag, redacted_text: record.redacted_text } };
  }
  summary(id: string): HouseholdSummary | undefined {
    const need = this.records.find(r => r.household_id === id && r.direction === "need" && r.confirmed);
    const household = this.households.get(id);
    if (!need && !household) return;
    const matches = this.matches.filter(m => m.aid_type === "accommodation" && this.records.some(r => r.id === m.need_id && r.household_id === id));
    const confirmed = matches.find(m => m.status === "confirmed");
    const host = this.records.find(r => r.id === confirmed?.offer_id);
    return {
      household_id: id, first_name: household?.first_name ?? need?.first_name ?? "Guest",
      size: need?.quantity.people ?? household!.size, pets: need?.quantity.pets ?? household!.pets,
      accessibility: need?.accessibility ?? household!.accessibility,
      lodging: {
        status: confirmed ? "done" : matches.some(m => m.status !== "declined") ? "in_progress" : "ready",
        ...(confirmed && host?.first_name ? { host_first_name: host.first_name } : {}),
      },
    };
  }
}

export async function loadSeed(store: Store, seedDir?: string) {
  const directory = seedDir ? resolve(seedDir) : resolve(process.cwd(), process.cwd().endsWith("/app") ? "../story/data" : "story/data");
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolve(directory, "posts.json"), "utf8"));
    store.seedSource = "Labelled synthetic wildfire scenario";
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    raw = JSON.parse(await readFile(new URL("../fixtures/posts.json", import.meta.url), "utf8"));
    store.seedSource = "Small local example - full scenario not loaded";
    console.info("Scenario posts not present; loaded the labelled small local example.");
  }
  const posts = seedSchema.parse(Array.isArray(raw) ? raw : z.object({ posts: z.unknown() }).parse(raw).posts);
  for (const post of posts) await store.intake(post, true, true);
  try {
    const rawHouseholds: unknown = JSON.parse(await readFile(resolve(directory, "households.json"), "utf8"));
    const households = z.array(z.object({
      household_id: z.string(), first_name: z.string(), size: z.number(), pets: z.number(), accessibility: z.array(z.string()),
    })).parse(rawHouseholds);
    for (const h of households) store.households.set(h.household_id, { ...h, first_name: redact(h.first_name).text.split(/\s/)[0], lodging: { status: "ready" } });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    console.info("Optional household seed not present; summaries use confirmed intake.");
  }
  return store;
}
