import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Seed } from "./types.js";

const here = dirname(fileURLToPath(import.meta.url));
// server/ in dev, dist/server/ in prod: find the pay/ folder by walking up to package.json.
function payRoot(): string {
  let d = here;
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(d, "package.json"))) return d;
    d = dirname(d);
  }
  return resolve(here, "..");
}

export const PAY_ROOT = payRoot();
const STUB_DIR = join(PAY_ROOT, "seed-stub");

export function seedDirs(seedDir?: string): string[] {
  const c = [seedDir, "./story/data", "../story/data", join(PAY_ROOT, "story/data"), join(PAY_ROOT, "../story/data")];
  return c.filter((d): d is string => !!d).map((d) => resolve(d));
}

function readList<T>(file: string, key: string, dirs: string[]): { items: T[]; from: string } {
  for (const d of [...dirs, STUB_DIR]) {
    const p = join(d, file);
    if (!existsSync(p)) continue;
    const raw = JSON.parse(readFileSync(p, "utf8"));
    const items = Array.isArray(raw) ? raw : Array.isArray(raw?.[key]) ? raw[key] : null;
    if (items) return { items: items as T[], from: p };
  }
  return { items: [], from: "none" };
}

export function loadSeed(seedDir?: string): { seed: Seed; sources: Record<string, string> } {
  const dirs = seedDirs(seedDir);
  const allowances = readList<Seed["allowances"][number]>("allowances.json", "allowances", dirs);
  const merchants = readList<Seed["merchants"][number]>("merchants.json", "merchants", dirs);
  const redemptions = readList<Seed["redemptions"][number]>("redemptions.json", "redemptions", dirs);
  const households = readList<Seed["households"][number]>("households.json", "households", dirs);
  return {
    seed: {
      allowances: allowances.items,
      merchants: merchants.items,
      redemptions: redemptions.items,
      households: households.items.map((h) => ({
        household_id: h.household_id,
        first_name: h.first_name,
        lang: h.lang,
        pass_tier: h.pass_tier,
      })),
    },
    sources: {
      allowances: allowances.from,
      merchants: merchants.from,
      redemptions: redemptions.from,
      households: households.from,
    },
  };
}
