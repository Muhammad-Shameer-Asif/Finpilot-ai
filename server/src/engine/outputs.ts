/* Agent output assembly.
   Workflow steps are executed by ONE department agent per department; the
   named specialist roles are tools/labels mapped onto those steps. This
   module maps stored workflow steps + findings + deterministic ledger facts
   back onto every specialist role so each role card can show its real
   output (or an honest "not run yet" / "no output" state). Nothing here
   invents figures: every number comes from the facts/findings passed in,
   which computeState derives from stored records. */

export const DEPT_ROLES: Record<string, string[]> = {
  Accounting: ["Invoice Processing", "Receipt Intelligence", "Bookkeeping", "Journal Entry", "General Ledger", "Accounts Payable", "Accounts Receivable", "Bank Reconciliation", "Financial Statement", "Financial Closing", "Accounting Review"],
  Tax: ["Tax Research", "Income Tax", "Sales Tax", "Withholding Tax", "Tax Calculation", "Tax Return Preparation", "Tax Compliance", "Tax Documentation", "Tax Review"],
  Audit: ["Audit Planning", "Risk Assessment", "Transaction Sampling", "Evidence Collection", "Ledger Verification", "Internal Control", "Audit Testing", "Audit Documentation", "Audit Review"],
  "FP&A": ["Budgeting", "Revenue Forecasting", "Cash Flow", "Expense Analysis", "Profitability", "Financial Modeling", "Scenario Analysis", "Management Reporting"],
  Compliance: ["Corporate Documentation", "Compliance Research", "Filing Preparation", "Regulatory Monitoring", "Deadline Management", "Compliance Verification"],
  Forensic: ["Fraud Detection", "Transaction Intelligence", "Graph Analysis", "Vendor Analysis", "Anomaly Detection", "Investigation", "Forensic Reporting"],
};

export type RoleStatus = "completed" | "attention" | "awaiting_approval" | "not_run" | "no_output";

export interface WorkflowStepInput {
  agent: string; dept: string; action: string; result: string;
  status: string; tool: string; ms: number; role?: string;
}
export interface WorkflowInput {
  id: number; instruction: string; status: string; summary: string;
  createdAt: string; steps: WorkflowStepInput[];
}
export interface FindingInput {
  id: number; dept: string; severity: string; title: string; detail: string;
  evidence: string; confidence: number; status: string;
}
export interface OutputSection { title: string; lines: string[] }
export interface RoleOutput {
  role: string; status: RoleStatus; summary: string; detail: string;
  sections: OutputSection[]; workflowId: number | null; ranAt: string | null; tool: string;
}
export interface DeptOutput {
  dept: string; status: RoleStatus;
  latestWorkflow: { id: number; instruction: string; status: string; summary: string; createdAt: string } | null;
  headline: string; sections: OutputSection[]; roles: RoleOutput[];
}

export interface AuditSampleFacts {
  population: number; postedRevenue: number; materiality: number;
  materialCount: number; seededCount: number; sampleIds: number[];
  sampleNoDocIds: number[]; meanExpense: number; sdExpense: number;
}

/* Deterministic audit sampling, shared by the orchestrator and the output
   assembly so the displayed sample is exactly the sample the agent checks:
   every posted item at/above materiality (1% of posted revenue, floor
   PKR 50,000) plus a reproducible ~25% pseudo-random slice of the rest. */
export function auditSampleFacts(
  posted: { id: number; amount: number; hasDoc: number }[],
  postedRevenue: number,
  expenseAmounts: number[],
): AuditSampleFacts {
  const materiality = Math.max(50000, Math.round(postedRevenue * 0.01));
  const material = posted.filter(t => Math.abs(t.amount) >= materiality);
  const rest = posted.filter(t => Math.abs(t.amount) < materiality);
  const seeded = rest.filter(t => ((t.id * 2654435761) >>> 0) % 4 === 0);
  const sample = [...material, ...seeded];
  const mean = expenseAmounts.reduce((a, b) => a + b, 0) / Math.max(1, expenseAmounts.length);
  const sd = Math.sqrt(expenseAmounts.reduce((a, x) => a + (x - mean) ** 2, 0) / Math.max(1, expenseAmounts.length));
  return {
    population: posted.length, postedRevenue, materiality,
    materialCount: material.length, seededCount: seeded.length,
    sampleIds: sample.map(t => t.id),
    sampleNoDocIds: sample.filter(t => !t.hasDoc).map(t => t.id),
    meanExpense: Math.round(mean), sdExpense: Math.round(sd),
  };
}

