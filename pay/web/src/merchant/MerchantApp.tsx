import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { WorkspaceShell } from "@lantern/ui-kit";
import {
  GoabBadge, GoabButton, GoabCallout, GoabDropdown, GoabDropdownItem, GoabFormItem, GoabInput, GoabModal,
  GoabWorkSideMenu, GoabWorkSideMenuItem,
} from "@abgov/react-components";
import { api, ApiError, categoryLabel, fmt, newKey, time } from "../lib";
import { Scanner } from "../Scanner";
import { Keypad } from "../Keypad";
import { clearDispatchJourney, journeyReturn, readDispatchJourney, type DispatchJourney } from "../dispatchJourney";

type Me = { merchant_id: string; name: string; store: string; category: string; status: string; cashier: string; cap_cents: number };
type Ctx = { redemption_context_id: string; first_name: string; verified: true; category: string; available_cents: number; tier: string; journey_match?: boolean };
type Decline = { declined?: true; status?: "declined"; reason: string; message: string; say: string; next: string; available_cents?: number; attempts_remaining?: number; cap_cents?: number };
type Captured = { status: "captured"; redemption_id: string; covered_cents: number; remaining_cents: number; pay_other_cents: number; receipt_no: string; void_deadline: string; at: string };
type Tx = { redemption_id: string; status: string; amount_cents: number; requested_cents?: number; decline_reason?: string; cashier?: string; at: string; receipt_no?: string; pass_ref: string; can_void: boolean };

const ROUTES = [
  { path: "/", label: "Scan a pass", icon: "qr-code" },
  { path: "/payable", label: "Payable to you (simulated)", icon: "cash" },
  { path: "/transactions", label: "Transactions", icon: "list" },
];

function useRoute(): [string, (p: string) => void] {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const h = () => setPath(location.pathname);
    window.addEventListener("popstate", h);
    return () => window.removeEventListener("popstate", h);
  }, []);
  const go = useCallback((p: string) => {
    const clean = new URL(p, location.origin).pathname;
    if (clean !== location.pathname) history.pushState(null, "", clean);
    setPath(clean);
    document.getElementById("lantern-main")?.focus();
  }, []);
  return [path, go];
}

