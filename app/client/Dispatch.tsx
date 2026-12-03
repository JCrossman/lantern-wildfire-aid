import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  GoabBadge, GoabButton, GoabButtonGroup, GoabCallout, GoabCheckbox, GoabContainer, GoabDetails, GoabDropdown,
  GoabDropdownItem, GoabFormItem, GoabInput, GoabModal, GoabRadioGroup, GoabRadioItem, GoabTab, GoabTable, GoabTabs,
} from "@abgov/react-components";
import jsQR from "jsqr";
import {
  allocation, generateHouseholds, money, needLabels, PROGRAM_HEADER, recommended, SCAN_PREFIX, services, total, zones,
  type Household, type MapPoint, type Service,
} from "../shared/dispatch-model";
import type { ProgramView, ResidentView, ScanView } from "../server/dispatch";
import { AffectedAreaMap } from "./AffectedAreaMap";
import "./dispatch.css";

class DemoError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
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
    throw new DemoError(0, "The demo server could not be reached. Check your connection and try again.");
  }
  if (response.status === 401) throw new DemoError(401, "Your demo access has expired. Reload the page and enter the access token again.");
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new DemoError(response.status, data.error ?? "That demo step did not work. Try again.");
  return data as T;
}
const message = (e: unknown) => e instanceof Error ? e.message : "That demo step did not work. Try again.";
const svgSource = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const time = (at: string) => new Date(at).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" });

const PROGRAM_KEY = "lantern-dispatch-program";
const readProgram = () => { try { return localStorage.getItem(PROGRAM_KEY) ?? ""; } catch { return ""; } };
const saveProgram = (id: string) => {
  // Without storage the program still works for this page view; only a reload loses its handle.
  try { if (id) localStorage.setItem(PROGRAM_KEY, id); else localStorage.removeItem(PROGRAM_KEY); } catch { /* storage unavailable */ }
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

function ScopeNote() {
  return <GoabCallout type="information" emphasis="low">
    <strong>Demonstration with fictional data.</strong> Fictional places and households. Demo passes live in this demo server's memory and reset when it restarts. No real records, messages, EMS dispatch or money.
  </GoabCallout>;
}

function DispatchFooter() {
  return <section className="dispatch-footer" aria-label="Demonstration scope">
    <p><strong>Built here:</strong> area selection, synthetic roster, budget review, demo passes with scannable QR codes, and a provider scanner that works on another device. <strong>Envisioned:</strong> consented resident lookup, proactive outreach, verified EMS handoff and provider settlement. <a href="/about">See the complete story</a></p>
    <p>Not connected to the separate Lantern Pass or Pay prototypes. Tabs are role previews, not access control. Do not enter real information.</p>
  </section>;
}

/** Reads a dispatch pass QR with the device camera, following the Lantern Pass scanner pattern. */
function Scanner({ onCode }: { onCode: (value: string) => void }) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const latest = useRef(onCode);
  useEffect(() => { latest.current = onCode; });
  useEffect(() => {
    if (!running) return;
    let stopped = false;
    let timer = 0;
    let stream: MediaStream | undefined;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("No camera API");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 720 } }, audio: false });
        if (stopped) { stream.getTracks().forEach(track => track.stop()); return; }
        const element = video.current!;
        element.srcObject = stream;
        await element.play();
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        const scan = () => {
          if (stopped) return;
          if (element.readyState >= 2 && element.videoWidth) {
            canvas.width = element.videoWidth; canvas.height = element.videoHeight;
            context.drawImage(element, 0, 0);
            const found = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: "dontInvert" });
            if (found?.data.startsWith(SCAN_PREFIX)) { latest.current(found.data); setRunning(false); return; }
          }
          timer = window.setTimeout(scan, 180);
        };
        scan();
      } catch {
        if (!stopped) { setError("Camera unavailable. Enter the code below."); setRunning(false); }
      }
    })();
    return () => { stopped = true; window.clearTimeout(timer); stream?.getTracks().forEach(track => track.stop()); };
  }, [running]);
  return <div className="dispatch-scanner">
    <GoabButton type="secondary" leadingIcon={running ? "stop-circle" : "camera"} onClick={() => { setError(""); setRunning(!running); }}>{running ? "Stop camera" : "Scan with camera"}</GoabButton>
    {running && <video ref={video} className="dispatch-video" autoPlay muted playsInline aria-label="Camera view for reading a demo pass QR code" />}
    <p className="dispatch-small">The camera reads the QR on this device. No photo or video is saved or uploaded.</p>
    {error && <p className="dispatch-inline-error" role="alert">{error}</p>}
  </div>;
}

