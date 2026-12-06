import { describe, expect, it } from "vitest";
import { followUp, nextMissingField } from "../client/conversation.js";
import { Store } from "../server/store.js";

describe("conversational missing-fact questions", () => {
  it("asks a volunteer driver for a route rather than a single town", async () => {
    const record = await new Store().intake({ text: "I can offer rides." });
    expect(nextMissingField(record)).toBe("region");
    expect(followUp(record, "region", "en")).toEqual({
      question: "Which route can you offer?",
      replies: ["From Hinton to Edmonton", "From Jasper to Hinton", "From Edson to Edmonton"],
    });
    expect(followUp(record, "region", "fr").question).toBe("Quel trajet pouvez-vous offrir ?");
  });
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