export interface OutputFacts {
  clientName: string; isSample: boolean;
  txnCount: number; postedCount: number; pendingCount: number;
  journalCount: number; draftJournalCount: number; postedJournalCount: number;
  tbDebit: number; tbCredit: number;
  revenue: number; expenses: number; profit: number; netMargin: number;
  currentRatio: number; bank: number; ar: number; ap: number;
  agingArTotal: number; agingApTotal: number; openReceivables: number; openPayables: number;
  bankTotal: number; bankMatched: number; bankUnmatched: number;
  docsTotal: number; docsReview: number;
  pendingApprovals: { kind: string; title: string; amount: number }[];
  tax: {
    outputTax: number; inputTax: number; salesTaxNet: number; corpTax: number;
    wht: number; totalPayable: number; rulesVersion: string; disclaimer: string;
    breakdown: { label: string; formula: string; amount: number }[];
  };
  rules: { salesTaxRate: number; corporateRate: number; whtServicesRate: number; whtGoodsRate: number };
  forecast: {
    revenueNext: number; revenueLow: number; revenueHigh: number; expensesNext: number;
    nextProfit: number; method: string; bandNote: string; r2: number;
  };
  budgets: { month: string; category: string; amount: number; actual: number; variancePct: number }[];
  expenseCats: { name: string; value: number }[]; expenseMonth: string; seriesMonths: number;
  deadlines: { title: string; authority: string; dueDate: string; status: string; assignee: string; checklist: string; evidenceRef: string }[];
  anomalies: { txnId: number; score: number; reasons: string[] }[];
  vendor: { topVendor: string; topSharePct: number; vendorCount: number };
  audit: AuditSampleFacts;
  missingDocMaterial: { id: number; description: string; date: string; amount: number; counterparty: string }[];
  periods: { label: string; status: string }[];
}

const pkr = (n: number) => `PKR ${Math.round(n).toLocaleString("en-PK")}`;

/* Roles a stored step belongs to. New steps carry an explicit `role`;
   older steps name the role in the action text, e.g.
   "Audit planning, materiality & sampling (Risk Assessment role)". */
export function stepRoles(step: WorkflowStepInput): string[] {
  if (step.role) return [step.role];
  const m = step.action.match(/\(([^)]+?) roles?\)/);
  if (m?.[1]) {
    const named = m[1].trim();
    if (named === "AP/AR") return ["Accounts Payable", "Accounts Receivable"];
    return [named];
  }
  return [];
}

export function latestDeptWorkflow(workflows: WorkflowInput[], dept: string): WorkflowInput | null {
  const sorted = [...workflows].sort((a, b) => b.id - a.id);
  return sorted.find(w => w.steps.some(s => s.dept === dept)) ?? null;
}

interface RoleDraft { summary: string; detail: string; sections: OutputSection[]; status?: RoleStatus; tool?: string }

function findingLines(findings: FindingInput[]): string[] {
  if (!findings.length) return ["No findings recorded for this department."];
  return findings.map(f =>
    `[${f.severity.toUpperCase()} · ${f.status} · confidence ${f.confidence}%] ${f.title} — Evidence: ${f.evidence}`);
}

function riskAssessment(facts: OutputFacts, findings: FindingInput[]): { level: string; reasons: string[] } {
  const open = findings.filter(f => f.status === "open");
  const high = open.filter(f => f.severity === "high").length;
  const reasons: string[] = [];
  if (high) reasons.push(`${high} open high-severity finding(s) need investigation first.`);
  if (facts.audit.sampleNoDocIds.length)
    reasons.push(`${facts.audit.sampleNoDocIds.length} of ${facts.audit.sampleIds.length} sampled item(s) lack supporting documents — evidence risk.`);
  if (facts.missingDocMaterial.length)
    reasons.push(`${facts.missingDocMaterial.length} material transaction(s) (≥ PKR 80,000) have no supporting document.`);
  if (facts.vendor.topSharePct >= 40 && facts.vendor.vendorCount >= 3)
    reasons.push(`Vendor concentration: ${facts.vendor.topVendor} is ${facts.vendor.topSharePct}% of spend across ${facts.vendor.vendorCount} vendors — control/continuity risk.`);
  if (facts.anomalies.length)
    reasons.push(`${facts.anomalies.length} transaction(s) scored ≥35/100 on the transparent median/MAD anomaly baseline (flags, not proof of fraud).`);
  if (facts.bankUnmatched)
    reasons.push(`${facts.bankUnmatched} bank line(s) unmatched — completeness of cash recording is not yet proven.`);
  if (facts.tbDebit !== facts.tbCredit)
    reasons.push(`Trial balance does NOT tie (Dr ${pkr(facts.tbDebit)} vs Cr ${pkr(facts.tbCredit)}) — investigate before relying on statements.`);
  if (!reasons.length)
    reasons.push("No open high-severity findings, sampled items carry documents, bank lines are matched and the trial balance ties.");
  const level = high || facts.tbDebit !== facts.tbCredit ? "High"
    : open.length || facts.audit.sampleNoDocIds.length || facts.bankUnmatched ? "Medium" : "Low";
  return { level, reasons };
}

