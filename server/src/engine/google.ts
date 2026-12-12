/* Google integration layer — Gemini (Generative Language API) + Document AI.
   Server-side only. Secrets come from server environment variables and are
   never returned to the client, logged, or stored in the database.

   Honesty contract:
   - With no credentials configured every function reports "not configured"
     and makes NO network call. Callers fall back to the existing runtime
     inference / deterministic extraction, so the demo never degrades.
   - "Connected" is only ever reported after a real Google API call succeeds.
   - Gemini reads and reasons only. It never calculates accounting/tax
     amounts, posts journals, or approves anything — the deterministic
     engine and the human approval gate remain authoritative.
   - Document AI entities are mapped as returned; missing dates/totals stay
     missing (null) and route to human review. Nothing is invented.

   Configuration (server environment, see .env.example / GOOGLE-INTEGRATION.md):
     GEMINI_API_KEY                  Gemini API key (AI Studio, event project)
     GEMINI_MODEL                    optional, default "gemini-3.5-flash-lite"
                                     (gemini-2.5-flash returns 404 for new
                                     users — verified live 2026-12-12; the API
                                     itself recommends gemini-3.5-flash-lite)
     GOOGLE_CLOUD_PROJECT            GCP project id (non-secret)
     GOOGLE_CLOUD_LOCATION           Document AI location, default "us"
     DOCUMENT_AI_PROCESSOR_ID        Invoice Parser processor id (non-secret)
     GOOGLE_SERVICE_ACCOUNT_JSON     service-account key JSON (SECRET), or
     GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY

   The Muse artifact runtime exposes no secret-store API on Ctx (checked
   against the SDK server contract: db/blobs/viewer/agent/inference/tool/
   emit/invalidateQueries/executePrivileged — no connector, credential or
   secret member), so environment variables injected by the hosting
   environment are the supported server-side config mechanism. In a
   standalone deployment these come from Secret Manager / the host's secret
   store — never from the frontend.

   Update 2026-12-12: the owner's Gemini API key IS connected in Muse secure
   storage as the custom.gemini connector and was live-verified externally
   (real generateContent + structured invoice extraction with
   gemini-3.5-flash-lite). The artifact runtime cannot read that Muse-stored
   credential — there is no connector-credential API for actions — so this
   in-app adapter remains credentials-required until GEMINI_API_KEY is set
   in the server environment of a deployment. The UI and docs state exactly
   that; the in-app Test button claims a live call only when it made one. */

import { validateAskAnswer, type AskAnswer } from "./ask";

export type GoogleEnv = Record<string, string | undefined>;
export type FetchFn = typeof fetch;

/** Default Gemini model. Live-verified 2026-12-12 against the real API:
    gemini-2.5-flash returns 404 ("no longer available to new users") and the
    API recommends gemini-3.5-flash-lite, which succeeded for generateContent
    and structured invoice extraction. Never default to a model that 404s. */
export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

export class GoogleNotConfiguredError extends Error {
  readonly missing: string[];
  constructor(service: string, missing: string[]) {
    super(`${service} is not configured (missing ${missing.join(", ")}). No Google API call was made.`);
    this.name = "GoogleNotConfiguredError";
    this.missing = missing;
  }
}

export class GoogleApiError extends Error {
  readonly status: number;
  constructor(service: string, status: number, detail: string) {
    super(`${service} API call failed (HTTP ${status})${detail ? `: ${detail}` : ""}`);
    this.name = "GoogleApiError";
    this.status = status;
  }
}

/** Strip anything that looks like a credential from an error string. */
export function sanitizeGoogleError(raw: string): string {
  return raw
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[redacted-api-key]")
    .replace(/ya29\.[0-9A-Za-z._-]+/g, "[redacted-access-token]")
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, "[redacted-private-key]")
    .replace(/"private_key"\s*:\s*"[^"]*"/g, '"private_key":"[redacted]"')
    .slice(0, 300);
}

export interface GeminiConfig { apiKey: string; model: string }
export interface DocumentAiConfig {
  project: string; location: string; processorId: string;
  serviceAccount: { clientEmail: string; privateKeyPem: string };
}
export interface GoogleConfig {
  gemini: GeminiConfig | null;
  geminiMissing: string[];
  documentAi: DocumentAiConfig | null;
  documentAiMissing: string[];
}

