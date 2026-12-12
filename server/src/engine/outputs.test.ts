import { describe, expect, test } from "bun:test";
import {
  assembleAgentOutputs, auditSampleFacts, buildAuditWorkingPaperText,
  latestDeptWorkflow, stepRoles, type OutputFacts, type WorkflowInput,
} from "./outputs";

function facts(over: Partial<OutputFacts> = {}): OutputFacts {
  const posted = [
    { id: 1, amount: 5000000, hasDoc: 1 }, { id: 2, amount: -2000000, hasDoc: 1 },
    { id: 3, amount: -900000, hasDoc: 0 }, { id: 4, amount: 300000, hasDoc: 1 },
    { id: 5, amount: -120000, hasDoc: 1 }, { id: 6, amount: -80000, hasDoc: 0 },
  ];
  return {
    clientName: "ABC Traders (Sample)", isSample: true,
    txnCount: 8, postedCount: 6, pendingCount: 2,
    journalCount: 10, draftJournalCount: 2, postedJournalCount: 8,
    tbDebit: 10000000, tbCredit: 10000000,
    revenue: 5300000, expenses: 3100000, profit: 2200000, netMargin: 41.5,
    currentRatio: 2.1, bank: 1500000, ar: 400000, ap: 250000,
    agingArTotal: 400000, agingApTotal: 250000, openReceivables: 2, openPayables: 1,
    bankTotal: 10, bankMatched: 9, bankUnmatched: 1,
    docsTotal: 5, docsReview: 1,
    pendingApprovals: [{ kind: "journal_posting", title: "Post 2 journals", amount: 300000 }],
    tax: {
      outputTax: 900000, inputTax: 540000, salesTaxNet: 360000, corpTax: 638000,
      wht: 40000, totalPayable: 1038000, rulesVersion: "rules-v1 (unverified)",
      disclaimer: "Estimate from unverified configured rules — not a verified filing calculation.",
      breakdown: [{ label: "Sales tax net", formula: "Output − input", amount: 360000 }],
    },
    rules: { salesTaxRate: 18, corporateRate: 29, whtServicesRate: 8, whtGoodsRate: 5 },
    forecast: {
      revenueNext: 5600000, revenueLow: 4800000, revenueHigh: 6400000,
      expensesNext: 3200000, nextProfit: 2400000, method: "linear trend",
      bandNote: "Empirical residual band.", r2: 82,
    },
    budgets: [{ month: "2026-11", category: "Rent", amount: 200000, actual: 210000, variancePct: 5 }],
    expenseCats: [{ name: "Rent", value: 210000 }], expenseMonth: "2026-11", seriesMonths: 6,
    deadlines: [{ title: "Sales tax return", authority: "FBR", dueDate: "2026-12-18", status: "upcoming", assignee: "Ali", checklist: "sales register", evidenceRef: "" }],
    anomalies: [{ txnId: 3, score: 55, reasons: ["no supporting document"] }],
    vendor: { topVendor: "XYZ Suppliers", topSharePct: 45, vendorCount: 4 },
    audit: auditSampleFacts(posted, 5300000, [2000000, 900000, 120000, 80000]),
    missingDocMaterial: [{ id: 3, description: "Stock purchase", date: "2026-11-05", amount: -900000, counterparty: "XYZ Suppliers" }],
    periods: [{ label: "2026-10", status: "closed" }],
    ...over,
  };
}

const auditWorkflow: WorkflowInput = {
  id: 7, instruction: "Run audit planning, risk assessment, sampling and evidence verification",
  status: "completed", summary: "4 agent steps: 0 journals drafted, 0 bank matches, 2 new findings.",
  createdAt: "2026-12-12T08:50:00.000Z",
  steps: [
    { agent: "FinPilot Orchestrator", dept: "Core", tool: "plan_instruction", action: "Interpret instruction & build execution plan", result: "Departments engaged: audit.", status: "done", ms: 1 },
    // Legacy step shape: no explicit role field — role is in the action text.
    { agent: "Audit Department Agent", dept: "Audit", tool: "risk_sampling", action: "Audit planning, materiality & sampling (Risk Assessment role)", result: "Materiality PKR 53,000. Sample checked.", status: "done", ms: 5 },
    { agent: "Forensic Department Agent", dept: "Forensic", tool: "duplicate_detection", action: "Duplicate detection (Anomaly Detection role)", result: "2 new findings.", status: "attention", ms: 3 },
    { agent: "Audit Department Agent", dept: "Audit", tool: "working_papers", action: "Working papers & evidence links (Audit Documentation role)", result: "Working paper prepared.", status: "done", ms: 2 },
  ],
};

