import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  GoabBadge, GoabButton, GoabButtonGroup, GoabCallout, GoabCheckbox, GoabContainer, GoabDetails, GoabDropdown,
  GoabDropdownItem, GoabFormItem, GoabModal, GoabRadioGroup, GoabRadioItem, GoabTab, GoabTable, GoabTabs,
} from "@abgov/react-components";
import {
  allocation, generateHouseholds, money, needLabels, PROGRAM_HEADER, recommended, services, total, zones,
  type Household, type MapPoint, type Service,
} from "../shared/dispatch-model";
import type { ProgramHousehold, ProgramView, ResidentView, ServiceBalance } from "../server/dispatch";
import { AffectedAreaMap } from "./AffectedAreaMap";
import "./dispatch.css";

class DemoError extends Error {
  constructor(readonly status: number, message: string, readonly data: Record<string, unknown> = {}) { super(message); }
}
async function demoApi<T>(path: string, { method = "GET", body, program }: { method?: string; body?: object; program?: string } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/dispatch${path}`, {
      method, credentials: "same-origin",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(program ? { [PROGRAM_HEADER]: program } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new DemoError(0, "Lantern could not be reached. Check your connection and try again.");
  }
  if (response.status === 401) throw new DemoError(401, "Your access has expired. Reload the page and enter the access token again.");
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new DemoError(response.status, data.error ?? "That step did not work. Try again.", data);
  return data as T;
}
type Dispatched = { programId: string; program: ProgramView };
const message = (e: unknown) => e instanceof Error ? e.message : "That step did not work. Try again.";
const svgSource = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const when = (at: string) => new Date(at).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const day = (at: string) => new Date(at).toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric" });
/** Lantern Pay figures are null until a household is funded, or while Pay cannot be reached. */
const cad = (cents: number | null | undefined, missing = "Unavailable") => cents == null ? missing : money(cents);
const sumOf = (rows: ServiceBalance[], key: "planned" | "allocated" | "spent" | "available") =>
  rows.some(row => row[key] === null) ? null : rows.reduce((sum, row) => sum + (row[key] ?? 0), 0);
const unfunded = (state: ProgramHousehold["state"]) => state === "ready" ? "Unavailable" : "Not funded yet";

const PROGRAM_KEY = "lantern-dispatch-program";
const JOURNEY_KEY = "lantern-dispatch-continuation-";
function returnedJourney() {
  const query = new URLSearchParams(location.search);
  const key = query.get("continuation");
  if (!key || !/^[A-Za-z0-9_-]{20,40}$/.test(key)) return undefined;
  try {
    const saved = JSON.parse(localStorage.getItem(JOURNEY_KEY + key) ?? "null");
    if (typeof saved?.programId === "string" && typeof saved?.residentToken === "string") {
      return { programId: saved.programId as string, residentToken: saved.residentToken as string, impact: query.get("journey") === "impact" };
    }
  } catch { /* The return view explains a missing browser bookmark. */ }
  return undefined;
}
const spendable = (s: ServiceBalance) => s.status === "active" && !!s.validTo && Date.parse(s.validTo) > Date.now() && (s.available ?? 0) > 0;
const activeResident = (pass: ResidentView) => pass.state === "ready" && pass.pass?.status === "active" && !pass.pass.replaced && pass.sources.pass === "ok" && pass.sources.pay === "ok";
const readProgram = () => { try { return localStorage.getItem(PROGRAM_KEY) ?? ""; } catch { return ""; } };
const saveProgram = (id: string) => {
  // The program lives on the server; this only remembers which one this browser is showing.
  try { if (id) localStorage.setItem(PROGRAM_KEY, id); else localStorage.removeItem(PROGRAM_KEY); } catch { /* storage unavailable */ }
};
const requestKey = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

function useInterval(callback: () => void, active: boolean, ms = 5000) {
  const saved = useRef(callback);
  useEffect(() => { saved.current = callback; });
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => { if (document.visibilityState === "visible") saved.current(); }, ms);
    return () => window.clearInterval(id);
  }, [active, ms]);
}

function Flags({ household }: { household: Household }) {
  return <div className="dispatch-flags">{household.needs.length
    ? household.needs.map(need => <GoabBadge key={need} type={need === "mobility" || need === "evacuation" ? "information" : "important"} content={needLabels[need]} />)
    : <GoabBadge type="default" content="No additional needs reported" />}</div>;
}

function StateBadge({ household }: { household: ProgramHousehold }) {
  if (household.state === "ready") return <GoabBadge type="success" content="Pass issued · funded" />;
  if (household.state === "pass_issued") return <GoabBadge type="important" content="Funding pending" />;
  return <GoabBadge type="emergency" content="Not issued" />;
}

function ScopeNote() {
  return <GoabCallout type="information" emphasis="low">
    <strong>Fictional households, real Lantern records.</strong> Dispatch issues each household a Lantern Pass and funds its support in Lantern Pay. Those records are kept across restarts. No real resident records, messages, EMS dispatch or money.
  </GoabCallout>;
}

function DispatchFooter() {
  return <section className="dispatch-footer" aria-label="Demonstration scope">
    <p><strong>Built here:</strong> area selection, a synthetic roster, budget review, and dispatch that issues a Lantern Pass and funds Lantern Pay allowances for each household. The same pass QR works at the Lantern Pass service desk and the Lantern Pay checkout, and service use updates the resident and program views. <strong>Envisioned:</strong> consented resident lookup, proactive outreach, verified EMS handoff and provider settlement. <a href="/about">See the complete story</a></p>
    <p>Tabs are role previews, not access control. Do not enter real information.</p>
  </section>;
}

type HandoffTarget = "claim" | "desk" | "cashier";
/** A QR that opens a Lantern page on another device, carrying short-lived access so the phone skips the access token. */
function HandoffQr({ target, residentToken, title, text, alt }: { target: HandoffTarget; residentToken?: string; title: string; text: string; alt: string }) {
  const [qr, setQr] = useState<{ url: string; qrSvg: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function show() {
    setBusy(true); setError("");
    try { setQr(await demoApi("/handoff", { method: "POST", body: { target, residentToken } })); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <div className="dispatch-handoff">
    <p className="dispatch-handoff-title">{title}</p>
    <p className="dispatch-small">{text}</p>
    {qr && <img className="dispatch-qr dispatch-qr-small" src={svgSource(qr.qrSvg)} width={176} height={176} alt={alt} />}
    <div className="dispatch-handoff-actions">
      <GoabButton type="secondary" size="compact" leadingIcon="qr-code" disabled={busy} onClick={show}>{qr ? "Show a new QR code" : "Show QR code"}</GoabButton>
      {qr && <a href={qr.url} target="_blank" rel="noopener noreferrer">Open on this device</a>}
    </div>
    {qr && <p className="dispatch-small">This QR code skips the access token for 10 minutes. After that, show a new one.</p>}
    {error && <p className="dispatch-inline-error" role="alert">{error}</p>}
  </div>;
}

/** The household's first move: put this pass on their phone. Shown open, refreshed before its 10-minute access grant lapses. */
function PhoneStart({ token, firstName, level }: { token: string; firstName: string; level: 2 | 3 }) {
  const Heading = level === 2 ? "h2" : "h3";
  const [qr, setQr] = useState<{ url: string; qrSvg: string }>();
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setQr(await demoApi("/handoff", { method: "POST", body: { target: "claim", residentToken: token } })); setError(""); }
    catch (e) { setQr(undefined); setError(message(e)); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  useInterval(load, true, 8 * 60_000);
  return <section className="dispatch-phone dispatch-no-print" aria-labelledby={`phone-${token}`}>
    <div className="dispatch-phone-copy">
      <Heading id={`phone-${token}`}>Open this pass in Lantern Pass on a phone</Heading>
      {qr && <a className="story-primary" href={qr.url} target="_blank" rel="noopener noreferrer">Open on this device</a>}
      <p>Or scan the phone setup code. {firstName}'s web pass works immediately; Apple Wallet and Google Wallet are offered when available.</p>
      {!qr && !error && <p role="status">Preparing the phone code…</p>}
      {error && <div role="alert"><p className="dispatch-inline-error">{error}</p><GoabButton type="secondary" size="compact" onClick={load}>Try again</GoabButton></div>}
      <p className="dispatch-small">This sets up the household's own phone. It is not the code partners scan. It skips the access token for 10 minutes and refreshes on its own.</p>
    </div>
    {qr && <figure className="dispatch-phone-qr">
      <img className="dispatch-qr" src={svgSource(qr.qrSvg)} width={176} height={176} alt="Phone setup QR code that opens this household's pass in Lantern Pass" />
      <figcaption>Phone setup code</figcaption>
    </figure>}
  </section>;
}

function PassCard({ pass, headingId, level }: { pass: ResidentView; headingId?: string; level: 2 | 3 }) {
  const Heading = level === 2 ? "h2" : "h3";
  const live = pass.pass?.status === "active" && !pass.pass.replaced && pass.qrSvg;
  return <article className="dispatch-pass" aria-labelledby={headingId}>
    <header><span className="dispatch-pass-brand">Lantern Pass</span><GoabBadge type="information" content="Fictional household" /></header>
    <Heading id={headingId}>{pass.firstName}'s household support</Heading>
    {!pass.pass
      ? <GoabCallout type="important" emphasis="low" heading="Pass not issued yet">Dispatch for this household is not complete. Government staff can retry it without issuing a second pass.</GoabCallout>
      : pass.pass.replaced
        ? <GoabCallout type="information" emphasis="low" heading="This pass was replaced">A service desk issued this household a replacement pass, so this letter's QR code no longer works. Use the replacement.</GoabCallout>
        : !live
          ? <GoabCallout type="important" emphasis="low" heading={pass.pass.status === "expired" ? "This pass has expired" : "This pass cannot be used right now"}>Do not use this QR at checkout. Return to Government to check the household, or start a new synthetic dispatch to try the journey.</GoabCallout>
        : <div className="dispatch-pass-scan">
          <figure className="dispatch-partner-qr">
            <figcaption>For partners to scan</figcaption>
            <img className="dispatch-qr" src={svgSource(pass.qrSvg!)} width={232} height={232} alt={`Lantern Pass QR code for pass ${pass.pass.shortCode}`} />
          </figure>
          <div>
            <p className="dispatch-partner-note"><strong>Pharmacy, lodging, grocery store or service-desk staff scan this code</strong> to use the support below. It is not the phone setup code.</p>
            <dl className="dispatch-pass-codes">
              <div><dt>Pass code</dt><dd>{pass.pass.shortCode}</dd></div>
              <div><dt>Household PIN</dt><dd>{pass.pin}</dd></div>
            </dl>
            <p className="dispatch-small">Keep this letter and PIN private. Show the partner QR, then enter the PIN yourself at checkout. Valid until {day(pass.pass.expiresAt)}.</p>
          </div>
        </div>}
    <GoabTable width="100%">
      <table>
        <caption>Support funded on this pass</caption>
        <thead><tr><th>Support</th><th className="goa-table-number-header">Available</th><th className="goa-table-number-header">Funded</th></tr></thead>
        <tbody>{pass.services.map(s => <tr key={s.id}>
          <td>{s.label}<small>{s.provider} · fictional partner</small></td>
          <td className="goa-table-number-column">{cad(s.available, unfunded(pass.state))}</td>
          <td className="goa-table-number-column">{cad(s.allocated, unfunded(pass.state))}</td>
        </tr>)}</tbody>
      </table>
    </GoabTable>
    <p className="dispatch-pass-delivery">{pass.delivery === "assisted" ? "Assisted handoff: reception prints this letter with the household." : "Digital pass. No SMS or email was sent."} No phone? Use the printed letter, or ask reception for help.</p>
    <footer>Not a booking, identity document or guarantee of service. Help remains available without a pass.</footer>
  </article>;
}

function CheckoutNext({ pass, token, balancesCurrent, programId = "", focus = false }: { pass: ResidentView; token: string; balancesCurrent: boolean; programId?: string; focus?: boolean }) {
  const available = balancesCurrent ? pass.services.filter(spendable) : [];
  const [chosen, setChosen] = useState<Service>();
  const service = available.find(s => s.id === chosen) ?? available.find(s => s.id === "groceries") ?? available[0];
  const [continuation] = useState(requestKey);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const preparation = useRef(0);
  const usable = activeResident(pass) && !!service;
  const prepare = useCallback(async () => {
    const attempt = ++preparation.current;
    if (!usable || !service) { setUrl(""); return; }
    try {
      const result = await demoApi<{ url: string }>("/handoff", { method: "POST", body: { target: "checkout", residentToken: token, service: service.id, continuation, returnView: programId ? "impact" : "resident" } });
      if (attempt === preparation.current) { setUrl(result.url); setError(""); }
    } catch (e) { if (attempt === preparation.current) { setUrl(""); setError(message(e)); } }
  }, [usable, service?.id, token, continuation, programId]);
  useEffect(() => { setUrl(""); void prepare(); return () => { preparation.current++; }; }, [prepare]);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  useInterval(prepare, usable, 60_000);
  return <section className="dispatch-next dispatch-no-print" aria-labelledby="checkout-next-heading">
    <h3 id="checkout-next-heading" ref={heading} tabIndex={-1}>Next: use {pass.firstName}'s pass</h3>
    {!usable ? <p>{!balancesCurrent ? "Current balances are unavailable. Checkout will be ready when the balances refresh." : pass.state !== "ready" ? "Funding is not complete yet. Return to Government and retry the incomplete household." : "There is no confirmed, active support available to spend. Check the pass and balances above before continuing."}</p> : <>
      <p>Try a small demo purchase. Checkout opens in a new tab with this pass and a matching store already selected. Keep this letter open for the household PIN.</p>
      {available.length > 1 && <label className="dispatch-service-choice">Support to try
        <select name="journey-service" value={service.id} onChange={e => { setUrl(""); setChosen(available.find(s => s.id === e.target.value)?.id); }}>
          {available.map(s => <option key={s.id} value={s.id}>{s.label} · {cad(s.available)}</option>)}
        </select>
      </label>}
      {url ? <a className="story-primary" href={url} target="_blank" rel="noopener noreferrer" onClick={e => {
        try { localStorage.setItem(JOURNEY_KEY + continuation, JSON.stringify({ programId, residentToken: token })); }
        catch { e.preventDefault(); setError("This browser cannot remember your return to this household. Allow site storage, then try again."); }
      }}>Next: try this pass at checkout</a> : !error && <p role="status">Preparing this household's checkout…</p>}
      <p className="dispatch-small">Step 3 of 4. After the purchase, select “{programId ? "See the government update" : "See the household update"}” in checkout. No real money moves.</p>
    </>}
    {error && <div role="alert"><p>{error}</p><GoabButton type="secondary" onClick={prepare}>Prepare checkout again</GoabButton></div>}
  </section>;
}

export function ResidentPass({ token, level = 2, providers, programId, checkoutFirst = false }: { token: string; level?: 2 | 3; providers?: () => void; programId?: string; checkoutFirst?: boolean }) {
  const [pass, setPass] = useState<ResidentView>();
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);
  const load = useCallback(async () => {
    try { setPass(await demoApi<ResidentView>(`/passes/${encodeURIComponent(token)}`)); setError(""); setMissing(false); }
    catch (e) {
      if (e instanceof DemoError && e.status === 404) { setPass(undefined); setMissing(true); }
      setError(message(e));
    }
  }, [token]);
  useEffect(() => { load(); }, [load]);
  useInterval(load, !!pass);
  const Sub = level === 2 ? "h3" : "h4";
  if (!pass) {
    if (!error) return <p role="status">Loading the household pass…</p>;
    return <div role="alert"><GoabCallout type={missing ? "important" : "emergency"} emphasis="low">
      <strong>{missing ? "Pass not found." : "The pass could not load."}</strong> {error} {missing && <a href="/dispatch">Open the dispatch portal</a>}
    </GoabCallout></div>;
  }
  const activity = [...pass.events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return <div className="dispatch-resident">
    <div role="alert">
      {error && <GoabCallout type="important" emphasis="low"><strong>Showing the last loaded balances.</strong> {error}</GoabCallout>}
      {!error && pass.sources.message && <GoabCallout type="important" emphasis="low"><strong>Some details are unavailable.</strong> {pass.sources.message}</GoabCallout>}
    </div>
    {checkoutFirst && <CheckoutNext pass={pass} token={token} balancesCurrent={!error && pass.sources.pay === "ok"} programId={programId} focus />}
    {!checkoutFirst && pass.pass?.status === "active" && !pass.pass.replaced && <PhoneStart token={token} firstName={pass.firstName} level={level} />}
    <PassCard pass={pass} level={level} headingId={`pass-heading-${token}`} />
    {new URLSearchParams(location.search).has("used") && <GoabCallout type="information" heading="Back with the same household">
      Check the balances above and Pass activity below for the checkout result. No real money moved.
    </GoabCallout>}
    {!checkoutFirst && <CheckoutNext pass={pass} token={token} balancesCurrent={!error && pass.sources.pay === "ok"} programId={programId} />}
    <div className="dispatch-actions dispatch-no-print">
      <GoabButton type="secondary" leadingIcon="print" onClick={() => window.print()}>Print letter</GoabButton>
      {providers ? <GoabButton type="tertiary" onClick={providers}>Where to use this pass</GoabButton> : <a href="/dispatch/provider">Where to use this pass</a>}
    </div>
    <section className="dispatch-pass-activity" aria-labelledby={`activity-${token}`}>
      <Sub id={`activity-${token}`}>Pass activity</Sub>
      <p className="dispatch-small">From Lantern Pass. Shows where the pass was used, not where the household is now.</p>
      {activity.length
        ? <ul className="dispatch-events">{activity.map((event, i) => <li key={`${event.at}-${i}`}><strong>{event.what}</strong><small>{event.actor} · {when(event.at)}</small></li>)}</ul>
        : <p>No activity yet.</p>}
    </section>
    {/* A body-level copy lets print CSS hide the GoA header, tabs and portal and print only the letter. */}
    {createPortal(<div className="dispatch-print-root" aria-hidden="true"><PassCard pass={pass} level={2} /></div>, document.body)}
  </div>;
}

function ProviderGuide() {
  return <div className="dispatch-provider">
    <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Where funded support is used">
      <GoabTable width="100%">
        <table>
          <caption>Where funded support is used</caption>
          <thead><tr><th>Support</th><th>Fictional partner</th><th>Where the pass is scanned</th></tr></thead>
          <tbody>{services.map(s => <tr key={s.id}><td>{s.label}</td><td>{s.provider}</td><td>Lantern Pay checkout</td></tr>)}</tbody>
        </table>
      </GoabTable>
    </div>
    <p className="dispatch-small">Check-in and pass checks happen at the Lantern Pass service desk. Funded support is charged at a Lantern Pay checkout, which asks for the household PIN, so the resident's balance and the program ledger update together. Partners see only the allowance for their category: no names, needs, medical notes or home location.</p>
    <div className="dispatch-provider-handoffs">
      <HandoffQr target="desk" title="Lantern Pass service desk" text="Check a pass, check in a household or replace a lost pass. Sign in as shown on that page."
        alt="QR code that opens the Lantern Pass service desk" />
      <HandoffQr target="cashier" title="Lantern Pay checkout" text="Scan the pass QR, enter the amount and have the household enter its PIN. Sign in with the passcode shown on the checkout sign-in."
        alt="QR code that opens the Lantern Pay checkout" />
    </div>
  </div>;
}

function EmptyView({ heading, children, action, onAction }: { heading: string; children: React.ReactNode; action: string; onAction: () => void }) {
  return <div className="dispatch-empty"><p className="dispatch-empty-title">{heading}</p><p>{children}</p><GoabButton type="secondary" onClick={onAction}>{action}</GoabButton></div>;
}

const views = ["Government", "EMS", "Resident", "Provider"] as const;

export function Dispatch() {
  const [returned] = useState(returnedJourney);
  const [impact, setImpact] = useState(returned?.impact ?? false);
  const [checkoutFirst, setCheckoutFirst] = useState(!!returned && !returned.impact);
  const [tab, setTab] = useState(returned && !returned.impact ? 3 : 1);
  const [tabsKey, setTabsKey] = useState(0);
  const focusView = useRef(false);
  const [programId, setProgramId] = useState(() => returned?.programId ?? readProgram());
  const [program, setProgram] = useState<ProgramView>();
  const [areaHouseholds, setAreaHouseholds] = useState(() => generateHouseholds(["pine"]));
  const [generateError, setGenerateError] = useState("");
  const [boundaries, setBoundaries] = useState<MapPoint[][]>([zones[0].boundary]);
  const [mapVersion, setMapVersion] = useState(0);
  const [included, setIncluded] = useState<string[]>(() => generateHouseholds(["pine"]).map(h => h.id));
  const [focused, setFocused] = useState("PINE-01");
  const [days, setDays] = useState(3);
  const [choices, setChoices] = useState<Record<string, Service[]>>({});
  const [delivery, setDelivery] = useState<"digital" | "assisted">("digital");
  const [review, setReview] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [dispatchError, setDispatchError] = useState<{ heading: string; text: string }>();
  const [incompleteNote, setIncompleteNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [residentToken, setResidentToken] = useState(returned?.residentToken ?? "");
  const [previewToken, setPreviewToken] = useState("");
  const letterTrigger = useRef<HTMLButtonElement | null>(null);
  const letterScroll = useRef({ left: 0, top: 0 });
  const [showNext, setShowNext] = useState(false);
  const nextHeading = useRef<HTMLHeadingElement>(null);
  const impactHeading = useRef<HTMLHeadingElement>(null);
  // Kept until the server answers, so a resent create finishes the same program instead of dispatching twice.
  const createKey = useRef("");

  const dispatched = program?.households ?? [];
  const issuedFor = (id: string) => dispatched.find(h => h.rosterId === id);
  const incomplete = dispatched.filter(h => h.state !== "ready");
  const households = areaHouseholds;
  const household = households.find(candidate => candidate.id === focused);
  const servicesFor = (h: Household) => choices[h.id] ?? recommended(h);
  const pending = households.filter(h => included.includes(h.id) && !issuedFor(h.id));
  const drafts = pending.map(h => ({ household: h, amounts: allocation(h, days, servicesFor(h)) }));
  const breakdown = Object.fromEntries(services.map(s => [s.id, drafts.reduce((sum, d) => sum + d.amounts[s.id], 0)])) as Record<Service, number>;
  const needsReview = households.filter(h => h.needs.length);
  const selected = dispatched.find(h => h.residentToken === residentToken) ?? dispatched.at(-1);
  const previewIndex = tab === 1 ? dispatched.findIndex(h => h.residentToken === previewToken) : -1;
  const preview = dispatched[previewIndex];
  const totals = program?.totals;
  const selectedEvents = program?.events.filter(e => e.rosterId === selected?.rosterId) ?? [];
  const nextHousehold = selected?.state === "ready" && selected.passStatus === "active" && !selected.replaced ? selected : undefined;
  useEffect(() => {
    if (showNext) nextHeading.current?.focus();
  }, [showNext]);
  useEffect(() => {
    if (impact && program) impactHeading.current?.focus();
  }, [impact, !!program]);
  useEffect(() => {
    if (returned && !returned.programId) location.replace(`/dispatch/pass/${encodeURIComponent(returned.residentToken)}${returned.impact ? "?used=1" : "?next=checkout"}`);
  }, [returned]);

  const forgetProgram = useCallback(() => { saveProgram(""); setProgramId(""); setProgram(undefined); }, []);
  const adopt = useCallback((result: Dispatched) => {
    createKey.current = "";
    saveProgram(result.programId); setProgramId(result.programId); setProgram(result.program);
  }, []);
  const loadProgram = useCallback(async () => {
    if (!programId) return;
    try { setProgram(await demoApi<ProgramView>("/program", { program: programId })); setError(""); }
    catch (e) {
      if (e instanceof DemoError && e.status === 404) {
        forgetProgram();
        setError("The dispatch this browser was showing is not on record here. Start a new dispatch.");
      } else setError(message(e));
    }
  }, [programId, forgetProgram]);
  useEffect(() => { loadProgram(); }, [loadProgram]);
  useInterval(loadProgram, dispatched.length > 0);
  useEffect(() => {
    if (!focusView.current) return;
    focusView.current = false;
    // The remounted goa-tabs renders its panel and may move focus to a tab after this effect; settle focus on the new view heading.
    let frame = 0, settled = 0;
    const attempt = () => {
      const heading = document.getElementById("dispatch-view-heading");
      const active = document.activeElement;
      if (heading && active !== heading) {
        if (active && active !== document.body && !active.closest("goa-tabs")) return;
        heading.focus();
      }
      if (heading && document.activeElement === heading && ++settled > 5) return;
      frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    const stop = setTimeout(() => cancelAnimationFrame(frame), 1000);
    return () => { cancelAnimationFrame(frame); clearTimeout(stop); };
  }, [tab, tabsKey]);

  function go(next: number) { setPreviewToken(""); setImpact(false); setCheckoutFirst(false); setTab(next); setTabsKey(k => k + 1); focusView.current = true; }
  function closeLetterPreview() {
    setPreviewToken("");
    requestAnimationFrame(() => {
      letterTrigger.current?.focus({ preventScroll: true });
      window.scrollTo({ ...letterScroll.current, behavior: "instant" });
    });
  }
  function changePlan() { setReview(false); setConfirmed(false); setReviewError(""); setConfirmError(""); setDispatchError(undefined); setNotice(""); }
  function updateArea(list: Household[], next: MapPoint[][]) {
    setBoundaries(next); setAreaHouseholds(list); setIncluded(list.map(h => h.id)); setFocused(list[0]?.id ?? ""); setGenerateError("");
    changePlan();
  }
  function generate() {
    if (!areaHouseholds.length) { setGenerateError("No households are inside the boundary. Widen it or choose a preset."); return; }
    document.getElementById("household-review-heading")?.focus();
  }
  function startReview() {
    if (!pending.length) {
      setReviewError("Include at least one household that has not been dispatched yet.");
      return;
    }
    if (drafts.some(d => total(d.amounts) === 0)) { setReviewError("Select at least one funded service for every included household."); return; }
    setReviewError(""); setReview(true); setConfirmed(false); setConfirmError(""); setDispatchError(undefined);
  }
  async function dispatch() {
    setDispatchError(undefined); setShowNext(false);
    if (!confirmed) { setConfirmError("Confirm you reviewed these synthetic allocations."); return; }
    setBusy(true);
    const order = { days, delivery, households: drafts.map(d => ({ householdId: d.household.id, services: servicesFor(d.household) })) };
    const ids = order.households.map(h => h.householdId);
    const finish = (result: Dispatched) => {
      adopt(result); setReview(false); setConfirmed(false);
      const mine = result.program.households.filter(h => ids.includes(h.rosterId));
      setResidentToken(mine[0]?.residentToken ?? "");
      return mine;
    };
    try {
      const result = programId
        ? await demoApi<Dispatched>("/program/passes", { method: "POST", program: programId, body: order })
        : await demoApi<Dispatched>("/programs", { method: "POST", body: { ...order, requestId: createKey.current ||= requestKey() } });
      const mine = finish(result);
      setIncompleteNote("");
      setNotice(`${mine.length} ${mine.length === 1 ? "household has" : "households have"} a Lantern Pass with support funded in Lantern Pay. No messages were sent.`);
      setShowNext(true);
    } catch (e) {
      if (e instanceof DemoError && e.status === 502 && e.data.program) {
        finish(e.data as unknown as Dispatched);
        setIncompleteNote(e.message);
      } else if (e instanceof DemoError && e.status === 409 && programId) {
        await loadProgram(); setReview(false); setConfirmed(false);
        setDispatchError({ heading: "Already dispatched", text: "These households are already in this dispatch, so nothing was issued twice. Their current status is shown below." });
      } else if (e instanceof DemoError && e.status === 404 && programId) {
        forgetProgram();
        setDispatchError({ heading: "Nothing was dispatched", text: "The dispatch this browser was showing is not on record here. Select Dispatch again to start a new one." });
      } else if (e instanceof DemoError && e.status === 0) {
        setDispatchError({ heading: "Dispatch not confirmed", text: "Lantern could not be reached, so this page cannot tell whether the dispatch finished. Select Dispatch again: a resent dispatch finishes the same one and never issues a second pass." });
      } else setDispatchError({ heading: "Nothing was dispatched", text: message(e) });
    } finally { setBusy(false); }
  }
  async function retry() {
    if (!programId) return;
    setBusy(true); setNotice("");
    try {
      adopt(await demoApi<Dispatched>("/program/retry", { method: "POST", program: programId }));
      setIncompleteNote("");
      setNotice("Every household in this dispatch now has a Lantern Pass with funded support. Nothing was issued or funded twice.");
      setShowNext(true);
    } catch (e) {
      if (e instanceof DemoError && e.status === 502 && e.data.program) adopt(e.data as unknown as Dispatched);
      setIncompleteNote(message(e));
    } finally { setBusy(false); }
  }
  function startNew() {
    forgetProgram(); createKey.current = "";
    setAreaHouseholds(generateHouseholds(["pine"])); setBoundaries([zones[0].boundary]); setMapVersion(v => v + 1);
    setIncluded(generateHouseholds(["pine"]).map(h => h.id)); setFocused("PINE-01"); setChoices({}); setDays(3); setDelivery("digital"); changePlan(); setGenerateError("");
    setResidentToken(""); setError(""); setIncompleteNote(""); setStarting(false); setShowNext(false); setImpact(false);
    if (dispatched.length) setNotice("Ready for a new dispatch. The previous dispatch stays on record, and its passes and funded support keep working.");
  }

  const programVisibility = <GoabContainer accent="thick" heading={<h3 className="dispatch-container-heading">Program visibility</h3>}
      actions={dispatched.length ? <GoabButton type="tertiary" size="compact" leadingIcon="refresh" onClick={loadProgram}>Refresh</GoabButton> : undefined}>
      <p>Balances come from Lantern Pay and activity from Lantern Pass. A service event shows where a pass was used, not where a person is now. No GPS, continuous tracking or real money.</p>
      {program?.sources.message && <GoabCallout type="important" emphasis="low" heading="Some figures are unavailable">{program.sources.message}</GoabCallout>}
      <dl className="dispatch-ledger">
        <div><dt>Dispatched plan · {dispatched.length} {dispatched.length === 1 ? "household" : "households"}</dt><dd>{money(totals?.planned ?? 0)}</dd></div>
        <div><dt>Funded in Lantern Pay</dt><dd>{cad(totals ? totals.allocated : 0)}</dd></div>
        <div><dt>Used at partners</dt><dd>{cad(totals ? totals.spent : 0)}</dd></div>
        <div><dt>Available to households</dt><dd>{cad(totals ? totals.available : 0)}</dd></div>
      </dl>
      {!dispatched.length ? <p className="dispatch-small">Nothing dispatched yet. After dispatch, checkouts on any device update this view.</p> : <>
        <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Support by service">
          <GoabTable width="100%">
            <table>
              <caption>Support by service</caption>
              <thead><tr><th>Support</th><th className="goa-table-number-header">Planned</th><th className="goa-table-number-header">Funded</th><th className="goa-table-number-header">Used</th><th className="goa-table-number-header">Available</th></tr></thead>
              <tbody>{totals!.byService.filter(s => s.planned > 0).map(s => <tr key={s.id}><td>{s.label}</td>
                <td className="goa-table-number-column">{money(s.planned)}</td><td className="goa-table-number-column">{cad(s.allocated)}</td>
                <td className="goa-table-number-column">{cad(s.spent)}</td><td className="goa-table-number-column">{cad(s.available)}</td></tr>)}</tbody>
            </table>
          </GoabTable>
        </div>
        <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Dispatched households">
          <GoabTable width="100%">
            <table>
              <caption>Dispatched households</caption>
              <thead><tr><th>Household</th><th>Pass</th><th>Status</th><th className="goa-table-number-header">Available</th><th>Letter</th></tr></thead>
              <tbody>{dispatched.map(h => <tr key={h.residentToken}>
                <td>{h.firstName} · {h.rosterId}<small>{h.delivery === "assisted" ? "Assisted / printed" : "Digital pass"}</small></td>
                <td className="dispatch-code">{h.shortCode ?? "Not issued"}{h.replaced && <small>Replaced at a service desk</small>}</td>
                <td><StateBadge household={h} /></td>
                <td className="goa-table-number-column">{cad(sumOf(h.services, "available"), unfunded(h.state))}</td>
                <td onClickCapture={e => {
                  // Capture the actual GoA shadow-DOM button, including on browsers that do not focus mouse clicks.
                  letterTrigger.current = e.nativeEvent.composedPath().find((node): node is HTMLButtonElement => node instanceof HTMLButtonElement) ?? null;
                  letterScroll.current = { left: window.scrollX, top: window.scrollY };
                }}><GoabButton type="tertiary" size="compact" onClick={() => setPreviewToken(h.residentToken)}>View letter</GoabButton></td>
              </tr>)}</tbody>
            </table>
          </GoabTable>
        </div>
        {!program!.events.length ? <p className="dispatch-small">No service use yet. A Lantern Pay checkout charge lowers the household balance and appears here.</p> :
          <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Recorded service use">
            <GoabTable width="100%">
              <table>
                <caption>Service use recorded in Lantern Pay · fictional partners · demo transactions</caption>
                <thead><tr><th>When</th><th>Pass</th><th>Support and partner</th><th className="goa-table-number-header">Amount</th></tr></thead>
                <tbody>{program!.events.map((event, i) => <tr key={`${event.at}-${i}`}>
                  <td>{when(event.at)}</td><td className="dispatch-code">{event.shortCode ?? event.rosterId}</td><td>{event.serviceLabel}<small>{event.provider}</small></td>
                  <td className="goa-table-number-column">{money(event.amount)}{event.status === "reversed" && <small>Reversed</small>}</td>
                </tr>)}</tbody>
              </table>
            </GoabTable>
          </div>}
      </>}
    </GoabContainer>;

  const government = <>
    {!impact && <>
    <div className="dispatch-view-intro">
      <h2 id="dispatch-view-heading" tabIndex={-1}>Government planning</h2>
      <p className="dispatch-lead">Select the affected area, review household needs and fund support before anyone reaches a desk.</p>
    </div>
    <div className="dispatch-planning">
      <GoabContainer accent="thick" heading={<h3 className="dispatch-container-heading">1. Select the affected area</h3>} actions={<span className="dispatch-container-meta">Fictional Pine Valley</span>}>
        <AffectedAreaMap key={mapVersion} initialBoundaries={boundaries} onChange={updateArea} />
        <div className="dispatch-actions">
          <GoabButton onClick={generate}>Review selected households</GoabButton>
          <span className="dispatch-meta">{areaHouseholds.length} {areaHouseholds.length === 1 ? "household" : "households"} in selected area</span>
        </div>
        {generateError && <p className="dispatch-inline-error" role="alert">{generateError}</p>}
        <p className="dispatch-small">The fictional roster and budget update with the boundary. Nothing is issued until you review and dispatch. Dispatched households stay unchanged.</p>
      </GoabContainer>
      <GoabContainer accent="thick" heading={<h3 className="dispatch-container-heading">Response budget</h3>}>
        <p className="dispatch-small">Illustrative CAD planning amounts for fictional households. Dispatch funds them as demo allowances in Lantern Pay; no real money moves.</p>
        <GoabFormItem label="Support period">
          <GoabDropdown native name="support-days" value={String(days)} width="100%" onChange={d => { setDays(Number(d.value ?? 3)); changePlan(); }}>
            {[1, 2, 3, 4, 5, 6, 7].map(n => <GoabDropdownItem key={n} value={String(n)} label={`${n} ${n === 1 ? "day / night" : "days / nights"}`} />)}
          </GoabDropdown>
        </GoabFormItem>
        <GoabTable width="100%">
          <table className="dispatch-budget-table">
            <caption>Planned support for households selected and not yet dispatched</caption>
            <thead><tr><th>Support</th><th className="goa-table-number-header">Planned</th></tr></thead>
            <tbody>
              {services.map(s => <tr key={s.id}><td>{s.label}</td><td className="goa-table-number-column">{money(breakdown[s.id])}</td></tr>)}
              <tr className="cost-total"><th scope="row">Selected, not yet dispatched</th><td className="goa-table-number-column">{money(total(breakdown))}</td></tr>
            </tbody>
          </table>
        </GoabTable>
        <p className="dispatch-meta">{pending.length} {pending.length === 1 ? "household" : "households"} · {pending.reduce((sum, h) => sum + h.people, 0)} residents</p>
        <GoabDetails heading="Planning assumptions">
          <ul>{services.map(s => <li key={s.id}>{s.label}: {s.basis}.</li>)}</ul>
          <p>Transport and health support are one-time reserves. No clinical treatment, supplier availability, taxes or contingency are priced. Unused allowances are not spending.</p>
        </GoabDetails>
      </GoabContainer>
    </div>

    <GoabContainer accent="thick" heading={<h3 id="household-review-heading" tabIndex={-1} className="dispatch-container-heading">2. Review households and support</h3>}
      actions={<span className="dispatch-container-meta">{households.length} synthetic {households.length === 1 ? "household" : "households"} · {households.reduce((sum, h) => sum + h.people, 0)} residents</span>}>
      {!households.length ? <p className="dispatch-small">Select an area containing synthetic households to see their needs. Nothing is retrieved from real records.</p> :
        <div className="dispatch-roster-layout">
          <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Synthetic household roster">
            <GoabTable width="100%">
              <table>
                <caption>Check households to include in the next dispatch. Select a household to tailor its support.</caption>
                <thead><tr><th>Include</th><th>Household</th><th className="goa-table-number-header">People</th><th>Support flags</th><th className="goa-table-number-header">Planned</th></tr></thead>
                <tbody>{households.map(h => {
                  const issued = issuedFor(h.id);
                  const planned = issued ? issued.services.reduce((sum, s) => sum + s.planned, 0) : total(allocation(h, days, servicesFor(h)));
                  return <tr key={h.id} className={h.id === focused ? "focused" : ""}>
                    <td><GoabCheckbox name={`include-${h.id}`} ariaLabel={`Include ${h.id}`} checked={included.includes(h.id)} disabled={!!issued}
                      onChange={d => { setIncluded(ids => d.checked ? [...ids, h.id] : ids.filter(id => id !== h.id)); changePlan(); }} /></td>
                    <th scope="row">
                      <GoabButton type="tertiary" size="compact" onClick={() => setFocused(h.id)}>{h.firstName} · {h.id}</GoabButton>
                      <small>{zones.find(z => z.id === h.zone)?.name}{issued ? " · Dispatched" : ""}{h.id === focused ? " · Editing support" : ""}</small>
                    </th>
                    <td className="goa-table-number-column">{h.people}<small>{h.pets} {h.pets === 1 ? "pet" : "pets"}</small></td>
                    <td><Flags household={h} /></td>
                    <td className="goa-table-number-column">{money(planned)}</td>
                  </tr>;
                })}</tbody>
              </table>
            </GoabTable>
          </div>
          {household && (() => {
            const issued = issuedFor(household.id);
            return <section className="dispatch-household" aria-labelledby="household-heading">
              <h4 id="household-heading">{household.firstName}'s support package</h4>
              <p className="dispatch-meta">{household.id} · {household.people} people · {household.pets} {household.pets === 1 ? "pet" : "pets"}</p>
              <Flags household={household} />
              <p className="dispatch-small">Operational flags only. Clinical handoff details stay in the EMS view and never reach Lantern Pass, Lantern Pay or partners.</p>
              {issued
                ? <div className="dispatch-package">
                  <p className="dispatch-meta" id="package-caption">{issued.shortCode ? `Available on pass ${issued.shortCode}` : "Support planned; pass not issued yet"}</p>
                  <ul aria-labelledby="package-caption">{issued.services.map(b => <li key={b.id}>
                    <span>{b.label}</span>
                    <strong>{cad(b.available, unfunded(issued.state))}</strong>
                    <small>{b.provider} · fictional partner · {b.allocated == null ? `${money(b.planned)} planned` : `${money(b.allocated)} funded`}</small>
                  </li>)}</ul>
                </div>
                : <GoabFormItem label="Support for this household">
                  <div className="dispatch-checks" role="group" aria-label={`Support for ${household.firstName}`}>
                    {services.map(s => <GoabCheckbox key={s.id} name={`service-${household.id}-${s.id}`} text={s.label} description={`${s.provider} · fictional partner`}
                      checked={servicesFor(household).includes(s.id)}
                      onChange={d => {
                        const chosen = servicesFor(household);
                        setChoices({ ...choices, [household.id]: d.checked ? [...chosen, s.id] : chosen.filter(id => id !== s.id) });
                        changePlan();
                      }} />)}
                  </div>
                </GoabFormItem>}
              <p className="dispatch-small">{issued ? "Dispatched amounts are locked. Start a new dispatch to try a different plan." : "A reserve is not a booking, medical clearance or a promise of service."}</p>
            </section>;
          })()}
        </div>}
    </GoabContainer>

    {programVisibility}

    <GoabContainer accent="thick" heading={<h3 className="dispatch-container-heading">3. Dispatch the support, not another form</h3>}>
      <p>Each selected household gets one Lantern Pass, and its support is funded in Lantern Pay. No contact details are collected and no messages are sent.</p>
      {(!dispatched.length || pending.length > 0) && <>
      <GoabFormItem label="Household handoff">
        <GoabRadioGroup name="delivery" value={delivery} onChange={d => { setDelivery(d.value as "digital" | "assisted"); changePlan(); }}>
          <GoabRadioItem value="digital" label="Digital pass" description="The household opens its pass on a phone from the letter. No message is sent." />
          <GoabRadioItem value="assisted" label="Assisted / printed letter" description="Reception prints the letter, with its QR code and PIN, with the household." />
        </GoabRadioGroup>
      </GoabFormItem>
      {!review
        ? <GoabButton onClick={startReview}>Review dispatch · {pending.length} {pending.length === 1 ? "household" : "households"}</GoabButton>
        : <div className="dispatch-review">
          <h4>Confirm the dispatch</h4>
          <p>{pending.length} {pending.length === 1 ? "household" : "households"} · {money(total(breakdown))} in support · {days} {days === 1 ? "day / night" : "days / nights"} · {delivery === "assisted" ? "assisted / printed letter" : "digital pass"}</p>
          <GoabFormItem label="Review" error={confirmError}>
            <GoabCheckbox name="dispatch-confirmed" checked={confirmed} error={!!confirmError} text="I reviewed these synthetic allocations. This issues Lantern Passes and funds Lantern Pay allowances for fictional households."
              onChange={d => { setConfirmed(d.checked); setConfirmError(""); }} />
          </GoabFormItem>
          <GoabButtonGroup alignment="start">
            <GoabButton disabled={busy} onClick={dispatch}>{busy ? "Dispatching…" : `Dispatch ${pending.length} ${pending.length === 1 ? "pass" : "passes"}`}</GoabButton>
            <GoabButton type="secondary" onClick={() => { setReview(false); setConfirmError(""); }}>Back to review</GoabButton>
          </GoabButtonGroup>
        </div>}
      </>}
      <div role="alert">
        {reviewError && <p className="dispatch-inline-error">{reviewError}</p>}
        {dispatchError && <GoabCallout type="emergency" emphasis="medium" heading={dispatchError.heading}>{dispatchError.text}</GoabCallout>}
        {incomplete.length > 0 && <GoabCallout type="important" emphasis="medium" heading="Dispatch not complete">
          <p>{incomplete.length} of {dispatched.length} households are not ready yet. A household is ready only when it has a Lantern Pass and its support is funded in Lantern Pay.</p>
          <ul className="dispatch-incomplete">{incomplete.map(h => <li key={h.rosterId}>
            <strong>{h.firstName} · {h.rosterId}:</strong> {h.state === "pending" ? "no pass yet" : "pass issued, support not funded"}{h.error ? `. ${h.error.message}` : ""}
          </li>)}</ul>
          {incompleteNote && <p className="dispatch-small">{incompleteNote}</p>}
          <GoabButton type="secondary" leadingIcon="refresh" disabled={busy} onClick={retry}>Retry incomplete households</GoabButton>
        </GoabCallout>}
      </div>
      {nextHousehold && !incomplete.length && <section className="dispatch-next" aria-labelledby="dispatch-next-heading">
        <h3 id="dispatch-next-heading" ref={nextHeading} tabIndex={-1}>Support is ready. Now become the resident.</h3>
        <p>{nextHousehold.firstName}'s household has a funded pass. Open the actual letter, then use that same pass for a demo purchase.</p>
        <GoabButton onClick={() => { setResidentToken(nextHousehold.residentToken); go(3); }}>Next: open {nextHousehold.firstName}'s pass</GoabButton>
        <p className="dispatch-small">Step 2 of 4. You stay with this household through checkout and the government update.</p>
      </section>}
      {selected?.state === "ready" && !nextHousehold && !incomplete.length && <GoabCallout type="important" heading="Check this household before continuing">
        This pass is expired, replaced, or could not be confirmed. Open its letter to check the status, or start a new synthetic dispatch for a fresh pass and funded support.
        <GoabButton type="secondary" onClick={() => go(3)}>Check the household letter</GoabButton>
      </GoabCallout>}
    </GoabContainer>
    </>}
    {impact && <div className="dispatch-impact">
    <section className="dispatch-next" aria-labelledby="impact-heading">
      <h2 id="impact-heading" ref={impactHeading} tabIndex={-1}>{selectedEvents.length ? "The same support. Now visible to government." : "Your household's government update"}</h2>
      <p>{selected ? `${selected.firstName}'s household · ${selected.shortCode ?? "pass pending"}. ` : ""}{selectedEvents.length ? "The service below came from checkout, not a separate demonstration. The household balance and program spending tell the same story." : "No purchase has been recorded for this household yet. If checkout is still open, finish there first. This view refreshes automatically."}</p>
      {selectedEvents.length > 0 && <ul>{selectedEvents.map((event, i) => <li key={`${event.at}-${i}`}>{event.serviceLabel} · {event.provider} · {money(event.amount)}{event.status === "reversed" ? " (reversed)" : " used"}</li>)}</ul>}
      <GoabButton onClick={() => go(3)}>{selectedEvents.length ? "See remaining support" : "Back to the household pass"}</GoabButton>
      <GoabButton type="tertiary" onClick={() => go(1)}>Back to planning</GoabButton>
      <p className="dispatch-small">Step 4 of 4. Real connected demo records; no real services or payments.</p>
    </section>
    {programVisibility}
    </div>}
  </>;

  const passFact = (h: Household) => {
    const d = issuedFor(h.id);
    if (!d) return "Not dispatched";
    if (d.state === "pending") return "Dispatch incomplete: no pass yet";
    return `Pass issued${d.state === "ready" ? "" : ", funding pending"}; no clinical clearance implied`;
  };
  const ems = <>
    <div className="dispatch-view-intro">
      <h2 id="dispatch-view-heading" tabIndex={-1}>Support needs for EMS review</h2>
      <p className="dispatch-lead">Reported logistics and equipment needs, kept apart from funding. All details are fictional and unverified.</p>
    </div>
    <GoabCallout type="important" emphasis="medium" heading="Coordination prompts, not clinical triage">
      These synthetic reports do not establish acuity, equipment readiness or a safe evacuation route. A trained professional must verify every detail. This portal does not contact EMS, and these notes are never sent to Lantern Pass, Lantern Pay or partners.
    </GoabCallout>
    {!households.length
      ? <EmptyView heading="No area roster yet" action="Select an area" onAction={() => go(1)}>Generate an area roster in Government to preview its support handoffs.</EmptyView>
      : <>
        <h3>{needsReview.length} {needsReview.length === 1 ? "household" : "households"} with reported support needs</h3>
        <p className="dispatch-small">No diagnoses, medication doses or continuous locations are collected. Assembly points are fictional requested pickup locations, not confirmed whereabouts.</p>
        <div className="dispatch-handoffs">{needsReview.map(h => <GoabContainer key={h.id} accent="thin" padding="compact">
          {/* Thin GoA containers hide their heading slot, so the card heading lives in the content. */}
          <div className="dispatch-card-header"><h4 className="dispatch-card-heading">{h.id} · {h.people} {h.people === 1 ? "person" : "people"}</h4><GoabBadge type="important" content="Verify" /></div>
          <Flags household={h} />
          <p>{h.handoff}</p>
          <dl className="dispatch-facts">
            <div><dt>Requested pickup</dt><dd>{h.pickup}</dd></div>
            <div><dt>Communication</dt><dd>{h.language}</dd></div>
            <div><dt>Pass</dt><dd>{passFact(h)}</dd></div>
          </dl>
        </GoabContainer>)}</div>
      </>}
  </>;

  const resident = <>
    <div className="dispatch-view-intro">
      <h2 id="dispatch-view-heading" tabIndex={-1}>Your household. One pass.</h2>
      <p className="dispatch-lead">The household's letter: one Lantern Pass with the support government funded. Open it on a phone, print it, or show it at a service desk or checkout.</p>
    </div>
    {!selected
      ? <EmptyView heading="Nothing dispatched yet" action="Open Government view" onAction={() => go(1)}>Select an area, review household support and dispatch in the Government view.</EmptyView>
      : <div className="dispatch-resident-layout">
        <GoabFormItem label="Fictional household" helpText="Preview selector for staff, not resident sign-in.">
          <GoabDropdown native key={dispatched.map(h => h.residentToken).join()} name="resident-pass" value={selected.residentToken} width="100%" onChange={d => setResidentToken(d.value ?? "")}>
            {dispatched.map(h => <GoabDropdownItem key={h.residentToken} value={h.residentToken} label={`${h.firstName} · ${h.rosterId}`} />)}
          </GoabDropdown>
        </GoabFormItem>
        <ResidentPass key={selected.residentToken} token={selected.residentToken} level={3} providers={() => go(4)} programId={programId} checkoutFirst={checkoutFirst} />
        <GoabButton type="secondary" onClick={() => { setImpact(true); setTab(1); setTabsKey(k => k + 1); }}>See this household's government update</GoabButton>
      </div>}
  </>;

  const provider = <>
    <div className="dispatch-view-intro">
      <h2 id="dispatch-view-heading" tabIndex={-1}>Provide a service. Scan one pass.</h2>
      <p className="dispatch-lead">Partners scan the household's Lantern Pass QR in the existing Lantern Pass service desk and Lantern Pay checkout.</p>
    </div>
    <ProviderGuide />
  </>;

  return <div className="dispatch-app">
    <main id="main" className="dispatch-main">
      <div className="dispatch-title">
        <div>
          <h1>Plan support. Dispatch one pass.</h1>
          <p className="dispatch-lead">Government selects the area and the support. Each household gets one Lantern Pass with support funded in Lantern Pay. Partners scan the same pass, and the program sees the service delivered.</p>
        </div>
        <GoabButton type="secondary" disabled={busy} onClick={() => dispatched.length ? setStarting(true) : startNew()}>Start a new dispatch</GoabButton>
      </div>
      <ScopeNote />
      <ol className="dispatch-progress" aria-label="Your journey">
        {["Plan and dispatch", "Open the household pass", "Use support at checkout", "See the government update"].map((label, i) =>
          <li key={label} aria-current={(impact ? 4 : tab === 3 ? 2 : tab === 4 ? 3 : 1) === i + 1 ? "step" : undefined}>{i + 1}. {label}</li>)}
      </ol>
      {new URLSearchParams(location.search).has("continuation") && !returned && <GoabCallout type="important" heading="The return bookmark is not in this browser">Open the original dispatch tab to see its program update. No records were lost. You can also start a new synthetic dispatch here.</GoabCallout>}
      <div className="dispatch-notices">
        <div role="status" aria-live="polite">{notice && <GoabCallout type="success" emphasis="low">{notice}</GoabCallout>}</div>
        <div role="alert">{error && <GoabCallout type="emergency" emphasis="low"><strong>Check the dispatch.</strong> {error}</GoabCallout>}</div>
      </div>
      <div className="dispatch-tabs">
        {/* GoabTabs also forwards bubbling _change events from GoA form controls inside a panel; only tab details switch views. */}
        <GoabTabs key={tabsKey} initialTab={tab} navigation="none" onChange={d => { if (Number.isInteger(d?.tab) && d.tab !== tab) { setTab(d.tab); setNotice(""); } }}>
          {views.map((name, i) => <GoabTab key={name} heading={name}>
            {tab === i + 1 && (i === 0 ? government : i === 1 ? ems : i === 2 ? resident : provider)}
          </GoabTab>)}
        </GoabTabs>
      </div>
    </main>
    <DispatchFooter />
    {preview && <GoabModal open heading={`${preview.firstName} · ${preview.rosterId}`}
      maxWidth="850px" onClose={closeLetterPreview}
      actions={<div className="dispatch-letter-navigation">
        <GoabButton type="secondary" width="fit-content" ariaLabel="Previous household" disabled={previewIndex === 0}
          onClick={() => setPreviewToken(dispatched[previewIndex - 1].residentToken)}>Previous</GoabButton>
        <span role="status" aria-live="polite" aria-atomic="true">Letter {previewIndex + 1} of {dispatched.length}</span>
        <GoabButton type="secondary" width="fit-content" ariaLabel="Next household" disabled={previewIndex === dispatched.length - 1}
          onClick={() => setPreviewToken(dispatched[previewIndex + 1].residentToken)}>Next</GoabButton>
      </div>}>
      {/* A keyed, open-only letter clears credentials and handoffs between households and owns the only print copy. */}
      <ResidentPass key={preview.residentToken} token={preview.residentToken} level={3} programId={programId} providers={() => go(4)} />
    </GoabModal>}
    <GoabModal open={starting} heading="Start a new dispatch?" onClose={() => setStarting(false)}
      actions={<GoabButtonGroup alignment="end">
        <GoabButton type="secondary" onClick={() => setStarting(false)}>Keep this dispatch</GoabButton>
        <GoabButton onClick={startNew}>Start a new dispatch</GoabButton>
      </GoabButtonGroup>}>
      <p>This dispatch stays on record. Its {dispatched.length} {dispatched.length === 1 ? "pass and its" : "passes and their"} funded support keep working in Lantern Pass and Lantern Pay. This screen then shows only the new dispatch.</p>
    </GoabModal>
  </div>;
}