const clean = (v: string | undefined) => (v ?? "").trim();

export function readGoogleConfig(env: GoogleEnv): GoogleConfig {
  const apiKey = clean(env.GEMINI_API_KEY);
  const geminiMissing = apiKey ? [] : ["GEMINI_API_KEY"];
  const gemini = apiKey
    ? { apiKey, model: clean(env.GEMINI_MODEL) || DEFAULT_GEMINI_MODEL }
    : null;

  const project = clean(env.GOOGLE_CLOUD_PROJECT);
  const location = clean(env.GOOGLE_CLOUD_LOCATION) || "us";
  const processorId = clean(env.DOCUMENT_AI_PROCESSOR_ID);
  let clientEmail = clean(env.GOOGLE_SERVICE_ACCOUNT_EMAIL);
  let privateKeyPem = clean(env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY).replace(/\\n/g, "\n");
  const saJson = clean(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  if (saJson && (!clientEmail || !privateKeyPem)) {
    try {
      const parsed = JSON.parse(saJson) as { client_email?: unknown; private_key?: unknown };
      if (typeof parsed.client_email === "string") clientEmail = parsed.client_email.trim();
      if (typeof parsed.private_key === "string") privateKeyPem = parsed.private_key.trim();
    } catch { /* malformed JSON counts as not configured, never echoed */ }
  }
  const documentAiMissing: string[] = [];
  if (!project) documentAiMissing.push("GOOGLE_CLOUD_PROJECT");
  if (!processorId) documentAiMissing.push("DOCUMENT_AI_PROCESSOR_ID");
  if (!clientEmail || !privateKeyPem)
    documentAiMissing.push("GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY)");
  const documentAi = documentAiMissing.length === 0
    ? { project, location, processorId, serviceAccount: { clientEmail, privateKeyPem } }
    : null;
  return { gemini, geminiMissing, documentAi, documentAiMissing };
}

/** Read config from the server process environment (never the client). */
export function googleConfigFromProcessEnv(): GoogleConfig {
  const proc = (globalThis as { process?: { env?: GoogleEnv } }).process;
  return readGoogleConfig(proc?.env ?? {});
}

/** Public, secret-free status for the UI / connector registry. */
export function googlePublicStatus(cfg: GoogleConfig) {
  return {
    gemini: {
      configured: cfg.gemini !== null,
      model: cfg.gemini?.model ?? DEFAULT_GEMINI_MODEL,
      missing: cfg.geminiMissing,
    },
    documentAi: {
      configured: cfg.documentAi !== null,
      project: cfg.documentAi?.project ?? "",
      location: cfg.documentAi?.location ?? "us",
      processorIdLast4: cfg.documentAi ? cfg.documentAi.processorId.slice(-4) : "",
      missing: cfg.documentAiMissing,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Shared extraction shape (matches the document-review workspace)     */
/* ------------------------------------------------------------------ */

export interface ExtractedDocument {
  vendor: string;
  total: number | null;
  date: string | null;
  kind: "income" | "expense";
  description: string;
  confidence: number; // 0-100
  invoiceNo: string;
  currency: string;
  subtotal: number | null;
  taxAmount: number | null;
  docType: "invoice" | "receipt" | "bank_statement" | "tax_document" | "payroll" | "other";
  lineItems: { description: string; amount: number }[];
}

const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const strOr = (v: unknown, fallback = ""): string =>
  typeof v === "string" ? v.trim() : fallback;
const clampConfidence = (v: unknown): number => {
  const n = typeof v === "number" && Number.isFinite(v) ? v : 0;
  // Accept both 0-1 and 0-100 scales; normalise to 0-100.
  const pct = n > 0 && n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(100, Math.round(pct)));
};
const DOC_TYPES = ["invoice", "receipt", "bank_statement", "tax_document", "payroll", "other"] as const;

/** Strict local validation of a model-produced extraction object. */
export function validateExtractedDocument(raw: unknown): ExtractedDocument {
  if (!raw || typeof raw !== "object") throw new Error("Extraction result was not an object.");
  const o = raw as Record<string, unknown>;
  const dateRaw = strOr(o.date);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : null;
  const lineItemsRaw = Array.isArray(o.lineItems) ? o.lineItems : [];
  return {
    vendor: strOr(o.vendor) || "Unknown vendor",
    total: numOrNull(o.total),
    date,
    kind: o.kind === "income" ? "income" : "expense",
    description: strOr(o.description).slice(0, 300),
    confidence: clampConfidence(o.confidence),
    invoiceNo: strOr(o.invoiceNo).slice(0, 80),
    currency: (strOr(o.currency) || "PKR").slice(0, 8).toUpperCase(),
    subtotal: numOrNull(o.subtotal),
    taxAmount: numOrNull(o.taxAmount),
    docType: (DOC_TYPES as readonly string[]).includes(strOr(o.docType))
      ? (strOr(o.docType) as ExtractedDocument["docType"]) : "other",
    lineItems: lineItemsRaw.slice(0, 50).flatMap(item => {
      if (!item || typeof item !== "object") return [];
      const li = item as Record<string, unknown>;
      const amount = numOrNull(li.amount);
      const description = strOr(li.description);
      return amount !== null && description ? [{ description: description.slice(0, 200), amount }] : [];
    }),
  };
}

/* ------------------------------------------------------------------ */
/* HTTP helper: timeout + bounded retry on 429/5xx                     */
/* ------------------------------------------------------------------ */

export interface GoogleCallOptions {
  fetchFn?: FetchFn;
  timeoutMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

async function googleFetch(
  service: string, url: string, init: RequestInit, opts: GoogleCallOptions,
): Promise<Response> {
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxRetries = opts.maxRetries ?? 2;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, { ...init, signal: controller.signal });
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        await sleep(400 * 2 ** attempt);
        continue;
      }
      return res;
    } catch (e) {
      lastError = e;
      if (attempt < maxRetries) { await sleep(400 * 2 ** attempt); continue; }
    } finally {
      clearTimeout(timer);
    }
  }
  const msg = lastError instanceof Error ? lastError.message : String(lastError);
  throw new GoogleApiError(service, 0, sanitizeGoogleError(
    /abort/i.test(msg) ? `request timed out after ${timeoutMs}ms` : msg));
}

