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
// Google's official badge artwork, unmodified. See wallet-badges/NOTICE.md.
import googleBadgeEn from "./wallet-badges/enCA_add_to_google_wallet_add-wallet-badge.svg";
import googleBadgeFr from "./wallet-badges/frCA_add_to_google_wallet_add-wallet-badge.svg";

type Language = "en" | "fr";
const LanguageContext = createContext<Language>("en");
const useWords = () => { const lang = useContext(LanguageContext); return useCallback((en: string, fr: string) => lang === "fr" ? fr : en, [lang]); };
class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}
async function api<T>(path: string, data?: unknown): Promise<T> {
  const response = await fetch(path, data === undefined ? { credentials: "same-origin" } : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new ApiError(result.error ?? "We could not finish that request. Please try again.", response.status, typeof result.status === "string" ? result.status : undefined);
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
function PinField({ value, onChange }: { value: string; onChange: (pin: string) => void }) {
  const t = useWords();
  return <GoabFormItem label={t("4-digit PIN", "NIP à 4 chiffres")} helpText={t("Keep your PIN private. Three wrong tries pause access for 10 minutes.", "Gardez votre NIP privé. Après trois erreurs, attendez 10 minutes.")}>
    <GoabInput type="password" name="pin" value={value} maxLength={4} autoComplete="off" ariaLabel={t("4-digit PIN", "NIP à 4 chiffres")} onChange={d => onChange(d.value.replace(/\D/g, "").slice(0, 4))} />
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
    <p>{t("A household selected in the dispatch portal opens its pass from the link in its household letter. Delivery is simulated and no messages are sent. You can also try a fictional identity below. Service scans record events, not continuous location tracking.", "Un ménage sélectionné dans le portail de répartition ouvre son laissez-passer avec le lien de sa lettre. L'envoi est simulé et aucun message n'est envoyé. Vous pouvez aussi essayer une identité fictive ci-dessous. Les scans enregistrent des événements, pas un suivi continu.")}</p>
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
/** Where a dispatched household spends each funded allowance: fictional Lantern Pay partners, never a desk claim. */
const funded: Partial<Record<Service, { place: string; placeFr: string; step: string; stepFr: string }>> = {
  lodging: { place: "Pine Lodge · fictional partner hotel", placeFr: "Pine Lodge · hôtel partenaire fictif", step: "Show your pass at the front desk. Enter your PIN to pay for your room from this allowance.", stepFr: "Présentez votre laissez-passer à la réception. Entrez votre NIP pour payer la chambre avec cette allocation." },
  groceries: { place: "Northfield Market · fictional partner store", placeFr: "Northfield Market · magasin partenaire fictif", step: "Show your pass at checkout. Enter your PIN to use this allowance.", stepFr: "Présentez votre laissez-passer à la caisse. Entrez votre NIP pour utiliser cette allocation." },
  transport: { place: "Ridewell · fictional partner transport", placeFr: "Ridewell · transport partenaire fictif", step: "Show your pass when you book a ride. Enter your PIN to pay from this allowance.", stepFr: "Présentez votre laissez-passer pour réserver un trajet. Entrez votre NIP pour payer avec cette allocation." },
  pharmacy: { place: "Riverbend Pharmacy · fictional partner pharmacy", placeFr: "Riverbend Pharmacy · pharmacie partenaire fictive", step: "Show your pass at the counter and enter your PIN. Your pass shares no medical details.", stepFr: "Présentez votre laissez-passer au comptoir et entrez votre NIP. Il ne partage aucun renseignement médical." },
  pets: { place: "Pine Pet Centre · fictional partner", placeFr: "Pine Pet Centre · partenaire fictif", step: "Show your pass for pet boarding or supplies. Enter your PIN to use this allowance.", stepFr: "Présentez votre laissez-passer pour la garde ou les fournitures. Entrez votre NIP pour utiliser cette allocation." },
};
const categoryOrder = ["lodging", "groceries", "transport", "pharmacy", "pets", "fuel"] as const;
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
const isAndroid = () => /Android/i.test(navigator.userAgent);
type WalletPlatform = "apple" | "google";
function GoogleWalletBadge() {
  const lang = useContext(LanguageContext);
  return <img className="google-wallet-badge" src={lang === "fr" ? googleBadgeFr : googleBadgeEn} alt={lang === "fr" ? "Ajouter à Google Wallet" : "Add to Google Wallet"} />;
}
/** Every Wallet that is on is offered on every device: the pass may be going to a different phone than the one in hand. */
function visibleWallets(wallet: { apple: boolean; google: boolean }) {
  return { apple: wallet.apple, google: wallet.google };
}
type HandoffStatus = "waiting" | "opened" | "downloaded" | "expired" | "replaced" | "cancelled";
const autoRenewals = 4;
/** Shows a one-phone code on a computer so the holder can add the pass by scanning the screen with their phone. */
function WalletHandoff({ householdId, platform, onClose }: { householdId: string; platform: WalletPlatform; onClose: () => void }) {
  const t = useWords();
  const google = platform === "google";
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
      const next = await api<{ qr_svg: string; handle: string }>("/api/wallet/install-transfers", { household_id: householdId, platform });
      handle.current = next.handle; setTransfer(next); update("waiting");
    } catch {
      handle.current = ""; setTransfer(null); setFailed(true);
    } finally { creating.current = false; }
  }, [householdId, platform]);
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
  return <GoabModal open heading={google ? t("Add to Google Wallet on your Android phone", "Ajouter à Google Wallet sur votre téléphone Android") : t("Add to Apple Wallet on your iPhone", "Ajouter à l'app Portefeuille de votre iPhone")} maxWidth="760px" onClose={close} actions={<GoabButton type={status === "downloaded" ? "primary" : "secondary"} onClick={close}>{status === "downloaded" ? t("Done", "Terminé") : t("Close", "Fermer")}</GoabButton>}>
    <div className="handoff">
      {showCode && <div className="handoff-main">
        <div className="handoff-code">
          <img width="260" height="260" src={`data:image/svg+xml,${encodeURIComponent(transfer.qr_svg)}`} alt={google ? t("Code to add your pass to Google Wallet. Scan it with your Android phone camera.", "Code pour ajouter votre laissez-passer à Google Wallet. Scannez-le avec l'appareil photo de votre téléphone Android.") : t("Code to add your pass to Apple Wallet. Scan it with your iPhone Camera.", "Code pour ajouter votre laissez-passer à l'app Portefeuille. Scannez-le avec l'appareil photo de votre iPhone.")} />
        </div>
        <div><ol className="handoff-steps">
          <li>{google ? t("Open the camera on your Android phone.", "Ouvrez l'appareil photo de votre téléphone Android.") : t("Open the Camera on your iPhone.", "Ouvrez l'appareil photo de votre iPhone.")}</li>
          <li>{t("Point it at this code.", "Pointez-le vers ce code.")}</li>
          <li>{t("Tap the Lantern Pass link that appears.", "Touchez le lien Lantern Pass qui apparaît.")}</li>
          <li>{google ? t("Confirm on your phone. Your pass is in Google Wallet.", "Confirmez sur votre téléphone. Votre laissez-passer est dans Google Wallet.") : t("Tap Add. Your pass is in Wallet.", "Touchez Ajouter. Votre laissez-passer est dans l'app Portefeuille.")}</li>
        </ol>
        <p className="small">{google ? t("This code works once, on one phone, and refreshes by itself. Keep it private. It is not for checkout.", "Ce code fonctionne une fois, sur un seul téléphone, et se renouvelle seul. Gardez-le privé. Il ne sert pas à la caisse.") : t("This code works once, on one iPhone, and refreshes by itself. Keep it private. It is not for checkout.", "Ce code fonctionne une fois, sur un seul iPhone, et se renouvelle seul. Gardez-le privé. Il ne sert pas à la caisse.")}</p></div>
      </div>}
      <p className="handoff-status" role="status">{
        failed ? "" :
        !transfer ? t("Making your code...", "Création de votre code...") :
        status === "waiting" ? (google ? t("Waiting for your Android phone. You do not need to sign in to Lantern or enter your PIN on your phone.", "En attente de votre téléphone Android. Pas besoin de vous connecter à Lantern ni d'entrer votre NIP sur le téléphone.") : t("Waiting for your iPhone. You do not need to sign in or enter your PIN on your phone.", "En attente de votre iPhone. Pas besoin de vous connecter ni d'entrer votre NIP sur le téléphone.")) :
        status === "opened" ? (google ? t("Opened on your Android phone. Google Wallet is getting your pass.", "Ouvert sur votre téléphone Android. Google Wallet reçoit votre laissez-passer.") : t("Opened on your iPhone. Apple Wallet is getting your pass.", "Ouvert sur votre iPhone. L'app Portefeuille reçoit votre laissez-passer.")) :
        status === "downloaded" ? (google ? t("Sent to your Android phone. Confirm on your phone to finish.", "Envoyé à votre téléphone Android. Confirmez sur le téléphone pour terminer.") : t("Sent to your iPhone. Tap Add on your phone to finish.", "Envoyé à votre iPhone. Touchez Ajouter sur le téléphone pour terminer.")) :
        status === "replaced" ? t("A newer code is open in another window. Use that one, or show a new code here.", "Un code plus récent est ouvert dans une autre fenêtre. Utilisez-le ou affichez un nouveau code ici.") :
        t("This code expired.", "Ce code a expiré.")
      }</p>
      <ErrorNotice message={failed ? t("We could not show a code. Sign in again or try again shortly. Your pass is unchanged.", "Impossible d'afficher un code. Reconnectez-vous ou réessayez. Votre laissez-passer reste inchangé.") : ""} />
      {(failed || ["expired", "replaced", "cancelled"].includes(status)) && <GoabButton type="secondary" onClick={() => { renewals.current = 0; void create(); }}>{t("Show a new code", "Afficher un nouveau code")}</GoabButton>}
      {status === "opened" || status === "downloaded" ? <p className="small">{t("Not you? Close your pass below and ask reception for a new one.", "Ce n'est pas vous? Fermez votre laissez-passer ci-dessous et demandez-en un nouveau à l'accueil.")}</p> : null}
      {google
        ? <p className="small">{t("Signed in to Google on this device?", "Connecté à Google sur cet appareil?")} <a href={`/api/wallet/google/${encodeURIComponent(householdId)}?redirect=1`} target="_blank" rel="noopener noreferrer">{t("Save to your Google Account (opens in a new tab)", "Enregistrer dans votre compte Google (nouvel onglet)")}</a></p>
        : <p className="small">{t("Using a Mac with Wallet?", "Sur un Mac avec Portefeuille?")} <a href={`/api/wallet/apple/${encodeURIComponent(householdId)}.pkpass`}>{t("Download the pass file", "Télécharger le fichier du laissez-passer")}</a></p>}
    </div>
  </GoabModal>;
}
/** Wallet badges. On its own kind of phone a badge adds the pass directly; anywhere else it shows a code to scan with that phone. */
function WalletActions({ householdId, readOnly, wallet }: { householdId: string; readOnly: boolean; wallet: { apple: boolean; google: boolean } }) {
  const t = useWords();
  const [open, setOpen] = useState<WalletPlatform | null>(null);
  const shown = visibleWallets(wallet);
  const appleDirect = isIos() || readOnly;
  const googleDirect = isAndroid() || readOnly;
  const scan = (shown.apple && !appleDirect) || (shown.google && !googleDirect);
  if (!shown.apple && !shown.google) return null;
  return <>
    <div className="wallet-badges">
      {shown.apple && (appleDirect
        ? <a className="apple-wallet-action" href={`/api/wallet/apple/${encodeURIComponent(householdId)}.pkpass`}><AppleWalletBadge /></a>
        : <button type="button" className="apple-wallet-action" aria-haspopup="dialog" onClick={() => setOpen("apple")}><AppleWalletBadge /></button>)}
      {shown.google && (googleDirect
        ? <a className="google-wallet-action" href={`/api/wallet/google/${encodeURIComponent(householdId)}?redirect=1`}><GoogleWalletBadge /></a>
        : <button type="button" className="google-wallet-action" aria-haspopup="dialog" onClick={() => setOpen("google")}><GoogleWalletBadge /></button>)}
    </div>
    {(scan || shown.google) && <p className="small handoff-hint">{scan && (
      shown.apple && !appleDirect && shown.google && !googleDirect ? t("Select Apple Wallet or Google Wallet, then scan the code with that phone's camera.", "Sélectionnez Portefeuille ou Google Wallet, puis scannez le code avec l'appareil photo de ce téléphone.") :
      shown.google && !googleDirect ? t("Adding it to an Android phone? Select Google Wallet, then scan the code with that phone's camera.", "Pour un téléphone Android? Sélectionnez Google Wallet, puis scannez le code avec l'appareil photo de ce téléphone.") :
      t("Adding it to an iPhone? Select Apple Wallet, then scan the code with the iPhone Camera.", "Pour un iPhone? Sélectionnez Portefeuille, puis scannez le code avec l'appareil photo de l'iPhone.")
    )}{scan && shown.google && " "}{shown.google && t("Google Wallet is in test mode for this prototype, so some Google accounts may not be able to save the pass. Your web pass and printed pass always work.", "Google Wallet est en mode test pour ce prototype : certains comptes Google pourraient ne pas enregistrer le laissez-passer. Vos versions Web et imprimée fonctionnent toujours.")}</p>}
    {open && <WalletHandoff key={open} householdId={householdId} platform={open} onClose={() => setOpen(null)} />}
  </>;
}
const installPath = (platform: WalletPlatform) => platform === "google" ? "/api/wallet/install/google" : "/api/wallet/install/apple.pkpass";
function WalletInstall() {
  const t = useWords();
  const token = useRef(location.hash.slice(1));
  // The query only names the Wallet for wording; the server decides which Wallet the code opens.
  const hint = useRef<WalletPlatform>(new URLSearchParams(location.search).get("wallet") === "google" ? "google" : "apple");
  const [platform, setPlatform] = useState<WalletPlatform>(hint.current);
  const [state, setState] = useState<"start" | "opening" | "ready" | "expired" | "used" | "error">("opening");
  const google = platform === "google";
  const open = useCallback(async () => {
    setState("opening");
    try {
      const claimed = await api<{ platform?: WalletPlatform }>("/api/wallet/install/exchange", token.current ? { token: token.current } : {});
      const next = claimed.platform === "google" ? "google" : "apple";
      setPlatform(next); setState("ready");
      location.assign(installPath(next));
    } catch (error) {
      if (error instanceof ApiError && error.status === 410) setState(error.code === "used" ? "used" : "expired");
      else setState("error");
    }
  }, []);
  useEffect(() => {
    const expired = new URLSearchParams(location.search).has("expired");
    history.replaceState(null, "", hint.current === "google" ? "/wallet/install?wallet=google" : "/wallet/install");
    if (expired) setState("expired");
    else if (hint.current === "google" ? isAndroid() : isIos()) void open();
    else setState("start");
  }, [open]);
  return <main id="main" className="public-page signin">
    <h1>{t("Add your Lantern Pass", "Ajouter votre laissez-passer Lantern")}</h1>
    {state === "start" && <><Notice type="information" heading={google ? t("Open this on your Android phone", "Ouvrez ceci sur votre téléphone Android") : t("Open this on your iPhone", "Ouvrez ceci sur votre iPhone")}>{google ? t("This link adds the pass to Google Wallet on an Android phone. It works once, on one device.", "Ce lien ajoute le laissez-passer à Google Wallet sur un téléphone Android. Il fonctionne une fois, sur un seul appareil.") : t("This link adds the pass to Apple Wallet on an iPhone. It works once, on one device.", "Ce lien ajoute le laissez-passer à l'app Portefeuille d'un iPhone. Il fonctionne une fois, sur un seul appareil.")}</Notice><GoabButton type="secondary" onClick={() => void open()}>{t("Continue on this device", "Continuer sur cet appareil")}</GoabButton></>}
    {state === "opening" && <p role="status">{google ? t("Opening Google Wallet...", "Ouverture de Google Wallet...") : t("Opening Apple Wallet...", "Ouverture de l'app Portefeuille...")}</p>}
    {state === "ready" && (google
      ? <><p role="status">{t("Google Wallet is opening. Confirm on your phone to finish. If nothing opened, tap the button below.", "Google Wallet s'ouvre. Confirmez sur le téléphone pour terminer. Si rien ne s'ouvre, touchez le bouton ci-dessous.")}</p><a className="google-wallet-action" href={installPath("google")}><GoogleWalletBadge /></a></>
      : <><p role="status">{t("Apple Wallet is opening. Tap Add to finish. If nothing opened, tap the button below.", "L'app Portefeuille s'ouvre. Touchez Ajouter pour terminer. Si rien ne s'ouvre, touchez le bouton ci-dessous.")}</p><a className="apple-wallet-action" href="/api/wallet/install/apple.pkpass"><AppleWalletBadge /></a></>)}
    {state === "used" && <Notice type="important" heading={t("This code was already used", "Ce code a déjà été utilisé")}>{google ? t("It was opened on another phone. On your computer, select the Google Wallet button to show a new code. If that was not you, close your pass and ask reception for help.", "Il a été ouvert sur un autre téléphone. Sur votre ordinateur, sélectionnez le bouton Google Wallet pour afficher un nouveau code. Si ce n'était pas vous, fermez votre laissez-passer et demandez de l'aide à l'accueil.") : t("It was opened on another phone. On your computer, select the Apple Wallet button to show a new code. If that was not you, close your pass and ask reception for help.", "Il a été ouvert sur un autre téléphone. Sur votre ordinateur, sélectionnez le bouton Portefeuille pour afficher un nouveau code. Si ce n'était pas vous, fermez votre laissez-passer et demandez de l'aide à l'accueil.")}</Notice>}
    {state === "expired" && <Notice type="important" heading={t("Show a new code", "Afficher un nouveau code")}>{google ? t("This code expired or the pass changed. On your computer, select the Google Wallet button to show a new code. The desk and checkout QR cannot add the pass to Google Wallet.", "Ce code a expiré ou le laissez-passer a changé. Sur votre ordinateur, sélectionnez le bouton Google Wallet pour afficher un nouveau code. Le QR de caisse ne peut pas ajouter le laissez-passer à Google Wallet.") : t("This code expired or the pass changed. On your computer, select the Apple Wallet button to show a new code. The desk and checkout QR cannot add Wallet.", "Ce code a expiré ou le laissez-passer a changé. Sur votre ordinateur, sélectionnez le bouton Portefeuille pour afficher un nouveau code. Le QR de caisse ne peut pas ajouter le laissez-passer.")}</Notice>}
    {state === "error" && <><Notice type="important" heading={google ? t("Google Wallet could not open", "Impossible d'ouvrir Google Wallet") : t("Wallet could not open", "Impossible d'ouvrir Portefeuille")}>{t("Try again while the code is valid, or use your web pass. No funds were changed.", "Réessayez pendant que le code est valide ou utilisez votre laissez-passer Web. Aucun fonds n'a changé.")}</Notice><GoabButton onClick={() => void open()}>{t("Try again", "Réessayer")}</GoabButton></>}
    <p className="wallet-web-fallback"><a href="/signin">{t("Use the web pass instead", "Utiliser le laissez-passer Web")}</a></p>
  </main>;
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
  const [openingLetter, setOpeningLetter] = useState(false);
  const [letterError, setLetterError] = useState("");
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
  async function continueWithPass() {
    setOpeningLetter(true); setLetterError("");
    try {
      const next = await api<{ url: string }>(`/api/pass/${encodeURIComponent(householdId)}/letter`);
      location.assign(next.url);
    } catch (e) { setLetterError(errorText(e)); setOpeningLetter(false); }
  }
  if (!data) return <main id="main" className="public-page"><h1>{t("Your pass", "Votre laissez-passer")}</h1><ErrorNotice message={error} /><p role="status">{t("Opening your support...", "Ouverture de votre aide...")}</p><a href="/signin">{t("Back to sign-in", "Retour à la connexion")}</a></main>;
  const h = data.household;
  const usableAllowances = data.ledger.allowances.filter(a => a.status === "active" && Date.parse(a.valid_from) <= Date.now() && Date.parse(a.valid_to) > Date.now());
  const remaining = (category: string) => usableAllowances.filter(a => a.category === category).reduce((sum, a) => sum + a.remaining_cents, 0);
  const hasLedger = data.ledger.source === "live" || data.ledger.source === "stale";
  const dispatched = !!h.dispatch;
  const categoryNames: Record<string, string> = { lodging: t("Lodging", "Hébergement"), groceries: t("Groceries", "Épicerie"), transport: t("Transport", "Transport"), pharmacy: t("Pharmacy", "Pharmacie"), pets: t("Pet support", "Aide aux animaux"), fuel: t("Fuel", "Carburant") };
  // A dispatched household sees exactly the categories its program funded; older passes keep their familiar three.
  const shownCategories = categoryOrder.filter(category => dispatched
    ? data.ledger.allowances.some(a => a.category === category) || h.entitlements.some(e => e.service === category && funded[e.service])
    : ["groceries", "pharmacy", "fuel"].includes(category) || usableAllowances.some(a => a.category === category));
  const shown = visibleWallets(wallet);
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
        <p><strong>{t("Desk and checkout QR", "QR pour les comptoirs et la caisse")}</strong></p>
        {data.qr_svg && <img width="240" height="240" src={`data:image/svg+xml,${encodeURIComponent(data.qr_svg)}`} alt={t("Lantern Pass QR code. It contains only your private pass code.", "Code QR du laissez-passer. Il ne contient que votre code privé.")} />}
        <p className="short-code">{data.pass.short_code}</p>
        <p className="small">{t("For staff scanners at desks and checkout. No personal details are stored in it.", "Pour les lecteurs du personnel aux comptoirs et à la caisse. Il ne contient aucun renseignement personnel.")}</p>
        {shown.apple && shown.google ? <p className="small">{t("To put your pass on a phone, use Apple Wallet on an iPhone or Google Wallet on Android.", "Pour mettre votre laissez-passer sur un téléphone, utilisez Portefeuille sur iPhone ou Google Wallet sur Android.")}</p>
          : shown.google ? <p className="small">{t("To put your pass on an Android phone, use the Google Wallet button.", "Pour mettre votre laissez-passer sur un téléphone Android, utilisez le bouton Google Wallet.")}</p>
          : shown.apple && <p className="small">{t("To put your pass on an iPhone, use the Apple Wallet button.", "Pour mettre votre laissez-passer sur un iPhone, utilisez le bouton Portefeuille.")}</p>}
      </div>
      <div className="pass-actions">
        <h2>{t("Show this at the desk or checkout", "Présentez ceci au comptoir ou à la caisse")}</h2>
        <p>{t("Each helper sees only what they need. You can see every check in your activity below.", "Chaque personne voit seulement les renseignements nécessaires. Consultez les accès dans votre activité ci-dessous.")}</p>
        <div className="button-stack">
          <WalletActions householdId={householdId} readOnly={!!data.read_only} wallet={wallet} />
          <GoabButton type="tertiary" onClick={() => window.print()}>{t("Print my pass", "Imprimer mon laissez-passer")}</GoabButton>
        </div>
        {!wallet.apple && !wallet.google && <p className="small" role="status">{walletError ? t("Wallet status is unavailable. Use your web pass or printed pass, or reload this page to try again.", "Le statut Wallet est indisponible. Utilisez votre laissez-passer Web ou imprimé, ou rechargez la page.") : t("Wallet setup is in progress. Your web pass and printed pass work now.", "La configuration Wallet est en cours. Les versions Web et imprimée fonctionnent.")}</p>}
        <details className="no-print"><summary>{t("Use your code without a camera", "Utiliser le code sans caméra")}</summary><p>{t("Ask the desk to enter your short code, or copy the full code.", "Demandez au personnel d'entrer votre code court ou copiez le code complet.")}</p><code className="full-code">{data.pass.code}</code><p><a href={`/p/${encodeURIComponent(data.pass.short_code)}`}>{t("Open printed-pass PIN page", "Ouvrir la page du NIP")}</a></p></details>
      </div>
    </section>}
    {dispatched && data.pass && !data.read_only && <section className="no-print pass-continuation">
      <h2>{t("Next: use your support", "Ensuite : utilisez votre aide")}</h2>
      <p>{t("Ready to try a provider's role? Choose groceries, pharmacy or another funded service for this same household. The checkout choices open with your private letter and PIN; after the purchase, see the updated balance.", "Prêt à essayer le rôle d'un partenaire ? Choisissez l'épicerie, la pharmacie ou une autre aide financée pour ce même ménage. Les choix de caisse s'ouvrent avec votre lettre privée et votre NIP; après l'achat, consultez le solde actualisé.")}</p>
      <GoabButton disabled={openingLetter} onClick={() => void continueWithPass()}>{openingLetter ? t("Opening checkout choices...", "Ouverture des choix de caisse...") : t("Choose support for checkout", "Choisir l'aide pour la caisse")}</GoabButton>
      <ErrorNotice message={letterError} />
    </section>}
    <section className="funds-panel no-print" aria-labelledby="funds-title">
      <h2 id="funds-title">{t("Your available funds", "Vos fonds disponibles")}</h2>
      <p>{dispatched ? `${h.dispatch!.program_name}: ${t("allowances funded for your household in the Lantern Pay ledger. Synthetic program, no real money.", "allocations versées à votre ménage dans le registre Lantern Pay. Programme fictif, aucun argent réel.")}` : t("Illustrative allowances from the simulated government ledger. No real money.", "Allocations fictives du registre gouvernemental simulé. Aucun argent réel.")}</p>
      {hasLedger ? <><dl className="funds-list">{shownCategories.map(category => <div key={category}><dt>{categoryNames[category]}</dt><dd data-testid={`balance-${category}`}>{money(remaining(category), lang)}</dd></div>)}<div className="funds-total"><dt>{t("Total available", "Total disponible")}</dt><dd data-testid="balance-total">{money(usableAllowances.reduce((sum, a) => sum + a.remaining_cents, 0), lang)}</dd></div></dl><p className="small" role="status">{data.ledger.source === "stale" || error ? t("Updates paused. Last known balance, not confirmed current.", "Mises à jour interrompues. Dernier solde connu, non confirmé.") : t("Updates automatically after funding or a purchase.", "Mise à jour automatique après un ajout ou un achat.")} {data.ledger.refreshed_at && <>{t("Last refreshed", "Actualisé à")} <time dateTime={data.ledger.refreshed_at}>{new Date(data.ledger.refreshed_at).toLocaleTimeString(lang === "fr" ? "fr-CA" : "en-CA", { hour: "numeric", minute: "2-digit", second: "2-digit" })}</time>.</>}</p></> : dispatched ? <p role="status"><strong>{t("Your balance could not be loaded.", "Votre solde n'a pas pu être chargé.")}</strong> {t("Your allowances are safe in the ledger. Partners check it at checkout before any simulated payment.", "Vos allocations restent au registre. Les partenaires le vérifient à la caisse avant tout paiement simulé.")}</p> : <p role="status"><strong>{t("Live funds are not available yet.", "Les fonds en direct ne sont pas encore disponibles.")}</strong> {t("We will show the ledger balance here when the service connects. The examples below are not confirmed funds.", "Le solde apparaîtra lorsque le registre sera connecté. Les exemples ci-dessous ne sont pas des fonds confirmés.")}</p>}
    </section>
    <section className="allocations no-print" aria-labelledby="support-title">
      <h2 id="support-title">{t("What is ready for you", "L'aide disponible")}</h2>
      {data.ledger.source !== "live" && <Notice type="important" heading={t("Live balance is unavailable", "Solde en direct indisponible")}>{data.ledger.source === "stale" ? t("The last known balance may have changed. The cashier checks the ledger before any simulated purchase.", "Le dernier solde connu peut avoir changé. La caisse vérifie le registre avant tout achat simulé.") : dispatched ? t("Amounts are hidden until the ledger answers. The cashier checks it before any simulated purchase.", "Les montants sont masqués jusqu'à la réponse du registre. La caisse le vérifie avant tout achat simulé.") : t("The amounts below are demo examples, not a spendable balance. The cashier checks the ledger before any simulated purchase.", "Les montants ci-dessous sont des exemples, pas un solde utilisable. La caisse vérifie le registre avant tout achat simulé.")}</Notice>}
      {h.entitlements.map(entitlement => {
        const base = support[entitlement.service];
        if (!base) return null;
        const partner = dispatched ? funded[entitlement.service] : undefined;
        const item = partner ? { ...base, ...partner } : base;
        const showsBalance = entitlement.service === "groceries" || !!partner;
        return <article className={`support-row ${showsBalance ? "grocery-row" : ""}`} key={entitlement.service}>
          <div className="support-main"><h3>{lang === "fr" ? item.fr : item.en}</h3><p className="where">{lang === "fr" ? item.placeFr : item.place}</p><p>{lang === "fr" ? item.stepFr : item.step}</p>
            {entitlement.service === "lodging" && !partner && <p><strong>{data.lodging.host_first_name ? `${t("Host", "Hôte")}: ${data.lodging.host_first_name}` : t("A reception worker can confirm your match.", "L'accueil peut confirmer votre jumelage.")}</strong>{data.lodging.source !== "live" ? t(" Live lodging status is unavailable.", " Le statut en direct est indisponible.") : ""}</p>}
            {entitlement.service === "safe_checkin" && <p>{h.safe_checkin.consented ? `${t("Shared only with", "Partagé seulement avec")}: ${h.safe_checkin.audience.join(", ")}` : t("Not shared. Ask the desk if you want to send an update.", "Non partagé. Demandez au personnel d'envoyer des nouvelles.")}</p>}
          </div>
          <div className="support-status">{showsBalance && (hasLedger || !dispatched) ? <><strong className="amount">{money(remaining(entitlement.service), lang)}</strong><span>{data.ledger.source === "live" ? t("remaining · simulated", "restant · simulation") : data.ledger.source === "stale" ? t("last known · updates paused", "dernier solde · mise à jour interrompue") : t("illustrative example", "exemple fictif")}</span></> : <Status value={entitlement.service === "lodging" ? data.lodging.status : entitlement.status} />}</div>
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
    <div className="print-only"><p>{t("Keep this paper with you. Keep your 4-digit PIN separate. Ask reception for help if you forget it.", "Gardez ce document avec vous et votre NIP séparément. L'accueil peut vous aider.")}</p><p>{t("Scan at a Lantern desk, or enter the short code at", "Scannez au comptoir Lantern, ou entrez le code court à")} {location.origin}/p/{data.pass?.short_code}</p></div>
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
            if (result?.data.startsWith("LP1.")) { onCode(result.data); setRunning(false); return; }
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
  if (value !== null && typeof value === "object") return <dl className="scoped-fields">{Object.entries(value).filter(([key]) => !["simulated", "medical_advice", "checkout"].includes(key)).map(([key, v]) => <div key={key}><dt>{names[key] ? t(...names[key]) : key.replaceAll("_", " ")}</dt><dd><ReadableView value={v} field={key} /></dd></div>)}</dl>;
  if (typeof value === "boolean") return <span>{value ? t("Yes", "Oui") : t("No", "Non")}</span>;
  if (field === "status") return <Status value={String(value)} />;
  return <span>{value === null ? t("Not shared", "Non partagé") : String(value).replaceAll("_", " ")}</span>;
}
function Desk() {
  const t = useWords(); const lang = useContext(LanguageContext);
  const [returned] = useState<{ code: string; role: Role } | undefined>(() => {
    const params = new URLSearchParams(location.hash.slice(1)), code = params.get("checkout_code"), role = params.get("checkout_role");
    if (code && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) && (role === "reception" || role === "pharmacy")) {
      history.replaceState(null, "", location.pathname + location.search);
      return { code, role };
    }
    return undefined;
  });
  const [role, setRole] = useState<Role>(returned?.role ?? "reception");
  const [signedIn, setSignedIn] = useState(false);
  type DeskView = Record<string, unknown> & { checkout?: { url: string; category: string } };
  const [code, setCode] = useState(returned?.code ?? ""); const [view, setView] = useState<DeskView | null>(null);
  const checkout = view?.checkout;
  const [verifiedCode, setVerifiedCode] = useState("");
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const errorFocus = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = error ? errorFocus.current : view ? resultHeading.current : null;
    if (!target) return;
    target.style.scrollMarginTop = `${(document.querySelector(".desk-heading")?.getBoundingClientRect().height ?? 0) + 32}px`;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "start" });
  }, [view, error]);
  const acceptCode = useCallback((value: string) => { setCode(value); setView(null); setVerifiedCode(""); }, []);
  async function login() {
    setBusy(true); setError(""); setView(null);
    try { await api("/api/desk/login", { role }); setSignedIn(true); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  async function verify() {
    setBusy(true); setError(""); setNotice(""); setView(null); setVerifiedCode("");
    try { const result = await api<DeskView>("/api/desk/verify", { code: code.trim(), role }); setView(result); setVerifiedCode(code.trim()); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  async function claim() {
    setBusy(true); setError("");
    try { await api("/api/desk/claim", { code: verifiedCode, role, item: claimItems[role] }); setNotice(t("Support recorded. The holder can see this in their activity.", "Aide enregistrée. La personne peut la voir dans son activité.")); setView(null); setVerifiedCode(""); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  async function upgrade() {
    setBusy(true); setError("");
    try { await api("/api/desk/upgrade", { code: verifiedCode, role }); setNotice(t("Pass verified. The same code and PIN still work. This does not issue money.", "Laissez-passer vérifié. Le code et le NIP restent valides. Aucun fonds n'est ajouté.")); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return <GoabWorkspaceLayout pageHeader={<div className="desk-heading"><h1>{t("Staff desk", "Poste du personnel")}</h1><p>{t("A small view. Only what this desk needs.", "Seulement les renseignements nécessaires à ce poste.")}</p></div>} sideMenu={<nav className="desk-nav" aria-label={t("Desk navigation", "Navigation du poste")}><strong>Lantern Pass</strong><a href="/signin">{t("Resident sign-in", "Connexion résident")}</a><a href="/desk" aria-current="page">{t("Scan a pass", "Scanner un laissez-passer")}</a><p>{t("All roles are simulated. Do not use real personal information.", "Tous les rôles sont simulés. N'utilisez aucune donnée personnelle réelle.")}</p></nav>}>
    <div id="main" className="desk-content">
      {returned && <p>{t("Back from checkout. The same pass code is ready below. Use this role, then check the pass to see its current support.", "De retour de la caisse. Le même code est prêt ci-dessous. Utilisez ce rôle, puis vérifiez le laissez-passer pour voir l'aide actuelle.")}</p>}
      <section className="desk-role"><h2>{t("Your desk role (simulated)", "Votre rôle (simulation)")}</h2><label htmlFor="role">{t("Choose a role", "Choisir un rôle")}</label><select id="role" value={role} onChange={e => { setRole(e.target.value as Role); setSignedIn(false); setView(null); setVerifiedCode(""); setNotice(""); }}>{Object.entries(roleLabels).map(([key, labels]) => <option key={key} value={key}>{labels[lang === "fr" ? 1 : 0]}</option>)}</select><GoabButton disabled={busy} onClick={login}>{signedIn ? t("Signed in", "Connecté") : t("Use this role", "Utiliser ce rôle")}</GoabButton></section>
      {error && <div ref={errorFocus} tabIndex={-1}><ErrorNotice message={error} /></div>}
      {notice && <div role="status"><Notice type="success" heading={t("Recorded", "Enregistré")}>{notice}</Notice></div>}
      {signedIn && <section className="scan-area"><h2>{t("Scan or enter a pass code", "Scanner ou entrer un code")}</h2><Scanner onCode={acceptCode} /><GoabFormItem label={t("Pass code", "Code du laissez-passer")} helpText={t("Enter XXXX-XXXX or the full LP1. code.", "Entrez XXXX-XXXX ou le code LP1. complet.")}><GoabInput name="code" value={code} width="100%" maxLength={128} ariaLabel={t("Pass code", "Code du laissez-passer")} onChange={d => acceptCode(d.value)} /></GoabFormItem><GoabButton disabled={busy || !code.trim()} onClick={verify}>{busy ? t("Checking...", "Vérification...") : t("Check pass", "Vérifier le laissez-passer")}</GoabButton></section>}
      {view && <section className="desk-result" aria-live="polite"><h2 ref={resultHeading} tabIndex={-1}>{roleLabels[role][lang === "fr" ? 1 : 0]}</h2><p>{t("This check is now visible to the holder. No other desk's information is shown.", "La personne peut voir cette consultation. Aucun renseignement d'un autre poste n'est affiché.")}</p><ReadableView value={view} />{role === "pharmacy" && <Notice type="important" heading={t("A pharmacist must review this", "Un pharmacien doit vérifier")}>{t("Patient-reported and unverified. This pass does not give medical advice or authorize treatment.", "Déclaré par la personne et non vérifié. Ce laissez-passer ne donne pas de conseil médical et n'autorise aucun traitement.")}</Notice>}
        {checkout ? <>
          <p>{t("This support is funded. Continue to the matching provider checkout with this same pass; the resident enters their PIN there.", "Cette aide est financée. Continuez à la caisse du partenaire avec ce même laissez-passer; la personne y entre son NIP.")}</p>
          <p>{t("Checking this pass records a desk check, not a support claim or payment. Any provider payment is recorded separately in Lantern Pay. This desk cannot see its receipt or amount; check the provider receipt or the household's activity to confirm the result.", "Cette consultation enregistre une vérification au poste, pas une demande d'aide ni un paiement. Tout paiement au partenaire est enregistré séparément dans Lantern Pay. Ce poste ne voit ni le reçu ni le montant; consultez le reçu du partenaire ou l'activité du ménage pour confirmer le résultat.")}</p>
          <GoabButton onClick={() => location.assign(checkout.url)}>{checkout.category === "lodging" ? t("Open lodging checkout", "Ouvrir la caisse d'hébergement") : t("Open pharmacy checkout", "Ouvrir la caisse de pharmacie")}</GoabButton>
        </> : <GoabButton disabled={busy} onClick={claim}>{role === "pharmacy" ? t("Record pharmacist review", "Enregistrer la vérification") : t("Record support provided", "Enregistrer l'aide fournie")}</GoabButton>}
      </section>}
      {view && role === "reception" && <section className="reception-verify"><h3>{t("Verify this pass at reception", "Vérifier le laissez-passer à l'accueil")}</h3><p>{t("After your simulated identity check, mark the pass as desk-verified. This does not decide eligibility or add funds.", "Après la vérification simulée, marquez le laissez-passer comme vérifié. Cela ne décide pas l'admissibilité et n'ajoute aucun fonds.")}</p><GoabButton type="secondary" disabled={busy} onClick={upgrade}>{t("Mark pass verified (simulated)", "Marquer comme vérifié (simulation)")}</GoabButton></section>}
    </div>
  </GoabWorkspaceLayout>;
}
/** Opens a dispatched household's pass from its letter link. The secret travels in the URL fragment and is cleared at once. */
function Claim() {
  const t = useWords();
  const [error, setError] = useState("");
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const secret = location.hash.slice(1);
    history.replaceState(null, "", "/claim");
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) { setError(t("This link is incomplete. Scan the household letter QR again, or ask reception for help.", "Ce lien est incomplet. Scannez de nouveau le code QR de la lettre ou demandez de l'aide à l'accueil.")); return; }
    api<{ redirect: string }>("/api/claim", { secret }).then(result => location.replace(result.redirect)).catch(e => setError(errorText(e)));
  }, [t]);
  return <main id="main" className="public-page">
    <h1>{t("Opening your household pass", "Ouverture du laissez-passer de votre ménage")}</h1>
    {error ? <><ErrorNotice message={error} /><p><a href="/signin">{t("Other ways to get help", "Autres façons d'obtenir de l'aide")}</a></p></> : <p role="status">{t("Checking your household letter link...", "Vérification du lien de votre lettre...")}</p>}
  </main>;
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
  if (path === "/claim") page = <Claim />;
  if (desk) page = <Desk />;
  return <LanguageContext.Provider value={lang}>
    <a className="skip-link" href="#main">{lang === "fr" ? "Aller au contenu" : "Skip to content"}</a>
    <div className="prototype-banner">Prototype for a hackathon. Simulated data. Not a Government of Alberta service.</div>
    <div className="no-print"><div className="alpha-strip"><GoabBadge type="important" content="Alpha" /><span>{lang === "fr" ? "Prototype indépendant pour un hackathon" : "Independent hackathon prototype"}</span></div><GoabAppHeader heading="Lantern Pass" secondaryText={lang === "fr" ? "Aide en cas d'évacuation · prototype" : "Wildfire assistance · prototype"} url={location.origin} maxContentWidth="1200px" utilities={<button className="language-switch" lang={lang === "en" ? "fr" : "en"} onClick={() => setLang(lang === "en" ? "fr" : "en")}>{lang === "en" ? "Français" : "English"}</button>} /></div>
    {page}
    <footer className="page-footer no-print"><p>{lang === "fr" ? "Aucun argent réel. Aucun paiement réel. Aucune approbation gouvernementale ou commerciale." : "No real money. No real payments. No government or merchant endorsement."}</p><p className="small">{lang === "fr" ? "Apple et iPhone sont des marques de commerce d'Apple Inc., déposées aux États-Unis et dans d'autres pays. Google Wallet et Android sont des marques de commerce de Google LLC." : "Apple and iPhone are trademarks of Apple Inc., registered in the U.S. and other countries. Google Wallet and Android are trademarks of Google LLC."}</p><a href="/signin">{lang === "fr" ? "Connexion" : "Sign in"}</a><button onClick={() => { api("/api/auth/logout", {}).then(() => location.assign("/signin")).catch(e => window.alert(errorText(e))); }}>{lang === "fr" ? "Déconnexion" : "Sign out"}</button></footer>
  </LanguageContext.Provider>;
}
createRoot(document.getElementById("root")!).render(<App />);
