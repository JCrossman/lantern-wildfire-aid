import { fmt } from "./money.js";
import type { Category, DeclineReason } from "./types.js";

export interface DeclineInfo {
  declined: true;
  reason: DeclineReason;
  /** One calm sentence for the cashier. */
  message: string;
  /** What the cashier can say to the customer. */
  say: string;
  /** What the cashier can do next. */
  next: string;
  available_cents?: number;
  attempts_remaining?: number;
  cap_cents?: number;
}

const CATEGORY_WORD: Record<Category, string> = {
  groceries: "groceries",
  pharmacy: "pharmacy items",
  fuel: "fuel",
};

/**
 * Deterministic, calm decline copy. No AI in the money path: the rule decides,
 * these templates only explain.
 */
export function declineInfo(
  reason: DeclineReason,
  ctx: { available_cents?: number; cap_cents?: number; category?: Category; attempts_remaining?: number } = {},
): DeclineInfo {
  const cat = ctx.category ? CATEGORY_WORD[ctx.category] : "this store";
  const avail = ctx.available_cents ?? 0;
  const base = { declined: true as const, reason };
  switch (reason) {
    case "insufficient":
      return {
        ...base,
        available_cents: avail,
        message: `Up to ${fmt(avail)} is available.`,
        say: avail > 0
          ? `Your allowance can cover up to ${fmt(avail)} today. The rest can be paid another way.`
          : "Your allowance has been used up. You can pay another way today.",
        next: avail > 0 ? `Tap "Use ${fmt(avail)}" to split the payment, or change the total.` : "Ask the customer to pay another way.",
      };
    case "over_cap":
      return {
        ...base,
        available_cents: avail,
        cap_cents: ctx.cap_cents,
        message: `The allowance covers up to ${fmt(ctx.cap_cents ?? 0)} per purchase.`,
        say: `Your allowance can cover ${fmt(Math.min(avail, ctx.cap_cents ?? 0))} of this purchase. The rest can be paid another way.`,
        next: `Tap "Use ${fmt(Math.min(avail, ctx.cap_cents ?? 0))}" to split the payment, or change the total.`,
      };
    case "bad_pin":
      return {
        ...base,
        attempts_remaining: ctx.attempts_remaining,
        message: `That PIN didn't match. ${ctx.attempts_remaining ?? 0} ${ctx.attempts_remaining === 1 ? "try" : "tries"} left.`,
        say: "That PIN didn't match. Take your time and try again.",
        next: "Hand the screen back so they can enter their PIN again.",
      };
    case "pin_locked":
      return {
        ...base,
        message: "The PIN is paused for 10 minutes after 3 tries.",
        say: "For your safety, the PIN is paused for 10 minutes. You can pay another way now, or come back later.",
        next: "Ask the customer to pay another way, or try again in 10 minutes.",
      };
    case "unknown_pass":
      return {
        ...base,
        message: "We couldn't find this pass.",
        say: "This pass didn't work here. You can pay another way today. A reception centre can help with the pass.",
        next: "Try scanning again, or type the code shown under the QR.",
      };
    case "holder_check":
      return {
        ...base,
        message: "The customer needs to enter their PIN.",
        say: "This is your printed or saved pass number. Please enter your PIN so we know it's yours.",
        next: "Hand the device to the customer. Don't look at, say or type the PIN for them.",
      };
    case "code_used":
      return {
        ...base,
        message: "This one-time code was already used.",
        say: "That code has already been used. Your pass shows a new code. Please open it and show the new one.",
        next: "Scan the new code on the customer's phone. Nothing was charged.",
      };
    case "code_expired":
      return {
        ...base,
        message: "This one-time code has expired.",
        say: "That code has timed out. Your pass shows a new code. Please open it and show the new one.",
        next: "Scan the new code on the customer's phone. Nothing was charged.",
      };
    case "revoked":
      return {
        ...base,
        message: "This pass can't be used right now.",
        say: "This allowance isn't active right now. A reception centre or 211 can help.",
        next: "Ask the customer to pay another way.",
      };
    case "expired":
      return {
        ...base,
        message: "This allowance is not active today.",
        say: "This allowance is not active today. A reception centre or 211 can help.",
        next: "Ask the customer to pay another way.",
      };
    case "paused_merchant":
      return {
        ...base,
        message: "Lantern Pay is paused for this store (simulated).",
        say: "We can't take the allowance at this store right now. You can pay another way, or use it at another participating store.",
        next: "Ask the customer to pay another way. Your manager can contact the program office.",
      };
    case "wrong_category":
      return {
        ...base,
        message: `This pass has no allowance for ${cat}.`,
        say: `This pass doesn't include an allowance for ${cat}. You can pay another way today.`,
        next: "Ask the customer to pay another way.",
      };
  }
}