export function MerchantApp() {
  const [entry] = useState(readDispatchJourney);
  const [journey, setJourney] = useState(entry.journey);
  const [returnBase, setReturnBase] = useState("");
  const [journeyError, setJourneyError] = useState(entry.error ?? "");
  useEffect(() => {
    if (journey) api<{ returnUrl: string | null; deskReturnUrl: string | null }>("/api/dispatch/journey")
      .then(d => { const url = journey.returnView === "desk" ? d.deskReturnUrl : d.returnUrl; if (!url) throw new Error("The return is unavailable. Keep your household or service-desk tab open."); setReturnBase(url); })
      .catch(e => setJourneyError((e as Error).message));
  }, [journey]);
  const leaveJourney = () => {
    try { clearDispatchJourney(); setJourney(undefined); }
    catch { setJourneyError("The browser could not clear this checkout's bookmark. Close this tab before starting another household."); }
  };
  const returnTo = (step: "impact" | "resident") => {
    if (!journey || !returnBase) return;
    try { clearDispatchJourney(); location.assign(journeyReturn(returnBase, journey, step)); }
    catch { setJourneyError("The return could not be opened. Your purchase is not affected. Return to the household letter tab."); }
  };
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [path, go] = useRoute();
  const loadMe = useCallback(() => api<Me>("/api/merchant/me").then(setMe, () => setMe(null)), []);
  useEffect(() => { loadMe(); }, [loadMe]);

  const signOut = async () => {
    await api("/api/merchant/logout", { body: {} }).catch(() => {});
    setMe(null);
    go("/");
  };

  const sideMenu = me ? (
    <GoabWorkSideMenu
      heading="Lantern Pay"
      url="/"
      userName={me.cashier}
      userSecondaryText={`${me.name}, ${me.store}`}
      onNavigate={(p) => (p.endsWith("/signout") ? signOut() : go(p))}
      primaryContent={<>{ROUTES.map((r) => <GoabWorkSideMenuItem key={r.path} label={r.label} url={r.path} icon={r.icon} current={path === r.path} />)}</>}
      accountContent={<GoabWorkSideMenuItem label="Sign out" icon="log-out" url="/signout" />}
    />
  ) : undefined;

  let body;
  if (me === undefined) body = <p>Loading…</p>;
  else if (me === null) body = <Login onDone={loadMe} journey={journey} />;
  else if (journey && me.category !== journey.category) body = <section className="lp-stack">
    <h1>Use a {categoryLabel[journey.category]?.toLowerCase()} checkout</h1>
    <p>You are signed in at a different kind of store. Switch stores to use the support selected for this pass.</p>
    <GoabButton onClick={signOut}>Choose the matching store</GoabButton>
    {returnBase && <GoabButton type="secondary" onClick={() => returnTo("resident")}>{journey.returnView === "desk" ? "Back to the service desk" : "Change the support to try"}</GoabButton>}
    <GoabButton type="tertiary" onClick={leaveJourney} testId="merchant-leave-journey">Scan any pass at this store instead</GoabButton>
  </section>;
  else if (path === "/payable") body = <Payable />;
  else if (path === "/transactions") body = <Transactions me={me} />;
  else if (path === "/signout") { signOut(); body = <p>Signing out…</p>; }
  else body = <Checkout me={me} journey={journey} onReturn={returnBase ? () => returnTo("impact") : undefined} onLeaveJourney={leaveJourney} />;

  return (
    <WorkspaceShell serviceName="Lantern Pay for merchants" homeUrl="/" sideMenu={sideMenu}>
      <div className="lp-max">
        {journey && <GoabCallout type="information" emphasis="low" heading={journey.returnView === "desk" ? "Use the pass from the service desk" : "Step 3 of 4: use the household's pass"}>
          <p>Pass <strong>{journey.code}</strong> · {categoryLabel[journey.category]} support is filled in below. You can also scan or type any other Lantern pass. The resident enters their private PIN; after approval of this pass, {journey.returnView === "desk" ? "return to the service desk" : `continue to the ${journey.returnView === "resident" ? "household" : "government"} update`}.</p>
          {returnBase && <GoabButton type="tertiary" size="compact" onClick={() => returnTo("resident")}>{journey.returnView === "desk" ? "Back to the service desk" : "Change the support to try"}</GoabButton>}
        </GoabCallout>}
        {journeyError && <GoabCallout type="important" heading="Check the journey link">{journeyError}</GoabCallout>}
        {me && <p className="lp-provider-context"><strong>{me.name}, {me.store}</strong><br />Cashier: {me.cashier}</p>}
        {body}
        {me && (
          <nav className="lp-section lp-row" aria-label="Merchant pages">
            {ROUTES.filter((r) => r.path !== path).map((r) => (
              <a key={r.path} href={r.path} onClick={(e) => { e.preventDefault(); go(r.path); }}>{r.label}</a>
            ))}
            <a href="/" onClick={(e) => { e.preventDefault(); signOut(); }}>Sign out</a>
          </nav>
        )}
      </div>
    </WorkspaceShell>
  );
}

function Login({ onDone, journey }: { onDone: () => void; journey?: DispatchJourney }) {
  const [merchants, setMerchants] = useState<{ merchant_id: string; name: string; store: string; category: string }[]>([]);
  const [merchant, setMerchant] = useState("");
  const [cashier, setCashier] = useState("");
  const [passcode, setPasscode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ merchants: typeof merchants }>("/api/merchant/merchants").then((d) => {
      setMerchants(d.merchants);
      setMerchant((m) => m || d.merchants.find((x) => x.category === (journey?.category ?? "groceries"))?.merchant_id || (journey ? "" : d.merchants[0]?.merchant_id) || "");
    }, () => setErr("We couldn't load the store list. Please refresh the page."));
  }, []);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!merchant || !cashier.trim() || !passcode) return setErr("Choose your store and enter your name and the passcode.");
    setBusy(true);
    setErr("");
    try {
      await api("/api/merchant/login", { body: { merchant_id: merchant, cashier: cashier.trim(), passcode } });
      onDone();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="lp-stack" noValidate>
      <h1>Cashier sign in</h1>
      <p>Government allocates support to a household; the resident brings one Lantern pass. Scan it here to use the allowance for your service, with the holder's PIN. You see the relevant balance, not their medical or household needs.</p>
      <p>A recorded purchase creates a simulated payable to your store and a program activity event. It is not a real payment or continuous resident tracking. Passes issued by the government dispatch portal work here, as do earlier demo passes.</p>
      <GoabFormItem label="Store">
        <GoabDropdown native name="merchant" value={merchant} onChange={(d) => setMerchant(String(d.value ?? ""))} width="100%" testId="merchant-store">
          {merchants.map((m) => <GoabDropdownItem key={m.merchant_id} value={m.merchant_id} label={`${m.name}, ${m.store} (${categoryLabel[m.category] ?? m.category})`} />)}
        </GoabDropdown>
      </GoabFormItem>
      <GoabFormItem label="Your first name" helpText="Shown on receipts and the store's transaction list.">
        <GoabInput name="cashier" value={cashier} onChange={(d) => setCashier(d.value)} width="100%" testId="merchant-cashier" autoComplete="given-name" />
      </GoabFormItem>
      <GoabFormItem label="Store passcode" helpText="Demo passcode: 2468 (simulated).">
        <GoabInput name="passcode" type="password" value={passcode} onChange={(d) => setPasscode(d.value)} width="12rem" testId="merchant-passcode" onKeyPress={(d) => d.key === "Enter" && submit()} />
      </GoabFormItem>
      {err && <GoabCallout type="important" heading="Can't sign in yet" ariaLive="assertive">{err}</GoabCallout>}
      <div className="lp-actions">
        <GoabButton type="primary" onClick={() => submit()} disabled={busy} testId="merchant-signin">Sign in</GoabButton>
      </div>
    </form>
  );
}

