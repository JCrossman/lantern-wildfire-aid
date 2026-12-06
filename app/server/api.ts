import express, { type RequestHandler } from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { languages } from "./model.js";
import { held } from "./matcher.js";
import { composeReply, redirectReply, type UiLang } from "./conversation.js";
import { detectLanguage, offTopicReply, parseIntake, type AIConfig } from "./parser.js";
import { redact } from "./privacy.js";
import { createDispatchRouter, createDispatchService, DispatchError, type DispatchService } from "./dispatch.js";
import { appendAccessGrant, type Gate } from "./gate.js";
import { createLimiter, isGuess, LOGIN_FAILURE_LIMIT, LOGIN_WINDOW_MS, passcodeMatches } from "./security.js";
import { loadSeed, RecordLimitError, Store } from "./store.js";
import { translateMessage } from "./translation.js";

export const INTAKE_LIMIT_PER_ADDRESS = 30;
export const INTAKE_WINDOW_MS = 10 * 60_000;
export const AI_CALLS_PER_HOUR = 300;
/** How long a dispatch QR opened on another phone may skip the access token. */
export const HANDOFF_GRANT_SECONDS = 10 * 60;
interface Config {
  serviceSecret?: string; ai?: AIConfig; seedDir?: string; passUrl?: string; payUrl?: string; production?: boolean;
  /** Coordinator sign-in stays closed when this is not set. */
  coordinatorPasscode?: string;
  /** Intake messages one client address may send per 10 minutes. */
  intakeLimit?: number;
  /** AI parsing calls allowed per hour across all clients; beyond it intake uses the local rules. */
  aiCallsPerHour?: number;
  /** Emergency dispatch to Lantern Pass and Pay; publicUrl and handoff shape QR links opened on another device. */
  dispatch?: { service?: DispatchService; publicUrl?: string; handoff?: (url: string) => string };
  /** Site-wide access gate; it runs before every page, asset and API route. */
  gate?: Gate;
}
const intakeSchema = z.object({
  text: z.string().trim().min(3).max(6000), lang: z.enum(languages).optional(), channel: z.enum(["web", "sms", "email", "voice", "social", "facebook", "reddit", "whatsapp"]).default("web"),
  /** The newest chat reply when text is the whole conversation so far; absent when the person rewrote the details. */
  latest: z.string().trim().min(1).max(600).optional(),
});
const uiLang = (lang?: string): UiLang => lang === "fr" ? "fr" : "en";
const understood = (lang: string, summary: string) => ({ title: lang === "fr" ? "Voici ce que nous avons compris. Est-ce exact ?" : "Here is what we understood. Is this right?", summary, confirm_required: true });
const validSecret = (value: string | undefined, secret: string | undefined) =>
  !!secret && !!value && Buffer.byteLength(value) === Buffer.byteLength(secret) && timingSafeEqual(Buffer.from(value), Buffer.from(secret));

