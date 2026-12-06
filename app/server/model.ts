import { z } from "zod";

export const aidTypes = [
  "accommodation", "transportation", "accessible_transport", "food_water",
  "supplies_goods", "financial_donation", "in_kind_donation", "volunteer_labour",
  "animal_care", "childcare", "employment", "information_navigation",
  "emotional_social_support", "medical_health", "chronic_care_medication",
  "mobility_disability_support", "equipment_tools", "other",
] as const;
export const languages = ["en", "fr", "pa", "tl", "ar", "es"] as const;
export const parsedSchema = z.object({
  direction: z.enum(["need", "offer", "info"]),
  aid_type: z.enum(aidTypes),
  aid_types: z.array(z.enum(aidTypes)).min(1),
  urgency: z.enum(["immediate", "short_term", "ongoing_recovery"]),
  region_from: z.string().nullable(),
  region_to: z.string().nullable(),
  quantity: z.object({ people: z.number().int().min(1).max(1000), pets: z.number().int().min(0).max(1000) }),
  accessibility: z.array(z.string()),
  time_window: z.string().nullable(),
  lang: z.enum(languages),
  safety_flag: z.enum(["none", "health_critical", "child", "fraud_suspect", "prompt_injection"]),
  confidence: z.number().min(0).max(1),
  needs_human_review: z.boolean(),
  summary_plain: z.string(),
});
export type Parsed = z.infer<typeof parsedSchema>;
export type AidType = Parsed["aid_type"];
export type Language = Parsed["lang"];
export interface AidRecord extends Parsed {
  id: string;
  household_id?: string;
  first_name?: string;
  channel: string;
  redacted_text: string;
  pii_redacted: boolean;
  dedupe_cluster_id: string;
  created_at: string;
  confirmed: boolean;
  source_ids: string[];
  channels: string[];
  parser_mode: "rules" | "azure";
  human_reviewed: boolean;
  /** An explicitly added walkthrough counterpart, eligible only for this request. */
  demo_for?: string;
}
export interface Match {
  id: string;
  need_id: string;
  offer_id: string;
  aid_type: AidType;
  reason: string;
  status: "suggested" | "awaiting_consent" | "confirmed" | "declined";
  consent: { need: boolean; offer: boolean };
  contact_shared: false;
  contact_sharing_authorized: boolean;
  coordinator_override?: string;
}
export interface SeedPost {
  id?: string;
  post_id?: string;
  text: string;
  channel?: string;
  lang?: Language;
  household_id?: string;
  first_name?: string;
  created_at?: string;
}
export interface HouseholdSummary {
  household_id: string;
  first_name: string;
  size: number;
  pets: number;
  accessibility: string[];
  lodging: { status: "ready" | "in_progress" | "done"; host_first_name?: string };
}
