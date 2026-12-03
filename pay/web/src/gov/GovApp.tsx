import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { WorkspaceShell } from "@lantern/ui-kit";
import {
  GoabBadge, GoabButton, GoabCallout, GoabDropdown, GoabDropdownItem, GoabFormItem, GoabInput,
  GoabWorkSideMenu, GoabWorkSideMenuItem,
} from "@abgov/react-components";
import { api, ApiError, categoryLabel, fmt, newKey, parseDollars, time } from "../lib";
import { Scanner } from "../Scanner";

type FeedItem = { redemption_id: string; kind?: "redemption" | "funding"; status: string; merchant_name: string; store: string; category: string; amount_cents: number; pass_ref: string; at: string; decline_reason?: string };
type Summary = {
  issued_cents: number; redeemed_cents: number; remaining_cents: number; voided_cents: number; invariant_ok: boolean; invariant: string;
  allowances: number; allowances_active: number; captured_count: number; voided_sales_count: number; declined_count: number; open_flags: number;
  topups_cents: number; topups_count: number; per_txn_cap_cents: number;
  by_merchant: { merchant_id: string; name: string; store: string; category: string; region?: string; status: string; count: number; redeemed_cents: number; payable_cents: number }[];
};
type Flag = { flag_id: string; rule: string; pass_ref: string; merchant_ids: string[]; count: number; at: string; explanation: string; status: string };
type PassAllowance = { allowance_id: string; category: string; amount_cents: number; remaining_cents: number; redeemed_cents: number; voided_cents: number; status: string; valid_to: string };
type Topup = { funding_id: string; allowance_id: string; pass_ref: string; category: string; amount_cents: number; officer: string; reason: string; created_allowance: boolean; at: string };
type Lookup = { lookup_id: string; first_name: string; pass_status?: string; tier?: string; pass_ref: string; allowances: PassAllowance[]; recent: FeedItem[]; topups: Topup[] };
type Batch = { batch_id: string; merchant_id: string; merchant_name?: string; store?: string; redemption_ids: string[]; total_cents: number; status: string; reference: string; created_at: string };

const ROUTES = [
  { path: "/gov", label: "Overview", icon: "grid" },
  { path: "/gov/funds", label: "Add funds to a pass", icon: "add-circle" },
  { path: "/gov/allowances", label: "Allowances", icon: "wallet" },
  { path: "/gov/settlement", label: "Stores and settlement", icon: "storefront" },
];
const ends = (ref: string) => "…" + ref.slice(-3);

/** One SSE connection for the whole dashboard. `version` bumps on any ledger change so pages refetch. */
function useLive(enabled: boolean) {
  const [version, setVersion] = useState(0);
  const [mode, setMode] = useState<"live" | "polling">("polling");
  const [items, setItems] = useState<FeedItem[]>([]);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const loadFeed = useCallback(() => api<{ items: FeedItem[] }>("/api/gov/feed").then((d) => setItems(d.items), () => {}), []);
  useEffect(() => {
    if (!enabled) return;
    loadFeed();
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    const startPoll = () => {
      if (poll) return;
      setMode("polling");
      poll = setInterval(() => { loadFeed(); setVersion((v) => v + 1); }, 3000);
    };
    if ("EventSource" in window) {
      es = new EventSource("/api/gov/feed");
      es.addEventListener("hello", () => {
        setMode("live");
        if (poll) { clearInterval(poll); poll = null; }
        loadFeed();
      });
      es.addEventListener("redemption", (e) => {
        const it = JSON.parse((e as MessageEvent).data) as FeedItem;
        setItems((xs) => [it, ...xs.filter((x) => x.redemption_id !== it.redemption_id)].slice(0, 50));
        setFresh((s) => new Set(s).add(it.redemption_id + it.status));
        setVersion((v) => v + 1);
      });
      es.addEventListener("change", () => setVersion((v) => v + 1));
      es.addEventListener("flag", () => setVersion((v) => v + 1));
      es.onerror = () => startPoll();
    } else startPoll();
    return () => { es?.close(); if (poll) clearInterval(poll); };
  }, [enabled, loadFeed]);
  return { version, mode, items, fresh };
}

