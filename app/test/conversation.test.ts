import { describe, expect, it } from "vitest";
import { nextMissingField } from "../client/conversation.js";
import { Store } from "../server/store.js";

describe("conversational missing-fact questions", () => {
  it("asks one relevant question and retains supplied facts", async () => {
    const store = new Store();
    const first = await store.intake({ text: "I need a room for 2 people and 1 dog. Ground-floor access please." });
    expect(nextMissingField(first)).toBe("region");
    const second = await store.intake({ text: `${first.redacted_text}\nEdmonton` });
    expect(nextMissingField(second)).toBeNull();
    expect(second.quantity).toEqual({ people: 2, pets: 1 });
    expect(second.accessibility).toContain("ground_floor");
  });
  it("does not ask again when all facts are in the first message", async () => {
    const store = new Store();
    const record = await store.intake({ text: "My mother and I need a room in Edmonton tonight for two people and one dog. She uses a walker." });
    expect(nextMissingField(record)).toBeNull();
  });
  it("asks capacity only for services that need it, accepts explicit no-pet/no-access answers", async () => {
    const store = new Store();
    expect(nextMissingField(await store.intake({ text: "I need information in Edmonton." }))).toBeNull();
    const record = await store.intake({ text: "I need a room in Edmonton. 2 people. No pets. No access needs." });
    expect(nextMissingField(record)).toBeNull();
  });
  it("accepts a full French message without repeated questioning", async () => {
    const store = new Store();
    const record = await store.intake({ text: "Je cherche une chambre à Edmonton pour deux personnes et un chien. Accès sans escalier.", lang: "fr" });
    expect(nextMissingField(record)).toBeNull();
  });
});
