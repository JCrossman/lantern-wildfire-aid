import jsQR from "jsqr";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/api.js";
import { createDispatchStore, DISPATCH_LIMITS, PROGRAM_HEADER } from "../server/dispatch.js";
import { allHouseholds, allocation } from "../shared/dispatch-model.js";

/** Rasterises the qrcode package's SVG (one stroked path of 1-unit runs) and decodes it like a camera would. */
function decodeSvg(svg: string) {
  const size = Number(/viewBox="0 0 (\d+)/.exec(svg)![1]);
  const path = /stroke="#000000" d="([^"]+)"/.exec(svg)![1];
  const scale = 4, width = size * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  let x = 0, y = 0;
  for (const [, command, a, b] of path.matchAll(/([Mmh])([\d.-]+)(?: ([\d.-]+))?/g)) {
    if (command === "M") { x = Number(a); y = Number(b); continue; }
    if (command === "m") { x += Number(a); y += Number(b); continue; }
    for (let column = x; column < x + Number(a); column++) for (let i = 0; i < scale; i++) for (let j = 0; j < scale; j++) {
      const offset = ((Math.floor(y) * scale + i) * width + column * scale + j) * 4;
      pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 0;
    }
    x += Number(a);
  }
  return jsQR(pixels, width, width)?.data;
}

const maya = allHouseholds.find(h => h.id === "PINE-01")!;
async function program(app: ReturnType<typeof createApp>) {
  const { body } = await request(app).post("/api/dispatch/programs").expect(201);
  return body.programId as string;
}
async function issueMaya(app: ReturnType<typeof createApp>, id: string) {
  const { body } = await request(app).post("/api/dispatch/program/passes").set(PROGRAM_HEADER, id)
    .send({ days: 3, delivery: "assisted", households: [{ householdId: "PINE-01", services: ["lodging", "groceries", "health"] }, { householdId: "PINE-02", services: ["groceries"] }] }).expect(201);
  return body.program.passes[0];
}

