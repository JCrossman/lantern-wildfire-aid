import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { GoabAppHeader, GoabBadge, GoabButton, GoabFormItem, GoabInput, GoabModal, GoabWorkspaceLayout } from "@abgov/react-components";
import "@abgov/web-components";
import "@abgov/web-components/index.css";
import jsQR from "jsqr";
import type { Allowance, Household, Identity, PassRecord, Role, Service } from "../types";
import "./style.css";
// Apple's official badge artwork, unmodified. See wallet-badges/NOTICE.md.
import appleBadgeEn from "./wallet-badges/US-UK_Add_to_Apple_Wallet_RGB_101421.svg";
import appleBadgeFr from "./wallet-badges/CAFR_Add_to_Apple_Wallet_RGB_102921.svg";

type Language = "en" | "fr";
const LanguageContext = createContext<Language>("en");
const useWords = () => { const lang = useContext(LanguageContext); return useCallback((en: string, fr: string) => lang === "fr" ? fr : en, [lang]); };
class ApiError extends Error {
  constructor(message: string, public status: number, public body: Record<string, unknown> = {}) { super(message); }
  get code() { return typeof this.body.status === "string" ? this.body.status : undefined; }
}
async function api<T>(path: string, data?: unknown): Promise<T> {
  const response = await fetch(path, data === undefined ? { credentials: "same-origin" } : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new ApiError(result.error ?? "We could not finish that request. Please try again.", response.status, result);
  return result;
}
const money = (cents: number, lang: Language) => new Intl.NumberFormat(lang === "fr" ? "fr-CA" : "en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
const errorText = (error: unknown) => error instanceof Error ? error.message : "We could not finish that request.";
function Notice({ type, heading, children }: { type: "information" | "important" | "success" | "emergency"; heading: string; children: React.ReactNode }) {
  return <aside className={`text-notice text-notice-${type}`} aria-label={heading}><p className="text-notice-title"><strong>{heading}</strong></p><div>{children}</div></aside>;
}
function ErrorNotice({ message }: { message: string }) {
  return message ? <div role="alert" className="notice"><Notice type="emergency" heading="Please check">{message}</Notice></div> : null;
}
function PinField({ value, onChange, label, help }: { value: string; onChange: (pin: string) => void; label?: string; help?: string }) {
  const t = useWords();
  const name = label ?? t("4-digit PIN", "NIP à 4 chiffres");
  return <GoabFormItem label={name} helpText={help ?? t("Keep your PIN private. Three wrong tries pause access for 10 minutes.", "Gardez votre NIP privé. Après trois erreurs, attendez 10 minutes.")}>
    <GoabInput type="password" name="pin" value={value} maxLength={4} autoComplete="off" ariaLabel={name} onChange={d => onChange(d.value.replace(/\D/g, "").slice(0, 4))} />
  </GoabFormItem>;
}
function SignIn() {
  const t = useWords();
  const [identities, setIdentities] = useState<Identity[]>([]);
  const [identityId, setIdentityId] = useState("");
  const [pin, setPin] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ identities: Identity[] }>("/api/auth/identities").then(data => { setIdentities(data.identities); setIdentityId(data.identities[0]?.identity_id ?? ""); }).catch(e => setError(errorText(e)));
  }, []);
  async function signIn() {
    setBusy(true); setError("");
    try {
      const result = await api<{ redirect: string }>("/api/auth/demo", { identity_id: identityId });
      const returnTo = new URLSearchParams(location.search).get("return_to");
      location.assign(returnTo?.startsWith("/oidc/authorize?") ? returnTo : result.redirect);
    } catch (e) { setError(errorText(e)); setBusy(false); }
  }
  async function guest() {
    setBusy(true); setError("");
    try {
      const result = await api<{ household_id: string }>("/api/pass", { tier: "guest", first_name: name, pin });
      setPin(""); location.assign(`/pass/${encodeURIComponent(result.household_id)}`);
    } catch (e) { setError(errorText(e)); setBusy(false); }
  }
  return <main id="main" className="public-page signin">
    <h1>{t("Your household support. One pass.", "L'aide de votre ménage. Un laissez-passer.")}</h1>
    <p className="lead">{t("The program selects support for your household. Carry it in one pass for food, lodging, transport and other services. Each provider sees only what it needs.", "Le programme sélectionne l'aide pour votre ménage. Un seul laissez-passer pour les repas, l'hébergement, le transport et d'autres services. Chaque fournisseur voit seulement ce qui lui est nécessaire.")}</p>
    <p>{t("This companion prototype uses its own fictional households. Demo passes from the dispatch portal are separate and are not loaded here, and no notifications are sent. Service scans record events, not continuous location tracking.", "Ce prototype utilise ses propres ménages fictifs. Les laissez-passer de démonstration du portail de répartition sont distincts et ne sont pas chargés ici; aucun message n'est envoyé. Les scans enregistrent des événements, pas un suivi continu.")}</p>
    <section className="signin-panel">
      <h2>Alberta.ca Account (simulated, not connected)</h2>
      <p>{t("Use a fictional identity to try the demo. Do not enter a real account or personal information.", "Choisissez une identité fictive. Ne saisissez aucun vrai compte ni renseignement personnel.")}</p>
      <ErrorNotice message={error} />
      <label htmlFor="identity">{t("Demo identity", "Identité de démonstration")}</label>
      <select id="identity" value={identityId} onChange={e => setIdentityId(e.target.value)}>
        {identities.map(i => <option key={i.identity_id} value={i.identity_id}>{i.display_name}</option>)}
      </select>
      <GoabButton disabled={busy || !identityId} onClick={signIn}>{busy ? t("Opening your pass...", "Ouverture...") : t("Sign in to your pass", "Ouvrir votre laissez-passer")}</GoabButton>
    </section>
    <section className="guest-section">
      <h2>{t("No account? You can still get help.", "Sans compte? Vous pouvez recevoir de l'aide.")}</h2>
      <p>{t("A guest pass gets you started with food and information. Reception can help you add other support. A pass is never required to ask for help.", "Un laissez-passer invité donne accès aux repas et aux renseignements. L'accueil peut ajouter d'autres aides. Il n'est jamais obligatoire pour demander de l'aide.")}</p>
      <details><summary>{t("Create a guest pass", "Créer un laissez-passer invité")}</summary>
        <div className="form-stack">
          <GoabFormItem label={t("First name (fictional)", "Prénom fictif")}><GoabInput name="first_name" value={name} maxLength={60} ariaLabel={t("First name (fictional)", "Prénom fictif")} onChange={d => setName(d.value)} /></GoabFormItem>
          <PinField value={pin} onChange={setPin} />
          <GoabButton disabled={busy || !name.trim() || pin.length !== 4} onClick={guest}>{t("Create guest pass", "Créer le laissez-passer")}</GoabButton>
        </div>
      </details>
    </section>
    <p>{t("Helping at a reception centre?", "Vous travaillez dans un centre d'accueil?")} <a href="/desk">{t("Open the staff desk", "Ouvrir le poste du personnel")}</a></p>
  </main>;
}
interface PassData {
  household: Household;
  pass: PassRecord | null;
  qr_svg: string | null;
  lodging: { status: string; host_first_name?: string; source: string };
  ledger: { allowances: Allowance[]; source: string; refreshed_at: string | null };
  read_only: boolean;
}
const support: Record<Service, { en: string; fr: string; place: string; placeFr: string; step: string; stepFr: string }> = {
  lodging: { en: "A place to stay", fr: "Un endroit où dormir", place: "Reception centre · lodging desk", placeFr: "Centre d'accueil · hébergement", step: "Ask reception to confirm your room and travel details.", stepFr: "Demandez à l'accueil de confirmer votre chambre et le trajet." },
  groceries: { en: "Groceries", fr: "Épicerie", place: "Northfield Market · fictional demo store", placeFr: "Northfield Market · magasin fictif", step: "Show your pass at checkout. Enter your PIN to use your allowance.", stepFr: "Présentez votre laissez-passer à la caisse. Entrez votre NIP." },
  food: { en: "Meals and food", fr: "Repas", place: "Reception centre · community kitchen", placeFr: "Centre d'accueil · cuisine communautaire", step: "Show your pass to the food desk. Tell them about dietary needs.", stepFr: "Présentez votre laissez-passer. Mentionnez vos besoins alimentaires." },
  funding: { en: "Funding support", fr: "Aide financière", place: "Reception centre · funding desk (simulated)", placeFr: "Centre d'accueil · aide financière (simulation)", step: "A worker can check the support you can receive. Amounts are illustrative.", stepFr: "Une personne peut vérifier l'aide disponible. Les montants sont fictifs." },
  pharmacy: { en: "Prescription support", fr: "Aide pour les médicaments", place: "Riverbend Pharmacy · fictional demo pharmacy", placeFr: "Riverbend Pharmacy · pharmacie fictive", step: "Speak with a pharmacist. Your shared list is patient-reported and unverified, not medical advice.", stepFr: "Parlez à un pharmacien. Votre liste est déclarée par vous, non vérifiée, et n'est pas un conseil médical." },
  pets: { en: "Help for your pet", fr: "Aide pour votre animal", place: "Reception centre · pet support desk", placeFr: "Centre d'accueil · aide aux animaux", step: "Ask for a pet-friendly place or short-term pet care.", stepFr: "Demandez un logement acceptant les animaux ou une garde temporaire." },
  transport: { en: "A ride when you need it", fr: "Transport", place: "Reception centre · transport desk", placeFr: "Centre d'accueil · transport", step: "Ask a worker to confirm an accessible ride before you leave.", stepFr: "Faites confirmer un trajet accessible avant de partir." },
  safe_checkin: { en: "Let someone know you are safe", fr: "Rassurer vos proches", place: "Reception centre · safe check-in desk", placeFr: "Centre d'accueil · nouvelles aux proches", step: "Only share with the people you choose. No exact address is shared.", stepFr: "Choisissez qui reçoit vos nouvelles. Votre adresse exacte reste privée." },
  info: { en: "Talk to someone", fr: "Parler à quelqu'un", place: "211 Alberta · Health Link 811", placeFr: "211 Alberta · Health Link 811", step: "Call 211 for community services or 811 for health guidance. For an emergency, call 911.", stepFr: "Appelez le 211 pour les services communautaires ou le 811 pour la santé. En urgence, composez le 911." },
};
function Status({ value }: { value: string }) {
  const t = useWords();
  const labels: Record<string, string> = { ready: t("Ready", "Prêt"), in_progress: t("In progress", "En cours"), done: t("Recorded", "Enregistré"), not_eligible: t("Not allocated", "Non attribué"), confirmed: t("Confirmed", "Confirmé") };
  return <GoabBadge type={value === "done" || value === "confirmed" ? "success" : value === "not_eligible" ? "light" : "information"} content={labels[value] ?? value.replaceAll("_", " ")} />;
}
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function AppleWalletBadge() {
  const lang = useContext(LanguageContext);
  return <img className="apple-wallet-badge" src={lang === "fr" ? appleBadgeFr : appleBadgeEn} alt={lang === "fr" ? "Ajouter à l'app Portefeuille d'Apple" : "Add to Apple Wallet"} />;
}
type HandoffStatus = "waiting" | "opened" | "downloaded" | "expired" | "replaced" | "cancelled";
const autoRenewals = 4;
/** Shows a one-phone code on a computer so the holder can add the pass by scanning the screen with their iPhone. */
function WalletHandoff({ householdId, onClose }: { householdId: string; onClose: () => void }) {
  const t = useWords();
  const [transfer, setTransfer] = useState<{ qr_svg: string; handle: string } | null>(null);
  const [status, setStatus] = useState<HandoffStatus>("waiting");
  const [failed, setFailed] = useState(false);
  const renewals = useRef(0);
  const handle = useRef("");
  const statusRef = useRef<HandoffStatus>("waiting");
  const creating = useRef(false);
  const polling = useRef(false);
  const update = (next: HandoffStatus) => { statusRef.current = next; setStatus(next); };
  const create = useCallback(async () => {
    if (creating.current) return;
    creating.current = true; setFailed(false);
    try {
      const next = await api<{ qr_svg: string; handle: string }>("/api/wallet/install-transfers", { household_id: householdId });
      handle.current = next.handle; setTransfer(next); update("waiting");
    } catch {
      handle.current = ""; setTransfer(null); setFailed(true);
    } finally { creating.current = false; }
  }, [householdId]);
  useEffect(() => { void create(); }, [create]);
  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (polling.current || creating.current || !handle.current || ["downloaded", "replaced", "cancelled"].includes(statusRef.current)) return;
      polling.current = true;
      const polled = handle.current;
      try {
        let next: HandoffStatus;
        try { next = (await api<{ status: HandoffStatus }>(`/api/wallet/install-transfers/${encodeURIComponent(polled)}`)).status; }
        catch (e) { if (!(e instanceof ApiError && e.status === 404)) return; next = "expired"; }
        // Ignore an answer about a code that a newer one has replaced on this screen.
        if (creating.current || handle.current !== polled) return;
        if (next === "expired" && statusRef.current === "waiting" && renewals.current < autoRenewals) { renewals.current++; await create(); return; }
        update(next);
      } finally { polling.current = false; }
    }, 2000);
    return () => clearInterval(timer);
  }, [create]);
  function close() {
    if (handle.current && statusRef.current === "waiting") void api(`/api/wallet/install-transfers/${encodeURIComponent(handle.current)}/cancel`, {}).catch(() => undefined);
    onClose();
  }
  const showCode = transfer && status === "waiting";
  return <GoabModal open heading={t("Add to Apple Wallet on your iPhone", "Ajouter à l'app Portefeuille de votre iPhone")} maxWidth="760px" onClose={close} actions={<GoabButton type={status === "downloaded" ? "primary" : "secondary"} onClick={close}>{status === "downloaded" ? t("Done", "Terminé") : t("Close", "Fermer")}</GoabButton>}>
    <div className="handoff">
      {showCode && <div className="handoff-main">
        <div className="handoff-code">
          <img width="260" height="260" src={`data:image/svg+xml,${encodeURIComponent(transfer.qr_svg)}`} alt={t("Code to add your pass to Apple Wallet. Scan it with your iPhone Camera.", "Code pour ajouter votre laissez-passer à l'app Portefeuille. Scannez-le avec l'appareil photo de votre iPhone.")} />
        </div>
        <div><ol className="handoff-steps">
          <li>{t("Open the Camera on your iPhone.", "Ouvrez l'appareil photo de votre iPhone.")}</li>
          <li>{t("Point it at this code.", "Pointez-le vers ce code.")}</li>
          <li>{t("Tap the Lantern Pass link that appears.", "Touchez le lien Lantern Pass qui apparaît.")}</li>
          <li>{t("Tap Add. Your pass is in Wallet.", "Touchez Ajouter. Votre laissez-passer est dans l'app Portefeuille.")}</li>
        </ol>
        <p className="small">{t("This code works once, on one iPhone, and refreshes by itself. Keep it private. It is not for checkout.", "Ce code fonctionne une fois, sur un seul iPhone, et se renouvelle seul. Gardez-le privé. Il ne sert pas à la caisse.")}</p></div>
      </div>}
      <p className="handoff-status" role="status">{
        failed ? "" :
        !transfer ? t("Making your code...", "Création de votre code...") :
        status === "waiting" ? t("Waiting for your iPhone. You do not need to sign in or enter your PIN on your phone.", "En attente de votre iPhone. Pas besoin de vous connecter ni d'entrer votre NIP sur le téléphone.") :
        status === "opened" ? t("Opened on your iPhone. Apple Wallet is getting your pass.", "Ouvert sur votre iPhone. L'app Portefeuille reçoit votre laissez-passer.") :
        status === "downloaded" ? t("Sent to your iPhone. Tap Add on your phone to finish.", "Envoyé à votre iPhone. Touchez Ajouter sur le téléphone pour terminer.") :
        status === "replaced" ? t("A newer code is open in another window. Use that one, or show a new code here.", "Un code plus récent est ouvert dans une autre fenêtre. Utilisez-le ou affichez un nouveau code ici.") :
        t("This code expired.", "Ce code a expiré.")
      }</p>
      <ErrorNotice message={failed ? t("We could not show a code. Sign in again or try again shortly. Your pass is unchanged.", "Impossible d'afficher un code. Reconnectez-vous ou réessayez. Votre laissez-passer reste inchangé.") : ""} />
      {(failed || ["expired", "replaced", "cancelled"].includes(status)) && <GoabButton type="secondary" onClick={() => { renewals.current = 0; void create(); }}>{t("Show a new code", "Afficher un nouveau code")}</GoabButton>}
      {status === "opened" || status === "downloaded" ? <p className="small">{t("Not you? Close your pass below and ask reception for a new one.", "Ce n'est pas vous? Fermez votre laissez-passer ci-dessous et demandez-en un nouveau à l'accueil.")}</p> : null}
      <p className="small">{t("Using a Mac with Wallet?", "Sur un Mac avec Portefeuille?")} <a href={`/api/wallet/apple/${encodeURIComponent(householdId)}.pkpass`}>{t("Download the pass file", "Télécharger le fichier du laissez-passer")}</a></p>
    </div>
  </GoabModal>;
}
function AppleWalletAction({ householdId, readOnly }: { householdId: string; readOnly: boolean }) {
  const t = useWords();
  const [open, setOpen] = useState(false);
  const direct = `/api/wallet/apple/${encodeURIComponent(householdId)}.pkpass`;
  if (isIos() || readOnly) return <a className="apple-wallet-action" href={direct}><AppleWalletBadge /></a>;
  return <>
    <button type="button" className="apple-wallet-action" aria-haspopup="dialog" onClick={() => setOpen(true)}><AppleWalletBadge /></button>
    <p className="small handoff-hint">{t("On a computer? Select the Apple Wallet button, then scan the code with your iPhone Camera.", "Sur un ordinateur? Sélectionnez le bouton Portefeuille, puis scannez le code avec l'appareil photo de votre iPhone.")}</p>
    {open && <WalletHandoff householdId={householdId} onClose={() => setOpen(false)} />}
  </>;
}
function WalletInstall() {
  const t = useWords();
  const token = useRef(location.hash.slice(1));
  const [state, setState] = useState<"start" | "opening" | "ready" | "expired" | "used" | "error">("opening");
  const open = useCallback(async () => {
    setState("opening");
    try {
      await api("/api/wallet/install/exchange", token.current ? { token: token.current } : {});
      setState("ready");
      location.assign("/api/wallet/install/apple.pkpass");
    } catch (error) {
      if (error instanceof ApiError && error.status === 410) setState(error.code === "used" ? "used" : "expired");
      else setState("error");
    }
  }, []);
  useEffect(() => {
    const expired = new URLSearchParams(location.search).has("expired");
    history.replaceState(null, "", "/wallet/install");
    if (expired) setState("expired");
    else if (isIos()) void open();
    else setState("start");
  }, [open]);
  return <main id="main" className="public-page signin">
    <h1>{t("Add your Lantern Pass", "Ajouter votre laissez-passer Lantern")}</h1>
    {state === "start" && <><Notice type="information" heading={t("Open this on your iPhone", "Ouvrez ceci sur votre iPhone")}>{t("This link adds the pass to Apple Wallet on an iPhone. It works once, on one device.", "Ce lien ajoute le laissez-passer à l'app Portefeuille d'un iPhone. Il fonctionne une fois, sur un seul appareil.")}</Notice><GoabButton type="secondary" onClick={() => void open()}>{t("Continue on this device", "Continuer sur cet appareil")}</GoabButton></>}
    {state === "opening" && <p role="status">{t("Opening Apple Wallet...", "Ouverture de l'app Portefeuille...")}</p>}
    {state === "ready" && <><p role="status">{t("Apple Wallet is opening. Tap Add to finish. If nothing opened, tap the button below.", "L'app Portefeuille s'ouvre. Touchez Ajouter pour terminer. Si rien ne s'ouvre, touchez le bouton ci-dessous.")}</p><a className="apple-wallet-action" href="/api/wallet/install/apple.pkpass"><AppleWalletBadge /></a></>}
    {state === "used" && <Notice type="important" heading={t("This code was already used", "Ce code a déjà été utilisé")}>{t("It was opened on another phone. On your computer, select the Apple Wallet button to show a new code. If that was not you, close your pass and ask reception for help.", "Il a été ouvert sur un autre téléphone. Sur votre ordinateur, sélectionnez le bouton Portefeuille pour afficher un nouveau code. Si ce n'était pas vous, fermez votre laissez-passer et demandez de l'aide à l'accueil.")}</Notice>}
    {state === "expired" && <Notice type="important" heading={t("Show a new code", "Afficher un nouveau code")}>{t("This code expired or the pass changed. On your computer, select the Apple Wallet button to show a new code. The desk and checkout QR cannot add Wallet.", "Ce code a expiré ou le laissez-passer a changé. Sur votre ordinateur, sélectionnez le bouton Portefeuille pour afficher un nouveau code. Le QR de caisse ne peut pas ajouter le laissez-passer.")}</Notice>}
    {state === "error" && <><Notice type="important" heading={t("Wallet could not open", "Impossible d'ouvrir Portefeuille")}>{t("Try again while the code is valid, or use your web pass. No funds were changed.", "Réessayez pendant que le code est valide ou utilisez votre laissez-passer Web. Aucun fonds n'a changé.")}</Notice><GoabButton onClick={() => void open()}>{t("Try again", "Réessayer")}</GoabButton></>}
    <p className="wallet-web-fallback"><a href="/signin">{t("Use the web pass instead", "Utiliser le laissez-passer Web")}</a></p>
  </main>;
}
type UseCode = { code: string; value: string; handle: string; expires_at: string; lifetime_seconds: number; qr_svg: string };
/**
 * The holder's one-time code for desks and checkout. Each code works once and lasts three minutes; the next one
 * appears by itself after a use or expiry. The durable pass, PIN and balances never change when a code ends.
 */