async function readErrorDetail(res: Response): Promise<string> {
  try {
    const body = await res.text();
    try {
      const parsed = JSON.parse(body) as { error?: { message?: unknown } };
      if (typeof parsed.error?.message === "string")
        return sanitizeGoogleError(parsed.error.message);
    } catch { /* fall through to raw body */ }
    return sanitizeGoogleError(body);
  } catch { return ""; }
}

/* ------------------------------------------------------------------ */
/* Gemini adapter (Generative Language API, API-key auth)              */
/* ------------------------------------------------------------------ */

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_GUARDRAIL =
  "You are FinPilot's reading/reasoning layer. You only extract, classify and explain. " +
  "You never calculate accounting or tax amounts, never post journals and never approve anything; " +
  "a deterministic engine calculates and a human approves. Never invent a date, total or vendor " +
  "that is not present in the input — use null and lower your confidence instead.";

interface GeminiPart { text?: string; inlineData?: { mimeType: string; data: string } }

export function buildGeminiRequest(prompt: string, inline?: { mimeType: string; dataBase64: string }) {
  const parts: GeminiPart[] = [{ text: prompt }];
  if (inline) parts.push({ inlineData: { mimeType: inline.mimeType, data: inline.dataBase64 } });
  return {
    systemInstruction: { parts: [{ text: GEMINI_GUARDRAIL }] },
    contents: [{ role: "user", parts }],
    generationConfig: { temperature: 0, responseMimeType: "application/json" },
  };
}