function useData<T>(url: string | null, version: number, ms = 5000): [T | null, string, () => void] {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => {
    if (!url) return;
    api<T>(url).then((d) => { setData(d); setErr(""); }, (x) => setErr((x as Error).message));
  }, [url]);
  useEffect(() => { load(); }, [load, version]);
  useEffect(() => { const t = setInterval(load, ms); return () => clearInterval(t); }, [load, ms]);
  return [data, err, load];
}

export function GovApp() {
  const [officer, setOfficer] = useState<string | null | undefined>(undefined);
  const [path, setPath] = useState(location.pathname.replace(/\/$/, "") || "/gov");
  useEffect(() => {
    api<{ officer: string }>("/api/gov/me").then((d) => setOfficer(d.officer), () => setOfficer(null));
    const h = () => setPath(location.pathname.replace(/\/$/, ""));
    window.addEventListener("popstate", h);
    return () => window.removeEventListener("popstate", h);
  }, []);
  const go = useCallback((p: string) => {
    const clean = new URL(p, location.origin).pathname;
    if (clean !== location.pathname) history.pushState(null, "", clean);
    setPath(clean);
    document.getElementById("lantern-main")?.focus();
  }, []);
  const live = useLive(!!officer);
  const signOut = async () => {
    await api("/api/gov/logout", { body: {} }).catch(() => {});
    setOfficer(null);
    go("/gov");
  };

  const sideMenu = officer ? (
    <GoabWorkSideMenu
      heading="Lantern Pay program office"
      url="/gov"
      userName={officer}
      userSecondaryText="Program officer (simulated)"
      onNavigate={(p) => (p.endsWith("/signout") ? signOut() : p.endsWith(".csv") ? location.assign(p) : go(p))}
      primaryContent={<>{ROUTES.map((r) => <GoabWorkSideMenuItem key={r.path} label={r.label} url={r.path} icon={r.icon} current={path === r.path} />)}</>}
      secondaryContent={<GoabWorkSideMenuItem label="Export CSV" icon="download" url="/api/gov/export.csv" />}
      accountContent={<GoabWorkSideMenuItem label="Sign out" icon="log-out" url="/gov/signout" />}
    />
  ) : undefined;

  let body: ReactNode;
  if (officer === undefined) body = <p>Loading…</p>;
  else if (officer === null) body = <GovLogin onDone={setOfficer} />;
  else if (path === "/gov/signout") { signOut(); body = <p>Signing out…</p>; }
  else if (path === "/gov/funds") body = <Funds version={live.version} />;
  else if (path === "/gov/allowances") body = <Allowances version={live.version} />;
  else if (path === "/gov/settlement") body = <Settlement version={live.version} />;
  else body = <Overview live={live} />;

  return (
    <WorkspaceShell serviceName="Lantern Pay program office" homeUrl="/gov" sideMenu={sideMenu}>
      {body}
      {officer && (
        <nav className="lp-section lp-row" aria-label="Dashboard pages">
          {ROUTES.filter((r) => r.path !== path).map((r) => <a key={r.path} href={r.path} onClick={(e) => { e.preventDefault(); go(r.path); }}>{r.label}</a>)}
          <a href="/api/gov/export.csv">Export CSV</a>
          <a href="/gov" onClick={(e) => { e.preventDefault(); signOut(); }}>Sign out</a>
        </nav>
      )}
    </WorkspaceShell>
  );
}

