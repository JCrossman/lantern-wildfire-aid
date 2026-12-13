import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { apnsClient } from "./apns.js";
import { applePassJson, buildApplePass } from "./apple.js";
import { walletConfig } from "./config.js";
import { GoogleWallet } from "./google-api.js";
import { googleClass, googleObject } from "./google.js";
import { balanceSummary } from "../balances.js";
import { allowanceCategories, type Allowance } from "../types.js";
import { createWalletRouter, refreshPass, type PassView, type WalletDeps } from "./index.js";
import { makeFixtures, opensslAvailable, unzip, type Fixtures } from "./test-fixtures.js";

const baseUrl = "https://lantern-pass.example.test";
const secret = "test-service-secret-not-real";
const view: PassView = {
  first_name: "Amira",
  code: "LP1.dGVzdC1vcGFxdWUtY29kZS1ub3QtcmVhbA",
  short_code: "ABCD-2345",
  balances: [
    { category: "pharmacy", remaining_cents: 5000 },
    { category: "groceries", remaining_cents: 20000 },
    { category: "fuel", remaining_cents: 0 },
  ],
  entitlements: [
    { service: "lodging", status: "ready" },
    { service: "pharmacy", status: "ready" },
    { service: "groceries", status: "ready" },
    { service: "food", status: "in_progress" },
  ],
};

let fixtures: Fixtures;
let appleEnv: NodeJS.ProcessEnv;
let googleEnv: NodeJS.ProcessEnv;
const logs: unknown[][] = [];

beforeAll(() => {
  if (!opensslAvailable) return;
  fixtures = makeFixtures();
  appleEnv = {
    WALLET_APPLE_PASS_TYPE_ID: fixtures.passTypeId,
    WALLET_APPLE_TEAM_ID: fixtures.teamId,
    WALLET_APPLE_PASS_CERT: fixtures.certPem,
    WALLET_APPLE_PASS_KEY: fixtures.keyPem,
    WALLET_APPLE_WWDR_CERT: fixtures.wwdrPem,
  };
  googleEnv = { WALLET_GOOGLE_ENABLED: "true", WALLET_GOOGLE_ISSUER_ID: "3388000000000000001", WALLET_GOOGLE_SERVICE_ACCOUNT: fixtures.googleServiceAccount };
});
afterAll(() => fixtures?.cleanup());

beforeEach(() => {
  logs.length = 0;
  for (const method of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, method).mockImplementation((...args) => void logs.push(args));
});
afterEach(() => {
  // Wallet code prints only fixed codes and counts: never a code, a name or a key.
  expect(JSON.stringify(logs)).not.toMatch(/LP1\.|Amira|ABCD-2345|PRIVATE KEY|CERTIFICATE/);
  vi.restoreAllMocks();
});

// A freshly generated fake device token; no real device value is ever used.
const pushToken = randomBytes(32).toString("hex");

const deps = (extra: Partial<WalletDeps> = {}): WalletDeps => ({
  baseUrl,
  getPassView: async (id) => (id === "hh_known" ? view : null),
  fetch: async (url) => Response.json(String(url).endsWith("/token") ? { access_token: "fixture", expires_in: 3600 } : {}),
  ...extra,
});
const appOf = (d: WalletDeps) => express().use("/api/wallet", createWalletRouter(d));

