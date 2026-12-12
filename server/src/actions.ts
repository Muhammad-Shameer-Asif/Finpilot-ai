import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import {
COA, classify, journalLinesFor, validateJournal, balancesFromLines, sumType, currentRatio, dsoDays,
agingBuckets, forecast, isValidDate, addDays, periodLabel, periodGuard, scoreBankCandidates, isAmbiguous,
allocatePayment, isPnlActivity, paymentSettlementLines, postedTransactionsForBankMatch, requiresInvoiceAllocation, transactionTypeMatchesKind, type AccountDef, type JournalLineInput,
} from "./engine/accounting";
import { anomalyScores, classifyWithHistory, vendorConcentration, ML_MODEL_CARD } from "./engine/ml";
import { extractPdfText } from "./engine/pdf";
import { buildInvoicePdf, buildFinancialReportPdf, buildTextReportPdf, invoicePdfFilename, PDF_MIME } from "./engine/pdfdoc";
import { CONNECTOR_REGISTRY, connectorHealth } from "./engine/integrations";
import { DEFAULT_RULES, calculateTaxEstimate, type TaxRules } from "./engine/tax";
import { actorFromCtx, requireCanMutate, requireApprover, requireAdmin, requireAuthenticated, requireWorkspace, WORKSPACE_ID, type Actor } from "./engine/security";
import { parseCsv, toCsv, fingerprint, sha256Hex, base64ToBytes, sniffMime } from "./engine/csv";
import {
  googleConfigFromProcessEnv, googlePublicStatus, geminiExtractDocument, geminiClassifyInstruction,
  geminiExplainFinding, geminiAskQuestion, geminiHealthCheck, documentAiProcessDocument, documentAiHealthCheck,
  sanitizeGoogleError, type ExtractedDocument,
} from "./engine/google";
import {
  buildAskContextPack, buildAskPrompt, deterministicAskAnswer, isMutatingRequest,
  mutatingRefusal, askProvenanceLabel, type AskAnswer, type AskProviderKind,
} from "./engine/ask";
import {
  assembleAgentOutputs, auditSampleFacts, buildAuditWorkingPaperText, stepRoles,
  type OutputFacts, type WorkflowInput,
} from "./engine/outputs";

/* FinPilot server.
   Honest architecture: ONE orchestrator + SIX department agents execute as
   deterministic tool pipelines. The 50 named roles are specialist role labels
   mapped onto those tools — they are NOT 50 independent LLM agents.
   LLM use: instruction classification + document extraction only, schema-validated,
   and the validated result is actually used. All money math is deterministic code.
   Google layer (engine/google.ts): Gemini + Document AI activate only when
   server-side credentials are configured; otherwise the runtime LLM layer is
   the fallback and no Google call is made or claimed.
   Security: single-workspace prototype (see engine/security.ts). */

export const AGENT_REGISTRY = [
  { id: "orchestrator", name: "FinPilot Orchestrator", dept: "Core", tools: ["plan_instruction", "route_departments", "approval_gate", "audit_log"] },
  { id: "accounting", name: "Accounting Department Agent", dept: "Accounting", tools: ["validate_invoices", "classify_transactions", "draft_journals", "bank_reconcile", "financial_statements", "ap_ar_aging"] },
  { id: "tax", name: "Tax Department Agent", dept: "Tax", tools: ["tax_estimate_engine", "tax_pack_prepare"] },
  { id: "audit", name: "Audit Department Agent", dept: "Audit", tools: ["risk_sampling", "evidence_checks", "working_papers"] },
  { id: "fpa", name: "FP&A Department Agent", dept: "FP&A", tools: ["trend_forecast", "ratio_analysis"] },
  { id: "compliance", name: "Compliance Department Agent", dept: "Compliance", tools: ["deadline_monitor"] },
  { id: "forensic", name: "Forensic Department Agent", dept: "Forensic", tools: ["duplicate_detection", "round_amount_detection", "missing_evidence_detection"] },
  { id: "validation", name: "Independent Validation Agent", dept: "Core", tools: ["journal_balance_check", "trial_balance_tie_out"] },
] as const;
const ROLE_LABEL_COUNT = 50;

type ClientRow = typeof schema.clients.$inferSelect;
const dbOf = (ctx: Ctx) => ctx.db<typeof schema>();

async function getRules(ctx: Ctx): Promise<TaxRules> {
  const [row] = await dbOf(ctx).select().from(schema.settings).where(eq(schema.settings.key, "rules"));
  try { return row ? { ...DEFAULT_RULES, ...(JSON.parse(row.value) as Partial<TaxRules>) } : DEFAULT_RULES; }
  catch { return DEFAULT_RULES; }
}
let correlationSeq = 0;
async function log(ctx: Ctx, actor: Actor | string, action: string, detail: string, clientId?: number,
  extra: { resource?: string; prevState?: string; newState?: string; correlationId?: string } = {}) {
  const a = typeof actor === "string" ? null : actor;
  await dbOf(ctx).insert(schema.auditLog).values({
    actor: a ? `${a.label} (${a.role})` : (actor as string), action, detail,
    workspaceId: WORKSPACE_ID, clientId: clientId ?? null, actorId: a ? a.actorId : "",
    correlationId: extra.correlationId ?? `op-${Date.now().toString(36)}-${(++correlationSeq).toString(36)}`,
    resource: extra.resource ?? "", prevState: extra.prevState ?? "", newState: extra.newState ?? "",
  });
}
/** Idempotency keys are scoped by workspace+client+actor+operation so two
    clients (or actors) can independently reuse the same external key. */
const scopedKey = (actor: Actor, clientId: number, op: string, key: string) =>
  `${actor.workspaceId}:${clientId}:${actor.actorId}:${op}:${key}`;
async function requireClient(ctx: Ctx, actor: Actor, clientId: number): Promise<ClientRow> {
  if (!Number.isInteger(clientId) || clientId <= 0) throw new Error("Invalid client ID.");
  const [client] = await dbOf(ctx).select().from(schema.clients).where(eq(schema.clients.id, clientId));
  if (!client) throw new Error(`Client ${clientId} not found.`);
  requireWorkspace(client.workspaceId, actor);
  return client;
}
async function ensureAccounts(ctx: Ctx, clientId: number) {
  const db = dbOf(ctx);
  const existing = await db.select().from(schema.accounts).where(eq(schema.accounts.clientId, clientId));
  if (existing.length) return existing;
  for (const [code, def] of Object.entries(COA))
    await db.insert(schema.accounts).values({ clientId, code, name: def.name, type: def.type, isCurrent: def.current ? 1 : 0 })
      .onConflictDoNothing();
  return db.select().from(schema.accounts).where(eq(schema.accounts.clientId, clientId));
}
async function accountMeta(ctx: Ctx, clientId: number): Promise<Record<string, AccountDef>> {
  // Read-only: account rows are created by addClient/seed (mutations), never by a read.
  const rows = await dbOf(ctx).select().from(schema.accounts).where(eq(schema.accounts.clientId, clientId));
  const meta: Record<string, AccountDef> = { ...COA };
  for (const r of rows) meta[r.code] = { name: r.name, type: r.type, current: r.isCurrent === 1 };
  return meta;
}
async function ensureIntegrations(ctx: Ctx) {
  const db = dbOf(ctx);
  const existing = await db.select().from(schema.integrations);
  const have = new Set(existing.map(i => i.name));
  for (const c of CONNECTOR_REGISTRY)
    if (!have.has(c.name)) await db.insert(schema.integrations).values({ name: c.name, status: c.status, detail: c.detail });
  // Keep registry detail text current and reconcile Google connector status
  // with actual server-side configuration. "connected"/"error" are only set
  // by recordGoogleResult after a real API call; here we only move between
  // credentials_required and configured_unverified.
  const cfg = googleConfigFromProcessEnv();
  const googleConfigured: Record<string, boolean> = {
    "Google Gemini": cfg.gemini !== null,
    "Google Document AI": cfg.documentAi !== null,
  };
  const rows = await db.select().from(schema.integrations);
  for (const row of rows) {
    const def = CONNECTOR_REGISTRY.find(c => c.name === row.name);
    if (!def) continue;
    let status = row.status;
    if (row.name in googleConfigured) {
      if (!googleConfigured[row.name]) status = "credentials_required";
      else if (status !== "connected" && status !== "error") status = "configured_unverified";
    }
    if (status !== row.status || row.detail !== def.detail)
      await db.update(schema.integrations).set({ status, detail: def.detail })
        .where(eq(schema.integrations.id, row.id));
  }
  return db.select().from(schema.integrations);
}

/** Record the outcome of a REAL Google API call on the connector row.
    Only sanitized error text is stored — never credentials. */
async function recordGoogleResult(ctx: Ctx, name: "Google Gemini" | "Google Document AI",
  ok: boolean, errorMessage = "") {
  const db = dbOf(ctx);
  const [row] = await db.select().from(schema.integrations).where(eq(schema.integrations.name, name));
  if (!row) return;
  await db.update(schema.integrations).set(ok
    ? { status: "connected", lastSyncAt: new Date(), lastError: "" }
    : { status: "error", lastError: sanitizeGoogleError(errorMessage) })
    .where(eq(schema.integrations.id, row.id));
}
async function ensureTaxRuleVersion(ctx: Ctx, rules: TaxRules) {
  const db = dbOf(ctx);
  const existing = await db.select().from(schema.taxRuleVersions);
  if (!existing.length)
    await db.insert(schema.taxRuleVersions).values({
      version: rules.version, effectiveFrom: rules.effectiveFrom, jurisdiction: rules.jurisdiction,
      entityType: "all", rulesJson: JSON.stringify(rules), status: rules.status,
    });
}

/** Legacy pending approvals (pre-resource-binding) are bound ONCE to the draft
    journals that existed unbound at upgrade time, oldest approval first.
    New approvals always bind exact resources at creation. */
async function repairLegacyApprovals(ctx: Ctx) {
  const db = dbOf(ctx);
  const pending = (await db.select().from(schema.approvals).where(eq(schema.approvals.status, "pending")))
    .filter(a => !a.resourceKind).sort((x, y) => x.id - y.id);
  if (!pending.length) return;
  const bound = new Set((await db.select().from(schema.approvalResources)).map(r => `${r.resourceKind}:${r.resourceId}`));
  for (const ap of pending) {
    if (ap.kind === "journal_posting") {
      const drafts = (await db.select().from(schema.journals).where(eq(schema.journals.clientId, ap.clientId)))
        .filter(j => j.status === "draft" && !bound.has(`journal:${j.id}`));
      for (const j of drafts) {
        await db.insert(schema.approvalResources).values({ approvalId: ap.id, resourceKind: "journal", resourceId: j.id }).onConflictDoNothing();
        bound.add(`journal:${j.id}`);
      }
      await db.update(schema.approvals).set({
        resourceKind: "journal", resourceIds: JSON.stringify(drafts.map(j => j.id)),
        detail: `${ap.detail} [Bound at upgrade to ${drafts.length} specific draft journal(s): ${drafts.map(j => `#${j.id}`).join(", ") || "none"}.]`,
      }).where(eq(schema.approvals.id, ap.id));
    } else {
      await db.update(schema.approvals).set({ resourceKind: ap.kind === "tax_filing" ? "tax_pack" : ap.kind, resourceIds: "[]" })
        .where(eq(schema.approvals.id, ap.id));
    }
  }
}

async function createApproval(ctx: Ctx, clientId: number, kind: string, title: string, detail: string, amount: number,
  resourceKind: string, resourceIds: number[]): Promise<number> {
  const db = dbOf(ctx);
  const [ap] = await db.insert(schema.approvals).values({
    clientId, kind, title, detail, amount, status: "pending", resourceKind, resourceIds: JSON.stringify(resourceIds),
  }).returning();
  if (!ap) throw new Error("approval insert failed");
  try {
    const stmts: BatchItem<"sqlite">[] = resourceIds.map(rid =>
      db.insert(schema.approvalResources).values({ approvalId: ap.id, resourceKind, resourceId: rid }).onConflictDoNothing());
    const [f, ...r] = stmts;
    if (f) await db.batch([f, ...r]);
    return ap.id;
  } catch (error) {
    // Do not leave an approval header that appears actionable but has no exact resource bindings.
    await db.delete(schema.approvalResources).where(eq(schema.approvalResources.approvalId, ap.id));
    await db.delete(schema.approvals).where(eq(schema.approvals.id, ap.id));
    throw error;
  }
}

async function postJournal(ctx: Ctx, clientId: number, date: string, memo: string, source: string,
  lines: JournalLineInput[], opts: { status?: string; transactionId?: number; reversalOf?: number; idempotencyKey?: string } = {}): Promise<number> {
  if (!isValidDate(date)) throw new Error(`Invalid journal date: ${date}`);
  const db = dbOf(ctx);
  if (opts.idempotencyKey) {
    const [dup] = await db.select().from(schema.journals).where(eq(schema.journals.idempotencyKey, opts.idempotencyKey));
    if (dup) return dup.id;
  }
  const period = periodLabel(date);
  const periods = await db.select().from(schema.accountingPeriods).where(eq(schema.accountingPeriods.clientId, clientId));
  const guard = periodGuard(date, periods);
  if (!guard.ok) throw new Error(guard.error);
  const meta = await accountMeta(ctx, clientId);
  const v = validateJournal(lines, new Set(Object.keys(meta)));
  if (!v.ok) throw new Error(`${v.error} (${memo})`);
  const [j] = await db.insert(schema.journals).values({
    clientId, date, memo, status: opts.status ?? "posted", source, total: v.total,
    transactionId: opts.transactionId ?? null, reversalOf: opts.reversalOf ?? null,
    idempotencyKey: opts.idempotencyKey ?? null, period,
  }).returning();
  if (!j) throw new Error("journal insert failed");
  try {
    const lineStmts: BatchItem<"sqlite">[] = lines.map(l =>
      db.insert(schema.journalLines).values({ journalId: j.id, accountCode: l.code, accountName: meta[l.code]?.name ?? l.code, debit: l.debit, credit: l.credit }));
    const [lf, ...lr] = lineStmts;
    if (lf) await db.batch([lf, ...lr]);
    return j.id;
  } catch (error) {
    // Compensate the header insert if any line insert fails; callers then remove their source row.
    await db.delete(schema.journalLines).where(eq(schema.journalLines.journalId, j.id));
    await db.delete(schema.journals).where(and(eq(schema.journals.id, j.id), eq(schema.journals.status, opts.status ?? "posted")));
    throw error;
  }
}

/** Remove only a just-created draft chain when a subsequent action step fails. */
async function rollbackDraftChain(ctx: Ctx, journalId: number | null, transactionId: number | null) {
  const db = dbOf(ctx);
  if (journalId !== null) {
    const bindings = await db.select().from(schema.approvalResources)
      .where(and(eq(schema.approvalResources.resourceKind, "journal"), eq(schema.approvalResources.resourceId, journalId)));
    for (const b of bindings) {
      await db.delete(schema.approvalResources).where(eq(schema.approvalResources.approvalId, b.approvalId));
      await db.delete(schema.approvals).where(and(eq(schema.approvals.id, b.approvalId), eq(schema.approvals.status, "pending")));
    }
    await db.delete(schema.journalLines).where(eq(schema.journalLines.journalId, journalId));
    await db.delete(schema.journals).where(and(eq(schema.journals.id, journalId), eq(schema.journals.status, "draft")));
  }
  if (transactionId !== null)
    await db.delete(schema.transactions).where(and(eq(schema.transactions.id, transactionId), eq(schema.transactions.status, "pending")));
}

/* Sample seed — explicitly requested, labeled SAMPLE, deletable */
async function seed(ctx: Ctx, actor: Actor) {
  const db = dbOf(ctx);
  const existing = await db.select().from(schema.clients);
  if (existing.length) return { seeded: false, clients: existing.length };
  const [flag] = await db.select().from(schema.settings).where(eq(schema.settings.key, "seeded_once"));
  if (flag) return { seeded: false, clients: 0 };
  await db.insert(schema.settings).values({ key: "seeded_once", value: "1" });
  const rules = DEFAULT_RULES;
  const mkClient = async (name: string, sector: string, entityType: string, jurisdiction: string) => {
    const [c] = await db.insert(schema.clients).values({
      name, sector, entityType, ntn: "Sample NTN", fyEnd: "30 June", isSample: 1,
      workspaceId: WORKSPACE_ID, ownerId: actor.actorId, fyStartMonth: 7, jurisdiction, registrationStatus: "registered (sample)",
    }).returning();
    if (!c) throw new Error("client seed failed");
    await ensureAccounts(ctx, c.id);
    return c.id;
  };
  const abc = await mkClient("ABC Traders (Sample)", "Wholesale trading — Lahore", "AOP / Partnership", "Federal (FBR) + PRA");
  const tech = await mkClient("TechNova (Pvt) Ltd (Sample)", "Software services — Islamabad", "Private Limited (SECP)", "Federal (FBR) + PRA");
  const food = await mkClient("GreenFoods Distribution (Sample)", "FMCG distribution — Karachi", "Sole Proprietor", "Federal (FBR) + SRB");
  type T = [string, string, string, number, string, string, string, number];
  const insertTxn = async (clientId: number, t: T) => {
    const [date, description, counterparty, amount, kind, source, status, hasDoc] = t;
    const { category, code } = classify(description, kind);
    const [row] = await db.insert(schema.transactions).values({
      clientId, date, description, counterparty, amount, kind, category, accountCode: code, source,
      ref: description.match(/INV-\d+|PO-\d+|SD-\d+/)?.[0] ?? "—", status, hasDoc,
      dueDate: source === "invoice" ? addDays(date, 30) : "", taxClass: "taxable",
    }).returning();
    if (row && status === "posted")
      await postJournal(ctx, clientId, date, description, source,
        journalLinesFor({ kind, category, accountCode: code, amount, source, hasDoc }, rules.salesTaxRate), { transactionId: row.id });
    return row;
  };
  await postJournal(ctx, abc, "2026-06-01", "Opening balances (sample)", "opening", [
    { code: "1010", debit: 2400000, credit: 0 }, { code: "1200", debit: 3100000, credit: 0 },
    { code: "1500", debit: 1800000, credit: 0 }, { code: "2010", debit: 0, credit: 950000 },
    { code: "3010", debit: 0, credit: 5000000 }, { code: "3020", debit: 0, credit: 1350000 }]);
  const months: [string, number, number][] = [["2026-06", 2850000, 2310000], ["2026-07", 3020000, 2440000], ["2026-08", 2980000, 2395000], ["2026-09", 3340000, 2610000], ["2026-10", 3610000, 2780000]];
  for (const [m, rev, exp] of months) {
    await insertTxn(abc, [`${m}-15`, "Monthly sales summary", "Various customers", rev, "income", "bank", "posted", 1]);
    await insertTxn(abc, [`${m}-20`, "Supplier stock purchase summary", "Various suppliers", -Math.round(exp * 0.72), "expense", "bank", "posted", 1]);
    await insertTxn(abc, [`${m}-28`, "Salary payroll summary", "Staff payroll", -Math.round(exp * 0.18), "expense", "bank", "posted", 1]);
    await insertTxn(abc, [`${m}-05`, "Office rent", "Plaza management", -Math.round(exp * 0.10), "expense", "bank", "posted", 1]);
  }
  const nov: T[] = [
    ["2026-11-02", "Sales invoice INV-1041 — electronics consignment", "City Electronics", 1180000, "income", "invoice", "posted", 1],
    ["2026-11-04", "Sales receipt — wholesale order", "Metro Wholesale", 842500, "income", "bank", "posted", 1],
    ["2026-11-06", "Supplier stock purchase PO-778", "Punjab Distributors", -965000, "expense", "invoice", "posted", 1],
    ["2026-11-08", "Sales invoice INV-1048", "City Electronics", 654000, "income", "invoice", "posted", 1],
    ["2026-11-10", "Office rent — November", "Plaza management", -185000, "expense", "bank", "posted", 1],
    ["2026-11-11", "LESCO electricity bill", "LESCO", -96400, "expense", "bank", "posted", 1],
    ["2026-11-12", "Fuel & transport — delivery fleet", "PSO Fleet Card", -128750, "expense", "bank", "posted", 1],
    ["2026-11-14", "Supplier payment — invoice SD-221", "Punjab Distributors", -450000, "expense", "bank", "posted", 1],
    ["2026-11-15", "Supplier payment — invoice SD-221 (repeat)", "Punjab Distributors", -450000, "expense", "bank", "posted", 0],
    ["2026-11-16", "Sales receipt — retail chain", "Metro Wholesale", 512300, "income", "bank", "posted", 1],
    ["2026-11-18", "Marketing campaign — digital ads", "Meta Ads", -150000, "expense", "bank", "posted", 1],
    ["2026-11-20", "Cash expense — miscellaneous (round amount)", "Cash counter", -200000, "expense", "manual", "posted", 0],
    ["2026-11-22", "Sales invoice INV-1055", "National Stores", 927000, "income", "invoice", "posted", 1],
    ["2026-11-25", "Professional fees — tax consultant", "CA Firm (sample)", -120000, "expense", "invoice", "posted", 1],
    ["2026-11-28", "Salary payroll — November", "Staff payroll", -685000, "expense", "bank", "posted", 1],
    ["2026-11-29", "Bank charges", "Bank (sample)", -18450, "expense", "bank", "posted", 1],
    ["2026-11-30", "Sales invoice INV-1061 — month-end order", "City Electronics", 743400, "income", "invoice", "pending", 1],
    ["2026-11-30", "Supplier stock purchase PO-801", "Punjab Distributors", -588200, "expense", "invoice", "pending", 1],
    ["2026-11-30", "Internet & PTCL bill", "PTCL", -24780, "expense", "invoice", "pending", 1],
    ["2026-11-30", "Delivery transport — month-end", "TCS Logistics", -86400, "expense", "invoice", "pending", 0],
    ["2026-11-30", "Office supplies purchase", "Stationery House", -43750, "expense", "invoice", "pending", 1],
    ["2026-11-30", "Service income — installation", "National Stores", 175000, "income", "invoice", "pending", 1],
  ];
  for (const t of nov) await insertTxn(abc, t);
  const abcTxns = await db.select().from(schema.transactions).where(eq(schema.transactions.clientId, abc));
  for (const t of abcTxns.filter(x => x.source === "bank" && x.date >= "2026-11-01"))
    await db.insert(schema.bankLines).values({
      clientId: abc, date: t.date, description: `Bank: ${t.description}`, amount: t.amount, matchedTxnId: null,
      fingerprint: fingerprint([abc, t.date, t.amount, t.description]), matchStatus: "unmatched",
    });
  for (const [date, description, amount] of [["2026-11-19", "Bank: Unknown credit — IBFT ref 88412", 275000], ["2026-11-27", "Bank: Cheque 4471 cleared — no ledger entry", -310000]] as const)
    await db.insert(schema.bankLines).values({
      clientId: abc, date, description, amount, matchedTxnId: null,
      fingerprint: fingerprint([abc, date, amount, description]), matchStatus: "unmatched",
    });
  const small = async (cid: number, rows: T[], opening: number) => {
    await postJournal(ctx, cid, "2026-06-01", "Opening balances (sample)", "opening", [{ code: "1010", debit: opening, credit: 0 }, { code: "3010", debit: 0, credit: opening }]);
    for (const t of rows) await insertTxn(cid, t);
  };
  await small(tech, [
    ["2026-11-05", "Service income — SaaS subscription", "Client (US)", 1450000, "income", "bank", "posted", 1],
    ["2026-11-15", "Service income — consulting project", "Local bank client", 980000, "income", "invoice", "posted", 1],
    ["2026-11-28", "Salary payroll — engineers", "Staff payroll", -1120000, "expense", "bank", "posted", 1],
    ["2026-11-10", "Office rent — I-8 Islamabad", "Plaza management", -240000, "expense", "bank", "posted", 1],
    ["2026-11-30", "Service invoice — pending", "Retail client", 620000, "income", "invoice", "pending", 1]], 3200000);
  await small(food, [
    ["2026-11-03", "Sales receipt — FMCG order", "Karachi retail chain", 890000, "income", "bank", "posted", 1],
    ["2026-11-09", "Supplier stock purchase", "Foods manufacturer", -640000, "expense", "invoice", "posted", 1],
    ["2026-11-21", "Fuel & transport — distribution", "PSO Fleet Card", -142000, "expense", "bank", "posted", 1],
    ["2026-11-28", "Salary payroll", "Staff payroll", -310000, "expense", "bank", "posted", 1]], 1500000);
  const dls: [number, string, string, string][] = [
    [abc, "Sales tax return — November (FBR IRIS)", "FBR", "2026-12-18"], [abc, "Withholding tax statement (monthly)", "FBR", "2026-12-15"],
    [abc, "Advance income tax installment Q2", "FBR", "2026-12-25"], [tech, "SECP annual return (Form A)", "SECP", "2026-12-30"],
    [tech, "Sales tax / PRA services return", "PRA", "2026-12-18"], [food, "SRB sales tax return", "SRB", "2026-12-18"],
    [abc, "Annual income tax return (AOP)", "FBR", "2026-09-30"]];
  for (const [clientId, title, authority, dueDate] of dls)
    await db.insert(schema.deadlines).values({ clientId, title, authority, dueDate, status: dueDate < "2026-12-12" ? "overdue" : "upcoming" });
  await log(ctx, actor, "seed", "Sample workspace created (3 labeled sample clients).");
  return { seeded: true, clients: 3 };
}

