import React, { useEffect, useRef, useState } from "react";
import type { AidRecord, AidType } from "../server/model";
import type { Outcome, OutcomeService, PassService } from "../server/store";
import type { MissingField } from "./conversation";

type Locale = "en" | "fr";
export type ChatMessage = { id: number; role: "you" | "automated"; text?: string; lines?: string[]; lang?: string; kind?: "confirmed" | "edited" | "redirect" };
export type ChatState = {
  messages: ChatMessage[]; record?: AidRecord; token: string; nextField: MissingField | null; confirmed: boolean; outcome?: Outcome;
};
const KEY = "lantern-chat-v1";
/** The chat lives only in this browser tab, so a reload keeps the conversation and closing the tab forgets it. */
export function loadChat(): ChatState | undefined {
  try { return JSON.parse(sessionStorage.getItem(KEY) ?? "null") ?? undefined; } catch { return undefined; }
}
export function saveChat(state: ChatState) {
  try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage full or blocked: the chat still works */ }
  window.dispatchEvent(new Event("lantern-chat"));
}
export function clearChat() {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
  window.dispatchEvent(new Event("lantern-chat"));
}

export function useOutcomeUpdates({ recordId, token, enabled, onOutcome, onGone }: {
  recordId?: string; token: string; enabled: boolean; onOutcome: (outcome: Outcome) => void; onGone: () => void;
}) {
  const callbacks = useRef({ onOutcome, onGone });
  const [paused, setPaused] = useState(false);
  useEffect(() => { callbacks.current = { onOutcome, onGone }; });
  useEffect(() => {
    setPaused(false);
    if (!enabled || !recordId) return;
    const controller = new AbortController();
    let busy = false, gone = false;
    async function refresh() {
      if (busy || gone || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const response = await fetch(`/api/intake/${recordId}/outcome`, {
          headers: { "x-lantern-intake-token": token }, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 403 || response.status === 404) {
          gone = true; callbacks.current.onGone(); return;
        }
        if (!response.ok) throw new Error(`Outcome refresh failed (${response.status})`);
        const next = await response.json() as Outcome;
        if (!controller.signal.aborted) { callbacks.current.onOutcome(next); setPaused(false); }
      } catch {
        if (!controller.signal.aborted) setPaused(true);
      } finally { busy = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 5_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort(); window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [recordId, token, enabled]);
  return paused;
}

export function OutcomeRefreshStatus({ paused, lang }: { paused: boolean; lang: Locale }) {
  return <p className="muted" role="status">{paused
    ? lang === "fr" ? "Mises à jour interrompues. Dernier statut connu; une nouvelle tentative suivra automatiquement." : "Updates paused. Showing the last known status; retrying automatically."
    : lang === "fr" ? "Le statut se met à jour automatiquement pendant que cette page est ouverte." : "Status updates automatically while this page is open."}</p>;
}

export function RequestReference({ id, lang, offer = false }: { id: string; lang: Locale; offer?: boolean }) {
  return <p className="request-reference"><strong>{offer
    ? lang === "fr" ? "Référence de l'offre :" : "Offer reference:"
    : lang === "fr" ? "Référence de la demande :" : "Request reference:"}</strong> <span>{id}</span></p>;
}

export function agreementStatus(consent: { need: boolean; offer: boolean }, lang: Locale, viewer?: "need" | "offer") {
  const fr = lang === "fr";
  if (consent.need && consent.offer) return fr ? "Les deux accords sont enregistrés" : "Both agreements recorded";
  if (!consent.need && !consent.offer) return fr ? "En attente des deux accords" : "Waiting for both agreements";
  if (viewer && !consent[viewer]) return fr ? "En attente de votre accord" : "Waiting for your agreement";
  return !consent.need ? fr ? "En attente de l'accord du ménage" : "Waiting for household agreement"
    : fr ? "En attente de l'accord du partenaire" : "Waiting for provider agreement";
}

const town = (value: string | null) => value ? value.replaceAll("_", " ").replace(/\b\w/g, s => s.toUpperCase()) : "";
const plural = (n: number, en: [string, string], fr: [string, string], lang: Locale) => `${n} ${(lang === "fr" ? fr : en)[n === 1 ? 0 : 1]}`;
const rows: Record<PassService, { en: string; fr: string; place: string; placeFr: string }> = {
  lodging: { en: "A place to stay", fr: "Un endroit où dormir", place: "Reception centre · lodging desk", placeFr: "Centre d'accueil · hébergement" },
  transport: { en: "A ride when you need it", fr: "Transport", place: "Reception centre · transport desk", placeFr: "Centre d'accueil · transport" },
  food: { en: "Meals and food", fr: "Repas", place: "Reception centre · community kitchen", placeFr: "Centre d'accueil · cuisine communautaire" },
  pharmacy: { en: "Prescription support", fr: "Aide pour les médicaments", place: "Riverbend Pharmacy · fictional demo pharmacy", placeFr: "Riverbend Pharmacy · pharmacie fictive" },
  pets: { en: "Help for your pet", fr: "Aide pour votre animal", place: "Reception centre · pet support desk", placeFr: "Centre d'accueil · aide aux animaux" },
  info: { en: "Talk to someone", fr: "Parler à quelqu'un", place: "211 Alberta · Health Link 811", placeFr: "211 Alberta · Health Link 811" },
  support: { en: "Other support", fr: "Autre soutien", place: "Coordinator's list", placeFr: "Liste du coordonnateur" },
};
const statusNames: Record<OutcomeService["status"], [string, string]> = {
  human_check: ["Being checked", "En vérification"], requested: ["Requested", "Demandé"], suggested: ["Possible match", "Jumelage possible"],
  awaiting_consent: ["Waiting for agreement", "En attente d'accord"], confirmed: ["Confirmed", "Confirmé"], ready: ["Ready", "Prêt"],
};
const offerNames: Partial<Record<AidType, [string, string]>> = {
  accommodation: ["A place to stay", "Un hébergement"], transportation: ["Rides", "Des trajets"], accessible_transport: ["Accessible rides", "Des transports adaptés"],
  food_water: ["Food and water", "Nourriture et eau"], supplies_goods: ["Supplies", "Des produits essentiels"], volunteer_labour: ["Volunteer time", "Du temps bénévole"],
};

function matchLine(s: OutcomeService, lang: Locale, offer: boolean) {
  const m = s.match!;
  const fr = lang === "fr";
  const who = [plural(m.people, ["person", "people"], ["personne", "personnes"], lang), m.pets ? plural(m.pets, ["pet", "pets"], ["animal", "animaux"], lang) : ""].filter(Boolean).join(fr ? " et " : " and ");
  const where = m.region ? `${fr ? "à" : "in"} ${town(m.region)}` : "";
  if (offer) return fr ? `Votre offre pourrait convenir à un ménage ${where} (${who}). Le coordonnateur vous demandera d'abord votre accord.` : `Your offer may suit a household ${where} (${who}). A coordinator will ask you first.`;
  const host = s.service === "transport" ? fr ? "Un conducteur possible" : "A possible driver" : fr ? "Un hôte possible" : "A possible host";
  const room = s.service === "transport" ? fr ? `a de la place pour ${who}` : `has room for ${who}` : fr ? `peut accueillir ${who}` : `has room for ${who}`;
  const access = m.step_free ? fr ? ", sans marches" : ", step-free" : "";
  return fr ? `${host} ${where} ${room}${access}. Le coordonnateur lui demande d'abord son accord.` : `${host} ${where} ${room}${access}. A coordinator asks them first.`;
}
function stepFor(s: OutcomeService, lang: Locale, offer: boolean) {
  const fr = lang === "fr";
  if (s.status === "confirmed" && s.match) return s.match.first_name
    ? fr ? `Vous avez tous les deux accepté (${s.match.first_name}). Le coordonnateur organise une remise sécuritaire.` : `You both agreed (${s.match.first_name}). A coordinator arranges a safe handoff.`
    : fr ? "Vous avez tous les deux accepté. Le coordonnateur organise une remise sécuritaire." : "You both agreed. A coordinator arranges a safe handoff.";
  if (s.status === "awaiting_consent" && s.match?.consent) {
    const own = s.match.consent[offer ? "offer" : "need"];
    if (own) return offer
      ? fr ? "Votre accord est enregistré (simulation). Le coordonnateur attend encore l'accord du ménage." : "Your agreement is recorded (simulated). The coordinator still needs the household's agreement."
      : fr ? "Votre accord est enregistré (simulation). Le coordonnateur attend encore l'accord du partenaire." : "Your agreement is recorded (simulated). The coordinator still needs the provider's agreement.";
    return offer
      ? fr ? "L'accord du ménage est enregistré (simulation). Le coordonnateur attend encore votre accord." : "The household's agreement is recorded (simulated). The coordinator still needs your agreement."
      : fr ? "L'accord du partenaire est enregistré (simulation). Le coordonnateur attend encore votre accord." : "The provider's agreement is recorded (simulated). The coordinator still needs your agreement.";
  }
  if (s.status === "human_check") return s.service === "pharmacy"
    ? fr ? "Une personne vérifie d'abord. Un pharmacien décide de tout renouvellement. Pour des conseils de santé, appelez le 811." : "A person checks this first. A pharmacist decides on any refill. For health advice, call 811."
    : fr ? "Une personne vérifie d'abord votre demande. Rien n'est jumelé automatiquement." : "A person checks your request first. Nothing is matched automatically.";
  if (s.match) return matchLine(s, lang, offer);
  if (offer) return fr ? "Votre offre est dans la liste. Le coordonnateur vous contacte quand une demande vous convient." : "Your offer is listed. A coordinator gets in touch when a request fits.";
  switch (s.service) {
    case "lodging": return fr ? "Pas encore de jumelage. Le coordonnateur cherche un hôte qui répond à vos besoins." : "No match yet. A coordinator keeps looking for a host that fits your needs.";
    case "transport": return fr ? "Pas encore de jumelage. Le coordonnateur cherche un conducteur qui va dans votre direction." : "No match yet. A coordinator looks for a driver going your way.";
    case "food": return fr ? "Présentez votre laissez-passer au comptoir des repas. Un agent de programme décide de toute allocation d'épicerie; aucune n'a encore été ajoutée." : "Show your pass at the food desk. A program officer decides on any grocery allowance; none has been added yet.";
    case "pets": return fr ? "Demandez un logement acceptant les animaux ou une garde temporaire." : "Ask for a pet-friendly place or short-term pet care.";
    case "info": return fr ? "Appelez le 211 pour les services communautaires ou le 811 pour la santé. En urgence, composez le 911." : "Call 211 for community services or 811 for health guidance. For an emergency, call 911.";
    default: return fr ? "Le coordonnateur examine votre demande et vous oriente vers le bon comptoir." : "A coordinator reviews your request and points you to the right desk.";
  }
}

/** Mirrors the support rows on the Pass, built only from this intake; it does not create or change a pass. */
export function PassPreview({ outcome, lang }: { outcome: Outcome; lang: Locale }) {
  const fr = lang === "fr";
  const offer = outcome.direction === "offer";
  return <section className="pass-preview" id="your-pass" aria-labelledby="pass-preview-title" aria-live="polite">
    <h2 id="pass-preview-title">{offer ? fr ? "Votre offre" : "Your offer" : fr ? "L'aide demandée" : "Your requested support"}</h2>
    <p className="muted">{offer ? fr ? "Ce que le coordonnateur voit de votre offre." : "What the coordinator sees about your offer." : fr ? "Le suivi de cette demande. Ceci n'est pas un laissez-passer financé." : "The status of this request. This is not a funded pass."}</p>
    <RequestReference id={outcome.record_id} lang={lang} offer={offer} />
    {outcome.services.map(s => {
      const row = rows[s.service];
      const title = offer ? `${fr ? "Votre offre" : "Your offer"} : ${(offerNames[s.aid_type] ?? [row.en, row.fr])[fr ? 1 : 0]}`.replace(" :", fr ? " :" : ":") : fr ? row.fr : row.en;
      return <article className="preview-row" key={s.service}>
        <div><h3>{title}</h3><p className="where">{offer ? fr ? "Liste du coordonnateur" : "Coordinator's list" : fr ? row.placeFr : row.place}</p><p>{stepFor(s, lang, offer)}</p></div>
        <span className={`pill ${s.status}`}>{s.match?.consent && (s.status === "suggested" || s.status === "awaiting_consent")
          ? agreementStatus(s.match.consent, lang, offer ? "offer" : "need") : statusNames[s.status][fr ? 1 : 0]}</span>
      </article>;
    })}
  </section>;
}

export function NextSteps({ outcome, lang }: { outcome: Outcome; lang: Locale }) {
  const fr = lang === "fr";
  const offer = outcome.direction === "offer";
  const suggested = outcome.services.some(s => s.match && s.status !== "confirmed");
  const awaiting = outcome.services.some(s => s.status === "awaiting_consent");
  const agreed = outcome.services.some(s => s.match) && outcome.services.every(s => s.status === "confirmed" || s.status === "ready");
  const second = outcome.held ? fr ? "Une personne examine ce message avant toute autre étape." : "A person reviews this message before anything else happens."
    : outcome.human_check ? fr ? "Une personne vérifie d'abord les détails avec vous, parce qu'ils touchent la santé, un enfant ou la sécurité." : "A person checks the details with you first, because they involve health, a child or safety."
    : agreed ? fr ? "Les accords sont enregistrés. Le coordonnateur peut organiser une remise sécuritaire." : "The agreements are recorded. A coordinator can arrange a safe handoff."
    : awaiting ? fr ? "Le statut de chaque service indique l'accord qui manque. Le coordonnateur vérifie avec la personne concernée." : "Each service below shows whose agreement is missing. The coordinator checks with that person."
    : offer ? fr ? "Le coordonnateur vous demande votre accord avant tout jumelage." : "A coordinator asks you before any match is made."
    : suggested ? fr ? "Le coordonnateur vérifie d'abord le jumelage possible avec l'autre personne." : "A coordinator checks the possible match with the other person first."
    : fr ? "Le coordonnateur cherche une offre qui convient. Inutile de renvoyer votre demande." : "A coordinator looks for an offer that fits. You don't need to send your request again.";
  return <section className="next-steps" aria-labelledby="next-steps-title">
    <h2 id="next-steps-title">{fr ? "Et maintenant ?" : "What happens next"}</h2>
    <ol>
      <li><strong>{fr ? "Fait" : "Done"}</strong><span>{offer ? fr ? "Votre offre est dans la liste du coordonnateur." : "Your offer is on the coordinator's list." : fr ? "Votre demande est dans la liste du coordonnateur." : "Your request is on the coordinator's list."}</span></li>
      <li><strong>{fr ? "Ensuite" : "Next"}</strong><span>{second}</span></li>
      <li><strong>{fr ? "Puis" : "Then"}</strong><span>{fr ? "Quand les deux personnes acceptent, le coordonnateur partage les coordonnées et organise une remise sécuritaire." : "When both people agree, the coordinator shares contact details and arranges a safe handoff."}{offer ? "" : fr ? " Le suivi de votre demande affiche alors les détails." : " Your request status then shows the details."}</span></li>
    </ol>
    <p><strong>{fr ? "Qui vous contacte :" : "Who contacts you:"}</strong> {fr ? "dans un vrai service, un coordonnateur vous joindrait par le moyen que vous avez utilisé pour écrire." : "in a real service, a coordinator would reach you the way you contacted Lantern."}</p>
    <p className="demo-label">{fr ? "Démo seulement : aucun vrai coordonnateur, hôte ou service ne vous contactera. Aucune réservation ni aucun paiement n'a été fait." : "Demo only: no real coordinator, host or service will contact you. No booking or payment has been made."}</p>
  </section>;
}

/** /your-pass: the simulated pass preview for the request confirmed in this browser tab. */
export function YourPass({ lang }: { lang: Locale }) {
  const fr = lang === "fr";
  const [chat] = useState(loadChat);
  const [outcome, setOutcome] = useState(chat?.outcome);
  const [gone, setGone] = useState(false);
  const paused = useOutcomeUpdates({
    recordId: chat?.record?.id, token: chat?.token ?? "", enabled: !!chat?.confirmed && !gone,
    onOutcome: next => { setOutcome(next); if (chat) saveChat({ ...chat, outcome: next }); },
    onGone: () => { setGone(true); clearChat(); },
  });
  return <main id="main" className="public-main conversation-main">
    <h1>{fr ? "Le suivi de votre demande" : "Your request status"}</h1>
    <p className="conversation-intro">{fr ? "La demande fictive confirmée dans cet onglet. Aucun laissez-passer financé n'a été créé." : "The fictional request you confirmed in this tab. No funded pass has been issued."}</p>
    {gone ? <p className="error-box" role="alert">{fr ? "La démo a été réinitialisée : votre demande précédente n'est plus conservée." : "The demo was reset, so your earlier request is no longer stored."} <a href="/">{fr ? "Recommencer" : "Start again"}</a></p>
      : !outcome ? <p>{fr ? "Aucune demande confirmée dans cet onglet." : "There is no confirmed request in this tab yet."} <a href="/">{fr ? "Commencer une conversation" : "Start a conversation"}</a></p>
      : <><OutcomeRefreshStatus paused={paused} lang={lang} /><PassPreview outcome={outcome} lang={lang} /><NextSteps outcome={outcome} lang={lang} /><p><a href="/">{fr ? "Retour à la conversation" : "Back to the conversation"}</a></p></>}
    <p className="muted">{fr ? "Vous avez reçu une lettre d'aide du gouvernement ? Ouvrez son lien pour retrouver le laissez-passer de votre ménage." : "Received a government support letter? Open its link to use your household's own pass."}</p>
  </main>;
}
