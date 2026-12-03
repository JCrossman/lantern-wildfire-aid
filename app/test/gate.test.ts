import { readFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/api.js";
import { dispatchService } from "./fake-lantern.js";
import { createGate, gateConfigFromEnv } from "../server/gate.js";
import type { GateConfig } from "../server/gate.js";

const HUB = "https://app.example.test";
const PASS = "https://pass.example.test";
const PAY = "https://pay.example.test";
const PATHS = "https://paths.example.test";
const TOKEN = "Cedar-Lantern-4821";
const KEY = "test-gate-key-0123456789abcdefghijklmnopqrstuv";
const SERVICE_SECRET = "test-service-only-secret";
const BRANDING = /Lantern|Alberta|\bGoA\b/;
const DAY_MS = 24 * 60 * 60_000;

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

function setup(overrides: Partial<GateConfig> = {}) {
  let clock = Date.UTC(2026, 11, 1);
  const config: GateConfig = { token: TOKEN, key: KEY, hub: HUB, origins: [HUB, PASS, PAY, PATHS], serviceSecret: SERVICE_SECRET, now: () => clock, ...overrides };
  const gate = createGate(config);
  const handler: Handler = (req, res) => gate.middleware(req, res, (err) => {
    res.statusCode = err ? 500 : 200;
    res.end(err ? "error" : `passed ${req.method} ${req.url}`);
  });
  const site = (origin: string, proto = "https") => {
    const host = new URL(origin).host;
    return {
      get: (path: string) => request(handler).get(path).set("Host", host).set("X-Forwarded-Proto", proto),
      head: (path: string) => request(handler).head(path).set("Host", host).set("X-Forwarded-Proto", proto),
      post: (path: string) => request(handler).post(path).set("Host", host).set("X-Forwarded-Proto", proto),
      signIn: (token: string, returnTo = `${origin}/`, address = "198.51.100.1") => request(handler).post("/__lantern/access")
        .set("Host", host).set("X-Forwarded-Proto", proto).set("X-Forwarded-For", address).type("form").send({ token, return: returnTo }),
    };
  };
  return { gate, config, handler, site, advance: (ms: number) => { clock += ms; } };
}

const setCookies = (res: request.Response) => (res.headers["set-cookie"] as unknown as string[] | undefined) ?? [];
const cookieOf = (res: request.Response) => setCookies(res)[0]?.split(";")[0] ?? "";
const grantIn = (location: string) => new URL(location).searchParams.get("lantern_access") ?? "";
const nonceOf = (res: request.Response) => /script-src 'nonce-([^']+)'/.exec(res.headers["content-security-policy"])?.[1];

function rawGet(handler: Handler, path: string, headers: Record<string, string>) {
  const server = createServer(handler);
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      const req = httpRequest({ host: "127.0.0.1", port, path, headers }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => { server.close(); resolve({ status: res.statusCode ?? 0, body }); });
      });
      req.on("error", (error) => { server.close(); reject(error); });
      req.end();
    });
  });
}

