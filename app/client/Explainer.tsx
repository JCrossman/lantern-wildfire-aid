import React from "react";
import { GoabButton, GoabCallout, GoabContainer, GoabTable } from "@abgov/react-components";
import "./dispatch.css";

const steps = [
  {
    title: "Government starts with the area and the needs",
    body: "Draw an affected-area border, review the households inside it, and plan food, lodging, transport, health support and pet care. See the total budget before dispatch. Oxygen equipment, powered devices, medication refrigeration and mobility needs are visible for review, not automated clinical triage.",
  },
  {
    title: "The household receives support, not another application",
    body: "A household-specific pass carries the selected services and allowances. The goal is proactive, consented delivery through an approved channel. Today, the demo shows a pass with a scannable QR code on screen or on another device, or as an assisted, printed pass. It sends no SMS or email.",
  },
  {
    title: "Providers scan one pass for their service",
    body: "A grocery till sees its allowance, not a medical history. An accessible lodging desk needs the room requirements, not every benefit. Health information belongs only in an authorized clinical workflow. In the demo, a provider scans the QR with a phone camera or types the pass code, then records a holder-confirmed service.",
  },
  {
    title: "Government sees use and reconciles the support",
    body: "A recorded service reduces the available allowance and creates a simulated provider payable. The event names the provider and time, not the resident's current location. Real provider payment would require agreements and approved settlement rails. No money moves here.",
  },
];

const boundaries: [string, string][] = [
  ["Drawable, editable fictional boundaries; coordinate-based selection of 15 synthetic households", "Authorized geospatial resident lookup and maintained needs data"],
  ["Household service selection, 1–7 day budget and reviewed demo pass issue", "Eligibility decisions, consented outreach and verified identity"],
  ["EMS perspective with reported equipment and assistance needs", "Authenticated clinical handoff, dispatch and live resource availability"],
  ["Pass QR codes scanned by camera or typed code on any device, category balances and simulated provider payables, held in demo-server memory", "Production scanner integration, fraud controls and provider settlement"],
];

export function Explainer() {
  return <div className="dispatch-app">
    <main id="main" className="lantern-explainer">
      <h1>Help finds the household. One pass carries it forward.</h1>
      <p className="dispatch-lead">Government identifies an affected area, selects the support each household needs, and proactively offers one pass. Residents use it with participating providers. Government sees the services delivered and what remains.</p>
      <GoabCallout type="information" emphasis="low">
        <strong>Product vision with a working demonstration.</strong> Demonstrated with fictional households. No resident lookup, outreach, EMS dispatch or real payment is connected.
      </GoabCallout>
      <div className="lantern-start">
        <GoabButton type="start" onClick={() => location.assign("/dispatch")}>Start with the dispatch portal</GoabButton>
        <a href="/paths">Explore the companion demos</a>
      </div>

      <h2>How it works</h2>
      <ol className="lantern-story-steps">
        {steps.map(step => <li key={step.title}><h3>{step.title}</h3><p>{step.body}</p></li>)}
      </ol>

      <div className="lantern-explainer-pair">
        <GoabContainer accent="thin" heading={<h2 className="dispatch-container-heading">One family, more than one kind of help</h2>}>
          <p>In the fictional Pine Valley demo, Maya's household needs oxygen equipment support, power and evacuation assistance. Their pass can also carry food, lodging and pet support. An EMS view holds concise, unverified handoff prompts. It does not diagnose, clear a route or dispatch an ambulance.</p>
          <p>Accessible lodging is one example within this support plan. The existing Lantern intake and matching board remain available for people who ask for help, offer help, or need their plan corrected.</p>
        </GoabContainer>
        <GoabContainer accent="thin" heading={<h2 className="dispatch-container-heading">No phone must not mean no help</h2>}>
          <p>A demo pass can be printed, and reception can assist with the handoff. The separate Pass prototype also supports guest access. Real operations would need an accessible, staffed fallback for people outside available records, without a phone, or unable to use a pass.</p>
        </GoabContainer>
      </div>

      <h2>What you can try, and what is still envisioned</h2>
      <div className="dispatch-table-scroll" tabIndex={0} role="region" aria-label="Demonstration boundaries">
        <GoabTable width="100%">
          <table>
            <caption>Demonstration boundaries</caption>
            <thead><tr><th>Built in this demo</th><th>Envisioned integration, not connected</th></tr></thead>
            <tbody>{boundaries.map(([built, envisioned]) => <tr key={built}><td>{built}</td><td>{envisioned}</td></tr>)}</tbody>
          </table>
        </GoabTable>
      </div>
      <p className="dispatch-small">The separate Pass and Pay prototypes use their own seeded records. Dispatch passes do not work in those apps. Demo role switching is not authorization. All rates, places and people are illustrative.</p>
    </main>
    <section className="dispatch-footer" aria-label="Demonstration scope"><p>Prototype only. Not a Government of Alberta service. Service scan events are not continuous tracking. No real records, messages, payments or emergency response.</p></section>
  </div>;
}