type Step =
  | { s: "scan"; error?: string }
  | { s: "declined"; d: Decline; ctx?: Ctx; total?: number }
  | { s: "ready"; ctx: Ctx }
  | { s: "total"; ctx: Ctx }
  | { s: "pin"; ctx: Ctx; total: number; useAvailable: boolean }
  | { s: "approved"; ctx: Ctx; total: number; r: Captured; voided?: number };

function Checkout({ me, journey, onReturn, onLeaveJourney }: { me: Me; journey?: DispatchJourney; onReturn?: () => void; onLeaveJourney: () => void }) {
  const [step, setStep] = useState<Step>({ s: "scan" });
  const [manual, setManual] = useState(journey?.code ?? "");
  const [busy, setBusy] = useState(false);
  const [cameraOn, setCameraOn] = useState(true);
  const scanPending = useRef(false);
  const [digits, setDigits] = useState("");
  const [pin, setPin] = useState("");
  const pendingKey = useRef<string | null>(null);
  const recoveryKey = `lantern-checkout-started-${me.merchant_id}`;
  const storageWarning = "This browser cannot keep a checkout recovery reminder. After an interruption, check Transactions before trying again.";
  const [recovery, setRecovery] = useState(() => {
    try { return sessionStorage.getItem(recoveryKey) ? "Checkout restarted. Check this store's Transactions for a receipt before trying again. Reopening this screen does not make a new charge." : ""; }
    catch { return storageWarning; }
  });
  const reset = () => {
    setStep({ s: "scan" }); setCameraOn(true); setManual(journey?.code ?? ""); setDigits(""); setPin(""); pendingKey.current = null;
    try { sessionStorage.removeItem(recoveryKey); setRecovery(""); } catch { setRecovery(storageWarning); }
  };
  useEffect(() => {
    if (step.s === "scan") return;
    setRecovery("");
    try {
      if (step.s === "approved") sessionStorage.removeItem(recoveryKey);
      else sessionStorage.setItem(recoveryKey, "1");
    } catch { setRecovery(storageWarning); }
  }, [step.s, recoveryKey]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const heading = document.querySelector<HTMLElement>("#lantern-main h1");
      if (!heading) return;
      const header = document.querySelector("goa-workspace-layout header");
      heading.style.scrollMarginTop = `${(header?.getBoundingClientRect().height ?? 0) + 48}px`;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [step.s]);

  const scan = useCallback(async (code: string) => {
    if (!code.trim() || scanPending.current) return;
    scanPending.current = true;
    setCameraOn(false);
    setStep({ s: "scan" });
    setBusy(true);
    try {
      const r = await api<Ctx | Decline>("/api/merchant/scan", { body: { code: code.trim(), ...(journey ? { expected_code: journey.code } : {}) } });
      if ("declined" in r && r.declined) setStep({ s: "declined", d: r });
      else setStep({ s: "ready", ctx: r as Ctx });
    } catch (x) {
      setStep({ s: "scan", error: (x as Error).message });
    } finally {
      scanPending.current = false;
      setBusy(false);
    }
  }, [journey?.code]);

  // Keep the available amount live while the cashier has this pass open.
  const ctxId = "ctx" in step && step.ctx && (step.s === "ready" || step.s === "total") ? step.ctx.redemption_context_id : null;
  useEffect(() => {
    if (!ctxId) return;
    const t = setInterval(async () => {
      try {
        const c = await api<Ctx>(`/api/merchant/scan/${encodeURIComponent(ctxId)}`);
        setStep((st) => ("ctx" in st && st.ctx && st.ctx.redemption_context_id === c.redemption_context_id && (st.s === "ready" || st.s === "total") ? { ...st, ctx: c } : st));
      } catch (x) {
        if (x instanceof ApiError && x.status === 404) setStep({ s: "scan", error: "That pass session timed out. Please scan the pass again." });
      }
    }, 3000);
    return () => clearInterval(t);
  }, [ctxId]);

  const charge = async (ctx: Ctx, total: number, useAvailable: boolean) => {
    if (busy) return;
    setBusy(true);
    pendingKey.current ??= newKey("chg");
    try {
      const r = await api<Captured | (Decline & { status: "declined" })>("/api/merchant/charge", {
        body: { redemption_context_id: ctx.redemption_context_id, total_cents: total, idempotency_key: pendingKey.current, pin, use_available: useAvailable },
      });
      pendingKey.current = null;
      setPin("");
      if (r.status === "captured") setStep({ s: "approved", ctx, total, r });
      else setStep({ s: "declined", d: r, ctx, total });
    } catch (x) {
      if (x instanceof ApiError) {
        pendingKey.current = null;
        setPin("");
        if (x.status === 404) setStep({ s: "scan", error: "That pass session timed out. Please scan the pass again." });
        else setStep({ s: "declined", d: { reason: x.code, message: x.message, say: "Sorry, one moment please.", next: "Try again, or take another form of payment." }, ctx, total });
      } else {
        setStep({ s: "declined", d: { reason: "network", message: "We couldn't confirm the payment result.", say: "Sorry, the connection dropped. One moment please.", next: "Check Transactions for a receipt, or retry here when connected. This retry reuses the same request so it cannot charge twice." }, ctx, total });
      }
    } finally {
      setBusy(false);
    }
  };

  const voidSale = async (st: Extract<Step, { s: "approved" }>) => {
    setBusy(true);
    try {
      const v = await api<{ remaining_cents: number }>("/api/merchant/void", { body: { redemption_id: st.r.redemption_id } });
      setStep({ ...st, voided: v.remaining_cents });
    } catch (x) {
      alert((x as Error).message);
    } finally {
      setBusy(false);
    }
  };

  switch (step.s) {
    case "scan":
      return (
        <section className="lp-stack" aria-labelledby="scan-h">
          <h1 id="scan-h">Scan a Lantern pass</h1>
          {recovery && <GoabCallout type="important" heading="Check the previous checkout"><p>{recovery}</p><a href="/transactions">View transactions</a></GoabCallout>}
          <p className="lp-sim">{me.name}, {me.store}. Accepts {categoryLabel[me.category]?.toLowerCase() ?? me.category} allowances.</p>
          {step.error && <GoabCallout type="important" heading="Please scan again" ariaLive="assertive">{step.error}</GoabCallout>}
          {me.status === "paused" && <GoabCallout type="important" heading="Your store is paused (simulated)">The program office has paused this store. Passes will be declined until it is resumed.</GoabCallout>}
          {journey && <p>Hold the household's phone up to this device's camera. Scan the QR code in Apple Wallet, Google Wallet or Lantern Pass. Use the partner QR on a printed letter if there is no phone.</p>}
          {cameraOn
            ? <Scanner onCode={scan} label={journey ? "Point this camera at the household's phone or Wallet pass QR code" : undefined}
                fallbackText={journey ? "Check the filled-in pass code below, or type the code from any Lantern pass." : undefined} />
            : busy
              ? <p role="status">Checking the household's pass…</p>
              : <GoabButton onClick={() => { setStep({ s: "scan" }); setCameraOn(true); }}>Scan again</GoabButton>}
          <form onSubmit={(e) => { e.preventDefault(); scan(manual); }} className="lp-stack">
            {journey && <h2>No camera? Type the pass code</h2>}
            <GoabFormItem label={journey ? "Pass code" : "Or type the code under the QR"}
              helpText={journey ? `Filled in with ${journey.code} from the household letter as a demo shortcut. Replace it with the code under any Lantern pass QR. Letters are not case-sensitive.` : "For example ABCD-2345. Letters are not case-sensitive."}>
              <GoabInput name="code" value={manual} onChange={(d) => setManual(d.value)} width="100%" testId="merchant-code" autoCapitalize="characters" onKeyPress={(d) => d.key === "Enter" && scan(String(d.value))} />
            </GoabFormItem>
            <div className="lp-actions"><GoabButton type={journey ? "secondary" : "primary"} onClick={() => scan(manual)} disabled={busy || !manual.trim()} testId="merchant-check">Check pass</GoabButton></div>
          </form>
        </section>
      );
    case "ready":
      return (
        <section className="lp-stack" aria-labelledby="ready-h">
          <h1 id="ready-h">{step.ctx.first_name}</h1>
          <GoabBadge type="success" content="Verified evacuee (simulated)" icon />
          {journey && step.ctx.journey_match !== true && <OtherHousehold journey={journey} match={step.ctx.journey_match} />}
          <div className="lp-card">
            <h2>{categoryLabel[step.ctx.category] ?? step.ctx.category} allowance available</h2>
            <p className="lp-big" data-testid="merchant-available" aria-live="polite">{fmt(step.ctx.available_cents)}</p>
            <p className="lp-help">Updates live. Up to {fmt(me.cap_cents)} per sale.</p>
          </div>
          <div className="lp-actions">
            {journey && step.ctx.available_cents > 0 && <GoabButton onClick={() => {
              setPin(""); pendingKey.current = null;
              setStep({ s: "pin", ctx: step.ctx, total: Math.min(1000, step.ctx.available_cents, me.cap_cents), useAvailable: false });
            }}>Try a {fmt(Math.min(1000, step.ctx.available_cents, me.cap_cents))} demo purchase</GoabButton>}
            <GoabButton type={journey ? "secondary" : "primary"} onClick={() => { setDigits(""); setStep({ s: "total", ctx: step.ctx }); }} disabled={step.ctx.available_cents <= 0} testId="merchant-enter-total">Enter the total</GoabButton>
            <GoabButton type="tertiary" onClick={reset}>Cancel</GoabButton>
          </div>
        </section>
      );
    case "total": {
      const total = Number(digits || "0");
      return (
        <section className="lp-stack" aria-labelledby="total-h">
          <h1 id="total-h">Enter the total</h1>
          <p>Enter the eligible {categoryLabel[step.ctx.category]?.toLowerCase()} total from your till.</p>
          <p className="lp-help">Use number keys or the keypad. Enter cents: 5000 means $50.00. Backspace removes the last digit.</p>
          <p className="lp-help">Available for {step.ctx.first_name}: <strong className="lp-money" data-testid="merchant-available">{fmt(step.ctx.available_cents)}</strong></p>
          <output className="lp-amount" aria-live="polite" aria-label="Total" data-testid="merchant-total">{fmt(total)}</output>
          <Keypad label="Total keypad" onDigit={(d) => setDigits((x) => (x + d).replace(/^0+/, "").slice(0, 7))} onBack={() => setDigits((x) => x.slice(0, -1))} />
          <div className="lp-actions">
            <GoabButton type="primary" disabled={total <= 0} onClick={() => { setPin(""); pendingKey.current = null; setStep({ s: "pin", ctx: step.ctx, total, useAvailable: false }); }} testId="merchant-continue">Continue to PIN</GoabButton>
            <GoabButton type="tertiary" onClick={reset}>Cancel</GoabButton>
          </div>
        </section>
      );
    }
    case "pin": {
      const covers = step.useAvailable ? Math.min(step.total, step.ctx.available_cents, me.cap_cents) : step.total;
      return (
        <section className="lp-stack" aria-labelledby="pin-h">
          <h1 id="pin-h">Hand the device to {step.ctx.first_name}</h1>
          <p>
            {step.ctx.first_name}, enter your 4-digit pass PIN to use <strong className="lp-money">{fmt(covers)}</strong> from your {categoryLabel[step.ctx.category]?.toLowerCase()} allowance
            {step.useAvailable && step.total > covers ? <> The other <strong className="lp-money">{fmt(step.total - covers)}</strong> is paid another way.</> : "."}
          </p>
          <div className="lp-pin" aria-label={`${pin.length} of 4 digits entered`} role="img">
            {[0, 1, 2, 3].map((i) => <span key={i} className={i < pin.length ? "on" : ""} />)}
          </div>
          <Keypad label="PIN keypad" onDigit={(d) => setPin((p) => (p + d).slice(0, 6))} onBack={() => setPin((p) => p.slice(0, -1))} />
          <div className="lp-actions">
            <GoabButton type="primary" disabled={pin.length < 4 || busy} onClick={() => charge(step.ctx, step.total, step.useAvailable)} testId="merchant-confirm">Confirm</GoabButton>
            <GoabButton type="tertiary" onClick={reset}>Cancel</GoabButton>
          </div>
          <p className="lp-help">The cashier never sees the PIN.</p>
        </section>
      );
    }
    case "approved": {
      // The letter's return shows that household's update, so offer it only after a sale on that same household's pass.
      const letterSale = !!journey && step.ctx.journey_match === true;
      return <Approved st={step} me={me} busy={busy} onVoid={() => voidSale(step)} onNext={() => { reset(); if (letterSale) { onLeaveJourney(); setManual(""); } }} onReturn={letterSale ? onReturn : undefined} otherHousehold={journey && !letterSale ? <OtherHousehold journey={journey} match={step.ctx.journey_match} /> : undefined} returnLabel={journey?.returnView === "desk" ? "Back to the service desk" : journey?.returnView === "resident" ? "See the household update" : "See the government update"} />;
    };
    case "declined": {
      const d = step.d;
      const canSplit = !!step.ctx && !!step.total && (d.reason === "insufficient" || d.reason === "over_cap") && (d.available_cents ?? 1) > 0;
      const retryPin = step.ctx && step.total && d.reason === "bad_pin";
      const retryNet = step.ctx && step.total && d.reason === "network";
      return (
        <section className="lp-stack" aria-labelledby="dec-h">
          <h1 id="dec-h">{retryNet ? "Check the payment result" : "Not approved"}</h1>
          <GoabCallout type="important" heading={d.message} ariaLive="assertive" testId="decline-message">
            <p><strong>You can say:</strong> “{d.say}”</p>
            <p><strong>What to do:</strong> {d.next}</p>
            {retryNet && <a href="/transactions">View transactions</a>}
            {d.attempts_remaining !== undefined && <p>{d.attempts_remaining} PIN {d.attempts_remaining === 1 ? "try" : "tries"} left.</p>}
          </GoabCallout>
          <div className="lp-actions">
            {canSplit && step.ctx && step.total && (
              <GoabButton type="primary" testId="merchant-use-available" onClick={() => { setPin(""); setStep({ s: "pin", ctx: { ...step.ctx!, available_cents: d.available_cents ?? step.ctx!.available_cents }, total: step.total!, useAvailable: true }); }}>
                Use {fmt(Math.min(d.available_cents ?? step.total, d.cap_cents ?? me.cap_cents, step.total))}, rest paid another way
              </GoabButton>
            )}
            {retryPin && <GoabButton type="primary" onClick={() => { setPin(""); setStep({ s: "pin", ctx: step.ctx!, total: step.total!, useAvailable: false }); }}>Try the PIN again</GoabButton>}
            {retryNet && <GoabButton type="primary" disabled={busy} onClick={() => charge(step.ctx!, step.total!, false)}>Try again</GoabButton>}
            <GoabButton type={canSplit || retryPin || retryNet ? "secondary" : "primary"} onClick={reset} testId="merchant-next">Next customer</GoabButton>
          </div>
        </section>
      );
    }
  }
}