function auditRoleDrafts(facts: OutputFacts, findings: FindingInput[]): Record<string, RoleDraft> {
  const a = facts.audit;
  const auditFindings = findings.filter(f => f.dept === "Audit");
  const open = auditFindings.filter(f => f.status === "open");
  const risk = riskAssessment(facts, findings);
  const noPopulation = a.population === 0;
  const sampleList = a.sampleIds.length
    ? a.sampleIds.slice(0, 30).map(id => `#${id}`).join(", ") + (a.sampleIds.length > 30 ? ` … (+${a.sampleIds.length - 30} more)` : "")
    : "none";
  const workingPaper: OutputSection[] = [
    { title: "1 · Objective & scope", lines: [
      `Audit preparation and testing for ${facts.clientName}${facts.isSample ? " (SAMPLE DATA)" : ""} over ${a.population} posted transaction(s).`,
      "Statutory audit opinion and signature remain with licensed auditors — FinPilot prepares, humans sign."] },
    { title: "2 · Materiality & sampling", lines: [
      `Materiality ${pkr(a.materiality)} = 1% of posted revenue ${pkr(a.postedRevenue)} (floor PKR 50,000).`,
      `Sample: ${a.materialCount} item(s) ≥ materiality + ${a.seededCount} deterministic random item(s) below it = ${a.sampleIds.length}/${a.population} posted transactions.`,
      `Sample transaction IDs: ${sampleList}.`] },
    { title: "3 · Risk assessment", lines: [`Overall risk: ${risk.level}.`, ...risk.reasons] },
    { title: "4 · Evidence status", lines: [
      `${a.sampleIds.length - a.sampleNoDocIds.length}/${a.sampleIds.length} sampled item(s) carry supporting documents; ${a.sampleNoDocIds.length} missing${a.sampleNoDocIds.length ? ` (txn ${a.sampleNoDocIds.map(id => `#${id}`).join(", ")})` : ""}.`,
      `${facts.docsTotal} document(s) in the document center; ${facts.docsReview} awaiting human review.`] },
    { title: "5 · Ledger verification", lines: [
      `Trial balance ${facts.tbDebit === facts.tbCredit ? "ties" : "DOES NOT TIE"}: Dr ${pkr(facts.tbDebit)} = Cr ${pkr(facts.tbCredit)} across ${facts.postedJournalCount} posted journal(s).`,
      `Bank: ${facts.bankMatched}/${facts.bankTotal} statement line(s) matched, ${facts.bankUnmatched} unmatched.`] },
    { title: "6 · Exceptions & findings", lines: findingLines(auditFindings) },
    { title: "7 · Conclusion & next steps", lines: [
      open.length
        ? `${open.length} open audit finding(s) must be cleared with evidence before balances are relied on.`
        : "No open audit findings. Clear any unmatched bank lines and keep documents attached to material transactions.",
      "Rule-based anomalies are investigation flags, never proof of fraud."] },
  ];
  return {
    "Audit Planning": {
      summary: `Materiality ${pkr(a.materiality)} · population ${a.population} posted txns`,
      detail: `Planned the audit over ${a.population} posted transaction(s). Materiality is ${pkr(a.materiality)} (1% of posted revenue ${pkr(a.postedRevenue)}, floor PKR 50,000). Mean expense ${pkr(a.meanExpense)}, σ ${pkr(a.sdExpense)}.`,
      sections: [{ title: "Plan", lines: [
        `Population: ${a.population} posted transaction(s) (pending/draft items are excluded from audit evidence).`,
        `Materiality: ${pkr(a.materiality)}. Items at/above it are always selected; below it a deterministic ~25% sample is checked.`,
        "Statutory audit opinion stays with licensed auditors."] }],
      tool: "risk_sampling",
    },
    "Risk Assessment": noPopulation ? {
      summary: "No output — no posted transactions to assess",
      detail: "Risk assessment produced no output because there are no posted transactions yet. Post journals through the Approval Center, then run the Audit workflow again.",
      sections: [], status: "no_output", tool: "risk_sampling",
    } : {
      summary: `Overall risk ${risk.level} — ${risk.reasons[0] ?? ""}`,
      detail: `Overall audit risk is ${risk.level}, based on open findings, evidence gaps, vendor concentration, anomaly flags, unmatched bank lines and the trial-balance tie-out.`,
      sections: [{ title: `Risk areas (${risk.level} overall)`, lines: risk.reasons }],
      status: risk.level === "High" ? "attention" : "completed", tool: "risk_sampling",
    },
    "Transaction Sampling": noPopulation ? {
      summary: "No output — nothing posted to sample",
      detail: "Sampling produced no output because there are no posted transactions to sample yet. Approve and post journals first, then re-run.",
      sections: [], status: "no_output", tool: "risk_sampling",
    } : {
      summary: `${a.sampleIds.length}/${a.population} posted txns sampled & checked`,
      detail: `Selected ${a.sampleIds.length} of ${a.population} posted transactions: all ${a.materialCount} item(s) at/above materiality ${pkr(a.materiality)}, plus ${a.seededCount} deterministic pseudo-random item(s) below it (reproducible — same ledger, same sample).`,
      sections: [{ title: "Sample", lines: [
        `Selection method: 100% of items ≥ materiality + deterministic ~25% of the rest.`,
        `Sample transaction IDs: ${sampleList}.`,
        `${a.sampleNoDocIds.length} sampled item(s) lack documents${a.sampleNoDocIds.length ? `: ${a.sampleNoDocIds.map(id => `#${id}`).join(", ")}` : ""}.`] }],
      tool: "risk_sampling",
    },
    "Evidence Collection": {
      summary: `${a.sampleIds.length - a.sampleNoDocIds.length}/${a.sampleIds.length} sampled items documented`,
      detail: `Checked supporting documents for the sampled items and the document center. ${facts.missingDocMaterial.length} material transaction(s) have no document attached.`,
      sections: [{ title: "Evidence status", lines: [
        `Sampled items with documents: ${a.sampleIds.length - a.sampleNoDocIds.length}/${a.sampleIds.length}.`,
        ...(facts.missingDocMaterial.length
          ? facts.missingDocMaterial.slice(0, 10).map(t => `Missing document — #${t.id} ${t.date} · ${t.description} · ${pkr(Math.abs(t.amount))} · ${t.counterparty}`)
          : ["No material transaction is missing its supporting document."]),
        `Document center: ${facts.docsTotal} document(s), ${facts.docsReview} awaiting human review.`] }],
      status: a.sampleNoDocIds.length || facts.missingDocMaterial.length ? "attention" : "completed",
      tool: "evidence_checks",
    },
    "Ledger Verification": {
      summary: facts.tbDebit === facts.tbCredit ? `Trial balance ties at ${pkr(facts.tbDebit)}` : "Trial balance does NOT tie",
      detail: `Verified the posted ledger: ${facts.postedJournalCount} posted journal(s), every journal validated debit = credit at creation. Trial balance Dr ${pkr(facts.tbDebit)} vs Cr ${pkr(facts.tbCredit)}.`,
      sections: [{ title: "Verification", lines: [
        `Trial balance: Dr ${pkr(facts.tbDebit)} = Cr ${pkr(facts.tbCredit)} (${facts.tbDebit === facts.tbCredit ? "balanced" : "OUT OF BALANCE"}).`,
        `Revenue ${pkr(facts.revenue)}, expenses ${pkr(facts.expenses)}, profit ${pkr(facts.profit)} (${facts.netMargin}% margin).`,
        `${facts.draftJournalCount} draft journal(s) are not yet posted and are excluded from these balances.`] }],
      status: facts.tbDebit === facts.tbCredit ? "completed" : "attention", tool: "evidence_checks",
    },
    "Internal Control": {
      summary: facts.bankUnmatched || facts.pendingApprovals.length
        ? `${facts.bankUnmatched} unmatched bank line(s) · ${facts.pendingApprovals.length} approval(s) pending`
        : "No control exceptions observed",
      detail: "Observed control points that a human can act on: bank matching completeness, approval queue, document discipline and vendor concentration. These are observations, not a controls opinion.",
      sections: [{ title: "Control observations", lines: [
        `Bank reconciliation: ${facts.bankMatched}/${facts.bankTotal} line(s) matched; ${facts.bankUnmatched} unmatched${facts.bankUnmatched ? " — ambiguous matches are held for a human, never auto-posted" : ""}.`,
        `Approval gate: ${facts.pendingApprovals.length} item(s) waiting for human approval; agents cannot approve their own work.`,
        `Document discipline: ${facts.missingDocMaterial.length} material transaction(s) without supporting documents.`,
        `Vendor concentration: ${facts.vendor.topVendor || "n/a"} = ${facts.vendor.topSharePct}% of spend across ${facts.vendor.vendorCount} vendor(s).`] }],
      status: facts.bankUnmatched || facts.missingDocMaterial.length ? "attention" : "completed",
      tool: "evidence_checks",
    },
    "Audit Testing": noPopulation ? {
      summary: "No output — no posted population to test",
      detail: "Audit testing produced no output because there are no posted transactions to test yet.",
      sections: [], status: "no_output", tool: "evidence_checks",
    } : {
      summary: `${auditFindings.length} audit finding(s), ${open.length} open`,
      detail: `Tested the sample and the posted population for duplicates, missing evidence and sampled items without documents. ${auditFindings.length} audit finding(s) recorded, ${open.length} still open.`,
      sections: [{ title: "Exceptions & findings (severity · evidence)", lines: findingLines(auditFindings) }],
      status: open.length ? "attention" : "completed", tool: "evidence_checks",
    },
    "Audit Documentation": {
      summary: `Working paper ready — ${auditFindings.length} finding(s) evidence-linked`,
      detail: "The structured audit working paper below links every finding to its source transactions and evidence. Download it as a professional PDF with the button in this panel.",
      sections: workingPaper, tool: "working_papers",
    },
    "Audit Review": {
      summary: open.length ? `${open.length} open finding(s) before sign-off` : "Ready for licensed-auditor review",
      detail: `Review status: ${auditFindings.length} audit finding(s) total, ${open.length} open, ${auditFindings.length - open.length} resolved/dismissed. FinPilot prepares the working paper; the statutory opinion and signature remain with licensed auditors.`,
      sections: [{ title: "Review checklist", lines: [
        open.length ? `Clear ${open.length} open finding(s) with evidence or dismiss after review.` : "All audit findings cleared.",
        facts.bankUnmatched ? `Match or explain ${facts.bankUnmatched} unmatched bank line(s).` : "Bank fully matched.",
        "Hand the working paper (Audit Documentation) to the licensed auditor for opinion and signature."] }],
      status: open.length ? "attention" : "completed", tool: "working_papers",
    },
  };
}