describe("access gate for visitors without access", () => {
  it("shows the hub's unbranded token form with the full return URL", async () => {
    const { site } = setup();
    const res = await site(HUB).get("/board?view=map").expect(200);
    expect(res.headers["content-type"]).toMatch(/^text\/html/);
    expect(res.text).toContain("<title>Access required</title>");
    expect(res.text).toContain("<h1>Access required</h1>");
    expect(res.text).toContain('type="password"');
    expect(res.text).toContain('name="return" type="hidden" value="https://app.example.test/board?view=map"');
    expect(res.text).not.toMatch(BRANDING);
    expect(res.text).not.toMatch(/https?:\/\/(?!app\.example\.test)/);
    expect(res.headers).toMatchObject({ "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-frame-options": "DENY" });
    expect(res.headers["content-security-policy"]).toContain(`form-action 'self' ${HUB} ${PASS} ${PAY} ${PATHS}`);
    expect(res.text).toContain(`<script nonce="${nonceOf(res)}">`);
    const head = await site(HUB).head("/board").expect(200);
    expect(head.text ?? "").toBe("");
  });

  it("sends other sites' page visits to the hub with the full URL, keeping a local fallback", async () => {
    const { site } = setup();
    for (const path of ["/install?household=7", "/index.html"]) {
      const res = await site(PASS).get(path).expect(200);
      expect(res.text).toContain(`location.replace("${HUB}/__lantern/access?return="+encodeURIComponent(location.href))`);
      expect(res.text).toContain(`<script nonce="${nonceOf(res)}">`);
      expect(res.text).toMatch(/<noscript>.*<form method="post" action="\/__lantern\/access">.*<\/noscript>/s);
      expect(res.text).not.toMatch(BRANDING);
    }
  });

  it("refuses assets, API calls and writes", async () => {
    const { site } = setup();
    await site(PASS).get("/assets/x.js").expect(401);
    const api = await site(PASS).get("/api/foo").expect(401);
    expect(api.headers["content-type"]).toMatch(/^application\/json/);
    expect(api.body).toEqual({ error: "Access token required." });
    await site(HUB).get("/api/board").expect(401);
    await site(HUB).post("/board").send({}).expect(401);
    await site(PAY).post("/api/pay").send({}).expect(401);
  });

  it("lets health checks, service calls and exempt paths through, but not dot-segment tricks", async () => {
    const exempt = (method: string, pathname: string) => pathname.startsWith("/api/wallet/apple/v1/");
    const { site, handler } = setup({ exempt });
    expect((await site(PASS).get("/healthz").expect(200)).text).toBe("passed GET /healthz");
    await site(PASS).get("/api/households").set("x-lantern-service-secret", SERVICE_SECRET).expect(200);
    await site(PASS).get("/api/households").set("x-lantern-service-secret", "wrong-secret").expect(401);
    await site(PASS).post("/api/wallet/apple/v1/log").send({}).expect(200);
    const headers = { Host: "pass.example.test", "X-Forwarded-Proto": "https" };
    for (const path of ["/api/wallet/apple/v1/../../../board", "/api/wallet/apple/v1/%2e%2e/%2e%2e/%2e%2e/board"]) {
      expect((await rawGet(handler, path, headers)).body).not.toContain("passed");
    }
  });
});

