export type Category = "groceries" | "pharmacy" | "fuel";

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
  | "insufficient"
  /** A printed, saved or Wallet pass number: the holder must enter their PIN before anything is shown. */
  | "holder_check"
  /** A one-time code from the holder's phone that was already used somewhere else. */
  | "code_used"
  | "code_expired";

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
  /** How the holder presented the pass: a one-time code from their phone, or a static code plus PIN. */
  credential?: "one_time" | "static_pin" | "static";
}

export interface ResolveOptions {
  /** redeem (default) uses up a one-time code and needs the PIN for a static code; lookup does neither. */
  purpose?: "redeem" | "lookup";
  /** Who is using the code, so a retry from the same till is safe. */
  consumer?: string;
  pin?: string;
}

/** Lantern Pass would not release the pass until the holder acts: enter a PIN, or show their next code. */
export class PassRefusal extends Error {
  constructor(public reason: "holder_check" | "bad_pin" | "pin_locked" | "code_used" | "code_expired" | "revoked", public attempts_remaining?: number) {
    super(reason);
  }
}

export interface PinResult {
  ok: boolean;
  attempts_remaining: number;
  locked: boolean;
}

export interface PassClient {
  /** Throws PassRefusal when the holder must act first. */
  resolve(code: string, opts?: ResolveOptions): Promise<ResolveResult | null>;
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