function GovLogin({ onDone }: { onDone: (o: string) => void }) {
  const [name, setName] = useState("");
  const [passcode, setPasscode] = useState("");
  const [err, setErr] = useState("");
  const submit = async () => {
    if (!name.trim() || !passcode) return setErr("Enter your name and the passcode.");
    try {
      const d = await api<{ officer: string }>("/api/gov/login", { body: { officer: name.trim(), passcode } });
      onDone(d.officer);
    } catch (x) { setErr((x as Error).message); }
  };
  return (
    <form className="lp-stack lp-max" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
      <h1>Program officer sign in</h1>
      <p>After household support is allocated, follow its use: issued allowances, service spending, remaining support and provider payables. Scan events show where a service was used, not where a resident is now.</p>
      <p>This companion ledger uses its own fictional records, separate from the dispatch portal demo. All funds and settlement are simulated; no real payments move.</p>
      <GoabFormItem label="Your name">
        <GoabInput name="officer" value={name} onChange={(d) => setName(d.value)} width="100%" testId="gov-officer" autoComplete="name" />
      </GoabFormItem>
      <GoabFormItem label="Passcode" helpText="Demo passcode: 1357 (simulated).">
        <GoabInput name="passcode" type="password" value={passcode} onChange={(d) => setPasscode(d.value)} width="12rem" testId="gov-passcode" onKeyPress={(d) => d.key === "Enter" && submit()} />
      </GoabFormItem>
      {err && <GoabCallout type="important" heading="Can't sign in yet" ariaLive="assertive">{err}</GoabCallout>}
      <div className="lp-actions"><GoabButton type="primary" onClick={submit} testId="gov-signin">Sign in</GoabButton></div>
    </form>
  );
}

function Totals({ s }: { s: Summary }) {
  return (
    <>
      <div className="lp-cards" data-testid="gov-totals">
        <div className="lp-card"><h2>Issued</h2><p className="lp-big" data-testid="gov-issued">{fmt(s.issued_cents)}</p><p className="lp-help">{s.allowances} allowances, incl. {fmt(s.topups_cents)} added</p></div>
        <div className="lp-card"><h2>Redeemed</h2><p className="lp-big" data-testid="gov-redeemed">{fmt(s.redeemed_cents)}</p><p className="lp-help">{s.captured_count} sales</p></div>
        <div className="lp-card"><h2>Remaining</h2><p className="lp-big" data-testid="gov-remaining">{fmt(s.remaining_cents)}</p><p className="lp-help">{s.allowances_active} active allowances</p></div>
        <div className="lp-card"><h2>Voided</h2><p className="lp-big" data-testid="gov-voided">{fmt(s.voided_cents)}</p><p className="lp-help">Balance cancelled when an allowance is revoked</p></div>
      </div>
      <p className="lp-row" data-testid="gov-invariant">
        <GoabBadge type={s.invariant_ok ? "success" : "emergency"} content={s.invariant_ok ? "Ledger balances" : "Ledger does not balance"} icon />
        <span className="lp-money">Issued {fmt(s.issued_cents)} = redeemed {fmt(s.redeemed_cents)} + remaining {fmt(s.remaining_cents)} + voided {fmt(s.voided_cents)}</span>
      </p>
    </>
  );
}

