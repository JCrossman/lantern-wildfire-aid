export type Category = "groceries" | "pharmacy" | "fuel" | "lodging" | "transport" | "pets";

export interface Allowance {
  allowance_id: string;
  household_id: string;
  category: Category;
  amount_cents: number;
  remaining_cents: number;
  /** Balance cancelled by a revoke (additive field; part of the invariant). */
  voided_cents?: number;
  valid_from: string;
  valid_to: string;
  issued_by: string;
  status: "active" | "paused" | "revoked" | "expired";
  /** Emergency dispatch program that created this allowance, when there is one. */
  program_id?: string;
}

export interface Merchant {
  merchant_id: string;
  name: string;
  category: Category;
  store: string;
  region: string;
  status: "active" | "paused";
  lat?: number;
  lng?: number;
}

export type RedemptionStatus = "authorized" | "captured" | "voided" | "declined";

export type DeclineReason =
  | "revoked"
  | "expired"
  | "paused_merchant"
  | "wrong_category"
  | "over_cap"
  | "pin_locked"
  | "bad_pin"
  | "unknown_pass"
  | "insufficient";

export interface Redemption {
  redemption_id: string;
  allowance_id: string;
  merchant_id: string;
  cashier: string;
  amount_cents: number;
  requested_cents: number;
  idempotency_key: string;
  status: RedemptionStatus;
  decline_reason?: DeclineReason;
  at: string;
  void_deadline?: string;
  receipt_no?: string;
  pass_ref: string;
  voided_at?: string;
}

export interface SettlementBatch {
  batch_id: string;
  merchant_id: string;
  redemption_ids: string[];
  total_cents: number;
  status: "pending" | "approved" | "paid";
  reference: string;
  created_at: string;
  approved_at?: string;
  paid_at?: string;
}

export interface Flag {
  flag_id: string;
  rule: "two_merchants" | "repeated_declines";
  pass_ref: string;
  allowance_id?: string;
  merchant_ids: string[];
  count: number;
  at: string;
  explanation: string;
  status: "open" | "reviewed";
}

export interface ResolveResult {
  household_id: string;
  tier: "guest" | "signed_in" | "desk_verified";
  status: "active" | "revoked" | "expired";
  first_name: string;
  lang: string;
}

export interface PinResult {
  ok: boolean;
  attempts_remaining: number;
  locked: boolean;
}

export interface PassClient {
  resolve(code: string): Promise<ResolveResult | null>;
  verifyPin(household_id: string, pin: string): Promise<PinResult>;
  activity(household_id: string, actor: string, what: string, role?: string): Promise<void>;
  walletRefresh(household_id: string): Promise<void>;
  mode(): string;
}

export interface Seed {
  allowances: Allowance[];
  merchants: Merchant[];
  redemptions: Redemption[];
  households: { household_id: string; first_name: string; lang?: string; pass_tier?: string }[];
}
