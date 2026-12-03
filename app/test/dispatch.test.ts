import { describe, expect, it } from "vitest";
import { allocation, boundaryError, emptyState, generateHouseholds, householdsWithin, issuePasses, recommended, redeem, remaining, restoreState, total, zones, type MapPoint } from "../client/dispatch-model";

const now = "2026-12-02T18:00:00.000Z";
const household = generateHouseholds(["pine"])[0];
const amounts = allocation(household, 3, recommended(household));
const issued = () => issuePasses(emptyState(), [{ household, amounts }], "assisted", now);
const rectangle = (x1: number, y1: number, x2: number, y2: number): MapPoint[] => [
  { x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 },
];

describe("synthetic dispatch planning", () => {
  it("uses coordinates for drawn areas and presets, includes edges, and deduplicates overlaps", () => {
    const small = rectangle(80, 60, 150, 130);
    const wider = rectangle(80, 60, 220, 130);
    const first = householdsWithin([small]);
    const second = householdsWithin([wider]);
    expect(first.map(h => h.id)).toEqual(["PINE-01"]);
    expect(second.map(h => h.id)).toEqual(["PINE-01", "PINE-02"]);
    expect(second.reduce((sum, h) => sum + total(allocation(h, 3, recommended(h))), 0)).toBe(218500);
    expect(first.reduce((sum, h) => sum + total(allocation(h, 3, recommended(h))), 0)).toBe(102500);
    expect(householdsWithin([small, wider])).toEqual(second);
    expect(householdsWithin([[...small].reverse()])).toEqual(first);
    expect(householdsWithin([rectangle(112, 92, 130, 120)]).map(h => h.id)).toEqual(["PINE-01"]);
    for (const zone of zones) expect(householdsWithin([zone.boundary])).toEqual(generateHouseholds([zone.id]));
    const concave = [{ x: 80, y: 60 }, { x: 280, y: 60 }, { x: 280, y: 220 }, { x: 150, y: 220 }, { x: 150, y: 120 }, { x: 80, y: 120 }];
    expect(householdsWithin([concave]).map(h => h.id)).toEqual(["PINE-01", "PINE-02", "PINE-03", "PINE-04"]);
  });
  it("handles empty areas and rejects incomplete, crossing, overlapping and out-of-map boundaries", () => {
    expect(householdsWithin([])).toEqual([]);
    expect(householdsWithin([rectangle(5, 5, 25, 25)])).toEqual([]);
    const invalid = [
      [], [{ x: 5, y: 5 }, { x: 10, y: 10 }], [{ x: 5, y: 5 }, { x: 10, y: 10 }, { x: 15, y: 15 }],
      [{ x: 50, y: 50 }, { x: 200, y: 200 }, { x: 50, y: 200 }, { x: 200, y: 50 }],
      [...rectangle(5, 5, 25, 25), { x: 5, y: 5 }], rectangle(-1, 0, 100, 100), rectangle(0, 0, 621, 441),
      rectangle(NaN, 0, 10, 10), rectangle(Infinity, 0, 10, 10),
    ];
    for (const boundary of invalid) {
      expect(boundaryError(boundary)).not.toBe("");
      expect(() => householdsWithin([boundary])).toThrow();
    }
  });
  it("uses only selected areas and keeps household profiles stable across selections", () => {
    expect(generateHouseholds([])).toEqual([]);
    expect(generateHouseholds(["pine"])).toHaveLength(6);
    expect(generateHouseholds(["pine", "river", "ridge"])).toHaveLength(15);
    expect(generateHouseholds(["pine", "river"]).filter(h => h.zone === "river")).toEqual(generateHouseholds(["river"]));
    expect(new Set(generateHouseholds(["pine", "pine"]).map(h => h.id)).size).toBe(6);
    expect(new Set(generateHouseholds(["pine", "river", "ridge"]).flatMap(h => h.needs))).toEqual(new Set(["oxygen", "power", "cold", "mobility", "evacuation"]));
  });
  it("prices people, nights, pets and accessible transport without conflating reserves and recurring costs", () => {
    expect(amounts).toEqual({ lodging: 54000, groceries: 21000, transport: 8000, health: 12000, pets: 7500 });
    expect(total(amounts)).toBe(102500);
    const accessible = generateHouseholds(["pine"])[2];
    expect(allocation(accessible, 1, recommended(accessible))).toEqual({ lodging: 18000, groceries: 3500, transport: 16000, health: 0, pets: 0 });
    expect(allocation(household, 7, ["groceries"]).groceries).toBe(49000);
    expect(total(allocation(household, 3, []))).toBe(0);
    for (const days of [0, 8, 1.5, NaN]) expect(() => allocation(household, days, ["lodging"])).toThrow();
  });
  it("issues reviewed packages once, persists them, and rejects invalid or empty dispatches", () => {
    const state = issued();
    expect(state.passes[0]).toMatchObject({ householdId: "PINE-01", code: "DEMO-PINE-01", delivery: "assisted", amounts });
    expect(restoreState(JSON.stringify(state))).toEqual(state);
    expect(() => issuePasses(state, [{ household, amounts }], "digital", now)).toThrow(/already/);
    expect(() => issuePasses(emptyState(), [{ household, amounts }, { household, amounts }], "digital", now)).toThrow(/already/);
    expect(() => issuePasses(emptyState(), [], "digital", now)).toThrow(/Select/);
    expect(() => issuePasses(emptyState(), [{ household, amounts: allocation(household, 3, []) }], "digital", now)).toThrow(/funded/);
  });
});