type Period = { from: string; to: string };
const inPeriod = (date: string, p: Period) => (!p.from || date >= p.from) && (!p.to || date <= p.to);

async function computeState(ctx: Ctx, actor: Actor, clientId: number, period: Period = { from: "", to: "" }) {
  const db = dbOf(ctx);
  const rules = await getRules(ctx);
  // Pure read: no seeding/repair/ensure mutations here (see getState).
  const allClients = (await db.select().from(schema.clients).orderBy(asc(schema.clients.id)))
    .filter(c => c.workspaceId === actor.workspaceId);
  const client = allClients.find(c => c.id === clientId) ?? allClients[0];
  if (!client) return null;
  const cid = client.id;
  const meta = await accountMeta(ctx, cid);
  const txns = (await db.select().from(schema.transactions).where(eq(schema.transactions.clientId, cid)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const journals = await db.select().from(schema.journals).where(eq(schema.journals.clientId, cid)).orderBy(desc(schema.journals.id));
  const journalIds = new Set(journals.map(j => j.id));
  const lines = (await db.select().from(schema.journalLines)).filter(l => journalIds.has(l.journalId));
  const posted = journals.filter(j => j.status === "posted");
  const asOfPosted = posted.filter(j => !period.to || j.date <= period.to);
  const asOfIds = new Set(asOfPosted.map(j => j.id));
  const tb = balancesFromLines(lines.filter(l => asOfIds.has(l.journalId)), meta);
  // P&L is period-scoped (revenue/expense journals dated inside the period).
  const periodIds = new Set(posted.filter(j => inPeriod(j.date, period)).map(j => j.id));
  const plTb = balancesFromLines(lines.filter(l => periodIds.has(l.journalId)), meta);
  const revenue = sumType(plTb, "Revenue"), expenses = sumType(plTb, "Expense"), profit = revenue - expenses;
  const assets = sumType(tb, "Asset"), liabilities = sumType(tb, "Liability"), equity = sumType(tb, "Equity");
  const bal = (code: string) => tb.find(x => x.code === code)?.balance ?? 0;
  const bank = bal("1010"), ar = bal("1100"), ap = -bal("2010");
  const outputTax = -bal("2100"), inputTax = bal("1300"), salesTaxNet = outputTax - inputTax;
  const corpTax = profit > 0 ? Math.round((profit * rules.corporateRate) / 100) : 0;
  const whtBase = txns.filter(t => t.status === "posted" && isPnlActivity(t) && t.kind === "expense" && t.category === "Professional" && inPeriod(t.date, period))
    .reduce((a, t) => a + Math.abs(t.amount), 0);
  const wht = Math.round((whtBase * rules.whtServicesRate) / 100);
  const taxBreakdown = [
    { label: "Output sales tax", formula: "Credit balance of 2100 Output Sales Tax Payable (posted journals)", amount: outputTax },
    { label: "Input sales tax", formula: "Debit balance of 1300 Input Sales Tax Receivable (posted journals)", amount: -inputTax },
    { label: "Sales tax net", formula: "Output − input", amount: salesTaxNet },
    { label: `Income tax estimate @ ${rules.corporateRate}%`, formula: `max(0, period profit ${profit.toLocaleString()}) × ${rules.corporateRate}% — entity: ${client.entityType}, jurisdiction: ${client.jurisdiction}, registration: ${client.registrationStatus}`, amount: corpTax },
    { label: `Withholding (professional services) @ ${rules.whtServicesRate}%`, formula: `Posted professional-fee base ${whtBase.toLocaleString()} × ${rules.whtServicesRate}%`, amount: wht },
  ];
  // DSO: trailing 30 days of credit (invoice) sales ending at period end / latest txn.
  const asOfDate = period.to || txns[0]?.date || new Date().toISOString().slice(0, 10);
  const windowStart = addDays(asOfDate, -29);
  const creditSales = txns.filter(t => t.status === "posted" && isPnlActivity(t) && t.kind === "income" && t.source === "invoice" && t.txnType !== "customer_receipt" && t.date >= windowStart && t.date <= asOfDate)
    .reduce((a, t) => a + t.amount, 0);
  const months = new Map<string, { month: string; revenue: number; expenses: number }>();
  for (const t of txns.filter(t => t.status === "posted" && isPnlActivity(t))) {
    const m = t.date.slice(0, 7); const e = months.get(m) ?? { month: m, revenue: 0, expenses: 0 };
    if (t.kind === "income") e.revenue += t.amount; else e.expenses += Math.abs(t.amount); months.set(m, e);
  }
  const series = [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
  const fRev = forecast(series.map(s => s.revenue)), fExp = forecast(series.map(s => s.expenses));
  const latestExpenseMonth = series.filter(s => s.expenses > 0).at(-1)?.month ?? "";
  const catMap = new Map<string, number>();
  for (const t of txns.filter(t => t.kind === "expense" && isPnlActivity(t) && t.status === "posted" && t.date.startsWith(latestExpenseMonth)))
    catMap.set(t.category, (catMap.get(t.category) ?? 0) + Math.abs(t.amount));
  // Legacy fallback is deliberately conservative: same vendor + same amount is NOT proof of settlement.
  // New invoices use the explicit AP/AR subledger and payment-allocation records below.
  const openAr = txns.filter(t => t.kind === "income" && t.source === "invoice" && t.status === "posted" && t.txnType !== "customer_receipt");
  const openAp = txns.filter(t => t.kind === "expense" && t.source === "invoice" && t.status === "posted" && t.txnType !== "supplier_payment");
  const bankLines = await db.select().from(schema.bankLines).where(eq(schema.bankLines.clientId, cid));
  const approvalsRaw = await db.select().from(schema.approvals).where(eq(schema.approvals.clientId, cid)).orderBy(desc(schema.approvals.id));
  const resources = await db.select().from(schema.approvalResources);
  const approvals = approvalsRaw.map(a => ({
    ...a,
    resources: resources.filter(r => r.approvalId === a.id).map(r => ({ kind: r.resourceKind, id: r.resourceId })),
    decidedAt: a.decidedAt ? a.decidedAt.toISOString() : null,
    createdAt: a.createdAt.toISOString(),
  }));
  const findings = await db.select().from(schema.findings).where(eq(schema.findings.clientId, cid)).orderBy(desc(schema.findings.id));
  const workflows = await db.select().from(schema.workflows).where(eq(schema.workflows.clientId, cid)).orderBy(desc(schema.workflows.id));
  const docs = await db.select().from(schema.documents).where(eq(schema.documents.clientId, cid)).orderBy(desc(schema.documents.id));
  const deadlines = await db.select().from(schema.deadlines).where(eq(schema.deadlines.clientId, cid)).orderBy(asc(schema.deadlines.dueDate));
  const audit = (await db.select().from(schema.auditLog).orderBy(desc(schema.auditLog.id)).limit(200))
    .filter(a => a.workspaceId === actor.workspaceId && (a.clientId === cid || a.clientId === null)).slice(0, 40);
  const workspaceClientIds = new Set(allClients.map(c => c.id));
  const allTxns = (await db.select().from(schema.transactions)).filter(t => workspaceClientIds.has(t.clientId));
  const allApprovals = (await db.select().from(schema.approvals)).filter(a => workspaceClientIds.has(a.clientId));
  const integrations = await db.select().from(schema.integrations);
  const periods = await db.select().from(schema.accountingPeriods).where(eq(schema.accountingPeriods.clientId, cid)).orderBy(desc(schema.accountingPeriods.label));
  const bankImports = await db.select().from(schema.bankImports).where(eq(schema.bankImports.clientId, cid)).orderBy(desc(schema.bankImports.id));
  const reconRuns = await db.select().from(schema.reconciliationRuns).where(eq(schema.reconciliationRuns.clientId, cid)).orderBy(desc(schema.reconciliationRuns.id));
  const accountsList = await db.select().from(schema.accounts).where(eq(schema.accounts.clientId, cid)).orderBy(asc(schema.accounts.code));
  const invoiceRows = await db.select().from(schema.invoices).where(eq(schema.invoices.clientId, cid)).orderBy(desc(schema.invoices.id));
  const allocationRows = await db.select().from(schema.paymentAllocations).where(eq(schema.paymentAllocations.clientId, cid)).orderBy(desc(schema.paymentAllocations.id));
  const budgetRows = await db.select().from(schema.budgets).where(eq(schema.budgets.clientId, cid)).orderBy(desc(schema.budgets.month));
  const openInvoiceItems = (kind: string) => invoiceRows
    .filter(i => i.kind === kind && (i.status === "open" || i.status === "partial"))
    .map(i => ({ date: i.issueDate, dueDate: i.dueDate, amount: i.amount - i.paidAmount }));
  const linkedInvoiceTxnIds = new Set(invoiceRows.map(i => i.transactionId).filter((id): id is number => typeof id === "number"));
  const legacyAr = openAr.filter(t => !linkedInvoiceTxnIds.has(t.id)).map(t => ({ date: t.date, dueDate: t.dueDate, amount: t.amount }));
  const legacyAp = openAp.filter(t => !linkedInvoiceTxnIds.has(t.id)).map(t => ({ date: t.date, dueDate: t.dueDate, amount: Math.abs(t.amount) }));
  const sumAging = (a: ReturnType<typeof agingBuckets>, b: ReturnType<typeof agingBuckets>) => ({
    current: a.current + b.current, d1_30: a.d1_30 + b.d1_30, d31_60: a.d31_60 + b.d31_60,
    d61_90: a.d61_90 + b.d61_90, over90: a.over90 + b.over90, total: a.total + b.total,
  });
  const subledgerAging = {
    ar: sumAging(agingBuckets(openInvoiceItems("receivable"), asOfDate), agingBuckets(legacyAr, asOfDate)),
    ap: sumAging(agingBuckets(openInvoiceItems("payable"), asOfDate), agingBuckets(legacyAp, asOfDate)),
    hasSubledger: invoiceRows.length > 0,
  };
  const budgetVsActual = budgetRows.map(b => {
    const actual = txns.filter(t => t.status === "posted" && isPnlActivity(t) && t.kind === "expense" && t.date.startsWith(b.month) &&
      (t.category === b.category || (b.accountCode && t.accountCode === b.accountCode)))
      .reduce((a, t) => a + Math.abs(t.amount), 0);
    return { ...b, actual, variance: b.amount - actual,
      variancePct: b.amount ? Math.round(((actual - b.amount) / b.amount) * 100) : 0,
      createdAt: b.createdAt.toISOString() };
  });
  const mlAnomalies = anomalyScores(txns.filter(t => t.status === "posted").map(t => ({ id: t.id, date: t.date, amount: t.amount, category: t.category, counterparty: t.counterparty, hasDoc: t.hasDoc })));
  // Agent outputs: map stored workflow steps + findings + these deterministic
  // facts back onto every specialist role (see engine/outputs.ts), so role
  // cards show real results instead of "Idle" after a completed workflow.
  const tbDebitTotal = tb.reduce((a, x) => a + Math.max(0, x.balance), 0);
  const tbCreditTotal = tb.reduce((a, x) => a + Math.max(0, -x.balance), 0);
  const postedTxns = txns.filter(t => t.status === "posted");
  const outputFacts: OutputFacts = {
    clientName: client.name, isSample: client.isSample === 1,
    txnCount: txns.length, postedCount: postedTxns.length,
    pendingCount: txns.filter(t => t.status === "pending").length,
    journalCount: journals.length,
    draftJournalCount: journals.filter(j => j.status === "draft").length,
    postedJournalCount: journals.filter(j => j.status === "posted").length,
    tbDebit: tbDebitTotal, tbCredit: tbCreditTotal,
    revenue, expenses, profit,
    netMargin: revenue ? Math.round((profit / revenue) * 1000) / 10 : 0,
    currentRatio: currentRatio(tb), bank, ar, ap,
    agingArTotal: subledgerAging.ar.total, agingApTotal: subledgerAging.ap.total,
    openReceivables: invoiceRows.filter(i => i.kind === "receivable" && (i.status === "open" || i.status === "partial")).length,
    openPayables: invoiceRows.filter(i => i.kind === "payable" && (i.status === "open" || i.status === "partial")).length,
    bankTotal: bankLines.length,
    bankMatched: bankLines.filter(b => b.matchedTxnId).length,
    bankUnmatched: bankLines.filter(b => !b.matchedTxnId).length,
    docsTotal: docs.length,
    docsReview: docs.filter(d => d.reviewStatus === "needs_review" || d.status === "needs_review").length,
    pendingApprovals: approvals.filter(a => a.status === "pending").map(a => ({ kind: a.kind, title: a.title, amount: a.amount })),
    tax: {
      outputTax, inputTax, salesTaxNet, corpTax, wht,
      totalPayable: Math.max(0, salesTaxNet) + corpTax + wht,
      rulesVersion: rules.version,
      disclaimer: "Estimate from unverified configured rules — not a verified filing calculation.",
      breakdown: taxBreakdown,
    },
    rules: { salesTaxRate: rules.salesTaxRate, corporateRate: rules.corporateRate, whtServicesRate: rules.whtServicesRate, whtGoodsRate: rules.whtGoodsRate },
    forecast: {
      revenueNext: fRev.next, revenueLow: fRev.low, revenueHigh: fRev.high,
      expensesNext: fExp.next, nextProfit: fRev.next - fExp.next,
      method: fRev.method, bandNote: fRev.bandNote, r2: fRev.r2,
    },
    budgets: budgetVsActual.map(b => ({ month: b.month, category: b.category, amount: b.amount, actual: b.actual, variancePct: b.variancePct })),
    expenseCats: [...catMap.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value),
    expenseMonth: latestExpenseMonth, seriesMonths: series.length,
    deadlines: deadlines.map(d => ({ title: d.title, authority: d.authority, dueDate: d.dueDate, status: d.status, assignee: d.assignee, checklist: d.checklist, evidenceRef: d.evidenceRef })),
    anomalies: mlAnomalies.slice(0, 10),
    vendor: vendorConcentration(txns.filter(t => t.status === "posted" && t.kind === "expense" && isPnlActivity(t))),
    audit: auditSampleFacts(postedTxns,
      postedTxns.filter(t => t.kind === "income" && isPnlActivity(t)).reduce((a, t) => a + t.amount, 0),
      postedTxns.filter(t => t.kind === "expense" && isPnlActivity(t)).map(t => Math.abs(t.amount))),
    missingDocMaterial: postedTxns.filter(t => !t.hasDoc && Math.abs(t.amount) >= 80000 && t.source !== "manual")
      .map(t => ({ id: t.id, description: t.description, date: t.date, amount: t.amount, counterparty: t.counterparty })),
    periods: periods.map(p => ({ label: p.label, status: p.status })),
  };
  const workflowInputs: WorkflowInput[] = workflows.map(w => ({
    id: w.id, instruction: w.instruction, status: w.status, summary: w.summary,
    createdAt: w.createdAt.toISOString(),
    steps: JSON.parse(w.steps) as WorkflowInput["steps"],
  }));
  const agentOutputs = assembleAgentOutputs(workflowInputs, findings, outputFacts);
  return {
    client, clients: allClients, rules, period,
    security: {
      workspaceId: actor.workspaceId, actorId: actor.actorId, actorLabel: actor.label, role: actor.role, isOwner: actor.isOwner,
      singleWorkspacePrototype: true,
      note: "Single-workspace prototype: runtime provides authenticated viewer identity but no organization membership API, so there is no production multi-tenancy. Sensitive actions are owner/editor-gated server-side.",
    },
    agentRegistry: AGENT_REGISTRY, roleLabelCount: ROLE_LABEL_COUNT,
    agentOutputs, outputFacts,
    kpis: {
      totalClients: allClients.length, processedTxns: allTxns.length,
      pendingApprovals: allApprovals.filter(a => a.status === "pending").length,
      activeWorkflows: workflows.filter(w => w.status === "awaiting_approval").length,
      completedWorkflows: workflows.filter(w => w.status === "completed").length,
      discrepancies: findings.filter(f => f.status === "open").length,
      taxLiability: Math.max(0, salesTaxNet) + corpTax + wht, bank, revenue, expenses, profit,
    },
    txns: txns.slice(0, 80), txnCount: txns.length, pendingTxns: txns.filter(t => t.status === "pending"),
    journals: journals.slice(0, 40).map(j => ({ ...j, lines: lines.filter(l => l.journalId === j.id) })),
    journalCount: journals.length,
    trialBalance: tb, tbDebit: tb.reduce((a, x) => a + Math.max(0, x.balance), 0), tbCredit: tb.reduce((a, x) => a + Math.max(0, -x.balance), 0),
    statements: {
      revenue, expenses, profit, assets, liabilities, equity, retainedWithProfit: equity + profit, bank, ar, ap,
      currentRatio: currentRatio(tb),
      currentAssets: tb.filter(x => x.type === "Asset" && x.current).reduce((a, x) => a + x.balance, 0),
      currentLiabilities: tb.filter(x => x.type === "Liability" && x.current).reduce((a, x) => a - x.balance, 0),
      netMargin: revenue ? Math.round((profit / revenue) * 1000) / 10 : 0,
      dsoDays: dsoDays(ar, creditSales, 30), creditSales30d: creditSales, asOfDate,
    },
    aging: subledgerAging.hasSubledger
      ? { ar: subledgerAging.ar, ap: subledgerAging.ap, asOfDate, basis: "linked AP/AR invoices plus legacy posted invoice transactions; allocations reduce balances only after approval" }
      : { ar: subledgerAging.ar, ap: subledgerAging.ap, asOfDate, basis: "legacy estimate from posted open invoice transactions (settlement is not inferred from amount/counterparty similarity)" },
    invoices: invoiceRows.map(i => ({ ...i, outstanding: i.amount - i.paidAmount, createdAt: i.createdAt.toISOString() })),
    allocations: allocationRows.map(a => ({ ...a, createdAt: a.createdAt.toISOString() })),
    budgets: budgetVsActual,
    ml: { modelCard: ML_MODEL_CARD, anomalies: mlAnomalies.slice(0, 10),
      vendorConcentration: vendorConcentration(txns.filter(t => t.status === "posted" && t.kind === "expense" && isPnlActivity(t))) },
    tax: {
      outputTax, inputTax, salesTaxNet, corpTax, wht, profitBeforeTax: profit,
      totalPayable: Math.max(0, salesTaxNet) + corpTax + wht,
      breakdown: taxBreakdown, isEstimate: true, rulesVersion: rules.version,
      disclaimer: "Estimate from unverified configured rules — not a verified filing calculation.",
    },
    series, forecast: { revenue: fRev, expenses: fExp, nextProfit: fRev.next - fExp.next },
    expenseCats: [...catMap.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value),
    expenseMonth: latestExpenseMonth,
    bankLines, approvals, findings,
    workflows: workflows.map(w => ({ ...w, steps: JSON.parse(w.steps) as unknown[], createdAt: w.createdAt.toISOString() })),
    docs: docs.map(d => ({ ...d, createdAt: d.createdAt.toISOString() })),
    deadlines, audit: audit.map(a => ({ ...a, createdAt: a.createdAt.toISOString() })),
    // Pure-read merge: registry connectors not yet persisted (e.g. the new
    // Google rows on an existing workspace) still display with honest status.
    integrations: (() => {
      const cfg = googleConfigFromProcessEnv();
      const have = new Set(integrations.map(i => i.name));
      const synthesized = CONNECTOR_REGISTRY.filter(c => !have.has(c.name)).map(c => ({
        id: 0, name: c.name, detail: c.detail, lastSyncAt: null as string | null, lastError: "",
        status: c.name === "Google Gemini" ? (cfg.gemini ? "configured_unverified" : "credentials_required")
          : c.name === "Google Document AI" ? (cfg.documentAi ? "configured_unverified" : "credentials_required")
          : c.status,
      }));
      return [...integrations.map(i => ({ ...i, lastSyncAt: i.lastSyncAt ? i.lastSyncAt.toISOString() : null })),
        ...synthesized];
    })(),
    google: googlePublicStatus(googleConfigFromProcessEnv()),
    periods, accounts: accountsList,
    bankImports: bankImports.map(b => ({ ...b, createdAt: b.createdAt.toISOString() })),
    reconRuns: reconRuns.slice(0, 10).map(r => ({ ...r, createdAt: r.createdAt.toISOString() })),
  };
}

type Step = { agent: string; dept: string; action: string; result: string; status: string; tool: string; ms: number; role: string };
type DeptKey = "accounting" | "tax" | "audit" | "fpa" | "compliance" | "forensic";
function keywordPlan(instruction: string): Set<DeptKey> {
  const text = instruction.toLowerCase();
  const full = /complete|monthly|close|everything|full/.test(text);
  const want = new Set<DeptKey>();
  if (full || /account|journal|ledger|reconcil|invoice|book|statement|trial/.test(text)) want.add("accounting");
  if (full || /tax|fbr|iris|withholding/.test(text)) want.add("tax");
  if (full || /audit|verify|evidence|sample|control/.test(text)) want.add("audit");
  if (full || /forecast|budget|plan|scenario|cash ?flow|profitab/.test(text)) want.add("fpa");
  if (full || /complian|secp|deadline|filing/.test(text)) want.add("compliance");
  if (full || /forensic|fraud|anomal|suspicious|duplicate/.test(text)) want.add("forensic");
  if (!want.size) want.add("accounting");
  return want;
}

async function runOrchestrator(ctx: Ctx, actor: Actor, client: ClientRow, instruction: string, plan: Set<DeptKey>, planSource: string) {
  const db = dbOf(ctx);
  const rules = await getRules(ctx);
  const clientId = client.id;
  const steps: Step[] = [];
  // Each step records its specialist role so the UI can show the output on
  // that role's card (older stored steps are parsed from the action text).
  const step = (agent: string, dept: string, tool: string, action: string, result: string, status = "done", started = Date.now()) =>
    steps.push({ agent, dept, tool, action, result, status, ms: Math.max(0, Date.now() - started),
      role: stepRoles({ agent, dept, tool, action, result, status, ms: 0 })[0] ?? "" });
  step("FinPilot Orchestrator", "Core", "plan_instruction", "Interpret instruction & build execution plan",
    `Plan source: ${planSource}. Departments engaged: ${[...plan].join(", ")} for ${client.name}. 1 orchestrator + 6 department agents execute deterministic tools; ${ROLE_LABEL_COUNT} specialist role labels map onto those tools (not independent LLM agents). LLM never calculates money.`);
  const txns = await db.select().from(schema.transactions).where(eq(schema.transactions.clientId, clientId));
  const pending = txns.filter(t => t.status === "pending");
  let matched = 0, newFindings = 0, drafted = 0;

  if (plan.has("accounting")) {
    let t0 = Date.now();
    const seen = new Set<string>(); let dupes = 0;
    for (const t of txns) { const k = `${t.counterparty}|${t.amount}|${t.ref}`; if (t.ref !== "—" && seen.has(k)) dupes++; seen.add(k); }
    step("Accounting Department Agent", "Accounting", "validate_invoices", "Validate invoices & detect duplicates (Invoice Processing role)",
      `${pending.length} pending documents validated; ${dupes} duplicate invoice refs. Classification from chart of accounts.`, "done", t0);
    t0 = Date.now();
    const allJournals = await db.select().from(schema.journals).where(eq(schema.journals.clientId, clientId));
    const draftedTxnIds = new Set(allJournals.filter(j => j.status === "draft" && j.transactionId).map(j => j.transactionId as number));
    const toDraft = pending.filter(t => !draftedTxnIds.has(t.id));
    const newJournalIds: number[] = [];
    let draftTotal = 0;
    for (const t of toDraft) {
      const jid = await postJournal(ctx, clientId, t.date, `Draft: ${t.description}`, "agent",
        journalLinesFor({ ...t, txnType: t.txnType || undefined }, rules.salesTaxRate), { status: "draft", transactionId: t.id });
      newJournalIds.push(jid); draftTotal += Math.abs(t.amount); drafted++;
    }
    if (newJournalIds.length) {
      await createApproval(ctx, clientId, "journal_posting", `Post ${newJournalIds.length} agent-prepared journal(s)`,
        `Authorizes ONLY journal(s) ${newJournalIds.map(id => `#${id}`).join(", ")} for transaction(s) ${toDraft.map(t => `#${t.id}`).join(", ")}. Double-entry validated in code. Total PKR ${draftTotal.toLocaleString()}. No other journals or transactions are affected.`,
        draftTotal, "journal", newJournalIds);
      step("Accounting Department Agent", "Accounting", "draft_journals", "Generate double-entry journals (Journal Entry role)",
        `${newJournalIds.length} draft journal(s) totalling PKR ${draftTotal.toLocaleString()}, bound to one approval by exact journal ID. Held for human approval — nothing posted yet.`, "awaiting_approval", t0);
    } else {
      step("Accounting Department Agent", "Accounting", "draft_journals", "Generate journals (Journal Entry role)",
        pending.length ? "All pending transactions already have draft journals bound to approvals (idempotent — not duplicated)." : "No pending transactions — ledger up to date.", "done", t0);
    }
    t0 = Date.now();
    const bankLines = await db.select().from(schema.bankLines).where(eq(schema.bankLines.clientId, clientId));
    const used = new Set(bankLines.map(b => b.matchedTxnId).filter(Boolean) as number[]);
    let ambiguous = 0;
    for (const bl of bankLines.filter(b => !b.matchedTxnId)) {
      const candidates = scoreBankCandidates(bl, postedTransactionsForBankMatch(txns).filter(t => !used.has(t.id)));
      const top = candidates[0];
      if (top && top.confidence >= 78 && !isAmbiguous(candidates)) {
        used.add(top.txnId); matched++;
        await db.update(schema.bankLines).set({ matchedTxnId: top.txnId, matchStatus: "matched", matchConfidence: top.confidence, matchedBy: `auto:${top.reasons.join("+")}` })
          .where(and(eq(schema.bankLines.id, bl.id), eq(schema.bankLines.clientId, clientId)));
      } else if (top && isAmbiguous(candidates)) {
        ambiguous++;
        await db.update(schema.bankLines).set({ matchStatus: "ambiguous", matchConfidence: top.confidence, matchedBy: `ambiguous: candidates ${candidates.slice(0, 3).map(c => `#${c.txnId}(${c.confidence}%)`).join(", ")} — human must choose` })
          .where(and(eq(schema.bankLines.id, bl.id), eq(schema.bankLines.clientId, clientId)));
      }
    }
    const unmatched = bankLines.filter(b => !b.matchedTxnId).length - matched;
    await db.insert(schema.reconciliationRuns).values({ clientId, matched, unmatched, actorId: actor.actorId });
    step("Accounting Department Agent", "Accounting", "bank_reconcile", "Match bank statement to ledger (Bank Reconciliation role)",
      `${matched} new auto-matches (confidence ≥78%: exact amount, direction, date proximity, reference/counterparty). ${ambiguous} ambiguous line(s) NOT auto-matched — a human must choose between candidates. ${unmatched} unmatched bank lines need review — manual matching available in Accounting.`, unmatched ? "attention" : "done", t0);
    const st = await computeState(ctx, actor, clientId);
    if (st) {
      step("Accounting Department Agent", "Accounting", "financial_statements", "Trial balance, P&L, balance sheet, ratios (Financial Statement role)",
        `TB ${st.tbDebit === st.tbCredit ? "balanced" : "OUT OF BALANCE"}: Dr PKR ${st.tbDebit.toLocaleString()} = Cr PKR ${st.tbCredit.toLocaleString()}. Revenue PKR ${st.statements.revenue.toLocaleString()}, profit PKR ${st.statements.profit.toLocaleString()} (${st.statements.netMargin}% margin), current ratio ${st.statements.currentRatio}× (current assets/liabilities).`);
      step("Accounting Department Agent", "Accounting", "ap_ar_aging", "AP/AR aging review (AP/AR roles)",
        `Receivables PKR ${st.statements.ar.toLocaleString()} (DSO ~${st.statements.dsoDays} days on 30-day credit sales PKR ${st.statements.creditSales30d.toLocaleString()}), payables PKR ${st.statements.ap.toLocaleString()}. AR aging total PKR ${st.aging.ar.total.toLocaleString()}, AP aging total PKR ${st.aging.ap.total.toLocaleString()}.`);
    }
  }
  if (plan.has("tax")) {
    const t0 = Date.now();
    const st = await computeState(ctx, actor, clientId);
    if (st) {
      step("Tax Department Agent", "Tax", "tax_estimate_engine", `Deterministic tax estimate — ${rules.version} (Tax Calculation role)`,
        `Output PKR ${st.tax.outputTax.toLocaleString()} − input PKR ${st.tax.inputTax.toLocaleString()} = sales tax net PKR ${st.tax.salesTaxNet.toLocaleString()}. Income tax estimate @${rules.corporateRate}% = PKR ${st.tax.corpTax.toLocaleString()}. WHT @${rules.whtServicesRate}% = PKR ${st.tax.wht.toLocaleString()}. ESTIMATE from unverified rules — not a verified filing.`, "done", t0);
      const pend = (await db.select().from(schema.approvals).where(eq(schema.approvals.clientId, clientId)))
        .some(a => a.kind === "tax_filing" && a.status === "pending");
      if (!pend) {
        const [calc] = await db.insert(schema.taxCalculations).values({
          clientId, kind: "monthly_pack_estimate", inputsJson: JSON.stringify({ profit: st.tax.profitBeforeTax, entityType: client.entityType, jurisdiction: client.jurisdiction, registrationStatus: client.registrationStatus }),
          breakdownJson: JSON.stringify(st.tax.breakdown), total: st.tax.totalPayable, rulesVersion: rules.version, isEstimate: 1,
        }).returning();
        await createApproval(ctx, clientId, "tax_filing", "Approve tax estimate pack for FBR IRIS preparation (sandbox)",
          `Authorizes ONLY tax calculation #${calc?.id}. Total payable estimate PKR ${st.tax.totalPayable.toLocaleString()}. Rules: ${rules.version}. FBR connector is sandbox — approval prepares the pack; it does not submit to FBR and does not claim compliance.`,
          st.tax.totalPayable, "tax_calculation", calc ? [calc.id] : []);
      }
      step("Tax Department Agent", "Tax", "tax_pack_prepare", "Prepare IRIS filing pack (Tax Return Preparation role)",
        pend ? "A tax pack approval is already pending (idempotent — not duplicated)." : "Estimate pack prepared and routed to Approval Center bound to its calculation ID. Sandbox connector — no live FBR submission is faked.", "awaiting_approval", t0);
    }
  }
  const addFinding = async (dept: string, severity: string, title: string, detail: string, evidence: string, confidence: number) => {
    const existing = await db.select().from(schema.findings).where(eq(schema.findings.clientId, clientId));
    if (existing.some(f => f.title === title && f.status === "open")) return;
    await db.insert(schema.findings).values({ clientId, dept, severity, title, detail, evidence, confidence, status: "open" });
    newFindings++;
  };
  if (plan.has("audit") || plan.has("forensic")) {
    const t0 = Date.now();
    // Audit evidence population is limited to posted ledger transactions.
    const auditPopulation = txns.filter(t => t.status === "posted");
    const groups = new Map<string, typeof txns>();
    for (const t of auditPopulation.filter(t => t.kind === "expense" && isPnlActivity(t))) { const k = `${t.counterparty}|${t.amount}`; groups.set(k, [...(groups.get(k) ?? []), t]); }
    for (const [, g] of groups) if (g.length > 1 && Math.abs(g[0]?.amount ?? 0) >= 50000)
      await addFinding("Forensic", "high", `Possible duplicate payment — ${g[0]?.counterparty} PKR ${Math.abs(g[0]?.amount ?? 0).toLocaleString()}`,
        "Same counterparty and identical amount paid more than once. Rule-based flag only — not proof of fraud, not a trained ML model. Verify against supplier statement; recover if duplicated.",
        g.map(t => `${t.date} · ${t.description} · doc:${t.hasDoc ? "yes" : "MISSING"}`).join(" | "), 88);
    for (const t of auditPopulation.filter(t => !t.hasDoc && Math.abs(t.amount) >= 80000 && t.source !== "manual"))
      await addFinding("Audit", "medium", `Missing supporting document — ${t.description}`, "Material transaction has no supporting document. Audit evidence incomplete.", `${t.date} · PKR ${Math.abs(t.amount).toLocaleString()} · ${t.counterparty}`, 95);
    for (const t of auditPopulation.filter(t => t.kind === "expense" && isPnlActivity(t) && Math.abs(t.amount) % 100000 === 0 && Math.abs(t.amount) >= 200000 && t.source === "manual"))
      await addFinding("Forensic", "medium", `Round-amount manual cash expense — PKR ${Math.abs(t.amount).toLocaleString()}`, "Round amounts in manual cash entries are a classic anomaly indicator. Requires vouching; not proof of wrongdoing.", `${t.date} · ${t.description} · doc:${t.hasDoc ? "yes" : "MISSING"}`, 72);
    // Real sampling (shared helper with the output assembly, so the sample
    // shown on the role cards is exactly the sample checked here):
    // materiality = 1% of posted revenue (floor PKR 50,000); all items above
    // materiality + deterministic pseudo-random sample of the rest.
    const postedRevenue = auditPopulation.filter(t => t.kind === "income" && isPnlActivity(t)).reduce((a, t) => a + t.amount, 0);
    const sampleFacts = auditSampleFacts(auditPopulation, postedRevenue,
      auditPopulation.filter(t => t.kind === "expense" && isPnlActivity(t)).map(t => Math.abs(t.amount)));
    const { materiality, materialCount, seededCount, meanExpense: mean, sdExpense: sd } = sampleFacts;
    const sample = auditPopulation.filter(t => sampleFacts.sampleIds.includes(t.id));
    const sampleNoDoc = sample.filter(t => !t.hasDoc);
    for (const t of sampleNoDoc.filter(t => Math.abs(t.amount) >= materiality))
      await addFinding("Audit", "medium", `Sampled item lacks evidence — txn #${t.id} ${t.description}`,
        "Selected in audit sample (above materiality) but has no supporting document. Obtain invoice/receipt before relying on this balance.",
        `${t.date} · PKR ${Math.abs(t.amount).toLocaleString()} · ${t.counterparty} · materiality PKR ${materiality.toLocaleString()}`, 90);
    step("Audit Department Agent", "Audit", "risk_sampling", "Audit planning, materiality & sampling (Risk Assessment role)",
      `Materiality PKR ${materiality.toLocaleString()} (1% of posted revenue PKR ${postedRevenue.toLocaleString()}, floor 50,000). Sample = ${materialCount} items ≥ materiality + ${seededCount} deterministic random items below it = ${sample.length}/${auditPopulation.length} posted transactions actually selected and checked. ${sampleNoDoc.length} sampled item(s) lack documents. Mean expense PKR ${mean.toLocaleString()}, σ PKR ${sd.toLocaleString()}. Sample IDs: ${sample.slice(0, 20).map(t => `#${t.id}`).join(", ")}${sample.length > 20 ? "…" : ""}. Full output is on the Risk Assessment / Transaction Sampling role cards. Audit assistance only — statutory opinion remains with licensed auditors.`, "done", t0);
    const anomalies = anomalyScores(auditPopulation.map(t => ({ id: t.id, date: t.date, amount: t.amount, category: t.category, counterparty: t.counterparty, hasDoc: t.hasDoc })));
    for (const a of anomalies.slice(0, 5)) {
      const t = txns.find(x => x.id === a.txnId);
      if (t) await addFinding("Forensic", a.score >= 60 ? "high" : "medium",
        `Statistical anomaly score ${a.score}/100 — ${t.description}`,
        `Robust statistical baseline (median/MAD), not a trained ML model and not proof of fraud. Reasons: ${a.reasons.join("; ")}. Investigate with source documents.`,
        `${t.date} · PKR ${Math.abs(t.amount).toLocaleString()} · ${t.counterparty} · doc:${t.hasDoc ? "yes" : "MISSING"}`, Math.min(95, 50 + Math.round(a.score / 2)));
    }
    const conc = vendorConcentration(auditPopulation.filter(t => t.kind === "expense" && isPnlActivity(t)));
    if (conc.topSharePct >= 40 && conc.vendorCount >= 3)
      await addFinding("Forensic", "medium", `Vendor concentration — ${conc.topVendor} is ${conc.topSharePct}% of spend`,
        "Single-vendor dependence is a control and continuity risk indicator. Verify pricing, approvals and alternatives. Analytical indicator only.",
        `${conc.vendorCount} vendors in ledger`, 70);
    step("Forensic Department Agent", "Forensic", "duplicate_detection", "Duplicate / round-amount / missing-evidence + robust statistical anomaly scoring (Anomaly Detection role)",
      `${newFindings} new evidence-linked findings. ${anomalies.length} transaction(s) scored ≥35/100 by the transparent median/MAD baseline (no trained model is claimed — no labeled dataset exists). Top vendor ${conc.topVendor || "n/a"} = ${conc.topSharePct}% of spend across ${conc.vendorCount} vendors. Anomalies are investigation flags, never proven fraud.`, newFindings ? "attention" : "done", t0);
    const allFindings = await db.select().from(schema.findings).where(eq(schema.findings.clientId, clientId));
    const auditOpen = allFindings.filter(f => f.dept === "Audit" && f.status === "open").length;
    step("Audit Department Agent", "Audit", "working_papers", "Working papers & evidence links (Audit Documentation role)",
      `Structured working paper prepared: objective/scope, materiality PKR ${materiality.toLocaleString()}, sample ${sample.length}/${auditPopulation.length} posted transactions, evidence status (${sampleNoDoc.length} sampled item(s) missing documents), ledger verification, and ${allFindings.filter(f => f.dept === "Audit").length} audit finding(s) (${auditOpen} open) linked to source transactions. View it on the Audit Documentation role card or download the Audit Working Paper PDF. Statutory audit opinion stays with licensed auditors — FinPilot prepares, humans sign.`);
  }
  if (plan.has("fpa")) {
    const st = await computeState(ctx, actor, clientId);
    if (st) step("FP&A Department Agent", "FP&A", "trend_forecast", "Forecast with empirical band + budget variance (Cash Flow role)",
      `Next month revenue PKR ${st.forecast.revenue.next.toLocaleString()} (empirical band ${st.forecast.revenue.low.toLocaleString()}–${st.forecast.revenue.high.toLocaleString()}; ${st.forecast.revenue.bandNote} Method: ${st.forecast.revenue.method}). Forecast profit PKR ${st.forecast.nextProfit.toLocaleString()}. Bank PKR ${st.kpis.bank.toLocaleString()}. ${st.budgets.length ? `Budget vs actual: ${st.budgets.slice(0, 4).map(b => `${b.month} ${b.category} budget ${b.amount.toLocaleString()} actual ${b.actual.toLocaleString()} (${b.variancePct >= 0 ? "+" : ""}${b.variancePct}%)`).join("; ")}.` : "No budgets set yet — add one in FP&A for variance analysis."} Limitation: ${st.series.length} months of history, missing months are not invented.`);
  }
  if (plan.has("compliance")) {
    const dls = await db.select().from(schema.deadlines).where(eq(schema.deadlines.clientId, clientId));
    const overdue = dls.filter(d => d.status === "overdue"), soon = dls.filter(d => d.status === "upcoming");
    step("Compliance Department Agent", "Compliance", "deadline_monitor", "FBR / SECP / provincial deadline monitoring (Deadline Management role)",
      `${overdue.length} overdue (escalate to assignee/owner), ${soon.length} upcoming.${soon[0] ? ` Next: ${soon[0].title} due ${soon[0].dueDate}${soon[0].assignee ? `, assigned to ${soon[0].assignee}` : ", unassigned"}.` : ""} Deadlines are user-entered obligations — FinPilot does not invent official filing dates. SECP/FBR connectors are sandbox until authorized credentials connect; in-app notifications only (no email provider).`, overdue.length ? "attention" : "done");
  }
  const stFinal = await computeState(ctx, actor, clientId);
  step("Independent Validation Agent", "Core", "trial_balance_tie_out", "Re-check journals balance & trial balance ties",
    stFinal && stFinal.tbDebit === stFinal.tbCredit
      ? `Trial balance ties at PKR ${stFinal.tbDebit.toLocaleString()}. Every journal validated debit = credit at creation. Zero LLM-computed figures in deliverables.`
      : "WARNING: trial balance does not tie — investigate before relying on statements.",
    stFinal && stFinal.tbDebit === stFinal.tbCredit ? "done" : "attention");
  const awaiting = steps.some(s => s.status === "awaiting_approval");
  const summary = `${steps.length} agent steps for ${client.name}: ${drafted} journals drafted, ${matched} bank matches, ${newFindings} new findings.${awaiting ? " Awaiting your approval." : ""}`;
  const [wf] = await db.insert(schema.workflows).values({
    clientId, instruction, status: awaiting ? "awaiting_approval" : "completed", steps: JSON.stringify(steps), summary,
  }).returning();
  await log(ctx, actor, "workflow", `${instruction} → ${summary}`, clientId);
  return { workflowId: wf?.id ?? 0, summary, steps };
}

const stepSchema = z.object({ agent: z.string(), dept: z.string(), action: z.string(), result: z.string(), status: z.string(), tool: z.string(), ms: z.number(), role: z.string().default("") });

export const Actions = {
  getState: defineAction({
    description: "Full FinPilot state for a client in this single workspace: KPIs, ledger, period statements, tax estimate breakdown, aging, findings, exact-resource approvals, integrations, audit trail.",
    request: z.object({
      clientId: z.number().int().default(0),
      from: z.string().max(10).default(""), to: z.string().max(10).default(""),
    }),
    response: z.object({ state: z.any() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireAuthenticated(actor);
      // Pure read — seeding/repair happen only via explicit mutation actions.
      const period = { from: isValidDate(args.from) ? args.from : "", to: isValidDate(args.to) ? args.to : "" };
      return { state: await computeState(ctx, actor, args.clientId, period) };
    },
  }),
  seedSample: defineAction({
    description: "Seeds labeled sample clients if the workspace is empty.",
    request: z.object({}), response: z.object({ seeded: z.boolean(), clients: z.number() }),
    async handler(ctx) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await ensureIntegrations(ctx); await ensureTaxRuleVersion(ctx, await getRules(ctx));
      await dbOf(ctx).delete(schema.settings).where(eq(schema.settings.key, "seeded_once"));
      const r = await seed(ctx, actor); ctx.invalidateQueries(); return r;
    },
  }),
  runWorkflow: defineAction({
    description: "Orchestrator: LLM classifies the instruction (validated result drives the plan; keyword planner is the fallback), department agents execute deterministic tools, sensitive actions go to exact-resource approval.",
    request: z.object({
      clientId: z.number().int(), instruction: z.string().trim().min(3).max(500),
      idempotencyKey: z.string().trim().min(8).max(120).optional(),
    }),
    response: z.object({ workflowId: z.number(), summary: z.string(), steps: z.array(stepSchema) }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      const client = await requireClient(ctx, actor, args.clientId);
      const db = dbOf(ctx);
      const runKey = args.idempotencyKey ? scopedKey(actor, args.clientId, "runWorkflow", args.idempotencyKey) : "";
      if (runKey) {
        const [prior] = await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, runKey));
        if (prior) return JSON.parse(prior.resultJson) as { workflowId: number; summary: string; steps: Step[] };
      }
      await ensureIntegrations(ctx); await ensureTaxRuleVersion(ctx, await getRules(ctx));
      await repairLegacyApprovals(ctx);
      // LLM classification is USED when it validates; two attempts, then deterministic fallback.
      let plan: Set<DeptKey> | null = null;
      let planSource = "deterministic keyword planner (LLM unavailable)";
      const fullClose = /complete the monthly|full close|complete.*everything/.test(args.instruction.toLowerCase());
      if (fullClose) { plan = keywordPlan(args.instruction); planSource = "explicit full-close instruction (all departments)"; }
      else {
        // Google Gemini first when configured (real API call, labelled as
        // such); runtime inference second; keyword planner last.
        const googleCfg = googleConfigFromProcessEnv();
        if (googleCfg.gemini) {
          try {
            const classified = await geminiClassifyInstruction(googleCfg, args.instruction);
            plan = new Set(classified.departments);
            planSource = `Google Gemini classification (${googleCfg.gemini.model}, intent: ${classified.intent.slice(0, 80)})`;
            await recordGoogleResult(ctx, "Google Gemini", true);
          } catch (e) {
            await recordGoogleResult(ctx, "Google Gemini", false, e instanceof Error ? e.message : String(e));
          }
        }
        for (let attempt = 0; attempt < 2 && !plan; attempt++) {
          try {
            const classified = await ctx.inference.complete(
              `Classify which finance departments this instruction needs. Instruction: "${args.instruction}". Departments: accounting, tax, audit, fpa, compliance, forensic. Return only departments genuinely required.`,
              { schema: z.object({ departments: z.array(z.enum(["accounting", "tax", "audit", "fpa", "compliance", "forensic"])).min(1), intent: z.string() }), timeout_secs: 20 });
            plan = new Set(classified.departments);
            planSource = `runtime LLM classification (intent: ${classified.intent.slice(0, 80)})`;
          } catch { /* retry once, then fallback */ }
        }
        if (!plan) plan = keywordPlan(args.instruction);
      }
      const r = await runOrchestrator(ctx, actor, client, args.instruction, plan, planSource);
      if (runKey)
        await db.insert(schema.idempotencyKeys).values({ key: runKey, action: "runWorkflow", resultJson: JSON.stringify(r) }).onConflictDoNothing();
      ctx.invalidateQueries(); return r;
    },
  }),
  decideApproval: defineAction({
    description: "Human approval gate: decides ONLY the exact resources bound to this approval (journal/tax-calculation IDs). Conditional transition makes repeated decisions safe no-ops.",
    request: z.object({ approvalId: z.number().int(), approve: z.boolean(), reason: z.string().trim().max(300).default("") }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireApprover(actor);
      const db = dbOf(ctx);
      await repairLegacyApprovals(ctx);
      const [ap] = await db.select().from(schema.approvals).where(eq(schema.approvals.id, args.approvalId));
      if (!ap) return { ok: false, message: "Approval not found." };
      await requireClient(ctx, actor, ap.clientId);
      if (ap.status !== "pending")
        return { ok: false, message: `Approval #${ap.id} was already ${ap.status} — repeated decision ignored, nothing changed.` };
      const resources = await db.select().from(schema.approvalResources).where(eq(schema.approvalResources.approvalId, ap.id));
      // CRITICAL: re-validate accounting period at approval time. A journal
      // drafted while its period was open must not post after the period closed.
      if (args.approve && ap.kind === "journal_posting") {
        const periods = await db.select().from(schema.accountingPeriods).where(eq(schema.accountingPeriods.clientId, ap.clientId));
        for (const rid of resources.filter(r => r.resourceKind === "journal").map(r => r.resourceId)) {
          const [j] = await db.select().from(schema.journals).where(eq(schema.journals.id, rid));
          if (j && j.status === "draft") {
            const guard = periodGuard(j.date, periods);
            if (!guard.ok) {
              await log(ctx, actor, "approval_blocked_closed_period",
                `Approval #${ap.id} blocked: journal #${j.id} dated ${j.date}. ${guard.error} No ledger balances changed; approval remains pending.`,
                ap.clientId, { resource: `journal#${j.id}`, prevState: "draft", newState: "draft (blocked)" });
              ctx.invalidateQueries();
              return { ok: false, message: `Posting blocked: ${guard.error} Journal #${j.id} remains draft and approval #${ap.id} remains pending. No balances changed.` };
            }
          }
        }
      }
      let message = "";
      if (ap.kind === "journal_posting") {
        const journalIds = resources.filter(r => r.resourceKind === "journal").map(r => r.resourceId);
        const statements: BatchItem<"sqlite">[] = [];
        let affected = 0, skipped = 0;
        for (const jid of journalIds) {
          const [j] = await db.select().from(schema.journals).where(eq(schema.journals.id, jid));
          if (!j || j.clientId !== ap.clientId || j.status !== "draft") { skipped++; continue; }
          statements.push(db.update(schema.journals).set({ status: args.approve ? "posted" : "rejected" })
            .where(and(eq(schema.journals.id, jid), eq(schema.journals.clientId, ap.clientId), eq(schema.journals.status, "draft"))));
          if (j.transactionId) {
            if (args.approve) {
              statements.push(db.update(schema.transactions).set({ status: "posted" })
                .where(and(eq(schema.transactions.id, j.transactionId), eq(schema.transactions.clientId, ap.clientId), eq(schema.transactions.status, "pending"))));
              const [invoice] = await db.select().from(schema.invoices).where(and(
                eq(schema.invoices.clientId, ap.clientId), eq(schema.invoices.transactionId, j.transactionId)));
              if (invoice && invoice.status === "pending_approval")
                statements.push(db.update(schema.invoices).set({ status: "open" })
                  .where(and(eq(schema.invoices.id, invoice.id), eq(schema.invoices.status, "pending_approval"))));
            }
            // Payment allocations affect the AP/AR subledger only when the corresponding
            // settlement journal is approved. Rejected allocations never reduce outstanding.
            const allocationsForJournal = await db.select().from(schema.paymentAllocations).where(eq(schema.paymentAllocations.journalId, jid));
            for (const allocation of allocationsForJournal.filter(x => x.status === "pending")) {
              // The invoice update is deliberately ordered BEFORE the allocation status
              // transition and gated by allocation.status='pending'. If two approvers
              // race on the same approval, only the first batch can consume the reserve.
              const pendingAllocationExists = sql`EXISTS (
                SELECT 1 FROM payment_allocations pa WHERE pa.id = ${allocation.id} AND pa.status = 'pending'
              )`;
              if (args.approve) {
                statements.push(db.update(schema.invoices).set({
                  paidAmount: sql`${schema.invoices.paidAmount} + ${allocation.amount}`,
                  reservedAmount: sql`${schema.invoices.reservedAmount} - ${allocation.amount}`,
                  status: sql`CASE WHEN ${schema.invoices.paidAmount} + ${allocation.amount} >= ${schema.invoices.amount} THEN 'paid' ELSE 'partial' END`,
                }).where(and(
                  eq(schema.invoices.id, allocation.invoiceId), eq(schema.invoices.clientId, ap.clientId),
                  sql`${schema.invoices.reservedAmount} >= ${allocation.amount}`, pendingAllocationExists,
                )));
                statements.push(db.update(schema.paymentAllocations).set({ status: "posted" })
                  .where(and(eq(schema.paymentAllocations.id, allocation.id), eq(schema.paymentAllocations.status, "pending"))));
              } else {
                statements.push(db.update(schema.invoices).set({
                  reservedAmount: sql`${schema.invoices.reservedAmount} - ${allocation.amount}`,
                }).where(and(
                  eq(schema.invoices.id, allocation.invoiceId), eq(schema.invoices.clientId, ap.clientId),
                  sql`${schema.invoices.reservedAmount} >= ${allocation.amount}`, pendingAllocationExists,
                )));
                statements.push(db.update(schema.paymentAllocations).set({ status: "rejected" })
                  .where(and(eq(schema.paymentAllocations.id, allocation.id), eq(schema.paymentAllocations.status, "pending"))));
                statements.push(db.update(schema.transactions).set({ status: "rejected" })
                  .where(and(eq(schema.transactions.id, allocation.transactionId ?? -1), eq(schema.transactions.clientId, ap.clientId), eq(schema.transactions.status, "pending"))));
              }
            }
          }
          affected++;
        }
        statements.unshift(db.update(schema.approvals)
          .set({ status: args.approve ? "approved" : "rejected", decidedBy: actor.actorId, decidedAt: new Date(), decisionReason: args.reason })
          .where(and(eq(schema.approvals.id, ap.id), eq(schema.approvals.status, "pending"))));
        const [first, ...rest] = statements;
        if (first) await db.batch([first, ...rest]); // approval + postings commit together or not at all
        message = args.approve
          ? `Posted exactly ${affected} journal(s) bound to approval #${ap.id} (${journalIds.map(id => `#${id}`).join(", ") || "none"}).${skipped ? ` ${skipped} skipped (not draft / wrong client).` : ""} No other journals or transactions were touched.`
          : `Rejected exactly ${affected} draft journal(s) bound to approval #${ap.id}. Ordinary source transactions remain pending for re-drafting; any linked payment allocation was marked rejected and did not reduce invoice outstanding. Nothing was posted.`;
      } else {
        await db.update(schema.approvals)
          .set({ status: args.approve ? "approved" : "rejected", decidedBy: actor.actorId, decidedAt: new Date(), decisionReason: args.reason })
          .where(and(eq(schema.approvals.id, ap.id), eq(schema.approvals.status, "pending")));
        if (ap.kind === "tax_filing") {
        const calcIds = resources.filter(r => r.resourceKind === "tax_calculation").map(r => r.resourceId);
        message = args.approve
          ? `Tax estimate pack${calcIds.length ? ` (calculation #${calcIds.join(", #")})` : ""} approved in sandbox. This is an unverified estimate, not a filing. Connect authorized FBR credentials for live submission — FinPilot never fakes one.`
          : "Tax estimate pack rejected; agents revise on next run. Nothing was filed.";
        } else {
          message = args.approve ? `Approved: ${ap.title}.` : `Rejected: ${ap.title}.`;
        }
      }
      const stillPending = (await db.select().from(schema.approvals).where(eq(schema.approvals.clientId, ap.clientId)))
        .some(a => a.status === "pending");
      if (!stillPending) {
        const wfs = await db.select().from(schema.workflows).where(eq(schema.workflows.clientId, ap.clientId));
        for (const w of wfs.filter(w => w.status === "awaiting_approval"))
          await db.update(schema.workflows).set({ status: "completed" }).where(eq(schema.workflows.id, w.id));
      }
      await log(ctx, actor, args.approve ? "approve" : "reject", `Approval #${ap.id} (${ap.kind}, resources: ${resources.map(r => `${r.resourceKind}#${r.resourceId}`).join(", ") || "none"})${args.reason ? ` Reason: ${args.reason}.` : ""} — ${message}`, ap.clientId, { resource: `approval#${ap.id}`, prevState: "pending", newState: args.approve ? "approved" : "rejected" });
      ctx.invalidateQueries(); return { ok: true, message };
    },
  }),
  addClient: defineAction({
    description: "Creates a real (non-sample) client with isolated books, its own chart of accounts, financial-year and tax registration settings.",
    request: z.object({
      name: z.string().trim().min(2).max(120), sector: z.string().trim().min(2).max(120),
      entityType: z.string().trim().min(2).max(80), ntn: z.string().trim().max(40).default(""),
      fyStartMonth: z.number().int().min(1).max(12).default(7),
      jurisdiction: z.string().trim().max(80).default("Federal (FBR)"),
      registrationStatus: z.string().trim().max(40).default("unknown"),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      const db = dbOf(ctx);
      const fyEnd = args.fyStartMonth === 7 ? "30 June" : `month ${args.fyStartMonth === 1 ? 12 : args.fyStartMonth - 1}`;
      const [c] = await db.insert(schema.clients).values({
        name: args.name, sector: args.sector, entityType: args.entityType, ntn: args.ntn || "—", fyEnd, isSample: 0,
        workspaceId: actor.workspaceId, ownerId: actor.actorId, fyStartMonth: args.fyStartMonth,
        jurisdiction: args.jurisdiction, registrationStatus: args.registrationStatus,
      }).returning();
      if (!c) throw new Error("client create failed");
      await ensureAccounts(ctx, c.id); await ensureIntegrations(ctx); await ensureTaxRuleVersion(ctx, await getRules(ctx));
      await log(ctx, actor, "add_client", args.name, c.id);
      ctx.invalidateQueries(); return { id: c.id };
    },
  }),
  updateClientSettings: defineAction({
    description: "Updates a client's financial year, jurisdiction and tax registration status.",
    request: z.object({
      clientId: z.number().int(), fyStartMonth: z.number().int().min(1).max(12),
      jurisdiction: z.string().trim().min(2).max(80), registrationStatus: z.string().trim().min(2).max(40),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      await dbOf(ctx).update(schema.clients).set({
        fyStartMonth: args.fyStartMonth, jurisdiction: args.jurisdiction, registrationStatus: args.registrationStatus,
        fyEnd: args.fyStartMonth === 7 ? "30 June" : `month ${args.fyStartMonth === 1 ? 12 : args.fyStartMonth - 1}`,
      }).where(eq(schema.clients.id, args.clientId));
      await log(ctx, actor, "update_client_settings", `FY start month ${args.fyStartMonth}, ${args.jurisdiction}, ${args.registrationStatus}`, args.clientId);
      ctx.invalidateQueries(); return { ok: true };
    },
  }),
  addTransaction: defineAction({
    description: "Adds a transaction; Accounting agent classifies and drafts ONE balanced journal bound to its own approval. Idempotency key prevents duplicates.",
    request: z.object({
      clientId: z.number().int(), date: z.string().min(10).max(10),
      description: z.string().trim().min(2).max(200), counterparty: z.string().trim().min(1).max(120),
      amount: z.number().int().positive().max(1000000000), kind: z.enum(["income", "expense"]),
      taxClass: z.enum(["taxable", "exempt"]).default("taxable"), dueDate: z.string().max(10).default(""),
      txnType: z.enum(["cash_sale", "bank_receipt", "credit_sale", "cash_expense", "bank_expense", "credit_purchase", "supplier_payment", "customer_receipt", "transfer", "other"]).default("other"),
      hasDoc: z.boolean().default(false),
      idempotencyKey: z.string().trim().min(8).max(120).optional(),
    }),
    response: z.object({ id: z.number(), category: z.string(), duplicate: z.boolean() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      if (!isValidDate(args.date)) throw new Error("Invalid transaction date.");
      if (args.dueDate && !isValidDate(args.dueDate)) throw new Error("Invalid due date.");
      if (!transactionTypeMatchesKind(args.kind, args.txnType))
        throw new Error(`Transaction type ${args.txnType} is not valid for ${args.kind}. Choose a matching activity type or Other / classify.`);
      if (requiresInvoiceAllocation(args.txnType))
        throw new Error("Customer receipts and supplier payments must be allocated to a specific invoice in the AP/AR subledger. Use the Allocate payment action so invoice balances and the general ledger stay linked.");
      const db = dbOf(ctx);
      const idemKey = args.idempotencyKey ? scopedKey(actor, args.clientId, "addTransaction", args.idempotencyKey) : null;
      if (idemKey) {
        const [dup] = await db.select().from(schema.transactions)
          .where(and(eq(schema.transactions.idempotencyKey, idemKey), eq(schema.transactions.clientId, args.clientId)));
        if (dup) return { id: dup.id, category: dup.category, duplicate: true };
      }
      // Validate period BEFORE any write so a refusal leaves no orphan transaction.
      const periods = await db.select().from(schema.accountingPeriods).where(eq(schema.accountingPeriods.clientId, args.clientId));
      const guard = periodGuard(args.date, periods);
      if (!guard.ok) throw new Error(guard.error);
      const rules = await getRules(ctx);
      const history = await db.select().from(schema.transactions).where(eq(schema.transactions.clientId, args.clientId));
      const fromHistory = classifyWithHistory(args.counterparty, history);
      const { category, code } = fromHistory ?? classify(args.description, args.kind);
      const signed = args.kind === "income" ? args.amount : -args.amount;
      const [row] = await db.insert(schema.transactions).values({
        clientId: args.clientId, date: args.date, description: args.description, counterparty: args.counterparty,
        amount: signed, kind: args.kind, category, accountCode: code, source: "manual", ref: "—", status: "pending", hasDoc: args.hasDoc ? 1 : 0,
        taxClass: args.taxClass, dueDate: args.dueDate, idempotencyKey: idemKey, txnType: args.txnType,
      }).returning();
      if (!row) throw new Error("txn failed");
      let jid: number | null = null;
      try {
        jid = await postJournal(ctx, args.clientId, args.date, `Draft: ${args.description}`, "agent",
          journalLinesFor({ kind: args.kind, category, accountCode: code, amount: signed, source: "manual", taxClass: args.taxClass, txnType: args.txnType, hasDoc: args.hasDoc ? 1 : 0 }, rules.salesTaxRate),
          { status: "draft", transactionId: row.id });
        await createApproval(ctx, args.clientId, "journal_posting", `Post journal — ${args.description}`,
          `Authorizes ONLY journal #${jid} for transaction #${row.id}. Classified ${category} (${code})${fromHistory ? ` from counterparty history (${fromHistory.basis}) — reviewable` : " by keyword"}. Type ${args.txnType}. PKR ${args.amount.toLocaleString()}, tax class ${args.taxClass}. Input tax ${args.hasDoc ? "claimed with document evidence" : "NOT claimed (no document evidence)"}.`,
          args.amount, "journal", [jid]);
        await log(ctx, actor, "classify", `${args.description} → ${category} (txn #${row.id}, journal #${jid})`, args.clientId);
      } catch (error) {
        await rollbackDraftChain(ctx, jid, row.id);
        throw error;
      }
      ctx.invalidateQueries();
      return { id: row.id, category, duplicate: false };
    },
  }),
  importCsv: defineAction({
    description: "Imports transaction CSV (header-aware, quoted cells supported) as pending transactions. Re-importing the identical file is detected and skipped.",
    request: z.object({ clientId: z.number().int(), csv: z.string().min(5).max(200000),
      txnType: z.enum(["cash_sale", "bank_receipt", "credit_sale", "cash_expense", "bank_expense", "credit_purchase", "supplier_payment", "customer_receipt", "transfer", "other"]).default("other"),
      dateCol: z.number().int().min(0).max(20).optional(), descCol: z.number().int().min(0).max(20).optional(),
      counterpartyCol: z.number().int().min(0).max(20).optional(), amountCol: z.number().int().min(0).max(20).optional(),
      debitCol: z.number().int().min(0).max(20).optional(), creditCol: z.number().int().min(0).max(20).optional() }),
    response: z.object({ imported: z.number(), skipped: z.number(), duplicate: z.boolean() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      if (requiresInvoiceAllocation(args.txnType))
        throw new Error("CSV import cannot create unlinked customer receipts or supplier payments. Import the bank movement as a receipt/expense, then allocate it to the specific AP/AR invoice.");
      const db = dbOf(ctx);
      const fileKey = `csv:${args.clientId}:${fingerprint([args.csv])}`;
      const [prior] = await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, fileKey));
      if (prior) return { imported: 0, skipped: 0, duplicate: true };
      const rows = parseCsv(args.csv).slice(0, 1000);
      let col = { date: 0, description: 1, counterparty: 2, amount: 3 };
      let start = 0;
      const header = (rows[0] ?? []).map(c => c.trim().toLowerCase());
      if (header.some(h => /date|amount|description/.test(h))) {
        start = 1;
        const find = (re: RegExp, fallback: number) => { const i = header.findIndex(h => re.test(h)); return i >= 0 ? i : fallback; };
        col = { date: find(/date/, 0), description: find(/desc|detail|narration/, 1), counterparty: find(/counter|vendor|customer|party|name/, 2), amount: find(/amount|value|total/, 3) };
      }
      if (args.dateCol !== undefined) col.date = args.dateCol;
      if (args.descCol !== undefined) col.description = args.descCol;
      if (args.counterpartyCol !== undefined) col.counterparty = args.counterpartyCol;
      if (args.amountCol !== undefined) col.amount = args.amountCol;
      let imported = 0, skipped = 0;
      const stmts: BatchItem<"sqlite">[] = [];
      for (const p of rows.slice(start)) {
        const date = (p[col.date] ?? "").trim();
        if (!isValidDate(date)) { skipped++; continue; }
        let amount = Math.round(Number((p[col.amount] ?? "").replace(/[^0-9.-]/g, "")));
        if (args.debitCol !== undefined || args.creditCol !== undefined) {
          const dr = Math.abs(Number((p[args.debitCol ?? -1] ?? "").replace(/[^0-9.-]/g, "")) || 0);
          const cr = Math.abs(Number((p[args.creditCol ?? -1] ?? "").replace(/[^0-9.-]/g, "")) || 0);
          amount = Math.round(cr - dr);
        }
        const description = (p[col.description] ?? "").trim();
        if (!amount || !description) { skipped++; continue; }
        const kind = amount > 0 ? "income" : "expense";
        if (!transactionTypeMatchesKind(kind, args.txnType)) { skipped++; continue; }
        const { category, code } = classify(description, kind);
        stmts.push(db.insert(schema.transactions).values({
          clientId: args.clientId, date, description, counterparty: (p[col.counterparty] ?? "").trim() || "Unknown",
          amount, kind, category, accountCode: code, source: "csv", ref: "—", status: "pending", hasDoc: 0, taxClass: "taxable",
          txnType: args.txnType,
        }));
        imported++;
      }
      const [cf, ...cr2] = stmts;
      if (cf) await db.batch([cf, ...cr2]); // import lands atomically
      await db.insert(schema.idempotencyKeys).values({ key: fileKey, action: "importCsv", resultJson: JSON.stringify({ imported, skipped }) }).onConflictDoNothing();
      await log(ctx, actor, "import_csv", `${imported} imported as type ${args.txnType} (explicit classification, pending review), ${skipped} skipped`, args.clientId);
      ctx.invalidateQueries(); return { imported, skipped, duplicate: false };
    },
  }),
  importBankStatement: defineAction({
    description: "Imports a bank statement CSV into bank-line records ONLY (never accounting transactions), with column mapping and duplicate-line detection.",
    request: z.object({
      clientId: z.number().int(), filename: z.string().trim().min(1).max(160).default("bank-statement.csv"),
      csv: z.string().min(5).max(300000),
      dateCol: z.number().int().min(0).max(20).default(0), descCol: z.number().int().min(0).max(20).default(1),
      amountCol: z.number().int().min(0).max(20).default(2),
    }),
    response: z.object({ imported: z.number(), duplicates: z.number(), skipped: z.number(), importId: z.number() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      const db = dbOf(ctx);
      const rows = parseCsv(args.csv).slice(0, 2000);
      const existing = new Set((await db.select().from(schema.bankLines).where(eq(schema.bankLines.clientId, args.clientId)))
        .map(b => b.fingerprint).filter(Boolean));
      const [imp] = await db.insert(schema.bankImports).values({
        clientId: args.clientId, filename: args.filename, fingerprint: fingerprint([args.csv]), rowCount: 0, duplicateCount: 0,
      }).returning();
      if (!imp) throw new Error("bank import failed");
      let imported = 0, duplicates = 0, skipped = 0;
      for (const p of rows) {
        const date = (p[args.dateCol] ?? "").trim();
        if (!isValidDate(date)) { skipped++; continue; }
        const amount = Math.round(Number((p[args.amountCol] ?? "").replace(/[^0-9.-]/g, "")));
        const description = (p[args.descCol] ?? "").trim() || "Bank line";
        if (!amount) { skipped++; continue; }
        const fp = fingerprint([args.clientId, date, amount, description.replace(/^Bank:\s*/i, "")]);
        if (existing.has(fp)) { duplicates++; continue; }
        existing.add(fp);
        await db.insert(schema.bankLines).values({
          clientId: args.clientId, date, description, amount, matchedTxnId: null,
          importId: imp.id, fingerprint: fp, matchStatus: "unmatched",
        });
        imported++;
      }
      await db.update(schema.bankImports).set({ rowCount: imported, duplicateCount: duplicates }).where(eq(schema.bankImports.id, imp.id));
      await log(ctx, actor, "import_bank_statement", `${args.filename}: ${imported} bank lines imported, ${duplicates} duplicates skipped, ${skipped} invalid rows. No accounting transactions created.`, args.clientId);
      ctx.invalidateQueries();
      return { imported, duplicates, skipped, importId: imp.id };
    },
  }),
  matchBankLine: defineAction({
    description: "Manually matches (or unmatches) one bank line to one ledger transaction of the same client.",
    request: z.object({ bankLineId: z.number().int(), txnId: z.number().int().nullable() }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      const db = dbOf(ctx);
      const [bl] = await db.select().from(schema.bankLines).where(eq(schema.bankLines.id, args.bankLineId));
      if (!bl) return { ok: false, message: "Bank line not found." };
      await requireClient(ctx, actor, bl.clientId);
      if (args.txnId === null) {
        await db.update(schema.bankLines).set({ matchedTxnId: null, matchStatus: "unmatched", matchedBy: "" }).where(eq(schema.bankLines.id, bl.id));
        await log(ctx, actor, "bank_unmatch", `Bank line #${bl.id} unmatched`, bl.clientId);
        ctx.invalidateQueries(); return { ok: true, message: "Bank line unmatched." };
      }
      const [txn] = await db.select().from(schema.transactions).where(eq(schema.transactions.id, args.txnId));
      if (!txn || txn.clientId !== bl.clientId) return { ok: false, message: "Transaction not found for this client." };
      if (txn.status !== "posted") return { ok: false, message: "Only posted ledger transactions can be matched to a bank statement. Draft and pending items must be approved first." };
      if (Math.sign(txn.amount) !== Math.sign(bl.amount))
        return { ok: false, message: "Bank statement direction does not match the ledger transaction (deposit vs withdrawal). Choose a transaction with the same direction." };
      const conflict = (await db.select().from(schema.bankLines).where(eq(schema.bankLines.clientId, bl.clientId)))
        .find(b => b.matchedTxnId === txn.id && b.id !== bl.id);
      if (conflict) return { ok: false, message: `Transaction #${txn.id} is already matched to bank line #${conflict.id}.` };
      const cand = scoreBankCandidates(bl, [txn])[0];
      await db.update(schema.bankLines).set({ matchedTxnId: txn.id, matchStatus: "matched", matchConfidence: cand?.confidence ?? 0, matchedBy: `manual:${actor.actorId}` })
        .where(eq(schema.bankLines.id, bl.id));
      await log(ctx, actor, "bank_match", `Bank line #${bl.id} manually matched to transaction #${txn.id}`, bl.clientId);
      ctx.invalidateQueries();
      return { ok: true, message: `Matched to “${txn.description}”${txn.amount !== bl.amount ? ` — note amounts differ (bank ${bl.amount.toLocaleString()} vs ledger ${txn.amount.toLocaleString()}), partial/fee difference remains for review` : ""}.` };
    },
  }),
  extractDocument: defineAction({
    description: "Document Intelligence: stores the original file (PDF/JPEG/PNG, hash + metadata) and extracts with confidence — Google Document AI first for files when configured, then Google Gemini, then runtime inference, then deterministic fallback. Provenance is recorded; missing date/total is never invented and goes to human review.",
    request: z.object({
      clientId: z.number().int(), name: z.string().trim().min(1).max(160),
      text: z.string().max(20000).default(""),
      imageBase64: z.string().max(9000000).default(""), imageMime: z.string().max(40).default(""),
      fileBase64: z.string().max(9000000).default(""), fileMime: z.string().max(60).default(""),
    }),
    response: z.object({
      vendor: z.string(), total: z.number(), date: z.string(), kind: z.string(), message: z.string(),
      confidence: z.number(), reviewStatus: z.string(), sha256: z.string(),
      provider: z.string(), provenance: z.string(),
    }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      const db = dbOf(ctx);
      const b64 = args.fileBase64 || args.imageBase64;
      const declaredMime = args.fileMime || args.imageMime;
      let blobKey = "", sha = "", mime = "", size = 0;
      let visionImage: { dataBase64: string; mimeType: "image/jpeg" | "image/png" } | undefined;
      let pdfText = "", pdfPages = 0;
      if (b64) {
        let bytes: Uint8Array;
        try { bytes = base64ToBytes(b64); } catch { throw new Error("Uploaded file could not be decoded."); }
        size = bytes.length;
        if (size === 0 || size > 6 * 1024 * 1024) throw new Error("File must be between 1 byte and 6 MB.");
        const sniffed = sniffMime(bytes);
        if (!sniffed) throw new Error("Unsupported file: only PDF, JPEG and PNG originals are accepted (checked by file signature, not extension).");
        if (declaredMime && declaredMime !== sniffed)
          throw new Error(`File type mismatch: declared ${declaredMime} but signature is ${sniffed}. Upload refused.`);
        mime = sniffed;
        sha = await sha256Hex(bytes);
        blobKey = `docs/${args.clientId}/${sha}`;
        await ctx.blobs.put(blobKey, bytes as unknown as ArrayBuffer, { contentType: mime });
        if (mime === "image/jpeg" || mime === "image/png") visionImage = { dataBase64: b64, mimeType: mime };
        if (mime === "application/pdf") {
          const extracted = await extractPdfText(bytes);
          pdfText = extracted.text.slice(0, 20000); pdfPages = extracted.pages;
        }
        // Duplicate original detection by hash (same client).
        const dupDoc = (await db.select().from(schema.documents).where(eq(schema.documents.clientId, args.clientId)))
          .find(d => d.sha256 && d.sha256 === sha);
        if (dupDoc) throw new Error(`Duplicate document: identical file already stored as document #${dupDoc.id} (${dupDoc.name}, sha256 ${sha.slice(0, 12)}…). Upload refused to prevent double-counting.`);
      }
      const outSchema = z.object({
        vendor: z.string(), total: z.number().nullable(), date: z.string().nullable(),
        kind: z.enum(["income", "expense"]), description: z.string(), confidence: z.number().min(0).max(100),
        invoiceNo: z.string().default(""), currency: z.string().default("PKR"),
        subtotal: z.number().nullable().default(null), taxAmount: z.number().nullable().default(null),
        docType: z.enum(["invoice", "receipt", "bank_statement", "tax_document", "payroll", "other"]).default("invoice"),
        lineItems: z.array(z.object({ description: z.string(), amount: z.number() })).max(50).default([]),
      });
      let out: ExtractedDocument | null = null;
      let provider = "deterministic-fallback";
      let provenance = "Deterministic text fallback (no model read this document)";
      let googleEntities: { type: string; mentionText: string; confidence: number }[] = [];
      const googleNotes: string[] = [];
      const sourceText = args.text.trim() || pdfText;
      const googleCfg = googleConfigFromProcessEnv();
      // 1) Google Document AI (Invoice Parser) for uploaded files — the OCR
      //    path for scanned PDFs/images — only when really configured.
      if (b64 && mime && googleCfg.documentAi) {
        try {
          const r = await documentAiProcessDocument(googleCfg, { dataBase64: b64, mimeType: mime });
          out = r.extracted; googleEntities = r.entities;
          provider = "google-document-ai";
          provenance = `Extracted by Google Document AI (Invoice Parser, ${googleCfg.documentAi.location}), confidence ${out.confidence}%`;
          await recordGoogleResult(ctx, "Google Document AI", true);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          await recordGoogleResult(ctx, "Google Document AI", false, msg);
          googleNotes.push(`Document AI call failed (${sanitizeGoogleError(msg)}); fell back to the next extractor`);
        }
      }
      // 2) Google Gemini structured extraction when configured.
      if (!out && googleCfg.gemini && (b64 || sourceText)) {
        try {
          out = await geminiExtractDocument(googleCfg, {
            name: args.name, text: sourceText,
            inline: b64 && mime ? { mimeType: mime, dataBase64: b64 } : undefined,
          });
          provider = "google-gemini";
          provenance = `Extracted by Google Gemini (${googleCfg.gemini.model}), confidence ${out.confidence}%`;
          await recordGoogleResult(ctx, "Google Gemini", true);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          await recordGoogleResult(ctx, "Google Gemini", false, msg);
          googleNotes.push(`Gemini call failed (${sanitizeGoogleError(msg)}); fell back to the next extractor`);
        }
      }
      // 3) Muse runtime inference (not Google; does not use GCP credits).
      if (!out && (visionImage || sourceText)) {
        try {
          out = await ctx.inference.complete(
            `Extract structured data from this financial document. File: ${args.name}. Text: ${sourceText || "(see image)"}. Rules: total is gross PKR as a positive number, or null if not clearly present — never guess. date is YYYY-MM-DD only if printed on the document, otherwise null — never invent a date. kind is expense for vendor bills, income for sales invoices we issued. Classify docType, capture invoice number, currency, subtotal, tax amount and line items only if printed. confidence is your honest 0-100 extraction confidence.`,
            { schema: outSchema, images: visionImage ? [visionImage] : undefined, timeout_secs: 60 });
          provider = "runtime-inference";
          provenance = `Extracted by runtime LLM layer (not Google), confidence ${Math.round(out.confidence)}%`;
        } catch { out = null; }
      }
      if (!out) {
        const totalMatch = sourceText.match(/[\d,]{4,}/)?.[0];
        const dateMatch = sourceText.match(/\d{4}-\d{2}-\d{2}/)?.[0];
        out = {
          vendor: args.name.replace(/\.[^.]+$/, ""),
          total: totalMatch ? Number(totalMatch.replace(/,/g, "")) : null,
          date: dateMatch && isValidDate(dateMatch) ? dateMatch : null,
          kind: "expense", description: sourceText.slice(0, 120) || args.name,
          confidence: totalMatch && dateMatch ? 40 : 10,
          invoiceNo: "", currency: "PKR", subtotal: null, taxAmount: null, docType: "other", lineItems: [],
        };
      }
      // Deterministic validation of extraction arithmetic — LLM output is checked, not trusted.
      const validationIssues: string[] = [];
      if (out.subtotal != null && out.taxAmount != null && out.total != null &&
          Math.abs(out.subtotal + out.taxAmount - out.total) > 1)
        validationIssues.push(`subtotal ${out.subtotal.toLocaleString()} + tax ${out.taxAmount.toLocaleString()} != total ${out.total.toLocaleString()}`);
      const lineSum = out.lineItems.reduce((a, l) => a + l.amount, 0);
      if (out.lineItems.length && out.subtotal != null && Math.abs(lineSum - out.subtotal) > 1)
        validationIssues.push(`line items sum ${lineSum.toLocaleString()} != subtotal ${out.subtotal.toLocaleString()}`);
      if (mime === "application/pdf" && !pdfText.trim() &&
          provider !== "google-document-ai" && provider !== "google-gemini")
        validationIssues.push(googleCfg.documentAi || googleCfg.gemini
          ? "PDF has no extractable text (scanned/image PDF) and the Google extractor did not return a result — human review required"
          : "PDF has no extractable text (scanned/image PDF) — OCR not performed (Google Document AI not configured); human review required");
      const total = out.total && out.total > 0 ? Math.round(out.total) : 0;
      const date = out.date && isValidDate(out.date) ? out.date : "";
      const needsReview = !total || !date || out.confidence < 50 || validationIssues.length > 0;
      const reviewStatus = needsReview ? "needs_review" : "extracted";
      const [doc] = await db.insert(schema.documents).values({
        clientId: args.clientId, name: args.name,
        kind: out.kind === "income" ? "Sales invoice" : "Purchase invoice / receipt",
        extracted: JSON.stringify({ ...out, total: total || null, date: date || null, validationIssues, googleNotes, pdfPages, pdfTextChars: pdfText.length, provider, provenance, googleEntities }),
        extractionVersion: provider === "google-document-ai" ? "v3-google-document-ai"
          : provider === "google-gemini" ? "v3-google-gemini" : "v2-pdf-text+vision",
        status: reviewStatus, blobKey, sha256: sha, mimeType: mime, sizeBytes: size,
        confidence: Math.round(out.confidence), reviewStatus,
      }).returning();
      if (!needsReview && doc) {
        const { category, code } = classify(`${out.description} ${out.vendor}`, out.kind);
        await db.insert(schema.transactions).values({
          clientId: args.clientId, date, description: out.description || `Invoice — ${out.vendor}`,
          counterparty: out.vendor, amount: out.kind === "income" ? total : -total, kind: out.kind,
          category, accountCode: code, source: "invoice", ref: "DOC", status: "pending", hasDoc: 1,
          dueDate: addDays(date, 30), taxClass: "taxable", documentId: doc.id,
        });
      }
      await log(ctx, actor, "extract_document",
        `${args.name}: ${out.vendor} ${total ? `PKR ${total.toLocaleString()}` : "total not read"} ${date || "date not read"} confidence ${Math.round(out.confidence)}% via ${provider} → ${reviewStatus}${sha ? ` sha256 ${sha.slice(0, 12)}…` : ""}`,
        args.clientId);
      ctx.invalidateQueries();
      return {
        vendor: out.vendor, total, date, kind: out.kind, confidence: Math.round(out.confidence), reviewStatus, sha256: sha,
        provider, provenance,
        message: needsReview
          ? `${provenance}. Saved as evidence and sent to human review (${validationIssues[0] ?? (!total ? "no total read" : !date ? "no date on document — none invented" : "low extraction confidence")}). No transaction created. Review/correct it in Clients & Documents.`
          : `${provenance}${pdfPages && provider === "runtime-inference" ? ` from ${pdfPages}-page PDF text` : ""} → pending transaction linked to the stored original. Run the orchestrator to draft its journal.`,
      };
    },
  }),
  calculateTax: defineAction({
    description: "Deterministic tax ESTIMATE with full breakdown: salary slabs, corporate, sales tax (taxable/exempt), WHT by category, adjustments and credits. Unverified rules — not a filing calculation.",
    request: z.object({
      annualSalary: z.number().min(0).max(1000000000).default(1800000),
      companyProfit: z.number().min(0).max(10000000000).default(5000000),
      taxableSales: z.number().min(0).max(10000000000).default(10000000),
      taxablePurchases: z.number().min(0).max(10000000000).default(6000000),
      exemptSales: z.number().min(0).max(10000000000).default(0),
      exemptPurchases: z.number().min(0).max(10000000000).default(0),
      whtCategory: z.enum(["services", "goods", "none"]).default("none"),
      whtBase: z.number().min(0).max(10000000000).default(0),
      adjustments: z.number().min(-10000000000).max(10000000000).default(0),
      credits: z.number().min(0).max(10000000000).default(0),
      entityType: z.string().max(80).default(""), jurisdiction: z.string().max(80).default(""),
      registrationStatus: z.string().max(40).default("unknown"),
      clientId: z.number().int().default(0),
    }),
    response: z.object({
      salaryTax: z.number(), monthlySalaryTax: z.number(), corporateTax: z.number(), salesTaxNet: z.number(),
      outputTax: z.number(), inputTax: z.number(), wht: z.number(), totalPayable: z.number(),
      personalTaxPayable: z.number(), companyTaxPayable: z.number(), registrationAssumed: z.boolean(),
      breakdown: z.array(z.object({ label: z.string(), formula: z.string(), amount: z.number() })),
      rulesVersion: z.string(), effectiveFrom: z.string(), jurisdiction: z.string(),
      isEstimate: z.boolean(), disclaimer: z.string(),
      slabs: z.array(z.object({ upTo: z.number(), rate: z.number() })),
    }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx);
      const rules = await getRules(ctx);
      const result = calculateTaxEstimate(args, rules);
      if (args.clientId) {
        await requireClient(ctx, actor, args.clientId);
        await dbOf(ctx).insert(schema.taxCalculations).values({
          clientId: args.clientId, kind: "calculator_estimate", inputsJson: JSON.stringify(args),
          breakdownJson: JSON.stringify(result.breakdown), total: result.totalPayable,
          rulesVersion: rules.version, isEstimate: 1,
        });
      }
      return { ...result, isEstimate: true };
    },
  }),
  updateRules: defineAction({
    description: "Saves a new version of the tax rules (owner/editor only). Saved as custom unverified — FinPilot does not validate tax law.",
    request: z.object({
      salesTaxRate: z.number().min(0).max(50), corporateRate: z.number().min(0).max(60),
      whtServicesRate: z.number().min(0).max(40), whtGoodsRate: z.number().min(0).max(40),
      effectiveFrom: z.string().max(10).default(""), jurisdiction: z.string().max(80).default("Federal (FBR)"),
    }),
    response: z.object({ ok: z.boolean(), version: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireAdmin(actor);
      const db = dbOf(ctx);
      const version = `PK ruleset custom ${new Date().toISOString().slice(0, 10)} (custom, unverified — verify against Finance Act)`;
      const rules: TaxRules = {
        salesTaxRate: args.salesTaxRate, corporateRate: args.corporateRate,
        whtServicesRate: args.whtServicesRate, whtGoodsRate: args.whtGoodsRate,
        version, effectiveFrom: isValidDate(args.effectiveFrom) ? args.effectiveFrom : new Date().toISOString().slice(0, 10),
        jurisdiction: args.jurisdiction, status: "custom_unverified",
      };
      const value = JSON.stringify(rules);
      await db.insert(schema.settings).values({ key: "rules", value })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
      await db.insert(schema.taxRuleVersions).values({
        version, effectiveFrom: rules.effectiveFrom, jurisdiction: rules.jurisdiction,
        entityType: "all", rulesJson: value, status: "custom_unverified",
      });
      await log(ctx, actor, "update_rules", value);
      ctx.invalidateQueries(); return { ok: true, version };
    },
  }),
  addAccount: defineAction({
    description: "Adds a custom chart-of-accounts entry for one client.",
    request: z.object({
      clientId: z.number().int(), code: z.string().trim().min(3).max(10), name: z.string().trim().min(2).max(100),
      type: z.enum(["Asset", "Liability", "Equity", "Revenue", "Expense"]), isCurrent: z.boolean().default(false),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      await ensureAccounts(ctx, args.clientId);
      const inserted = await dbOf(ctx).insert(schema.accounts).values({
        clientId: args.clientId, code: args.code, name: args.name, type: args.type, isCurrent: args.isCurrent ? 1 : 0,
      }).onConflictDoNothing().returning();
      if (!inserted.length) return { ok: false, message: `Account code ${args.code} already exists for this client.` };
      await log(ctx, actor, "add_account", `${args.code} ${args.name} (${args.type})`, args.clientId);
      ctx.invalidateQueries(); return { ok: true, message: `Account ${args.code} ${args.name} added.` };
    },
  }),
  addOpeningBalance: defineAction({
    description: "Drafts an opening-balance journal from explicit debit/credit lines; posts only after approval of that exact journal.",
    request: z.object({
      clientId: z.number().int(), date: z.string().min(10).max(10), memo: z.string().trim().min(3).max(160).default("Opening balances"),
      lines: z.array(z.object({ code: z.string().trim().min(3).max(10), debit: z.number().int().min(0), credit: z.number().int().min(0) })).min(2).max(30),
    }),
    response: z.object({ journalId: z.number(), approvalId: z.number() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      const jid = await postJournal(ctx, args.clientId, args.date, args.memo, "opening", args.lines, { status: "draft" });
      const total = args.lines.reduce((a, l) => a + l.debit, 0);
      const approvalId = await createApproval(ctx, args.clientId, "journal_posting", `Post opening balances — ${args.memo}`,
        `Authorizes ONLY journal #${jid} dated ${args.date}, total PKR ${total.toLocaleString()}.`, total, "journal", [jid]);
      await log(ctx, actor, "opening_balance_draft", `${args.memo} journal #${jid}`, args.clientId);
      ctx.invalidateQueries(); return { journalId: jid, approvalId };
    },
  }),
  reverseJournal: defineAction({
    description: "Creates a draft reversal of a posted journal (correction mechanism — originals are never edited); posts only after approval.",
    request: z.object({
      journalId: z.number().int(), date: z.string().min(10).max(10), reason: z.string().trim().min(3).max(200),
    }),
    response: z.object({ journalId: z.number(), approvalId: z.number() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      const db = dbOf(ctx);
      const [orig] = await db.select().from(schema.journals).where(eq(schema.journals.id, args.journalId));
      if (!orig) throw new Error("Journal not found.");
      await requireClient(ctx, actor, orig.clientId);
      if (orig.status !== "posted") throw new Error("Only a posted journal can be reversed.");
      const origLines = await db.select().from(schema.journalLines).where(eq(schema.journalLines.journalId, orig.id));
      const reversalLines = origLines.map(l => ({ code: l.accountCode, debit: l.credit, credit: l.debit }));
      const jid = await postJournal(ctx, orig.clientId, args.date, `Reversal of journal #${orig.id}: ${args.reason}`, "reversal",
        reversalLines, { status: "draft", reversalOf: orig.id, transactionId: orig.transactionId ?? undefined });
      const approvalId = await createApproval(ctx, orig.clientId, "journal_posting", `Post reversal of journal #${orig.id}`,
        `Authorizes ONLY reversal journal #${jid}. Reason: ${args.reason}. Original journal #${orig.id} stays in the ledger; the reversal offsets it.`,
        orig.total, "journal", [jid]);
      await log(ctx, actor, "reversal_draft", `Journal #${orig.id} reversal drafted as #${jid}: ${args.reason}`, orig.clientId);
      ctx.invalidateQueries(); return { journalId: jid, approvalId };
    },
  }),
  setPeriodStatus: defineAction({
    description: "Closes or reopens a monthly accounting period (YYYY-MM). Journals dated in a closed period are refused.",
    request: z.object({ clientId: z.number().int(), label: z.string().regex(/^\d{4}-\d{2}$/), closed: z.boolean(), reason: z.string().trim().max(300).default("") }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireApprover(actor);
      await requireClient(ctx, actor, args.clientId);
      const db = dbOf(ctx);
      const startDate = `${args.label}-01`;
      const end = new Date(Date.UTC(Number(args.label.slice(0, 4)), Number(args.label.slice(5, 7)), 0));
      const endDate = end.toISOString().slice(0, 10);
      await db.insert(schema.accountingPeriods).values({
        clientId: args.clientId, label: args.label, startDate, endDate, status: args.closed ? "closed" : "open",
      }).onConflictDoUpdate({
        target: [schema.accountingPeriods.clientId, schema.accountingPeriods.label],
        set: { status: args.closed ? "closed" : "open" },
      });
      const pendingDrafts = (await db.select().from(schema.journals).where(eq(schema.journals.clientId, args.clientId)))
        .filter(j => j.status === "draft" && j.period === args.label).length;
      await log(ctx, actor, args.closed ? "close_period" : "reopen_period",
        `Period ${args.label}${args.reason ? ` — reason: ${args.reason}` : ""}${args.closed && pendingDrafts ? ` (${pendingDrafts} draft journal(s) in this period can no longer post until reopened)` : ""}`,
        args.clientId, { resource: `period:${args.label}`, newState: args.closed ? "closed" : "open" });
      ctx.invalidateQueries();
      return { ok: true, message: `Period ${args.label} ${args.closed ? `closed — journals dated in it will be refused at creation AND approval${pendingDrafts ? `; ${pendingDrafts} existing draft(s) are now blocked` : ""}` : "reopened (audit-logged)"}.` };
    },
  }),
  resolveFinding: defineAction({
    description: "Marks an audit/forensic finding resolved, dismissed or reopened (client-scoped).",
    request: z.object({ findingId: z.number().int(), status: z.enum(["resolved", "dismissed", "open"]) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      const db = dbOf(ctx);
      const [f] = await db.select().from(schema.findings).where(eq(schema.findings.id, args.findingId));
      if (!f) throw new Error("Finding not found.");
      await requireClient(ctx, actor, f.clientId);
      await db.update(schema.findings).set({ status: args.status })
        .where(and(eq(schema.findings.id, f.id), eq(schema.findings.clientId, f.clientId)));
      await log(ctx, actor, "finding", `#${f.id} → ${args.status}`, f.clientId);
      ctx.invalidateQueries(); return { ok: true };
    },
  }),
  addDeadline: defineAction({
    description: "Adds a compliance deadline for a validated client.",
    request: z.object({
      clientId: z.number().int(), title: z.string().trim().min(3).max(160),
      authority: z.string().trim().min(2).max(40), dueDate: z.string().min(10).max(10),
      recurrence: z.enum(["none", "monthly", "quarterly", "annual"]).default("none"),
      assignee: z.string().trim().max(80).default(""), checklist: z.string().trim().max(500).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      if (!isValidDate(args.dueDate)) throw new Error("Invalid due date.");
      const [r] = await dbOf(ctx).insert(schema.deadlines).values({ ...args, status: args.dueDate < new Date().toISOString().slice(0, 10) ? "overdue" : "upcoming" }).returning();
      await log(ctx, actor, "add_deadline", `${args.title} due ${args.dueDate}`, args.clientId);
      ctx.invalidateQueries(); return { id: r?.id ?? 0 };
    },
  }),
  toggleDeadline: defineAction({
    description: "Marks a deadline filed or reopens it (client-scoped).",
    request: z.object({ deadlineId: z.number().int(), filed: z.boolean(), evidenceRef: z.string().trim().max(160).default("") }),
    response: z.object({ ok: z.boolean(), nextDueDate: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      const db = dbOf(ctx);
      const [d] = await db.select().from(schema.deadlines).where(eq(schema.deadlines.id, args.deadlineId));
      if (!d) throw new Error("Deadline not found.");
      await requireClient(ctx, actor, d.clientId);
      await db.update(schema.deadlines).set({ status: args.filed ? "filed" : "upcoming", evidenceRef: args.evidenceRef || d.evidenceRef })
        .where(and(eq(schema.deadlines.id, d.id), eq(schema.deadlines.clientId, d.clientId)));
      let nextDueDate = "";
      if (args.filed && d.recurrence !== "none") {
        const months = d.recurrence === "monthly" ? 1 : d.recurrence === "quarterly" ? 3 : 12;
        const nd = new Date(`${d.dueDate}T00:00:00Z`); nd.setUTCMonth(nd.getUTCMonth() + months);
        nextDueDate = nd.toISOString().slice(0, 10);
        await db.insert(schema.deadlines).values({
          clientId: d.clientId, title: d.title, authority: d.authority, dueDate: nextDueDate, status: "upcoming",
          recurrence: d.recurrence, assignee: d.assignee, checklist: d.checklist,
        });
      }
      await log(ctx, actor, "deadline", `#${d.id} → ${args.filed ? "filed" : "upcoming"}${args.evidenceRef ? ` evidence ${args.evidenceRef}` : ""}${nextDueDate ? `; next ${d.recurrence} occurrence ${nextDueDate}` : ""}`, d.clientId,
        { resource: `deadline#${d.id}`, prevState: d.status, newState: args.filed ? "filed" : "upcoming" });
      ctx.invalidateQueries(); return { ok: true, nextDueDate };
    },
  }),
  testIntegration: defineAction({
    description: "Checks a connector's honest status. For Google Gemini/Document AI this makes a real health-check API call when credentials are configured (model metadata / processor fetch — no generation or per-page cost); sandbox/not-configured connectors never report a fabricated live connection.",
    request: z.object({ name: z.string().trim().min(2).max(80) }),
    response: z.object({ name: z.string(), status: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx);
      await ensureIntegrations(ctx);
      const db = dbOf(ctx);
      const [row] = await db.select().from(schema.integrations).where(eq(schema.integrations.name, args.name));
      if (!row) return { name: args.name, status: "not_configured", message: "Unknown connector — not configured." };
      if (row.name === "Google Gemini" || row.name === "Google Document AI") {
        const cfg = googleConfigFromProcessEnv();
        const configured = row.name === "Google Gemini" ? cfg.gemini !== null : cfg.documentAi !== null;
        if (!configured) {
          const missing = row.name === "Google Gemini" ? cfg.geminiMissing : cfg.documentAiMissing;
          const message = `${row.name} is not configured in this app yet — missing server-side ${missing.join(", ")}. No Google API call was made by this Test button.`
            + (row.name === "Google Gemini"
              ? " The Gemini API key itself is connected in Muse secure storage and was live-verified externally on 2026-12-12 with gemini-3.5-flash-lite (real generateContent + structured invoice extraction), but the artifact runtime cannot read Muse-stored credentials; the in-app adapter activates when GEMINI_API_KEY is set in the server environment of a deployment."
              : " See GOOGLE-INTEGRATION.md for setup; secrets go in server environment only, never in the app or chat.");
          await log(ctx, actor, "integration_test", `${row.name}: credentials_required`);
          return { name: row.name, status: "credentials_required", message };
        }
        try {
          const detail = row.name === "Google Gemini"
            ? await geminiHealthCheck(cfg).then(r => `model ${r.model} (${r.displayName}) responded`)
            : await documentAiHealthCheck(cfg).then(r => `processor type ${r.processorType}, state ${r.state}`);
          await recordGoogleResult(ctx, row.name, true);
          await log(ctx, actor, "integration_test", `${row.name}: connected — ${detail}`);
          ctx.invalidateQueries();
          return { name: row.name, status: "connected",
            message: `${row.name} is connected — verified just now by a real Google API call: ${detail}.` };
        } catch (e) {
          const msg = sanitizeGoogleError(e instanceof Error ? e.message : String(e));
          await recordGoogleResult(ctx, row.name, false, msg);
          await log(ctx, actor, "integration_test", `${row.name}: connection failed — ${msg}`);
          ctx.invalidateQueries();
          return { name: row.name, status: "error",
            message: `${row.name} credentials are present but the real API call failed: ${msg}. Check the key/processor, enabled APIs and billing project, then test again.` };
        }
      }
      const message = connectorHealth(row.name, row.status).message;
      await log(ctx, actor, "integration_test", `${row.name}: ${row.status}`);
      return { name: row.name, status: row.status, message };
    },
  }),
  explainFinding: defineAction({
    description: "Explains an audit/forensic finding in plain language — Google Gemini when configured, otherwise the runtime LLM layer, always labelled. Explanation only: it never changes the finding, amounts, or approval state.",
    request: z.object({ findingId: z.number().int() }),
    response: z.object({
      explanation: z.string(), suggestedNextStep: z.string(), caution: z.string(), provider: z.string(),
    }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireAuthenticated(actor);
      const [f] = await dbOf(ctx).select().from(schema.findings).where(eq(schema.findings.id, args.findingId));
      if (!f) throw new Error("Finding not found.");
      await requireClient(ctx, actor, f.clientId);
      const cfg = googleConfigFromProcessEnv();
      if (cfg.gemini) {
        try {
          const r = await geminiExplainFinding(cfg, f);
          await recordGoogleResult(ctx, "Google Gemini", true);
          await log(ctx, actor, "explain_finding", `#${f.id} explained by Google Gemini (${cfg.gemini.model})`, f.clientId);
          return { ...r, provider: `Google Gemini (${cfg.gemini.model})` };
        } catch (e) {
          await recordGoogleResult(ctx, "Google Gemini", false, e instanceof Error ? e.message : String(e));
        }
      }
      const r = await ctx.inference.complete(
        `Explain this finance audit/forensic finding in plain language for a business owner. A statistical flag is not proof of fraud or error. Do not invent amounts or facts beyond the evidence. Department: ${f.dept}. Severity: ${f.severity}. Confidence: ${f.confidence}%. Title: ${f.title}. Detail: ${f.detail}. Evidence: ${f.evidence}.`,
        { schema: z.object({ explanation: z.string(), suggestedNextStep: z.string(), caution: z.string() }), timeout_secs: 30 });
      await log(ctx, actor, "explain_finding", `#${f.id} explained by runtime LLM layer (Gemini not configured or unavailable)`, f.clientId);
      return { ...r, provider: cfg.gemini ? "Runtime LLM layer (Gemini call failed)" : "Runtime LLM layer (Gemini not configured)" };
    },
  }),
  askGemini: defineAction({
    description: "Ask Gemini bar: answers a question about the selected client grounded in a deterministic context pack (trial balance, KPIs, approvals, findings, tax estimate, bank rec, AP/AR aging, deadlines). Gemini gemini-3.5-flash-lite when GEMINI_API_KEY is configured server-side, otherwise the runtime LLM fallback, otherwise a deterministic summary — always labelled with honest provenance. Explanation only: it never calculates amounts, posts journals, approves, pays or files; mutating requests are refused deterministically.",
    request: z.object({
      clientId: z.number().int(),
      question: z.string().trim().min(3).max(500),
    }),
    response: z.object({
      answer: z.string(), figuresUsed: z.array(z.string()), suggestedNextStep: z.string(),
      provider: z.string(), providerKind: z.enum(["gemini", "runtime_llm", "deterministic", "guardrail"]),
    }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireAuthenticated(actor);
      const client = await requireClient(ctx, actor, args.clientId);
      const state = await computeState(ctx, actor, client.id);
      const pack = buildAskContextPack(state);
      const question = args.question.trim();
      const finish = async (r: AskAnswer, kind: AskProviderKind, model?: string) => {
        const provider = askProvenanceLabel(kind, model);
        await log(ctx, actor, "ask_gemini",
          `Q: "${question.slice(0, 160)}" → ${kind} (${provider.slice(0, 80)})`, client.id,
          { resource: `client:${client.id}` });
        return { ...r, provider, providerKind: kind };
      };
      // Chat never mutates the books — refuse before any LLM is involved.
      if (isMutatingRequest(question)) return finish(mutatingRefusal(pack), "guardrail");
      const prompt = buildAskPrompt(question, pack);
      const cfg = googleConfigFromProcessEnv();
      if (cfg.gemini) {
        try {
          const r = await geminiAskQuestion(cfg, prompt);
          await recordGoogleResult(ctx, "Google Gemini", true);
          return finish(r, "gemini", cfg.gemini.model);
        } catch (e) {
          await recordGoogleResult(ctx, "Google Gemini", false, e instanceof Error ? e.message : String(e));
        }
      }
      try {
        const r = await ctx.inference.complete(prompt, {
          schema: z.object({
            answer: z.string(), figuresUsed: z.array(z.string()), suggestedNextStep: z.string(),
          }),
          timeout_secs: 30,
        });
        return finish(r, "runtime_llm");
      } catch {
        return finish(deterministicAskAnswer(question, pack), "deterministic");
      }
    },
  }),
  requestIntegrationAuth: defineAction({
    description: "Marks a connector as requiring authorization. Credentials are never collected in the frontend or stored by this action.",
    request: z.object({ name: z.string().trim().min(2).max(80) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireApprover(actor);
      await ensureIntegrations(ctx);
      const db = dbOf(ctx);
      const [row] = await db.select().from(schema.integrations).where(eq(schema.integrations.name, args.name));
      if (!row) return { ok: false, message: "Unknown connector." };
      if (row.status === "connected") return { ok: true, message: `${row.name} is already connected via the runtime.` };
      await db.update(schema.integrations).set({ status: "requires_authorization" }).where(eq(schema.integrations.id, row.id));
      await log(ctx, actor, "integration_auth_requested", row.name);
      ctx.invalidateQueries();
      return { ok: true, message: `${row.name} now requires authorization. Connect only through the provider's official authorized mechanism — never paste credentials into FinPilot.` };
    },
  }),
  generateReport: defineAction({
    description: "Generates a downloadable report from complete filtered queries (never the 80-row UI slice): trial balance, P&L, balance sheet, cash flow, tax schedule, audit paper, forecast, ledger CSV, Excel-compatible CSV, PDF.",
    request: z.object({
      clientId: z.number().int(),
      kind: z.enum(["trial_balance", "profit_loss", "balance_sheet", "cash_flow", "tax_summary", "tax_schedule", "audit_paper", "forecast", "ledger_csv", "excel_csv", "pdf_report", "ar_aging", "ap_aging", "bank_rec", "expense_analysis", "revenue_analysis", "budget_vs_actual"]),
      from: z.string().max(10).default(""), to: z.string().max(10).default(""),
    }),
    response: z.object({ filename: z.string(), content: z.string(), encoding: z.enum(["text", "base64"]), mime: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx);
      const client = await requireClient(ctx, actor, args.clientId);
      const db = dbOf(ctx);
      const period = { from: isValidDate(args.from) ? args.from : "", to: isValidDate(args.to) ? args.to : "" };
      const st = await computeState(ctx, actor, args.clientId, period);
      if (!st) throw new Error("No client");
      // Complete ledger query — all rows for this client in period, no UI limit.
      const allTxns = (await db.select().from(schema.transactions).where(eq(schema.transactions.clientId, client.id)))
        .filter(t => inPeriod(t.date, period)).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
      const pkr = (n: number) => `PKR ${n.toLocaleString()}`;
      const periodNote = period.from || period.to ? `Period ${period.from || "start"} to ${period.to || "latest"}` : "All posted history";
      const head = `FinPilot Report — ${client.name}\nGenerated ${new Date().toISOString().slice(0, 10)} · ${periodNote} · Deterministic engine · ${st.rules.version}\n${client.isSample ? "SAMPLE DATA — demonstration only\n" : ""}${"-".repeat(64)}\n`;
      let content = head;
      if (args.kind === "trial_balance" || args.kind === "pdf_report") {
        content += `TRIAL BALANCE (as of ${period.to || st.statements.asOfDate})\n` +
          st.trialBalance.map(x => `${x.code}  ${x.name.padEnd(38)} ${x.balance >= 0 ? "Dr " + pkr(x.balance) : "Cr " + pkr(-x.balance)}`).join("\n") +
          `\nTotals: Dr ${pkr(st.tbDebit)} = Cr ${pkr(st.tbCredit)} (${st.tbDebit === st.tbCredit ? "balanced" : "OUT OF BALANCE"})`;
        if (args.kind === "pdf_report")
          content += `\n\nPROFIT & LOSS (${periodNote})\nRevenue ${pkr(st.statements.revenue)}\nExpenses ${pkr(st.statements.expenses)}\nNet profit ${pkr(st.statements.profit)} (${st.statements.netMargin}% margin)\n\nTax estimate payable ${pkr(st.tax.totalPayable)} — unverified estimate, not a filing.`;
      } else if (args.kind === "profit_loss") {
        content += `PROFIT & LOSS (${periodNote})\nRevenue ${pkr(st.statements.revenue)}\nExpenses ${pkr(st.statements.expenses)}\nNet profit ${pkr(st.statements.profit)} (${st.statements.netMargin}% margin)`;
      } else if (args.kind === "balance_sheet") {
        content += `BALANCE SHEET (as of ${period.to || st.statements.asOfDate})\nAssets ${pkr(st.statements.assets)} (current ${pkr(st.statements.currentAssets)})\nLiabilities ${pkr(st.statements.liabilities)} (current ${pkr(st.statements.currentLiabilities)})\nEquity ${pkr(st.statements.equity)}\nEquity + period profit ${pkr(st.statements.retainedWithProfit)}\nCurrent ratio ${st.statements.currentRatio}x (current assets / current liabilities)\nBank ${pkr(st.statements.bank)} · Receivables ${pkr(st.statements.ar)} · Payables ${pkr(st.statements.ap)}`;
      } else if (args.kind === "cash_flow") {
        const journals = await db.select().from(schema.journals).where(eq(schema.journals.clientId, client.id));
        const jById = new Map(journals.map(j => [j.id, j]));
        const lines = (await db.select().from(schema.journalLines)).filter(l => jById.has(l.journalId));
        let opening = 0, inflow = 0, outflow = 0;
        for (const l of lines.filter(l => l.accountCode === "1010")) {
          const j = jById.get(l.journalId);
          if (!j || j.status !== "posted") continue;
          if (period.from && j.date < period.from) opening += l.debit - l.credit;
          else if (inPeriod(j.date, period)) { inflow += l.debit; outflow += l.credit; }
        }
        content += `CASH FLOW — BANK ACCOUNT (${periodNote}, direct method from posted journals)\nOpening bank ${pkr(opening)}\nInflows ${pkr(inflow)}\nOutflows ${pkr(outflow)}\nNet movement ${pkr(inflow - outflow)}\nClosing bank ${pkr(opening + inflow - outflow)}\nNote: all bank movements classified as operating; no investing/financing split is claimed.`;
      } else if (args.kind === "tax_summary" || args.kind === "tax_schedule") {
        content += `TAX ${args.kind === "tax_schedule" ? "SCHEDULE" : "SUMMARY"} — ESTIMATE, NOT A FILING\nEntity ${client.entityType} · Jurisdiction ${client.jurisdiction} · Registration ${client.registrationStatus}\n` +
          st.tax.breakdown.map(b => `${b.label}: ${pkr(b.amount)}\n  Formula: ${b.formula}`).join("\n") +
          `\nTOTAL PAYABLE ESTIMATE ${pkr(st.tax.totalPayable)}\n${st.tax.disclaimer}\nLive FBR filing needs authorized credentials; sandbox approval submits nothing.`;
      } else if (args.kind === "audit_paper") {
        // Structured working paper — identical content to the Audit
        // Documentation role output on the AI Audit page.
        content += buildAuditWorkingPaperText(st.outputFacts, st.findings, st.agentOutputs.Audit);
      } else if (args.kind === "forecast") {
        content += `FORECAST (statistical, method compared by holdout — not a trained ML model)\nMethod: ${st.forecast.revenue.method}. ${st.forecast.revenue.bandNote}\nRevenue next ${pkr(st.forecast.revenue.next)} (band ${pkr(st.forecast.revenue.low)}–${pkr(st.forecast.revenue.high)}, R2 ${st.forecast.revenue.r2}%)\nExpenses next ${pkr(st.forecast.expenses.next)}\nProfit forecast ${pkr(st.forecast.nextProfit)}\n` +
          st.series.map(s => `${s.month}: rev ${pkr(s.revenue)}, exp ${pkr(s.expenses)}`).join("\n");
      } else if (args.kind === "ar_aging" || args.kind === "ap_aging") {
        const b = args.kind === "ar_aging" ? st.aging.ar : st.aging.ap;
        content += `${args.kind === "ar_aging" ? "ACCOUNTS RECEIVABLE" : "ACCOUNTS PAYABLE"} AGING (as of ${st.aging.asOfDate})\nBasis: ${st.aging.basis}\nCurrent ${pkr(b.current)}\n1-30 days overdue ${pkr(b.d1_30)}\n31-60 days ${pkr(b.d31_60)}\n61-90 days ${pkr(b.d61_90)}\nOver 90 days ${pkr(b.over90)}\nTotal outstanding ${pkr(b.total)}\n` +
          st.invoices.filter((i: { kind: string; outstanding: number }) => i.kind === (args.kind === "ar_aging" ? "receivable" : "payable") && i.outstanding > 0)
            .map((i: { id: number; counterparty: string; invoiceNo: string; dueDate: string; amount: number; paidAmount: number; outstanding: number }) =>
              `#${i.id} ${i.counterparty} ${i.invoiceNo} due ${i.dueDate || "—"}: invoiced ${pkr(i.amount)}, paid ${pkr(i.paidAmount)}, outstanding ${pkr(i.outstanding)}`).join("\n");
      } else if (args.kind === "bank_rec") {
        const matchedLines = st.bankLines.filter((b: { matchedTxnId: number | null }) => b.matchedTxnId);
        content += `BANK RECONCILIATION REPORT\n${matchedLines.length}/${st.bankLines.length} bank lines matched\n` +
          st.bankLines.map((b: { id: number; date: string; description: string; amount: number; matchStatus: string; matchedTxnId: number | null; matchConfidence: number; matchedBy: string }) =>
            `#${b.id} ${b.date} ${b.description} ${pkr(b.amount)} — ${b.matchStatus}${b.matchedTxnId ? ` to txn #${b.matchedTxnId}` : ""} confidence ${b.matchConfidence}% (${b.matchedBy || "—"})`).join("\n");
      } else if (args.kind === "expense_analysis" || args.kind === "revenue_analysis") {
        const kindWanted = args.kind === "expense_analysis" ? "expense" : "income";
        const byCat = new Map<string, number>();
        for (const t of allTxns.filter(t => t.kind === kindWanted && t.status === "posted"))
          byCat.set(t.category, (byCat.get(t.category) ?? 0) + Math.abs(t.amount));
        content += `${args.kind === "expense_analysis" ? "EXPENSE" : "REVENUE"} ANALYSIS (${periodNote})\n` +
          [...byCat.entries()].sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c}: ${pkr(v)}`).join("\n");
      } else if (args.kind === "budget_vs_actual") {
        content += "BUDGET VS ACTUAL\n" + (st.budgets.length
          ? st.budgets.map((b: { month: string; category: string; amount: number; actual: number; variancePct: number }) =>
              `${b.month} ${b.category}: budget ${pkr(b.amount)}, actual ${pkr(b.actual)}, variance ${b.variancePct >= 0 ? "+" : ""}${b.variancePct}%`).join("\n")
          : "No budgets set. Add budgets in FP&A.");
      } else {
        // ledger_csv / excel_csv — complete rows, escaped, formula-injection safe.
        const rows: (string | number)[][] = [["date", "description", "counterparty", "amount_pkr", "kind", "category", "account_code", "source", "status", "tax_class", "due_date"]];
        for (const t of allTxns) rows.push([t.date, t.description, t.counterparty, t.amount, t.kind, t.category, t.accountCode, t.source, t.status, t.taxClass, t.dueDate]);
        content = (args.kind === "excel_csv" ? "\uFEFF" : "") + toCsv(rows);
        await log(ctx, actor, "report", `${args.kind} (${allTxns.length} rows)`, client.id);
        return { filename: `finpilot-${args.kind}.csv`, content, encoding: "text" as const, mime: "text/csv" };
      }
      await log(ctx, actor, "report", args.kind, client.id);
      const generatedDate = new Date().toISOString().slice(0, 10);
      if (args.kind === "pdf_report") {
        return {
          filename: "finpilot-financial-report.pdf",
          content: buildFinancialReportPdf({
            clientName: client.name, isSample: client.isSample === 1, generatedDate, periodNote,
            asOfDate: period.to || st.statements.asOfDate,
            trialBalance: st.trialBalance, tbDebit: st.tbDebit, tbCredit: st.tbCredit,
            revenue: st.statements.revenue, expenses: st.statements.expenses,
            profit: st.statements.profit, netMargin: st.statements.netMargin,
            taxPayable: st.tax.totalPayable,
          }),
          encoding: "base64" as const, mime: PDF_MIME,
        };
      }
      // Every non-CSV report downloads as a professional PDF document —
      // never a .txt file. CSV/Excel kinds returned above stay CSV.
      const REPORT_TITLES: Record<string, string> = {
        trial_balance: "Trial Balance", profit_loss: "Profit & Loss", balance_sheet: "Balance Sheet",
        cash_flow: "Cash Flow (Bank)", tax_summary: "Tax Summary (Estimate)",
        tax_schedule: "Tax Schedule (Estimate)", audit_paper: "Audit Working Paper",
        forecast: "Financial Forecast", ar_aging: "AR Aging", ap_aging: "AP Aging",
        bank_rec: "Bank Reconciliation", expense_analysis: "Expense Analysis",
        revenue_analysis: "Revenue Analysis", budget_vs_actual: "Budget vs Actual",
      };
      return {
        filename: `finpilot-${args.kind}.pdf`,
        content: buildTextReportPdf({
          title: REPORT_TITLES[args.kind] ?? "FinPilot Report",
          clientName: client.name, isSample: client.isSample === 1, generatedDate, periodNote,
          body: content.slice(head.length),
        }),
        encoding: "base64" as const, mime: PDF_MIME,
      };
    },
  }),

  downloadInvoicePdf: defineAction({
    description: "Downloads one AP/AR invoice as a professional PDF document (real PDF binary, application/pdf). Amounts come from the stored invoice record only; tax is shown as not assessed because no tax split is recorded.",
    request: z.object({ invoiceId: z.number().int() }),
    response: z.object({ filename: z.string(), content: z.string(), encoding: z.enum(["text", "base64"]), mime: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireAuthenticated(actor);
      const db = dbOf(ctx);
      const [inv] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, args.invoiceId));
      if (!inv) throw new Error("Invoice not found.");
      const client = await requireClient(ctx, actor, inv.clientId);
      let description = inv.kind === "receivable" ? "Customer sales invoice" : "Supplier purchase invoice";
      if (inv.transactionId) {
        const [txn] = await db.select().from(schema.transactions).where(eq(schema.transactions.id, inv.transactionId));
        if (txn?.description) description = txn.description;
      }
      const today = new Date().toISOString().slice(0, 10);
      const data = {
        clientName: client.name, clientSector: client.sector, clientEntityType: client.entityType,
        clientNtn: client.ntn, isSample: client.isSample === 1,
        kind: inv.kind === "payable" ? "payable" as const : "receivable" as const,
        counterparty: inv.counterparty, invoiceNo: inv.invoiceNo, description,
        issueDate: inv.issueDate, dueDate: inv.dueDate, status: inv.status,
        amount: inv.amount, paidAmount: inv.paidAmount, reservedAmount: inv.reservedAmount,
        generatedDate: today, today,
      };
      await log(ctx, actor, "invoice_pdf", `invoice #${inv.id} ${inv.invoiceNo || ""} PDF downloaded`, client.id,
        { resource: `invoice#${inv.id}` });
      return { filename: invoicePdfFilename(data, inv.id), content: buildInvoicePdf(data), encoding: "base64" as const, mime: PDF_MIME };
    },
  }),

  listTransactions: defineAction({
    description: "Server-side paginated, searchable, sortable transaction list for one client (not limited to the on-screen slice).",
    request: z.object({
      clientId: z.number().int(), search: z.string().max(120).default(""),
      status: z.enum(["all", "posted", "pending", "reversed"]).default("all"),
      sort: z.enum(["date_desc", "date_asc", "amount_desc"]).default("date_desc"),
      page: z.number().int().min(0).max(10000).default(0), pageSize: z.number().int().min(5).max(100).default(10),
    }),
    response: z.object({ rows: z.array(z.any()), total: z.number(), page: z.number(), pages: z.number() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireAuthenticated(actor);
      await requireClient(ctx, actor, args.clientId);
      const q = args.search.trim().toLowerCase();
      let rows = (await dbOf(ctx).select().from(schema.transactions).where(eq(schema.transactions.clientId, args.clientId)))
        .filter(t => (args.status === "all" || t.status === args.status) &&
          (!q || `${t.description} ${t.counterparty} ${t.category} ${t.ref}`.toLowerCase().includes(q)));
      rows = rows.sort((a, b) => args.sort === "amount_desc" ? Math.abs(b.amount) - Math.abs(a.amount)
        : args.sort === "date_asc" ? a.date.localeCompare(b.date) || a.id - b.id
        : b.date.localeCompare(a.date) || b.id - a.id);
      const total = rows.length;
      const pages = Math.max(1, Math.ceil(total / args.pageSize));
      const page = Math.min(args.page, pages - 1);
      return { rows: rows.slice(page * args.pageSize, page * args.pageSize + args.pageSize), total, page, pages };
    },
  }),
  createInvoice: defineAction({
    description: "Creates an AP/AR invoice and a matching draft general-ledger journal. It enters the posted ledger and open aging only after human approval.",
    request: z.object({
      clientId: z.number().int(), kind: z.enum(["receivable", "payable"]),
      counterparty: z.string().trim().min(1).max(120), invoiceNo: z.string().trim().max(60).default(""),
      description: z.string().trim().max(160).default(""),
      issueDate: z.string().min(10).max(10), dueDate: z.string().max(10).default(""),
      amount: z.number().int().positive().max(1000000000),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      if (!isValidDate(args.issueDate)) throw new Error("Invalid issue date.");
      if (args.dueDate && !isValidDate(args.dueDate)) throw new Error("Invalid due date.");
      const dueDate = args.dueDate || addDays(args.issueDate, 30);
      const db = dbOf(ctx);
      if (args.invoiceNo) {
        const duplicates = await db.select().from(schema.invoices).where(and(
          eq(schema.invoices.clientId, args.clientId), eq(schema.invoices.kind, args.kind),
          eq(schema.invoices.counterparty, args.counterparty), eq(schema.invoices.invoiceNo, args.invoiceNo)));
        if (duplicates.length) throw new Error(`Invoice ${args.invoiceNo} already exists for ${args.counterparty} in this client. Verify the reference before importing it again.`);
      }
      const periods = await db.select().from(schema.accountingPeriods).where(eq(schema.accountingPeriods.clientId, args.clientId));
      const guard = periodGuard(args.issueDate, periods);
      if (!guard.ok) throw new Error(guard.error);
      const isReceivable = args.kind === "receivable";
      const description = args.description || (isReceivable ? "Customer sales invoice" : "Supplier purchase invoice");
      const classified = classify(description, isReceivable ? "income" : "expense");
      const [invoice] = await db.insert(schema.invoices).values({
        clientId: args.clientId, kind: args.kind, counterparty: args.counterparty, invoiceNo: args.invoiceNo,
        issueDate: args.issueDate, dueDate, amount: args.amount, paidAmount: 0, status: "pending_approval",
      }).returning();
      if (!invoice) throw new Error("Invoice insert failed.");
      let transactionId: number | null = null;
      let journalId: number | null = null;
      try {
        const [txn] = await db.insert(schema.transactions).values({
          clientId: args.clientId, date: args.issueDate,
          description: `${description}${args.invoiceNo ? ` — ${args.invoiceNo}` : ` — invoice #${invoice.id}`}`,
          counterparty: args.counterparty, amount: isReceivable ? args.amount : -args.amount,
          kind: isReceivable ? "income" : "expense", category: classified.category, accountCode: classified.code,
          source: "invoice", ref: args.invoiceNo || `APAR-${invoice.id}`, status: "pending", hasDoc: 0,
          dueDate, taxClass: "unassessed", txnType: isReceivable ? "credit_sale" : "credit_purchase",
        }).returning();
        if (!txn) throw new Error("Invoice transaction insert failed.");
        transactionId = txn.id;
        const rules = await getRules(ctx);
        journalId = await postJournal(ctx, args.clientId, args.issueDate,
          `${isReceivable ? "AR invoice" : "AP invoice"} ${args.invoiceNo || `#${invoice.id}`} — ${args.counterparty}`,
          "ap_ar_invoice",
          journalLinesFor({ kind: txn.kind, category: txn.category, accountCode: txn.accountCode, amount: txn.amount,
            source: txn.source, taxClass: "unassessed", txnType: txn.txnType, hasDoc: 0 }, rules.salesTaxRate),
          { status: "draft", transactionId: txn.id });
        await createApproval(ctx, args.clientId, "journal_posting",
          `${isReceivable ? "Post customer invoice" : "Post supplier bill"} — ${args.invoiceNo || `#${invoice.id}`}`,
          `Authorizes ONLY journal #${journalId} and invoice #${invoice.id}. ${isReceivable ? "Debit Accounts Receivable; credit revenue." : "Debit classified expense; credit Accounts Payable."} Amount PKR ${args.amount.toLocaleString()}. Tax treatment is unassessed: no tax has been invented or split.`,
          args.amount, "journal", [journalId]);
        await db.update(schema.invoices).set({ transactionId }).where(eq(schema.invoices.id, invoice.id));
        await log(ctx, actor, "create_invoice",
          `${args.kind} invoice ${args.invoiceNo || `#${invoice.id}`} ${args.counterparty} PKR ${args.amount.toLocaleString()} → draft journal #${journalId}, approval required`,
          args.clientId, { resource: `invoice#${invoice.id}`, newState: "pending_approval" });
      } catch (error) {
        await rollbackDraftChain(ctx, journalId, transactionId);
        await db.delete(schema.invoices).where(and(eq(schema.invoices.id, invoice.id), eq(schema.invoices.status, "pending_approval")));
        throw error;
      }
      ctx.invalidateQueries(); return { id: invoice.id };
    },
  }),
  recordAllocation: defineAction({
    description: "Creates a pending settlement transaction and draft journal for an invoice payment. Invoice paid amount changes only after its exact journal is approved.",
    request: z.object({
      invoiceId: z.number().int(), amount: z.number().int().positive().max(1000000000),
      paymentDate: z.string().min(10).max(10), method: z.enum(["bank", "cash", "cheque"]).default("bank"),
      reference: z.string().trim().max(120).default(""),
    }),
    response: z.object({ ok: z.boolean(), message: z.string(), outstanding: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      if (!isValidDate(args.paymentDate)) throw new Error("Invalid payment date.");
      const db = dbOf(ctx);
      const [inv] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, args.invoiceId));
      if (!inv) return { ok: false, message: "Invoice not found.", outstanding: 0, status: "" };
      await requireClient(ctx, actor, inv.clientId);
      if (inv.status !== "open" && inv.status !== "partial")
        return { ok: false, message: `Invoice is ${inv.status}; only approved open/partial invoices can receive allocations.`, outstanding: inv.amount - inv.paidAmount, status: inv.status };
      if (!inv.transactionId)
        return { ok: false, message: "This legacy invoice is not linked to a posted general-ledger entry. Re-enter/reconcile the invoice before allocating payments; no settlement journal was created.", outstanding: inv.amount - inv.paidAmount, status: inv.status };
      const [sourceInvoiceTxn] = await db.select().from(schema.transactions).where(and(
        eq(schema.transactions.id, inv.transactionId), eq(schema.transactions.clientId, inv.clientId)));
      if (!sourceInvoiceTxn || sourceInvoiceTxn.status !== "posted")
        return { ok: false, message: "The source invoice is not posted in the general ledger. Approve its invoice journal before allocating a payment.", outstanding: inv.amount - inv.paidAmount, status: inv.status };
      const alreadyCommittedOrReserved = inv.paidAmount + (inv.reservedAmount ?? 0);
      const alloc = allocatePayment(inv.amount, alreadyCommittedOrReserved, args.amount);
      if (!alloc.ok) return { ok: false, message: alloc.error, outstanding: Math.max(0, inv.amount - alreadyCommittedOrReserved), status: inv.status };
      const periods = await db.select().from(schema.accountingPeriods).where(eq(schema.accountingPeriods.clientId, inv.clientId));
      const guard = periodGuard(args.paymentDate, periods);
      if (!guard.ok) return { ok: false, message: guard.error, outstanding: Math.max(0, inv.amount - alreadyCommittedOrReserved), status: inv.status };
      // Reserve invoice capacity with one conditional SQL update. This is safe
      // against two concurrent payment requests reading the same old balance.
      const [reservation] = await db.update(schema.invoices).set({
        reservedAmount: sql`${schema.invoices.reservedAmount} + ${args.amount}`,
      }).where(and(
        eq(schema.invoices.id, inv.id), eq(schema.invoices.clientId, inv.clientId),
        sql`${schema.invoices.paidAmount} + ${schema.invoices.reservedAmount} + ${args.amount} <= ${schema.invoices.amount}`,
      )).returning({ id: schema.invoices.id });
      if (!reservation) {
        const [fresh] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, inv.id));
        const outstanding = fresh ? Math.max(0, fresh.amount - fresh.paidAmount - fresh.reservedAmount) : 0;
        return { ok: false, message: `Payment could not be reserved: the invoice balance changed or another payment reserved capacity. Available after pending allocations: PKR ${outstanding.toLocaleString()}. Refresh before retrying.`, outstanding, status: fresh?.status ?? inv.status };
      }
      let allocationId: number | null = null;
      let transactionId: number | null = null;
      let journalId: number | null = null;
      try {
        const [allocation] = await db.insert(schema.paymentAllocations).values({
          clientId: inv.clientId, invoiceId: inv.id, amount: args.amount,
          paymentDate: args.paymentDate, method: args.method, reference: args.reference, status: "pending",
        }).returning();
        if (!allocation) throw new Error("Payment allocation insert failed.");
        allocationId = allocation.id;
        const isReceivable = inv.kind === "receivable";
        const [txn] = await db.insert(schema.transactions).values({
          clientId: inv.clientId, date: args.paymentDate,
          description: `${isReceivable ? "Customer receipt" : "Supplier payment"} — invoice #${inv.id}${args.reference ? ` · ${args.reference}` : ""}`,
          counterparty: inv.counterparty, amount: isReceivable ? args.amount : -args.amount,
          kind: isReceivable ? "income" : "expense", category: isReceivable ? "AR Settlement" : "AP Settlement",
          accountCode: isReceivable ? "4010" : "5010", source: "payment_allocation", ref: args.reference || `ALLOC-${allocation.id}`,
          status: "pending", hasDoc: 0, taxClass: "unassessed",
          txnType: isReceivable ? "customer_receipt" : "supplier_payment",
        }).returning();
        if (!txn) throw new Error("Settlement transaction insert failed.");
        transactionId = txn.id;
        const lines = paymentSettlementLines(inv.kind, args.method, args.amount);
        journalId = await postJournal(ctx, inv.clientId, args.paymentDate,
          `${isReceivable ? "AR receipt" : "AP payment"} for invoice #${inv.id} — ${inv.counterparty}`,
          "ap_ar_settlement", lines, { status: "draft", transactionId: txn.id });
        await createApproval(ctx, inv.clientId, "journal_posting",
          `Approve ${isReceivable ? "customer receipt" : "supplier payment"} — invoice #${inv.id}`,
          `Authorizes ONLY settlement journal #${journalId} and allocation #${allocation.id} against invoice #${inv.id}. Amount PKR ${args.amount.toLocaleString()}. Invoice outstanding reduces only after approval.`,
          args.amount, "journal", [journalId]);
        await db.update(schema.paymentAllocations).set({ transactionId, journalId })
          .where(and(eq(schema.paymentAllocations.id, allocation.id), eq(schema.paymentAllocations.status, "pending")));
        await log(ctx, actor, "payment_allocation_draft",
          `PKR ${args.amount.toLocaleString()} allocated to invoice #${inv.id} (${inv.counterparty}) via ${args.method}; draft settlement journal #${journalId} awaits approval`,
          inv.clientId, { resource: `invoice#${inv.id}`, prevState: inv.status, newState: "payment_pending_approval" });
      } catch (error) {
        await rollbackDraftChain(ctx, journalId, transactionId);
        if (allocationId !== null)
          await db.delete(schema.paymentAllocations).where(and(eq(schema.paymentAllocations.id, allocationId), eq(schema.paymentAllocations.status, "pending")));
        await db.update(schema.invoices).set({
          reservedAmount: sql`CASE WHEN ${schema.invoices.reservedAmount} >= ${args.amount} THEN ${schema.invoices.reservedAmount} - ${args.amount} ELSE 0 END`,
        }).where(eq(schema.invoices.id, inv.id));
        throw error;
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `Payment allocation of PKR ${args.amount.toLocaleString()} saved for approval. The invoice balance will reduce after journal #${journalId} is approved. Expected outstanding after approval: PKR ${alloc.outstanding.toLocaleString()}.`,
        outstanding: alloc.outstanding, status: "pending_approval",
      };
    },
  }),
  setBudget: defineAction({
    description: "Creates or revises a monthly category budget for FP&A budget-vs-actual (version increments on revision).",
    request: z.object({
      clientId: z.number().int(), month: z.string().regex(/^\d{4}-\d{2}$/),
      category: z.string().trim().min(2).max(60), amount: z.number().int().min(0).max(10000000000),
      label: z.string().trim().max(120).default(""),
    }),
    response: z.object({ ok: z.boolean(), version: z.number() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      await requireClient(ctx, actor, args.clientId);
      const db = dbOf(ctx);
      const [existing] = await db.select().from(schema.budgets)
        .where(and(eq(schema.budgets.clientId, args.clientId), eq(schema.budgets.month, args.month), eq(schema.budgets.category, args.category)));
      const version = existing ? existing.version + 1 : 1;
      await db.insert(schema.budgets).values({
        clientId: args.clientId, label: args.label || `${args.month} ${args.category} budget`,
        month: args.month, category: args.category, amount: args.amount, version, status: "approved",
      }).onConflictDoUpdate({
        target: [schema.budgets.clientId, schema.budgets.month, schema.budgets.category],
        set: { amount: args.amount, version, label: args.label || `${args.month} ${args.category} budget` },
      });
      await log(ctx, actor, "set_budget", `${args.month} ${args.category} budget PKR ${args.amount.toLocaleString()} (v${version})`, args.clientId);
      ctx.invalidateQueries(); return { ok: true, version };
    },
  }),
  reviewDocument: defineAction({
    description: "Human document review: correct extracted vendor/total/date, then approve (creates pending transaction linked to the immutable original) or reject. Original file and hash are never modified.",
    request: z.object({
      documentId: z.number().int(), decision: z.enum(["approve", "reject", "request_info"]),
      vendor: z.string().trim().max(120).default(""), total: z.number().int().min(0).max(1000000000).default(0),
      date: z.string().max(10).default(""), kind: z.enum(["income", "expense"]).default("expense"),
      taxClass: z.enum(["taxable", "exempt"]).default("taxable"),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireCanMutate(actor);
      const db = dbOf(ctx);
      const [doc] = await db.select().from(schema.documents).where(eq(schema.documents.id, args.documentId));
      if (!doc) return { ok: false, message: "Document not found." };
      await requireClient(ctx, actor, doc.clientId);
      if (args.decision === "reject" || args.decision === "request_info") {
        const st = args.decision === "reject" ? "rejected" : "info_requested";
        await db.update(schema.documents).set({ status: st, reviewStatus: st }).where(eq(schema.documents.id, doc.id));
        try {
          await log(ctx, actor, "document_review", `Document #${doc.id} (${doc.name}) ${st}`, doc.clientId,
            { resource: `document#${doc.id}`, prevState: doc.reviewStatus, newState: st });
        } catch (error) {
          // Keep the source document state and audit trail consistent if logging fails.
          await db.update(schema.documents).set({ status: doc.status, reviewStatus: doc.reviewStatus }).where(eq(schema.documents.id, doc.id));
          throw error;
        }
        ctx.invalidateQueries();
        return { ok: true, message: args.decision === "reject" ? "Document rejected; original retained as evidence." : "More information requested from the uploader." };
      }
      if (!args.vendor || !args.total || !isValidDate(args.date))
        return { ok: false, message: "Approval needs corrected vendor, a positive total, and a valid date — nothing is invented." };
      const periods = await db.select().from(schema.accountingPeriods).where(eq(schema.accountingPeriods.clientId, doc.clientId));
      const guard = periodGuard(args.date, periods);
      if (!guard.ok) return { ok: false, message: guard.error };
      const { category, code } = classify(args.vendor, args.kind);
      const [txn] = await db.insert(schema.transactions).values({
        clientId: doc.clientId, date: args.date, description: `Document: ${doc.name}`,
        counterparty: args.vendor, amount: args.kind === "income" ? args.total : -args.total, kind: args.kind,
        category, accountCode: code, source: "invoice", ref: `DOC-${doc.id}`, status: "pending", hasDoc: 1,
        dueDate: addDays(args.date, 30), taxClass: args.taxClass, documentId: doc.id,
        txnType: args.kind === "income" ? "credit_sale" : "credit_purchase",
      }).returning();
      if (!txn) throw new Error("Document transaction insert failed.");
      try {
        // Update the document first; only write the audit event after the state change succeeds.
        await db.update(schema.documents).set({ status: "reviewed_approved", reviewStatus: "reviewed_approved" })
          .where(eq(schema.documents.id, doc.id));
        await log(ctx, actor, "document_review",
          `Document #${doc.id} approved after correction: ${args.vendor} PKR ${args.total.toLocaleString()} ${args.date} → pending transaction #${txn.id} (journal still needs approval)`,
          doc.clientId, { resource: `document#${doc.id}`, prevState: doc.reviewStatus, newState: "reviewed_approved" });
      } catch (error) {
        await db.delete(schema.transactions).where(and(eq(schema.transactions.id, txn.id), eq(schema.transactions.status, "pending")));
        await db.update(schema.documents).set({ status: doc.status, reviewStatus: doc.reviewStatus }).where(eq(schema.documents.id, doc.id));
        throw error;
      }
      ctx.invalidateQueries();
      return { ok: true, message: `Approved → pending transaction #${txn?.id}. Run the orchestrator to draft its journal; posting still needs approval.` };
    },
  }),
  getDocumentFile: defineAction({
    description: "Returns a URL for the stored original document (client-scoped, authenticated) for side-by-side review.",
    request: z.object({ documentId: z.number().int() }),
    response: z.object({ url: z.string(), mimeType: z.string(), name: z.string() }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireAuthenticated(actor);
      const [doc] = await dbOf(ctx).select().from(schema.documents).where(eq(schema.documents.id, args.documentId));
      if (!doc) throw new Error("Document not found.");
      await requireClient(ctx, actor, doc.clientId);
      if (!doc.blobKey) throw new Error("No original file stored for this document (text entry).");
      return { url: await ctx.blobs.getUrl(doc.blobKey), mimeType: doc.mimeType, name: doc.name };
    },
  }),
  searchAuditLog: defineAction({
    description: "Searchable, client-scoped audit log with actor, role, resource, state transition and correlation ID.",
    request: z.object({ clientId: z.number().int(), query: z.string().max(120).default(""), limit: z.number().int().min(1).max(200).default(50) }),
    response: z.object({ rows: z.array(z.any()) }),
    async handler(ctx, args) {
      const actor = actorFromCtx(ctx); requireAuthenticated(actor);
      await requireClient(ctx, actor, args.clientId);
      const q = args.query.trim().toLowerCase();
      const rows = (await dbOf(ctx).select().from(schema.auditLog).orderBy(desc(schema.auditLog.id)).limit(500))
        .filter(a => a.workspaceId === actor.workspaceId && (a.clientId === args.clientId || a.clientId === null))
        .filter(a => !q || `${a.actor} ${a.action} ${a.detail} ${a.resource} ${a.correlationId}`.toLowerCase().includes(q))
        .slice(0, args.limit)
        .map(a => ({ ...a, createdAt: a.createdAt.toISOString() }));
      return { rows };
    },
  }),
  deleteSample: defineAction({
    description: "Deletes labeled sample clients and all their books (owner/editor only), keeping real clients.",
    request: z.object({}), response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx) {
      const actor = actorFromCtx(ctx); requireApprover(actor);
      const db = dbOf(ctx);
      const samples = (await db.select().from(schema.clients))
        .filter(c => c.isSample === 1 && c.workspaceId === actor.workspaceId);
      for (const c of samples) {
        const js = await db.select().from(schema.journals).where(eq(schema.journals.clientId, c.id));
        for (const j of js) await db.delete(schema.journalLines).where(eq(schema.journalLines.journalId, j.id));
        const aps = await db.select().from(schema.approvals).where(eq(schema.approvals.clientId, c.id));
        for (const a of aps) await db.delete(schema.approvalResources).where(eq(schema.approvalResources.approvalId, a.id));
        const docs = await db.select().from(schema.documents).where(eq(schema.documents.clientId, c.id));
        for (const d of docs) if (d.blobKey) { try { await ctx.blobs.delete(d.blobKey); } catch { /* best effort */ } }
        await db.delete(schema.journals).where(eq(schema.journals.clientId, c.id));
        await db.delete(schema.transactions).where(eq(schema.transactions.clientId, c.id));
        await db.delete(schema.bankLines).where(eq(schema.bankLines.clientId, c.id));
        await db.delete(schema.bankImports).where(eq(schema.bankImports.clientId, c.id));
        await db.delete(schema.reconciliationRuns).where(eq(schema.reconciliationRuns.clientId, c.id));
        await db.delete(schema.approvals).where(eq(schema.approvals.clientId, c.id));
        await db.delete(schema.findings).where(eq(schema.findings.clientId, c.id));
        await db.delete(schema.workflows).where(eq(schema.workflows.clientId, c.id));
        await db.delete(schema.documents).where(eq(schema.documents.clientId, c.id));
        await db.delete(schema.deadlines).where(eq(schema.deadlines.clientId, c.id));
        await db.delete(schema.accounts).where(eq(schema.accounts.clientId, c.id));
        await db.delete(schema.accountingPeriods).where(eq(schema.accountingPeriods.clientId, c.id));
        await db.delete(schema.taxCalculations).where(eq(schema.taxCalculations.clientId, c.id));
        await db.delete(schema.paymentAllocations).where(eq(schema.paymentAllocations.clientId, c.id));
        await db.delete(schema.invoices).where(eq(schema.invoices.clientId, c.id));
        await db.delete(schema.budgets).where(eq(schema.budgets.clientId, c.id));
        await db.delete(schema.clients).where(eq(schema.clients.id, c.id));
      }
      await log(ctx, actor, "delete_sample", `${samples.length} sample clients removed`);
      ctx.invalidateQueries();
      return { ok: true, message: samples.length ? "Sample deleted. Add your real client to begin on real books." : "No sample present." };
    },
  }),
} satisfies ActionsModule;