describe("access gate sign-in", () => {
  it("accepts the token regardless of case and spaces, and never stores it in the cookie", async () => {
    const { site } = setup();
    const wrong = await site(HUB).signIn("cedar-lantern-0000").expect(401);
    expect(setCookies(wrong)).toEqual([]);
    expect(wrong.text).toContain('role="alert">That access token did not work.');
    expect(wrong.text).not.toContain("cedar-lantern-0000");
    const ok = await site(HUB).signIn("  cEDAR-lantern-4821 \n", `${HUB}/board`).expect(303);
    expect(ok.headers.location).toBe(`${HUB}/board`);
    const [setCookie] = setCookies(ok);
    for (const attribute of ["HttpOnly", "SameSite=Lax", "Max-Age=604800", "Path=/", "Secure"]) expect(setCookie).toContain(`; ${attribute}`);
    const cookie = cookieOf(ok);
    expect(cookie).toMatch(/^lantern_access=/);
    expect(cookie.toLowerCase()).not.toContain("cedar-lantern-4821");
    await site(HUB).get("/board").set("Cookie", `other=1; ${cookie}`).expect(200, "passed GET /board");
    await site(HUB).get("/api/board").set("Cookie", cookie).expect(200);
  });

  it("marks cookies Secure on HTTPS or in production only", async () => {
    expect(setCookies(await setup().site(HUB, "http").signIn(TOKEN).expect(303))[0]).not.toContain("Secure");
    expect(setCookies(await setup({ production: true }).site(HUB, "http").signIn(TOKEN).expect(303))[0]).toContain("; Secure");
  });

  it("returns only to allowlisted origins and carries a grant to another site", async () => {
    const { site } = setup();
    expect((await site(HUB).signIn(TOKEN, "https://evil.example/steal").expect(303)).headers.location).toBe(`${HUB}/`);
    expect((await site(HUB).signIn(TOKEN, "javascript:alert(1)").expect(303)).headers.location).toBe(`${HUB}/`);
    const ok = await site(HUB).signIn(TOKEN, `${PASS}/install?household=7#token`).expect(303);
    expect(ok.headers.location).toMatch(/^https:\/\/pass\.example\.test\/install\?household=7&lantern_access=[\w.-]+#token$/);
    const exchanged = await site(PASS).get(`/install?household=7&lantern_access=${grantIn(ok.headers.location)}&step=2`).expect(303);
    expect(exchanged.headers.location).toBe("/install?household=7&step=2");
    const cookie = cookieOf(exchanged);
    await site(PASS).get("/install").set("Cookie", cookie).expect(200, "passed GET /install");
  });

  it("lets a signed-in hub browser move to another site without signing in again", async () => {
    const { site } = setup();
    const cookie = cookieOf(await site(HUB).signIn(TOKEN).expect(303));
    const returnTo = `${PAY}/shop?a=1#cart`;
    const handoff = await site(HUB).get(`/__lantern/access?return=${encodeURIComponent(returnTo)}`).set("Cookie", cookie).expect(303);
    expect(handoff.headers.location).toMatch(/^https:\/\/pay\.example\.test\/shop\?a=1&lantern_access=[\w.-]+#cart$/);
    expect(setCookies(handoff)).toEqual([]);
    const same = await site(HUB).get(`/__lantern/access?return=${encodeURIComponent(`${HUB}/board`)}`).set("Cookie", cookie).expect(303);
    expect(same.headers.location).toBe(`${HUB}/board`);
    const form = await site(HUB).get(`/__lantern/access?return=${encodeURIComponent(returnTo)}`).expect(200);
    expect(form.text).toContain(`value="${returnTo.replace("&", "&#38;")}"`);
    await site(HUB).post("/__lantern/access").type("form").send({ token: TOKEN }).set("Cookie", cookie).expect(303);
    await request(setup().handler).put("/__lantern/access").set("Host", "app.example.test").expect(405);
  });
});

describe("access gate credentials", () => {
  it("rejects expired, misdirected and tampered grants without bouncing to the hub", async () => {
    const { gate, site, advance } = setup();
    const expectRefused = async (grant: string) => {
      const res = await site(PASS).get(`/install?x=1&lantern_access=${grant}`).expect(200);
      expect(res.headers.location).toBeUndefined();
      expect(setCookies(res)).toEqual([]);
      expect(res.text).toContain("That link has expired. Enter the access token to continue.");
      expect(res.text).toContain('value="https://pass.example.test/install?x=1"');
      expect(res.text).toContain('action="/__lantern/access"');
    };
    await expectRefused(gate.issueGrant(`${PAY}/install`));
    const fresh = gate.issueGrant(`${PASS}/install`);
    const [payload, signature] = fresh.split(".");
    const flipped = signature[10] === "A" ? "B" : "A";
    await expectRefused(`${payload}.${signature.slice(0, 10)}${flipped}${signature.slice(11)}`);
    await expectRefused("not-a-grant");
    advance(121_000);
    await expectRefused(fresh);
    const threeMinutes = gate.issueGrant(`${PASS}/install`, 180);
    advance(170_000);
    await site(PASS).get(`/install?lantern_access=${threeMinutes}`).expect(303);
  });

  it("strips a stale grant for a browser that already has access", async () => {
    const { site } = setup();
    const cookie = cookieOf(await site(PASS).signIn(TOKEN).expect(303));
    const res = await site(PASS).get("/install?lantern_access=stale.grant&x=1").set("Cookie", cookie).expect(303);
    expect(res.headers.location).toBe("/install?x=1");
    expect(setCookies(res)).toEqual([]);
  });

  it("rejects cookies for another host, tampered, expired, or signed with an old token", async () => {
    const { config, site, advance } = setup();
    const hubCookie = cookieOf(await site(HUB).signIn(TOKEN).expect(303));
    await site(PASS).get("/api/households").set("Cookie", hubCookie).expect(401);
    await site(HUB).get("/api/board").set("Cookie", `${hubCookie.slice(0, -2)}xx`).expect(401);
    const rotated = createGate({ ...config, token: "birch-lantern-9000" });
    const res = await request((req: IncomingMessage, out: ServerResponse) => rotated.middleware(req, out, () => out.end("passed")))
      .get("/api/board").set("Host", "app.example.test").set("Cookie", hubCookie);
    expect(res.status).toBe(401);
    await site(HUB).get("/api/board").set("Cookie", hubCookie).expect(200);
    advance(7 * DAY_MS + 1000);
    await site(HUB).get("/api/board").set("Cookie", hubCookie).expect(401);
  });

  it("limits failed attempts per address", async () => {
    const { site, advance } = setup();
    // Addresses a caller puts before the one the proxy appends do not reset the count.
    for (let i = 0; i < 10; i++) await site(HUB).signIn("wrong-token", undefined, `10.9.${i}.1, 203.0.113.5`).expect(401);
    const limited = await site(HUB).signIn(TOKEN, undefined, "203.0.113.5").expect(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect(setCookies(limited)).toEqual([]);
    await site(HUB).signIn(TOKEN, undefined, "203.0.113.6").expect(303);
    advance(15 * 60_000);
    await site(HUB).signIn(TOKEN, undefined, "203.0.113.5").expect(303);
  });

  it("slows guessing from many addresses without locking out the right token", async () => {
    const { site } = setup();
    for (let i = 0; i < 300; i++) await site(HUB).signIn("wrong-token", undefined, `198.18.${i >> 8}.${i & 255}`).expect(401);
    const limited = await site(HUB).signIn("wrong-token", undefined, "203.0.113.7").expect(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    await site(HUB).signIn(TOKEN, undefined, "203.0.113.8").expect(303);
  });
});

describe("gate configuration", () => {
  const origins = `${HUB}, ${PASS},${PAY} ,${PATHS}`;
  it("refuses to start in production without a token and a strong key", () => {
    expect(() => gateConfigFromEnv({ NODE_ENV: "production", LANTERN_GATE_KEY: KEY })).toThrow(/LANTERN_ACCESS_TOKEN/);
    expect(() => gateConfigFromEnv({ NODE_ENV: "production", LANTERN_ACCESS_TOKEN: TOKEN })).toThrow(/LANTERN_GATE_KEY/);
    expect(() => gateConfigFromEnv({ NODE_ENV: "production", LANTERN_ACCESS_TOKEN: TOKEN, LANTERN_GATE_KEY: "short" })).toThrow(/32/);
  });
  it("is off locally without a token and uses an ephemeral key without one", () => {
    expect(gateConfigFromEnv({ LANTERN_GATE_KEY: KEY })).toBeNull();
    const config = gateConfigFromEnv({ LANTERN_ACCESS_TOKEN: TOKEN, LANTERN_GATE_HUB: HUB, LANTERN_GATE_ORIGINS: origins, SERVICE_SECRET: "from-env" }, "from-caller");
    expect(config).toMatchObject({ token: TOKEN, hub: HUB, origins: [HUB, PASS, PAY, PATHS], serviceSecret: "from-caller", production: false });
    expect(config!.key.length).toBeGreaterThanOrEqual(32);
    expect(gateConfigFromEnv({ NODE_ENV: "production", LANTERN_ACCESS_TOKEN: TOKEN, LANTERN_GATE_KEY: KEY, SERVICE_SECRET: "from-env" })).toMatchObject({ key: KEY, serviceSecret: "from-env", production: true });
  });
});

describe("App behind the access gate", () => {
  it("guards pages, assets and APIs, keeps health checks open, and lets a dispatch QR skip the token once", async () => {
    const app = createApp(undefined, { gate: createGate({ token: TOKEN, key: KEY, hub: HUB, origins: [HUB, PASS, PAY, PATHS] }), dispatch: { service: dispatchService().service } });
    const host = new URL(HUB).host;
    const get = (path: string) => request(app).get(path).set("Host", host).set("X-Forwarded-Proto", "https");
    const prompt = await get("/dispatch").expect(200);
    expect(prompt.text).toContain('name="token"');
    expect(prompt.text).not.toMatch(BRANDING);
    expect((await get("/assets/index.js").expect(401)).text).not.toMatch(BRANDING);
    await request(app).post("/api/dispatch/programs").set("Host", host).expect(401);
    await get("/healthz").expect(200);

    const signIn = await request(app).post("/__lantern/access").set("Host", host).set("X-Forwarded-Proto", "https")
      .type("form").send({ token: TOKEN, return: `${HUB}/dispatch` }).expect(303);
    expect(signIn.headers.location).toBe(`${HUB}/dispatch`);
    const cookie = String(signIn.headers["set-cookie"]).split(";")[0];
    const order = { days: 1, delivery: "digital", households: [{ householdId: "PINE-02", services: ["groceries"] }] };
    const dispatched = await request(app).post("/api/dispatch/programs").set("Host", host).set("Cookie", cookie).send(order).expect(201);
    const residentToken = dispatched.body.program.households[0].residentToken;
    const handoff = await request(app).post("/api/dispatch/handoff").set("Host", host).set("X-Forwarded-Proto", "https")
      .set("Cookie", cookie).send({ target: "letter", residentToken }).expect(200);
    const link = new URL(handoff.body.url);
    expect(`${link.origin}${link.pathname}`).toBe(`${HUB}/dispatch/pass/${residentToken}`);

    const phone = await get(`${link.pathname}${link.search}`).expect(303);
    expect(phone.headers.location).toBe(`/dispatch/pass/${residentToken}`);
    expect(String(phone.headers["set-cookie"])).toMatch(/^lantern_access=/);
  });
});

describe("gate copies", () => {
  it("stay identical across the services that ship them", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const hub = read("../server/gate.ts");
    for (const copy of ["../../pass/src/gate.ts", "../../pay/server/gate.ts"]) expect(read(copy), copy).toBe(hub);
  });
});