describe("local service ledger", () => {
  it("records a service event and payable while preserving issued = spent + available", () => {
    const before = issued();
    const after = redeem(before, " demo-pine-01 ", "groceries", "43.18", now);
    expect(after.events[0]).toMatchObject({ amount: 4318, passCode: "DEMO-PINE-01", service: "groceries" });
    expect(remaining(after, after.passes[0], "groceries")).toBe(16682);
    expect(remaining(after, after.passes[0], "health")).toBe(12000);
    expect(before.events).toEqual([]);
    const exhausted = redeem(after, "DEMO-PINE-01", "groceries", "166.82", now);
    expect(remaining(exhausted, exhausted.passes[0], "groceries")).toBe(0);
    expect(exhausted.events.reduce((sum, e) => sum + e.amount, 0)).toBe(amounts.groceries);
    expect(() => redeem(exhausted, "DEMO-PINE-01", "groceries", "0.01", now)).toThrow(/Only/);
  });
  it("rejects unknown passes, unavailable services, overdraws and malformed money without mutating state", () => {
    const state = issued();
    for (const value of ["", "0", "-1", "NaN", "1e2", "1.001", "0.001", "300", "12,50"]) {
      expect(() => redeem(state, "DEMO-PINE-01", "groceries", value, now)).toThrow();
    }
    expect(() => redeem(state, "UNKNOWN", "groceries", "1", now)).toThrow(/not found/);
    const noHealth = issuePasses(emptyState(), [{ household, amounts: allocation(household, 3, ["groceries"]) }], "digital", now);
    expect(() => redeem(noHealth, "DEMO-PINE-01", "health", "1", now)).toThrow(/Only/);
    expect(state.events).toEqual([]);
  });
  it("rejects corrupt saved state instead of reporting a false successful restore", () => {
    expect(restoreState(null)).toEqual(emptyState());
    expect(() => restoreState("{")).toThrow();
    expect(() => restoreState(JSON.stringify({ version: 2, passes: [], events: [] }))).toThrow();
    const state = redeem(issued(), "DEMO-PINE-01", "groceries", "1", now);
    expect(() => restoreState(JSON.stringify({ ...state, events: [{ ...state.events[0], amount: 999999 }] }))).toThrow();
    expect(() => restoreState(JSON.stringify({ ...state, passes: [] }))).toThrow();
  });
});