describe.skipIf(!opensslAvailable)("Apple pass", () => {
  const options = () => ({ passTypeId: fixtures.passTypeId, teamId: fixtures.teamId, serial: "hh_known", webService: { url: `${baseUrl}/api/wallet/apple`, token: "t".repeat(43) }, now: new Date("2026-11-28T19:00:00Z") });

  it("shows the category-restricted total, every balance and noncash service separately", () => {
    const json = applePassJson(view, options()) as any;
    expect(json.barcodes).toEqual([{ format: "PKBarcodeFormatQR", message: view.code, messageEncoding: "iso-8859-1", altText: view.short_code }]);
    expect(json.barcodes[0].message).toBe(view.code);
    expect(json.generic.primaryFields[0]).toMatchObject({ value: "$250.00", label: "DEMO TOTAL LEFT / CATEGORY LIMITS" });
    expect(json.generic.headerFields).toEqual([]);
    expect([...json.generic.secondaryFields, ...json.generic.auxiliaryFields].map((f: { label: string; value: string }) => [f.label, f.value]))
      .toEqual([["GROCERIES LEFT", "$200.00"], ["PHARMACY LEFT", "$50.00"], ["FUEL LEFT", "$0.00"], ["LODGING SERVICE", "Ready"]]);
    expect(json.logoText).toBe("Amira");
    expect(json.sharingProhibited).toBe(true);
    expect(json.relevantDate).toBe("2026-11-28T19:00:00Z");
    expect(json.webServiceURL).toBe(`${baseUrl}/api/wallet/apple`);
    expect(json.authenticationToken).toHaveLength(43);
    const back = json.generic.backFields.map((f: any) => `${f.label} ${f.value}`).join("\n");
    expect(back).toContain("Prototype for a hackathon. Simulated data. Not a Government of Alberta service.");
    expect(back).toContain("Northfield Market");
    expect(back).toContain("Riverbend Pharmacy");
  });

  it("links the live web balance from the back of the pass and shows the Google link too", async () => {
    const json = applePassJson(view, { ...options(), webPassUrl: "https://lantern-pass.example.test/pass/hh_known" }) as any;
    const live = json.generic.backFields.find((f: any) => f.key === "live");
    expect(live).toMatchObject({ label: "Live balances", value: "https://lantern-pass.example.test/pass/hh_known" });
    expect((applePassJson(view, options()) as any).generic.backFields.some((f: any) => f.key === "live")).toBe(false);
    const app = appOf(deps({ env: googleEnv, webPassUrl: (id) => `${baseUrl}/pass/${id}` }));
    const response = await request(app).get("/api/wallet/google/hh_known");
    const claims = JSON.parse(Buffer.from(new URL(response.body.save_url).pathname.split("/").pop()!.split(".")[1]!, "base64url").toString());
    expect(claims.payload.genericObjects[0].linksModuleData.uris[0].uri).toBe(`${baseUrl}/pass/hh_known`);
    const insecure = appOf(deps({ env: googleEnv, webPassUrl: () => "http://insecure.example.test/x" }));
    const body = await request(insecure).get("/api/wallet/google/hh_known");
    const noLink = JSON.parse(Buffer.from(new URL(body.body.save_url).pathname.split("/").pop()!.split(".")[1]!, "base64url").toString());
    expect(noLink.payload.genericObjects[0]).not.toHaveProperty("linksModuleData");
  });

  it("keeps personal details out of the barcode and never says Copilot on its own", () => {
    const json = applePassJson(view, options()) as any;
    expect(json.barcodes[0].message).not.toMatch(/Amira|\$|[0-9]{4}-/);
    expect(JSON.stringify(json)).not.toMatch(/\bCopilot\b/);
  });

  it("builds a signed bundle whose manifest matches and whose signature verifies", async () => {
    const config = walletConfig(appleEnv, { baseUrl }).apple!;
    const bundle = unzip(await buildApplePass(view, options(), config));
    expect(Object.keys(bundle).sort()).toEqual(["icon.png", "icon@2x.png", "icon@3x.png", "logo.png", "logo@2x.png", "logo@3x.png", "manifest.json", "pass.json", "signature"]);
    const manifest = JSON.parse(bundle["manifest.json"]!.toString()) as Record<string, string>;
    for (const [name, sha1] of Object.entries(manifest)) {
      const { createHash } = await import("node:crypto");
      expect(createHash("sha1").update(bundle[name]!).digest("hex")).toBe(sha1);
    }
    expect(bundle["icon.png"]!.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFileSync(join(fixtures.dir, "manifest.json"), bundle["manifest.json"]!);
    writeFileSync(join(fixtures.dir, "signature"), bundle["signature"]!);
    // OpenSSL independently verifies the detached CMS signature against the fixture WWDR.
    const out = execFileSync("openssl", ["cms", "-verify", "-inform", "DER", "-in", "signature", "-content", "manifest.json", "-binary", "-CAfile", "ca.pem", "-purpose", "any", "-out", "/dev/null"], { cwd: fixtures.dir, stdio: "pipe" });
    expect(out).toBeDefined();
  });

  it.each([0, 1, 3, 4, 5, 6])("keeps all %i categories on the signed front within Apple's square-QR limits", async count => {
    const balances = allowanceCategories.slice(0, count).map((category, index) => ({ category, remaining_cents: index === 5 ? 0 : (index + 1) * 10000 }));
    const fixture = { ...view, balances };
    const bundle = unzip(await buildApplePass(fixture, options(), walletConfig(appleEnv, { baseUrl }).apple!));
    const pass = JSON.parse(bundle["pass.json"]!.toString());
    const front = [...pass.generic.headerFields, ...pass.generic.secondaryFields, ...pass.generic.auxiliaryFields];
    expect(pass.generic.headerFields.length).toBeLessThanOrEqual(3);
    expect(pass.generic.secondaryFields.length + pass.generic.auxiliaryFields.length).toBeLessThanOrEqual(4);
    expect(front.filter((field: { key: string }) => field.key.startsWith("remaining-"))).toHaveLength(count);
    for (const balance of balances) {
      expect(front.find((field: { key: string }) => field.key === `remaining-${balance.category}`)?.value)
        .toBe(`$${(balance.remaining_cents / 100).toFixed(2)}`);
    }
    expect(pass.generic.primaryFields[0].value).toBe(count ? `$${(balances.reduce((sum, b) => sum + b.remaining_cents, 0) / 100).toFixed(2)}` : "No funded support");
    expect(pass.serialNumber).toBe("hh_known");
    expect(pass.barcodes[0].message).toBe(view.code);
    const config = walletConfig(googleEnv, { baseUrl }).google!;
    const object = googleObject(fixture, config, "hh_known", `${baseUrl}/logo.png`);
    const modules = object.textModulesData as { id: string; body: string }[];
    expect(modules.length).toBeLessThanOrEqual(10);
    const template = JSON.stringify(googleClass(config));
    for (const balance of balances) {
      expect(template).toContain(`object.textModulesData['balance-${balance.category}']`);
      expect(modules.find(module => module.id === `balance-${balance.category}`)?.body).toBe(`$${(balance.remaining_cents / 100).toFixed(2)}`);
    }
  });
});

describe("current ledger projection", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const allowance = (category: Allowance["category"], remaining_cents: number, extra: Partial<Allowance> = {}): Allowance => ({
    allowance_id: `test-${category}`, household_id: "hh_known", category, amount_cents: 100000, remaining_cents,
    status: "active", valid_from: "2026-11-01T00:00:00Z", valid_to: "2027-01-01T00:00:00Z", issued_by: "fixture", ...extra,
  });
  it("includes legacy Fuel zero without inventing cash from Ready services, and sums repeated ledger categories", () => {
    const household = { entitlements: [{ service: "lodging" as const, status: "ready" as const, claimed_count: 0, consented_to_roles: [] }] };
    const summary = balanceSummary(household, [allowance("groceries", 17500), allowance("groceries", 2500), allowance("pharmacy", 5000)], now);
    expect(summary.balances).toEqual([{ category: "groceries", remaining_cents: 20000 }, { category: "pharmacy", remaining_cents: 5000 }, { category: "fuel", remaining_cents: 0 }]);
    expect(summary.total).toBe(25000);
    expect(balanceSummary(household, [], now).total).toBe(0);
  });
  it("excludes inactive/expired/future amounts but retains the program's zero categories after spending", () => {
    const household = { dispatch: { program_id: "test", program_name: "Test", created_at: "", fingerprint: "", claim_hash: "" }, entitlements: [] };
    const ledger = allowanceCategories.map((category, index) => allowance(category, (index + 1) * 10000));
    expect(balanceSummary(household, ledger, now).total).toBe(210000);
    ledger[0]!.remaining_cents -= 5000;
    expect(balanceSummary(household, ledger, now).total).toBe(205000);
    ledger[1]!.status = "paused";
    ledger[2]!.status = "revoked";
    ledger[3]!.valid_to = new Date(now).toISOString();
    ledger[4]!.valid_from = new Date(now + 1).toISOString();
    ledger[5]!.status = "expired";
    expect(balanceSummary(household, ledger, now).balances.map(b => b.remaining_cents)).toEqual([5000, 0, 0, 0, 0, 0]);
  });
});