function otherRoleDrafts(dept: string, facts: OutputFacts, findings: FindingInput[]): Record<string, RoleDraft> {
  const f = facts;
  if (dept === "Accounting") return {
    "Invoice Processing": { summary: `${f.pendingCount} pending document(s) validated`, detail: `Validated pending invoices/transactions and checked duplicate references. ${f.pendingCount} item(s) are waiting to become draft journals.`, sections: [], tool: "validate_invoices" },
    "Receipt Intelligence": { summary: `${f.docsTotal} document(s) processed, ${f.docsReview} in review`, detail: `Documents are extracted with confidence scores and hashed; ${f.docsReview} still need human review before their figures are used. Missing dates/totals are never invented.`, sections: [], tool: "validate_invoices" },
    "Bookkeeping": { summary: `${f.txnCount} transaction(s) recorded, ${f.postedCount} posted`, detail: `Ledger holds ${f.txnCount} transaction(s): ${f.postedCount} posted, ${f.pendingCount} pending approval flow.`, sections: [], tool: "classify_transactions" },
    "Journal Entry": { summary: `${f.draftJournalCount} draft journal(s) awaiting approval`, detail: `Double-entry journals are drafted by the agent and post only after human approval of the exact journal IDs. ${f.draftJournalCount} draft(s), ${f.postedJournalCount} posted.`, sections: [], tool: "draft_journals" },
    "General Ledger": { summary: `${f.journalCount} journal(s) in the ledger`, detail: `General ledger: ${f.journalCount} journal(s) (${f.postedJournalCount} posted, ${f.draftJournalCount} draft). Trial balance Dr ${pkr(f.tbDebit)} = Cr ${pkr(f.tbCredit)}.`, sections: [], tool: "draft_journals" },
    "Accounts Payable": { summary: `Payables ${pkr(f.agingApTotal)} outstanding`, detail: `AP aging total ${pkr(f.agingApTotal)} across ${f.openPayables} open payable invoice(s). Payments settle invoices only by explicit allocation after approval.`, sections: [], tool: "ap_ar_aging" },
    "Accounts Receivable": { summary: `Receivables ${pkr(f.agingArTotal)} outstanding`, detail: `AR aging total ${pkr(f.agingArTotal)} across ${f.openReceivables} open receivable invoice(s).`, sections: [], tool: "ap_ar_aging" },
    "Bank Reconciliation": { summary: `${f.bankMatched}/${f.bankTotal} bank lines matched`, detail: `Auto-matches require ≥78% confidence (exact amount, direction, date proximity, reference/counterparty). ${f.bankUnmatched} line(s) unmatched or ambiguous — held for a human, never forced.`, sections: [], status: f.bankUnmatched ? "attention" : "completed", tool: "bank_reconcile" },
    "Financial Statement": { summary: `Profit ${pkr(f.profit)} · TB ${f.tbDebit === f.tbCredit ? "balanced" : "OUT OF BALANCE"}`, detail: `Revenue ${pkr(f.revenue)}, expenses ${pkr(f.expenses)}, profit ${pkr(f.profit)} (${f.netMargin}% margin), current ratio ${f.currentRatio}×. Trial balance Dr ${pkr(f.tbDebit)} = Cr ${pkr(f.tbCredit)}.`, sections: [], tool: "financial_statements" },
    "Financial Closing": { summary: f.periods.length ? `Periods: ${f.periods.map(p => `${p.label} ${p.status}`).join(", ")}` : "No periods closed yet", detail: "Month-end close drafts journals, reconciles the bank and prepares statements; closing a period refuses journals dated inside it (corrections via reversal in an open period).", sections: [], tool: "financial_statements" },
    "Accounting Review": (() => { const mine = f.pendingApprovals.filter(a => ["journal_posting", "payment"].includes(a.kind));
      return { summary: mine.length ? `${mine.length} approval(s) pending human review` : "No accounting approvals waiting",
        detail: `Nothing posts without human approval. ${mine.length} accounting item(s) are waiting in the Approval Center.`,
        sections: mine.length ? [{ title: "Waiting for approval", lines: mine.map(a => `${a.title} — ${pkr(a.amount)}`)}] : [],
        status: mine.length ? "awaiting_approval" as RoleStatus : "completed" as RoleStatus, tool: "financial_statements" }; })(),
  };
  if (dept === "Tax") {
    const breakdown = [{ title: "Calculation breakdown (inputs · formula · amount)", lines: f.tax.breakdown.map(b => `${b.label}: ${pkr(b.amount)} — ${b.formula}`) }];
    return {
      "Tax Research": { summary: `Rules ${f.tax.rulesVersion} (unverified estimate)`, detail: `Configured rates: sales tax ${f.rules.salesTaxRate}%, corporate/AOP ${f.rules.corporateRate}%, WHT services ${f.rules.whtServicesRate}%, WHT goods ${f.rules.whtGoodsRate}%. ${f.tax.disclaimer}`, sections: [], tool: "tax_estimate_engine" },
      "Income Tax": { summary: `Income tax estimate ${pkr(f.tax.corpTax)} @${f.rules.corporateRate}%`, detail: `Income tax estimate ${pkr(f.tax.corpTax)} at ${f.rules.corporateRate}% of period profit ${pkr(f.profit)}. Estimate only — validate against the current Finance Act.`, sections: breakdown, tool: "tax_estimate_engine" },
      "Sales Tax": { summary: `Sales tax net ${pkr(f.tax.salesTaxNet)}`, detail: `Output tax ${pkr(f.tax.outputTax)} − input tax ${pkr(f.tax.inputTax)} = net ${pkr(f.tax.salesTaxNet)}, from posted journal balances (2100/1300).`, sections: breakdown, tool: "tax_estimate_engine" },
      "Withholding Tax": { summary: `WHT estimate ${pkr(f.tax.wht)} @${f.rules.whtServicesRate}%`, detail: `Withholding estimate ${pkr(f.tax.wht)} on professional-services payments at ${f.rules.whtServicesRate}%.`, sections: breakdown, tool: "tax_estimate_engine" },
      "Tax Calculation": { summary: `Total payable estimate ${pkr(f.tax.totalPayable)}`, detail: `Deterministic engine total: sales tax net + income tax + withholding = ${pkr(f.tax.totalPayable)}. Gemini/LLM never calculates tax.`, sections: breakdown, tool: "tax_estimate_engine" },
      "Tax Return Preparation": { summary: f.pendingApprovals.some(a => a.kind === "tax_filing") ? "Filing pack awaiting human approval" : "Pack prepared (sandbox)", detail: "The estimate pack is routed to the Approval Center bound to its calculation ID. FBR/IRIS is a labelled sandbox — approval prepares the pack, it does not submit anything to FBR.", sections: [], status: f.pendingApprovals.some(a => a.kind === "tax_filing") ? "awaiting_approval" : "completed", tool: "tax_pack_prepare" },
      "Tax Compliance": { summary: `${f.deadlines.filter(d => d.status === "overdue").length} overdue obligation(s)`, detail: `Tax deadlines are user-entered obligations tracked in Compliance; FinPilot does not invent official filing dates. ${f.deadlines.filter(d => d.status === "overdue").length} overdue, ${f.deadlines.filter(d => d.status === "upcoming").length} upcoming.`, sections: [], tool: "tax_pack_prepare" },
      "Tax Documentation": { summary: "Breakdown + rule version documented", detail: `Every figure carries its formula, inputs and rule version (${f.tax.rulesVersion}) so a reviewer can re-perform it.`, sections: breakdown, tool: "tax_estimate_engine" },
      "Tax Review": { summary: "Estimate — licensed reviewer required", detail: `${f.tax.disclaimer} A licensed tax reviewer must validate rates and registration status before any filing.`, sections: [], tool: "tax_pack_prepare" },
    };
  }
  if (dept === "FP&A") return {
    "Budgeting": f.budgets.length
      ? { summary: `${f.budgets.length} budget line(s) tracked`, detail: "Budget vs actual from the posted ledger.", sections: [{ title: "Budget vs actual", lines: f.budgets.slice(0, 8).map(b => `${b.month} ${b.category}: budget ${pkr(b.amount)}, actual ${pkr(b.actual)} (${b.variancePct >= 0 ? "+" : ""}${b.variancePct}%)`) }], tool: "trend_forecast" }
      : { summary: "No output — no budgets set yet", detail: "Budgeting produced no output because no budgets exist for this client. Add a budget in FP&A, then re-run.", sections: [], status: "no_output", tool: "trend_forecast" },
    "Revenue Forecasting": { summary: `Next revenue ${pkr(f.forecast.revenueNext)}`, detail: `Forecast revenue ${pkr(f.forecast.revenueNext)} (empirical band ${pkr(f.forecast.revenueLow)}–${pkr(f.forecast.revenueHigh)}). Method: ${f.forecast.method}. ${f.forecast.bandNote}`, sections: [], tool: "trend_forecast" },
    "Cash Flow": { summary: `Bank ${pkr(f.bank)} · forecast profit ${pkr(f.forecast.nextProfit)}`, detail: `Bank balance ${pkr(f.bank)}; forecast profit next month ${pkr(f.forecast.nextProfit)} (revenue ${pkr(f.forecast.revenueNext)} − expenses ${pkr(f.forecast.expensesNext)}). Based on ${f.seriesMonths} month(s) of posted history — missing months are not invented.`, sections: [], tool: "trend_forecast" },
    "Expense Analysis": { summary: f.expenseCats.length ? `Top: ${f.expenseCats[0]?.name} ${pkr(f.expenseCats[0]?.value ?? 0)}` : "No posted expenses yet", detail: `Expense mix for ${f.expenseMonth || "the latest month"} from posted transactions.`, sections: f.expenseCats.length ? [{ title: `Expense mix — ${f.expenseMonth}`, lines: f.expenseCats.map(c => `${c.name}: ${pkr(c.value)}`) }] : [], status: f.expenseCats.length ? "completed" : "no_output", tool: "ratio_analysis" },
    "Profitability": { summary: `Net margin ${f.netMargin}% · profit ${pkr(f.profit)}`, detail: `Revenue ${pkr(f.revenue)}, expenses ${pkr(f.expenses)}, profit ${pkr(f.profit)}, net margin ${f.netMargin}%, current ratio ${f.currentRatio}×.`, sections: [], tool: "ratio_analysis" },
    "Financial Modeling": { summary: `Method: ${f.forecast.method}`, detail: `Forecast method chosen by holdout comparison over ${f.seriesMonths} month(s); trend fit R² ${f.forecast.r2}%. The band is empirical, not a validated prediction interval.`, sections: [], tool: "trend_forecast" },
    "Scenario Analysis": { summary: `Band ${pkr(f.forecast.revenueLow)}–${pkr(f.forecast.revenueHigh)}`, detail: "Use the scenario slider on this page to stress revenue ±30% against forecast expenses; the empirical band above comes from the deterministic forecast.", sections: [], tool: "trend_forecast" },
    "Management Reporting": { summary: `${f.seriesMonths} month(s) of posted history`, detail: `Management pack figures: revenue ${pkr(f.revenue)}, profit ${pkr(f.profit)} (${f.netMargin}% margin), bank ${pkr(f.bank)}, receivables ${pkr(f.ar)}, payables ${pkr(f.ap)}.`, sections: [], tool: "ratio_analysis" },
  };
  if (dept === "Compliance") {
    const overdue = f.deadlines.filter(d => d.status === "overdue");
    const upcoming = f.deadlines.filter(d => d.status === "upcoming");
    const filed = f.deadlines.filter(d => d.status === "filed");
    const next = upcoming[0];
    return {
      "Corporate Documentation": { summary: `${f.deadlines.length} obligation(s) with checklists`, detail: "Each obligation carries its required-documents checklist and evidence reference.", sections: f.deadlines.length ? [{ title: "Obligations & checklists", lines: f.deadlines.slice(0, 10).map(d => `${d.title} (${d.authority}) due ${d.dueDate} — ${d.status}${d.checklist ? ` · checklist: ${d.checklist}` : ""}${d.evidenceRef ? ` · evidence: ${d.evidenceRef}` : ""}`) }] : [], status: f.deadlines.length ? "completed" : "no_output", tool: "deadline_monitor" },
      "Compliance Research": { summary: "Sandbox adapters — no live filing claimed", detail: "SECP/FBR connectors are labelled sandbox until authorized credentials connect. Deadlines are user-entered obligations; FinPilot does not invent official filing dates.", sections: [], tool: "deadline_monitor" },
      "Filing Preparation": { summary: `${upcoming.length} upcoming filing(s) to prepare`, detail: next ? `Next: ${next.title} (${next.authority}) due ${next.dueDate}${next.assignee ? `, assigned to ${next.assignee}` : ", unassigned"}.` : "No upcoming filings tracked.", sections: [], tool: "deadline_monitor" },
      "Regulatory Monitoring": { summary: `${overdue.length} overdue · ${upcoming.length} upcoming`, detail: `Monitoring ${f.deadlines.length} obligation(s): ${overdue.length} overdue (escalate), ${upcoming.length} upcoming, ${filed.length} filed. In-app notifications only — no email provider is claimed.`, sections: [], status: overdue.length ? "attention" : "completed", tool: "deadline_monitor" },
      "Deadline Management": { summary: next ? `Next: ${next.title} due ${next.dueDate}` : "No upcoming deadlines", detail: next ? `Next obligation: ${next.title} (${next.authority}) due ${next.dueDate}${next.assignee ? `, owner ${next.assignee}` : ", unassigned — assign an owner"}.` : "Add deadlines below and the agent will watch them.", sections: [], tool: "deadline_monitor" },
      "Compliance Verification": { summary: `${filed.length}/${f.deadlines.length} obligation(s) filed`, detail: `Verification is evidence-based: an obligation counts as filed only when marked filed with its evidence reference. ${filed.length} filed of ${f.deadlines.length} tracked.`, sections: [], tool: "deadline_monitor" },
    };
  }
  // Forensic
  const forensic = findings.filter(x => x.dept === "Forensic");
  const open = forensic.filter(x => x.status === "open");
  return {
    "Fraud Detection": { summary: `${forensic.length} flag(s), ${open.length} open — not proof`, detail: "Duplicate payments, round-amount manual expenses and statistical anomalies are investigation flags with confidence scores. A flag is never presented as proven fraud.", sections: [{ title: "Forensic findings", lines: findingLines(forensic) }], status: open.length ? "attention" : "completed", tool: "duplicate_detection" },
    "Transaction Intelligence": { summary: `${f.anomalies.length} anomaly-scored transaction(s)`, detail: "Transparent median/MAD baseline scoring (no trained model is claimed — no labeled dataset exists).", sections: f.anomalies.length ? [{ title: "Top anomaly scores", lines: f.anomalies.slice(0, 8).map(a => `Txn #${a.txnId} score ${a.score}/100 — ${a.reasons.join("; ")}`) }] : [], tool: "duplicate_detection" },
    "Graph Analysis": { summary: `Vendor network: ${f.vendor.vendorCount} vendor(s)`, detail: `Relationship view is limited to vendor concentration today (no graph database is claimed): top vendor ${f.vendor.topVendor || "n/a"} is ${f.vendor.topSharePct}% of spend across ${f.vendor.vendorCount} vendors.`, sections: [], tool: "duplicate_detection" },
    "Vendor Analysis": { summary: `${f.vendor.topVendor || "—"} = ${f.vendor.topSharePct}% of spend`, detail: `Vendor concentration across ${f.vendor.vendorCount} vendors. Single-vendor dependence above ~40% is flagged as a control and continuity risk indicator.`, sections: [], status: f.vendor.topSharePct >= 40 && f.vendor.vendorCount >= 3 ? "attention" : "completed", tool: "duplicate_detection" },
    "Anomaly Detection": { summary: `${f.anomalies.length} transaction(s) ≥35/100`, detail: "Robust statistical baseline (median/MAD) over posted transactions. Scores rank investigation priority; they do not prove error or fraud.", sections: f.anomalies.length ? [{ title: "Anomalies", lines: f.anomalies.slice(0, 8).map(a => `Txn #${a.txnId} score ${a.score}/100 — ${a.reasons.join("; ")}`) }] : [], tool: "duplicate_detection" },
    "Investigation": { summary: `${open.length} open case(s) to investigate`, detail: "Each open finding links to source transactions and evidence so a human can vouch it against supplier statements and documents.", sections: [{ title: "Open investigations", lines: findingLines(open) }], status: open.length ? "attention" : "completed", tool: "duplicate_detection" },
    "Forensic Reporting": { summary: `${forensic.length} finding(s) documented`, detail: `Forensic report data: ${forensic.length} finding(s), ${open.length} open. Download the Audit Working Paper PDF from Reports for the evidence-linked document.`, sections: [{ title: "Findings", lines: findingLines(forensic) }], tool: "duplicate_detection" },
  };
}