const findings = [
  { id: 1, dept: "Audit", severity: "medium", title: "Missing supporting document — Stock purchase", detail: "Material transaction has no supporting document.", evidence: "2026-11-05 · PKR 900,000 · XYZ Suppliers", confidence: 95, status: "open" },
  { id: 2, dept: "Forensic", severity: "high", title: "Possible duplicate payment — XYZ Suppliers", detail: "Flag only.", evidence: "two payments", confidence: 88, status: "open" },
];

describe("agent output assembly", () => {
  test("legacy steps map to specialist roles from action text", () => {
    expect(stepRoles(auditWorkflow.steps[1]!)).toEqual(["Risk Assessment"]);
    expect(stepRoles({ ...auditWorkflow.steps[1]!, action: "AP/AR aging review (AP/AR roles)" }))
      .toEqual(["Accounts Payable", "Accounts Receivable"]);
    expect(stepRoles({ ...auditWorkflow.steps[1]!, role: "Audit Testing" })).toEqual(["Audit Testing"]);
  });

  test("completed audit workflow: roles show output, never Idle/not_run", () => {
    const out = assembleAgentOutputs([auditWorkflow], findings, facts());
    const audit = out.Audit!;
    expect(audit.latestWorkflow?.id).toBe(7);
    expect(audit.roles).toHaveLength(9);
    for (const r of audit.roles) {
      expect(r.status).not.toBe("not_run");
      expect(r.summary.length).toBeGreaterThan(0);
      expect(r.ranAt).toBe(auditWorkflow.createdAt);
    }
    const risk = audit.roles.find(r => r.role === "Risk Assessment")!;
    expect(risk.summary).toContain("Overall risk");
    expect(risk.detail).toContain("Materiality PKR 53,000"); // real stored step result
    expect(risk.sections[0]?.lines.join(" ")).toContain("lack supporting documents");
    const sampling = audit.roles.find(r => r.role === "Transaction Sampling")!;
    expect(sampling.summary).toContain("sampled");
    expect(sampling.sections[0]?.lines.join(" ")).toContain("Sample transaction IDs:");
    const doc = audit.roles.find(r => r.role === "Audit Documentation")!;
    expect(doc.sections.map(s => s.title)).toContain("3 · Risk assessment");
    expect(doc.sections.map(s => s.title)).toContain("6 · Exceptions & findings");
    // Department panel sections cover risk, sampling, exceptions, documentation.
    expect(audit.sections.map(s => s.title)).toEqual(
      ["Risk assessment", "Sampling & evidence", "Testing exceptions", "Audit documentation"]);
  });

  test("department that never ran shows honest not-run empty state", () => {
    const out = assembleAgentOutputs([auditWorkflow], findings, facts());
    const tax = out.Tax!;
    expect(tax.status).toBe("not_run");
    expect(tax.latestWorkflow).toBeNull();
    for (const r of tax.roles) {
      expect(r.status).toBe("not_run");
      expect(r.summary).toContain("Not run yet");
      expect(r.detail).toContain("Run workflow");
    }
  });

  test("latest workflow is per-department, not simply the newest overall", () => {
    const taxWorkflow: WorkflowInput = {
      id: 9, instruction: "Calculate tax", status: "awaiting_approval",
      summary: "Tax pack prepared.", createdAt: "2026-12-12T09:00:00.000Z",
      steps: [{ agent: "Tax Department Agent", dept: "Tax", tool: "tax_estimate_engine", action: "Deterministic tax estimate (Tax Calculation role)", result: "Total PKR 1,038,000.", status: "done", ms: 2 }],
    };
    expect(latestDeptWorkflow([taxWorkflow, auditWorkflow], "Audit")?.id).toBe(7);
    const out = assembleAgentOutputs([taxWorkflow, auditWorkflow], findings, facts());
    expect(out.Audit!.latestWorkflow?.id).toBe(7); // still completed after later Tax run
    expect(out.Tax!.roles.find(r => r.role === "Tax Calculation")!.summary).toContain("1,038,000");
    expect(out.Tax!.roles.find(r => r.role === "Sales Tax")!.sections[0]?.lines.join(" ")).toContain("Sales tax net");
  });

  test("no posted transactions: sampling/risk/testing say no output with reason", () => {
    const empty = facts({
      postedCount: 0, txnCount: 0, missingDocMaterial: [], anomalies: [],
      audit: auditSampleFacts([], 0, []),
    });
    const out = assembleAgentOutputs([auditWorkflow], [], empty);
    for (const role of ["Risk Assessment", "Transaction Sampling", "Audit Testing"]) {
      const r = out.Audit!.roles.find(x => x.role === role)!;
      expect(r.status).toBe("no_output");
      expect(r.summary).toContain("No output");
      expect(r.detail.toLowerCase()).toContain("no posted");
    }
  });

  test("risk level and reasons derive from findings/evidence, not invented", () => {
    const out = assembleAgentOutputs([auditWorkflow], findings, facts());
    const risk = out.Audit!.roles.find(r => r.role === "Risk Assessment")!;
    // High-severity open forensic finding present -> High, with named reasons.
    expect(risk.summary).toContain("Overall risk High");
    const reasons = risk.sections[0]?.lines.join(" ") ?? "";
    expect(reasons).toContain("high-severity");
    expect(reasons).toContain("Vendor concentration");
    expect(reasons).toContain("not proof of fraud");
  });

  test("all six departments assemble role outputs from a full close", () => {
    const depts = ["Accounting", "Tax", "Audit", "FP&A", "Compliance", "Forensic"];
    const full: WorkflowInput = {
      id: 11, instruction: "Complete monthly close", status: "awaiting_approval",
      summary: "14 agent steps.", createdAt: "2026-12-12T10:00:00.000Z",
      steps: depts.map(dept => ({
        agent: `${dept} Department Agent`, dept, tool: "tool",
        action: "Run department tools", result: "Done.", status: "done", ms: 1,
      })),
    };
    const out = assembleAgentOutputs([full], findings, facts());
    for (const dept of depts) {
      expect(out[dept]!.latestWorkflow?.id).toBe(11);
      expect(out[dept]!.roles.every(r => r.status !== "not_run")).toBe(true);
      expect(out[dept]!.sections.length).toBeGreaterThan(0);
    }
    expect(out.Accounting!.roles.find(r => r.role === "Bank Reconciliation")!.summary).toContain("9/10");
    expect(out["FP&A"]!.roles.find(r => r.role === "Cash Flow")!.summary).toContain("Bank");
    expect(out.Compliance!.roles.find(r => r.role === "Deadline Management")!.summary).toContain("Sales tax return");
    expect(out.Forensic!.roles.find(r => r.role === "Anomaly Detection")!.summary).toContain("≥35/100");
  });

  test("working paper text is structured with honest disclaimers", () => {
    const f = facts();
    const out = assembleAgentOutputs([auditWorkflow], findings, f);
    const text = buildAuditWorkingPaperText(f, findings, out.Audit);
    expect(text).toContain("AUDIT WORKING PAPER");
    expect(text).toContain("MATERIALITY & SAMPLING");
    expect(text).toContain("RISK ASSESSMENT");
    expect(text).toContain("Missing supporting document");
    expect(text).toContain("not proof of fraud");
    expect(text).toContain("licensed auditors");
    // Not-run client: says so plainly instead of fabricating a paper.
    const notRun = buildAuditWorkingPaperText(f, [], assembleAgentOutputs([], [], f).Audit);
    expect(notRun).toContain("has not run");
  });

  test("historical awaiting-approval step does not stick after decision", () => {
    const wf: WorkflowInput = {
      id: 12, instruction: "Complete accounting", status: "completed",
      summary: "Journals drafted.", createdAt: "2026-12-12T11:00:00.000Z",
      steps: [{ agent: "Accounting Department Agent", dept: "Accounting", tool: "draft_journals",
        action: "Generate double-entry journals (Journal Entry role)", result: "Held for approval.",
        status: "awaiting_approval", ms: 2 }],
    };
    // Approval already decided -> department must not claim Requires approval.
    const decided = assembleAgentOutputs([wf], [], facts({ pendingApprovals: [] }));
    expect(decided.Accounting!.status).not.toBe("awaiting_approval");
    expect(decided.Accounting!.roles.find(r => r.role === "Journal Entry")!.status).toBe("completed");
    expect(decided.Accounting!.roles.find(r => r.role === "Accounting Review")!.summary)
      .toContain("No accounting approvals waiting");
    // A currently pending journal approval does show Requires approval.
    const pending = assembleAgentOutputs([wf], [], facts());
    expect(pending.Accounting!.status).toBe("awaiting_approval");
  });

  test("sampling helper is deterministic and materiality-based", () => {
    const posted = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, amount: (i + 1) * 10000, hasDoc: i % 5 === 0 ? 0 : 1 }));
    const a = auditSampleFacts(posted, 10000000, [100000, 200000]);
    const b = auditSampleFacts(posted, 10000000, [100000, 200000]);
    expect(a).toEqual(b);
    expect(a.materiality).toBe(100000); // 1% of 10,000,000
    expect(a.materialCount).toBe(31); // amounts >= 100,000
    expect(a.sampleIds.length).toBe(a.materialCount + a.seededCount);
  });
});
