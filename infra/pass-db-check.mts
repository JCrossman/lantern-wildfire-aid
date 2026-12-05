// Checks the Lantern Pass database document against a lossless snapshot; used by pass-lossless.sh.
// Reads DATABASE_URL from the environment and prints only versions, short hashes and counts.
//
//   unwritten DIR  the database has no Pass document, or none written since its import (a snapshot will import)
//   imported DIR   the document is exactly the snapshot in DIR, imported and not written since
//   record DIR     a database-only release: save the document's version and hash to DIR/db-state.json
//   same DIR       the document still has exactly the version and hash recorded in DIR/db-state.json
//
// Run with the app's tsx: app/node_modules/.bin/tsx infra/pass-db-check.mts imported "$LANTERN_PRIVATE_DIR"
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PgDocStore } from "../app/server/durable.js";

const [mode, dir] = process.argv.slice(2);
const url = process.env.DATABASE_URL?.trim();
if (!url || !dir || !["unwritten", "imported", "record", "same"].includes(mode)) {
  console.error("Usage: DATABASE_URL=... pass-db-check.mts unwritten|imported|record|same SNAPSHOT_DIR");
  process.exit(2);
}

type PassDoc = { state: Record<string, unknown>; registrations: { devices?: Record<string, Record<string, string>> } };
const problems: string[] = [];
const short = (pair: unknown) => (typeof pair === "string" ? pair.split(":").map(h => h.slice(0, 12)).join(":") : "none");
const size = (v: unknown) => (Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0);
const counts = (doc: PassDoc) => {
  const devices = doc.registrations?.devices ?? {};
  return `households ${size(doc.state?.households)} passes ${size(doc.state?.passes)} pins ${size(doc.state?.pins)} claims ${size(doc.state?.claims)} wallet passes ${size(devices)} wallet devices ${Object.values(devices).reduce((n, d) => n + size(d), 0)}`;
};

const store = new PgDocStore(url);
try {
  await store.init(); // a new database has no table until the first service boot; same definition the services create
  const found = await store.read<PassDoc>("pass");
  if (mode === "record" || mode === "same") {
    // The document is the source of truth: compare its exact text (key order included) by hash, plus its version.
    if (!found) problems.push("the database has no Pass document");
    else {
      const now = { version: found.version, sha256: createHash("sha256").update(JSON.stringify(found.doc)).digest("hex"), counts: counts(found.doc) };
      console.log(`pass database: v${now.version} ${now.sha256.slice(0, 12)}; ${now.counts}`);
      const file = join(dir, "db-state.json");
      if (mode === "record") writeFileSync(file, JSON.stringify({ ...now, recorded_at: new Date().toISOString() }) + "\n", { mode: 0o600 });
      else {
        const was = JSON.parse(readFileSync(file, "utf8"));
        console.log(`recorded:      v${was.version} ${String(was.sha256).slice(0, 12)}; ${was.counts}`);
        if (was.version !== now.version || was.sha256 !== now.sha256) problems.push("the Pass document changed since it was recorded; writes are not paused");
      }
    }
  } else if (!found) {
    if (mode === "unwritten") console.log("pass database: no document yet; the candidate will import the snapshot");
    else problems.push("the database has no Pass document");
  } else {
    const { version, doc, meta } = found;
    console.log(`pass database: v${version}, imported ${short(meta.imported_sha256)} as v${String(meta.import_version ?? "none")}`);
    if (meta.import_version !== version) problems.push("the database has writes since its import, so it would ignore a snapshot");
    if (mode === "imported") {
      const sha = (f: string) => createHash("sha256").update(readFileSync(join(dir, f))).digest("hex");
      const listed = Object.fromEntries(readFileSync(join(dir, "hashes.txt"), "utf8").trim().split("\n").map(l => l.trim().split(/\s+/).reverse()));
      for (const f of ["pass.json", "wallet-registrations.json"]) if (listed[f] !== sha(f)) problems.push(`the private ${f} does not match the snapshot hashes`);
      if (meta.imported_sha256 !== `${listed["pass.json"]}:${listed["wallet-registrations.json"]}`) problems.push("the database imported a different snapshot");
      const state = JSON.parse(readFileSync(join(dir, "pass.json"), "utf8"));
      const wallet = JSON.parse(readFileSync(join(dir, "wallet-registrations.json"), "utf8") || "{}");
      // Exact text, including key order: Wallet device recency depends on it.
      if (JSON.stringify(doc.state) !== JSON.stringify(state)) problems.push("households, passes or PINs differ from the snapshot");
      if (JSON.stringify(doc.registrations) !== JSON.stringify({ devices: wallet.devices ?? {}, updated: wallet.updated ?? {} })) problems.push("Wallet registrations differ from the snapshot");
      console.log(`pass database counts: ${counts(doc)}`);
    }
  }
} finally {
  await store.close();
}
for (const p of problems) console.error(`ABORT: ${p}`);
process.exit(problems.length ? 1 : 0);
