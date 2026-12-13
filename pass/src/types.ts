export type Tier = "guest" | "signed_in" | "desk_verified";
export const roles = ["reception", "food", "funding", "pharmacy", "tracing"] as const;
export type Role = (typeof roles)[number];
export type Service = "lodging" | "food" | "funding" | "pharmacy" | "pets" | "transport" | "safe_checkin" | "info" | "groceries";
export interface Entitlement {
  service: Service;
  status: "ready" | "in_progress" | "done" | "not_eligible";
  claimed_count: number;
  consented_to_roles: string[];
  note?: string;
}
export interface Household {
  household_id: string;
  first_name: string;
  lang: string;
  size: number;
  pets: number;
  accessibility: string[];
  region_from: string;
  region_to: string | null;
  pass_tier: Tier;
  entitlements: Entitlement[];
  medication_list: { name: string; source: "patient_reported"; verified: false }[];
  safe_checkin: { consented: boolean; audience: string[]; region: string | null };
  activity_log: { role: string; actor: string; what: string; at: string }[];
  dietary_notes?: string[];
  /** Set when government emergency dispatch created this household (synthetic records only). */
  dispatch?: DispatchInfo;
}
/** How a dispatched household was created. The claim secret is stored only as a SHA-256 hash. */
export interface DispatchInfo {
  program_id: string;
  program_name: string;
  created_at: string;
  /** SHA-256 of the household fields that a retry must repeat exactly. */
  fingerprint: string;
  claim_hash: string;
}
export interface Identity {
  identity_id: string;
  display_name: string;
  household_id: string;
}
export interface PassRecord {
  id: string;
  code: string;
  short_code: string;
  household_id: string;
  tier: Tier;
  status: "active" | "revoked";
  expires_at: string;
}
export interface PinRecord {
  salt: string;
  hash: string;
  failures: number;
  locked_until: number;
}
export interface State {
  households: Household[];
  identities: Identity[];
  passes: PassRecord[];
  pins: Record<string, PinRecord>;
  claims: string[];
}
export const allowanceCategories = ["lodging", "groceries", "transport", "pharmacy", "pets", "fuel"] as const;
export type AllowanceCategory = (typeof allowanceCategories)[number];
export interface Allowance {
  allowance_id: string;
  household_id: string;
  category: AllowanceCategory;
  amount_cents: number;
  remaining_cents: number;
  status: "active" | "paused" | "revoked" | "expired";
  valid_from: string;
  valid_to: string;
  issued_by: string;
}
