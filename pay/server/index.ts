import { createApp, reseed, SessionStore, type PayState } from "./app.js";
import { Persister, storeFromEnv } from "./durable.js";
import { createGate, gateConfigFromEnv } from "./gate.js";
import { Ledger } from "./ledger.js";
import { HttpPassClient, MockPassService } from "./passClient.js";
import { loadSeed } from "./seed.js";

const port = Number(process.env.PORT ?? 4003);
const serviceSecret = process.env.SERVICE_SECRET || undefined;
const passUrl = process.env.PASS_URL || "http://localhost:4002";
const gateConfig = gateConfigFromEnv(process.env, serviceSecret);
const mockMode = (process.env.PASS_MOCK as "auto" | "on" | "off") || "auto";
const cap = Number(process.env.PER_TXN_CAP_CENTS ?? 15000);

const mock = new MockPassService();
const pass = new HttpPassClient(passUrl, serviceSecret ?? "", mock, mockMode);
const ledger = new Ledger(pass, { perTxnCapCents: Number.isSafeInteger(cap) && cap > 0 ? cap : 15000 });
const sessions = new SessionStore();
const store = storeFromEnv(process.env);

async function boot() {
  if (!store) {
    // Development and tests: an in-memory ledger reseeded on every start.
    const sources = reseed({ ledger, mock, seedDir: process.env.SEED_DIR });
    return { storage: "memory (resets on restart)", sources, persister: undefined };
  }
  await store.init();
  const persister = new Persister<PayState>(
    store,
    "pay",
    () => ({ ledger: ledger.exportState(), sessions: sessions.export() }),
    (doc) => {
      ledger.importState(doc.ledger);
      sessions.import(doc.sessions);
    },
    { meta: () => ({ service: "lantern-pay", format: "lantern-pay-ledger/1" }) },
  );
  const { seed, sources } = loadSeed(process.env.SEED_DIR);
  mock.load(seed);
  let origin: string;
  if (await persister.load()) {
    origin = `loaded v${persister.version}`;
  } else {
    // First start against an empty database: the seed becomes the first committed ledger, once.
    ledger.load(seed);
    origin = `seeded (${await persister.create()}) v${persister.version}`;
  }
  const added = ledger.ensureMerchants(seed.merchants);
  if (added.length) {
    persister.markDirty();
    await persister.flush();
    origin += `; added partners ${added.join(", ")}`;
  }
  ledger.cfg.effectSink = (fn) => persister.afterCommit(fn);
  persister.start();
  return { storage: `postgres, ${origin}`, sources, persister };
}

const { storage, sources, persister } = await boot();

const app = createApp({
  ledger,
  mock,
  serviceSecret,
  seedDir: process.env.SEED_DIR,
  merchantPasscode: process.env.MERCHANT_PASSCODE,
  govPasscode: process.env.GOV_PASSCODE,
  secureCookies: process.env.NODE_ENV === "production",
  gate: gateConfig ? createGate(gateConfig) : undefined,
  dispatchUrl: gateConfig?.hub || process.env.APP_URL ? new URL("/dispatch", gateConfig?.hub || process.env.APP_URL).href : undefined,
  deskUrl: new URL("/desk", passUrl).href,
  sessions,
  persister,
});

const server = app.listen(port, () => {
  console.log(`lantern-pay listening on :${port} (pass ${passUrl}, mock=${mockMode}, access gate ${gateConfig ? "on" : "off"})`);
  console.log(`storage: ${storage}; seed: ${JSON.stringify(sources)}`);
  if (!serviceSecret) console.warn("SERVICE_SECRET is not set: service-to-service endpoints are disabled.");
  const t = ledger.totals();
  console.log(`invariant_ok=${t.invariant_ok} issued=${t.issued_cents} redeemed=${t.redeemed_cents}`);
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, () => {
    server.close();
    void (persister?.stop() ?? Promise.resolve()).finally(() => store?.close().finally(() => process.exit(0)));
  });
}