function ReceiptDetails({ st, me, printable = false }: { st: Extract<Step, { s: "approved" }>; me: Me; printable?: boolean }) {
  const cat = categoryLabel[st.ctx.category]?.toLowerCase() ?? st.ctx.category;
  return <dl className="lp-dl">
    <dt>Store</dt><dd>{me.name}, {me.store}</dd>
    <dt>Cashier</dt><dd>{me.cashier}</dd>
    <dt>Total</dt><dd>{fmt(st.total)}</dd>
    <dt>Allowance covered</dt><dd data-testid={printable ? undefined : "merchant-covered"}>{fmt(st.r.covered_cents)}</dd>
    <dt>Customer pays another way</dt><dd>{fmt(st.r.pay_other_cents)}</dd>
    <dt>Left on {st.ctx.first_name}'s {cat} allowance</dt><dd data-testid={printable ? undefined : "merchant-remaining"}>{fmt(st.r.remaining_cents)}</dd>
    <dt>Receipt</dt><dd data-testid={printable ? undefined : "merchant-receipt"}>{st.r.receipt_no}</dd>
    <dt>Time</dt><dd>{time(st.r.at)}</dd>
  </dl>;
}

function OtherHousehold({ journey, match }: { journey: DispatchJourney; match?: boolean }) {
  return <GoabCallout type="information" emphasis="low" heading={match === false ? "A different household from the letter" : "Not matched to the letter"} testId="merchant-other-household">
    <p>{match === false ? "This is another household's pass" : "This pass could not be compared with the letter's pass"}, so its own allowance and balance are shown. The update for pass {journey.code} will not include this sale. Choose Next customer to check {journey.code} afterwards.</p>
  </GoabCallout>;
}

