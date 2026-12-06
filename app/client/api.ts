export async function api<T>(url: string, body?: object, token?: string): Promise<T> {
  const response = await fetch(url, {
    method: body ? "POST" : "GET", credentials: "same-origin",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { "x-lantern-intake-token": token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error ?? "That step did not work. Please try again."), { status: response.status });
  return result as T;
}