describe("server-backed synthetic dispatch passes", () => {
  it("keeps programs separate and recomputes every amount on the server", async () => {
    const app = createApp();
    const a = await program(app), b = await program(app);
    const pass = await issueMaya(app, a);
    const expected = allocation(maya, 3, ["lodging", "groceries", "health"]);
    expect(pass).toMatchObject({ householdId: "PINE-01", firstName: "Maya", delivery: "assisted" });
    expect(pass.code).toMatch(/^DEMO-PINE-01-[A-Z0-9]{4}$/);
    expect(pass.services.map((s: { id: string; allocated: number }) => [s.id, s.allocated])).toEqual([["lodging", expected.lodging], ["groceries", expected.groceries], ["health", expected.health]]);
    expect((await request(app).get("/api/dispatch/program").set(PROGRAM_HEADER, a)).body.totals).toMatchObject({ issued: 87000 + 42000, spent: 0 });
    expect((await request(app).get("/api/dispatch/program").set(PROGRAM_HEADER, b)).body.passes).toEqual([]);
    await request(app).get("/api/dispatch/program").expect(404);
    await request(app).get("/api/dispatch/program").set(PROGRAM_HEADER, "not-a-real-program-id-000").expect(404);

    const send = (households: unknown, days = 3) => request(app).post("/api/dispatch/program/passes").set(PROGRAM_HEADER, b).send({ days, delivery: "digital", households });
    await send([{ householdId: "PINE-01", services: ["lodging"], amounts: { lodging: 99999999 } }]).expect(201);
    expect((await request(app).get("/api/dispatch/program").set(PROGRAM_HEADER, b)).body.passes[0].services[0].allocated).toBe(54000);
    await send([{ householdId: "PINE-01", services: ["groceries"] }]).expect(409);
    await send([{ householdId: "NOWHERE-01", services: ["lodging"] }]).expect(400);
    await send([{ householdId: "PINE-03", services: [] }]).expect(400);
    await send([{ householdId: "PINE-03", services: ["lodging"] }], 8).expect(400);
    await send([]).expect(400);
    await send([...allHouseholds, maya].map(h => ({ householdId: h.id, services: ["lodging"] }))).expect(400);
  });

  it("gives the resident a scannable pass without needs, and providers one service balance only", async () => {
    const app = createApp();
    const id = await program(app);
    const { residentToken, code } = await issueMaya(app, id);
    const resident = await request(app).get(`/api/dispatch/passes/${residentToken}`).expect(200);
    const scanned = decodeSvg(resident.body.qrSvg);
    expect(scanned).toMatch(/^LD1\.[A-Za-z0-9_-]{24}$/);
    expect(resident.body.services.map((s: { id: string }) => s.id)).toEqual(["lodging", "groceries", "health"]);
    const text = JSON.stringify(resident.body);
    for (const sensitive of ["oxygen", "concentrator", "evacuation", "assembly", "clinical", scanned!.slice(4), "location"]) expect(text).not.toContain(sensitive);

    const scan = await request(app).post("/api/dispatch/scan").send({ value: scanned, service: "groceries" }).expect(200);
    expect(scan.body).toEqual({ code, service: "groceries", serviceLabel: "Food & essentials", provider: "Northfield Market", allocated: 21000, available: 21000 });
    expect((await request(app).post("/api/dispatch/scan").send({ value: ` ${code.slice(5).toLowerCase()} `, service: "lodging" }).expect(200)).body.available).toBe(54000);
    expect((await request(app).post("/api/dispatch/scan").send({ value: residentToken, service: "lodging" })).status).toBe(404);

    await request(app).post("/api/dispatch/redeem").send({ value: scanned, service: "groceries", amount: "43.18" }).expect(400);
    expect((await request(app).post("/api/dispatch/redeem").send({ value: scanned, service: "groceries", amount: "999", holderConfirmed: true }).expect(400)).body.error).toContain("Only $210.00");
    await request(app).post("/api/dispatch/redeem").send({ value: scanned, service: "pets", amount: "5", holderConfirmed: true }).expect(400);
    for (const amount of ["", "0", "-1", "NaN", "1e2", "1.001", "0.001", "300", "12,50"]) {
      await request(app).post("/api/dispatch/redeem").send({ value: scanned, service: "groceries", amount, holderConfirmed: true }).expect(400);
    }
    const redeemed = await request(app).post("/api/dispatch/redeem").send({ value: scanned, service: "groceries", amount: "43.18", holderConfirmed: true }).expect(201);
    expect(redeemed.body).toMatchObject({ available: 16682, allocated: 21000 });

    const after = (await request(app).get(`/api/dispatch/passes/${residentToken}`)).body;
    expect(after.services.find((s: { id: string }) => s.id === "groceries")).toMatchObject({ spent: 4318, available: 16682 });
    expect(after.events).toEqual([expect.objectContaining({ provider: "Northfield Market", serviceLabel: "Food & essentials", amount: 4318 })]);
    const view = (await request(app).get("/api/dispatch/program").set(PROGRAM_HEADER, id)).body;
    expect(view.events).toHaveLength(1);
    expect(view.totals).toMatchObject({ issued: 129000, spent: 4318, available: 129000 - 4318 });
    expect(view.totals.byService.find((s: { id: string }) => s.id === "groceries")).toMatchObject({ allocated: 63000, spent: 4318, available: 63000 - 4318 });

    await request(app).delete("/api/dispatch/program").set(PROGRAM_HEADER, id).expect(204);
    await request(app).get(`/api/dispatch/passes/${residentToken}`).expect(404);
    await request(app).post("/api/dispatch/scan").send({ value: scanned, service: "groceries" }).expect(404);
  });

  it("rate-limits unknown codes and builds handoff QR links without pass secrets", async () => {
    const app = createApp(undefined, { dispatch: { publicUrl: "https://lantern.example/", handoff: url => `${url}?grant=demo` } });
    const id = await program(app);
    const { residentToken } = await issueMaya(app, id);
    const provider = await request(app).post("/api/dispatch/handoff").send({ target: "provider" }).expect(200);
    expect(provider.body.url).toBe("https://lantern.example/dispatch/provider?grant=demo");
    expect(decodeSvg(provider.body.qrSvg)).toBe(provider.body.url);
    expect((await request(app).post("/api/dispatch/handoff").send({ target: "pass", residentToken }).expect(200)).body.url).toBe(`https://lantern.example/dispatch/pass/${residentToken}?grant=demo`);
    await request(app).post("/api/dispatch/handoff").send({ target: "pass", residentToken: "missing-token-aaaaaaaaaaaa" }).expect(404);
    for (let i = 0; i < 30; i++) await request(app).post("/api/dispatch/scan").send({ value: "DEMO-PINE-01-ZZZZ", service: "lodging" }).expect(404);
    await request(app).post("/api/dispatch/scan").send({ value: "DEMO-PINE-01-ZZZZ", service: "lodging" }).expect(429);
  });

  it("lets a shared demo network start many programs before limiting one connection", async () => {
    const app = createApp();
    for (let i = 0; i < DISPATCH_LIMITS.programsPerConnection; i++) await program(app);
    const limited = await request(app).post("/api/dispatch/programs").expect(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("caps and expires demo programs", () => {
    let clock = 0;
    const store = createDispatchStore({ now: () => clock });
    const first = store.createProgram();
    for (let i = 1; i < DISPATCH_LIMITS.programs; i++) { clock++; store.createProgram(); }
    expect(store.size()).toBe(DISPATCH_LIMITS.programs);
    store.createProgram();
    expect(store.size()).toBe(DISPATCH_LIMITS.programs);
    expect(() => store.view(first)).toThrow(/ended/);
    const fresh = store.createProgram();
    clock += DISPATCH_LIMITS.ttlMs + 1;
    expect(() => store.view(fresh)).toThrow(/ended/);
  });
});