function Approved({ st, me, busy, onVoid, onNext, onReturn, returnLabel, otherHousehold }: { st: Extract<Step, { s: "approved" }>; me: Me; busy: boolean; onVoid: () => void; onNext: () => void; onReturn?: () => void; returnLabel: string; otherHousehold?: ReactNode }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = Math.max(0, Date.parse(st.r.void_deadline) - now);
  const mm = Math.floor(left / 60000), ss = String(Math.floor((left % 60000) / 1000)).padStart(2, "0");
  const cat = categoryLabel[st.ctx.category]?.toLowerCase() ?? st.ctx.category;
  if (st.voided !== undefined) {
    return (
      <section className="lp-stack" aria-labelledby="void-h">
        <h1 id="void-h">Sale voided (simulated)</h1>
        <GoabCallout type="information" heading={`${fmt(st.r.covered_cents)} went back to ${st.ctx.first_name}'s allowance`} ariaLive="polite">
          Receipt {st.r.receipt_no} is cancelled. {fmt(st.voided)} is now available for {cat}.
        </GoabCallout>
        <div className="lp-actions">{onReturn && <GoabButton onClick={onReturn}>{returnLabel}</GoabButton>}<GoabButton type={onReturn ? "secondary" : "primary"} onClick={onNext}>Next customer</GoabButton></div>
      </section>
    );
  }
  return (
    <section className="lp-stack" aria-labelledby="ok-h">
      <h1 id="ok-h">Approved (simulated)</h1>
      <GoabCallout type="success" heading={`${fmt(st.r.covered_cents)} covered by the ${cat} allowance`} ariaLive="polite" testId="merchant-approved">
        {st.r.pay_other_cents > 0 ? <>Collect <strong>{fmt(st.r.pay_other_cents)}</strong> another way.</> : "Nothing else to collect for this total."}
      </GoabCallout>
      {otherHousehold}
      <ReceiptDetails st={st} me={me} />
      <p className="lp-help">The store is paid by the program in a later settlement batch (simulated).</p>
      <div className="lp-actions">
        {onReturn && <GoabButton onClick={onReturn}>{returnLabel}</GoabButton>}
        <GoabButton type="secondary" leadingIcon="print" onClick={() => window.print()}>Print or save receipt</GoabButton>
        <GoabButton type={onReturn ? "secondary" : "primary"} onClick={onNext} testId="merchant-next">Next customer</GoabButton>
        {left > 0 && <GoabButton type="secondary" variant="destructive" disabled={busy} onClick={onVoid} testId="merchant-void">Void this sale ({mm}:{ss} left)</GoabButton>}
      </div>
      {createPortal(<article className="lp-print-root" aria-hidden="true">
        <h1>Lantern Pay receipt</h1>
        <p>Approved (simulated). No real money moved.</p>
        <ReceiptDetails st={st} me={me} printable />
      </article>, document.body)}
    </section>
  );
}