/** Extract the model's JSON text from a generateContent response payload. */
export function parseGeminiJsonResponse(payload: unknown): unknown {
  const p = payload as {
    candidates?: { content?: { parts?: { text?: unknown }[] }; finishReason?: unknown }[];
    promptFeedback?: { blockReason?: unknown };
  } | null;
  const block = p?.promptFeedback?.blockReason;
  if (typeof block === "string" && block)
    throw new GoogleApiError("Gemini", 200, `request blocked by safety filters (${block})`);
  const candidate = p?.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .map(part => (typeof part.text === "string" ? part.text : "")).join("").trim();
  if (!text)
    throw new GoogleApiError("Gemini", 200,
      `empty response${typeof candidate?.finishReason === "string" ? ` (finishReason ${candidate.finishReason})` : ""}`);
  const jsonText = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(jsonText) as unknown; }
  catch { throw new GoogleApiError("Gemini", 200, "response was not valid JSON; discarded, nothing was posted"); }
}

async function geminiGenerateJson(
  cfg: GeminiConfig, prompt: string,
  inline: { mimeType: string; dataBase64: string } | undefined,
  opts: GoogleCallOptions,
): Promise<unknown> {
  const res = await googleFetch("Gemini",
    `${GEMINI_BASE}/models/${encodeURIComponent(cfg.model)}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey },
      body: JSON.stringify(buildGeminiRequest(prompt, inline)),
    }, opts);
  if (!res.ok) throw new GoogleApiError("Gemini", res.status, await readErrorDetail(res));
  return parseGeminiJsonResponse(await res.json().catch(() => null));
}

export async function geminiExtractDocument(
  cfg: GoogleConfig,
  input: { name: string; text: string; inline?: { mimeType: string; dataBase64: string } },
  opts: GoogleCallOptions = {},
): Promise<ExtractedDocument> {
  if (!cfg.gemini) throw new GoogleNotConfiguredError("Gemini", cfg.geminiMissing);
  const prompt =
    `Extract structured data from this financial document. File: ${input.name}. ` +
    `Text: ${input.text || "(see attached file)"}. ` +
    "Return a JSON object with fields: vendor (string), total (gross amount as a positive number, or null if not clearly present), " +
    "date (YYYY-MM-DD only if printed on the document, otherwise null), kind (\"expense\" for vendor bills, \"income\" for sales invoices we issued), " +
    "description (short string), confidence (your honest 0-100 extraction confidence), invoiceNo (string, \"\" if absent), " +
    "currency (ISO code printed on the document, default PKR), subtotal (number or null), taxAmount (number or null), " +
    "docType (one of invoice, receipt, bank_statement, tax_document, payroll, other), " +
    "lineItems (array of {description, amount}, only if printed). " +
    "Copy amounts exactly as printed; do not compute or adjust them.";
  const raw = await geminiGenerateJson(cfg.gemini, prompt, input.inline, opts);
  return validateExtractedDocument(raw);
}

export type DeptKey = "accounting" | "tax" | "audit" | "fpa" | "compliance" | "forensic";
const DEPT_KEYS: DeptKey[] = ["accounting", "tax", "audit", "fpa", "compliance", "forensic"];

export function validateClassification(raw: unknown): { departments: DeptKey[]; intent: string } {
  if (!raw || typeof raw !== "object") throw new Error("Classification result was not an object.");
  const o = raw as Record<string, unknown>;
  const departments = (Array.isArray(o.departments) ? o.departments : [])
    .filter((d): d is DeptKey => typeof d === "string" && (DEPT_KEYS as string[]).includes(d));
  if (!departments.length) throw new Error("Classification returned no valid department.");
  return { departments: [...new Set(departments)], intent: strOr(o.intent).slice(0, 200) };
}

export async function geminiClassifyInstruction(
  cfg: GoogleConfig, instruction: string, opts: GoogleCallOptions = {},
): Promise<{ departments: DeptKey[]; intent: string }> {
  if (!cfg.gemini) throw new GoogleNotConfiguredError("Gemini", cfg.geminiMissing);
  const raw = await geminiGenerateJson(cfg.gemini,
    `Classify which finance departments this instruction needs. Instruction: "${instruction}". ` +
    `Departments: ${DEPT_KEYS.join(", ")}. Return a JSON object {departments: [...], intent: "..."} ` +
    "with only departments genuinely required.", undefined, opts);
  return validateClassification(raw);
}

export function validateExplanation(raw: unknown): { explanation: string; suggestedNextStep: string; caution: string } {
  if (!raw || typeof raw !== "object") throw new Error("Explanation result was not an object.");
  const o = raw as Record<string, unknown>;
  const explanation = strOr(o.explanation);
  if (!explanation) throw new Error("Explanation was empty.");
  return {
    explanation: explanation.slice(0, 1200),
    suggestedNextStep: strOr(o.suggestedNextStep).slice(0, 400),
    caution: strOr(o.caution).slice(0, 400),
  };
}

export async function geminiExplainFinding(
  cfg: GoogleConfig,
  finding: { dept: string; severity: string; title: string; detail: string; evidence: string; confidence: number },
  opts: GoogleCallOptions = {},
): Promise<{ explanation: string; suggestedNextStep: string; caution: string }> {
  if (!cfg.gemini) throw new GoogleNotConfiguredError("Gemini", cfg.geminiMissing);
  const raw = await geminiGenerateJson(cfg.gemini,
    "Explain this finance audit/forensic finding in plain language for a business owner. " +
    "A statistical flag is not proof of fraud or error. Do not invent amounts or facts beyond the evidence given. " +
    `Department: ${finding.dept}. Severity: ${finding.severity}. Confidence: ${finding.confidence}%. ` +
    `Title: ${finding.title}. Detail: ${finding.detail}. Evidence: ${finding.evidence}. ` +
    "Return a JSON object {explanation, suggestedNextStep, caution}.", undefined, opts);
  return validateExplanation(raw);
}

/** Ask Gemini: answer a finance question grounded in a deterministic
    context pack (see engine/ask.ts). Explanation only — the prompt forbids
    inventing/recalculating amounts and any posting/approving/filing. */
export async function geminiAskQuestion(
  cfg: GoogleConfig, prompt: string, opts: GoogleCallOptions = {},
): Promise<AskAnswer> {
  if (!cfg.gemini) throw new GoogleNotConfiguredError("Gemini", cfg.geminiMissing);
  const raw = await geminiGenerateJson(cfg.gemini, prompt, undefined, opts);
  return validateAskAnswer(raw);
}

/** Real connectivity check: fetch the configured model's metadata (no generation, no cost). */
export async function geminiHealthCheck(
  cfg: GoogleConfig, opts: GoogleCallOptions = {},
): Promise<{ model: string; displayName: string }> {
  if (!cfg.gemini) throw new GoogleNotConfiguredError("Gemini", cfg.geminiMissing);
  const res = await googleFetch("Gemini",
    `${GEMINI_BASE}/models/${encodeURIComponent(cfg.gemini.model)}`,
    { method: "GET", headers: { "x-goog-api-key": cfg.gemini.apiKey } }, opts);
  if (!res.ok) throw new GoogleApiError("Gemini", res.status, await readErrorDetail(res));
  const body = await res.json().catch(() => null) as { name?: unknown; displayName?: unknown } | null;
  return {
    model: cfg.gemini.model,
    displayName: typeof body?.displayName === "string" ? body.displayName : cfg.gemini.model,
  };
}

/* ------------------------------------------------------------------ */
/* Document AI adapter (Invoice Parser, service-account OAuth)         */
/* ------------------------------------------------------------------ */

const b64url = (bytes: Uint8Array): string => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64urlText = (s: string) => b64url(new TextEncoder().encode(s));

export function buildServiceAccountJwtClaims(clientEmail: string, nowSeconds: number, scope: string) {
  return {
    iss: clientEmail, scope, aud: "https://oauth2.googleapis.com/token",
    iat: nowSeconds, exp: nowSeconds + 3600,
  };
}

async function signServiceAccountJwt(
  sa: { clientEmail: string; privateKeyPem: string }, scope: string,
): Promise<string> {
  const header = b64urlText(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64urlText(JSON.stringify(
    buildServiceAccountJwtClaims(sa.clientEmail, Math.floor(Date.now() / 1000), scope)));
  const signingInput = `${header}.${claims}`;
  const pemBody = sa.privateKeyPem
    .replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  let keyBytes: Uint8Array;
  try {
    const bin = atob(pemBody);
    keyBytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  } catch { throw new GoogleApiError("Document AI", 0, "service-account private key is not valid PEM/base64"); }
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("pkcs8", keyBytes.buffer as ArrayBuffer,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  } catch {
    throw new GoogleApiError("Document AI", 0,
      "service-account private key could not be imported (expected PKCS#8 PEM from the Google Cloud key file)");
  }
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key,
    new TextEncoder().encode(signingInput).buffer as ArrayBuffer);
  return `${signingInput}.${b64url(new Uint8Array(signature))}`;
}

const tokenCache = new Map<string, { token: string; expiresAtMs: number }>();

export async function getGoogleAccessToken(
  sa: { clientEmail: string; privateKeyPem: string },
  opts: GoogleCallOptions = {},
  scope = "https://www.googleapis.com/auth/cloud-platform",
): Promise<string> {
  const cacheKey = `${sa.clientEmail}|${scope}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now() + 60_000) return cached.token;
  const jwt = await signServiceAccountJwt(sa, scope);
  const res = await googleFetch("Google OAuth", "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt,
    }).toString(),
  }, opts);
  if (!res.ok) throw new GoogleApiError("Google OAuth", res.status, await readErrorDetail(res));
  const body = await res.json().catch(() => null) as
    { access_token?: unknown; expires_in?: unknown } | null;
  if (typeof body?.access_token !== "string" || !body.access_token)
    throw new GoogleApiError("Google OAuth", 200, "token response contained no access_token");
  const ttlMs = (typeof body.expires_in === "number" ? body.expires_in : 3600) * 1000;
  tokenCache.set(cacheKey, { token: body.access_token, expiresAtMs: Date.now() + ttlMs });
  return body.access_token;
}

