export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body: unknown = null) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: opts.body === undefined ? { accept: "application/json" } : { "content-type": "application/json", accept: "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    credentials: "same-origin",
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "error", data?.message ?? "Something went wrong. Please try again.", data);
  return data as T;
}

export const fmt = (cents: number) =>
  (cents < 0 ? "-" : "") + "$" + (Math.abs(cents) / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function newKey(prefix = "k"): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return prefix + "-" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** "43.18" | "$43" | "43,18" -> 4318 integer cents, or null. */
export function parseDollars(v: string): number | null {
  const s = v.replace(/[$\s]/g, "").replace(",", ".");
  if (!/^\d{1,5}(\.\d{0,2})?$/.test(s)) return null;
  const [d, c = ""] = s.split(".");
  return Number(d) * 100 + Number((c + "00").slice(0, 2));
}

export const time = (iso: string) => new Date(iso).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" });

export const categoryLabel: Record<string, string> = {
  groceries: "Groceries",
  pharmacy: "Pharmacy",
  fuel: "Fuel",
  lodging: "Lodging",
  transport: "Transport",
  pets: "Pet support",
};