function usePolled<T>(url: string, ms: number): [T | null, string, () => void] {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => api<T>(url).then((d) => { setData(d); setErr(""); }, (x) => setErr((x as Error).message)), [url]);
  useEffect(() => {
    load();
    const t = setInterval(load, ms);
    return () => clearInterval(t);
  }, [load, ms]);
  return [data, err, load];
}

function Payable() {
  const [d, err] = usePolled<{ payable_cents: number; paid_cents: number; captured_cents: number; batches: { batch_id: string; total_cents: number; status: string; reference: string; created_at: string; redemption_ids: string[] }[] }>("/api/merchant/payable", 5000);
  return (
    <section className="lp-stack" aria-labelledby="pay-h">
      <h1 id="pay-h">Payable to you (simulated)</h1>
      <p>What the program owes your store for approved allowance sales. No real money moves in this prototype.</p>
      {err && <GoabCallout type="important" heading="Couldn't refresh">{err}</GoabCallout>}
      {d && (
        <>
          <div className="lp-cards">
            <div className="lp-card"><h2>Payable now</h2><p className="lp-big" data-testid="merchant-payable">{fmt(d.payable_cents)}</p></div>
            <div className="lp-card"><h2>Paid to date</h2><p className="lp-big">{fmt(d.paid_cents)}</p></div>
          </div>
          <h2>Settlement batches (simulated)</h2>
          {d.batches.length === 0 ? <p>No batches yet. The program office runs settlement.</p> : (
            <ul>{d.batches.map((b) => <li key={b.batch_id}>{b.reference}: {fmt(b.total_cents)}, {b.redemption_ids.length} sales, {b.status}</li>)}</ul>
          )}
        </>
      )}
    </section>
  );
}

