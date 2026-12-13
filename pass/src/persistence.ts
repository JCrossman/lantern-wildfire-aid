import { existsSync, readFileSync } from "node:fs";
import { Persister, sha256, type DocStore } from "./durable.js";
import type { SessionStore, Session } from "./sessions.js";
import type { PassStore } from "./store.js";
import type { State } from "./types.js";
import type { Registrations, RegistrationState } from "./wallet/registrations.js";

export const passDocKey = "pass";
export const passDocFormat = "lantern-pass/1";
export interface PassDoc { format: typeof passDocFormat; state: State; registrations: RegistrationState; sessions: [string, Session][] }
export interface PassFiles { state: string; wallet: string }
export interface PassParts { store: PassStore; registrations: Registrations; sessions: SessionStore }

/** Reads the legacy file pair a lossless restore writes; null when there is nothing to import. */
export function readPassFiles(files: PassFiles) {
  if (!existsSync(files.state)) return null;
  const state = readFileSync(files.state, "utf8");
  const wallet = existsSync(files.wallet) ? readFileSync(files.wallet, "utf8") : "";
  return { sha: `${sha256(state)}:${sha256(wallet)}`, state: JSON.parse(state) as State, registrations: (wallet ? JSON.parse(wallet) : {}) as Partial<RegistrationState> };
}

/**
 * Puts Lantern Pass state (households, passes, PINs, Wallet registrations, sessions) in one durable document.
 * A file pair from a lossless restore is imported exactly once: it seeds an empty database, and a restaged copy
 * replaces the import only while nothing has been written since. Later writes always win; files are never written.
 */
export async function bootPassPersistence(docStore: DocStore, parts: PassParts, files: PassFiles | null, log = (m: string) => console.log(`[pass storage] ${m}`)) {
  const { store, registrations, sessions } = parts;
  let imported: { sha: string; version: number; at: string } | null = null;
  const persister = new Persister<PassDoc>(docStore, passDocKey,
    () => ({ format: passDocFormat, state: store.state, registrations: registrations.export(), sessions: sessions.export(store.now()) }),
    doc => {
      if (doc.format !== passDocFormat) throw new Error(`Unknown Lantern Pass document format ${String(doc.format)}`);
      store.state = doc.state;
      registrations.import(doc.registrations);
      sessions.import(doc.sessions);
    },
    { meta: () => ({ service: "lantern-pass", format: passDocFormat, ...(imported && { imported_sha256: imported.sha, import_version: imported.version, imported_at: imported.at }) }) });
  await docStore.init();
  const legacy = files ? readPassFiles(files) : null;
  const applyLegacy = () => {
    if (!legacy) return;
    store.state = legacy.state;
    registrations.import(legacy.registrations);
    sessions.import([]);
  };
  const importedFrom = (m: Record<string, unknown>) =>
    typeof m.imported_sha256 === "string" && typeof m.import_version === "number" ? { sha: m.imported_sha256, version: m.import_version, at: String(m.imported_at ?? "") } : null;
  const existing = await persister.load();
  let origin: string;
  if (existing) {
    imported = importedFrom(existing.meta);
    if (!legacy || legacy.sha === imported?.sha) origin = `loaded v${existing.version}`;
    else if (imported && existing.version === imported.version) {
      applyLegacy();
      imported = { sha: legacy.sha, version: existing.version + 1, at: new Date().toISOString() };
      persister.markDirty();
      await persister.flush();
      origin = `re-imported a restaged file snapshot as v${persister.version}`;
    } else {
      origin = `loaded v${existing.version}; ignored a different file snapshot because the database has newer writes`;
      log("WARNING: a restored file snapshot differs from the database, which has newer writes. Kept the database.");
    }
  } else {
    if (legacy) applyLegacy();
    imported = legacy ? { sha: legacy.sha, version: 1, at: new Date().toISOString() } : null;
    const result = await persister.create();
    // Another replica created the document first: keep its import record.
    if (result === "loaded") imported = importedFrom((await docStore.read(passDocKey))?.meta ?? {});
    origin = `${legacy ? "imported the file snapshot" : "seeded"} (${result}) v${persister.version}`;
  }
  const mark = () => persister.markDirty();
  store.onChange = mark;
  registrations.onChange = mark;
  sessions.onChange = mark;
  return { persister, origin };
}
