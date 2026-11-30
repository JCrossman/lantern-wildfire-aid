import React, { useEffect, useId, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  GoabAppHeader, GoabButton, GoabWorkspaceLayout,
} from "@abgov/react-components";
import "@abgov/web-components";
import "@abgov/web-components/index.css";
import "./style.css";
import type { AidRecord, AidType, Match } from "../server/model";
import type { Store } from "../server/store";
import { redact } from "../server/privacy";
import { followUpCopy, nextMissingField, type MissingField } from "./conversation";

type Config = { ai_mode: "azure" | "rules"; pass_url: string; pay_url: string };
type BoardData = ReturnType<Store["board"]>;
type Intake = AidRecord & { intake_token: string; understood_card: { title: string; summary: string } };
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
async function api<T>(url: string, body?: object, token?: string): Promise<T> {
  const response = await fetch(url, {
    method: body ? "POST" : "GET", credentials: "same-origin",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { "x-lantern-intake-token": token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error ?? "That step did not work. Please try again."), { status: response.status });
  return result as T;
}

function App() {
  if (import.meta.env.VITE_LANTERN_DIRECTORY_ONLY === "true") return <StandalonePaths />;
  return <LanternApp />;
}

function LanternApp() {
  const [lang, setLang] = useState<Locale>("en");
  const [config, setConfig] = useState<Config>();
  const [error, setError] = useState("");
  const boardPage = location.pathname.startsWith("/board");
  const pathsPage = location.pathname === "/paths";
  useEffect(() => { api<Config>("/api/config").then(setConfig).catch(e => setError(String(e.message))); }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  return <>
    <a className="skip-link" href="#main">Skip to content / Aller au contenu</a>
    <div className="prototype-banner">Prototype for a hackathon. Simulated data. Not a Government of Alberta service.</div>
    <div className="microsite-bar"><span className="alpha-tag">Alpha</span><span>{lang === "fr" ? "Prototype Lantern pour un hackathon" : "Lantern hackathon prototype"}</span></div>
    <GoabAppHeader heading="Lantern" secondaryText={lang === "fr" ? "Soutien lors des évacuations" : "Wildfire evacuation support"}
      url="/" maxContentWidth="1200px" utilities={<button className="language-switch" onClick={() => setLang(lang === "en" ? "fr" : "en")} lang={lang === "en" ? "fr" : "en"}>{lang === "en" ? "Français" : "English"}</button>}
    />
    <nav className="site-nav" aria-label={lang === "fr" ? "Pages de Lantern" : "Lantern pages"}>
      <a href="/paths" aria-current={pathsPage ? "page" : undefined}>{lang === "fr" ? "Tous les parcours" : "All paths"}</a>
      <a href="/" aria-current={!boardPage && !pathsPage ? "page" : undefined}>{lang === "fr" ? "Obtenir de l'aide" : "Get support"}</a>
      <a href="/board" aria-current={boardPage ? "page" : undefined}>{lang === "fr" ? "Coordination (simulée)" : "Coordinator (simulated)"}</a>
      {config && <a href={`${config.pass_url}/signin`}>{lang === "fr" ? "Votre laissez-passer (simulé)" : "Your pass (simulated)"}</a>}
    </nav>
    {error ? <main id="main" className="public-main"><Callout type="emergency" heading="We could not load Lantern">{error} <a href="/">Try again</a></Callout></main>
      : pathsPage ? <Paths lang={lang} config={config} /> : boardPage ? <Board /> : <Citizen lang={lang} config={config} />}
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
      <h1>{fr ? "Choisissez votre parcours dans Lantern" : "Choose your path through Lantern"}</h1>
      <p>{fr ? "Explorez les rôles et voyez comment ils se rejoignent dans cette démonstration d'aide en cas d'évacuation." : "Explore the roles and see how they connect in this wildfire evacuation support demo."}</p>
      <p className="paths-disclosure">{fr ? "Prototype seulement : personnes, données et transactions fictives. Aucun service ni paiement réel." : "Prototype only: fictional people, data and transactions. No real services or payments."}</p>
    </header>
    <section className="paths-map" aria-labelledby="paths-map-title">
      <div className="paths-section-heading"><h2 id="paths-map-title">{fr ? "Comment les parcours se rejoignent" : "How the paths connect"}</h2><p>{fr ? "Choisissez un lien pour ouvrir ce parcours. La coordination et le poste de service s'ouvrent sans code. La caisse du commerce et le bureau du programme exigent chacun un code de démonstration." : "Choose a link to open a path. Coordinator and Service desk open without a passcode. Merchant cashier and Program office each require a demo code."}</p></div>
      <div className="paths-flow">
        <section className="paths-group paths-resident" aria-labelledby="resident-paths"><div className="group-heading"><span className="group-symbol" aria-hidden="true">●</span><div><h3 id="resident-paths">{fr ? "Personne évacuée ou membre de la communauté" : "Evacuee or community member"}</h3><p>{fr ? "Commencez ici" : "Start here"}</p></div></div>{pathList(resident)}</section>
        <div className="flow-bridge"><span aria-hidden="true">↓</span><p>{fr ? "Dans la démonstration, le personnel examine les demandes ou utilise le laissez-passer selon son rôle." : "In the demo, staff review requests or use the pass for their role."}</p></div>
        <section className="paths-group paths-staff" aria-labelledby="staff-paths"><div className="group-heading"><span className="group-symbol" aria-hidden="true">◆</span><div><h3 id="staff-paths">{fr ? "Personnel de démonstration" : "Demo staff"}</h3><p>{fr ? "Choisissez votre rôle" : "Choose your role"}</p></div></div>{pathList(staff)}</section>
      </div>
      {!config && <p role="status">{fr ? "Chargement des liens vers les autres applications…" : "Loading links to the other apps…"}</p>}
      <p className="paths-note">{fr ? "La conversation et le laissez-passer sont des démonstrations distinctes : une demande ne crée pas de compte de laissez-passer." : "Intake and the pass are separate demos: submitting a request does not create a pass account."}</p>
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

function Citizen({ lang, config }: { lang: Locale; config?: Config }) {
  const w = words[lang];
  const [text, setText] = useState("");
  const [record, setRecord] = useState<Intake>();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [messages, setMessages] = useState<{ id: number; role: "you" | "automated"; text?: string; field?: MissingField; kind?: "ready" | "confirmed" | "edited" }[]>([]);
  const [listening, setListening] = useState(false);
  const speech = useRef<SpeechInstance | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const missing = record ? nextMissingField(record) : null;
  useEffect(() => { if (messages.length) end.current?.scrollIntoView({ block: "nearest" }); }, [messages.length]);
  useEffect(() => () => speech.current?.stop(), []);
  // Focus after React has rendered the edit composer; GoA button events can flush late.
  useEffect(() => { if (editing) composer.current?.focus(); }, [editing]);
  // The server no longer holds this draft (dropped at the record limit, or the demo was reloaded):
  // forget it and its token so that sending the same details again starts a new request.
  function failed(error: unknown, draft: string) {
    const { status, message } = error as Error & { status?: number };
    if (!record || (status !== 403 && status !== 404)) { setError(message); return; }
    setRecord(undefined); setToken(""); setEditing(false); setText(draft);
    setError(lang === "fr" ? "Cette demande n'est plus disponible. Envoyez-la de nouveau." : "This request is no longer available. Please send it again.");
  }
  async function send(reply = text) {
    if (!reply.trim() || busy) return;
    setBusy(true); setError("");
    const combined = record && !editing ? `${record.redacted_text}\n${reply.trim()}` : reply.trim();
    try {
      if (combined.length > 6000) throw new Error(lang === "fr" ? "Raccourcissez votre message à 6 000 caractères." : "Please keep the complete message under 6,000 characters.");
      const result = await api<Intake>(record ? `/api/intake/${record.id}/correct` : "/api/intake", { text: combined, lang, channel: "web" }, token);
      setRecord(result); if (result.intake_token) setToken(result.intake_token);
      const next = nextMissingField(result);
      setMessages(previous => [...previous,
        { id: previous.length, role: "you", text: redact(reply).text, ...(editing ? { kind: "edited" as const } : {}) },
        { id: previous.length + 1, role: "automated", ...(next ? { field: next } : { kind: "ready" as const }) },
      ]);
      setText(""); setEditing(false);
    } catch (e) { failed(e, combined); } finally { setBusy(false); }
  }
  async function confirm() {
    if (!record) return;
    setBusy(true); setError("");
    try {
      await api(`/api/intake/${record.id}/confirm`, {}, token);
      setConfirmed(true);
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
    speech.current = recognizer; recognizer.lang = lang === "fr" ? "fr-CA" : "en-CA"; recognizer.continuous = false; recognizer.interimResults = false;
    recognizer.onresult = e => setText(previous => `${previous} ${e.results[0][0].transcript}`.trim());
    recognizer.onerror = () => { setListening(false); setError(w.speechFailed); };
    recognizer.onend = () => setListening(false);
    setListening(true); recognizer.start();
  }
  return <main id="main" className="public-main conversation-main">
    <h1>{lang === "fr" ? "Parlons de ce qu'il vous faut." : "Let's find your next step."}</h1>
    <p className="conversation-intro">{lang === "fr" ? "Un message à la fois. Réponses automatisées, pas une personne." : "One message at a time. Automated replies, not a person."}</p>
    <p className="privacy-note">{lang === "fr" ? "Détails fictifs seulement. Évitez les noms complets, téléphones et adresses." : "Fictional details only. Leave out full names, phone numbers and addresses."}</p>
    {(config?.ai_mode === "rules" || record?.parser_mode === "rules") && <p className="mode-note">{w.rules}</p>}
    <div className="conversation-log" role="log" aria-label={lang === "fr" ? "Votre conversation" : "Your conversation"} aria-live="polite" aria-relevant="additions text">
      <div className="message automated"><span className="message-author">Lantern · {lang === "fr" ? "automatisé" : "automated"}</span><p>{lang === "fr" ? "Bonjour. Dites-moi ce dont vous avez besoin, ou ce que vous pouvez offrir. Vous pouvez écrire comme dans un texto." : "Hi. Tell me what you need, or what you can offer. Write it just like a text message."}</p></div>
      {messages.map(message => <div className={`message ${message.role === "you" ? "outgoing" : "automated"}`} key={message.id}>
        <span className="message-author">{message.role === "you" ? lang === "fr" ? "Vous" : "You" : `Lantern · ${lang === "fr" ? "automatisé" : "automated"}`}{message.kind === "edited" ? lang === "fr" ? " · détails corrigés" : " · corrected details" : ""}</span>
        <p>{message.text ?? (message.field ? followUpCopy[lang][message.field].question : message.kind === "confirmed" ? lang === "fr" ? "C'est noté. Votre demande est dans la liste du coordonnateur. Vous pouvez arrêter ici. Aucune réservation n'est faite." : "You're all set for now. Your request is on the coordinator's board. You can stop here. No booking has been made." : lang === "fr" ? "J'ai les détails essentiels. Vérifiez ce résumé avant de confirmer." : "I have the key details. Check this short summary before you confirm.")}</p>
      </div>)}
      {busy && <p className="reply-status">{lang === "fr" ? "Lantern vérifie les détails…" : "Lantern is checking the details…"}</p>}
    </div>
    {record && !missing && !editing && !confirmed && <section className="chat-confirmation" aria-labelledby="confirmation-title">
      <h2 id="confirmation-title">{lang === "fr" ? "Est-ce exact ?" : "Does this look right?"}</h2>
      <p className="confirmation-service"><strong>{record.aid_types.map(a => aidName(a, lang)).join(" · ")}</strong><br />{region(record.region_to ?? record.region_from, lang)} · {record.quantity.people} {lang === "fr" ? "personne(s)" : record.quantity.people === 1 ? "person" : "people"} · {record.quantity.pets} {lang === "fr" ? "animal/animaux" : record.quantity.pets === 1 ? "pet" : "pets"}</p>
      <p className="confirmation-access">{record.accessibility.length ? record.accessibility.map(a => ({ ground_floor: lang === "fr" ? "Sans escalier" : "Step-free access", walker: lang === "fr" ? "Déambulateur" : "Walker", ramp: lang === "fr" ? "Rampe" : "Ramp", wheelchair: lang === "fr" ? "Fauteuil roulant" : "Wheelchair" }[a] ?? a)).join(" · ") : lang === "fr" ? "Aucun besoin d'accès indiqué" : "No access needs stated"}{record.time_window ? ` · ${record.time_window}` : ""}</p>
      {record.needs_human_review && <p className="human-check-note"><strong>{w.safety}</strong> {w.safetyBody}</p>}
      <p className="muted">{lang === "fr" ? "Rien n'est envoyé au tableau avant votre confirmation." : "Nothing goes on the board until you confirm."}</p>
      <div className="button-row"><GoabButton onClick={confirm} disabled={busy}>{busy ? w.working : lang === "fr" ? "Confirmer la demande" : "Confirm request"}</GoabButton><GoabButton type="tertiary" onClick={edit} disabled={busy}>{lang === "fr" ? "Modifier les détails" : "Edit details"}</GoabButton></div>
    </section>}
    {error && <div className="error-box" role="alert">{error} {lang === "fr" ? "Votre brouillon est conservé." : "Your draft is still here."}</div>}
    {!confirmed && <>
      {!record && <div className="quick-replies" aria-label={lang === "fr" ? "Exemples fictifs" : "Fictional examples"}>
        <button disabled={busy} onClick={() => setText(lang === "fr" ? "Je cherche une chambre pour deux personnes et un chien ce soir. Il faut un accès sans escalier." : "I need a room tonight for 2 people and 1 dog. My mother uses a walker.")}>{lang === "fr" ? "Essayer un exemple fictif" : "Try a fictional example"}</button>
      </div>}
      {missing && !editing && <div className="quick-replies" aria-label={lang === "fr" ? "Réponses rapides" : "Quick replies"}>{followUpCopy[lang][missing].replies.map(reply => <button key={reply} disabled={busy} onClick={() => send(reply)}>{reply}</button>)}<button disabled={busy} onClick={edit}>{lang === "fr" ? "Corriger les détails" : "Correct earlier details"}</button></div>}
      {(missing || !record || editing) && <form className="message-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
        <label htmlFor="message-input">{editing ? lang === "fr" ? "Corrigez les détails, puis envoyez" : "Correct the details, then send" : lang === "fr" ? "Votre message" : "Your message"}</label>
        <div className="composer-input-row"><textarea id="message-input" ref={composer} value={text} rows={editing ? 5 : 2} maxLength={6000} placeholder={lang === "fr" ? "Écrivez votre message…" : "Type your message…"} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} /><button className="send-message" type="submit" disabled={busy || text.trim().length < 1}>{busy ? lang === "fr" ? "Envoi…" : "Sending…" : lang === "fr" ? "Envoyer" : "Send"}</button></div>
        <div className="composer-options"><span>{lang === "fr" ? "Entrée pour envoyer · Maj+Entrée pour une nouvelle ligne" : "Enter to send · Shift+Enter for a new line"}</span><button type="button" className="text-button" onClick={voice} disabled={busy}>{listening ? w.listening : lang === "fr" ? "Dicter" : "Use voice"}</button></div>
        {editing && <button className="text-button" type="button" onClick={() => { setEditing(false); setText(""); }}>{lang === "fr" ? "Annuler la modification" : "Cancel editing"}</button>}
        <details><summary>{lang === "fr" ? "Confidentialité de la dictée" : "Voice privacy"}</summary><p>{w.speechNotice}</p></details>
      </form>}
    </>}
    {confirmed && <div className="conversation-next"><p>{record?.needs_human_review ? w.safetyBody : w.consentBody}</p>{config && <a href={`${config.pass_url}/signin`}>{w.continue}</a>}<p className="muted">{lang === "fr" ? "Le laissez-passer est une démo distincte avec des ménages fictifs." : "The pass is a separate demo with fictional households; no pass account was created."}</p></div>}
    <div ref={end} />
  </main>;
}

function Board() {
  const [data, setData] = useState<BoardData>();
  const [loggedIn, setLoggedIn] = useState(false);
  const [passcode, setPasscode] = useState("");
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
  if (!loggedIn) return <main id="main" className="public-main"><h1>Coordinator workspace</h1><p className="lead">One clear list. Fewer repeated messages.</p><Callout type="important" heading="Simulated coordinator access">A shared demo passcode protects this page; it is not real staff authentication. All records are fictional. Never enter real personal details.</Callout>{error && <p role="alert">{error}</p>}<form className="coordinator-login" onSubmit={event => { event.preventDefault(); signIn(); }}><label htmlFor="coordinator-passcode">Coordinator passcode</label><input id="coordinator-passcode" type="password" autoComplete="current-password" maxLength={128} value={passcode} onChange={event => setPasscode(event.target.value)} /><div className="button-row"><GoabButton disabled={busy || !passcode} onClick={signIn}>{busy ? "Opening..." : "Enter as demo coordinator"}</GoabButton></div></form></main>;
  const records = data?.records ?? [];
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
    {reviewRecords.length > 0 && <section aria-labelledby="review-heading"><h2 id="review-heading">Check with a person first <span className="count">{reviewRecords.length}</span></h2><p>Health, children, suspected scams and instruction attacks never enter automatic matching.</p><ol className="action-list">{reviewRecords.map(r => <li key={r.id}><div><span className="status review">{r.safety_flag === "none" ? "Unclear details" : r.safety_flag.replaceAll("_", " ")}</span><h3>{r.first_name ?? "Household"} · {aidName(r.aid_type)}</h3><p>{r.summary_plain}</p><p className="muted">Verify the details and arrange the right human support. This is not medical advice.</p></div><ReviewAction record={r} busy={busy} onReview={note => action(`/api/records/${r.id}/review`, { note }, "Manual check recorded. Access and capacity rules still apply.")} /></li>)}</ol></section>}
    <section aria-labelledby="match-heading"><h2 id="match-heading">Suitable suggestions <span className="count">{matches.length}</span></h2><p>Ranked by urgency, then waiting time. A suggestion is not a confirmed booking.</p>
      {matches.length === 0 ? <div className="empty-state"><h3>No suitable suggestion yet</h3><p>Check the records below. Never relax an access need just to make a match.</p></div> : <ol className="action-list">{matches.map(m => {
        const need = records.find(r => r.id === m.need_id), offer = records.find(r => r.id === m.offer_id);
        return <li key={m.id}><div><span className={`status ${m.status}`}>{m.status === "confirmed" ? "Both agreed" : m.status === "awaiting_consent" ? "Waiting for one person" : "Consent needed"}</span><h3>{need?.first_name ?? "Household"} → {offer?.first_name ?? "Host"} · {aidName(m.aid_type)}</h3><p>{m.reason}</p><p className="muted">{need?.urgency === "immediate" ? "Needed as soon as possible" : "Short-term need"} · {need?.source_ids.length} source message(s)</p>{m.status === "confirmed" && <p className="notice">Arrange a safe handoff outside this demo. No contact details have been shared.</p>}</div><div className="row-actions">
          {!m.consent.need && <GoabButton type="secondary" disabled={busy} onClick={() => action(`/api/matches/${m.id}/accept`, { side: "need" }, "Household consent recorded (simulated).")}>Record household consent</GoabButton>}
          {!m.consent.offer && <GoabButton type="secondary" disabled={busy} onClick={() => action(`/api/matches/${m.id}/accept`, { side: "offer" }, "Host consent recorded (simulated).")}>Record host consent</GoabButton>}
          <GoabButton type="tertiary" disabled={busy} onClick={() => action(`/api/matches/${m.id}/decline`, {}, "Match declined. Other suitable offers can now be considered.")}>Decline match</GoabButton>
        </div></li>;
      })}</ol>}
    </section>
    {unmatched.length > 0 && <section><h2>Still looking for an offer <span className="count">{unmatched.length}</span></h2>{unmatched.map(r => <div className="unmatched-row" key={r.id}><strong>{aidName(r.aid_type)} · {region(r.region_to)}</strong><p>{r.summary_plain}</p></div>)}</section>}
    <section id="records"><h2>All records <span className="count">{shown.length}</span></h2><div className="table-scroll"><table><caption>Redacted fictional needs and offers</caption><thead><tr><th>Type</th><th>Support</th><th>Region</th><th>People / pets</th><th>Access</th><th>Sources</th></tr></thead><tbody>{shown.map(r => <tr key={r.id}><td>{r.direction}</td><td>{aidName(r.aid_type)}</td><td>{region(r.region_to)}</td><td>{r.quantity.people} / {r.quantity.pets}</td><td>{r.accessibility.map(a => a.replaceAll("_", " ")).join(", ") || "Not stated"}</td><td>{r.source_ids.length} · {r.channels.join(", ")}</td></tr>)}</tbody></table></div></section>
  </div></GoabWorkspaceLayout>;
}
function ReviewAction({ record, busy, onReview }: { record: AidRecord; busy: boolean; onReview: (note: string) => void }) {
  const [checked, setChecked] = useState(false);
  return <div className="row-actions"><label className="checkbox"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />I checked this fictional request and its safety flag with the right person.</label><GoabButton type="secondary" disabled={!checked || busy} onClick={() => onReview(`Manually checked the fictional ${record.safety_flag} request and verified service constraints.`)}>Record human check</GoabButton></div>;
}

createRoot(document.getElementById("root")!).render(<App />);
