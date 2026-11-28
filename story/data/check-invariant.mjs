// Asserts the Lantern ledger invariant on the seed data:  issued = redeemed + remaining + voided
// per allowance and in total, plus basic referential checks. Exit code 1 on any failure.
// Usage: node story/data/check-invariant.mjs [seed-dir]
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = resolve(process.argv[2] ?? dirname(fileURLToPath(import.meta.url)));
const load = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const allowances = load("allowances.json");
const redemptions = load("redemptions.json");
const merchants = load("merchants.json");
const households = load("households.json");

const errors = [];
const fail = (msg) => errors.push(msg);
const isCents = (n) => Number.isSafeInteger(n);
const fmt = (c) => `$${(c / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const hhIds = new Set(households.map((h) => h.household_id));
const merchantById = new Map(merchants.map((m) => [m.merchant_id, m]));
const allowanceById = new Map(allowances.map((a) => [a.allowance_id, a]));
if (hhIds.size !== households.length) fail("duplicate household_id");
if (allowanceById.size !== allowances.length) fail("duplicate allowance_id");
if (new Set(redemptions.map((r) => r.redemption_id)).size !== redemptions.length) fail("duplicate redemption_id");
if (new Set(redemptions.map((r) => r.idempotency_key)).size !== redemptions.length) fail("duplicate idempotency_key");

const redeemedBy = new Map();
for (const r of redemptions) {
  const a = allowanceById.get(r.allowance_id);
  const m = merchantById.get(r.merchant_id);
  if (!a) { fail(`${r.redemption_id}: unknown allowance ${r.allowance_id}`); continue; }
  if (!m) { fail(`${r.redemption_id}: unknown merchant ${r.merchant_id}`); continue; }
  if (!isCents(r.amount_cents) || !isCents(r.requested_cents)) fail(`${r.redemption_id}: amounts must be integer cents`);
  if (r.amount_cents <= 0 || r.amount_cents > r.requested_cents) fail(`${r.redemption_id}: need 0 < amount <= requested`);
  if (a.category !== m.category) fail(`${r.redemption_id}: allowance ${a.category} used at ${m.category} merchant`);
  if (m.status !== "active") fail(`${r.redemption_id}: merchant ${m.merchant_id} is not active`);
  if (Array.isArray(m.cashiers) && !m.cashiers.includes(r.cashier)) fail(`${r.redemption_id}: cashier ${r.cashier} not listed at ${m.merchant_id}`);
  if (r.at < a.valid_from || r.at > a.valid_to) fail(`${r.redemption_id}: outside allowance validity`);
  if (r.status !== "captured") fail(`${r.redemption_id}: seed redemptions must be captured`);
  if (r.status === "captured") redeemedBy.set(a.allowance_id, (redeemedBy.get(a.allowance_id) ?? 0) + r.amount_cents);
}

const passRefOwner = new Map();
let issued = 0, redeemed = 0, remaining = 0, voided = 0;
for (const a of allowances) {
  if (!hhIds.has(a.household_id)) fail(`${a.allowance_id}: unknown household ${a.household_id}`);
  for (const k of ["amount_cents", "remaining_cents"]) if (!isCents(a[k])) fail(`${a.allowance_id}: ${k} must be integer cents`);
  const red = redeemedBy.get(a.allowance_id) ?? 0;
  const v = a.voided_cents ?? 0; // balance forfeited when an allowance is revoked or expires
  if (a.remaining_cents < 0) fail(`${a.allowance_id}: negative remaining`);
  if (a.amount_cents !== red + a.remaining_cents + v) {
    fail(`${a.allowance_id}: issued ${a.amount_cents} != redeemed ${red} + remaining ${a.remaining_cents} + voided ${v}`);
  }
  issued += a.amount_cents; redeemed += red; remaining += a.remaining_cents; voided += v;
}
for (const r of redemptions) {
  const a = allowanceById.get(r.allowance_id);
  if (!a) continue;
  const owner = passRefOwner.get(r.pass_ref);
  if (owner && owner !== a.household_id) fail(`pass_ref ${r.pass_ref} shared by ${owner} and ${a.household_id}`);
  passRefOwner.set(r.pass_ref, a.household_id);
}
if (issued !== redeemed + remaining + voided) fail(`TOTAL: issued ${issued} != redeemed ${redeemed} + remaining ${remaining} + voided ${voided}`);

const marguerite = allowanceById.get("al_marguerite_groceries");
if (!marguerite || marguerite.amount_cents !== 20000 || marguerite.remaining_cents !== 20000) {
  fail("al_marguerite_groceries must be a fresh $200.00 (20000 cents) for the live demo");
}

console.log(`allowances ${allowances.length}, redemptions ${redemptions.length} (all captured), households ${households.length}`);
console.log(`issued ${fmt(issued)} = redeemed ${fmt(redeemed)} + remaining ${fmt(remaining)} + voided ${fmt(voided)}`);
if (errors.length) {
  console.error(`INVARIANT CHECK FAILED (${errors.length})`);
  for (const e of errors) console.error(" - " + e);
  process.exit(1);
}
console.log("OK: issued = redeemed + remaining + voided holds per allowance and in total.");