function HandoffQr({ target, residentToken }: { target: "provider" | "pass"; residentToken?: string }) {
  const [qr, setQr] = useState<{ url: string; qrSvg: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const provider = target === "provider";
  async function show() {
    setBusy(true); setError("");
    try { setQr(await demoApi("/handoff", { method: "POST", body: { target, residentToken } })); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <div className="dispatch-handoff">
    <p className="dispatch-handoff-title">{provider ? "Use a phone as the provider scanner" : "Open this pass on another device"}</p>
    <p className="dispatch-small">{provider
      ? "Scan this QR code with a phone to open the provider view there. Then point that phone's camera at the resident's pass QR."
      : "Scan this QR code with a phone to carry the pass there. Balances stay in sync through the demo server."}</p>
    {qr && <img className="dispatch-qr dispatch-qr-small" src={svgSource(qr.qrSvg)} width={176} height={176} alt={provider ? "QR code that opens the provider view" : "QR code that opens this pass on another device"} />}
    <div className="dispatch-handoff-actions">
      <GoabButton type="secondary" size="compact" leadingIcon="qr-code" disabled={busy} onClick={show}>{qr ? "Show a new QR code" : "Show QR code"}</GoabButton>
      <a href={provider ? "/dispatch/provider" : `/dispatch/pass/${residentToken}`}>{provider ? "Open the provider view on this device" : "Open this pass on its own page"}</a>
    </div>
    {qr && <p className="dispatch-small">If the phone asks for access, show a new QR code or enter the demo access token.</p>}
    {error && <p className="dispatch-inline-error" role="alert">{error}</p>}
  </div>;
}

function PassCard({ pass, headingId, level }: { pass: ResidentView; headingId?: string; level: 2 | 3 }) {
  const Heading = level === 2 ? "h2" : "h3";
  return <article className="dispatch-pass" aria-labelledby={headingId}>
    <header><span className="dispatch-pass-brand">Lantern Pass</span><GoabBadge type="important" content="Demo only" /></header>
    <Heading id={headingId}>{pass.firstName}'s household support</Heading>
    <div className="dispatch-pass-scan">
      <img className="dispatch-qr" src={svgSource(pass.qrSvg)} width={232} height={232} alt={`QR code for demo pass ${pass.code}`} />
      <div className="dispatch-pass-code">
        <span>Pass code</span>
        <strong>{pass.code}</strong>
        <p>Show the QR code, or read out this code, at a participating provider.</p>
      </div>
    </div>
    <GoabTable width="100%">
      <table>
        <caption>Support on this pass</caption>
        <thead><tr><th>Service</th><th className="goa-table-number-header">Available</th><th className="goa-table-number-header">Allocated</th></tr></thead>
        <tbody>{pass.services.map(s => <tr key={s.id}>
          <td>{s.label}<small>{s.provider} · fictional</small></td>
          <td className="goa-table-number-column">{money(s.available)}</td>
          <td className="goa-table-number-column">{money(s.allocated)}</td>
        </tr>)}</tbody>
      </table>
    </GoabTable>
    <p className="dispatch-pass-delivery">{pass.delivery === "assisted" ? "Assisted handoff selected. Reception can print this pass." : "Digital pass preview. No SMS or email was sent."} No phone? Use a printed copy or ask reception for help.</p>
    <footer>Not a booking, identity credential or guarantee of service. Help must remain available without a pass. Works only in this dispatch demo, not in the separate Lantern Pass or Pay prototypes.</footer>
  </article>;
}

export function ResidentPass({ token, level = 2, onTry }: { token: string; level?: 2 | 3; onTry?: (code: string) => void }) {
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
    if (!error) return <p role="status">Loading the demo pass…</p>;
    return <div role="alert"><GoabCallout type={missing ? "important" : "emergency"} emphasis="low">
      <strong>{missing ? "Pass not available." : "The pass could not load."}</strong> {error} {missing && <a href="/dispatch">Open the dispatch demo</a>}
    </GoabCallout></div>;
  }
  return <div className="dispatch-resident">
    <div role="alert">{error && <GoabCallout type="important" emphasis="low"><strong>Showing the last loaded balances.</strong> {error}</GoabCallout>}</div>
    <PassCard pass={pass} level={level} headingId={`pass-heading-${pass.householdId}`} />
    <div className="dispatch-actions dispatch-no-print">
      {onTry && <GoabButton onClick={() => onTry(pass.code)}>Try this pass at a provider</GoabButton>}
      <GoabButton type="secondary" leadingIcon="print" onClick={() => window.print()}>Print this pass</GoabButton>
    </div>
    <section className="dispatch-pass-activity" aria-labelledby={`activity-${pass.householdId}`}>
      <Sub id={`activity-${pass.householdId}`}>Service activity</Sub>
      <p className="dispatch-small">Providers see only their service allowance. A service event records where the pass was used, not where you are now.</p>
      {pass.events.length
        ? <ul className="dispatch-events">{[...pass.events].reverse().map((event, i) => <li key={i}><strong>{event.provider}</strong> · {event.serviceLabel} · {money(event.amount)} · {time(event.at)}</li>)}</ul>
        : <p>No services recorded yet.</p>}
    </section>
    <HandoffQr target="pass" residentToken={token} />
    {/* A body-level copy lets print CSS hide the GoA header, tabs and portal and print only the pass. */}
    {createPortal(<div className="dispatch-print-root" aria-hidden="true"><PassCard pass={pass} level={2} /></div>, document.body)}
  </div>;
}

export function ProviderScanner({ initialCode = "", onRecorded }: { initialCode?: string; onRecorded?: () => void }) {
  const [service, setService] = useState<Service>("groceries");
  const [code, setCode] = useState(initialCode);
  const [codeError, setCodeError] = useState("");
  const [result, setResult] = useState<{ value: string; view: ScanView }>();
  const [amount, setAmount] = useState("25.00");
  const [amountError, setAmountError] = useState("");
  const [holder, setHolder] = useState(false);
  const [holderError, setHolderError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  function clearResult() { setResult(undefined); setHolder(false); setHolderError(""); setAmountError(""); }
  async function check(value: string, via: "camera" | "code") {
    setNotice(""); setError(""); setCodeError(""); clearResult();
    if (via === "code" && value.trim().length < 4) { setCodeError("Enter the pass code printed under the QR code."); return; }
    setBusy(true);
    try { setResult({ value, view: await demoApi<ScanView>("/scan", { method: "POST", body: { value, service } }) }); }
    catch (e) { if (via === "code") setCodeError(message(e)); else setError(message(e)); }
    finally { setBusy(false); }
  }
  async function record() {
    if (!result) return;
    setNotice(""); setError("");
    const value = amount.trim();
    const amountMessage = /^\d{1,6}(?:\.\d{1,2})?$/.test(value) && Number(value) > 0 ? "" : "Enter an amount greater than zero, with up to two decimal places.";
    const holderMessage = holder ? "" : "Confirm the pass holder is present before recording a service.";
    setAmountError(amountMessage); setHolderError(holderMessage);
    if (amountMessage || holderMessage) return;
    setBusy(true);
    try {
      const view = await demoApi<ScanView>("/redeem", { method: "POST", body: { value: result.value, service, amount: value, holderConfirmed: true } });
      setResult({ value: result.value, view }); setHolder(false);
      setNotice(`${view.provider} has a simulated payable of ${money(Math.round(Number(value) * 100))}. No payment was made.`);
      onRecorded?.();
    } catch (e) {
      if (e instanceof DemoError && e.status === 400) setAmountError(message(e)); else setError(message(e));
    } finally { setBusy(false); }
  }
  const view = result?.view;
  return <div className="dispatch-provider-flow">
    <GoabFormItem label="Your service" helpText="Choose the fictional provider you are acting as.">
      <GoabDropdown name="provider-service" value={service} width="100%" onChange={d => { setService((d.value ?? "groceries") as Service); clearResult(); setNotice(""); }}>
        {services.map(s => <GoabDropdownItem key={s.id} value={s.id} label={`${s.provider} · ${s.label}`} />)}
      </GoabDropdown>
    </GoabFormItem>
    <Scanner onCode={value => check(value, "camera")} />
    <div className="dispatch-code-entry">
      <GoabFormItem label="Or enter the pass code" helpText="Printed under the QR code, for example DEMO-PINE-01-ACDE." error={codeError}>
        <GoabInput name="pass-code" value={code} width="100%" autoComplete="off" error={!!codeError}
          onChange={d => { setCode(d.value); setCodeError(""); }} onKeyPress={d => { if (d.key === "Enter") check(d.value, "code"); }} />
      </GoabFormItem>
      <GoabButton type="secondary" disabled={busy} onClick={() => check(code, "code")}>Check pass</GoabButton>
    </div>
    <div role="status" aria-live="polite">{notice && <GoabCallout type="success" emphasis="medium" heading="Service recorded">{notice}</GoabCallout>}</div>
    <div role="alert">{error && <GoabCallout type="emergency" emphasis="medium" heading="Pass not checked">{error}</GoabCallout>}</div>
    {view && <GoabContainer accent="thin" padding="compact" heading={<h3 className="dispatch-container-heading">{view.serviceLabel}</h3>} actions={<GoabBadge type="success" content="Pass recognized" />}>
      <p className="dispatch-small">Pass {view.code}. Only this service is visible: no name, needs, medical notes or home location.</p>
      <dl className="dispatch-balance"><div><dt>Available now</dt><dd>{money(view.available)}</dd></div><div><dt>Allocated</dt><dd>{money(view.allocated)}</dd></div></dl>
      {view.allocated === 0
        ? <GoabCallout type="important" emphasis="low" heading="No support for this service">This demo pass does not include {view.serviceLabel.toLowerCase()}. Choose another service, or direct the holder to reception.</GoabCallout>
        : view.available === 0
          ? <GoabCallout type="important" emphasis="low" heading="Allowance used">Nothing is left for this service on this pass. Direct the holder to reception for other options.</GoabCallout>
          : <div className="dispatch-record">
            <GoabFormItem label="Service amount (CAD)" error={amountError}>
              <GoabInput name="service-amount" value={amount} leadingContent="$" width="14ch" error={!!amountError} onChange={d => { setAmount(d.value); setAmountError(""); }} />
            </GoabFormItem>
            <GoabFormItem label="Holder confirmation" error={holderError}>
              <GoabCheckbox name="holder-confirmed" checked={holder} error={!!holderError} text="The pass holder is present and agrees to this service (simulated)."
                onChange={d => { setHolder(d.checked); setHolderError(""); }} />
            </GoabFormItem>
            <GoabButton disabled={busy} onClick={record}>Record demo service</GoabButton>
          </div>}
      <p className="dispatch-small">A real provider workflow needs authenticated staff, holder authorization and approved settlement. A simulated payable moves no money.</p>
    </GoabContainer>}
  </div>;
}

function EmptyView({ heading, children, action, onAction }: { heading: string; children: React.ReactNode; action: string; onAction: () => void }) {
  return <div className="dispatch-empty"><p className="dispatch-empty-title">{heading}</p><p>{children}</p><GoabButton type="secondary" onClick={onAction}>{action}</GoabButton></div>;
}

const views = ["Government", "EMS", "Resident", "Provider"] as const;

export function Dispatch() {
  const [tab, setTab] = useState(1);
  const [tabsKey, setTabsKey] = useState(0);
  const focusView = useRef(false);
  const [programId, setProgramId] = useState(readProgram);
  const [program, setProgram] = useState<ProgramView>();
  const [areaHouseholds, setAreaHouseholds] = useState(() => generateHouseholds(["pine"]));
  const [generated, setGenerated] = useState(false);
  const [generateError, setGenerateError] = useState("");
  const [boundaries, setBoundaries] = useState<MapPoint[][]>([zones[0].boundary]);
  const [mapVersion, setMapVersion] = useState(0);
  const [included, setIncluded] = useState<string[]>([]);
  const [focused, setFocused] = useState("");
  const [days, setDays] = useState(3);
  const [choices, setChoices] = useState<Record<string, Service[]>>({});
  const [delivery, setDelivery] = useState<"digital" | "assisted">("digital");
  const [review, setReview] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [dispatchError, setDispatchError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [resetting, setResetting] = useState(false);
  const [residentToken, setResidentToken] = useState("");
  const [providerCode, setProviderCode] = useState("");
  const [providerKey, setProviderKey] = useState(0);

  const passes = program?.passes ?? [];
  const issuedFor = (id: string) => passes.find(pass => pass.householdId === id);
  const households = generated ? areaHouseholds : [];
  const household = households.find(candidate => candidate.id === focused);
  const servicesFor = (h: Household) => choices[h.id] ?? recommended(h);
  const pending = households.filter(h => included.includes(h.id) && !issuedFor(h.id));
  const drafts = pending.map(h => ({ household: h, amounts: allocation(h, days, servicesFor(h)) }));
  const breakdown = Object.fromEntries(services.map(s => [s.id, drafts.reduce((sum, d) => sum + d.amounts[s.id], 0)])) as Record<Service, number>;
  const needsReview = households.filter(h => h.needs.length);
  const selectedPass = passes.find(pass => pass.residentToken === residentToken) ?? passes.at(-1);

  const forgetProgram = useCallback(() => { saveProgram(""); setProgramId(""); setProgram(undefined); }, []);
  const loadProgram = useCallback(async () => {
    if (!programId) return;
    try { setProgram(await demoApi<ProgramView>("/program", { program: programId })); }
    catch (e) {
      if (e instanceof DemoError && e.status === 404) {
        forgetProgram();
        setError("The demo server restarted or this program ended, so its passes are no longer available. Dispatch again to continue.");
      } else setError(message(e));
    }
  }, [programId, forgetProgram]);
  useEffect(() => { loadProgram(); }, [loadProgram]);
  useInterval(loadProgram, passes.length > 0);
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

  function go(next: number) { setTab(next); setTabsKey(k => k + 1); focusView.current = true; }
  function changePlan() { setReview(false); setConfirmed(false); setReviewError(""); setConfirmError(""); setDispatchError(""); setNotice(""); }
  function updateArea(list: Household[], next: MapPoint[][]) {
    setBoundaries(next); setAreaHouseholds(list); setIncluded(list.map(h => h.id)); setFocused(list[0]?.id ?? ""); setGenerateError("");
    changePlan();
  }
  function generate() {
    if (!areaHouseholds.length) { setGenerateError("No households are inside the boundary. Widen it or choose a preset."); return; }
    setGenerated(true); setGenerateError(""); setIncluded(areaHouseholds.map(h => h.id)); setFocused(areaHouseholds[0]?.id ?? "");
    changePlan();
    setNotice(`Generated ${areaHouseholds.length} fictional households. Boundary edits now update this roster and budget. Review needs and support before dispatch.`);
  }
  function startReview() {
    if (!pending.length) {
      setReviewError(generated ? "Include at least one household that does not have a pass yet." : "Generate households from an area first.");
      return;
    }
    if (drafts.some(d => total(d.amounts) === 0)) { setReviewError("Select at least one funded service for every included household."); return; }
    setReviewError(""); setReview(true); setConfirmed(false); setConfirmError(""); setDispatchError("");
  }
  async function dispatch() {
    setDispatchError("");
    if (!confirmed) { setConfirmError("Confirm you reviewed these synthetic allocations."); return; }
    setBusy(true);
    try {
      let id = programId;
      if (!id) {
        id = (await demoApi<{ programId: string }>("/programs", { method: "POST", body: {} })).programId;
        saveProgram(id); setProgramId(id);
      }
      const result = await demoApi<{ issued: number; program: ProgramView }>("/program/passes", {
        method: "POST", program: id,
        body: { days, delivery, households: drafts.map(d => ({ householdId: d.household.id, services: servicesFor(d.household) })) },
      });
      setProgram(result.program);
      setResidentToken(result.program.passes.at(-result.issued)?.residentToken ?? "");
      setReview(false); setConfirmed(false);
      setNotice(`${result.issued} demo passes dispatched. No messages were sent. Open Resident to see a pass and its QR code, then scan it in Provider on this device or a phone.`);
    } catch (e) {
      if (e instanceof DemoError && e.status === 404) {
        forgetProgram();
        setDispatchError("The demo program had ended, so nothing was dispatched. Select Dispatch again to start a new program.");
      } else setDispatchError(message(e));
    } finally { setBusy(false); }
  }
  async function reset() {
    setBusy(true);
    try { if (programId) await demoApi("/program", { method: "DELETE", program: programId }); }
    catch (e) {
      if (!(e instanceof DemoError && e.status === 404)) { setError(message(e)); setBusy(false); setResetting(false); return; }
    }
    forgetProgram();
    setGenerated(false); setAreaHouseholds(generateHouseholds(["pine"])); setBoundaries([zones[0].boundary]); setMapVersion(v => v + 1);
    setIncluded([]); setFocused(""); setChoices({}); setDays(3); setDelivery("digital"); changePlan(); setGenerateError("");
    setResidentToken(""); setProviderCode(""); setProviderKey(k => k + 1); setError(""); setResetting(false); setBusy(false);
    setNotice("Demo program ended. Its passes no longer work on any device. Other Lantern services were not changed.");
  }
  function startOver() { if (passes.length) setResetting(true); else reset(); }

  const government = <>
    <div className="dispatch-view-intro">
      <h2 id="dispatch-view-heading" tabIndex={-1}>Government planning</h2>
      <p className="dispatch-lead">Select the affected area, review household needs and allocate support before anyone reaches a desk.</p>
    </div>
    <div className="dispatch-planning">
      <GoabContainer accent="thick" heading={<h3 className="dispatch-container-heading">1. Select the affected area</h3>} actions={<span className="dispatch-container-meta">Fictional Pine Valley</span>}>
        <AffectedAreaMap key={mapVersion} initialBoundaries={boundaries} onChange={updateArea} />
        <div className="dispatch-actions">
          <GoabButton onClick={generate}>Generate synthetic households</GoabButton>
          <span className="dispatch-meta">{areaHouseholds.length} households in selected area</span>
        </div>
        {generateError && <p className="dispatch-inline-error" role="alert">{generateError}</p>}
        {generated && <p className="dispatch-small">Boundary edits refresh the roster and budget and cancel any pending review. Issued passes stay unchanged.</p>}
      </GoabContainer>
      <GoabContainer accent="thick" heading={<h3 className="dispatch-container-heading">Response budget</h3>}>
        <p className="dispatch-small">Illustrative CAD planning amounts. Not policy, quotes or approved funding.</p>
        <GoabFormItem label="Support period">
          <GoabDropdown name="support-days" value={String(days)} width="100%" onChange={d => { setDays(Number(d.value ?? 3)); changePlan(); }}>
            {[1, 2, 3, 4, 5, 6, 7].map(day => <GoabDropdownItem key={day} value={String(day)} label={`${day} ${day === 1 ? "day / night" : "days / nights"}`} />)}
          </GoabDropdown>
        </GoabFormItem>
        <GoabTable width="100%">
          <table className="dispatch-budget-table">
            <caption>Planned support for households selected and not yet dispatched</caption>
            <thead><tr><th>Service</th><th className="goa-table-number-header">Planned</th></tr></thead>
            <tbody>
              {services.map(s => <tr key={s.id}><td>{s.label}</td><td className="goa-table-number-column">{money(breakdown[s.id])}</td></tr>)}
              <tr className="cost-total"><th scope="row">Selected, not yet dispatched</th><td className="goa-table-number-column">{money(total(breakdown))}</td></tr>
            </tbody>
          </table>
        </GoabTable>
        <p className="dispatch-meta">{pending.length} households · {pending.reduce((sum, h) => sum + h.people, 0)} residents</p>
        <GoabDetails heading="Planning assumptions">
          <ul>{services.map(s => <li key={s.id}>{s.label}: {s.basis}.</li>)}</ul>
          <p>Transport and health are one-time reserves. No clinical treatment, supplier availability, taxes or contingency are priced. Unused allocations are not spending.</p>
        </GoabDetails>
      </GoabContainer>
    </div>

    <GoabContainer accent="thick" heading={<h3 className="dispatch-container-heading">2. Review households and support</h3>}
      actions={<span className="dispatch-container-meta">{households.length} synthetic households · {households.reduce((sum, h) => sum + h.people, 0)} residents</span>}>
      {!households.length ? <p className="dispatch-small">Generate households from an area to see their needs. Nothing is retrieved from real records.</p> :
        <div className="dispatch-roster-layout">
          <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Synthetic household roster">
            <GoabTable width="100%">
              <table>
                <caption>Check households to include in the next dispatch. Select a household to tailor its support.</caption>
                <thead><tr><th>Include</th><th>Household</th><th className="goa-table-number-header">People</th><th>Support flags</th><th className="goa-table-number-header">Planned</th></tr></thead>
                <tbody>{households.map(h => {
                  const issued = issuedFor(h.id);
                  const planned = issued ? issued.services.reduce((sum, s) => sum + s.allocated, 0) : total(allocation(h, days, servicesFor(h)));
                  return <tr key={h.id} className={h.id === focused ? "focused" : ""}>
                    <td><GoabCheckbox name={`include-${h.id}`} ariaLabel={`Include ${h.id}`} checked={included.includes(h.id)} disabled={!!issued}
                      onChange={d => { setIncluded(ids => d.checked ? [...ids, h.id] : ids.filter(id => id !== h.id)); changePlan(); }} /></td>
                    <th scope="row">
                      <GoabButton type="tertiary" size="compact" onClick={() => setFocused(h.id)}>{h.firstName} · {h.id}</GoabButton>
                      <small>{zones.find(z => z.id === h.zone)?.name}{issued ? " · Pass issued" : ""}{h.id === focused ? " · Editing support" : ""}</small>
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
              <p className="dispatch-small">Operational flags only. Clinical handoff details stay in the EMS view, not the budget or provider view.</p>
              {issued
                ? <GoabTable width="100%">
                  <table>
                    <caption>Support on demo pass {issued.code}</caption>
                    <thead><tr><th>Service</th><th className="goa-table-number-header">Available</th></tr></thead>
                    <tbody>{issued.services.map(b => <tr key={b.id}>
                      <td>{b.label}<small>{b.provider} · fictional</small></td>
                      <td className="goa-table-number-column">{money(b.available)}<small>of {money(b.allocated)}</small></td>
                    </tr>)}</tbody>
                  </table>
                </GoabTable>
                : <GoabFormItem label="Services for this household">
                  <div className="dispatch-checks" role="group" aria-label={`Services for ${household.firstName}`}>
                    {services.map(s => <GoabCheckbox key={s.id} name={`service-${household.id}-${s.id}`} text={s.label} description={`${s.provider} · fictional`}
                      checked={servicesFor(household).includes(s.id)}
                      onChange={d => {
                        const selected = servicesFor(household);
                        setChoices({ ...choices, [household.id]: d.checked ? [...selected, s.id] : selected.filter(id => id !== s.id) });
                        changePlan();
                      }} />)}
                  </div>
                </GoabFormItem>}
              <p className="dispatch-small">{issued ? "Dispatched amounts are locked. Start a new dispatch to try a different plan." : "A reserve is not a booking, medical clearance or a promise of service."}</p>
            </section>;
          })()}
        </div>}
    </GoabContainer>

    <GoabContainer accent="thick" heading={<h3 className="dispatch-container-heading">3. Dispatch the support, not another form</h3>}>
      <p>Each selected household gets one demo pass with a scannable QR code. No contact details are collected and no notifications are sent.</p>
      <GoabFormItem label="Demo handoff">
        <GoabRadioGroup name="delivery" value={delivery} onChange={d => { setDelivery(d.value as "digital" | "assisted"); changePlan(); }}>
          <GoabRadioItem value="digital" label="Digital pass preview" description="Opens on screen or on another device. No message is sent." />
          <GoabRadioItem value="assisted" label="Assisted / printed pass" description="Reception prints the pass with the household." />
        </GoabRadioGroup>
      </GoabFormItem>
      {!review
        ? <GoabButton onClick={startReview}>Review dispatch · {pending.length} households</GoabButton>
        : <div className="dispatch-review">
          <h4>Confirm the simulated dispatch</h4>
          <p>{pending.length} households · {money(total(breakdown))} in support · {days} {days === 1 ? "day / night" : "days / nights"} · {delivery === "assisted" ? "assisted / printed" : "digital preview"}</p>
          <GoabFormItem label="Review" error={confirmError}>
            <GoabCheckbox name="dispatch-confirmed" checked={confirmed} error={!!confirmError} text="I reviewed these synthetic allocations. This creates demo passes only."
              onChange={d => { setConfirmed(d.checked); setConfirmError(""); }} />
          </GoabFormItem>
          <GoabButtonGroup alignment="start">
            <GoabButton disabled={busy} onClick={dispatch}>Dispatch {pending.length} demo passes</GoabButton>
            <GoabButton type="secondary" onClick={() => { setReview(false); setConfirmError(""); }}>Back to review</GoabButton>
          </GoabButtonGroup>
        </div>}
      <div role="alert">
        {reviewError && <p className="dispatch-inline-error">{reviewError}</p>}
        {dispatchError && <GoabCallout type="emergency" emphasis="medium" heading="Nothing was dispatched">{dispatchError}</GoabCallout>}
      </div>
    </GoabContainer>

    <GoabContainer accent="thick" heading={<h3 className="dispatch-container-heading">Program visibility</h3>}
      actions={passes.length ? <GoabButton type="tertiary" size="compact" leadingIcon="refresh" onClick={loadProgram}>Refresh</GoabButton> : undefined}>
      <p>Service events show where a pass was used, not where a person is now. No GPS, continuous tracking or actual payment.</p>
      <dl className="dispatch-ledger">
        <div><dt>Allocated to {passes.length} demo passes</dt><dd>{money(program?.totals.issued ?? 0)}</dd></div>
        <div><dt>Recorded service use (simulated provider payable)</dt><dd>{money(program?.totals.spent ?? 0)}</dd></div>
        <div><dt>Available support</dt><dd>{money(program?.totals.available ?? 0)}</dd></div>
      </dl>
      {!passes.length ? <p className="dispatch-small">No demo passes yet. After dispatch, provider scans on any device update this view.</p> : <>
        <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Support by service">
          <GoabTable width="100%">
            <table>
              <caption>Support by service</caption>
              <thead><tr><th>Service</th><th className="goa-table-number-header">Allocated</th><th className="goa-table-number-header">Used</th><th className="goa-table-number-header">Available</th></tr></thead>
              <tbody>{program!.totals.byService.filter(s => s.allocated > 0).map(s => <tr key={s.id}><td>{s.label}</td>
                <td className="goa-table-number-column">{money(s.allocated)}</td><td className="goa-table-number-column">{money(s.spent)}</td><td className="goa-table-number-column">{money(s.available)}</td></tr>)}</tbody>
            </table>
          </GoabTable>
        </div>
        <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Issued demo passes">
          <GoabTable width="100%">
            <table>
              <caption>Issued demo passes</caption>
              <thead><tr><th>Household</th><th>Pass code</th><th>Handoff</th><th className="goa-table-number-header">Available</th><th>Resident view</th></tr></thead>
              <tbody>{passes.map(pass => <tr key={pass.code}>
                <td>{pass.firstName} · {pass.householdId}</td><td className="dispatch-code">{pass.code}</td>
                <td>{pass.delivery === "assisted" ? "Assisted / printed" : "Digital preview"}</td>
                <td className="goa-table-number-column">{money(pass.services.reduce((sum, s) => sum + s.available, 0))}</td>
                <td><GoabButton type="tertiary" size="compact" onClick={() => { setResidentToken(pass.residentToken); go(3); }}>View pass</GoabButton></td>
              </tr>)}</tbody>
            </table>
          </GoabTable>
        </div>
        {!program!.events.length ? <p className="dispatch-small">No service events yet. A provider scan records a service, lowers the pass balance and adds a simulated payable here.</p> :
          <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Recorded service events">
            <GoabTable width="100%">
              <table>
                <caption>Recorded demo events · fictional providers · payable simulated, not settled</caption>
                <thead><tr><th>Time</th><th>Pass reference</th><th>Service and provider</th><th className="goa-table-number-header">Provider payable</th></tr></thead>
                <tbody>{[...program!.events].reverse().map((event, i) => <tr key={`${event.at}-${i}`}>
                  <td>{time(event.at)}</td><td className="dispatch-code">{event.code}</td><td>{event.serviceLabel}<small>{event.provider}</small></td>
                  <td className="goa-table-number-column">{money(event.amount)}</td>
                </tr>)}</tbody>
              </table>
            </GoabTable>
          </div>}
      </>}
    </GoabContainer>
  </>;

  const ems = <>
    <div className="dispatch-view-intro">
      <h2 id="dispatch-view-heading" tabIndex={-1}>Support needs for EMS review</h2>
      <p className="dispatch-lead">Reported logistics and equipment needs, kept apart from funding. All details are fictional and unverified.</p>
    </div>
    <GoabCallout type="important" emphasis="medium" heading="Coordination prompts, not clinical triage">
      These synthetic reports do not establish acuity, equipment readiness or a safe evacuation route. A trained professional must verify every detail. This demo does not contact EMS.
    </GoabCallout>
    {!households.length
      ? <EmptyView heading="No area roster yet" action="Select an area" onAction={() => go(1)}>Generate an area roster in Government to preview its support handoffs.</EmptyView>
      : <>
        <h3>{needsReview.length} households with reported support needs</h3>
        <p className="dispatch-small">No diagnoses, medication doses or continuous locations are collected. Assembly points are fictional requested pickup locations, not confirmed whereabouts.</p>
        <div className="dispatch-handoffs">{needsReview.map(h => <GoabContainer key={h.id} accent="thin" padding="compact"
          heading={<h4 className="dispatch-container-heading">{h.id} · {h.people} {h.people === 1 ? "person" : "people"}</h4>} actions={<GoabBadge type="important" content="Verify" />}>
          <Flags household={h} />
          <p>{h.handoff}</p>
          <dl className="dispatch-facts">
            <div><dt>Requested pickup</dt><dd>{h.pickup}</dd></div>
            <div><dt>Communication</dt><dd>{h.language}</dd></div>
            <div><dt>Pass</dt><dd>{issuedFor(h.id) ? "Demo pass issued; no clinical clearance implied" : "Not dispatched"}</dd></div>
          </dl>
        </GoabContainer>)}</div>
      </>}
  </>;

  const resident = <>
    <div className="dispatch-view-intro">
      <h2 id="dispatch-view-heading" tabIndex={-1}>Your household. One pass.</h2>
      <p className="dispatch-lead">Support selected for the household, ready to show at a participating provider in this demo.</p>
    </div>
    {!selectedPass
      ? <EmptyView heading="No demo passes yet" action="Open Government view" onAction={() => go(1)}>Select an area, review household support and dispatch demo passes in the Government view.</EmptyView>
      : <div className="dispatch-resident-layout">
        <GoabFormItem label="Fictional household" helpText="Demo selector, not resident sign-in.">
          <GoabDropdown key={passes.map(p => p.residentToken).join()} name="resident-pass" value={selectedPass.residentToken} width="100%" onChange={d => setResidentToken(d.value ?? "")}>
            {passes.map(pass => <GoabDropdownItem key={pass.residentToken} value={pass.residentToken} label={`${pass.firstName} · ${pass.householdId}`} />)}
          </GoabDropdown>
        </GoabFormItem>
        <ResidentPass key={selectedPass.residentToken} token={selectedPass.residentToken} level={3}
          onTry={code => { setProviderCode(code); setProviderKey(k => k + 1); go(4); }} />
      </div>}
  </>;

  const provider = <>
    <div className="dispatch-view-intro">
      <h2 id="dispatch-view-heading" tabIndex={-1}>Provide a service. Scan one pass.</h2>
      <p className="dispatch-lead">See only the allowance for your service. No household names, needs, medical notes or home locations.</p>
    </div>
    <div className="dispatch-provider-layout">
      <div>
        {!passes.length && <p className="dispatch-small">No passes in this program yet. Dispatch in Government first, or scan a demo pass created on another device.</p>}
        <ProviderScanner key={providerKey} initialCode={providerCode} onRecorded={loadProgram} />
      </div>
      <aside aria-label="Provider phone handoff"><HandoffQr target="provider" /></aside>
    </div>
  </>;

  return <div className="dispatch-app">
    <main id="main" className="dispatch-main">
      <div className="dispatch-title">
        <div>
          <h1>Plan support. Dispatch one pass.</h1>
          <p className="dispatch-lead">Government selects the area and the support. Each household gets one pass. Providers scan it, and the program sees the service delivered.</p>
        </div>
        <GoabButton type="secondary" disabled={busy} onClick={startOver}>Start a new dispatch</GoabButton>
      </div>
      <ScopeNote />
      <div className="dispatch-notices">
        <div role="status" aria-live="polite">{notice && <GoabCallout type="success" emphasis="low">{notice}</GoabCallout>}</div>
        <div role="alert">{error && <GoabCallout type="emergency" emphasis="low"><strong>Check the demo program.</strong> {error}</GoabCallout>}</div>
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
    <GoabModal open={resetting} heading="End this demo program?" onClose={() => setResetting(false)}
      actions={<GoabButtonGroup alignment="end">
        <GoabButton type="secondary" onClick={() => setResetting(false)}>Keep program</GoabButton>
        <GoabButton variant="destructive" disabled={busy} onClick={reset}>End demo program</GoabButton>
      </GoabButtonGroup>}>
      <p>Its {passes.length} demo passes stop working on every device, and their service events are cleared. Lantern Pass and Pay are not affected.</p>
    </GoabModal>
  </div>;
}

export function DispatchPassPage({ token }: { token: string }) {
  return <div className="dispatch-app">
    <main id="main" className="dispatch-main dispatch-narrow">
      <h1>Your household. One pass.</h1>
      <p className="dispatch-lead">A fictional household's demo pass, opened from the dispatch portal.</p>
      <ScopeNote />
      <ResidentPass token={token} level={2} />
    </main>
    <DispatchFooter />
  </div>;
}

export function DispatchProviderPage() {
  return <div className="dispatch-app">
    <main id="main" className="dispatch-main dispatch-narrow">
      <h1>Provide a service. Scan one pass.</h1>
      <p className="dispatch-lead">See only the allowance for your service. No household names, needs, medical notes or home locations.</p>
      <ScopeNote />
      <h2>Scan or enter a pass</h2>
      <ProviderScanner />
    </main>
    <DispatchFooter />
  </div>;
}
