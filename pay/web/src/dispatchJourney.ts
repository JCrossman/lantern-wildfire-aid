export type DispatchJourney = { code: string; category: string; continuation: string };
const key = "lantern-pay-dispatch-journey";
const categories = new Set(["groceries", "pharmacy", "lodging", "transport", "pets"]);

export function parseDispatchJourney(value: string): DispatchJourney {
  const params = new URLSearchParams(value);
  const code = params.get("dispatch_code") ?? "";
  const category = params.get("category") ?? "";
  const continuation = params.get("continuation") ?? "";
  if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) || !categories.has(category) || !/^[A-Za-z0-9_-]{20,40}$/.test(continuation)) {
    throw new Error("This checkout link is incomplete. Return to the household letter and open checkout again.");
  }
  return { code, category, continuation };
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
  url.searchParams.set("journey", step);
  url.searchParams.set("continuation", journey.continuation);
  return url.href;
}

export function clearDispatchJourney() {
  sessionStorage.removeItem(key);
}
