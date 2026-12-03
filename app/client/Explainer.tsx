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
    body: "Dispatch issues each household one Lantern Pass and funds its selected support as allowances in Lantern Pay. The goal is proactive, consented delivery through an approved channel. Today, the household opens its pass on a phone from a QR code, can add it to a phone wallet, or receives a printed letter through an assisted handoff. No SMS or email is sent.",
  },
  {
    title: "Providers scan one pass for their service",
    body: "A grocery checkout sees its allowance, not a medical history. Health information belongs only in an authorized clinical workflow. In the demo, the same pass QR works at the Lantern Pass service desk for pass checks and check-in, and at the Lantern Pay checkout, where the household enters its PIN to use funded support.",
  },
  {
    title: "Government sees use and reconciles the support",
    body: "A checkout charge lowers the household's balance in Lantern Pay and appears in the government program view. The event names the partner and time, not the resident's current location. Real provider payment would require agreements and approved settlement rails. These are demo transactions; no money moves.",
  },
];

const boundaries: [string, string][] = [
  ["Drawable, editable fictional boundaries; coordinate-based selection of 15 synthetic households", "Authorized geospatial resident lookup and maintained needs data"],
  ["Household support selection, a 1–7 day budget, and dispatch that issues a Lantern Pass and funds Lantern Pay allowances, retrying without duplicates", "Eligibility decisions, consented outreach and verified identity"],
  ["EMS perspective with reported equipment and assistance needs", "Authenticated clinical handoff, dispatch and live resource availability"],
  ["One pass QR scanned at the Lantern Pass service desk and the Lantern Pay checkout, with balances and the program ledger kept in a database across restarts", "Production scanner hardware, fraud controls and provider settlement"],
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
        <GoabContainer accent="thin">
          <h2 className="dispatch-card-heading">One family, more than one kind of help</h2>
          <p>In the fictional Pine Valley demo, Maya's household needs oxygen equipment support, power and evacuation assistance. Their pass can also carry food, lodging and pet support. An EMS view holds concise, unverified handoff prompts. It does not diagnose, clear a route or dispatch an ambulance.</p>
          <p>Accessible lodging is one example within this support plan. The existing Lantern intake and matching board remain available for people who ask for help, offer help, or need their plan corrected.</p>
        </GoabContainer>
        <GoabContainer accent="thin">
          <h2 className="dispatch-card-heading">No phone must not mean no help</h2>
          <p>A dispatched pass prints as a letter with its QR code and PIN, and reception can assist with the handoff. People outside a dispatch can start with a Lantern Pass guest pass, and reception can add other support. Real operations would need an accessible, staffed fallback for people outside available records, without a phone, or unable to use a pass.</p>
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
      <p className="dispatch-small">A dispatched pass is the same Lantern Pass record used by the service desk, the phone wallet and the Lantern Pay checkout. Demo role switching is not authorization. All rates, places and people are illustrative.</p>
    </main>
    <section className="dispatch-footer" aria-label="Demonstration scope"><p>Prototype only. Not a Government of Alberta service. Service scan events are not continuous tracking. No real records, messages, payments or emergency response.</p></section>
  </div>;
}