export function DispatchPassPage({ token }: { token: string }) {
  const checkoutFirst = new URLSearchParams(location.search).get("next") === "checkout";
  const [programId, setProgramId] = useState<string>();
  const [programError, setProgramError] = useState("");
  useEffect(() => {
    const saved = readProgram();
    if (!saved) return;
    let disposed = false;
    demoApi<ProgramView>("/program", { program: saved }).then(program => {
      if (!disposed && program.households.some(h => h.residentToken === token)) setProgramId(saved);
    }).catch(() => {
      if (!disposed) setProgramError("The government return could not be confirmed. You can still use this pass and return to this household's balances.");
    });
    return () => { disposed = true; };
  }, [token]);
  return <div className="dispatch-app">
    <main id="main" className="dispatch-main dispatch-narrow">
      <h1>{checkoutFirst ? "Choose support for checkout" : "Your household letter"}</h1>
      <p className="dispatch-small">Fictional household · funded demo support · no real money or messages.</p>
      {programError && <p role="status">{programError}</p>}
      <ResidentPass token={token} level={2} programId={programId} checkoutFirst={checkoutFirst} />
    </main>
    <DispatchFooter />
  </div>;
}

export function DispatchProviderPage() {
  return <div className="dispatch-app">
    <main id="main" className="dispatch-main dispatch-narrow">
      <h1>Provide a service. Scan one pass.</h1>
      <p className="dispatch-lead">Partners scan the household's Lantern Pass QR in the existing Lantern Pass service desk and Lantern Pay checkout.</p>
      <ScopeNote />
      <ProviderGuide />
    </main>
    <DispatchFooter />
  </div>;
}