function Transactions({ me }: { me: Me }) {
  const [d, err, reload] = usePolled<{ transactions: Tx[] }>("/api/merchant/transactions", 5000);
  const [selectedId, setSelectedId] = useState("");
  const trigger = useRef<HTMLButtonElement | null>(null);
  const selected = d?.transactions.find(t => t.redemption_id === selectedId);
  const closeReceipt = () => { setSelectedId(""); requestAnimationFrame(() => trigger.current?.focus()); };
  const voidTx = async (id: string) => {
    if (!confirm("Void this sale? The amount goes back to the customer's allowance.")) return;
    try { await api("/api/merchant/void", { body: { redemption_id: id } }); reload(); } catch (x) { alert((x as Error).message); }
  };
  const label: Record<string, string> = { captured: "Approved", declined: "Not approved", voided: "Voided" };
  const receipt = selected && <>
    <p>{label[selected.status] ?? selected.status} (simulated). No real money moved.</p>
    <dl className="lp-dl">
      <dt>Receipt</dt><dd>{selected.receipt_no}</dd>
      <dt>Store</dt><dd>{me.name}, {me.store}</dd>
      <dt>Cashier</dt><dd>{selected.cashier ?? "Not recorded"}</dd>
      <dt>Time</dt><dd>{time(selected.at)}</dd>
      <dt>Requested total</dt><dd>{selected.requested_cents === undefined ? "Not recorded" : fmt(selected.requested_cents)}</dd>
      <dt>Allowance covered</dt><dd>{fmt(selected.amount_cents)}</dd>
      <dt>Customer pays another way</dt><dd>{selected.requested_cents === undefined ? "Not recorded" : fmt(Math.max(0, selected.requested_cents - selected.amount_cents))}</dd>
    </dl>
    <p className="lp-help">{selected.status === "voided" ? "This sale was reversed. Its covered amount was returned to the allowance." : "This is the saved sale record. Current household balances may have changed since this receipt."}</p>
  </>;
  return (
    <section className="lp-stack" aria-labelledby="tx-h">
      <h1 id="tx-h">Transactions</h1>
      <p className="lp-sim">Your store's allowance sales (simulated). Pass references are pseudonymous.</p>
      {err && <GoabCallout type="important" heading="Couldn't refresh">{err}</GoabCallout>}
      <div className="lp-table-wrap">
        <table className="lp-table lp-transactions" data-testid="merchant-transactions">
          <thead><tr><th scope="col">Time</th><th scope="col">Result</th><th scope="col">Amount</th><th scope="col">Receipt</th><th scope="col">Cashier</th><th scope="col"><span className="lp-visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            {d?.transactions.map((t) => (
              <tr key={t.redemption_id}>
                <td data-label="Time">{time(t.at)}</td>
                <td data-label="Result">{label[t.status] ?? t.status}{t.decline_reason ? ` (${t.decline_reason.replace(/_/g, " ")})` : ""}</td>
                <td data-label="Amount" className="lp-money">{t.status === "declined" ? fmt(t.requested_cents ?? 0) : fmt(t.amount_cents)}</td>
                <td data-label="Receipt">{t.receipt_no ? <button type="button" className="lp-link-btn" aria-label={`View receipt ${t.receipt_no}`} onClick={e => { trigger.current = e.currentTarget; setSelectedId(t.redemption_id); }}>{t.receipt_no}</button> : "—"}</td>
                <td data-label="Cashier">{t.cashier ?? "Not recorded"}</td>
                <td data-label="Actions">{t.can_void && <button type="button" className="lp-link-btn" onClick={() => voidTx(t.redemption_id)}>Void</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {selected && <GoabModal open heading={`Receipt ${selected.receipt_no}`} maxWidth="40rem" onClose={closeReceipt}
        actions={<GoabButton type="secondary" leadingIcon="print" onClick={() => window.print()}>Print or save receipt</GoabButton>}>{receipt}</GoabModal>}
      {selected && createPortal(<article className="lp-print-root" aria-hidden="true"><h1>Lantern Pay receipt</h1>{receipt}</article>, document.body)}
    </section>
  );
}
