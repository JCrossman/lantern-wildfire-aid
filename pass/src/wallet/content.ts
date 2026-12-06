// Words and amounts shared by both wallets. English only for the prototype. Fictional merchants only.
import { allowanceCategories } from "../types.js";
import type { PassView } from "./types.js";

export const DISCLAIMER = "Prototype for a hackathon. Simulated data. Not a Government of Alberta service.";
export const PASS_TITLE = "Lantern Pass";
export const ORGANIZATION = "Lantern (prototype)";
export const PRIVACY =
  "The code in the QR holds no personal details, balance or address. Staff only see what their role needs. Every scan is logged in your activity log.";

const money = (cents: number): string => {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(cents));
  return `${sign}$${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
};
export { money };

const titleCase = (text: string): string =>
  text.replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());

const serviceNames: Record<string, string> = {
  lodging: "Lodging",
  food: "Meals",
  funding: "Funding",
  pharmacy: "Pharmacy",
  pets: "Pets",
  transport: "Transport",
  safe_checkin: "Safe check-in",
  info: "Information",
  groceries: "Groceries",
  fuel: "Fuel",
};
export const serviceName = (service: string): string => serviceNames[service] ?? titleCase(service);

const statuses: Record<string, string> = {
  ready: "Ready",
  in_progress: "In progress",
  done: "Done",
  not_eligible: "Not eligible",
};
export const statusName = (status: string): string => statuses[status] ?? titleCase(status);

const where: Record<string, string> = {
  groceries: "Northfield Market (simulated). Show this QR at the till and enter your 4-digit PIN.",
  pharmacy: "Riverbend Pharmacy (simulated). Show this QR at the counter.",
  fuel: "Prairie Fuel (simulated). Show this QR at the pump desk.",
  lodging: "Reception centre desk. Show this QR so you do not have to retell your story.",
  food: "Meal service desk at your reception centre.",
  funding: "Funding desk at your reception centre.",
  pets: "Pet care desk at your reception centre.",
  transport: "Transport desk at your reception centre.",
  safe_checkin: "Check-in desk. Say once that you are safe; only the people you chose can see it.",
  info: "Information desk at your reception centre.",
};
export const whereToUse = (service: string): string => where[service] ?? "Show this QR at the service desk.";

// A funded balance is spent at a partner's checkout through Lantern Pay, never claimed at a desk.
const spend: Record<string, string> = {
  lodging: "Pine Lodge (simulated). Show this QR at the front desk and enter your 4-digit PIN.",
  transport: "Ridewell (simulated). Show this QR when you book and enter your 4-digit PIN.",
  pets: "Pine Pet Centre (simulated). Show this QR at the counter and enter your 4-digit PIN.",
  pharmacy: "Riverbend Pharmacy (simulated). Show this QR at the counter and enter your 4-digit PIN.",
};
export const whereToSpend = (category: string): string => spend[category] ?? whereToUse(category);

export const totalBalance = (view: PassView): number => view.balances.reduce((sum, balance) => sum + balance.remaining_cents, 0);

export const orderedBalances = (view: PassView): PassView["balances"] =>
  allowanceCategories.flatMap(category => view.balances.filter(balance => balance.category === category));

/** Nonmonetary services only; a Ready status is not an allowance. */
export function frontEntitlements(view: PassView, max: number): PassView["entitlements"] {
  const rest = view.entitlements.filter((e) => !view.balances.some(b => b.category === e.service));
  const ready = rest.filter((e) => e.status === "ready");
  const others = rest.filter((e) => e.status !== "ready");
  return [...ready, ...others].slice(0, max);
}
