import React, { useEffect, useId, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  GoabAppHeader, GoabButton, GoabWorkspaceLayout,
} from "@abgov/react-components";
import "@abgov/web-components";
import "@abgov/web-components/index.css";
import "./style.css";
import type { AidRecord, AidType, Match } from "../server/model";
import type { Outcome, Store } from "../server/store";
import { redact } from "../server/privacy";
import { followUp, type MissingField } from "./conversation";
import { accessName, agreementStatus, clearChat, EvacuationSafety, loadChat, NextSteps, OutcomeRefreshStatus, PassPreview, RequestReference, saveChat, useOutcomeUpdates, YourPass, type ChatMessage } from "./outcome";
import { api } from "./api";
import { Dispatch, DispatchPassPage, DispatchProviderPage } from "./Dispatch";
import { Explainer } from "./Explainer";
import { SourceMessage } from "./SourceMessage";

type Config = { ai_mode: "azure" | "rules"; pass_url: string; pay_url: string };
type BoardData = ReturnType<Store["board"]>;
type Intake = AidRecord & { intake_token?: string; understood_card: { title: string; summary: string }; reply: { lines: string[]; next_field: MissingField | null } };
type Redirect = { off_topic: true; kind: "off_topic" | "greeting"; lang: string; reply: string };
type Locale = "en" | "fr";
const words = {
  en: {
    title: "Tell us what you need. Or how you can help.", lead: "One message is enough to start. We will help you make sense of the next step.",
    start: "Get started", question: "What would make things easier right now?", help: "Tell us the town, how many people and pets, and any access needs. Leave out names, phone numbers and addresses.",
    field: "Your message", example: "Use a fictional example", review: "Check what we understood", send: "Yes, this is right", edit: "Change my message", back: "Back",
    reviewing: "Reading your message...", working: "Saving...", result: "You have told us enough to start.", resultLead: "Your request is on the coordinator's board. You do not need to repeat it here.",
    reviewTitle: "Here is what we understood. Is this right?", safety: "A person will check this with you.", safetyBody: "This request includes details that need a human check. We will not match it automatically.",
    privacy: "Your contact details stay private", privacyBody: "We remove contact details before AI reads the text. The prototype keeps only the redacted message. Please use fictional details.",
    rules: "AI is off, using simple rules", rulesBody: "Please check the details carefully. You can change anything that is not right.",
    continue: "Continue to your pass (simulated)", intro: "No account needed. No long form.", introBody: "Ask for a place to stay, a ride, food or other help. Offers of help are welcome too.",
    consent: "You stay in control", consentBody: "A suggestion is not a booking. Both people must agree before a handoff. No contact details are stored in this demo.",
    microphone: "Speak instead of typing", listening: "Stop listening", speechNotice: "Optional: your browser may use its speech provider. Do not say personal details.", speechFailed: "Voice is not available. Please type your message instead.",
  },
  fr: {
    title: "Dites-nous ce qu'il vous faut. Ou comment vous pouvez aider.", lead: "Un message suffit pour commencer. Nous vous aidons à trouver la prochaine étape.",
    start: "Commencer", question: "De quoi avez-vous besoin en ce moment ?", help: "Indiquez la ville, le nombre de personnes et d'animaux, et les besoins d'accès. Ne donnez ni nom complet, ni téléphone, ni adresse.",
    field: "Votre message", example: "Utiliser un exemple fictif", review: "Vérifier le résumé", send: "Oui, c'est exact", edit: "Modifier mon message", back: "Retour",
    reviewing: "Lecture de votre message...", working: "Enregistrement...", result: "Vous nous en avez dit assez pour commencer.", resultLead: "Votre demande est dans la liste du coordonnateur. Vous n'avez pas besoin de la répéter ici.",
    reviewTitle: "Voici ce que nous avons compris. Est-ce exact ?", safety: "Une personne vérifiera ces détails avec vous.", safetyBody: "Cette demande doit être vérifiée par une personne. Aucun jumelage ne sera fait automatiquement.",
    privacy: "Vos coordonnées restent privées", privacyBody: "Nous retirons les coordonnées avant la lecture par l'IA. Ce prototype garde seulement le message masqué. Utilisez des détails fictifs.",
    rules: "L'IA est désactivée. Des règles simples sont utilisées.", rulesBody: "Vérifiez bien les détails. Vous pouvez corriger les erreurs.",
    continue: "Voir votre laissez-passer (simulation)", intro: "Sans compte. Sans long formulaire.", introBody: "Demandez un hébergement, un trajet, de la nourriture ou de l'aide. Vous pouvez aussi offrir votre aide.",
    consent: "Vous gardez le contrôle", consentBody: "Une suggestion n'est pas une réservation. Les deux personnes doivent accepter. Aucune coordonnée n'est conservée dans cette démo.",
    microphone: "Dicter votre message", listening: "Arrêter la dictée", speechNotice: "Facultatif : votre navigateur peut utiliser son service vocal. Ne dictez aucun renseignement personnel.", speechFailed: "La dictée n'est pas disponible. Veuillez écrire votre message.",
  },
};
const aidNames: Record<AidType, [string, string]> = {
  accommodation: ["A place to stay", "Un hébergement"], transportation: ["A ride", "Un trajet"], accessible_transport: ["An accessible ride", "Un transport adapté"],
  food_water: ["Food and water", "Nourriture et eau"], supplies_goods: ["Everyday supplies", "Produits essentiels"], financial_donation: ["Financial donation", "Don financier"],
  in_kind_donation: ["Donated items", "Dons de biens"], volunteer_labour: ["Volunteer help", "Aide bénévole"], animal_care: ["Pet care", "Soins aux animaux"],
  childcare: ["Child care", "Garde d'enfants"], employment: ["Work", "Emploi"], information_navigation: ["Information", "Information"],
  emotional_social_support: ["Someone to talk to", "Une personne à qui parler"], medical_health: ["Health support", "Soutien en santé"],
  chronic_care_medication: ["Prescription support", "Aide pour les médicaments"], mobility_disability_support: ["Mobility support", "Aide à la mobilité"],
  equipment_tools: ["Equipment and tools", "Équipement et outils"], other: ["Other support", "Autre soutien"],
};
function aidName(aid: AidType, lang: Locale = "en") { return aidNames[aid]?.[lang === "fr" ? 1 : 0] ?? aid; }
function region(value: string | null, lang: Locale = "en") { return value ? value.replaceAll("_", " ").replace(/\b\w/g, s => s.toUpperCase()) : lang === "fr" ? "À préciser" : "Please confirm"; }
function Callout({ heading, type = "information", children }: { heading: string; type?: string; emphasis?: string; children: React.ReactNode }) {
  const id = useId();
  return <section className={`callout ${type}`} aria-labelledby={id}><h2 id={id}>{heading}</h2><div>{children}</div></section>;
}

