import { allowanceCategories, type Allowance, type Household } from "./types.js";

/** A shared ledger projection for the web pass and both native Wallets. */
export function balanceSummary(household: Pick<Household, "dispatch" | "entitlements">, allowances: Allowance[], now: number) {
  const active = allowances.filter(a => a.status === "active" && Date.parse(a.valid_from) <= now && Date.parse(a.valid_to) > now);
  const categories = allowanceCategories.filter(category => household.dispatch
    ? allowances.some(a => a.category === category) || household.entitlements.some(e => e.service === category)
    : ["groceries", "pharmacy", "fuel"].includes(category) || active.some(a => a.category === category));
  const balances = categories.map(category => ({
    category,
    remaining_cents: active.filter(a => a.category === category).reduce((sum, a) => sum + a.remaining_cents, 0),
  }));
  return { active, balances, total: balances.reduce((sum, balance) => sum + balance.remaining_cents, 0) };
}
