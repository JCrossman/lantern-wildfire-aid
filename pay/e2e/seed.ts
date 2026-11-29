import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The scenario's allowances have fixed validity dates. Copy them, moved so the scenario is "today",
// so that the browser journey does not start failing once they expire.
const SCENARIO_NOW = Date.parse("2026-11-28T21:00:00Z");

export function currentSeedDir(): string {
  const source = new URL("../../story/data/allowances.json", import.meta.url);
  const shift = Date.now() - SCENARIO_NOW;
  const move = (iso: string) => new Date(Date.parse(iso) + shift).toISOString();
  const raw = JSON.parse(readFileSync(source, "utf8"));
  const list: { valid_from: string; valid_to: string }[] = Array.isArray(raw) ? raw : raw.allowances;
  const dir = join(tmpdir(), "lantern-pay-e2e-seed");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "allowances.json"), JSON.stringify(list.map((a) => ({ ...a, valid_from: move(a.valid_from), valid_to: move(a.valid_to) }))));
  return dir;
}