function App() {
  if (import.meta.env.VITE_LANTERN_DIRECTORY_ONLY === "true") return <StandalonePaths />;
  return <LanternApp />;
}

// The dispatch portal and explainer are English-only; the GoA chrome still follows the chosen language.
function EnglishOnly({ children }: { children: React.ReactNode }) {
  return <div lang="en">{children}</div>;
}

function LanternApp() {
  const [lang, setLang] = useState<Locale>("en");
  const [config, setConfig] = useState<Config>();
  const [error, setError] = useState("");
  const boardPage = location.pathname.startsWith("/board");
  const pathsPage = location.pathname === "/paths";
  const passPage = location.pathname === "/your-pass";
  const dispatchPage = location.pathname === "/dispatch" || location.pathname.startsWith("/dispatch/");
  const dispatchPass = /^\/dispatch\/pass\/([A-Za-z0-9_-]{8,64})\/?$/.exec(location.pathname)?.[1];
  const providerPage = /^\/dispatch\/provider\/?$/.test(location.pathname);
  const aboutPage = location.pathname === "/about";
  // Once a request is confirmed in this tab, "Your pass" shows its simulated outcome instead of the separate pass demo.
  const [hasPass, setHasPass] = useState(() => !!loadChat()?.confirmed);
  useEffect(() => {
    const changed = () => setHasPass(!!loadChat()?.confirmed);
    window.addEventListener("lantern-chat", changed);
    return () => window.removeEventListener("lantern-chat", changed);
  }, []);
  useEffect(() => { api<Config>("/api/config").then(setConfig).catch(e => setError(String(e.message))); }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  return <>
    <div role="banner">
    <a className="skip-link" href="#main">Skip to content / Aller au contenu</a>
    <div className="prototype-banner">Prototype for a hackathon. Simulated data. Not a Government of Alberta service.</div>
    <div className="microsite-bar"><span className="alpha-tag">Alpha</span><span>{lang === "fr" ? "Prototype Lantern pour un hackathon" : "Lantern hackathon prototype"}</span></div>
    <GoabAppHeader heading="Lantern" secondaryText={lang === "fr" ? "Soutien lors des évacuations" : "Wildfire evacuation support"}
      url="/" maxContentWidth="1200px" utilities={<button className="language-switch" onClick={() => setLang(lang === "en" ? "fr" : "en")} lang={lang === "en" ? "fr" : "en"}>{lang === "en" ? "Français" : "English"}</button>}
    />
    <nav className="site-nav" aria-label={lang === "fr" ? "Pages de Lantern" : "Lantern pages"}>
      <a href="/dispatch" aria-current={dispatchPage ? "page" : undefined}>{lang === "fr" ? "Portail de répartition (démo en anglais)" : "Government dispatch demo"}</a>
      <a href="/about" aria-current={aboutPage ? "page" : undefined}>{lang === "fr" ? "Fonctionnement (anglais)" : "How Lantern works"}</a>
      <a href="/paths" aria-current={pathsPage ? "page" : undefined}>{lang === "fr" ? "Tous les parcours" : "All paths"}</a>
      <a href="/" aria-current={!boardPage && !pathsPage && !passPage && !dispatchPage && !aboutPage ? "page" : undefined}>{lang === "fr" ? "Obtenir de l'aide" : "Get support"}</a>
      <a href="/board" aria-current={boardPage ? "page" : undefined}>{lang === "fr" ? "Coordination (simulée)" : "Coordinator (simulated)"}</a>
      {(hasPass || passPage) ? <a href="/your-pass" aria-current={passPage ? "page" : undefined}>{lang === "fr" ? "Votre demande" : "Your request"}</a>
        : config && <a href={`${config.pass_url}/signin`}>{lang === "fr" ? "Votre laissez-passer (simulé)" : "Your pass (simulated)"}</a>}
    </nav>
    {lang === "fr" && (dispatchPage || aboutPage) && <p className="language-note">Cette démonstration est offerte en anglais seulement.</p>}
    </div>
    {dispatchPage ? <EnglishOnly>{dispatchPass ? <DispatchPassPage token={dispatchPass} /> : providerPage ? <DispatchProviderPage /> : <Dispatch />}</EnglishOnly>
      : aboutPage ? <EnglishOnly><Explainer /></EnglishOnly>
      : error ? <main id="main" className="public-main"><Callout type="emergency" heading="We could not load Lantern">{error} <a href="/">Try again</a></Callout></main>
      : pathsPage ? <Paths lang={lang} config={config} /> : boardPage ? <Board /> : passPage ? <YourPass lang={lang} /> : <Citizen lang={lang} config={config} />}
    <footer className="site-footer"><strong>Lantern</strong><span>Help that finds you.</span><p>{lang === "fr" ? "En cas de danger immédiat, appelez le 911. Pour des conseils de santé en Alberta, appelez le 811." : "For immediate danger, call 911. For health advice in Alberta, call 811."}</p><small>{lang === "fr" ? "Démonstration seulement. Aucun service, réservation ou paiement réel." : "Demonstration only. No real service, booking or payment."}</small></footer>
  </>;
}

type PathIconName = "message" | "pass" | "board" | "desk" | "store" | "office";
type PathItem = { icon: PathIconName; title: string; description: string; href: string | undefined };
function PathIcon({ name }: { name: PathIconName }) {
  const paths = {
    message: <><path d="M4 5h16v11H9l-5 4V5Z" /><path d="M8 9h8M8 12h5" /></>,
    pass: <><rect x="5" y="3" width="14" height="18" rx="2" /><circle cx="12" cy="9" r="2" /><path d="M8 16c.6-2 2-3 4-3s3.4 1 4 3" /></>,
    board: <><rect x="4" y="4" width="16" height="16" rx="1" /><path d="M8 8h2m4 0h2M8 12h2m4 0h2M8 16h2m4 0h2" /></>,
    desk: <><path d="M4 20v-7l8-5 8 5v7M8 20v-5h8v5M12 3v4M10 5h4" /></>,
    store: <><path d="M4 10v10h16V10M3 10l2-6h14l2 6c-1 2-3 2-4 0-1 2-3 2-5 0-1 2-3 2-5 0-1 2-3 2-4 0ZM8 20v-6h4v6" /></>,
    office: <><path d="M3 9h18L12 4 3 9ZM5 20h14M4 22h16M7 10v9m5-9v9m5-9v9" /></>,
  };
  return <svg className="path-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function StandalonePaths() {
  const [lang, setLang] = useState<Locale>("en");
  const appUrl = import.meta.env.VITE_LANTERN_APP_URL;
  const passUrl = import.meta.env.VITE_LANTERN_PASS_URL;
  const payUrl = import.meta.env.VITE_LANTERN_PAY_URL;
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  if (!appUrl || !passUrl || !payUrl) return <main className="public-main"><h1>Directory configuration missing</h1><p>The demo links are not configured. Contact the demo host.</p></main>;
  return <>
    <a className="skip-link" href="#main">Skip to content / Aller au contenu</a>
    <div className="prototype-banner">Prototype for a hackathon. Simulated data. Not a Government of Alberta service.</div>
    <div className="microsite-bar"><span className="alpha-tag">Alpha</span><span>{lang === "fr" ? "Prototype Lantern pour un hackathon" : "Lantern hackathon prototype"}</span></div>
    <GoabAppHeader heading="Lantern" secondaryText={lang === "fr" ? "Soutien lors des évacuations" : "Wildfire evacuation support"}
      url="/" maxContentWidth="1200px" utilities={<button className="language-switch" onClick={() => setLang(lang === "en" ? "fr" : "en")} lang={lang === "en" ? "fr" : "en"}>{lang === "en" ? "Français" : "English"}</button>} />
    <Paths lang={lang} appUrl={appUrl} config={{ ai_mode: "rules", pass_url: passUrl, pay_url: payUrl }} />
    <footer className="site-footer"><strong>Lantern</strong><span>Help that finds you.</span><p>{lang === "fr" ? "En cas de danger immédiat, appelez le 911. Pour des conseils de santé en Alberta, appelez le 811." : "For immediate danger, call 911. For health advice in Alberta, call 811."}</p><small>{lang === "fr" ? "Démonstration seulement. Aucun service, réservation ou paiement réel." : "Demonstration only. No real service, booking or payment."}</small></footer>
  </>;
}

function Paths({ lang, config, appUrl = "" }: { lang: Locale; config?: Config; appUrl?: string }) {
  const fr = lang === "fr";
  const resident = [
    { icon: "message" as const, title: fr ? "Demander ou offrir de l'aide" : "Ask for or offer help", description: fr ? "Décrivez un besoin ou une offre dans une conversation." : "Describe a need or an offer in a conversation.", href: `${appUrl}/` },
    { icon: "pass" as const, title: fr ? "Ouvrir votre laissez-passer" : "Open your pass", description: fr ? "Choisissez une identité fictive et consultez votre aide simulée." : "Choose a fictional identity and see your simulated support.", href: config && `${config.pass_url}/signin` },
  ];
  const staff = [
    { icon: "board" as const, title: fr ? "Coordination" : "Coordinator", description: fr ? "Examinez les demandes et les jumelages proposés." : "Review requests and suggested matches.", href: `${appUrl}/board` },
    { icon: "desk" as const, title: fr ? "Poste de service" : "Service desk", description: fr ? "Choisissez un rôle et consultez un laissez-passer." : "Choose a desk role and look up a pass.", href: config && `${config.pass_url}/desk` },
    { icon: "store" as const, title: fr ? "Caisse du commerce" : "Merchant cashier", description: fr ? "Simulez un achat avec une allocation." : "Simulate a purchase using an allowance.", href: config && `${config.pay_url}/` },
    { icon: "office" as const, title: fr ? "Bureau du programme" : "Program office", description: fr ? "Consultez et gérez les allocations simulées." : "Review and manage simulated allowances.", href: config && `${config.pay_url}/gov` },
  ];
  const pathList = (items: PathItem[]) => <ul className="path-list">{items.map(item => <li key={item.title}>
    <PathIcon name={item.icon} /><div><h3>{item.href ? <a href={item.href}>{item.title}<span aria-hidden="true"> →</span></a> : item.title}</h3><p>{item.description}</p></div>
  </li>)}</ul>;
  return <main id="main" className="paths-main">
    <header className="paths-intro">
      <h1>{fr ? "L'aide trouve le ménage. Un laissez-passer l'accompagne." : "Help finds the household. One pass carries it."}</h1>
      <p>{fr ? "Le gouvernement sélectionne une zone touchée et l'aide adaptée à chaque ménage. Les résidents utilisent un seul laissez-passer auprès des fournisseurs; le programme voit les services utilisés et les dépenses." : "Government selects an affected area and household-specific support. Residents use one pass with providers; the program sees services delivered and spending."}</p>
      <p className="paths-disclosure">{fr ? "Prototype seulement : personnes, données et transactions fictives. Aucun service ni paiement réel." : "Prototype only: fictional people, data and transactions. No real services or payments."}</p>
      <div className="paths-start"><a className="story-primary" href={`${appUrl}/dispatch`}>{fr ? "Ouvrir le portail de répartition (anglais)" : "Start with government dispatch"}</a><a href={`${appUrl}/about`}>{fr ? "Comprendre le parcours (anglais)" : "See how Lantern works"}</a></div>
      <p className="paths-note">{fr ? "Le portail de démonstration permet de choisir une zone fictive, d'examiner les besoins et le budget, puis de répartir l'aide : chaque ménage reçoit un laissez-passer Lantern Pass et une aide financée dans Lantern Pay. Le même code QR fonctionne au poste de service et à la caisse. Aucun registre réel, message, service d'urgence ou paiement n'est connecté." : "The dispatch demo lets you select a fictional area, review needs and budgets, then dispatch: each household gets a Lantern Pass with support funded in Lantern Pay. The same pass QR works at the service desk and the merchant cashier. No real records, messages, EMS dispatch or payments are connected."}</p>
    </header>
    <section className="paths-map" aria-labelledby="paths-map-title">
      <div className="paths-section-heading"><h2 id="paths-map-title">{fr ? "Explorer les prototypes complémentaires" : "Explore the companion prototypes"}</h2><p>{fr ? "L'hébergement accessible est un exemple parmi les repas, le transport, les médicaments et les allocations. Le poste de service, la caisse et le bureau du programme fonctionnent aussi avec les laissez-passer du portail de répartition." : "Accessible lodging is one example alongside meals, transport, pharmacy and allowances. The service desk, merchant cashier and program office also work with passes from the dispatch portal."}</p><p>{fr ? "La coordination utilise le code de démonstration affiché sur sa page. Le poste de service s'ouvre sans code. La caisse et le bureau du programme exigent leur propre code." : "Coordinator uses the demo code on its sign-in page. Service desk opens without a passcode. Merchant cashier and Program office each require their own demo code."}</p></div>
      <div className="paths-flow">
        <section className="paths-group paths-resident" aria-labelledby="resident-paths"><div className="group-heading"><span className="group-symbol" aria-hidden="true">●</span><div><h3 id="resident-paths">{fr ? "Personne évacuée ou membre de la communauté" : "Evacuee or community member"}</h3><p>{fr ? "Consulter son aide, demander ou offrir du soutien" : "See support, ask for help or offer it"}</p></div></div>{pathList(resident)}</section>
        <div className="flow-bridge"><span aria-hidden="true">↓</span><p>{fr ? "Dans la démonstration, le personnel examine les demandes ou utilise le laissez-passer selon son rôle." : "In the demo, staff review requests or use the pass for their role."}</p></div>
        <section className="paths-group paths-staff" aria-labelledby="staff-paths"><div className="group-heading"><span className="group-symbol" aria-hidden="true">◆</span><div><h3 id="staff-paths">{fr ? "Personnel de démonstration" : "Demo staff"}</h3><p>{fr ? "Choisissez votre rôle" : "Choose your role"}</p></div></div>{pathList(staff)}</section>
      </div>
      {!config && <p role="status">{fr ? "Chargement des liens vers les autres applications…" : "Loading links to the other apps…"}</p>}
      <p className="paths-note">{fr ? "Les laissez-passer du portail de répartition sont des laissez-passer Lantern Pass : ils fonctionnent au poste de service et à la caisse. Une demande d'aide ne crée pas de compte Pass. La visibilité du programme concerne les événements de service, jamais un suivi continu des résidents." : "Dispatch passes are Lantern Pass records: they work at the service desk and the merchant cashier. Intake does not create a Pass account. Program visibility means service scan events, never continuous resident tracking."}</p>
    </section>
  </main>;
}
interface SpeechResult { results: { [index: number]: { [index: number]: { transcript: string } } } }
interface SpeechInstance {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((event: SpeechResult) => void) | null;
  onerror: (() => void) | null; onend: (() => void) | null;
  start(): void; stop(): void;
}
type SpeechWindow = Window & { SpeechRecognition?: new () => SpeechInstance; webkitSpeechRecognition?: new () => SpeechInstance };

const starters = {
  en: ["I need a place to stay", "I need food or medication", "My family needs help getting out", "I can offer help"],
  fr: ["J'ai besoin d'un hébergement", "J'ai besoin de nourriture ou de médicaments", "Ma famille a besoin d'aide pour partir", "Je peux offrir de l'aide"],
};
const example = { en: "I need a room tonight for 2 people and 1 dog. My mother uses a walker.", fr: "Je cherche une chambre pour deux personnes et un chien ce soir. Il faut un accès sans escalier." };

function Citizen({ lang, config }: { lang: Locale; config?: Config }) {
  const w = words[lang];
  const fr = lang === "fr";
  const [saved] = useState(loadChat);
  const [text, setText] = useState("");
  const [record, setRecord] = useState<AidRecord | undefined>(saved?.record);
  const [token, setToken] = useState(saved?.token ?? "");
  const [nextField, setNextField] = useState<MissingField | null>(saved?.nextField ?? null);
  const [outcome, setOutcome] = useState<Outcome | undefined>(saved?.outcome);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirmed, setConfirmed] = useState(saved?.confirmed ?? false);
  const [messages, setMessages] = useState<ChatMessage[]>(saved?.messages ?? []);
  const [listening, setListening] = useState(false);
  const speech = useRef<SpeechInstance | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!messages.length || confirmed) return;
    // A new automated reply goes to the top of the view, so its question and quick replies show above the composer.
    const latest = log.current?.querySelector<HTMLElement>(".message:last-of-type");
    if (messages.at(-1)?.role !== "you" && latest) latest.scrollIntoView({ block: "start" });
    else end.current?.scrollIntoView({ block: "nearest" });
  }, [messages.length, confirmed]);
  useEffect(() => { if (confirmed && messages.at(-1)?.kind === "confirmed") next.current?.scrollIntoView({ block: "start" }); }, [confirmed, messages]);
  useEffect(() => () => speech.current?.stop(), []);
  // Focus after React has rendered the edit composer; GoA button events can flush late.
  useEffect(() => { if (editing) composer.current?.focus(); }, [editing]);
  useEffect(() => {
    if (!record && !messages.length) return;
    saveChat({ messages, record, token, nextField, confirmed, outcome });
  }, [messages, record, token, nextField, confirmed, outcome]);
  const updatesPaused = useOutcomeUpdates({
    recordId: record?.id, token, enabled: confirmed, onOutcome: setOutcome,
    onGone: () => { restart(); setError(fr ? "La démo a été réinitialisée : votre demande précédente n'est plus conservée." : "The demo was reset, so your earlier request is no longer stored."); },
  });
  function restart() {
    clearChat(); setMessages([]); setRecord(undefined); setToken(""); setNextField(null); setOutcome(undefined);
    setConfirmed(false); setEditing(false); setText(""); setError("");
  }
  // The server no longer holds this draft (dropped at the record limit, or the demo was reloaded):
  // forget it and its token so that sending the same details again starts a new request.
  function failed(error: unknown, draft: string) {
    const { status, message } = error as Error & { status?: number };
    if (!record || (status !== 403 && status !== 404)) { setError(message); return; }
    setRecord(undefined); setToken(""); setNextField(null); setEditing(false); setText(draft);
    setError(fr ? "Cette demande n'est plus disponible. Envoyez-la de nouveau." : "This request is no longer available. Please send it again.");
  }
  async function send(reply = text) {
    if (!reply.trim() || busy) return;
    setBusy(true); setError("");
    const latest = reply.trim();
    const combined = record && !editing ? `${record.redacted_text}\n${latest}` : latest;
    const mine: ChatMessage = { id: 0, role: "you", text: redact(latest).text, ...(editing ? { kind: "edited" as const } : {}) };
    try {
      if (combined.length > 6000) throw new Error(fr ? "Raccourcissez votre message à 6 000 caractères." : "Please keep the complete message under 6,000 characters.");
      const body = { text: combined, lang, channel: "web", ...(record && !editing ? { latest } : {}) };
      const result = await api<Intake | Redirect>(record ? `/api/intake/${record.id}/correct` : "/api/intake", body, token);
      if ("off_topic" in result) {
        setMessages(previous => [...previous, { ...mine, id: previous.length }, { id: previous.length + 1, role: "automated", text: result.reply, lang: result.lang, kind: "redirect" }]);
      } else {
        const { intake_token, understood_card: _card, reply: answer, ...parsed } = result;
        setRecord(parsed); if (intake_token) setToken(intake_token); setNextField(answer.next_field);
        setMessages(previous => [...previous, { ...mine, id: previous.length }, { id: previous.length + 1, role: "automated", lines: answer.lines }]);
      }
      setText(""); setEditing(false);
    } catch (e) { failed(e, combined); } finally { setBusy(false); }
  }
  async function confirm() {
    if (!record) return;
    setBusy(true); setError("");
    try {
      const result = await api<{ outcome: Outcome }>(`/api/intake/${record.id}/confirm`, {}, token);
      setOutcome(result.outcome); setConfirmed(true);
      setMessages(previous => [...previous, { id: previous.length, role: "automated", kind: "confirmed" }]);
    }
    catch (e) { failed(e, record.redacted_text); } finally { setBusy(false); }
  }
  function edit() {
    if (!record) return;
    setEditing(true); setText(record.redacted_text); setError("");
  }
  function voice() {
    if (listening) { speech.current?.stop(); return; }
    const win = window as SpeechWindow;
    const Recognition = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!Recognition) { setError(w.speechFailed); return; }
    const recognizer = new Recognition();
    speech.current = recognizer; recognizer.lang = fr ? "fr-CA" : "en-CA"; recognizer.continuous = false; recognizer.interimResults = false;
    recognizer.onresult = e => setText(previous => `${previous} ${e.results[0][0].transcript}`.trim());
    recognizer.onerror = () => { setListening(false); setError(w.speechFailed); };
    recognizer.onend = () => setListening(false);
    setListening(true); recognizer.start();
  }
  const offer = record?.direction === "offer";
  const author = (message: ChatMessage) => message.role === "you" ? fr ? "Vous" : "You" : `Lantern · ${fr ? "automatisé" : "automated"}`;
  const automatedText = (message: ChatMessage) => message.kind === "confirmed"
    ? offer ? fr ? "Merci. Votre offre est dans la liste du coordonnateur. Aucune réservation n'a été faite. Voici la suite." : "Thank you. Your offer is on the coordinator's list. No booking has been made. Here's what happens next."
      : fr ? "Merci. Votre demande est dans la liste du coordonnateur. Aucune réservation n'a été faite. Voici la suite." : "Thank you. Your request is on the coordinator's list. No booking has been made. Here's what happens next."
    : message.text;
  const redirected = messages.at(-1)?.kind === "redirect";
  const replies = record && nextField && !editing && !redirected ? followUp(record, nextField, lang).replies : [];
  return <main id="main" className="public-main conversation-main">
    <h1>{fr ? "Parlons de ce qu'il vous faut." : "Let's find your next step."}</h1>
    <p className="conversation-intro">{fr ? "Un message à la fois. Réponses automatisées, pas une personne." : "One message at a time. Automated replies, not a person."}</p>
    {(config?.ai_mode === "rules" || record?.parser_mode === "rules") && <p className="mode-note">{w.rules}</p>}
    <div className="conversation-log" ref={log} role="log" aria-label={fr ? "Votre conversation" : "Your conversation"} aria-live="polite" aria-relevant="additions text">
      <div className="message automated"><span className="message-author">Lantern · {fr ? "automatisé" : "automated"}</span><p>{fr ? "Bonjour, je suis l'assistant automatisé de Lantern. De quoi avez-vous besoin, ou que pouvez-vous offrir ? Touchez un choix ou écrivez plus bas." : "Hi, I'm Lantern's automated helper. What do you need, or what can you offer? Tap a choice or type below."}</p></div>
      {messages.map(message => <div className={`message ${message.role === "you" ? "outgoing" : "automated"}`} key={message.id}>
        <span className="message-author">{author(message)}{message.kind === "edited" ? fr ? " · détails corrigés" : " · corrected details" : ""}</span>
        {message.lines ? message.lines.map((line, i) => <p key={i}>{line}</p>)
          : <p lang={message.lang && message.lang !== lang ? message.lang : undefined} dir={message.lang === "ar" ? "rtl" : undefined}>{automatedText(message)}</p>}
      </div>)}
      {busy && <p className="reply-status"><span className="typing" aria-hidden="true"><i /><i /><i /></span>{fr ? "Lantern lit votre message…" : "Lantern is reading your message…"}</p>}
    </div>
    {!confirmed && record?.direction === "need" && record.aid_types.some(a => a === "transportation" || a === "accessible_transport") && <EvacuationSafety lang={lang} />}
    {record && !nextField && !editing && !confirmed && !redirected && <section className="chat-confirmation" aria-labelledby="confirmation-title">
      <h2 id="confirmation-title">{fr ? "Est-ce exact ?" : "Does this look right?"}</h2>
      <p className="confirmation-service"><strong>{offer ? fr ? "Vous offrez : " : "You can offer: " : ""}{record.aid_types.map(a => aidName(a, lang)).join(" · ")}</strong><br />{record.region_from && record.region_to && record.region_from !== record.region_to ? `${region(record.region_from, lang)} → ${region(record.region_to, lang)}` : region(record.region_to ?? record.region_from, lang)} · {record.quantity.people} {fr ? "personne(s)" : record.quantity.people === 1 ? "person" : "people"} · {record.quantity.pets} {fr ? "animal/animaux" : record.quantity.pets === 1 ? "pet" : "pets"}</p>
      <p className="confirmation-access">{record.accessibility.length ? record.accessibility.map(a => accessName(a, lang)).join(" · ") : fr ? "Aucun besoin d'accès indiqué" : "No access needs stated"}{record.time_window ? ` · ${record.time_window}` : ""}</p>
      {record.safety_flag === "child" && <p>{fr ? "Cette demande comprend des besoins liés à un enfant." : "This request includes child-related needs."}</p>}
      {record.needs_human_review && <p className="human-check-note"><strong>{w.safety}</strong> {w.safetyBody}</p>}
      <p className="muted">{fr ? "Rien n'est envoyé au coordonnateur avant votre confirmation." : "Nothing goes to the coordinator until you confirm."}</p>
      <div className="button-row"><GoabButton onClick={confirm} disabled={busy}>{busy ? w.working : record.direction === "offer" ? fr ? "Confirmer l'offre" : "Confirm offer" : fr ? "Confirmer la demande" : "Confirm request"}</GoabButton><GoabButton type="tertiary" onClick={edit} disabled={busy}>{fr ? "Modifier les détails" : "Edit details"}</GoabButton></div>
    </section>}
    {error && <div className="error-box" role="alert">{error} {text ? fr ? "Votre brouillon est conservé." : "Your draft is still here." : ""}</div>}
    {!confirmed && <>
      {!record && <div className="quick-replies starters" aria-label={fr ? "Pour commencer" : "Ways to start"}>
        {starters[lang].map(starter => <button key={starter} disabled={busy} onClick={() => send(starter)}>{starter}</button>)}
        <button className="example-chip" disabled={busy} onClick={() => { setText(example[lang]); composer.current?.focus(); }}>{fr ? "Essayer un exemple fictif" : "Try a fictional example"}</button>
      </div>}
      {replies.length > 0 && <div className="quick-replies" aria-label={fr ? "Réponses rapides" : "Quick replies"}>{replies.map(reply => <button key={reply} disabled={busy} onClick={() => send(reply)}>{reply}</button>)}<button disabled={busy} onClick={edit}>{fr ? "Corriger les détails" : "Correct earlier details"}</button></div>}
      {(nextField || !record || editing || redirected) && <p className="privacy-note">{fr ? "Détails fictifs seulement. Évitez les noms complets, téléphones et adresses." : "Fictional details only. Leave out full names, phone numbers and addresses."}</p>}
      {(nextField || !record || editing || redirected) && <form className={`message-composer${messages.length ? "" : " at-start"}`} onSubmit={event => { event.preventDefault(); void send(); }}>
        <label htmlFor="message-input">{editing ? fr ? "Corrigez les détails, puis envoyez" : "Correct the details, then send" : fr ? "Votre message" : "Your message"}</label>
        <div className="composer-input-row"><textarea id="message-input" ref={composer} value={text} rows={editing ? 5 : 2} maxLength={6000} placeholder={fr ? "Écrivez votre message…" : "Type your message…"} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} /><button className="send-message" type="submit" disabled={busy || text.trim().length < 1}>{busy ? fr ? "Envoi…" : "Sending…" : fr ? "Envoyer" : "Send"}</button></div>
        <div className="composer-options"><span>{fr ? "Entrée pour envoyer · Maj+Entrée pour une nouvelle ligne" : "Enter to send · Shift+Enter for a new line"}</span><button type="button" className="text-button" onClick={voice} disabled={busy}>{listening ? w.listening : fr ? "Dicter" : "Use voice"}</button></div>
        {editing && <button className="text-button" type="button" onClick={() => { setEditing(false); setText(""); }}>{fr ? "Annuler la modification" : "Cancel editing"}</button>}
        <details><summary>{fr ? "Confidentialité de la dictée" : "Voice privacy"}</summary><p>{w.speechNotice}</p></details>
      </form>}
    </>}
    {confirmed && outcome && <div className="conversation-outcome" ref={next}>
      <OutcomeRefreshStatus paused={updatesPaused} lang={lang} />
      <NextSteps outcome={outcome} lang={lang} />
      <PassPreview outcome={outcome} lang={lang} />
      <div className="outcome-actions">
        {!offer && <a href="/your-pass">{fr ? "Voir le suivi de votre demande" : "View your request status"}</a>}
        <button className="text-button" type="button" onClick={restart}>{fr ? "Commencer une nouvelle conversation" : "Start a new conversation"}</button>
      </div>
      <p className="muted">{fr ? "Ceci est le suivi de votre demande, pas un laissez-passer financé ni une réservation. Si vous avez reçu une lettre du gouvernement, ouvrez le lien de cette lettre pour votre aide." : "This is your request status, not a funded pass or a booking. If you received a government support letter, use the link in that letter for your household's support."}</p>
    </div>}
    <div ref={end} />
  </main>;
}