export function createApp(initialStore = new Store(), config: Config = {}) {
  let store = initialStore;
  const app = express();
  // Without a configured service, dispatch keeps its records in memory and talks to whatever Pass and Pay are configured.
  const dispatch = config.dispatch?.service ?? createDispatchService({ connections: { passUrl: config.passUrl, payUrl: config.payUrl, serviceSecret: config.serviceSecret } });
  const sessions = new Map<string, number>();
  const loginFailures = createLimiter({ limit: LOGIN_FAILURE_LIMIT, windowMs: LOGIN_WINDOW_MS });
  const intakes = createLimiter({ limit: config.intakeLimit ?? INTAKE_LIMIT_PER_ADDRESS, windowMs: INTAKE_WINDOW_MS });
  const aiCalls = createLimiter({ limit: config.aiCallsPerHour ?? AI_CALLS_PER_HOUR, windowMs: 60 * 60_000 });
  const takeAiCall = () => {
    if (aiCalls.retryAfter("all")) return false;
    aiCalls.hit("all");
    return true;
  };
  app.disable("x-powered-by");
  // Container Apps ingress is the one proxy in front of this service; req.ip is the address it saw.
  app.set("trust proxy", 1);
  const gate = config.gate;
  if (gate) app.use(gate.middleware);
  app.use(express.json({ limit: "12kb" }));
  app.use((req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store", "X-Frame-Options": "DENY" });
    if (req.method !== "GET" && req.get("origin") && new URL(req.get("origin")!).host !== req.get("host")) {
      res.status(403).json({ error: "This action must start from the Lantern app." }); return;
    }
    next();
  });
  const service: RequestHandler = (req, res, next) => {
    if (!validSecret(req.get("x-lantern-service-secret"), config.serviceSecret)) { res.status(401).json({ error: "A valid service credential is required." }); return; }
    next();
  };
  const staff: RequestHandler = (req, res, next) => {
    const token = req.headers.cookie?.split(";").map(v => v.trim()).find(v => v.startsWith("lantern_coordinator="))?.split("=")[1];
    if (!token || (sessions.get(token) ?? 0) < Date.now()) { res.status(401).json({ error: "Start a simulated coordinator session first." }); return; }
    next();
  };
  const owner: RequestHandler = (req, res, next) => {
    if (store.access.get(String(req.params.id)) !== req.get("x-lantern-intake-token") || !req.get("x-lantern-intake-token")) {
      res.status(403).json({ error: "This request belongs to another intake session." }); return;
    }
    next();
  };
  const intakeLimit: RequestHandler = (req, res, next) => {
    const key = req.ip ?? "unknown";
    const wait = intakes.retryAfter(key);
    if (wait) { res.set("Retry-After", String(wait)).status(429).json({ error: "Too many messages from this connection. Please wait a few minutes and try again." }); return; }
    intakes.hit(key);
    next();
  };
  app.get("/healthz", (_req, res) => {
    const records = dispatch.storage();
    res.json({ ok: true, service: "lantern-app", dispatch_records: records.kind, dispatch_records_healthy: records.healthy });
  });
  app.get("/favicon.ico", (_req, res) => res.status(204).end());
  app.get("/api/config", (_req, res) => res.json({
    ai_mode: config.ai?.endpoint && (config.ai?.key || config.ai?.clientId) && config.ai?.deployment ? "azure" : "rules",
    pass_url: config.passUrl ?? "http://localhost:4002", pay_url: config.payUrl ?? "http://localhost:4003",
    simulated: true,
  }));
  app.post("/api/coordinator/login", (req, res) => {
    if (!config.coordinatorPasscode) { res.status(503).json({ error: "Coordinator sign-in is not set up." }); return; }
    const address = req.ip ?? "unknown";
    const wait = loginFailures.retryAfter(address);
    if (wait) { res.set("Retry-After", String(wait)).status(429).json({ error: "Too many sign-in attempts. Please wait 15 minutes and try again." }); return; }
    if (!passcodeMatches(req.body?.passcode, config.coordinatorPasscode)) {
      if (isGuess(req.body?.passcode)) loginFailures.hit(address);
      res.status(401).json({ error: "That passcode did not match. Please try again." }); return;
    }
    for (const [key, expires] of sessions) if (expires < Date.now()) sessions.delete(key);
    if (sessions.size > 200) { res.status(429).json({ error: "Too many demo sessions. Please try again later." }); return; }
    const token = randomBytes(24).toString("hex");
    sessions.set(token, Date.now() + 4 * 60 * 60 * 1000);
    res.cookie("lantern_coordinator", token, { httpOnly: true, sameSite: "strict", secure: config.production, maxAge: 4 * 60 * 60 * 1000 });
    res.json({ role: "coordinator", simulated: true });
  });
  app.post("/api/intake", intakeLimit, async (req, res) => {
    const input = intakeSchema.parse(req.body);
    const ui = uiLang(input.lang);
    const result = await store.receive(input, { takeCall: takeAiCall, gate: true, replyLang: ui });
    // Outside Lantern's job: answer kindly, keep nothing and put nothing on the board.
    if (result.off_topic) { res.json(redirectReply(result.off_topic, detectLanguage(redact(input.text).text), input.lang ?? ui)); return; }
    const record = result.record!;
    // Another intake finishing at the record limit, or a reset, may have dropped this draft already.
    if (!store.records.includes(record)) { res.status(503).json({ error: "The demo is very busy and your message was not saved. Please send it again." }); return; }
    const token = randomBytes(24).toString("hex");
    store.access.set(record.id, token);
    res.status(201).json({
      ...record, intake_token: token, understood_card: understood(ui, record.summary_plain),
      reply: composeReply(record, { ack: result.reply_ack, stage: "first", lang: ui }),
    });
  });
  app.post("/api/intake/:id/confirm", owner, (req, res) => {
    const record = store.records.find(r => r.id === req.params.id);
    if (!record) { res.status(404).json({ error: "This request was not found." }); return; }
    record.confirmed = true;
    record.household_id ??= randomBytes(16).toString("hex");
    store.refresh();
    store.log("Intake confirmed by its holder", record.id);
    res.json({ record, matches: store.matches.filter(m => m.need_id === record.id || m.offer_id === record.id), outcome: store.outcome(record) });
  });
  app.get("/api/intake/:id/outcome", owner, (req, res) => {
    const record = store.records.find(r => r.id === req.params.id && r.confirmed);
    if (!record) { res.status(404).json({ error: "This request was not found." }); return; }
    res.json(store.outcome(record));
  });
  app.post("/api/intake/:id/matches/:matchId/agree", owner, (req, res) => {
    const record = store.records.find(r => r.id === req.params.id && r.confirmed);
    const match = store.matches.find(m => m.id === req.params.matchId && m.status !== "declined"
      && (m.need_id === record?.id || m.offer_id === record?.id));
    if (!record || !match) { res.status(404).json({ error: "This match is no longer available. Return to the coordinator to review this request." }); return; }
    if (match.status === "suggested") { res.status(409).json({ error: "The coordinator needs to ask both people first." }); return; }
    const side = match.need_id === record.id ? "need" : "offer";
    match.consent[side] = true;
    match.status = match.consent.need && match.consent.offer ? "confirmed" : "awaiting_consent";
    match.contact_sharing_authorized = match.status === "confirmed";
    store.log(`Intake holder recorded ${side} agreement (simulated)`, match.id);
    res.json(store.outcome(record));
  });
  app.post("/api/intake/:id/correct", owner, intakeLimit, async (req, res) => {
    const record = store.records.find(r => r.id === req.params.id);
    if (!record) { res.status(404).json({ error: "This request was not found." }); return; }
    if (store.matches.some(m => (m.need_id === record.id || m.offer_id === record.id) && (m.status === "confirmed" || m.status === "awaiting_consent"))) {
      res.status(409).json({ error: "A coordinator must release the existing reservation before changing these details." }); return;
    }
    const input = intakeSchema.parse(req.body);
    const ui = uiLang(input.lang);
    // An unrelated reply mid-conversation changes nothing; the earlier details stay as they were.
    const offTopic = offTopicReply(redact(input.latest ?? input.text).text);
    if (offTopic) { res.json(redirectReply(offTopic, detectLanguage(redact(input.latest ?? input.text).text), input.lang ?? ui)); return; }
    const owning = store;
    const release = owning.hold(record.id);
    const previousFlag = record.safety_flag;
    // Hold the draft until the change is saved: another intake must not drop it in between.
    try {
      const result = await parseIntake(input.text, input.lang, owning.ai, takeAiCall, { latest: input.latest, replyLang: ui });
      // A scenario reload while the message was being read replaced the store that held this draft.
      if (store !== owning) { res.status(404).json({ error: "This request was not found." }); return; }
      Object.assign(record, result.parsed, { redacted_text: result.redacted.text, pii_redacted: result.redacted.changed, parser_mode: result.mode, confirmed: false, human_reviewed: false });
      store.refresh();
      res.json({
        ...record, understood_card: understood(ui, record.summary_plain),
        reply: composeReply(record, { ack: result.reply_ack, stage: input.latest ? "reply" : "edit", lang: ui, previousFlag }),
      });
    } finally { release(); }
  });
  app.get("/api/board", staff, (_req, res) => res.json(store.board()));
  app.get("/api/records/:id/translation", staff, async (req, res) => {
    const record = store.records.find(r => r.id === req.params.id && r.confirmed);
    if (!record) { res.status(404).json({ error: "Record not found." }); return; }
    const result = await translateMessage(record.redacted_text, store.ai, takeAiCall);
    res.status(result.status === "unavailable" ? 503 : 200).json(result);
  });
  app.post("/api/records/:id/review", staff, (req, res) => {
    const { note } = z.object({ note: z.string().trim().min(10).max(400) }).parse(req.body);
    const record = store.records.find(r => r.id === req.params.id && r.confirmed);
    if (!record) { res.status(404).json({ error: "Record not found." }); return; }
    record.human_reviewed = true;
    store.log("Coordinator completed a manual safety check (simulated)", record.id);
    // Free-text notes can contain personal data; keep only the action, never the note.
    void note;
    store.refresh();
    res.json({ record, message: held(record) ? "Manual check recorded. Suspected fraud and instruction attacks stay held from matching; handle them directly." : "Manual check recorded. Matching constraints still apply." });
  });
  app.post("/api/records/:id/demo-counterpart", staff, (req, res) => {
    const { aid } = z.object({ aid: z.enum(["transportation", "accessible_transport", "accommodation"]) }).parse(req.body);
    const record = store.records.find(r => r.id === req.params.id && r.confirmed && !r.demo_for);
    if (!record) { res.status(404).json({ error: "This confirmed request was not found." }); return; }
    if (held(record) || (record.needs_human_review && !record.human_reviewed)) {
      res.status(409).json({ error: "Complete the human check first. Held messages cannot enter matching." }); return;
    }
    if (!record.aid_types.includes(aid) || record.direction === "info" || !record.region_to
      || (aid !== "accommodation" && !record.region_from) || record.quantity.people > 8 || record.quantity.pets > 4) {
      res.status(409).json({ error: "This request is outside the small walkthrough example. Keep its constraints and prepare a reception handoff instead." }); return;
    }
    const existing = store.matches.find(m => m.status !== "declined" && m.aid_type === aid && (m.need_id === record.id || m.offer_id === record.id));
    if (!existing) {
      store.addDemoCounterpart(record, aid);
      store.log("Coordinator explicitly added a fictional walkthrough counterpart", record.id);
    }
    res.json(store.outcome(record));
  });
  app.post("/api/matches/:id/request", staff, (req, res) => {
    const match = store.matches.find(m => m.id === req.params.id && m.status !== "declined");
    if (!match) { res.status(404).json({ error: "This suggestion is no longer available. Refresh the request." }); return; }
    if (match.status === "suggested") {
      match.status = "awaiting_consent";
      store.log("Coordinator asked both people in the walkthrough; no messages sent", match.id);
    }
    res.json(match);
  });
  app.post("/api/matches/:id/accept", staff, (req, res) => {
    const { side } = z.object({ side: z.enum(["need", "offer"]) }).parse(req.body);
    const match = store.matches.find(m => m.id === req.params.id && m.status !== "declined");
    if (!match) { res.status(404).json({ error: "Match not found." }); return; }
    match.consent[side] = true;
    match.status = match.consent.need && match.consent.offer ? "confirmed" : "awaiting_consent";
    match.contact_sharing_authorized = match.status === "confirmed";
    store.log(`Coordinator recorded ${side} consent (simulated)`, match.id);
    res.json({ ...match, message: match.contact_sharing_authorized ? "Both sides agreed. Arrange a safe handoff outside this demo; no contact details are stored." : "Waiting for the other person to agree. No contact details are shared." });
  });
  app.post("/api/matches/:id/decline", staff, (req, res) => {
    const match = store.matches.find(m => m.id === req.params.id);
    if (!match) { res.status(404).json({ error: "Match not found." }); return; }
    match.status = "declined"; match.consent = { need: false, offer: false }; match.contact_sharing_authorized = false;
    store.log("Coordinator declined a match", match.id);
    store.refresh(); res.json({ ok: true });
  });
  app.post("/api/matches/:id/override", staff, (req, res) => {
    z.object({ reason: z.string().trim().min(10).max(400) }).parse(req.body);
    const match = store.matches.find(m => m.id === req.params.id && m.status !== "declined");
    if (!match) { res.status(404).json({ error: "Match not found." }); return; }
    match.coordinator_override = "Coordinator requested assisted handoff; both consents are still required.";
    store.log("Coordinator requested assisted handoff", match.id);
    res.json(match);
  });
  app.get("/api/households/:id/summary", service, (req, res) => {
    const summary = store.summary(String(req.params.id));
    if (!summary) { res.status(404).json({ error: "Household not found." }); return; }
    res.json(summary);
  });
  const reset: RequestHandler = async (_req, res) => {
    const nextStore = await loadSeed(new Store(config.ai), config.seedDir);
    store = nextStore;
    res.json(store.board());
  };
  app.post("/api/ingest/seed", staff, reset);
  app.post("/api/admin/reset", service, reset);
  const handoff = config.dispatch?.handoff ?? (gate ? (url: string) => appendAccessGrant(url, gate.issueGrant(url, HANDOFF_GRANT_SECONDS)) : undefined);
  app.use("/api/dispatch", createDispatchRouter({ publicUrl: config.dispatch?.publicUrl, service: dispatch, handoff }));
  app.get("/api/internal/dispatch/households/:id/letter", service, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const link = await dispatch.residentLink(String(req.params.id));
    if (!link) { res.status(404).json({ error: "This household has no dispatch letter." }); return; }
    res.json(link);
  });
  app.use("/api", (_req, res) => res.status(404).json({ error: "Endpoint not found." }));
  const staticDir = fileURLToPath(new URL("../dist/client", import.meta.url));
  app.use(express.static(staticDir));
  app.get("/{*path}", (_req, res) => res.sendFile("index.html", { root: staticDir }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof DispatchError) { res.status(error.status).json({ error: error.message }); return; }
    if (error instanceof z.ZodError) { res.status(400).json({ error: "Check the details and try again.", fields: error.issues.map(i => i.path.join(".")) }); return; }
    if (error instanceof RecordLimitError) { res.status(503).json({ error: error.message }); return; }
    if (error instanceof SyntaxError) { res.status(400).json({ error: "Send a valid JSON request." }); return; }
    console.error("Request failed.", error instanceof Error ? error.name : "Unknown error");
    res.status(500).json({ error: "We could not complete that step. Please try again or ask a coordinator." });
  });
  return app;
}