describe.skipIf(!opensslAvailable)("configuration", () => {
  it("offers nothing native without credentials, with fixed reason codes only", () => {
    const config = walletConfig({}, { baseUrl });
    expect(config.apple).toBeUndefined();
    expect(config.google).toBeUndefined();
    expect(config.problems).toEqual([]);
  });

  it("accepts a matching certificate, key and WWDR", () => {
    const config = walletConfig(appleEnv, { baseUrl });
    expect(config.apple?.passTypeId).toBe(fixtures.passTypeId);
    expect(config.problems).toEqual([]);
  });

  it.each([
    ["key_mismatch", () => ({ WALLET_APPLE_PASS_KEY: fixtures.otherKeyPem })],
    ["certificate_wrong_team", () => ({ WALLET_APPLE_TEAM_ID: "ZZZZZ99999" })],
    ["certificate_wrong_pass_type", () => ({ WALLET_APPLE_PASS_TYPE_ID: "pass.some.other.type" })],
    ["certificate_invalid", () => ({ WALLET_APPLE_PASS_CERT: "not a certificate" })],
    ["wwdr_not_issuer", () => ({ WALLET_APPLE_WWDR_CERT: fixtures.certPem })],
    ["team_id_missing", () => ({ WALLET_APPLE_TEAM_ID: "" })],
  ])("turns Apple off with %s", (reason, change) => {
    const config = walletConfig({ ...appleEnv, ...change() }, { baseUrl });
    expect(config.apple).toBeUndefined();
    expect(config.problems).toEqual([{ platform: "apple", reason }]);
  });

  it("turns Apple off once the certificate has expired", () => {
    const later = new Date(Date.now() + 90 * 24 * 3600 * 1000);
    expect(walletConfig(appleEnv, { baseUrl, now: later }).problems).toEqual([{ platform: "apple", reason: "certificate_expired" }]);
  });

  it("needs an https base URL and, in production, its own token key", () => {
    expect(walletConfig(appleEnv, { baseUrl: "http://localhost:3000" }).problems).toEqual([{ platform: "apple", reason: "base_url_not_https" }]);
    expect(walletConfig({ ...appleEnv, NODE_ENV: "production" }, { baseUrl }).problems).toEqual([{ platform: "apple", reason: "token_key_missing" }]);
    const key = Buffer.alloc(32, 7).toString("base64url");
    expect(walletConfig({ ...appleEnv, NODE_ENV: "production", WALLET_TOKEN_KEY: key }, { baseUrl }).apple).toBeDefined();
  });

  it("keeps Google off unless explicitly enabled and valid", () => {
    expect(walletConfig({ ...googleEnv, WALLET_GOOGLE_ENABLED: "false" }, { baseUrl }).google).toBeUndefined();
    expect(walletConfig(googleEnv, { baseUrl }).google?.issuerId).toBe("3388000000000000001");
    expect(walletConfig({ ...googleEnv, WALLET_GOOGLE_SERVICE_ACCOUNT: "{}" }, { baseUrl }).problems).toEqual([{ platform: "google", reason: "service_account_invalid" }]);
  });
});