function Board() {
  const requestId = new URLSearchParams(location.search).get("request");
  const [data, setData] = useState<BoardData>();
  const [loggedIn, setLoggedIn] = useState(false);
  const [passcode, setPasscode] = useState(requestId ? "lantern-demo" : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("all");
  const [accessOnly, setAccessOnly] = useState(false);
  const [notice, setNotice] = useState("");
  const [compact, setCompact] = useState(() => window.matchMedia("(max-width: 900px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const changed = () => setCompact(query.matches);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  async function refresh() { setData(await api<BoardData>("/api/board")); }
  useEffect(() => { api<BoardData>("/api/board").then(value => { setData(value); setLoggedIn(true); }).catch(() => setLoggedIn(false)); }, []);
  async function action(url: string, body: object, message: string) {
    setBusy(true); setError(""); setNotice("");
    try { await api(url, body); await refresh(); setLoggedIn(true); setNotice(message); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  function signIn() { if (passcode && !busy) void action("/api/coordinator/login", { passcode }, "Demo coordinator session started."); }
  if (!loggedIn) return <main id="main" className="public-main"><h1>Coordinator workspace</h1><p className="lead">One clear list. Fewer repeated messages.</p><Callout type="important" heading="Simulated coordinator access">This public demo code is not real staff authentication. All records are fictional. Never enter real personal details.</Callout><p id="demo-passcode">Demo passcode: <strong>lantern-demo</strong></p>{error && <p role="alert">{error}</p>}<form className="coordinator-login" onSubmit={event => { event.preventDefault(); signIn(); }}><label htmlFor="coordinator-passcode">Coordinator passcode</label><input id="coordinator-passcode" type="password" autoComplete="current-password" aria-describedby="demo-passcode" maxLength={128} value={passcode} onChange={event => setPasscode(event.target.value)} /><div className="button-row"><GoabButton disabled={busy || !passcode} onClick={signIn}>{busy ? "Opening..." : "Enter as demo coordinator"}</GoabButton></div></form></main>;
  const records = data?.records ?? [];
  if (requestId) return <FocusedRequest record={records.find(r => r.id === requestId)} requestId={requestId}
    matches={data?.matches.filter(m => m.status !== "declined" && (m.need_id === requestId || m.offer_id === requestId)) ?? []}
    records={records} busy={busy} error={error} notice={notice} action={action} />;
  const shown = records.filter(r => (filter === "all" || r.direction === filter || (filter === "review" && r.needs_human_review && !r.human_reviewed)) && (!accessOnly || r.accessibility.length > 0));
  const matches = data?.matches.filter(m => m.status !== "declined" && (filter === "all" || shown.some(r => r.id === m.need_id || r.id === m.offer_id)) && (!accessOnly || records.some(r => r.id === m.need_id && r.accessibility.length))) ?? [];
  const reviewRecords = shown.filter(r => r.needs_human_review && !r.human_reviewed);
  const unmatched = shown.filter(r => r.direction === "need" && r.safety_flag !== "fraud_suspect" && r.safety_flag !== "prompt_injection" && !(r.needs_human_review && !r.human_reviewed) && !data?.matches.some(m => m.need_id === r.id && m.status !== "declined"));
  return <GoabWorkspaceLayout
    sideMenu={compact ? undefined : <nav className="board-nav" aria-label="Workspace"><strong>Coordination</strong><a href="#main">Next actions</a><a href="#records">All records</a><a href="/">Citizen intake</a><p>Demo coordinator<br /><span>Simulated role</span></p></nav>}
    pageHeader={<div className="board-heading"><div><h1>Next actions</h1><p>Help people move forward, one step at a time.</p></div><GoabButton type="secondary" disabled={busy} onClick={() => action("/api/ingest/seed", {}, "Scenario reloaded. Consent starts fresh.")}>{busy ? "Loading..." : "Reload fictional scenario"}</GoabButton></div>}
    pageFooter={<p className="board-footer">No automatic placements. No contact details stored. Human checks and both consents are required.</p>}
  ><div id="main" className="board-main">
    {error && <div role="alert" className="error-box">{error}</div>}
    {notice && <p role="status" className="notice">{notice}</p>}
    <p className="muted">{data?.seed_source}. Live counts from this demo, not real-world outcomes.</p>
    <dl className="counters">
      {[
        ["Posts", data?.counters.posts_received], ["Unique records", data?.counters.unique_records], ["Duplicates collapsed", data?.counters.duplicates_collapsed],
        ["Suggestions", data?.counters.suggested_matches], ["Confirmed", data?.counters.confirmed_matches], ["Human checks", data?.counters.needs_human_review],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}
    </dl>
    {data?.ai_mode === "rules" && <Callout type="information" emphasis="low" heading="Scenario posts use simple rules">Seed posts use the local parser so the demo is repeatable. Review uncertain details. Live intake uses Azure AI when available; each understood card labels its actual mode.</Callout>}
    <div className="filters"><label>Show <select value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All records</option><option value="need">Needs</option><option value="offer">Offers</option><option value="review">Human checks</option></select></label><label className="checkbox"><input type="checkbox" checked={accessOnly} onChange={e => setAccessOnly(e.target.checked)} />Access needs only</label><button className="text-button" onClick={() => refresh().catch(e => setError(e.message))}>Refresh board</button></div>
    {reviewRecords.length > 0 && <section aria-labelledby="review-heading"><h2 id="review-heading">Check with a person first <span className="count">{reviewRecords.length}</span></h2><p>Health, children, suspected scams and instruction attacks never enter automatic matching.</p><ol className="action-list">{reviewRecords.map(r => <li key={r.id}><div><span className="status review">{r.safety_flag === "none" ? "Unclear details" : r.safety_flag.replaceAll("_", " ")}</span><h3>{r.first_name ?? "Household"} · {aidName(r.aid_type)}</h3><RequestReference id={r.id} lang="en" offer={r.direction === "offer"} /><SourceMessage key={r.redacted_text} id={r.id} text={r.redacted_text} summary={r.summary_plain} language={r.source_language} /><p className="muted">Verify the details and arrange the right human support. This is not medical advice.</p></div><ReviewAction record={r} busy={busy} onReview={note => action(`/api/records/${r.id}/review`, { note }, "Manual check recorded. Access and capacity rules still apply.")} /></li>)}</ol></section>}
    <section aria-labelledby="match-heading"><h2 id="match-heading">Suitable suggestions <span className="count">{matches.length}</span></h2><p>Ranked by urgency, then waiting time. A suggestion is not a confirmed booking.</p>
      {matches.length === 0 ? <div className="empty-state"><h3>No suitable suggestion yet</h3><p>Check the records below. Never relax an access need just to make a match.</p></div> : <ol className="action-list">{matches.map(m => {
        const need = records.find(r => r.id === m.need_id), offer = records.find(r => r.id === m.offer_id);
        return <li key={m.id}><div><span className={`status ${m.status}`}>{agreementStatus(m.consent, "en")}</span><h3>{need?.first_name ?? "Household"} → {offer?.first_name ?? "Host"} · {aidName(m.aid_type)}</h3><RequestReference id={m.need_id} lang="en" /><RequestReference id={m.offer_id} lang="en" offer /><p>{m.reason}</p><p className="muted">{need?.urgency === "immediate" ? "Needed as soon as possible" : "Short-term need"} · {need?.source_ids.length} source message(s)</p>{m.status === "confirmed" && <p className="notice">Arrange a safe handoff outside this demo. No contact details have been shared.</p>}</div><div className="row-actions" role="group" aria-label={`Actions for request ${m.need_id}`}>
          {!m.consent.need && <GoabButton type="secondary" disabled={busy} onClick={() => action(`/api/matches/${m.id}/accept`, { side: "need" }, "Household consent recorded (simulated).")}>Record household consent</GoabButton>}
          {!m.consent.offer && <GoabButton type="secondary" disabled={busy} onClick={() => action(`/api/matches/${m.id}/accept`, { side: "offer" }, "Host consent recorded (simulated).")}>Record host consent</GoabButton>}
          <GoabButton type="tertiary" disabled={busy} onClick={() => action(`/api/matches/${m.id}/decline`, {}, "Match declined. Other suitable offers can now be considered.")}>Decline match</GoabButton>
        </div></li>;
      })}</ol>}
    </section>
    {unmatched.length > 0 && <section><h2>Still looking for an offer <span className="count">{unmatched.length}</span></h2>{unmatched.map(r => <div className="unmatched-row" key={r.id}><strong>{aidName(r.aid_type)} · {region(r.region_to)}</strong><RequestReference id={r.id} lang="en" /><SourceMessage key={r.redacted_text} id={r.id} text={r.redacted_text} summary={r.summary_plain} language={r.source_language} /></div>)}</section>}
    <section id="records"><h2>All records <span className="count">{shown.length}</span></h2><div className="table-scroll" role="region" aria-label="All records" tabIndex={0}><table><caption>Redacted fictional needs and offers</caption><thead><tr><th>Reference</th><th>Type</th><th>Support</th><th>Region</th><th>People / pets</th><th>Access</th><th>Sources</th></tr></thead><tbody>{shown.map(r => <tr key={r.id}><td className="request-id">{r.id}</td><td>{r.direction}</td><td>{aidName(r.aid_type)}</td><td>{region(r.region_to)}</td><td>{r.quantity.people} / {r.quantity.pets}</td><td>{r.accessibility.map(a => a.replaceAll("_", " ")).join(", ") || "Not stated"}</td><td>{r.source_ids.length} · {r.channels.join(", ")}</td></tr>)}</tbody></table></div></section>
  </div></GoabWorkspaceLayout>;
}
function FocusedRequest({ record, requestId, matches, records, busy, error, notice, action }: {
  record?: BoardData["records"][number]; requestId: string; matches: Match[]; records: AidRecord[]; busy: boolean; error: string; notice: string;
  action: (url: string, body: object, message: string) => Promise<void>;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const mine = loadChat()?.record?.id === requestId;
  const held = record?.safety_flag === "fraud_suspect" || record?.safety_flag === "prompt_injection";
  const review = !!record?.needs_human_review && !record.human_reviewed;
  const exampleAid = record?.aid_types.find(a => ["transportation", "accessible_transport", "accommodation"].includes(a)
    && !matches.some(m => m.aid_type === a));
  const offer = record?.direction === "offer";
  return <main id="main" className="public-main focused-request">
    <h1 ref={heading} tabIndex={-1}>Coordinate this {offer ? "offer" : "request"}</h1>
    <p className="conversation-intro">You are the demo coordinator. This is the same request from the conversation.</p>
    <RequestReference id={requestId} lang="en" offer={offer} />
    {!record ? <p role="alert" className="error-box">This request is no longer available. The scenario may have been reset. <a href="/">Start a new conversation</a>.</p> : <>
      {error && <p role="alert" className="error-box">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      <section aria-label="Request details" className="journey-summary">
        <h2>{record.aid_types.map(a => aidName(a)).join(" · ")}</h2>
        <p><strong>{region(record.region_from)}{record.region_to !== record.region_from ? ` to ${region(record.region_to)}` : ""}</strong><br />
          {record.quantity.people} {record.quantity.people === 1 ? "person" : "people"} · {record.quantity.pets} {record.quantity.pets === 1 ? "pet" : "pets"}<br />
          {record.accessibility.map(a => accessName(a, "en")).join(" · ") || "No access needs stated"}</p>
      </section>
      {review ? <section aria-labelledby="focused-review"><h2 id="focused-review">Check with a person first</h2>
        <SourceMessage id={record.id} text={record.redacted_text} summary={record.summary_plain} language={record.source_language} />
        <p>Read this fictional request before recording a simulated check. Health, children and safety are never cleared by a match suggestion.</p>
        <ReviewAction record={record} busy={busy} walkthrough onReview={note => action(`/api/records/${record.id}/review`, { note }, "Simulated human check recorded. Safety and access constraints are unchanged.")} />
      </section> : held ? <section><h2>Reviewed and held from matching</h2><p>This message stays with a human support team. No volunteer was contacted or assigned, and no deposit should be sent.</p></section> : <>
        {matches.map(match => {
          const other = records.find(r => r.id === (offer ? match.need_id : match.offer_id));
          const ride = match.aid_type === "transportation" || match.aid_type === "accessible_transport";
          return <section className="journey-summary" aria-labelledby={`suggestion-${match.id}`} key={match.id}>
            <h2 id={`suggestion-${match.id}`}>{match.status === "confirmed" ? "Both people agreed (simulated)" : "Lantern's suggested match"}</h2>
            <p>{match.reason}</p>
            {ride && <p><strong>Route:</strong> {region(record.region_from)} to {region(record.region_to)}.</p>}
            {other?.demo_for && <p className="demo-label">This fictional {offer ? "household" : ride ? "driver" : "host"} was added for this walkthrough only. It is not an available real-world service.</p>}
            <p role="status">{agreementStatus(match.consent, "en")}</p>
            <div className="button-row">
              {match.status === "suggested" && <GoabButton disabled={busy} onClick={() => action(`/api/matches/${match.id}/request`, {}, "Both people have been asked in the walkthrough. No messages were sent; neither agreement has been assumed.")}>Ask both people</GoabButton>}
              {match.status !== "suggested" && mine && <a className="primary-link" href="/your-pass">{offer ? "Continue as the volunteer" : "Return to the resident"}</a>}
              <GoabButton type="tertiary" disabled={busy} onClick={() => action(`/api/matches/${match.id}/decline`, {}, "Match released. No booking or payment was made. You can review another option.")}>Release this match</GoabButton>
            </div>
          </section>;
        })}
        {exampleAid && <section className="journey-summary"><h2>No suitable {offer ? "request" : "offer"} yet</h2>
          <p>Keep the route, capacity and access needs. To continue the demo, you can add one fictional {offer ? "household" : exampleAid === "accommodation" ? "host" : "driver"} configured for this request. This does not find or contact a real person.</p>
          <GoabButton disabled={busy} onClick={() => action(`/api/records/${record.id}/demo-counterpart`, { aid: exampleAid }, "Fictional counterpart added for this request only. Review the fit before asking either person.")}>{offer ? "Add a fictional household" : exampleAid === "accommodation" ? "Add a fictional host" : "Add a fictional driver"}</GoabButton>
        </section>}
        {!matches.length && !exampleAid && <section><h2>{offer ? "Offer listed for coordination" : "Reception handoff needed"}</h2><p>{offer ? "This offer is recorded, but no suitable request is available. No one has been assigned or contacted." : "This request needs a reception or human-support team rather than an automatic volunteer match. Its details are ready to carry forward."}</p></section>}
      </>}
      {mine && <div className="button-row"><a href={held || !matches.length ? "/your-pass?stage=handoff" : "/your-pass"}>{review ? "Return to your request" : held ? "Open the human-support handoff" : !matches.length ? offer ? "View your offer outcome" : "Prepare the reception handoff" : "View this request's progress"}</a></div>}
    </>}
    <p className="muted">Simulated roles only. No messages, bookings, funding or contact details are sent.</p>
    <a href="/board">View all coordinator records</a>
  </main>;
}
function ReviewAction({ record, busy, onReview, walkthrough = false }: { record: AidRecord; busy: boolean; onReview: (note: string) => void; walkthrough?: boolean }) {
  const [checked, setChecked] = useState(false);
  return <div className="row-actions"><label className="checkbox"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />{walkthrough ? "Simulate the required human check for this fictional request. No real person has been consulted." : "I checked this fictional request and its safety flag with the right person."}</label><GoabButton type="secondary" disabled={!checked || busy} onClick={() => onReview(`Manually checked the fictional ${record.safety_flag} request and verified service constraints.`)}>Record human check</GoabButton></div>;
}

createRoot(document.getElementById("root")!).render(<App />);
