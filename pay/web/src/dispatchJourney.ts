export type DispatchJourney = { code: string; category: string; continuation: string; returnView?: "resident" | "desk" };
const key = "lantern-pay-dispatch-journey";
const categories = new Set(["groceries", "pharmacy", "lodging", "transport", "pets"]);

export function parseDispatchJourney(value: string): DispatchJourney {
  const params = new URLSearchParams(value);
  const code = params.get("dispatch_code") ?? "";
  const category = params.get("category") ?? "";
  const continuation = params.get("continuation") ?? "";
  const returnView = params.get("return_view");
  if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) || !categories.has(category) || !/^[A-Za-z0-9_-]{20,40}$/.test(continuation)) {
    throw new Error("This checkout link is incomplete. Return to the household letter and open checkout again.");
  }
  if (returnView !== null && returnView !== "resident" && returnView !== "desk") throw new Error("This checkout return is invalid. Open checkout again from the household letter.");
  if (returnView === "desk" && category !== "lodging" && category !== "pharmacy") throw new Error("This service-desk checkout is invalid. Check the pass at the desk again.");
  return { code, category, continuation, ...(returnView ? { returnView } : {}) };
}

export function readDispatchJourney(): { journey?: DispatchJourney; error?: string } {
  try {
    const fragment = location.hash.slice(1);
    if (new URLSearchParams(fragment).has("dispatch_code")) {
      const journey = parseDispatchJourney(fragment);
      sessionStorage.setItem(key, fragment);
      history.replaceState(null, "", location.pathname + location.search);
      return { journey };
    }
    const saved = sessionStorage.getItem(key);
    return saved ? { journey: parseDispatchJourney(saved) } : {};
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The household checkout could not be opened. Return to the household letter." };
  }
}

export function journeyReturn(base: string, journey: DispatchJourney, step: "impact" | "resident") {
  const url = new URL(base);
  if (journey.returnView === "desk") {
    url.hash = new URLSearchParams({ checkout_code: journey.code, checkout_role: journey.category === "lodging" ? "reception" : "pharmacy" }).toString();
    return url.href;
  }
  url.searchParams.set("journey", step);
  url.searchParams.set("continuation", journey.continuation);
  return url.href;
}

export function clearDispatchJourney() {
  sessionStorage.removeItem(key);
}
