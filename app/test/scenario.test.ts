import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluate } from "../scripts/eval-scenario.js";

const story = resolve(import.meta.dirname, "../../story/data");

describe.runIf(existsSync(resolve(story, "labels.json")))("labelled wildfire scenario", () => {
  it("never suggests a forbidden or unlabelled pair, before or after manual checks", async () => {
    const result = await evaluate(story);
    for (const run of [result.matches_before_checks, result.matches_after_checks]) {
      expect(run.forbidden_found).toEqual([]);
      expect(run.unexpected).toEqual([]);
    }
    expect(result.dedupe_pairs.precision).toBe(100);
  });
});
