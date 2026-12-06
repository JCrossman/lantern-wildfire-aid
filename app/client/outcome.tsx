import React, { useEffect, useRef, useState } from "react";
import { GoabButton } from "@abgov/react-components";
import { api } from "./api";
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
export function accessName(value: string, lang: Locale) {
  const labels: Record<string, [string, string]> = {
    ground_floor: ["Step-free access", "Accès sans escalier"], walker: ["Walker", "Déambulateur"],
    wheelchair: ["Wheelchair", "Fauteuil roulant"], ramp: ["Ramp", "Rampe"],
  };
  return labels[value]?.[lang === "fr" ? 1 : 0] ?? value.replaceAll("_", " ");
}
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
  const host = s.service === "transport" ? fr ? "Un conducteur possible" : "A possible driver" : s.service === "lodging" ? fr ? "Un hôte possible" : "A possible host" : fr ? "Un fournisseur possible" : "A possible provider";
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
    if (!s.match.consent.need && !s.match.consent.offer) return fr
      ? "Les deux personnes ont été sollicitées dans la démo. Aucun accord n'est encore enregistré."
      : "Both people have been asked in the demo. Neither agreement has been recorded yet.";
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
    case "food": return fr ? "Présentez la remise de cette demande au comptoir des repas. Un agent de programme décide de toute allocation d'épicerie; aucune n'a encore été ajoutée." : "Take this request's reception handoff to the food desk. A program officer decides on any grocery allowance; none has been added yet.";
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
  return <section className="next-steps" aria-labelledby="next-steps-title">
    <h2 id="next-steps-title">{fr ? "Et maintenant ?" : "What happens next"}</h2>
    <p>{offer ? fr ? "Votre offre est enregistrée." : "Your offer is recorded." : fr ? "Votre demande est enregistrée." : "Your request is recorded."} {fr ? "Passez dans le rôle du coordonnateur pour examiner cette même demande, puis revenez donner votre accord." : "Step into the coordinator role to review this same request, then return to give your agreement."}</p>
    <a className="primary-link" href={`/board?request=${encodeURIComponent(outcome.record_id)}`}>{fr ? "Voir la suite" : "See what happens next"}</a>
    {!offer && outcome.services.some(s => s.service === "transport") && <EvacuationSafety lang={lang} />}
    <p className="demo-label">{fr ? "Parcours simulé : aucun vrai coordonnateur, conducteur ou hôte ne vous contactera. L'accord de l'autre personne est une étape explicitement simulée. Aucune réservation ni aucun paiement réel." : "A simulated walkthrough: no real coordinator, driver or host will contact you. The other person's agreement is a separately labelled demo step. No real booking or payment."}</p>
  </section>;
}

export function EvacuationSafety({ lang }: { lang: Locale }) {
  return <p className="human-check-note">{lang === "fr"
    ? "En danger immédiat ou incapable de partir en sécurité par vos propres moyens ? Composez le 911 ou suivez les consignes municipales d'évacuation assistée. Le jumelage bénévole n'est pas un service d'urgence. N'attendez pas de l'aide ici."
    : "In immediate danger or unable to leave safely on your own? Call 911 or follow your municipality's assisted-evacuation instructions. Volunteer matching is not emergency response. Do not wait here for help."}</p>;
}

