import { describe, expect, it } from "vitest";
import { journeyReturn, parseDispatchJourney } from "../../web/src/dispatchJourney.js";

describe("dispatch checkout context", () => {
  const input = "dispatch_code=ABCD-2345&category=groceries&continuation=browser_bookmark_12345678";
  it("carries only a pass, category and browser bookmark, with a trusted return destination", () => {
    const context = parseDispatchJourney(input + "&pin=1234&return=https://untrusted.example");
    expect(context).toEqual({ code: "ABCD-2345", category: "groceries", continuation: "browser_bookmark_12345678" });
    const back = new URL(journeyReturn("https://app.example/dispatch", context, "impact"));
    expect(back.origin).toBe("https://app.example");
    expect(back.pathname).toBe("/dispatch");
    expect(Object.fromEntries(back.searchParams)).toEqual({ journey: "impact", continuation: context.continuation });
  });
  it.each([
    "", input.replace("ABCD-2345", "https://untrusted.example"), input.replace("groceries", "medical-notes"),
    input.replace("browser_bookmark_12345678", "short"),
  ])("refuses an incomplete or invalid checkout link: %s", value => {
    expect(() => parseDispatchJourney(value)).toThrow("Return to the household letter");
  });
});
