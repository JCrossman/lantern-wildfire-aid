import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/api.js";
import { Store } from "../server/store.js";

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