function Feed({ items, fresh, mode }: { items: FeedItem[]; fresh: Set<string>; mode: string }) {
  const label = (i: FeedItem) => (i.kind === "funding" ? "Funds added (simulated)" : i.status === "captured" ? "Sale" : i.status === "voided" ? "Voided sale" : i.status === "declined" ? `Declined${i.decline_reason ? `: ${i.decline_reason.replace(/_/g, " ")}` : ""}` : i.status);
  return (
    <section className="lp-section" aria-labelledby="feed-h">
      <div className="lp-row"><h2 id="feed-h">Live activity</h2><span className="lp-live" data-state={mode}>{mode === "live" ? "Live" : "Refreshing every 3 seconds"}</span></div>
      <p className="lp-help">Store, category and amount only. No baskets and no names. Passes are shown by the last 3 characters of a pseudonymous reference.</p>
      <ul className="lp-feed" data-testid="gov-feed" aria-live="polite" aria-relevant="additions">
        {items.length === 0 && <li>No activity yet.</li>}
        {items.map((i) => (
          <li key={i.redemption_id + i.status} className={fresh.has(i.redemption_id + i.status) ? "lp-new" : ""} data-testid="gov-feed-item">
            <small>{time(i.at)}</small>
            <span>
              <strong>{label(i)}</strong> · {categoryLabel[i.category] ?? i.category}<br />
              <small>{i.kind === "funding" ? i.merchant_name : `${i.merchant_name}, ${i.store}`} · pass {ends(i.pass_ref)}</small>
            </span>
            <span className="lp-money">{i.status === "declined" ? "—" : (i.kind === "funding" ? "+" : "") + fmt(i.amount_cents)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Overview({ live }: { live: ReturnType<typeof useLive> }) {
  const [s, err] = useData<Summary>("/api/gov/summary", live.version);
  const [f, , reloadFlags] = useData<{ flags: Flag[] }>("/api/gov/flags", live.version, 10000);
  const review = async (id: string) => { await api(`/api/gov/flags/${id}/review`, { body: {} }).catch(() => {}); reloadFlags(); };
  const open = f?.flags.filter((x) => x.status === "open") ?? [];
  return (
    <>
      <h1>Evacuee allowances (simulated)</h1>
      <p>Allowances issued to evacuated households, spent at participating stores. No real money moves in this prototype.</p>
      {err && <GoabCallout type="important" heading="Couldn't refresh">{err}</GoabCallout>}
      {s && <Totals s={s} />}
      <div className="lp-grid-2">
        <Feed items={live.items} fresh={live.fresh} mode={live.mode} />
        <section className="lp-section" aria-labelledby="flags-h">
          <h2 id="flags-h">Needs a look {open.length > 0 && <GoabBadge type="important" content={`${open.length} open`} />}</h2>
          <p className="lp-help">Simple rules raise a flag: the same pass at two stores within 10 minutes, or 3 declines. A rule decides; the sentence only explains it. A person reviews every flag.</p>
          {open.length === 0 ? <p>Nothing needs a look right now.</p> : (
            <ul className="lp-flags" data-testid="gov-flags">
              {open.map((x) => (
                <li key={x.flag_id} className="lp-card">
                  <p><strong>Pass {ends(x.pass_ref)}</strong> · {time(x.at)}</p>
                  <p>{x.explanation}</p>
                  <GoabButton type="secondary" size="compact" onClick={() => review(x.flag_id)}>Mark reviewed</GoabButton>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}

function Funds({ version }: { version: number }) {
  const [code, setCode] = useState("");
  const [scan, setScan] = useState(false);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [category, setCategory] = useState("groceries");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<{ kind: "success" | "important"; text: string } | null>(null);
  const [dup, setDup] = useState(false);
  const key = useRef<string | null>(null);
  const [log, , reloadLog] = useData<{ fundings: Topup[] }>("/api/gov/fundings", version);

  const find = useCallback(async (c: string) => {
    if (!c.trim()) return;
    setBusy(true); setErr(""); setResult(null); setScan(false);
    try {
      const d = await api<Lookup>("/api/gov/lookup", { body: { code: c.trim() } });
      setLookup(d);
      setCategory(d.allowances.find((a) => a.status === "active")?.category ?? "groceries");
    } catch (x) { setLookup(null); setErr((x as Error).message); } finally { setBusy(false); }
  }, []);

  // Keep balances live: refetch on any ledger event, and every 3 seconds.
  const lid = lookup?.lookup_id;
  const refresh = useCallback(async () => {
    if (!lid) return;
    try { const d = await api<Lookup>(`/api/gov/lookup/${encodeURIComponent(lid)}`); setLookup((l) => (l && l.lookup_id === lid ? { ...l, ...d } : l)); }
    catch (x) { if (x instanceof ApiError && x.status === 404) setErr("The lookup expired. Please find the pass again."); }
  }, [lid]);
  useEffect(() => { refresh(); }, [refresh, version]);
  useEffect(() => { if (!lid) return; const t = setInterval(refresh, 3000); return () => clearInterval(t); }, [lid, refresh]);

  const cents = parseDollars(amount);
  const amountErr = amount && (cents === null || cents < 100 || cents > 100000) ? "Enter an amount from $1.00 to $1,000.00." : "";

  const fund = async (confirmDuplicate = false) => {
    if (!lookup || busy || cents === null || amountErr || !cents) return;
    setBusy(true); setResult(null);
    if (confirmDuplicate) key.current = newKey("fund");
    else key.current ??= newKey("fund");
    try {
      const d = await api<{ replayed: boolean; funding: Topup; allowance: { remaining_cents: number } }>("/api/gov/fund", {
        body: { lookup_id: lookup.lookup_id, category, amount_cents: cents, idempotency_key: key.current, reason: reason.trim() || undefined, confirm_duplicate: confirmDuplicate },
      });
      key.current = null;
      setDup(false);
      setAmount(""); setReason("");
      setResult({ kind: "success", text: `${d.replayed ? "Already added" : "Added"} ${fmt(d.funding.amount_cents)} to ${lookup.first_name}'s ${categoryLabel[category]?.toLowerCase()} allowance. Now available: ${fmt(d.allowance.remaining_cents)}. Reference ${d.funding.funding_id}.` });
      refresh(); reloadLog();
    } catch (x) {
      if (x instanceof ApiError) {
        key.current = null;
        if (x.code === "possible_duplicate") setDup(true);
      }
      setResult({ kind: "important", text: (x as Error).message });
    } finally { setBusy(false); }
  };

  return (
    <>
      <h1>Add funds to a pass (simulated)</h1>
      <p>Find a household's Lantern pass, check its balances, then add to an allowance. The change shows on the pass and at the till within seconds. Simulated funds only.</p>
      <section className="lp-stack lp-max" aria-labelledby="find-h">
        <h2 id="find-h">Find the pass</h2>
        <GoabFormItem label="Pass code" helpText="Type the code under the QR on the pass (for example ABCD-2345), or scan it.">
          <GoabInput name="passcode-lookup" value={code} onChange={(d) => setCode(d.value)} width="100%" testId="gov-lookup-code" onKeyPress={(d) => d.key === "Enter" && find(String(d.value))} />
        </GoabFormItem>
        <div className="lp-row">
          <GoabButton type="primary" onClick={() => find(code)} disabled={busy || !code.trim()} testId="gov-lookup-submit">Find pass</GoabButton>
          <GoabButton type="secondary" onClick={() => setScan((x) => !x)}>{scan ? "Stop camera" : "Scan with camera"}</GoabButton>
        </div>
        {scan && <Scanner onCode={find} />}
        {err && <GoabCallout type="important" heading="Pass not found" ariaLive="assertive">{err}</GoabCallout>}
      </section>

      {lookup && (
        <section className="lp-section" aria-labelledby="bal-h" data-testid="gov-pass">
          <h2 id="bal-h">{lookup.first_name}'s balances <span className="lp-sim">pass {ends(lookup.pass_ref)}</span></h2>
          <div className="lp-cards">
            {lookup.allowances.length === 0 && <p>No allowances yet. Adding funds creates one.</p>}
            {lookup.allowances.map((a) => (
              <div className="lp-card" key={a.allowance_id}>
                <h3>{categoryLabel[a.category] ?? a.category} {a.status !== "active" && <GoabBadge type="important" content={a.status} />}</h3>
                <p className="lp-big" data-testid={`gov-balance-${a.category}`} aria-live="polite">{fmt(a.remaining_cents)}</p>
                <p className="lp-help">of {fmt(a.amount_cents)} issued · {fmt(a.redeemed_cents)} spent</p>
              </div>
            ))}
          </div>

          <form className="lp-stack lp-max lp-section" onSubmit={(e) => { e.preventDefault(); fund(); }} noValidate aria-labelledby="add-h">
            <h2 id="add-h">Add funds</h2>
            <GoabFormItem label="Allowance">
              <GoabDropdown name="category" value={category} onChange={(d) => { setCategory(String(d.value ?? "groceries")); setDup(false); key.current = null; }} testId="gov-fund-category">
                <GoabDropdownItem value="groceries" label="Groceries" />
                <GoabDropdownItem value="pharmacy" label="Pharmacy" />
                <GoabDropdownItem value="fuel" label="Fuel" />
                <GoabDropdownItem value="lodging" label="Lodging" />
                <GoabDropdownItem value="transport" label="Transport" />
                <GoabDropdownItem value="pets" label="Pet support" />
              </GoabDropdown>
            </GoabFormItem>
            <GoabFormItem label="Amount to add" helpText="From $1.00 to $1,000.00 per top-up." error={amountErr || undefined}>
              <GoabInput name="amount" value={amount} onChange={(d) => { setAmount(d.value); setDup(false); key.current = null; }} leadingContent="$" width="12rem" testId="gov-fund-amount" />
            </GoabFormItem>
            <GoabFormItem label="Reason" requirement="optional" helpText="Recorded in the audit log. Do not include health or personal details.">
              <GoabInput name="reason" value={reason} onChange={(d) => setReason(d.value)} width="100%" testId="gov-fund-reason" maxLength={140} />
            </GoabFormItem>
            {result && <GoabCallout type={result.kind} heading={result.kind === "success" ? "Funds added (simulated)" : "Not added"} ariaLive="assertive" testId="gov-fund-result-callout"><p data-testid="gov-fund-result">{result.text}</p></GoabCallout>}
            <div className="lp-row">
              {dup ? (
                <GoabButton type="primary" disabled={busy} onClick={() => fund(true)} testId="gov-fund-confirm-duplicate">Yes, add it again</GoabButton>
              ) : (
                <GoabButton type="primary" disabled={busy || !cents || !!amountErr} onClick={() => fund()} testId="gov-fund-submit">{busy ? "Adding…" : `Add ${cents && !amountErr ? fmt(cents) : "funds"}`}</GoabButton>
              )}
            </div>
          </form>
        </section>
      )}

      <section className="lp-section" aria-labelledby="audit-h">
        <h2 id="audit-h">Top-up audit log</h2>
        <div className="lp-table-wrap">
          <table className="lp-table" data-testid="gov-fundings">
            <thead><tr><th scope="col">Time</th><th scope="col">Officer</th><th scope="col">Pass</th><th scope="col">Allowance</th><th scope="col">Amount</th><th scope="col">Reason</th><th scope="col">Reference</th></tr></thead>
            <tbody>
              {(log?.fundings ?? []).length === 0 && <tr><td colSpan={7}>No top-ups yet.</td></tr>}
              {log?.fundings.map((f) => (
                <tr key={f.funding_id}><td>{time(f.at)}</td><td>{f.officer}</td><td>{ends(f.pass_ref)}</td><td>{categoryLabel[f.category]}{f.created_allowance ? " (new)" : ""}</td><td className="lp-money">+{fmt(f.amount_cents)}</td><td>{f.reason || "—"}</td><td>{f.funding_id}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function Allowances({ version }: { version: number }) {
  const [d, err, reload] = useData<{ allowances: (PassAllowance & { pass_ref: string })[] }>("/api/gov/allowances", version);
  const revoke = async (id: string) => {
    if (!confirm("Revoke this allowance? The unspent balance is cancelled and shown as voided.")) return;
    try { await api(`/api/gov/allowances/${id}/revoke`, { body: {} }); reload(); } catch (x) { alert((x as Error).message); }
  };
  return (
    <>
      <h1>Allowances (simulated)</h1>
      <p>Every allowance, by pseudonymous pass reference. Revoking cancels the unspent balance; it is counted as voided so the ledger still balances.</p>
      {err && <GoabCallout type="important" heading="Couldn't refresh">{err}</GoabCallout>}
      <div className="lp-table-wrap">
        <table className="lp-table" data-testid="gov-allowances">
          <thead><tr><th scope="col">Pass</th><th scope="col">Category</th><th scope="col">Issued</th><th scope="col">Spent</th><th scope="col">Remaining</th><th scope="col">Voided</th><th scope="col">Status</th><th scope="col"><span className="lp-visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            {d?.allowances.map((a) => (
              <tr key={a.allowance_id}>
                <td>{ends(a.pass_ref)}</td><td>{categoryLabel[a.category]}</td><td className="lp-money">{fmt(a.amount_cents)}</td><td className="lp-money">{fmt(a.redeemed_cents)}</td>
                <td className="lp-money">{fmt(a.remaining_cents)}</td><td className="lp-money">{fmt(a.voided_cents)}</td><td>{a.status}</td>
                <td>{a.status === "active" && <button type="button" className="lp-link-btn" onClick={() => revoke(a.allowance_id)}>Revoke</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Settlement({ version }: { version: number }) {
  const [s, , reloadS] = useData<Summary>("/api/gov/summary", version);
  const [b, err, reloadB] = useData<{ batches: Batch[] }>("/api/gov/settlement", version);
  const [msg, setMsg] = useState("");
  const act = async (url: string, body: unknown = {}) => {
    try { await api(url, { body }); reloadB(); reloadS(); } catch (x) { setMsg((x as Error).message); }
  };
  const run = async () => {
    try { const d = await api<{ created: Batch[] }>("/api/gov/settlement/run", { body: {} }); setMsg(d.created.length ? `Created ${d.created.length} batch${d.created.length === 1 ? "" : "es"} (simulated).` : "Nothing new to settle."); reloadB(); reloadS(); }
    catch (x) { setMsg((x as Error).message); }
  };
  return (
    <>
      <h1>Stores and settlement (simulated)</h1>
      <p>Group approved sales into one batch per store, approve it, then mark it paid. References are simulated. No real payments are made.</p>
      {(err || msg) && <GoabCallout type="information" heading="Settlement" ariaLive="polite">{err || msg}</GoabCallout>}
      <div className="lp-row"><GoabButton type="primary" onClick={run} testId="gov-settle-run">Run settlement</GoabButton><a href="/api/gov/export.csv">Export all transactions (CSV)</a></div>
      <h2 className="lp-section">Batches</h2>
      <div className="lp-table-wrap">
        <table className="lp-table" data-testid="gov-batches">
          <thead><tr><th scope="col">Reference</th><th scope="col">Store</th><th scope="col">Sales</th><th scope="col">Total</th><th scope="col">Status</th><th scope="col"><span className="lp-visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            {(b?.batches ?? []).length === 0 && <tr><td colSpan={6}>No batches yet. Run settlement to create them.</td></tr>}
            {b?.batches.map((x) => (
              <tr key={x.batch_id}>
                <td>{x.reference}</td><td>{x.merchant_name}, {x.store}</td><td>{x.redemption_ids.length}</td><td className="lp-money">{fmt(x.total_cents)}</td><td>{x.status}</td>
                <td>
                  {x.status === "pending" && <button type="button" className="lp-link-btn" onClick={() => act(`/api/gov/settlement/${x.batch_id}/approve`)}>Approve</button>}
                  {x.status === "approved" && <button type="button" className="lp-link-btn" onClick={() => act(`/api/gov/settlement/${x.batch_id}/pay`)}>Mark paid (simulated)</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2 className="lp-section">Stores</h2>
      <div className="lp-table-wrap">
        <table className="lp-table" data-testid="gov-merchants">
          <thead><tr><th scope="col">Store</th><th scope="col">Category</th><th scope="col">Sales</th><th scope="col">Redeemed</th><th scope="col">Payable</th><th scope="col">Status</th><th scope="col"><span className="lp-visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            {s?.by_merchant.map((m) => (
              <tr key={m.merchant_id}>
                <td>{m.name}, {m.store}</td><td>{categoryLabel[m.category]}</td><td>{m.count}</td><td className="lp-money">{fmt(m.redeemed_cents)}</td><td className="lp-money">{fmt(m.payable_cents)}</td><td>{m.status}</td>
                <td><button type="button" className="lp-link-btn" onClick={() => act(`/api/gov/merchants/${m.merchant_id}/pause`, { paused: m.status !== "paused" })}>{m.status === "paused" ? "Resume" : "Pause"}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
