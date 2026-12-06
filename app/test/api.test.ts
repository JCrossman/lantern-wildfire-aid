import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { createApp } from "../server/api.js";
import { seedSchema, Store } from "../server/store.js";
import { redact } from "../server/privacy.js";

describe("intake, consent and household integration", () => {
  it("keeps drafts private, enforces ownership and service authentication, and requires both consents", async () => {
    const store = new Store();
    await store.intake({ text: "I can host 4 people and 2 pets in Edmonton in a ground-floor room with a ramp.", first_name: "Dale" }, true);
    const app = createApp(store, { serviceSecret: "test-service-only", coordinatorPasscode: "test-coordinator-passcode" });
    const citizen = await request(app).post("/api/intake").send({ text: "I need a ground-floor room in Edmonton tonight for 2 people and 1 dog.", channel: "web" }).expect(201);
    const { id, intake_token } = citizen.body;
    expect(store.matches).toHaveLength(0);
    await request(app).get("/api/board").expect(401);
    await request(app).post(`/api/intake/${id}/confirm`).send({}).expect(403);
    const confirmed = await request(app).post(`/api/intake/${id}/confirm`).set("x-lantern-intake-token", intake_token).send({}).expect(200);
    const household = confirmed.body.record.household_id;
    const match = confirmed.body.matches[0];
    await request(app).get(`/api/households/${household}/summary`).expect(401);
    await request(app).post(`/api/matches/${match.id}/accept`).send({ side: "need" }).expect(401);
    const staff = request.agent(app);
    await staff.post("/api/coordinator/login").send({ passcode: "test-coordinator-passcode" }).expect(200);
    const first = await staff.post(`/api/matches/${match.id}/accept`).send({ side: "need" }).expect(200);
    expect(first.body.status).toBe("awaiting_consent");
    expect(first.body.contact_sharing_authorized).toBe(false);
    const both = await staff.post(`/api/matches/${match.id}/accept`).send({ side: "offer" }).expect(200);
    expect(both.body.status).toBe("confirmed");
    expect(both.body.contact_shared).toBe(false);
    const summary = await request(app).get(`/api/households/${household}/summary`).set("x-lantern-service-secret", "test-service-only").expect(200);
    expect(summary.body.lodging).toEqual({ status: "done", host_first_name: "Dale" });
    expect(Object.keys(summary.body).sort()).toEqual(["household_id", "first_name", "size", "pets", "accessibility", "lodging"].sort());
  });

  describe("read-only coordinator message translations", () => {
    afterEach(() => vi.restoreAllMocks());
    const seeds = async () => seedSchema.parse(JSON.parse(await readFile(new URL("../../story/data/posts.json", import.meta.url), "utf8")));
    const staffFor = async (store: Store, aiCallsPerHour?: number) => {
      const app = createApp(store, { coordinatorPasscode: "translation-fixture", aiCallsPerHour });
      const staff = request.agent(app);
      await staff.post("/api/coordinator/login").send({ passcode: "translation-fixture" }).expect(200);
      return { app, staff };
    };
    it("translates every exact non-English seed locally without changing records, review, consent or audit", async () => {
      const fetch = vi.spyOn(globalThis, "fetch");
      for (const post of (await seeds()).filter(post => post.lang !== "en")) {
        const store = new Store();
        const record = await store.intake(post, true, true);
        const { staff } = await staffFor(store);
        const before = JSON.stringify(store);
        const result = await staff.get(`/api/records/${record.id}/translation`).expect(200);
        expect(result.body).toMatchObject({ status: "available", source: "demo", text: expect.any(String) });
        expect(result.body.text).not.toEqual(record.redacted_text);
        expect(JSON.stringify(store)).toBe(before);
        if (post.post_id === "p14") {
          expect(result.body.text).toBe("Peace be upon you. We left Jasper and are now in Hinton. There are four of us: me, my husband, my mother and my daughter, who is 8 months old. We need somewhere to sleep tonight, baby formula and diapers. Thank you very much.");
          expect(result.body.text).not.toMatch(/reception centre|neighbour|Nadia|phone|0187/i);
        }
      }
      expect(fetch).not.toHaveBeenCalled();
    });
    it("requires a coordinator, excludes drafts and never reuses another text by household or name", async () => {
      const post = (await seeds()).find(post => post.post_id === "p14")!;
      const store = new Store();
      const record = await store.intake(post, true, true);
      const draft = await store.intake({ text: "Bonjour, besoin d'une chambre à Edmonton.", lang: "fr" }, false, true);
      const { app, staff } = await staffFor(store);
      await request(app).get(`/api/records/${record.id}/translation`).expect(401);
      await staff.get(`/api/records/${draft.id}/translation`).expect(404);
      await staff.get("/api/records/missing/translation").expect(404);
      record.redacted_text += " نحتاج المساعدة غداً.";
      const before = JSON.stringify(store);
      const result = await staff.get(`/api/records/${record.id}/translation`).expect(503);
      expect(result.body).toMatchObject({ status: "unavailable", error: expect.stringContaining("language support") });
      expect(result.body).not.toHaveProperty("text");
      expect(JSON.stringify(store)).toBe(before);
    });
    it("does not translate an English neighbour's paraphrase or hide Arabic behind an English intake hint", async () => {
      const posts = await seeds(), store = new Store();
      const english = await store.intake(posts.find(post => post.post_id === "p15")!, true, true);
      const arabic = await store.intake({ ...posts.find(post => post.post_id === "p14")!, lang: "en" }, true, true);
      const { staff } = await staffFor(store);
      expect((await staff.get(`/api/records/${english.id}/translation`).expect(200)).body).toEqual({ status: "not_needed" });
      expect(store.board().records.find(record => record.id === arabic.id)?.source_language).toBe("ar");
      expect((await staff.get(`/api/records/${arabic.id}/translation`).expect(200)).body.source).toBe("demo");
    });
    it("uses only the redacted message with the configured Azure path and masks output contacts", async () => {
      const store = new Store({ endpoint: "https://approved.example", deployment: "configured", key: "test-only" });
      const record = await store.intake({ text: "Bonjour, besoin de logement à Hinton. Téléphone: 780-555-0101; contact: test@example.org.", lang: "fr" }, true, true);
      const before = JSON.stringify(store);
      const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ translation: "Hello, I need housing in Hinton. Call 780-555-0101 or test@example.org." }) } }],
      }), { status: 200 }));
      const { staff } = await staffFor(store);
      const result = await staff.get(`/api/records/${record.id}/translation`).expect(200);
      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, options] = fetch.mock.calls[0];
      expect(url).toBe("https://approved.example/openai/deployments/configured/chat/completions?api-version=2024-10-21");
      const sent = JSON.parse(String(options?.body));
      expect(JSON.parse(sent.messages[1].content)).toEqual({ message: record.redacted_text });
      expect(options?.body).not.toMatch(/780-555|test@example|household_id|first_name/);
      expect(result.body).toMatchObject({ source: "azure", text: "Hello, I need housing in Hinton. Call [phone removed] or [email removed]." });
      expect(JSON.stringify(store)).toBe(before);
      expect(record.redacted_text).toBe(redact(record.redacted_text).text);
    });
    it("reports unavailable for failed, uncertain or exhausted AI without inventing a translation", async () => {
      const store = new Store({ endpoint: "https://approved.example", deployment: "configured", key: "test-only" });
      const record = await store.intake({ text: "Bonjour, besoin d'un logement à Hinton.", lang: "fr" }, true, true);
      const { staff } = await staffFor(store, 2);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const fetch = vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '{"translation":null}' } }] })));
      for (let i = 0; i < 3; i++) {
        const result = await staff.get(`/api/records/${record.id}/translation`).expect(503);
        expect(result.body.status).toBe("unavailable");
        expect(result.body).not.toHaveProperty("text");
      }
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith("Translation unavailable.", "Error");
    });
  });
  it("holds medication-related intake for a human and rejects invalid input/reset", async () => {
    const store = new Store();
    const app = createApp(store);
    await request(app).post("/api/intake").send({ text: "x" }).expect(400);
    await request(app).post("/api/admin/reset").send({}).expect(401);
    const response = await request(app).post("/api/intake").send({ text: "I need a room in Edmonton and my prescription today.", channel: "web" }).expect(201);
    expect(response.body.needs_human_review).toBe(true);
    expect(response.body.safety_flag).toBe("health_critical");
    expect(response.body.parser_mode).toBe("rules");
  });
  it("rejects cross-origin mutations", async () => {
    await request(createApp()).post("/api/coordinator/login").set("Origin", "https://unrelated.example").send({}).expect(403);
  });
});