function LiveCodePanel({ householdId, passId, shortCode }: { householdId: string; passId: string; shortCode: string }) {
  const t = useWords(); const lang = useContext(LanguageContext);
  const [current, setCurrent] = useState<(UseCode & { until: number }) | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "replaced" | "offline" | "error">("loading");
  const [problem, setProblem] = useState("");
  const [announce, setAnnounce] = useState("");
  const [now, setNow] = useState(Date.now());
  const issuing = useRef(false);
  const next = useCallback(async (why = "") => {
    if (issuing.current) return;
    issuing.current = true;
    try {
      const issued = await api<UseCode>(`/api/pass/${encodeURIComponent(householdId)}/use-code`, {});
      // Count down from the lifetime, not the server clock, so a wrong phone clock cannot hide a valid code.
      setCurrent({ ...issued, until: Date.now() + issued.lifetime_seconds * 1000 });
      setNow(Date.now()); setState("ready"); setAnnounce(why);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { location.assign("/signin"); return; }
      setCurrent(null);
      if (e instanceof ApiError && e.status < 500) { setProblem(e.message); setState("error"); } else setState("offline");
    } finally { issuing.current = false; }
  }, [householdId]);
  useEffect(() => { void next(); }, [next, passId]);
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const online = () => void next();
    window.addEventListener("online", online);
    return () => { clearInterval(tick); window.removeEventListener("online", online); };
  }, [next]);
  useEffect(() => {
    if (!current || state !== "ready") return;
    let stopped = false;
    const check = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        const seen = await api<{ status: string; used_where?: string }>(`/api/pass/${encodeURIComponent(householdId)}/use-code/${encodeURIComponent(current.handle)}`);
        if (stopped) return;
        if (seen.status === "used") {
          const role = seen.used_where?.replace(/ desk$/, "") as Role | undefined;
          const place = role && roleLabels[role] ? roleLabels[role][lang === "fr" ? 1 : 0] : t("checkout or a service", "la caisse ou un service");
          void next(`${t("Code used at", "Code utilisé :")} ${place}. ${t("Your next code is ready.", "Votre prochain code est prêt.")}`);
        }
        else if (seen.status === "expired") void next(t("Your code expired. A new code is ready.", "Votre code a expiré. Un nouveau code est prêt."));
        else if (seen.status === "replaced") setState("replaced");
      } catch (e) {
        if (stopped) return;
        // Codes are kept in memory only, so after a service restart the holder simply gets the next one.
        if (e instanceof ApiError && e.status === 404) void next();
        else if (!(e instanceof ApiError) || e.status >= 500) setState("offline");
      }
    };
    const poll = window.setInterval(check, 3000);
    document.addEventListener("visibilitychange", check);
    return () => { stopped = true; clearInterval(poll); document.removeEventListener("visibilitychange", check); };
  }, [current, state, next, householdId, t, lang]);
  const left = current ? Math.max(0, Math.ceil((current.until - now) / 1000)) : 0;
  const showing = state === "ready" && current && left > 0;
  return <div className="live-code">
    <p><strong>{t("One-time code for desks and checkout", "Code à usage unique pour les comptoirs et la caisse")}</strong></p>
    <p className="sr-only" role="status" aria-live="polite">{announce}</p>
    {showing && <>
      <img width="240" height="240" src={`data:image/svg+xml,${encodeURIComponent(current.qr_svg)}`} alt={t(`One-time QR code. Code ${current.code}. It contains no personal details.`, `Code QR à usage unique. Code ${current.code}. Il ne contient aucun renseignement personnel.`)} />
      <p className="short-code live-code-value">{current.code}</p>
      <p className="small">{t("Works once. Expires in", "Fonctionne une fois. Expire dans")} <span className="countdown">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span>. {t("A new code appears after each use.", "Un nouveau code apparaît après chaque utilisation.")}</p>
    </>}
    {state === "loading" && <p role="status">{t("Getting your code...", "Obtention de votre code...")}</p>}
    {state === "ready" && !showing && <p role="status">{t("This code expired.", "Ce code a expiré.")}</p>}
    {state === "replaced" && <p role="status">{t("A newer code is open on another screen. This one no longer works.", "Un code plus récent est ouvert sur un autre écran. Celui-ci ne fonctionne plus.")}</p>}
    {state === "error" && <p role="alert">{problem}</p>}
    {state === "offline" && <div role="alert" className="offline-note"><p><strong>{t("No connection. Your code cannot refresh.", "Aucune connexion. Votre code ne peut pas s'actualiser.")}</strong></p><p className="small">{t(`At a desk, give your pass number ${shortCode}. You will be asked to enter your PIN. No funds can be used without a connection. Staff can still help you.`, `Au comptoir, donnez votre numéro ${shortCode}. On vous demandera votre NIP. Aucun fonds ne peut être utilisé sans connexion. Le personnel peut quand même vous aider.`)}</p></div>}
    {state !== "loading" && (!showing || left < 30) && <GoabButton type="secondary" size="compact" onClick={() => void next(t("A new code is ready.", "Un nouveau code est prêt."))}>{t("Show a new code", "Afficher un nouveau code")}</GoabButton>}
  </div>;
}
function YourPass({ householdId }: { householdId: string }) {
  const t = useWords(); const lang = useContext(LanguageContext);
  const [data, setData] = useState<PassData | null>(null);
  const [error, setError] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [wallet, setWallet] = useState({ apple: false, google: false });
  const [walletError, setWalletError] = useState(false);
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const next = await api<PassData>(`/api/pass/${encodeURIComponent(householdId)}`);
      setData(next); setError("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) location.assign("/signin");
      setError(errorText(e));
    } finally { inFlight.current = false; }
  }, [householdId]);
  useEffect(() => {
    void refresh();
    const poll = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 3000);
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", visible);
    api<{ apple: boolean; google: boolean }>("/api/wallet/availability").then(available => {
      setWallet({ apple: available.apple === true, google: available.google === true });
      setWalletError(false);
    }).catch(() => {
      setWallet({ apple: false, google: false });
      setWalletError(true);
    });
    return () => { clearInterval(poll); document.removeEventListener("visibilitychange", visible); };
  }, [refresh]);
  async function issue() {
    if (!data) return;
    setBusy(true); setError("");
    try {
      await api("/api/pass", { household_id: householdId, tier: data.household.pass_tier === "guest" ? "guest" : "signed_in", pin });
      setPin(""); await refresh();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function revoke() {
    if (!data?.pass) return;
    setBusy(true);
    try { await api(`/api/pass/${data.pass.id}/revoke`, {}); setClosing(false); await refresh(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  if (!data) return <main id="main" className="public-page"><h1>{t("Your pass", "Votre laissez-passer")}</h1><ErrorNotice message={error} /><p role="status">{t("Opening your support...", "Ouverture de votre aide...")}</p><a href="/signin">{t("Back to sign-in", "Retour à la connexion")}</a></main>;
  const h = data.household;
  const usableAllowances = data.ledger.allowances.filter(a => a.status === "active" && Date.parse(a.valid_from) <= Date.now() && Date.parse(a.valid_to) > Date.now());
  const grocery = usableAllowances.filter(a => a.category === "groceries").reduce((sum, a) => sum + a.remaining_cents, 0);
  const hasLedger = data.ledger.source === "live" || data.ledger.source === "stale";
  const categoryNames = { groceries: t("Groceries", "Épicerie"), pharmacy: t("Pharmacy", "Pharmacie"), fuel: t("Fuel", "Carburant") };
  return <main id="main" className="public-page pass-page">
    <div className="page-title"><div><h1>{t("Your pass", "Votre laissez-passer")}, {h.first_name}</h1><p className="lead">{t("Your support. In one place.", "Votre aide. Au même endroit.")}</p></div><GoabBadge type="information" content={h.pass_tier === "desk_verified" ? t("Desk verified", "Vérifié à l'accueil") : h.pass_tier === "guest" ? t("Guest pass", "Laissez-passer invité") : t("Signed in (simulated)", "Connecté (simulation)")} /></div>
    <ErrorNotice message={error} />
    {data.read_only && <Notice type="information" heading={t("Read-only pass", "Lecture seule")}>{t("You opened this pass with its PIN. Sign in or ask reception to make changes.", "Vous avez ouvert ce laissez-passer avec son NIP. Connectez-vous pour le modifier.")}</Notice>}
    {!data.pass ? <section className="issue-panel">
      <h2>{t("Choose your PIN to get your pass", "Choisissez votre NIP")}</h2>
      <p>{t("You will use this PIN when spending your allowance. Do not share it with a cashier or write it on your pass.", "Ce NIP sert à utiliser votre allocation. Ne le communiquez pas à la caisse et ne l'écrivez pas sur le laissez-passer.")}</p>
      <PinField value={pin} onChange={setPin} />
      {!data.read_only && <GoabButton disabled={pin.length !== 4 || busy} onClick={issue}>{t("Create my pass", "Créer mon laissez-passer")}</GoabButton>}
    </section> : <section className="pass-strip" aria-label={t("Your scannable pass", "Votre laissez-passer à scanner")}>
      <div className="qr-panel">
        <div className="no-print"><LiveCodePanel key={data.pass.id} householdId={householdId} passId={data.pass.id} shortCode={data.pass.short_code} /></div>
        <div className="print-only">
          <p><strong>{t("Printed pass", "Laissez-passer imprimé")}</strong></p>
          {data.qr_svg && <img width="240" height="240" src={`data:image/svg+xml,${encodeURIComponent(data.qr_svg)}`} alt={t("Printed Lantern Pass QR code. Staff will ask for your PIN.", "Code QR du laissez-passer imprimé. On vous demandera votre NIP.")} />}
          <p className="short-code">{data.pass.short_code}</p>
          <p className="small">{t("Staff will ask you to enter your PIN with this pass.", "On vous demandera d'entrer votre NIP avec ce laissez-passer.")}</p>
        </div>
        {wallet.apple && <p className="small no-print">{t("To put your pass on your iPhone, use the Apple Wallet button.", "Pour mettre votre laissez-passer sur votre iPhone, utilisez le bouton Portefeuille.")}</p>}
      </div>
      <div className="pass-actions">
        <h2>{t("Show this at the desk or checkout", "Présentez ceci au comptoir ou à la caisse")}</h2>
        <p>{t("Each helper sees only what they need. You can see every check in your activity below.", "Chaque personne voit seulement les renseignements nécessaires. Consultez les accès dans votre activité ci-dessous.")}</p>
        <div className="button-stack">
          {wallet.apple && <AppleWalletAction householdId={householdId} readOnly={!!data.read_only} />}
          {wallet.google && <a className="wallet-link" href={`/api/wallet/google/${encodeURIComponent(householdId)}?redirect=1`}>Add to Google Wallet</a>}
          <GoabButton type="tertiary" onClick={() => window.print()}>{t("Print my pass", "Imprimer mon laissez-passer")}</GoabButton>
        </div>
        {!wallet.apple && !wallet.google && <p className="small" role="status">{walletError ? t("Wallet status is unavailable. Use your web pass or printed pass, or reload this page to try again.", "Le statut Wallet est indisponible. Utilisez votre laissez-passer Web ou imprimé, ou rechargez la page.") : t("Wallet setup is in progress. Your web pass and printed pass work now.", "La configuration Wallet est en cours. Les versions Web et imprimée fonctionnent.")}</p>}
        {(wallet.apple || wallet.google) && <p className="small">{t("A Wallet or printed pass cannot change its code by itself. With those, staff will ask you to enter your PIN.", "Un laissez-passer Wallet ou imprimé ne peut pas changer de code tout seul. Avec ceux-ci, on vous demandera d'entrer votre NIP.")}</p>}
        <details className="no-print"><summary>{t("No camera or no connection?", "Pas de caméra ou pas de connexion?")}</summary><p>{t("Read the one-time code aloud, or give your pass number:", "Lisez le code à usage unique à voix haute, ou donnez votre numéro de laissez-passer :")}</p><p className="short-code">{data.pass.short_code}</p><p>{t("With your pass number, staff will turn the screen to you so you can enter your PIN. Never tell your PIN to anyone. Funds can only be used when the checkout is online.", "Avec votre numéro, le personnel tournera l'écran vers vous pour que vous entriez votre NIP. Ne dites jamais votre NIP. Les fonds ne peuvent être utilisés que si la caisse est en ligne.")}</p><p><a href={`/p/${encodeURIComponent(data.pass.short_code)}`}>{t("Open printed-pass PIN page", "Ouvrir la page du NIP")}</a></p></details>
      </div>
    </section>}
    <section className="funds-panel no-print" aria-labelledby="funds-title">
      <h2 id="funds-title">{t("Your available funds", "Vos fonds disponibles")}</h2>
      <p>{t("Illustrative allowances from the simulated government ledger. No real money.", "Allocations fictives du registre gouvernemental simulé. Aucun argent réel.")}</p>
      {hasLedger ? <><dl className="funds-list">{(["groceries", "pharmacy", "fuel"] as const).map(category => <div key={category}><dt>{categoryNames[category]}</dt><dd data-testid={`balance-${category}`}>{money(usableAllowances.filter(a => a.category === category).reduce((sum, a) => sum + a.remaining_cents, 0), lang)}</dd></div>)}<div className="funds-total"><dt>{t("Total available", "Total disponible")}</dt><dd data-testid="balance-total">{money(usableAllowances.reduce((sum, a) => sum + a.remaining_cents, 0), lang)}</dd></div></dl><p className="small" role="status">{data.ledger.source === "stale" || error ? t("Updates paused. Last known balance, not confirmed current.", "Mises à jour interrompues. Dernier solde connu, non confirmé.") : t("Updates automatically after funding or a purchase.", "Mise à jour automatique après un ajout ou un achat.")} {data.ledger.refreshed_at && <>{t("Last refreshed", "Actualisé à")} <time dateTime={data.ledger.refreshed_at}>{new Date(data.ledger.refreshed_at).toLocaleTimeString(lang === "fr" ? "fr-CA" : "en-CA", { hour: "numeric", minute: "2-digit", second: "2-digit" })}</time>.</>}</p></> : <p role="status"><strong>{t("Live funds are not available yet.", "Les fonds en direct ne sont pas encore disponibles.")}</strong> {t("We will show the ledger balance here when the service connects. The examples below are not confirmed funds.", "Le solde apparaîtra lorsque le registre sera connecté. Les exemples ci-dessous ne sont pas des fonds confirmés.")}</p>}
    </section>
    <section className="allocations no-print" aria-labelledby="support-title">
      <h2 id="support-title">{t("What is ready for you", "L'aide disponible")}</h2>
      {data.ledger.source !== "live" && <Notice type="important" heading={t("Live balance is unavailable", "Solde en direct indisponible")}>{data.ledger.source === "stale" ? t("The last known balance may have changed. The cashier checks the ledger before any simulated purchase.", "Le dernier solde connu peut avoir changé. La caisse vérifie le registre avant tout achat simulé.") : t("The amounts below are demo examples, not a spendable balance. The cashier checks the ledger before any simulated purchase.", "Les montants ci-dessous sont des exemples, pas un solde utilisable. La caisse vérifie le registre avant tout achat simulé.")}</Notice>}
      {h.entitlements.map(entitlement => {
        const item = support[entitlement.service];
        if (!item) return null;
        const isGroceries = entitlement.service === "groceries";
        return <article className={`support-row ${isGroceries ? "grocery-row" : ""}`} key={entitlement.service}>
          <div className="support-main"><h3>{lang === "fr" ? item.fr : item.en}</h3><p className="where">{lang === "fr" ? item.placeFr : item.place}</p><p>{lang === "fr" ? item.stepFr : item.step}</p>
            {entitlement.service === "lodging" && <p><strong>{data.lodging.host_first_name ? `${t("Host", "Hôte")}: ${data.lodging.host_first_name}` : t("A reception worker can confirm your match.", "L'accueil peut confirmer votre jumelage.")}</strong>{data.lodging.source !== "live" ? t(" Live lodging status is unavailable.", " Le statut en direct est indisponible.") : ""}</p>}
            {entitlement.service === "safe_checkin" && <p>{h.safe_checkin.consented ? `${t("Shared only with", "Partagé seulement avec")}: ${h.safe_checkin.audience.join(", ")}` : t("Not shared. Ask the desk if you want to send an update.", "Non partagé. Demandez au personnel d'envoyer des nouvelles.")}</p>}
          </div>
          <div className="support-status">{isGroceries ? <><strong className="amount">{money(grocery, lang)}</strong><span>{data.ledger.source === "live" ? t("remaining · simulated", "restant · simulation") : data.ledger.source === "stale" ? t("last known · updates paused", "dernier solde · mise à jour interrompue") : t("illustrative example", "exemple fictif")}</span></> : <Status value={entitlement.service === "lodging" ? data.lodging.status : entitlement.status} />}</div>
        </article>;
      })}
      <GoabButton type="tertiary" onClick={() => void refresh()}>{t("Refresh support and balance", "Actualiser l'aide et le solde")}</GoabButton>
    </section>
    <section className="activity no-print"><h2>{t("Your activity", "Votre activité")}</h2><p>{t("A clear record of who checked your pass and what changed.", "Qui a consulté votre laissez-passer et ce qui a changé.")}</p>
      {!h.activity_log.length ? <p>{t("No checks yet. Your activity will appear here.", "Aucune consultation. Votre activité s'affichera ici.")}</p> : <ol>{h.activity_log.slice().reverse().slice(0, 30).map((event, i) => <li key={`${event.at}-${i}`}><p>{event.what}</p><time dateTime={event.at}>{new Date(event.at).toLocaleString(lang === "fr" ? "fr-CA" : "en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time></li>)}</ol>}
    </section>
    {data.pass && !data.read_only && <section className="manage-pass no-print"><h2>{t("Lost or shared your pass?", "Laissez-passer perdu ou partagé?")}</h2><p>{t("Close it so it cannot be used. You can then create a new code.", "Fermez-le pour empêcher son utilisation. Vous pourrez créer un nouveau code.")}</p>
      {!closing ? <GoabButton type="tertiary" variant="destructive" onClick={() => setClosing(true)}>{t("Close this pass", "Fermer ce laissez-passer")}</GoabButton> : <div><p><strong>{t("This also stops the code in your Wallet. Close it now?", "Le code Wallet sera aussi désactivé. Le fermer maintenant?")}</strong></p><div className="actions"><GoabButton variant="destructive" disabled={busy} onClick={revoke}>{t("Yes, close my pass", "Oui, fermer")}</GoabButton><GoabButton type="secondary" onClick={() => setClosing(false)}>{t("Keep my pass", "Garder mon laissez-passer")}</GoabButton></div></div>}
    </section>}
    <div className="print-only"><p>{t("Keep this paper with you. Keep your 4-digit PIN separate. Ask reception for help if you forget it. Someone who finds this paper cannot use your funds without your PIN.", "Gardez ce document avec vous et votre NIP séparément. L'accueil peut vous aider. Sans votre NIP, personne ne peut utiliser vos fonds avec ce document.")}</p><p>{t("Scan at a Lantern desk, or enter the short code at", "Scannez au comptoir Lantern, ou entrez le code court à")} {location.origin}/p/{data.pass?.short_code}</p></div>
  </main>;
}
function Printed({ code }: { code: string }) {
  const t = useWords();
  const [pin, setPin] = useState(""); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  async function unlock() {
    setBusy(true); setError("");
    try { const result = await api<{ redirect: string }>("/api/printed/unlock", { code, pin }); setPin(""); location.assign(result.redirect); }
    catch (e) { setError(errorText(e)); setBusy(false); }
  }
  return <main id="main" className="public-page signin"><h1>{t("Open your printed pass", "Ouvrir votre laissez-passer imprimé")}</h1><p className="lead">{t("Your details stay private until you enter your PIN.", "Vos renseignements restent privés jusqu'à l'entrée de votre NIP.")}</p><ErrorNotice message={error} /><div className="form-stack"><PinField value={pin} onChange={setPin} /><GoabButton disabled={busy || pin.length !== 4} onClick={unlock}>{t("View my support", "Voir mon aide")}</GoabButton></div><p>{t("Forgot your PIN? Ask reception for help. You do not need a pass to ask for support.", "NIP oublié? Demandez de l'aide à l'accueil. Un laissez-passer n'est pas obligatoire.")}</p></main>;
}
function Scanner({ onCode }: { onCode: (code: string) => void }) {
  const t = useWords();
  const [running, setRunning] = useState(false); const [error, setError] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    if (!running) return;
    const current = ++generation.current;
    let timer = 0;
    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot open the camera. Use the code below.");
        const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 720 } }, audio: false });
        if (generation.current !== current) { media.getTracks().forEach(track => track.stop()); return; }
        stream.current = media;
        if (!video.current) return;
        video.current.srcObject = media;
        await video.current.play();
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d", { willReadFrequently: true });
        const scan = () => {
          const frame = video.current;
          if (generation.current !== current || !frame || !context) return;
          if (frame.readyState >= 2 && frame.videoWidth) {
            canvas.width = frame.videoWidth; canvas.height = frame.videoHeight;
            context.drawImage(frame, 0, 0);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
            const result = jsQR(pixels.data, canvas.width, canvas.height, { inversionAttempts: "dontInvert" });
            if (result && /^L[PT]1\./.test(result.data)) { onCode(result.data); setRunning(false); return; }
          }
          timer = window.setTimeout(scan, 180);
        };
        scan();
      } catch (e) { setError(`${t("Camera unavailable. Enter the code below.", "Caméra indisponible. Entrez le code ci-dessous.")} ${errorText(e)}`); setRunning(false); }
    }
    void start();
    return () => { generation.current++; clearTimeout(timer); stream.current?.getTracks().forEach(track => track.stop()); stream.current = null; };
  }, [running, onCode, t]);
  return <div className="scanner"><GoabButton type="secondary" onClick={() => { setError(""); setRunning(!running); }}>{running ? t("Stop camera", "Arrêter la caméra") : t("Scan with camera", "Scanner avec la caméra")}</GoabButton>{running && <video ref={video} autoPlay muted playsInline aria-label={t("Pass scanner camera", "Caméra de lecture du laissez-passer")} />}<p className="small">{t("The camera reads the QR on this device. No photo or video is saved or uploaded.", "Le QR est lu sur cet appareil. Aucune photo ni vidéo n'est conservée ou envoyée.")}</p>{error && <p role="alert">{error}</p>}</div>;
}
const roleLabels: Record<Role, [string, string]> = { reception: ["Reception and lodging", "Accueil et hébergement"], food: ["Food desk", "Comptoir repas"], funding: ["Funding desk", "Aide financière"], pharmacy: ["Pharmacy", "Pharmacie"], tracing: ["Safe check-in", "Nouvelles aux proches"] };
const claimItems: Record<Role, Service> = { reception: "lodging", food: "food", funding: "funding", pharmacy: "pharmacy", tracing: "safe_checkin" };
function ReadableView({ value, field = "" }: { value: unknown; field?: string }) {
  const t = useWords();
  const names: Record<string, [string, string]> = { size: ["People in household", "Personnes du ménage"], accessibility: ["Accessibility needs", "Besoins d'accessibilité"], lodging: ["Lodging", "Hébergement"], status: ["Status", "Statut"], host_first_name: ["Host first name", "Prénom de l'hôte"], source: ["Information source", "Source"], meals: ["Meals", "Repas"], claimed_count: ["Claims recorded", "Demandes enregistrées"], dietary_notes: ["Dietary notes", "Besoins alimentaires"], identity_verified: ["Identity verified (simulated)", "Identité vérifiée (simulation)"], eligibility_verified: ["Eligibility verified (simulated)", "Admissibilité vérifiée (simulation)"], allowances_issued: ["Allowance marked issued", "Allocation marquée comme accordée"], medication_list: ["Shared medications (patient-reported, unverified)", "Médicaments partagés (non vérifiés)"], verified_evacuee: ["Evacuee verified (simulated)", "Évacuation vérifiée (simulation)"], name: ["Name", "Nom"], verified: ["Clinically verified", "Vérification clinique"], safe_checkin: ["Safe check-in", "Nouvelles aux proches"], consented: ["Holder agreed to share", "Accord de la personne"], audience: ["Share only with", "Partager seulement avec"], region: ["Region (not an address)", "Région (pas une adresse)"] };
  if (Array.isArray(value)) return value.length ? <ul>{value.map((item, i) => <li key={i}><ReadableView value={item} field={field} /></li>)}</ul> : <span>{t("None shared", "Aucun renseignement partagé")}</span>;
  if (value !== null && typeof value === "object") return <dl className="scoped-fields">{Object.entries(value).filter(([key]) => !["simulated", "medical_advice"].includes(key)).map(([key, v]) => <div key={key}><dt>{names[key] ? t(...names[key]) : key.replaceAll("_", " ")}</dt><dd><ReadableView value={v} field={key} /></dd></div>)}</dl>;
  if (typeof value === "boolean") return <span>{value ? t("Yes", "Oui") : t("No", "Non")}</span>;
  if (field === "status") return <Status value={String(value)} />;
  return <span>{value === null ? t("Not shared", "Non partagé") : String(value).replaceAll("_", " ")}</span>;
}
function Desk() {
  const t = useWords(); const lang = useContext(LanguageContext);
  const [role, setRole] = useState<Role>("reception");
  const [signedIn, setSignedIn] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [code, setCode] = useState(""); const [view, setView] = useState<Record<string, unknown> | null>(null);
  const [check, setCheck] = useState<{ id: string; credential: string } | null>(null);
  const [needPin, setNeedPin] = useState(false); const [holderPin, setHolderPin] = useState(""); const [pinError, setPinError] = useState("");
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const reset = useCallback(() => { setView(null); setCheck(null); setNeedPin(false); setHolderPin(""); setPinError(""); }, []);
  const acceptCode = useCallback((value: string) => { setCode(value); reset(); }, [reset]);
  async function login() {
    setBusy(true); setError(""); reset();
    try { await api("/api/desk/login", { role, passcode }); setSignedIn(true); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  async function verify(pin?: string) {
    setBusy(true); setError(""); setNotice(""); setPinError(""); setView(null); setCheck(null);
    try {
      const { check_id, check_expires_at: _ends, credential, ...result } = await api<Record<string, unknown>>("/api/desk/verify", { code: code.trim(), role, ...(pin ? { pin } : {}) });
      setView(result); setCheck({ id: String(check_id), credential: String(credential) }); setNeedPin(false); setHolderPin("");
    } catch (e) {
      if (!(e instanceof ApiError)) { setError(errorText(e)); return; }
      if (e.status === 428) { setNeedPin(true); return; }
      if (e.status === 401 || e.status === 429) {
        setHolderPin("");
        setPinError(e.status === 429 ? t("The PIN is paused for 10 minutes after 3 tries. Reception can help the holder another way.", "Le NIP est bloqué 10 minutes après 3 essais. L'accueil peut aider la personne autrement.") : `${t("That PIN did not match.", "Ce NIP ne correspond pas.")} ${t("Tries left:", "Essais restants :")} ${String(e.body.attempts_remaining ?? "")}`);
        return;
      }
      setNeedPin(false);
      const codeStatus = e.body.code_status;
      setError(codeStatus === "used" ? t("This one-time code was already used. Ask the holder to show the next code on their phone.", "Ce code à usage unique a déjà servi. Demandez à la personne d'afficher le prochain code sur son téléphone.")
        : codeStatus === "expired" ? t("This one-time code expired. Ask the holder to show the next code on their phone.", "Ce code à usage unique a expiré. Demandez à la personne d'afficher le prochain code sur son téléphone.")
        : codeStatus === "changed" ? t("This pass was replaced or closed. Ask reception for help.", "Ce laissez-passer a été remplacé ou fermé. Demandez de l'aide à l'accueil.")
        : errorText(e));
    } finally { setBusy(false); }
  }
  async function act(path: string, body: Record<string, unknown>, done: string, clear: boolean) {
    if (!check) return;
    setBusy(true); setError("");
    try { await api(path, { check_id: check.id, role, ...body }); setNotice(done); if (clear) reset(); }
    catch (e) { setError(errorText(e)); if (e instanceof ApiError && (e.status === 409 || e.status === 410)) reset(); }
    finally { setBusy(false); }
  }
  const claim = () => act("/api/desk/claim", { item: claimItems[role] }, t("Support recorded. The holder can see this in their activity.", "Aide enregistrée. La personne peut la voir dans son activité."), true);
  const upgrade = () => act("/api/desk/upgrade", {}, t("Pass verified. The same pass number and PIN still work. This does not issue money.", "Laissez-passer vérifié. Le numéro et le NIP restent valides. Aucun fonds n'est ajouté."), false);
  return <GoabWorkspaceLayout pageHeader={<div className="desk-heading"><h1>{t("Staff desk", "Poste du personnel")}</h1><p>{t("A small view. Only what this desk needs.", "Seulement les renseignements nécessaires à ce poste.")}</p></div>} sideMenu={<nav className="desk-nav" aria-label={t("Desk navigation", "Navigation du poste")}><strong>Lantern Pass</strong><a href="/signin">{t("Resident sign-in", "Connexion résident")}</a><a href="/desk" aria-current="page">{t("Scan a pass", "Scanner un laissez-passer")}</a><p>{t("All roles are simulated. Do not use real personal information.", "Tous les rôles sont simulés. N'utilisez aucune donnée personnelle réelle.")}</p></nav>}>
    <div id="main" className="desk-content">
      <section className="desk-role"><h2>{t("Your desk role (simulated)", "Votre rôle (simulation)")}</h2><label htmlFor="role">{t("Choose a role", "Choisir un rôle")}</label><select id="role" value={role} onChange={e => { setRole(e.target.value as Role); setSignedIn(false); reset(); setNotice(""); }}>{Object.entries(roleLabels).map(([key, labels]) => <option key={key} value={key}>{labels[lang === "fr" ? 1 : 0]}</option>)}</select><GoabFormItem label={t("Desk passcode", "Code d'accès du poste")}><GoabInput type="password" name="desk-passcode" value={passcode} width="100%" maxLength={128} autoComplete="current-password" ariaLabel={t("Desk passcode", "Code d'accès du poste")} onChange={d => setPasscode(d.value)} onKeyPress={d => { if (d.key === "Enter" && d.value && !busy) void login(); }} /></GoabFormItem><GoabButton disabled={busy || !passcode} onClick={login}>{signedIn ? t("Signed in", "Connecté") : t("Use this role", "Utiliser ce rôle")}</GoabButton></section>
      <ErrorNotice message={error} />
      {notice && <div role="status"><Notice type="success" heading={t("Recorded", "Enregistré")}>{notice}</Notice></div>}
      {signedIn && <section className="scan-area"><h2>{t("Scan or enter a pass code", "Scanner ou entrer un code")}</h2><Scanner onCode={acceptCode} /><GoabFormItem label={t("Pass code", "Code du laissez-passer")} helpText={t("Enter the one-time code from the holder's phone (XXXXX-XXXXX) or a printed pass number (XXXX-XXXX).", "Entrez le code à usage unique du téléphone (XXXXX-XXXXX) ou le numéro d'un laissez-passer imprimé (XXXX-XXXX).")}><GoabInput name="code" value={code} width="100%" maxLength={128} ariaLabel={t("Pass code", "Code du laissez-passer")} onChange={d => acceptCode(d.value)} /></GoabFormItem><GoabButton disabled={busy || !code.trim() || needPin} onClick={() => void verify()}>{busy && !needPin ? t("Checking...", "Vérification...") : t("Check pass", "Vérifier le laissez-passer")}</GoabButton></section>}
      {needPin && <section className="holder-pin" aria-labelledby="holder-pin-title">
        <h2 id="holder-pin-title">{t("Holder enters their PIN", "La personne entre son NIP")}</h2>
        <p>{t("This is a printed, Wallet or reused pass number, so the holder must confirm it is theirs. Turn the screen to the holder. Staff should not see, say or type the PIN.", "Il s'agit d'un numéro imprimé, Wallet ou déjà utilisé : la personne doit confirmer qu'il lui appartient. Tournez l'écran vers elle. Le personnel ne doit ni voir, ni dire, ni taper le NIP.")}</p>
        <ErrorNotice message={pinError} />
        <form className="form-stack" onSubmit={e => { e.preventDefault(); if (holderPin.length === 4 && !busy) void verify(holderPin); }}>
          <PinField value={holderPin} onChange={setHolderPin} label={t("Holder's 4-digit PIN", "NIP à 4 chiffres de la personne")} help={t("Three wrong tries pause this pass for 10 minutes. If the holder forgot their PIN, reception can help another way.", "Après trois erreurs, le laissez-passer est bloqué 10 minutes. Si la personne a oublié son NIP, l'accueil peut l'aider autrement.")} />
          <div className="actions"><GoabButton disabled={busy || holderPin.length !== 4} onClick={() => void verify(holderPin)}>{busy ? t("Checking...", "Vérification...") : t("Confirm PIN", "Confirmer le NIP")}</GoabButton><GoabButton type="tertiary" onClick={reset}>{t("Cancel", "Annuler")}</GoabButton></div>
        </form>
      </section>}
      {view && <section className="desk-result" aria-live="polite"><h2>{roleLabels[role][lang === "fr" ? 1 : 0]}</h2><p>{t("This check is now visible to the holder. No other desk's information is shown.", "La personne peut voir cette consultation. Aucun renseignement d'un autre poste n'est affiché.")}</p><p className="small">{check?.credential === "one_time" ? t("Checked with a one-time code from the holder's phone. That code cannot be used again.", "Vérifié avec un code à usage unique du téléphone. Ce code ne peut plus servir.") : t("Checked with the pass number and the holder's PIN.", "Vérifié avec le numéro du laissez-passer et le NIP de la personne.")}</p><ReadableView value={view} />{role === "pharmacy" && <Notice type="important" heading={t("A pharmacist must review this", "Un pharmacien doit vérifier")}>{t("Patient-reported and unverified. This pass does not give medical advice or authorize treatment.", "Déclaré par la personne et non vérifié. Ce laissez-passer ne donne pas de conseil médical et n'autorise aucun traitement.")}</Notice>}<GoabButton disabled={busy} onClick={claim}>{role === "pharmacy" ? t("Record pharmacist review", "Enregistrer la vérification") : t("Record support provided", "Enregistrer l'aide fournie")}</GoabButton></section>}
      {view && role === "reception" && <section className="reception-verify"><h3>{t("Verify this pass at reception", "Vérifier le laissez-passer à l'accueil")}</h3><p>{t("After your simulated identity check, mark the pass as desk-verified. This does not decide eligibility or add funds.", "Après la vérification simulée, marquez le laissez-passer comme vérifié. Cela ne décide pas l'admissibilité et n'ajoute aucun fonds.")}</p><GoabButton type="secondary" disabled={busy} onClick={upgrade}>{t("Mark pass verified (simulated)", "Marquer comme vérifié (simulation)")}</GoabButton></section>}
    </div>
  </GoabWorkspaceLayout>;
}
function App() {
  const [lang, setLang] = useState<Language>(() => localStorage.getItem("lantern-language") === "fr" ? "fr" : "en");
  const path = location.pathname;
  useEffect(() => { document.documentElement.lang = lang; localStorage.setItem("lantern-language", lang); }, [lang]);
  const desk = path === "/desk" || path === "/scan";
  let page: React.ReactNode = <SignIn />;
  if (path.startsWith("/pass/")) page = <YourPass householdId={decodeURIComponent(path.slice(6))} />;
  if (path.startsWith("/p/")) page = <Printed code={decodeURIComponent(path.slice(3))} />;
  if (path === "/wallet/install") page = <WalletInstall />;
  if (desk) page = <Desk />;
  return <LanguageContext.Provider value={lang}>
    <a className="skip-link" href="#main">{lang === "fr" ? "Aller au contenu" : "Skip to content"}</a>
    <div className="prototype-banner">Prototype for a hackathon. Simulated data. Not a Government of Alberta service.</div>
    <div className="no-print"><div className="alpha-strip"><GoabBadge type="important" content="Alpha" /><span>{lang === "fr" ? "Prototype indépendant pour un hackathon" : "Independent hackathon prototype"}</span></div><GoabAppHeader heading="Lantern Pass" secondaryText={lang === "fr" ? "Aide en cas d'évacuation · prototype" : "Wildfire assistance · prototype"} url={location.origin} maxContentWidth="1200px" utilities={<button className="language-switch" lang={lang === "en" ? "fr" : "en"} onClick={() => setLang(lang === "en" ? "fr" : "en")}>{lang === "en" ? "Français" : "English"}</button>} /></div>
    {page}
    <footer className="page-footer no-print"><p>{lang === "fr" ? "Aucun argent réel. Aucun paiement réel. Aucune approbation gouvernementale ou commerciale." : "No real money. No real payments. No government or merchant endorsement."}</p><p className="small">{lang === "fr" ? "Apple et iPhone sont des marques de commerce d'Apple Inc., déposées aux États-Unis et dans d'autres pays." : "Apple and iPhone are trademarks of Apple Inc., registered in the U.S. and other countries."}</p><a href="/signin">{lang === "fr" ? "Connexion" : "Sign in"}</a><button onClick={() => { api("/api/auth/logout", {}).then(() => location.assign("/signin")).catch(e => window.alert(errorText(e))); }}>{lang === "fr" ? "Déconnexion" : "Sign out"}</button></footer>
  </LanguageContext.Provider>;
}
createRoot(document.getElementById("root")!).render(<App />);