function MatchProgress({ service, outcome, token, lang, onOutcome }: {
  service: OutcomeService; outcome: Outcome; token: string; lang: Locale; onOutcome: (outcome: Outcome) => void;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [partnerRole, setPartnerRole] = useState(false);
  const fr = lang === "fr", match = service.match;
  if (!match?.id || !match.consent) return null;
  const side = outcome.direction === "offer" ? "offer" : "need", otherSide = side === "offer" ? "need" : "offer";
  const ride = service.service === "transport";
  const lodging = service.service === "lodging";
  const otherRole = side === "offer" ? fr ? "ménage" : "household" : ride ? fr ? "conducteur" : "driver" : lodging ? fr ? "hôte" : "host" : fr ? "fournisseur" : "provider";
  async function agree(other = false) {
    setBusy(true); setError("");
    try {
      if (other) await api(`/api/matches/${match!.id}/accept`, { side: otherSide });
      else await api(`/api/intake/${outcome.record_id}/matches/${match!.id}/agree`, {}, token);
      onOutcome(await api<Outcome>(`/api/intake/${outcome.record_id}/outcome`, undefined, token));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const confirmed = service.status === "confirmed";
  return <section className="journey-summary" aria-labelledby={`progress-${match.id}`}>
    <h2 id={`progress-${match.id}`}>{confirmed
      ? ride ? fr ? "Trajet confirmé (simulation)" : "Ride confirmed (simulated)" : lodging ? fr ? "Hébergement accepté (simulation)" : "Stay agreed (simulated)" : fr ? "Aide acceptée (simulation)" : "Support agreed (simulated)"
      : fr ? "Votre accord" : "Your agreement"}</h2>
    <p>{match.reason}</p>
    {outcome.request && <p><strong>{fr ? "Trajet / lieu :" : "Route / location:"}</strong> {town(outcome.request.region_from)}{outcome.request.region_to !== outcome.request.region_from ? ` → ${town(outcome.request.region_to)}` : ""}<br />
      <strong>{fr ? "Ménage :" : "Household:"}</strong> {side === "offer" ? match.people : outcome.request.quantity.people} {fr ? "personne(s)" : "people"} · {side === "offer" ? match.pets : outcome.request.quantity.pets} {fr ? "animal/animaux" : "pets"}</p>}
    {match.access && <p><strong>{fr ? "Accès requis :" : "Required access:"}</strong> {match.access.required.map(a => accessName(a, lang)).join(" · ") || (fr ? "Aucun besoin indiqué" : "No access needs stated")}<br />
      <strong>{fr ? "Accès offert :" : "Offered access:"}</strong> {match.access.offered.map(a => accessName(a, lang)).join(" · ") || (fr ? "Aucun accès particulier indiqué" : "No special access stated")}</p>}
    {error && <p className="error-box" role="alert">{error} <a href={`/board?request=${encodeURIComponent(outcome.record_id)}`}>{fr ? "Retour au coordonnateur" : "Return to the coordinator"}</a></p>}
    {confirmed ? <>
      <p><strong>{fr ? "Avec :" : "With:"}</strong> {match.first_name ?? (fr ? "la personne jumelée (prénom non fourni)" : "your matched person (first name not provided)")}.</p>
      <h3>{fr ? "Plan de remise fictif" : "Fictional handoff plan"}</h3>
      <p>{ride
        ? fr ? `Rendez-vous au point d'accueil de ${town(outcome.request?.region_from ?? null) || "départ"}, vers ${town(outcome.request?.region_to ?? null) || "la destination convenue"}. Créneau de démonstration : 30 à 60 minutes après les deux accords.`
          : `Meet at the reception meeting point in ${town(outcome.request?.region_from ?? null) || "your departure town"}, travelling to ${town(outcome.request?.region_to ?? null) || "the agreed destination"}. Demo pickup window: 30–60 minutes after both agreements.`
        : lodging ? fr ? "Accueil de démonstration : ce soir, après vérification des détails au comptoir d'hébergement." : "Demo arrival window: this evening, after checking the details with the lodging desk."
          : fr ? "Remise de démonstration : l'équipe d'accueil vérifie cette demande et vous oriente vers le comptoir approprié." : "Demo handoff: reception reviews this request and directs you to the appropriate support desk."}</p>
      <p>{side === "offer"
        ? fr ? "Avant tout service réel, confirmez le lieu, l'heure et les modalités d'accès avec un vrai coordonnateur. Demandez au ménage d'apporter cette référence et ses propres fournitures essentielles." : "Before any real service, confirm the meeting point, timing and access arrangements with a real coordinator. Ask the household to bring this reference and its own essential supplies."
        : fr ? "À apporter : cette référence, vos médicaments, aides à la mobilité et les affaires de vos animaux. Confirmez le lieu exact et les modalités avec un vrai coordonnateur avant tout déplacement réel." : "Bring this reference, essential medication, mobility aids and pet supplies. Confirm the actual meeting point and arrangements with a real coordinator before any real travel."}</p>
      <p>{fr ? "Changement de programme ?" : "Plans changed?"} <a href={`/board?request=${encodeURIComponent(outcome.record_id)}`}>{fr ? "Libérer ce jumelage et revoir les options" : "Release this match and review the options"}</a>.</p>
      {side === "need" ? <a className="primary-link" href="/your-pass?stage=handoff">{ride
        ? fr ? `Arrivée à ${town(outcome.request?.region_to ?? null)} : accueil` : `Arriving in ${town(outcome.request?.region_to ?? null)}: reception handoff`
        : fr ? "Continuer à l'accueil" : "Continue to the reception handoff"}</a>
        : <p className="notice">{fr ? "Votre offre a été acceptée. Le ménage et vous avez donné votre accord dans la simulation. Le coordonnateur doit vérifier les modalités avant tout service réel." : "Your offer has been accepted. You and the household both agreed in the simulation. Next, a coordinator verifies the arrangements before any real service."}</p>}
      <p className="demo-label">{fr ? "Ce plan est fictif, pas une réservation ni des consignes de déplacement réelles." : "This is a fictional plan, not a booking or real travel instructions."}</p>
    </> : <>
      <p role="status">{agreementStatus(match.consent, lang, side)}</p>
      {service.status === "suggested" ? <a className="primary-link" href={`/board?request=${encodeURIComponent(outcome.record_id)}`}>{fr ? "Examiner avec le coordonnateur" : "Review with the coordinator"}</a>
        : !match.consent[side] ? <GoabButton disabled={busy} onClick={() => agree()}>{busy ? fr ? "Enregistrement..." : "Recording..." : fr ? "Je suis d'accord (simulation)" : "I agree (simulated)"}</GoabButton>
        : !match.consent[otherSide] && <>{!partnerRole ? <GoabButton disabled={busy} onClick={() => setPartnerRole(true)}>{fr ? `Continuer comme ${otherRole} (simulation)` : `Continue as the ${otherRole} (simulated)`}</GoabButton>
          : <div className="partner-step"><h3>{fr ? `Rôle : ${otherRole} (simulation)` : `${otherRole[0].toUpperCase() + otherRole.slice(1)} role (simulated)`}</h3>
            <p>{fr ? "Vous jouez maintenant l'autre personne. Ce bouton enregistre un accord fictif, pas l'accord d'une personne réelle." : "You are now playing the other person. This records a fictional agreement, not consent from a real person."}</p>
            <GoabButton disabled={busy} onClick={() => agree(true)}>{busy ? fr ? "Enregistrement..." : "Recording..." : fr ? `Accepter comme ${otherRole} (simulation)` : `Agree as the ${otherRole} (simulated)`}</GoabButton>
          </div>}</>}
    </>}
  </section>;
}

function ReceptionHandoff({ outcome, lang }: { outcome: Outcome; lang: Locale }) {
  const fr = lang === "fr", request = outcome.request, offer = outcome.direction === "offer";
  if (!request) return <p role="status">{fr ? "Chargement des détails de cette demande..." : "Loading this request's details..."}</p>;
  return <section className="reception-handoff" aria-labelledby="reception-title">
    <h2 id="reception-title">{offer ? fr ? "Résultat de votre offre" : "Your offer outcome" : outcome.held ? fr ? "Remise à une équipe humaine" : "Human-support handoff" : fr ? "Votre remise à l'accueil est prête" : "Your reception handoff is ready"}</h2>
    <RequestReference id={outcome.record_id} lang={lang} offer={offer} />
    <p>{offer ? fr ? "Votre offre reste dans la liste du coordonnateur. Aucun service n'est attribué sans les deux accords." : "Your offer remains on the coordinator's list. No service is assigned without both agreements."
      : fr ? "L'accueil reprend les détails de cette même demande; aucun autre ménage ni laissez-passer n'est substitué." : "Reception starts with the details of this same request; no other household or pass is substituted."}</p>
    <dl className="review-list">
      <div><dt>{fr ? "Destination de la remise" : "Handoff destination"}</dt><dd>{fr ? "Équipe d'accueil de démonstration à" : "Demo reception team in"} {town(request.region_to ?? request.region_from) || (fr ? "la ville à confirmer" : "the town to be confirmed")}<br /><span className="muted">{fr ? "Comptoir fictif, pas une adresse réelle." : "Fictional desk, not a real-world address."}</span></dd></div>
      <div><dt>{fr ? "Trajet / lieu" : "Route / location"}</dt><dd>{town(request.region_from)}{request.region_to !== request.region_from ? ` → ${town(request.region_to)}` : ""}</dd></div>
      <div><dt>{fr ? "Personnes et animaux" : "People and pets"}</dt><dd>{plural(request.quantity.people, ["person", "people"], ["personne", "personnes"], lang)} · {plural(request.quantity.pets, ["pet", "pets"], ["animal", "animaux"], lang)}</dd></div>
      <div><dt>{fr ? "Accès" : "Access"}</dt><dd>{request.accessibility.map(a => accessName(a, lang)).join(" · ") || (fr ? "Aucun besoin indiqué" : "No access needs stated")}</dd></div>
      <div><dt>{fr ? "Moment demandé" : "Time requested"}</dt><dd>{request.time_window || (fr ? "À confirmer avec le ménage" : "Confirm with the household")}</dd></div>
      {request.safety_flag === "child" && <div><dt>{fr ? "Besoins des enfants" : "Child-related needs"}</dt><dd>{fr ? "À reprendre avec le ménage; voir ses propres détails ci-dessous." : "Check with the household; their own details are carried below."}</dd></div>}
      <div><dt>{fr ? "Aide demandée" : "Support requested"}</dt><dd>{outcome.services.map(s => rows[s.service][fr ? "fr" : "en"]).join(" · ")}</dd></div>
      <div><dt>{fr ? "Vérification humaine" : "Human review"}</dt><dd>{outcome.held ? fr ? "Toujours retenu hors du jumelage" : "Still held out of matching" : outcome.human_check ? fr ? "À effectuer" : "Still required" : request.human_reviewed ? fr ? "Enregistrée (simulation)" : "Recorded (simulated)" : fr ? "À vérifier à l'accueil" : "Reception must verify the details"}</dd></div>
    </dl>
    {outcome.services.some(s => s.status === "confirmed") && <p><strong>{fr ? "Accord simulé :" : "Simulated agreement:"}</strong> {outcome.services.filter(s => s.status === "confirmed").map(s => `${rows[s.service][fr ? "fr" : "en"]} · ${s.match?.first_name ?? (fr ? "prénom non fourni" : "first name not provided")}`).join("; ")}</p>}
    <h3>{fr ? "Vos propres détails (coordonnées masquées)" : "Your own details (contact information removed)"}</h3>
    <p className="handoff-original" dir="auto">{request.redacted_text}</p>
    {!offer && <p className="notice">{fr ? "Prochaine étape : présentez cette remise à l'équipe d'accueil, qui vérifie vos besoins et l'admissibilité au programme avant toute émission de laissez-passer." : "Next: show this handoff to reception. Staff verify your needs and program eligibility before issuing any pass."}</p>}
    <p className="demo-label">{fr ? "Fin de ce parcours simulé : la remise est préremplie, mais aucune inscription à un service réel, aucun laissez-passer financé ni aucune réservation n'a été créé. Le financement gouvernemental est une décision séparée." : "This walkthrough ends with a prefilled handoff. It has not registered you for a real service, issued a funded pass or made a booking. Government funding is a separate decision."}</p>
    <div className="button-row"><GoabButton type="secondary" onClick={() => window.print()}>{fr ? "Imprimer la remise" : "Print this handoff"}</GoabButton><a href="/your-pass">{fr ? "Retour au suivi de cette demande" : "Return to this request's status"}</a></div>
  </section>;
}

/** /your-pass: the simulated pass preview for the request confirmed in this browser tab. */
export function YourPass({ lang }: { lang: Locale }) {
  const fr = lang === "fr";
  const [chat] = useState(loadChat);
  const [outcome, setOutcome] = useState(chat?.outcome);
  const [gone, setGone] = useState(false);
  const offer = outcome?.direction === "offer";
  const handoff = new URLSearchParams(location.search).get("stage") === "handoff";
  const update = (next: Outcome) => { setOutcome(next); if (chat) saveChat({ ...chat, outcome: next }); };
  const paused = useOutcomeUpdates({
    recordId: chat?.record?.id, token: chat?.token ?? "", enabled: !!chat?.confirmed && !gone,
    onOutcome: update,
    onGone: () => { setGone(true); clearChat(); },
  });
  return <main id="main" className="public-main conversation-main">
    <h1>{offer ? fr ? "Le suivi de votre offre" : "Your offer status" : fr ? "Le suivi de votre demande" : "Your request status"}</h1>
    <p className="conversation-intro">{offer ? fr ? "L'offre fictive confirmée dans cet onglet. Aucun service réel n'a été promis." : "The fictional offer you confirmed in this tab. No real service has been promised." : fr ? "La demande fictive confirmée dans cet onglet. Aucun laissez-passer financé n'a été créé." : "The fictional request you confirmed in this tab. No funded pass has been issued."}</p>
    {gone ? <p className="error-box" role="alert">{fr ? "La démo a été réinitialisée : votre demande précédente n'est plus conservée." : "The demo was reset, so your earlier request is no longer stored."} <a href="/">{fr ? "Recommencer" : "Start again"}</a></p>
      : !outcome ? <p>{fr ? "Aucune demande confirmée dans cet onglet." : "There is no confirmed request in this tab yet."} <a href="/">{fr ? "Commencer une conversation" : "Start a conversation"}</a></p>
      : <><OutcomeRefreshStatus paused={paused} lang={lang} />{handoff ? <ReceptionHandoff outcome={outcome} lang={lang} /> : <>
        {outcome.services.filter(s => s.match).map(s => <MatchProgress key={s.match?.id ?? s.service} service={s} outcome={outcome} token={chat?.token ?? ""} lang={lang} onOutcome={update} />)}
        <PassPreview outcome={outcome} lang={lang} />
        {!outcome.services.some(s => s.match && s.status !== "suggested") && (!outcome.request?.human_reviewed || outcome.services.some(s => s.status === "suggested")) && <NextSteps outcome={outcome} lang={lang} />}
        {(outcome.request?.human_reviewed || !outcome.human_check) && !outcome.services.some(s => s.match) && <a className="primary-link" href="/your-pass?stage=handoff">{fr ? "Voir la remise de cette demande" : "View this request's handoff"}</a>}
      </>}<p><a href="/">{fr ? "Retour à la conversation" : "Back to the conversation"}</a></p></>}
    <p className="muted">{fr ? "Vous avez reçu une lettre d'aide du gouvernement ? Ouvrez son lien pour retrouver le laissez-passer de votre ménage." : "Received a government support letter? Open its link to use your household's own pass."}</p>
  </main>;
}
