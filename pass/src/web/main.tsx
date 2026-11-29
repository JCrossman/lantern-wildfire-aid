import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { GoabAppHeader, GoabBadge, GoabButton, GoabFormItem, GoabInput, GoabWorkspaceLayout } from "@abgov/react-components";
import "@abgov/web-components";
import "@abgov/web-components/index.css";
import jsQR from "jsqr";
import type { Allowance, Household, Identity, PassRecord, Role, Service } from "../types";
import "./style.css";

type Language = "en" | "fr";
const LanguageContext = createContext<Language>("en");
const useWords = () => { const lang = useContext(LanguageContext); return useCallback((en: string, fr: string) => lang === "fr" ? fr : en, [lang]); };
class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
async function api<T>(path: string, data?: unknown): Promise<T> {
  const response = await fetch(path, data === undefined ? { credentials: "same-origin" } : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new ApiError(result.error ?? "We could not finish that request. Please try again.", response.status);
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
    <h1>{t("One pass. Less to explain.", "Un seul laissez-passer. Moins à expliquer.")}</h1>
    <p className="lead">{t("See your wildfire support in one place. Show your pass at each desk, without telling your story again.", "Consultez toute votre aide en un seul endroit. Présentez votre laissez-passer sans raconter votre histoire à nouveau.")}</p>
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
function WalletInstallQr({ householdId }: { householdId: string }) {
  const t = useWords();
  const [transfer, setTransfer] = useState<{ qr_svg: string; expires_at: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!transfer) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [transfer]);
  async function generate() {
    setBusy(true); setError(""); setTransfer(null);
    try {
      const next = await api<{ qr_svg: string; expires_at: string }>("/api/wallet/install-transfers", { household_id: householdId });
      setNow(Date.now()); setTransfer(next);
    } catch {
      setError(t("We could not create an installation QR. Sign in again or try again shortly. Your checkout pass is unchanged.", "Impossible de créer le QR d'installation. Reconnectez-vous ou réessayez. Votre laissez-passer reste inchangé."));
    } finally { setBusy(false); }
  }
  const expired = !!transfer && Date.parse(transfer.expires_at) <= now;
  return <section className="install-panel no-print" aria-labelledby="install-qr-title">
    <h3 id="install-qr-title">{t("Add on your iPhone", "Ajouter sur votre iPhone")}</h3>
    <p className="small">{t("Using a computer? Show a separate installation QR, then scan it with your iPhone Camera. No second sign-in or PIN is needed.", "Sur ordinateur? Affichez un QR d'installation, puis scannez-le avec l'appareil photo de votre iPhone. Aucune autre connexion ni aucun NIP requis.")}</p>
    <GoabButton type="secondary" disabled={busy} onClick={generate}>{busy ? t("Creating QR...", "Création du QR...") : transfer ? t("New installation QR", "Nouveau QR") : t("Show installation QR", "Afficher le QR")}</GoabButton>
    <ErrorNotice message={error} />
    {transfer && !expired && <div className="install-qr">
      <h3>{t("Scan to add to Apple Wallet", "Scanner pour ajouter à Apple Wallet")}</h3>
      <img width="240" height="240" src={`data:image/svg+xml,${encodeURIComponent(transfer.qr_svg)}`} alt={t("Temporary QR to add this pass to Apple Wallet on your iPhone.", "QR temporaire pour ajouter ce laissez-passer à Apple Wallet sur votre iPhone.")} />
      <p>{t("Scan with Camera, open the link, then tap Add in Apple's preview.", "Scannez avec l'appareil photo, ouvrez le lien, puis touchez Ajouter dans l'aperçu Apple.")}</p>
      <p className="small">{t("Keep this QR private: anyone with it can add your pass. It expires at", "Gardez ce QR privé : toute personne qui le possède peut ajouter votre laissez-passer. Il expire à")} <time dateTime={transfer.expires_at}>{new Date(transfer.expires_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</time>. {t("It is not for checkout.", "Il ne sert pas à la caisse.")}</p>
      <GoabButton type="tertiary" onClick={() => setTransfer(null)}>{t("Hide QR", "Masquer le QR")}</GoabButton>
    </div>}
    {expired && <p role="status">{t("This installation QR expired. Create a new one. Your checkout QR still works.", "Ce QR d'installation a expiré. Créez-en un nouveau. Votre QR de caisse fonctionne toujours.")}</p>}
  </section>;
}
function WalletInstall() {
  const t = useWords();
  const token = useRef(location.hash.slice(1));
  const [state, setState] = useState<"opening" | "ready" | "expired" | "error">("opening");
  const open = useCallback(async () => {
    setState("opening");
    try {
      await api("/api/wallet/install/exchange", token.current ? { token: token.current } : {});
      setState("ready");
      location.assign("/api/wallet/install/apple.pkpass");
    } catch (error) { setState(error instanceof ApiError && error.status === 410 ? "expired" : "error"); }
  }, []);
  useEffect(() => {
    const expired = new URLSearchParams(location.search).has("expired");
    history.replaceState(null, "", "/wallet/install");
    if (expired) setState("expired");
    else void open();
  }, [open]);
  return <main id="main" className="public-page signin">
    <h1>{t("Add your Lantern Pass", "Ajouter votre laissez-passer Lantern")}</h1>
    {state === "opening" && <p role="status">{t("Opening Apple Wallet...", "Ouverture d'Apple Wallet...")}</p>}
    {state === "ready" && <><p>{t("Apple will ask you to confirm Add. If the preview did not open, tap below.", "Apple vous demandera de confirmer Ajouter. Si l'aperçu ne s'ouvre pas, touchez le lien ci-dessous.")}</p><a className="wallet-link" href="/api/wallet/install/apple.pkpass">{t("Open Apple Wallet", "Ouvrir Apple Wallet")}</a></>}
    {state === "expired" && <Notice type="important" heading={t("Show a new installation QR", "Afficher un nouveau QR d'installation")}>{t("This QR expired or the pass changed. Ask the owner to create a new installation QR from their pass page. The desk and checkout QR cannot install Wallet.", "Ce QR a expiré ou le laissez-passer a changé. Demandez au titulaire de créer un nouveau QR d'installation. Le QR de caisse ne peut pas installer Wallet.")}</Notice>}
    {state === "error" && <><Notice type="important" heading={t("Wallet could not open", "Impossible d'ouvrir Wallet")}>{t("Try again while the installation QR is valid, or use your web pass. No funds were changed.", "Réessayez pendant que le QR est valide ou utilisez votre laissez-passer Web. Aucun fonds n'a changé.")}</Notice><GoabButton onClick={() => void open()}>{t("Try again", "Réessayer")}</GoabButton></>}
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
        <p><strong>{t("Desk and checkout QR", "QR pour les comptoirs et la caisse")}</strong></p>
        {data.qr_svg && <img width="240" height="240" src={`data:image/svg+xml,${encodeURIComponent(data.qr_svg)}`} alt={t("Lantern Pass QR code. It contains only your private pass code.", "Code QR du laissez-passer. Il ne contient que votre code privé.")} />}
        <p className="short-code">{data.pass.short_code}</p>
        <p className="small">{t("No personal details are stored in this QR. It does not install Wallet.", "Ce QR ne contient aucun renseignement personnel. Il ne sert pas à installer Wallet.")}</p>
      </div>
      <div className="pass-actions">
        <h2>{t("Show this at the desk or checkout", "Présentez ceci au comptoir ou à la caisse")}</h2>
        <p>{t("Each helper sees only what they need. You can see every check in your activity below.", "Chaque personne voit seulement les renseignements nécessaires. Consultez les accès dans votre activité ci-dessous.")}</p>
        <div className="button-stack">
          {wallet.apple && <a className="wallet-link" href={`/api/wallet/apple/${encodeURIComponent(householdId)}.pkpass`}>Add to Apple Wallet</a>}
          {wallet.google && <a className="wallet-link" href={`/api/wallet/google/${encodeURIComponent(householdId)}?redirect=1`}>Add to Google Wallet</a>}
          <GoabButton type="tertiary" onClick={() => window.print()}>{t("Print my pass", "Imprimer mon laissez-passer")}</GoabButton>
        </div>
        {!wallet.apple && !wallet.google && <p className="small" role="status">{walletError ? t("Wallet status is unavailable. Use your web pass or printed pass, or reload this page to try again.", "Le statut Wallet est indisponible. Utilisez votre laissez-passer Web ou imprimé, ou rechargez la page.") : t("Wallet setup is in progress. Your web pass and printed pass work now.", "La configuration Wallet est en cours. Les versions Web et imprimée fonctionnent.")}</p>}
        {wallet.apple && !data.read_only && <WalletInstallQr key={data.pass.id} householdId={householdId} />}
        <details className="no-print"><summary>{t("Use your code without a camera", "Utiliser le code sans caméra")}</summary><p>{t("Ask the desk to enter your short code, or copy the full code.", "Demandez au personnel d'entrer votre code court ou copiez le code complet.")}</p><code className="full-code">{data.pass.code}</code><p><a href={`/p/${encodeURIComponent(data.pass.short_code)}`}>{t("Open printed-pass PIN page", "Ouvrir la page du NIP")}</a></p></details>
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
  const [verifiedCode, setVerifiedCode] = useState("");
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const acceptCode = useCallback((value: string) => { setCode(value); setView(null); setVerifiedCode(""); }, []);
  async function login() {
    setBusy(true); setError(""); setView(null);
    try { await api("/api/desk/login", { role, passcode }); setSignedIn(true); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  async function verify() {
    setBusy(true); setError(""); setNotice(""); setView(null); setVerifiedCode("");
    try { const result = await api<Record<string, unknown>>("/api/desk/verify", { code: code.trim(), role }); setView(result); setVerifiedCode(code.trim()); }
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
      <section className="desk-role"><h2>{t("Your desk role (simulated)", "Votre rôle (simulation)")}</h2><label htmlFor="role">{t("Choose a role", "Choisir un rôle")}</label><select id="role" value={role} onChange={e => { setRole(e.target.value as Role); setSignedIn(false); setView(null); setVerifiedCode(""); setNotice(""); }}>{Object.entries(roleLabels).map(([key, labels]) => <option key={key} value={key}>{labels[lang === "fr" ? 1 : 0]}</option>)}</select><GoabFormItem label={t("Desk passcode", "Code d'accès du poste")}><GoabInput type="password" name="desk-passcode" value={passcode} width="100%" maxLength={128} autoComplete="current-password" ariaLabel={t("Desk passcode", "Code d'accès du poste")} onChange={d => setPasscode(d.value)} onKeyPress={d => { if (d.key === "Enter" && d.value && !busy) void login(); }} /></GoabFormItem><GoabButton disabled={busy || !passcode} onClick={login}>{signedIn ? t("Signed in", "Connecté") : t("Use this role", "Utiliser ce rôle")}</GoabButton></section>
      <ErrorNotice message={error} />
      {notice && <div role="status"><Notice type="success" heading={t("Recorded", "Enregistré")}>{notice}</Notice></div>}
      {signedIn && <section className="scan-area"><h2>{t("Scan or enter a pass code", "Scanner ou entrer un code")}</h2><Scanner onCode={acceptCode} /><GoabFormItem label={t("Pass code", "Code du laissez-passer")} helpText={t("Enter XXXX-XXXX or the full LP1. code.", "Entrez XXXX-XXXX ou le code LP1. complet.")}><GoabInput name="code" value={code} width="100%" maxLength={128} ariaLabel={t("Pass code", "Code du laissez-passer")} onChange={d => acceptCode(d.value)} /></GoabFormItem><GoabButton disabled={busy || !code.trim()} onClick={verify}>{busy ? t("Checking...", "Vérification...") : t("Check pass", "Vérifier le laissez-passer")}</GoabButton></section>}
      {view && <section className="desk-result" aria-live="polite"><h2>{roleLabels[role][lang === "fr" ? 1 : 0]}</h2><p>{t("This check is now visible to the holder. No other desk's information is shown.", "La personne peut voir cette consultation. Aucun renseignement d'un autre poste n'est affiché.")}</p><ReadableView value={view} />{role === "pharmacy" && <Notice type="important" heading={t("A pharmacist must review this", "Un pharmacien doit vérifier")}>{t("Patient-reported and unverified. This pass does not give medical advice or authorize treatment.", "Déclaré par la personne et non vérifié. Ce laissez-passer ne donne pas de conseil médical et n'autorise aucun traitement.")}</Notice>}<GoabButton disabled={busy} onClick={claim}>{role === "pharmacy" ? t("Record pharmacist review", "Enregistrer la vérification") : t("Record support provided", "Enregistrer l'aide fournie")}</GoabButton></section>}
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
    <footer className="page-footer no-print"><p>{lang === "fr" ? "Aucun argent réel. Aucun paiement réel. Aucune approbation gouvernementale ou commerciale." : "No real money. No real payments. No government or merchant endorsement."}</p><a href="/signin">{lang === "fr" ? "Connexion" : "Sign in"}</a><button onClick={() => { api("/api/auth/logout", {}).then(() => location.assign("/signin")).catch(e => window.alert(errorText(e))); }}>{lang === "fr" ? "Déconnexion" : "Sign out"}</button></footer>
  </LanguageContext.Provider>;
}
createRoot(document.getElementById("root")!).render(<App />);
