import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HttpPassClient, MockPassService } from "../passClient.js";
import { PassRefusal, type Seed } from "../types.js";

// A stand-in for lantern-pass: each test sets the reply for the next call and reads what Pay sent.
let reply: Record<string, { status: number; body: unknown }> = {};
const sent: { path: string; body: Record<string, unknown> }[] = [];
let server: Server;
let base = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      sent.push({ path: req.url ?? "", body: raw ? JSON.parse(raw) : {} });
      const r = reply[req.url ?? ""] ?? { status: 404, body: {} };
      res.writeHead(r.status, { "content-type": "application/json" }).end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

const seed: Seed = {
  households: [
    { household_id: "hh_m", first_name: "Marguerite" },
    { household_id: "hh_t", first_name: "Tomas" },
  ],
  merchants: [],
  allowances: [],
  redemptions: [],
};
let client: HttpPassClient;

beforeEach(() => {
  reply = {};
  sent.length = 0;
  const mock = new MockPassService(() => new Date("2026-11-28T21:40:00Z"));
  mock.load(seed);
  client = new HttpPassClient(base, "test-secret", mock, "auto", 1000);
});

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof PassRefusal) return { reason: e.reason, attempts_remaining: e.attempts_remaining };
    throw e;
  }
  throw new Error("expected a refusal");
};

describe("HttpPassClient.resolve", () => {
  it("sends the purpose, the consumer and the PIN, and returns the holder on success", async () => {
    reply["/api/internal/resolve"] = { status: 200, body: { household_id: "hh_m", tier: "signed_in", status: "active", first_name: "Marguerite", lang: "en", credential: "static_pin" } };
    const r = await client.resolve("DEMO-0200", { consumer: "pay:nf1", pin: "1234" });
    expect(r).toMatchObject({ household_id: "hh_m", credential: "static_pin" });
    expect(sent[0].body).toEqual({ code: "DEMO-0200", purpose: "redeem", consumer: "pay:nf1", pin: "1234" });
    await client.resolve("DEMO-0200", { purpose: "lookup" });
    expect(sent[1].body).toEqual({ code: "DEMO-0200", purpose: "lookup" });
  });

  it("turns each Pass refusal into a reason the cashier can act on", async () => {
    const cases: [number, unknown, string, number?][] = [
      [428, { holder_check: "pin" }, "holder_check"],
      [401, { attempts_remaining: 1, locked: false }, "bad_pin", 1],
      [429, { locked: true }, "pin_locked", 0],
      [409, { code_status: "used" }, "code_used"],
      [410, { code_status: "expired" }, "code_expired"],
      [409, { code_status: "changed" }, "revoked"],
    ];
    for (const [status, body, reason, attempts] of cases) {
      reply["/api/internal/resolve"] = { status, body };
      const r = await refusal(client.resolve("LT1.ABCDEFGHJK", { consumer: "pay:nf1" }));
      expect(r.reason).toBe(reason);
      if (attempts !== undefined) expect(r.attempts_remaining).toBe(attempts);
    }
    reply["/api/internal/resolve"] = { status: 404, body: { code_status: "unknown" } };
    expect(await client.resolve("LT1.ABCDEFGHJK")).toBeNull();
  });

  it("the mock used while Pass is down also needs the holder's PIN for a pass number", async () => {
    reply["/api/internal/resolve"] = { status: 503, body: {} };
    expect((await refusal(client.resolve("TOMA-0002"))).reason).toBe("holder_check");
    expect((await refusal(client.resolve("TOMA-0002", { pin: "0000" }))).reason).toBe("bad_pin");
    expect(await client.resolve("TOMA-0002", { pin: "1234" })).toMatchObject({ household_id: "hh_t", credential: "static_pin" });
    expect(await client.resolve("TOMA-0002", { purpose: "lookup" })).toMatchObject({ household_id: "hh_t", credential: "static" });
  });
});

describe("HttpPassClient.verifyPin while Pass is down", () => {
  it("never checks a household that Pass resolved against the mock's demo PIN", async () => {
    reply["/api/internal/resolve"] = { status: 200, body: { household_id: "hh_m", tier: "signed_in", status: "active", first_name: "Marguerite", lang: "en" } };
    await client.resolve("LT1.ABCDEFGHJK", { consumer: "pay:nf1" });
    reply["/api/internal/verify-pin"] = { status: 503, body: {} };
    expect(await client.verifyPin("hh_m", "1234")).toEqual({ ok: false, attempts_remaining: 0, locked: false });
  });

  it("falls back to the mock only for a household the mock resolved", async () => {
    reply["/api/internal/resolve"] = { status: 503, body: {} };
    reply["/api/internal/verify-pin"] = { status: 503, body: {} };
    expect(await client.verifyPin("hh_t", "1234")).toMatchObject({ ok: false });
    await client.resolve("TOMA-0002", { pin: "1234" });
    expect(await client.verifyPin("hh_t", "1234")).toMatchObject({ ok: true });
  });
});