export function assembleAgentOutputs(
  workflows: WorkflowInput[], findings: FindingInput[], facts: OutputFacts,
): Record<string, DeptOutput> {
  const out: Record<string, DeptOutput> = {};
  for (const dept of Object.keys(DEPT_ROLES)) {
    const wf = latestDeptWorkflow(workflows, dept);
    const drafts = dept === "Audit" ? auditRoleDrafts(facts, findings) : otherRoleDrafts(dept, facts, findings);
    const steps = wf ? wf.steps.filter(s => s.dept === dept) : [];
    const roles: RoleOutput[] = (DEPT_ROLES[dept] ?? []).map(role => {
      if (!wf) return {
        role, status: "not_run" as RoleStatus,
        summary: "Not run yet — click Run workflow",
        detail: `The ${role} role has not run for ${facts.clientName} yet. Click “Run workflow” above and its output will appear here.`,
        sections: [], workflowId: null, ranAt: null, tool: drafts[role]?.tool ?? "",
      };
      const draft = drafts[role] ?? { summary: "Completed", detail: "", sections: [] };
      const step = steps.find(s => stepRoles(s).includes(role));
      let status: RoleStatus = draft.status ?? "completed";
      // A historical step that once waited for approval must not keep the
      // department on "Requires approval" after the human decided: only a
      // currently-pending approval for this department counts.
      const deptApprovalKinds: Record<string, string[]> = {
        Accounting: ["journal_posting", "payment"], Tax: ["tax_filing"], Compliance: ["filing"],
      };
      const hasPendingApproval = facts.pendingApprovals.some(a => (deptApprovalKinds[dept] ?? []).includes(a.kind));
      if (step?.status === "awaiting_approval" && status === "completed" && hasPendingApproval) status = "awaiting_approval";
      if (step?.status === "attention" && status === "completed") status = "attention";
      return {
        role, status, summary: draft.summary,
        detail: step ? `${draft.detail}\n\nLatest run step — ${step.action}: ${step.result}` : draft.detail,
        sections: draft.sections, workflowId: wf.id, ranAt: wf.createdAt,
        tool: draft.tool ?? step?.tool ?? "",
      };
    });
    const status: RoleStatus = !wf ? "not_run"
      : roles.some(r => r.status === "awaiting_approval") ? "awaiting_approval"
      : roles.some(r => r.status === "attention") ? "attention" : "completed";
    const headline = !wf
      ? `The ${dept} department agent has not run for ${facts.clientName} yet.`
      : `${dept} last ran ${new Date(wf.createdAt).toLocaleString("en-PK")} — ${wf.summary}`;
    const sections: OutputSection[] = !wf ? [] : dept === "Audit"
      ? [
          { title: "Risk assessment", lines: [`Overall risk: ${riskAssessment(facts, findings).level}.`, ...riskAssessment(facts, findings).reasons] },
          { title: "Sampling & evidence", lines: [
            `${facts.audit.sampleIds.length}/${facts.audit.population} posted transactions sampled (materiality ${pkr(facts.audit.materiality)}); ${facts.audit.sampleNoDocIds.length} sampled item(s) missing documents.`,
            `Sample IDs: ${facts.audit.sampleIds.slice(0, 30).map(id => `#${id}`).join(", ") || "none"}.`] },
          { title: "Testing exceptions", lines: findingLines(findings.filter(x => x.dept === "Audit")) },
          { title: "Audit documentation", lines: ["Structured working paper is under the Audit Documentation role below — view it there or download the PDF."] },
        ]
      : [{ title: `${dept} output`, lines: roles.filter(r => r.status !== "not_run").map(r => `${r.role}: ${r.summary}`) }];
    out[dept] = {
      dept, status,
      latestWorkflow: wf ? { id: wf.id, instruction: wf.instruction, status: wf.status, summary: wf.summary, createdAt: wf.createdAt } : null,
      headline, sections, roles,
    };
  }
  return out;
}

/* Structured audit working paper text for the PDF report — same content the
   Audit Documentation role shows on screen. */
export function buildAuditWorkingPaperText(
  facts: OutputFacts, findings: FindingInput[], deptOutput: DeptOutput | undefined,
): string {
  const doc = deptOutput?.roles.find(r => r.role === "Audit Documentation");
  const head = deptOutput?.latestWorkflow
    ? `AUDIT WORKING PAPER — ${facts.clientName}\nLatest Audit workflow #${deptOutput.latestWorkflow.id} · ${deptOutput.latestWorkflow.createdAt.slice(0, 10)} · status ${deptOutput.latestWorkflow.status}\n${deptOutput.latestWorkflow.summary}\n`
    : `AUDIT WORKING PAPER — ${facts.clientName}\nThe Audit workflow has not run for this client yet — figures below reflect current stored records only. Run the Audit workflow to generate the full working paper.\n`;
  const body = doc && doc.sections.length
    ? doc.sections.map(s => `\n${s.title.toUpperCase()}\n${s.lines.join("\n")}`).join("\n")
    : `\nEXCEPTIONS & FINDINGS\n${findingLines(findings).join("\n")}`;
  return head + body +
    "\n\nRule-based anomalies are investigation flags, not proof of fraud and not trained-ML output. Statutory audit opinion and signature remain with licensed auditors.";
}