describe.skipIf(!opensslAvailable)("router", () => {
  it("hides native actions and answers 503 when no credentials are configured", async () => {
    const app = appOf(deps({ env: {} }));
    expect((await request(app).get("/api/wallet/availability")).body).toEqual({ apple: false, google: false });
    const apple = await request(app).get("/api/wallet/apple/hh_known.pkpass");
    expect(apple.status).toBe(503);
    expect(apple.body).toEqual({ error: "apple_wallet_unavailable" });
    expect((await request(app).get("/api/wallet/google/hh_known")).status).toBe(503);
  });

  it("serves the signed pass behind the household guard", async () => {
    const authorize = vi.fn(async (_req: unknown, id: string) => id === "hh_known");
    const app = appOf(deps({ env: appleEnv, authorize }));
    expect((await request(app).get("/api/wallet/availability")).body).toEqual({ apple: true, google: false });
    const ok = await request(app).get("/api/wallet/apple/hh_known.pkpass").buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(ok.status).toBe(200);
    expect(ok.headers["content-type"]).toContain("application/vnd.apple.pkpass");
    expect(ok.headers["cache-control"]).toBe("no-store");
    const pass = JSON.parse(unzip(ok.body as Buffer)["pass.json"]!.toString());
    expect(pass.barcodes[0].message).toBe(view.code);
    expect(pass.serialNumber).toBe("hh_known");
    expect((await request(app).get("/api/wallet/apple/hh_unknown.pkpass")).status).toBe(403);
    expect((await request(appOf(deps({ env: appleEnv }))).get("/api/wallet/apple/nobody.pkpass")).status).toBe(404);
    expect((await request(appOf(deps({ env: appleEnv, authorize: async () => false }))).get("/api/wallet/apple/hh_known.pkpass")).status).toBe(403);
    expect((await request(appOf(deps({ env: appleEnv, authorize: () => { throw new Error("boom"); } }))).get("/api/wallet/apple/hh_known.pkpass")).status).toBe(403);
    expect((await request(app).get("/api/wallet/apple/bad%20id.pkpass")).status).toBe(400);
  });

  it("returns a Google save link whose pass holds only the code in its barcode", async () => {
    const app = appOf(deps({ env: googleEnv }));
    const response = await request(app).get("/api/wallet/google/hh_known");
    expect(response.status).toBe(200);
    const url = new URL(response.body.save_url);
    expect(url.origin + url.pathname.slice(0, "/gp/v/save/".length)).toBe("https://pay.google.com/gp/v/save/");
    const jwt = url.pathname.split("/").pop()!.split(".");
    const claims = JSON.parse(Buffer.from(jwt[1]!, "base64url").toString());
    expect(claims).toMatchObject({ aud: "google", typ: "savetowallet", origins: [baseUrl] });
    const object = claims.payload.genericObjects[0];
    expect(object.barcode).toEqual({ type: "QR_CODE", value: view.code, alternateText: view.short_code });
    expect(object.classId).toBe("3388000000000000001.lantern_pass_v1");
    expect(object.header.defaultValue.value).toBe("$250.00 total left");
    expect(claims.payload.genericClasses[0].classTemplateInfo.cardTemplateOverride.cardRowTemplateInfos).toHaveLength(2);
    // Google refuses the whole save ("Something went wrong") if it cannot fetch the logo, so it must be a path we serve.
    const logo = new URL(object.logo.sourceUri.uri);
    expect(logo.origin).toBe(baseUrl);
    const served = await request(app).get(logo.pathname);
    expect(served.status).toBe(200);
    expect(served.headers["content-type"]).toBe("image/png");
    const redirect = await request(app).get("/api/wallet/google/hh_known?redirect=1");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toContain("https://pay.google.com/gp/v/save/");
  });

  it("serves a public logo with no personal data", async () => {
    const response = await request(appOf(deps({ env: {} }))).get("/api/wallet/assets/logo.png");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("image/png");
  });

  it("does not return a misleading save link if the existing Google class cannot be updated", async () => {
    const app = appOf(deps({ env: googleEnv, fetch: async url => String(url).endsWith("/token")
      ? Response.json({ access_token: "fixture", expires_in: 3600 }) : new Response("", { status: 403 }) }));
    expect((await request(app).get("/api/wallet/google/hh_known")).status).toBe(503);
    expect(logs).toContainEqual(["Lantern Wallet save:", "rejected"]);
  });
});

