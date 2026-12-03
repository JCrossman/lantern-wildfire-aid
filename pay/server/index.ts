import { createApp, reseed } from "./app.js";
import { createGate, gateConfigFromEnv } from "./gate.js";
import { Ledger } from "./ledger.js";
import { HttpPassClient, MockPassService } from "./passClient.js";
import { passcodeFromEnv } from "./security.js";

const port = Number(process.env.PORT ?? 4003);
const serviceSecret = process.env.SERVICE_SECRET || undefined;
const passUrl = process.env.PASS_URL || "http://localhost:4002";
const gateConfig = gateConfigFromEnv(process.env, serviceSecret);
const mockMode = (process.env.PASS_MOCK as "auto" | "on" | "off") || "auto";
const cap = Number(process.env.PER_TXN_CAP_CENTS ?? 15000);

const mock = new MockPassService();
const pass = new HttpPassClient(passUrl, serviceSecret ?? "", mock, mockMode);
const ledger = new Ledger(pass, { perTxnCapCents: Number.isSafeInteger(cap) && cap > 0 ? cap : 15000 });
const sources = reseed({ ledger, mock, seedDir: process.env.SEED_DIR });

const app = createApp({
  ledger,
  mock,
  serviceSecret,
  seedDir: process.env.SEED_DIR,
  merchantPasscode: passcodeFromEnv("MERCHANT_PASSCODE"),
  govPasscode: passcodeFromEnv("GOV_PASSCODE"),
  secureCookies: process.env.NODE_ENV === "production",
  gate: gateConfig ? createGate(gateConfig) : undefined,
});

app.listen(port, () => {
  console.log(`lantern-pay listening on :${port} (pass ${passUrl}, mock=${mockMode}, access gate ${gateConfig ? "on" : "off"})`);
  console.log(`seed: ${JSON.stringify(sources)}`);
  if (!serviceSecret) console.warn("SERVICE_SECRET is not set: service-to-service endpoints are disabled.");
  const t = ledger.totals();
  console.log(`invariant_ok=${t.invariant_ok} issued=${t.issued_cents} redeemed=${t.redeemed_cents}`);
});
