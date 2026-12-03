import React, { useState } from "react";
import {
  allocation, allHouseholds, emptyState, generateHouseholds, issuePasses, money, needLabels,
  recommended, redeem, remaining, restoreState, services, storageKey, total, zones,
  type DemoPass, type DispatchState, type Household, type MapPoint, type Service,
} from "./dispatch-model";
import { AffectedAreaMap } from "./AffectedAreaMap";
import "./dispatch.css";

type Role = "Government" | "EMS" | "Resident" | "Provider";
function load() {
  try { return { state: restoreState(localStorage.getItem(storageKey)), error: "" }; }
  catch { return { state: emptyState(), error: "Saved demo data could not be read. An empty demo is shown; the saved copy has not been overwritten. Reset this demo to replace it, or continue without saving." }; }
}
function Flags({ household }: { household: Household }) {
  return <div className="dispatch-flags">{household.needs.length ? household.needs.map(need => <span key={need}>{needLabels[need]}</span>) : <span className="neutral">No additional needs reported</span>}</div>;
}
export function Dispatch() {
  const [initial] = useState(load);
  const [state, setState] = useState(initial.state);
  const [error, setError] = useState(initial.error);
  const [storageReady, setStorageReady] = useState(!initial.error);
  const [role, setRole] = useState<Role>("Government");
  const [areaHouseholds, setAreaHouseholds] = useState(() => generateHouseholds(["pine"]));
  const [generated, setGenerated] = useState(false);
  const [boundaries, setBoundaries] = useState<MapPoint[][]>([zones[0].boundary]);
  const [mapVersion, setMapVersion] = useState(0);
  const [included, setIncluded] = useState<string[]>([]);
  const [focused, setFocused] = useState("");
  const [days, setDays] = useState(3);
  const [choices, setChoices] = useState<Record<string, Service[]>>({});
  const [delivery, setDelivery] = useState<DemoPass["delivery"]>("digital");
  const [review, setReview] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState("");
  const [resetting, setResetting] = useState(false);
  const [residentCode, setResidentCode] = useState("");
  const [scanCode, setScanCode] = useState("");
  const [scanned, setScanned] = useState("");
  const [service, setService] = useState<Service>("groceries");
  const [amount, setAmount] = useState("25.00");
  const [holderConfirmed, setHolderConfirmed] = useState(false);
  const households = generated ? areaHouseholds : [];
  const household = households.find(candidate => candidate.id === focused);
  const pending = households.filter(candidate => included.includes(candidate.id) && !state.passes.some(pass => pass.householdId === candidate.id));
  const drafts = pending.map(h => ({ household: h, amounts: allocation(h, days, choices[h.id] ?? recommended(h)) }));
  const breakdown = Object.fromEntries(services.map(s => [s.id, drafts.reduce((sum, draft) => sum + draft.amounts[s.id], 0)])) as Record<Service, number>;
  const committed = state.passes.reduce((sum, pass) => sum + total(pass.amounts), 0);
  const spent = state.events.reduce((sum, event) => sum + event.amount, 0);
  const residentPass = state.passes.find(pass => pass.code === residentCode) ?? state.passes[0];
  const providerPass = state.passes.find(pass => pass.code === scanned);
  function persist(next: DispatchState, reset = false) {
    setState(next);
    if (storageReady || reset) {
      try { localStorage.setItem(storageKey, JSON.stringify(next)); setStorageReady(true); }
      catch { setStorageReady(false); setError("Browser storage is unavailable. This demo works in memory, but changes will be lost on refresh."); }
    }
  }
  function changePlan() { setReview(false); setConfirmed(false); setNotice(""); }
  function updateArea(list: Household[], nextBoundaries: MapPoint[][]) {
    setBoundaries(nextBoundaries);
    setAreaHouseholds(list); setIncluded(list.map(h => h.id)); setFocused(list[0]?.id ?? "");
    changePlan();
  }
  function generate() {
    setGenerated(true); setIncluded(areaHouseholds.map(h => h.id)); setFocused(areaHouseholds[0]?.id ?? "");
    changePlan(); setNotice(`Generated ${areaHouseholds.length} fictional households. Boundary edits now update this roster and budget. Review needs and support before dispatch.`);
  }
  function dispatch() {
    if (!confirmed) return;
    try {
      const next = issuePasses(state, drafts, delivery, new Date().toISOString());
      persist(next); setResidentCode(next.passes.at(-drafts.length)?.code ?? ""); setReview(false); setConfirmed(false);
      setNotice(`${drafts.length} demo passes created locally. No messages sent. Open Resident to see the support, then Provider to simulate a service scan.`);
    } catch (e) { setError(e instanceof Error ? e.message : "Dispatch failed. Review the selected households and try again."); }
  }
  function reset() {
    setError(""); persist(emptyState(), true); setGenerated(false); setAreaHouseholds(generateHouseholds(["pine"])); setBoundaries([zones[0].boundary]); setMapVersion(v => v + 1); setIncluded([]); setFocused("");
    setChoices({}); setDays(3); setReview(false); setConfirmed(false); setResetting(false); setScanned(""); setScanCode("");
    setHolderConfirmed(false); setResidentCode(""); setNotice("Local demo reset. No other Lantern services were changed.");
  }
  function switchRole(next: Role) { setRole(next); setNotice(""); setScanned(""); setHolderConfirmed(false); }
  const empty = <div className="dispatch-empty"><h2>No demo passes yet</h2><p>Select an area, review the household support and dispatch demo passes in the Government view.</p><button onClick={() => switchRole("Government")}>Open Government view</button></div>;
  return <div className="dispatch-app">
    <a className="skip-link" href="#main">Skip to content</a>
    <div className="dispatch-demo-banner" role="region" aria-label="Demo notice">Local demonstration · fictional places and households · no real messages, EMS dispatch or money</div>
    <header className="dispatch-header"><a href="/paths" className="dispatch-brand">Lantern<span>Emergency support</span></a><nav aria-label="Lantern"><a href="/about">How it works</a><a href="/paths">All demo paths</a></nav></header>
    <div className="dispatch-rolebar" role="region" aria-label="Demo role switcher"><span>Demo perspective</span><div role="group" aria-label="Demo perspective">{(["Government", "EMS", "Resident", "Provider"] as Role[]).map(r => <button key={r} aria-pressed={role === r} onClick={() => switchRole(r)}>{r}</button>)}</div><span className="dispatch-role-note">Role preview, not access control</span></div>
    <main id="main" className="dispatch-main">
      <header className="dispatch-title"><div><h1>{role === "Government" ? "Plan support. Dispatch one pass." : role === "EMS" ? "Support needs for EMS review" : role === "Resident" ? "Your household. One pass." : "Provide a service. Scan one pass."}</h1><p>{role === "Government" ? "Select an affected area, review household needs, and allocate support before anyone reaches a desk." : role === "EMS" ? "Reported logistics and equipment needs, separated from funding. All details are fictional and unverified." : role === "Resident" ? "Support selected for your household, ready to show at a participating provider in this demo." : "See only the allowance for your service. No household needs, medical notes or home locations."}</p></div><button className="secondary" onClick={() => setResetting(true)}>Reset local demo</button></header>
      {resetting && <section className="dispatch-alert"><h2>Reset only this browser demo?</h2><p>This removes locally created passes and service events. Pass and Pay services are not affected.</p><div className="dispatch-actions"><button onClick={reset}>Reset demo</button><button className="secondary" onClick={() => setResetting(false)}>Keep demo</button></div></section>}
      {error && <div role="alert" className="dispatch-error">{error}<button className="text-button" onClick={() => setError("")}>Dismiss</button></div>}
      <div role="status" aria-label="Dispatch updates" className={notice ? "dispatch-notice" : ""}>{notice}</div>
      {role === "Government" && <>
        <div className="dispatch-planning">
          <section className="dispatch-area" aria-labelledby="area-heading">
            <div className="dispatch-section-title"><h2 id="area-heading">1. Select the affected area</h2><span>Fictional Pine Valley</span></div>
            <AffectedAreaMap key={mapVersion} initialBoundaries={boundaries} onChange={updateArea} />
            <div className="dispatch-actions"><button disabled={!areaHouseholds.length} onClick={generate}>Generate synthetic households</button><span>{areaHouseholds.length} households in selected area</span></div>
            {generated && <p className="dispatch-small">Boundary edits refresh the roster and budget and cancel any pending review. Already issued passes stay unchanged.</p>}
          </section>
          <section className="dispatch-budget" aria-labelledby="budget-heading"><h2 id="budget-heading">Response budget</h2><p>Illustrative CAD planning amounts. Not policy, quotes or approved funding.</p>
            <label className="dispatch-field" htmlFor="support-days">Support period<select id="support-days" value={days} onChange={e => { setDays(Number(e.target.value)); changePlan(); }}>{[1, 2, 3, 4, 5, 6, 7].map(day => <option key={day} value={day}>{day} {day === 1 ? "day / night" : "days / nights"}</option>)}</select></label>
            <dl className="dispatch-costs">{services.map(s => <div key={s.id}><dt>{s.label}</dt><dd>{money(breakdown[s.id])}</dd></div>)}<div className="cost-total"><dt>Selected, not yet dispatched</dt><dd>{money(total(breakdown))}</dd></div></dl>
            <p>{pending.length} households · {pending.reduce((sum, h) => sum + h.people, 0)} residents</p>
            <details><summary>Planning assumptions</summary><ul>{services.map(s => <li key={s.id}>{s.label}: {s.basis}.</li>)}</ul><p>Transport and health are one-time reserves; no clinical treatment, supplier availability, taxes or contingency are priced. Unused allocations are not spending.</p></details>
          </section>
        </div>
        <section className="dispatch-roster" aria-labelledby="roster-heading">
          <div className="dispatch-section-title"><h2 id="roster-heading">2. Review households & support</h2><span>{households.length} synthetic households · {households.reduce((sum, h) => sum + h.people, 0)} residents</span></div>
          {!households.length ? <div className="dispatch-empty"><p>Generate households from an area to see the response needs. Nothing is retrieved from real records.</p></div> :
            <div className="dispatch-roster-layout"><div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Synthetic household roster"><table><caption>Generated area roster. Check households to include in the next dispatch; select a household name to tailor support.</caption><thead><tr><th>Include</th><th>Household</th><th>People</th><th>Support flags</th><th>Planned</th></tr></thead><tbody>{households.map(h => {
              const issued = state.passes.find(pass => pass.householdId === h.id);
              return <tr key={h.id} className={h.id === focused ? "focused" : ""}><td><input aria-label={`Include ${h.id}`} type="checkbox" disabled={!!issued} checked={included.includes(h.id)} onChange={e => { setIncluded(ids => e.target.checked ? [...ids, h.id] : ids.filter(id => id !== h.id)); changePlan(); }} /></td><th scope="row"><button className="household-link" aria-pressed={h.id === focused} onClick={() => setFocused(h.id)}>{h.firstName} · {h.id}</button><small>{zones.find(z => z.id === h.zone)?.name}{issued ? " · Pass created" : ""}</small></th><td>{h.people}<small>{h.pets} pets</small></td><td><Flags household={h} /></td><td className="money">{money(total(issued?.amounts ?? allocation(h, days, choices[h.id] ?? recommended(h))))}</td></tr>;
            })}</tbody></table></div>
              {household && <section className="dispatch-household" aria-label="Selected household support"><h3>{household.firstName}'s support package</h3><p>{household.id} · {household.people} people · {household.pets} pets</p><Flags household={household} /><p className="dispatch-small">Operational flags only. Clinical handoff details stay in the EMS view, not the budget or provider view.</p><fieldset disabled={state.passes.some(pass => pass.householdId === household.id)}><legend>Select services for this household</legend>{services.map(s => {
                const issued = state.passes.find(pass => pass.householdId === household.id);
                return <label key={s.id}><input type="checkbox" checked={issued ? issued.amounts[s.id] > 0 : (choices[household.id] ?? recommended(household)).includes(s.id)} onChange={e => { const selected = choices[household.id] ?? recommended(household); setChoices({ ...choices, [household.id]: e.target.checked ? [...selected, s.id] : selected.filter(id => id !== s.id) }); changePlan(); }} />{s.label}</label>;
              })}</fieldset><p className="dispatch-small">{state.passes.some(pass => pass.householdId === household.id) ? "Dispatched amounts are locked. Reset this local demo to try a different plan." : "A reserve is not a booking, medical clearance or a promise of service."}</p></section>}
            </div>}
        </section>
        <section className="dispatch-send" aria-labelledby="send-heading"><div><h2 id="send-heading">3. Dispatch the support, not another form</h2><p>Each selected household gets one local demo pass. No contact details are collected and no notifications are sent.</p></div>
          <label className="dispatch-field" htmlFor="delivery">Demo handoff<select id="delivery" value={delivery} onChange={e => { setDelivery(e.target.value as DemoPass["delivery"]); changePlan(); }}><option value="digital">Digital pass preview (no message sent)</option><option value="assisted">Assisted / printed pass at reception</option></select></label>
          {!review ? <button disabled={!pending.length} onClick={() => { setReview(true); setConfirmed(false); }}>Review dispatch · {pending.length} households</button> : <div className="dispatch-review"><h3>Confirm the simulated dispatch</h3><p>{pending.length} households · {money(total(breakdown))} in support · {days} days / nights.</p><label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />I reviewed these synthetic allocations. This creates local demo passes only.</label><div className="dispatch-actions"><button disabled={!confirmed || drafts.some(draft => total(draft.amounts) === 0)} onClick={dispatch}>Dispatch {pending.length} demo passes</button><button className="secondary" onClick={() => setReview(false)}>Back to review</button></div>{drafts.some(draft => total(draft.amounts) === 0) && <p role="alert">Select at least one funded service for every included household.</p>}</div>}
        </section>
        <section className="dispatch-activity" aria-labelledby="activity-heading"><h2 id="activity-heading">Program visibility</h2><p>Service events show where a pass was used, not where a person is now. No GPS, continuous tracking or actual payment.</p>
          <dl className="dispatch-ledger"><div><dt>Allocated to {state.passes.length} demo passes</dt><dd>{money(committed)}</dd></div><div><dt>Recorded service use / provider payable</dt><dd>{money(spent)}</dd></div><div><dt>Available support</dt><dd>{money(committed - spent)}</dd></div></dl>
          {!!state.passes.length && <div className="dispatch-actions"><button className="secondary" onClick={() => switchRole("Resident")}>Open a resident pass</button><button className="secondary" onClick={() => switchRole("Provider")}>Try the provider scanner</button></div>}
          {!state.events.length ? <p className="dispatch-small">No service events yet. A provider simulation records a service, updates the pass balance and adds a payable here.</p> : <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Recorded service events"><table><caption>Recorded demo events · all provider places are fictional · payable is simulated, not settled</caption><thead><tr><th>Time</th><th>Pass reference</th><th>Service / event location</th><th>Provider payable</th></tr></thead><tbody>{[...state.events].reverse().map(event => <tr key={event.id}><td>{new Date(event.at).toLocaleTimeString()}</td><td>{event.passCode}</td><td>{services.find(s => s.id === event.service)?.label}<small>{services.find(s => s.id === event.service)?.provider}</small></td><td>{money(event.amount)}</td></tr>)}</tbody></table></div>}
        </section>
      </>}
      {role === "EMS" && <section className="dispatch-ems"><div className="dispatch-alert"><strong>Coordination prompts, not clinical triage.</strong> These synthetic reports do not establish acuity, equipment readiness or a safe evacuation route. A trained professional must verify all details. This demo does not contact EMS.</div>{!households.length ? <div className="dispatch-empty"><p>Generate an area roster in Government to preview its support handoffs.</p><button onClick={() => switchRole("Government")}>Select an area</button></div> : <><h2>{households.filter(h => h.needs.length).length} households with reported support needs</h2><p>No diagnoses, medication doses or continuous locations are collected. Assembly points are fictional requested pickup locations, not confirmed whereabouts.</p><div className="dispatch-handoffs">{households.filter(h => h.needs.length).map(h => <article key={h.id}><header><h3>{h.id} · {h.people} people</h3><span>Verification required</span></header><Flags household={h} /><p>{h.handoff}</p><dl><div><dt>Requested pickup</dt><dd>{h.pickup}</dd></div><div><dt>Communication</dt><dd>{h.language}</dd></div><div><dt>Pass handoff</dt><dd>{state.passes.some(pass => pass.householdId === h.id) ? "Demo pass created; no clinical clearance implied" : "Not dispatched"}</dd></div></dl></article>)}</div></>}</section>}
      {role === "Resident" && (residentPass ? <section className="dispatch-resident"><div className="dispatch-resident-tools"><label className="dispatch-field" htmlFor="resident-pass">Choose a fictional household<select id="resident-pass" value={residentPass.code} onChange={e => setResidentCode(e.target.value)}>{state.passes.map(pass => <option key={pass.code} value={pass.code}>{allHouseholds.find(h => h.id === pass.householdId)?.firstName} · {pass.householdId}</option>)}</select></label><p>This selector is for demonstration, not resident authentication.</p></div><article className="dispatch-pass" aria-label="Local household pass"><header><strong>Lantern Pass</strong><span>DEMO ONLY</span></header><h2>{allHouseholds.find(h => h.id === residentPass.householdId)?.firstName}'s household support</h2><p>Show this one code at the provider. This local demonstration code is not valid in the separate Pass or Pay apps.</p><div className="dispatch-pass-code"><span>Demo scan code</span><strong>{residentPass.code}</strong></div><dl className="dispatch-costs">{services.filter(s => residentPass.amounts[s.id] > 0).map(s => <div key={s.id}><dt>{s.label}<small>{s.provider} · fictional</small></dt><dd>{money(remaining(state, residentPass, s.id))}<small>available of {money(residentPass.amounts[s.id])}</small></dd></div>)}</dl><p>{residentPass.delivery === "assisted" ? "Assisted handoff selected. Reception can print this demo pass." : "Digital preview ready. No SMS or email was sent."} No phone? Use a printed copy or ask reception for assistance.</p><footer>Not a booking, identity credential or guarantee of service. Help must remain available without a pass.</footer></article><div className="dispatch-actions dispatch-resident-tools"><button onClick={() => { setScanCode(residentPass.code); switchRole("Provider"); }}>Try this pass at a provider</button><button className="secondary" onClick={() => window.print()}>Print demo pass</button></div><h2>Service activity</h2><p>Your provider sees only its service allowance. A service event is not continuous location tracking.</p>{state.events.filter(event => event.passCode === residentPass.code).length ? <ul>{state.events.filter(event => event.passCode === residentPass.code).map(event => <li key={event.id}>{services.find(s => s.id === event.service)?.provider} · {money(event.amount)} · {new Date(event.at).toLocaleString()}</li>)}</ul> : <p>No services recorded yet.</p>}</section> : empty)}
      {role === "Provider" && (state.passes.length ? <section className="dispatch-provider"><div className="dispatch-scan"><h2>Demo scanner</h2><p>Paste a demo code from Resident, or use the pass handed over there. This simulates a scan; it does not open a camera or a live Pass integration.</p><form onSubmit={e => { e.preventDefault(); setError(""); setNotice(""); setHolderConfirmed(false); const pass = state.passes.find(p => p.code === scanCode.trim().toUpperCase()); setScanned(pass?.code ?? ""); if (!pass) setError("Pass not found. Open Resident and use a locally created demo code."); }}><label className="dispatch-field" htmlFor="provider-service">Provider service<select id="provider-service" value={service} onChange={e => { setService(e.target.value as Service); setScanned(""); setHolderConfirmed(false); }}>{services.map(s => <option key={s.id} value={s.id}>{s.provider} · {s.label}</option>)}</select></label><label className="dispatch-field" htmlFor="scan-code">Demo pass code<input id="scan-code" autoComplete="off" value={scanCode} onChange={e => { setScanCode(e.target.value); setScanned(""); setHolderConfirmed(false); }} placeholder="DEMO-PINE-01" /></label><button type="submit">Simulate scan</button></form></div>
        {providerPass && <div className="dispatch-checkout"><h2>{services.find(s => s.id === service)?.label}</h2><p>Demo pass recognized · only this service is visible</p><dl className="dispatch-costs"><div><dt>Available</dt><dd>{money(remaining(state, providerPass, service))}</dd></div></dl><form onSubmit={e => { e.preventDefault(); if (!holderConfirmed) return; setError(""); setNotice(""); try { persist(redeem(state, providerPass.code, service, amount, new Date().toISOString())); setHolderConfirmed(false); setNotice(`Service recorded locally. ${services.find(s => s.id === service)?.provider} has a simulated payable of ${money(Math.round(Number(amount) * 100))} for this event. No payment made.`); } catch (err) { setError(err instanceof Error ? err.message : "Service could not be recorded. Check the amount and try again."); } }}><label className="dispatch-field" htmlFor="service-amount">Service amount (CAD)<input id="service-amount" inputMode="decimal" value={amount} onChange={e => { setAmount(e.target.value); setHolderConfirmed(false); }} /></label><label className="dispatch-consent"><input type="checkbox" checked={holderConfirmed} onChange={e => setHolderConfirmed(e.target.checked)} />Simulate the holder's confirmation for this service.</label><button disabled={!holderConfirmed || remaining(state, providerPass, service) === 0}>Record demo service</button></form><p className="dispatch-small">A real provider workflow requires authenticated staff, holder authorization and approved settlement. A local payable does not transfer money.</p></div>}
      </section> : empty)}
    </main>
    <footer className="dispatch-footer"><strong>Built here:</strong> area selection, synthetic roster, budget review, local passes and service ledger. <strong>Envisioned:</strong> consented resident lookup, proactive outreach, verified EMS handoff and provider settlement. <a href="/about">See the complete story</a><p>Demo state stays in this browser when storage is available. These role previews are not a security boundary. Do not enter real information.</p></footer>
  </div>;
}