describe.skipIf(!opensslAvailable)("balance refresh and the PassKit web service", () => {
  const download = async (app: express.Express) => {
    const response = await request(app).get("/api/wallet/apple/hh_known.pkpass").buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("application/vnd.apple.pkpass");
    return JSON.parse(unzip(response.body as Buffer)["pass.json"]!.toString()) as { authenticationToken: string; passTypeIdentifier: string };
  };
  const auth = (token: string) => ({ Authorization: `ApplePass ${token}` });

  it("registers a device, pushes after a charge, and serves the updated pass", async () => {
    const push = vi.fn(async (_token: string) => "sent" as "sent" | "unregistered");
    let balance = 20000;
    // Fixture certificates are valid from "now", so the clock starts at the real time and only moves forward.
    let clock = new Date();
    const d = deps({
      env: appleEnv,
      serviceSecret: secret,
      apns: { push, close() {} },
      now: () => clock,
      getPassView: async (id) => (id === "hh_known" ? { ...view, balances: [{ category: "groceries", remaining_cents: balance }] } : null),
    });
    const app = appOf(d);
    const pass = await download(app);
    const registrations = `/api/wallet/apple/v1/devices/dev123/registrations/${pass.passTypeIdentifier}`;

    expect((await request(app).post(`${registrations}/hh_known`).send({ pushToken })).status).toBe(401);
    expect((await request(app).post(`${registrations}/hh_known`).set(auth("x".repeat(43))).send({ pushToken })).status).toBe(401);
    expect((await request(app).post(`${registrations}/hh_other`).set(auth(pass.authenticationToken)).send({ pushToken })).status).toBe(401);
    expect((await request(app).post(`${registrations}/hh_known`).set(auth(pass.authenticationToken)).send({ pushToken })).status).toBe(201);
    expect((await request(app).post(`${registrations}/hh_known`).set(auth(pass.authenticationToken)).send({ pushToken })).status).toBe(200);
    expect((await request(app).post(`${registrations}/hh_known`).set(auth(pass.authenticationToken)).send({ pushToken: "not hex!" })).status).toBe(400);
    expect((await request(app).post(`/api/wallet/apple/v1/devices/dev123/registrations/pass.someone.else/hh_known`).set(auth(pass.authenticationToken)).send({ pushToken })).status).toBe(404);

    // The pass's own "updated" tag moves only when a charge refreshes it.
    const first = await request(app).get(registrations);
    expect(first.status).toBe(200);
    expect(first.body.serialNumbers).toEqual(["hh_known"]);
    expect((await request(app).get(`${registrations}?passesUpdatedSince=${first.body.lastUpdated}`)).status).toBe(204);

    balance = 17550;
    clock = new Date(clock.getTime() + 5 * 60_000);
    const refreshed = await request(app).post("/api/wallet/refresh").set("x-lantern-service-secret", secret).send({ household_id: "hh_known" });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body).toEqual({ apple: { devices: 1, pushed: 1 }, google: "skipped" });
    expect(push).toHaveBeenCalledWith(pushToken);

    const changed = await request(app).get(`${registrations}?passesUpdatedSince=${first.body.lastUpdated}`);
    expect(changed.status).toBe(200);
    expect(changed.body.serialNumbers).toEqual(["hh_known"]);

    const fresh = await request(app).get(`/api/wallet/apple/v1/passes/${pass.passTypeIdentifier}/hh_known`).set(auth(pass.authenticationToken)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(fresh.status).toBe(200);
    const updated = JSON.parse(unzip(fresh.body as Buffer)["pass.json"]!.toString());
    expect(updated.generic.primaryFields[0].value).toBe("$175.50");
    expect(updated.barcodes[0].message).toBe(view.code);
    const lastModified = fresh.headers["last-modified"] as string;
    expect((await request(app).get(`/api/wallet/apple/v1/passes/${pass.passTypeIdentifier}/hh_known`).set(auth(pass.authenticationToken)).set("If-Modified-Since", lastModified)).status).toBe(304);
    expect((await request(app).get(`/api/wallet/apple/v1/passes/${pass.passTypeIdentifier}/hh_known`).set(auth("x".repeat(43)))).status).toBe(401);

    // Operators can see that the refresh ran, what APNs said and that the device fetched the new pass, without any id.
    const printed = logs.map((line) => line.join(" "));
    expect(printed).toContain('Lantern Wallet refresh: {"devices":1,"apns":{"sent":1},"google":"skipped"}');
    expect(printed).toContain("Lantern Wallet PassKit: POST devices 201");
    expect(printed).toContain("Lantern Wallet PassKit: GET passes 200");
    expect(printed).toContain("Lantern Wallet PassKit: GET passes 304");
    expect(JSON.stringify(logs)).not.toMatch(new RegExp(`hh_known|dev123|${pushToken}|${pass.authenticationToken}`));

    expect((await request(app).delete(`${registrations}/hh_known`).set(auth(pass.authenticationToken))).status).toBe(200);
    expect((await request(app).get(registrations)).status).toBe(204);
    expect((await request(app).post("/api/wallet/apple/v1/log").send({ logs: ["anything"] })).status).toBe(200);
  });

  it("answers 503 (not 404, not stale funds) while the live ledger is unavailable, so Wallet keeps the pass it has", async () => {
    let live = true;
    const app = appOf(deps({
      env: appleEnv,
      getPassView: async (id) => {
        if (!live) throw new Error("ledger down");
        return id === "hh_known" ? view : null;
      },
    }));
    const pass = await download(app);
    live = false;
    const device = await request(app).get(`/api/wallet/apple/v1/passes/${pass.passTypeIdentifier}/hh_known`).set(auth(pass.authenticationToken));
    expect(device.status).toBe(503);
    expect(device.headers["retry-after"]).toBe("30");
    const fresh = await request(app).get("/api/wallet/apple/hh_known.pkpass");
    expect(fresh.status).toBe(503);
    expect(fresh.body).toEqual({ error: "balance_unavailable" });
    live = true;
    expect((await request(app).get("/api/wallet/apple/nobody.pkpass")).status).toBe(404);
  });

  it("makes a layout deployment fetchable for existing registrations without writing them or changing serial/token/QR", async () => {
    let clock = new Date();
    const d = deps({ env: { ...appleEnv, WALLET_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64url") }, now: () => clock });
    const oldRouter = createWalletRouter(d);
    const oldApp = express().use("/api/wallet", oldRouter);
    const original = await download(oldApp);
    oldRouter.registrations.register("hh_known", "existing", pushToken);
    const previous = oldRouter.registrations.touch("hh_known", clock.getTime(), 0);
    const state = structuredClone(oldRouter.registrations.export());
    clock = new Date(previous + 60000);
    const nextRouter = createWalletRouter(d);
    const save = vi.fn();
    nextRouter.registrations.import(state);
    nextRouter.registrations.onChange = save;
    const app = express().use("/api/wallet", nextRouter);
    const changed = await request(app).get(`/api/wallet/apple/v1/devices/existing/registrations/${original.passTypeIdentifier}?passesUpdatedSince=${previous}`).expect(200);
    expect(changed.body.serialNumbers).toEqual(["hh_known"]);
    const fresh = await request(app).get(`/api/wallet/apple/v1/passes/${original.passTypeIdentifier}/hh_known`)
      .set(auth(original.authenticationToken)).set("If-Modified-Since", new Date(previous).toUTCString())
      .buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      }).expect(200);
    const pass = JSON.parse(unzip(fresh.body as Buffer)["pass.json"]!.toString());
    expect(pass).toMatchObject({ serialNumber: "hh_known", passTypeIdentifier: original.passTypeIdentifier, authenticationToken: original.authenticationToken });
    expect(pass.barcodes[0].message).toBe(view.code);
    expect(pass.generic.primaryFields[0].value).toBe("$250.00");
    expect(nextRouter.registrations.export()).toEqual(state);
    expect(save).not.toHaveBeenCalled();
  });

  it("forgets a device APNs says no longer holds the pass", async () => {
    const d = deps({ env: appleEnv, serviceSecret: secret, apns: { push: async () => "unregistered", close() {} } });
    const app = appOf(d);
    const pass = await download(app);
    const registrations = `/api/wallet/apple/v1/devices/dev9/registrations/${pass.passTypeIdentifier}`;
    await request(app).post(`${registrations}/hh_known`).set(auth(pass.authenticationToken)).send({ pushToken });
    const refreshed = await request(app).post("/api/wallet/refresh").set("x-lantern-service-secret", secret).send({ household_id: "hh_known" });
    expect(refreshed.body.apple).toEqual({ devices: 1, pushed: 0 });
    expect((await request(app).get(registrations)).status).toBe(204);
  });

  it("guards /refresh with the service secret and a valid household id", async () => {
    const app = appOf(deps({ env: {}, serviceSecret: secret }));
    expect((await request(app).post("/api/wallet/refresh").send({ household_id: "hh_known" })).status).toBe(401);
    expect((await request(app).post("/api/wallet/refresh").set("x-lantern-service-secret", "wrong").send({ household_id: "hh_known" })).status).toBe(401);
    expect((await request(app).post("/api/wallet/refresh").set("x-lantern-service-secret", secret).send({ household_id: "../etc" })).status).toBe(400);
    expect((await request(app).post("/api/wallet/refresh").set("x-lantern-service-secret", secret).set("content-type", "application/json").send("{not json")).status).toBe(400);
    expect((await request(appOf(deps({ env: {} }))).post("/api/wallet/refresh").send({ household_id: "hh_known" })).status).toBe(404);
    const ok = await request(app).post("/api/wallet/refresh").set("x-lantern-service-secret", secret).send({ household_id: "hh_known" });
    expect(ok.body).toEqual({ apple: { devices: 0, pushed: 0 }, google: "skipped" });
  });

  it("refreshPass never throws into the caller, even when everything fails", async () => {
    const throwing = deps({ env: { ...appleEnv, ...googleEnv }, getPassView: async () => { throw new Error("db down"); }, fetch: (async () => { throw new Error("offline"); }) as typeof fetch, apns: { push: async () => { throw new Error("apns down"); }, close() {} } });
    const app = appOf(throwing);
    expect(app).toBeDefined();
    await expect(refreshPass("hh_known")).resolves.toEqual({ apple: { devices: 0, pushed: 0 }, google: "error" });
  });
});

describe("APNs push request", () => {
  it("asks Apple for immediate delivery (priority 10) with the Pass Type ID topic and an empty payload", async () => {
    const seen: { headers: http2.IncomingHttpHeaders; body: string }[] = [];
    const server = http2.createServer();
    server.on("stream", (stream, headers) => {
      let body = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => (body += chunk));
      stream.on("end", () => {
        seen.push({ headers, body });
        stream.respond({ ":status": seen.length === 1 ? 200 : 410 });
        stream.end();
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const client = apnsClient({ certPem: "", keyPem: "", topic: "pass.test.lantern", origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    try {
      expect(await client.push(pushToken)).toBe("sent");
      expect(await client.push(pushToken)).toBe("unregistered");
    } finally {
      client.close();
      await new Promise((done) => server.close(done));
    }
    expect(seen[0]!.headers[":method"]).toBe("POST");
    expect(seen[0]!.headers[":path"]).toBe(`/3/device/${pushToken}`);
    expect(seen[0]!.headers["apns-topic"]).toBe("pass.test.lantern");
    expect(seen[0]!.headers["apns-priority"]).toBe("10");
    expect(seen[0]!.headers["apns-push-type"]).toBeUndefined();
    expect(seen[0]!.body).toBe("{}");
  });
});

describe.skipIf(!opensslAvailable)("Google Wallet Objects API", () => {
  const google = () => walletConfig(googleEnv, { baseUrl }).google!;
  const logoUrl = `${baseUrl}/api/wallet/assets/logo.png`;
  const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("creates the class once, then PATCHes the object with the new balance", async () => {
    const calls: { method: string; url: string; body?: any }[] = [];
    const responses = [reply(200, { access_token: "tok", expires_in: 3600 }), reply(404), reply(200), reply(200)];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ method: String(init.method), url: String(url), body: typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : undefined });
      return responses.shift()!;
    }) as unknown as typeof fetch;
    const wallet = new GoogleWallet(google(), logoUrl, fetcher, () => new Date());
    await expect(wallet.update(view, "hh_known")).resolves.toBe("updated");
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "POST", "PATCH"]);
    expect(calls[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(calls[3]!.url).toBe("https://walletobjects.googleapis.com/walletobjects/v1/genericObject/3388000000000000001.lantern_hh_known");
    expect(calls[3]!.body.barcode.value).toBe(view.code);
    expect(calls[3]!.body.logo.sourceUri.uri).toBe(logoUrl);
  });

  it("reports not_saved when the user has not added the pass yet, and rejected on a refusal", async () => {
    const make = (patch: Response) => {
      const responses = [reply(200, { access_token: "tok", expires_in: 3600 }), reply(200), reply(200), patch];
      return new GoogleWallet(google(), logoUrl, (async () => responses.shift()!) as unknown as typeof fetch, () => new Date());
    };
    await expect(make(reply(404)).update(view, "hh_known")).resolves.toBe("not_saved");
    await expect(make(reply(403)).update(view, "hh_known")).resolves.toBe("rejected");
    await expect(make(reply(503)).update(view, "hh_known")).resolves.toBe("error");
  });

  it("patches an existing class template once and preserves the saved object's identity on later spending", async () => {
    const calls: { method: string; path: string; body: unknown }[] = [];
    const wallet = new GoogleWallet(google(), logoUrl, async (url, init) => {
      calls.push({ method: String(init?.method), path: new URL(String(url)).pathname, body: typeof init?.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : undefined });
      return Response.json(String(url).endsWith("/token") ? { access_token: "fixture", expires_in: 3600 } : {});
    }, () => new Date());
    await expect(wallet.update(view, "hh_known")).resolves.toBe("updated");
    await expect(wallet.update({ ...view, balances: [{ category: "groceries", remaining_cents: 17550 }, { category: "pharmacy", remaining_cents: 5000 }, { category: "fuel", remaining_cents: 0 }] }, "hh_known")).resolves.toBe("updated");
    expect(calls.map(c => c.method)).toEqual(["POST", "GET", "PATCH", "PATCH", "PATCH"]);
    expect(calls[2]!.body).toEqual({ classTemplateInfo: googleClass(google()).classTemplateInfo });
    expect(calls[4]!.path).toBe(calls[3]!.path);
    expect(calls[4]!.body).toMatchObject({ id: "3388000000000000001.lantern_hh_known", header: { defaultValue: { value: "$225.50 total left" } }, barcode: { value: view.code } });
  });
});

// Desktop "scan to add": the phone has no owner session, only the install cookie Lantern Pass sets after a fragment-token exchange.
describe.skipIf(!opensslAvailable)("scan-to-add transfer through Lantern Pass (real signed pass)", () => {
  const binary = (pending: request.Test) =>
    pending.buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });

  it("gives a cookie-free phone the owner's signed pass, and the install cookie opens nothing else", async () => {
    const { createApp } = await import("../app.js");
    const { PassStore } = await import("../store.js");
    const store = new PassStore("/missing-test-seeds");
    const getPassView = async (id: string): Promise<PassView | null> => {
      const household = store.household(id);
      const active = store.active(id);
      return household && active
        ? { first_name: household.first_name, code: active.code, short_code: active.short_code, balances: [{ category: "groceries", remaining_cents: 20000 }], entitlements: [] }
        : null;
    };
    const walletRouter = createWalletRouter({ baseUrl, env: { ...appleEnv, ...googleEnv }, getPassView, authorize: (req, id) => wired.walletOwner(req, id) });
    const wired = createApp({ store, serviceSecret: secret, fetcher: async () => { throw new Error("offline in test"); }, walletRouter });
    const app = wired.app;

    const owner = request.agent(app);
    const householdId = (await owner.post("/api/auth/demo").send({ identity_id: "id_priya" }).expect(200)).body.household_id as string;
    const pass = store.issue(store.household(householdId)!, "signed_in", String(1000 + (randomBytes(2).readUInt16BE() % 9000)));
    const other = store.state.households.find((h) => h.household_id !== householdId)!.household_id;
    const minted = await owner.post("/api/wallet/install-transfers").send({ household_id: householdId }).expect(201);
    const token = new URL(minted.body.install_url as string).hash.slice(1);

    // The phone never sees the owner session: it only exchanges the fragment token for the install cookie.
    const exchanged = await request(app).post("/api/wallet/install/exchange").send({ token }).expect(200);
    const setCookie = ([] as string[]).concat(exchanged.headers["set-cookie"] ?? []);
    expect(setCookie).toHaveLength(1);
    const installCookie = setCookie[0]!.split(";")[0]!;

    const download = await binary(request(app).get("/api/wallet/install/apple.pkpass").set("Cookie", installCookie));
    expect(download.status).toBe(200);
    expect(download.headers["content-type"]).toContain("application/vnd.apple.pkpass");
    expect(download.headers["content-disposition"]).toBe('attachment; filename="lantern-pass.pkpass"');
    expect(download.headers["cache-control"]).toBe("no-store");
    const bundle = unzip(download.body as Buffer);
    const passJson = JSON.parse(bundle["pass.json"]!.toString());
    // Same pass as the owner's own download: the checkout QR is the active LP1 code only, serial is the household.
    expect(passJson.barcodes).toHaveLength(1);
    expect(passJson.barcodes[0].message).toBe(pass.code);
    expect(passJson.serialNumber).toBe(householdId);
    expect(JSON.stringify(passJson)).not.toContain(token);
    const { createHash } = await import("node:crypto");
    for (const [name, sha1] of Object.entries(JSON.parse(bundle["manifest.json"]!.toString()) as Record<string, string>)) {
      expect(createHash("sha1").update(bundle[name]!).digest("hex")).toBe(sha1);
    }
    writeFileSync(join(fixtures.dir, "manifest.json"), bundle["manifest.json"]!);
    writeFileSync(join(fixtures.dir, "signature"), bundle["signature"]!);
    execFileSync("openssl", ["cms", "-verify", "-inform", "DER", "-in", "signature", "-content", "manifest.json", "-binary", "-CAfile", "ca.pem", "-purpose", "any", "-out", "/dev/null"], { cwd: fixtures.dir, stdio: "pipe" });

    // With the real (signing) router and Google enabled, the install cookie never authorizes the ordinary routes.
    expect((await request(app).get("/api/wallet/availability")).body).toEqual({ apple: true, google: true });
    await request(app).get(`/api/wallet/apple/${householdId}.pkpass`).set("Cookie", installCookie).expect(403);
    await request(app).get(`/api/wallet/apple/${other}.pkpass`).set("Cookie", installCookie).expect(403);
    await request(app).get(`/api/wallet/google/${householdId}`).set("Cookie", installCookie).expect(403);
    // The owner's normal download is unaffected.
    expect((await binary(owner.get(`/api/wallet/apple/${householdId}.pkpass`))).status).toBe(200);
  });
});