export interface DocumentAiEntityEvidence { type: string; mentionText: string; confidence: number }

interface DocAiEntity {
  type?: unknown; mentionText?: unknown; confidence?: unknown;
  normalizedValue?: {
    moneyValue?: { units?: unknown; nanos?: unknown; currencyCode?: unknown };
    dateValue?: { year?: unknown; month?: unknown; day?: unknown };
    text?: unknown;
  };
  properties?: DocAiEntity[];
}

function entityMoney(e: DocAiEntity | undefined): number | null {
  const mv = e?.normalizedValue?.moneyValue;
  if (mv && (typeof mv.units === "string" || typeof mv.units === "number")) {
    const units = Number(mv.units);
    const nanos = typeof mv.nanos === "number" ? mv.nanos : 0;
    if (Number.isFinite(units)) return Math.abs(units + nanos / 1e9);
  }
  const text = typeof e?.mentionText === "string" ? e.mentionText : "";
  const m = text.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function entityDate(e: DocAiEntity | undefined): string | null {
  const dv = e?.normalizedValue?.dateValue;
  if (dv && typeof dv.year === "number" && typeof dv.month === "number" && typeof dv.day === "number") {
    const pad = (n: number) => String(n).padStart(2, "0");
    const iso = `${dv.year}-${pad(dv.month)}-${pad(dv.day)}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  }
  const text = typeof e?.mentionText === "string" ? e.mentionText.trim() : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

/** Map a Document AI `document` payload (Invoice Parser entities) into the
    review-workspace shape. Pure function — unit-tested with fixture payloads
    labelled as fixtures, never presented as a live call. */
export function mapDocumentAiDocument(document: unknown): {
  extracted: ExtractedDocument; entities: DocumentAiEntityEvidence[]; ocrTextChars: number;
} {
  const doc = (document && typeof document === "object" ? document : {}) as {
    text?: unknown; entities?: unknown;
  };
  const entities = (Array.isArray(doc.entities) ? doc.entities : []) as DocAiEntity[];
  const byType = (type: string) => entities.find(e => e.type === type);
  const evidence: DocumentAiEntityEvidence[] = entities.slice(0, 60).map(e => ({
    type: typeof e.type === "string" ? e.type : "unknown",
    mentionText: (typeof e.mentionText === "string" ? e.mentionText : "").slice(0, 160),
    confidence: clampConfidence(e.confidence),
  }));

  const supplier = byType("supplier_name");
  const totalEnt = byType("total_amount");
  const dateEnt = byType("invoice_date") ?? byType("due_date");
  const currencyEnt = byType("currency");
  const currency = (strOr(currencyEnt?.normalizedValue?.text) ||
    strOr(currencyEnt?.mentionText) || "PKR").slice(0, 8).toUpperCase();

  const lineItems = entities.filter(e => e.type === "line_item").slice(0, 50).flatMap(item => {
    const props = Array.isArray(item.properties) ? item.properties : [];
    const desc = props.find(p => p.type === "line_item/description");
    const amountEnt = props.find(p => p.type === "line_item/amount");
    const amount = entityMoney(amountEnt);
    const description = strOr(desc?.mentionText) || strOr(item.mentionText);
    return amount !== null && description
      ? [{ description: description.slice(0, 200), amount }] : [];
  });

  // Confidence: mean of the key entities actually returned; missing keys
  // pull the score down so uncertain extractions route to human review.
  const keyConfidences = [supplier, totalEnt, dateEnt]
    .map(e => (e ? clampConfidence(e.confidence) : 0));
  const confidence = Math.round(keyConfidences.reduce((a, b) => a + b, 0) / keyConfidences.length);

  const vendor = strOr(supplier?.mentionText) || "Unknown vendor";
  return {
    extracted: {
      vendor,
      total: entityMoney(totalEnt),
      date: entityDate(dateEnt),
      kind: "expense",
      description: lineItems[0]?.description ?? `Invoice — ${vendor}`,
      confidence,
      invoiceNo: strOr(byType("invoice_id")?.mentionText).slice(0, 80),
      currency,
      subtotal: entityMoney(byType("net_amount")),
      taxAmount: entityMoney(byType("total_tax_amount")),
      docType: "invoice",
      lineItems,
    },
    entities: evidence,
    ocrTextChars: typeof doc.text === "string" ? doc.text.length : 0,
  };
}

const docAiBase = (location: string) => `https://${location}-documentai.googleapis.com/v1`;
const processorName = (cfg: DocumentAiConfig) =>
  `projects/${cfg.project}/locations/${cfg.location}/processors/${cfg.processorId}`;

export async function documentAiProcessDocument(
  cfg: GoogleConfig,
  input: { dataBase64: string; mimeType: string },
  opts: GoogleCallOptions = {},
): Promise<{ extracted: ExtractedDocument; entities: DocumentAiEntityEvidence[]; ocrTextChars: number }> {
  if (!cfg.documentAi) throw new GoogleNotConfiguredError("Document AI", cfg.documentAiMissing);
  const da = cfg.documentAi;
  const token = await getGoogleAccessToken(da.serviceAccount, opts);
  const res = await googleFetch("Document AI",
    `${docAiBase(da.location)}/${processorName(da)}:process`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ rawDocument: { content: input.dataBase64, mimeType: input.mimeType } }),
    }, { timeoutMs: 60_000, ...opts });
  if (!res.ok) throw new GoogleApiError("Document AI", res.status, await readErrorDetail(res));
  const body = await res.json().catch(() => null) as { document?: unknown } | null;
  if (!body?.document) throw new GoogleApiError("Document AI", 200, "response contained no document");
  return mapDocumentAiDocument(body.document);
}

/** Real connectivity check: fetch the processor resource (no document processed, no per-page cost). */
export async function documentAiHealthCheck(
  cfg: GoogleConfig, opts: GoogleCallOptions = {},
): Promise<{ processorType: string; state: string }> {
  if (!cfg.documentAi) throw new GoogleNotConfiguredError("Document AI", cfg.documentAiMissing);
  const da = cfg.documentAi;
  const token = await getGoogleAccessToken(da.serviceAccount, opts);
  const res = await googleFetch("Document AI",
    `${docAiBase(da.location)}/${processorName(da)}`,
    { method: "GET", headers: { Authorization: `Bearer ${token}` } }, opts);
  if (!res.ok) throw new GoogleApiError("Document AI", res.status, await readErrorDetail(res));
  const body = await res.json().catch(() => null) as { type?: unknown; state?: unknown } | null;
  return {
    processorType: typeof body?.type === "string" ? body.type : "unknown",
    state: typeof body?.state === "string" ? body.state : "unknown",
  };
}
