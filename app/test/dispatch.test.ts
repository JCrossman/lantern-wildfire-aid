import { describe, expect, it } from "vitest";
import { allocation, boundaryError, generateHouseholds, householdsWithin, recommended, total, zones, type MapPoint } from "../shared/dispatch-model";

const household = generateHouseholds(["pine"])[0];
const amounts = allocation(household, 3, recommended(household));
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
});
