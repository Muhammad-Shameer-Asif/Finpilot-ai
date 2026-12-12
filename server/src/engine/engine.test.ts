import { describe, expect, test } from "bun:test";
import {
COA, journalLinesFor, validateJournal, balancesFromLines, currentRatio, dsoDays, agingBuckets, forecast, allocatePayment,
} from "./accounting";
import { calculateTaxEstimate, salaryTax, DEFAULT_RULES } from "./tax";
import { parseCsv, toCsv, escapeCsvCell, sniffMime } from "./csv";
import { actorFromCtx, requireApprover } from "./security";
import type { Ctx } from "@hatch/space-sdk";

const codes = new Set(Object.keys(COA));

describe("accounting engine corrections", () => {
  test("current ratio uses current assets/liabilities only (excludes PPE)", () => {
    const tb = balancesFromLines([
      { accountCode: "1010", accountName: "Bank", debit: 1000, credit: 0 },
      { accountCode: "1500", accountName: "PPE", debit: 9000, credit: 0 },
      { accountCode: "2010", accountName: "AP", debit: 0, credit: 500 },
      { accountCode: "3010", accountName: "Capital", debit: 0, credit: 9500 },
    ], COA);
    // Old formula: total assets 10000 / liabilities 500 = 20. Correct: 1000/500 = 2.
    expect(currentRatio(tb)).toBe(2);
  });

  test("DSO uses trailing credit sales, not all-time revenue x 180", () => {
    // AR 300k, credit sales 600k in 30 days -> 15 days.
    expect(dsoDays(300000, 600000, 30)).toBe(15);
    expect(dsoDays(300000, 0, 30)).toBe(0);
  });

  test("manual expense settles through Cash (1000), not Bank (1010)", () => {
    const lines = journalLinesFor(
      { kind: "expense", category: "Office", accountCode: "5070", amount: -118000, source: "manual" }, 18);
    expect(lines.some(l => l.code === "1000" && l.credit === 118000)).toBe(true);
    expect(lines.some(l => l.code === "1010")).toBe(false);
    expect(validateJournal(lines, codes).ok).toBe(true);
  });

  test("exempt tax class never splits sales tax", () => {
    const lines = journalLinesFor(
      { kind: "income", category: "Sales", accountCode: "4010", amount: 118000, source: "invoice", taxClass: "exempt" }, 18);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toEqual({ code: "4010", debit: 0, credit: 118000 });
  });

  test("journal validation rejects unbalanced, both-sided, unknown and zero journals", () => {
    expect(validateJournal([{ code: "1010", debit: 100, credit: 0 }, { code: "4010", debit: 0, credit: 90 }], codes).ok).toBe(false);
    expect(validateJournal([{ code: "1010", debit: 100, credit: 100 }, { code: "4010", debit: 0, credit: 0 }], codes).ok).toBe(false);
    expect(validateJournal([{ code: "9999", debit: 100, credit: 0 }, { code: "4010", debit: 0, credit: 100 }], codes).ok).toBe(false);
    expect(validateJournal([{ code: "1010", debit: 0, credit: 0 }, { code: "4010", debit: 0, credit: 0 }], codes).ok).toBe(false);
  });

  test("aging buckets by due date", () => {
    const b = agingBuckets([
      { date: "2026-11-01", dueDate: "2026-12-01", amount: 100 },
      { date: "2026-09-20", dueDate: "2026-10-20", amount: 200 },
      { date: "2026-06-01", dueDate: "2026-07-01", amount: 400 },
    ], "2026-12-12");
    expect(b.current).toBe(0);
    expect(b.d1_30).toBe(100);
    expect(b.d31_60).toBe(200);
    expect(b.over90).toBe(400);
    expect(b.total).toBe(700);
  });
});

describe("tax engine (unverified estimate, explainable)", () => {
  test("salary tax 1.8M matches pre-existing slab math", () => {
    expect(salaryTax(1800000).tax).toBe(72000);
  });
  test("breakdown carries formulas, exempt exclusion, WHT category, credits", () => {
    const r = calculateTaxEstimate({
      annualSalary: 1800000, companyProfit: 5000000, taxableSales: 10000000, taxablePurchases: 6000000,
      exemptSales: 2000000, whtCategory: "services", whtBase: 1000000, credits: 50000,
      entityType: "Private Limited (SECP)", registrationStatus: "registered",
    }, DEFAULT_RULES);
    expect(r.salesTaxNet).toBe(720000);
    expect(r.wht).toBe(80000);
    expect(r.isEstimate).toBe(true);
    expect(r.breakdown.length).toBeGreaterThanOrEqual(5);
    expect(r.breakdown.every(b => b.formula.length > 0)).toBe(true);
    expect(r.disclaimer).toContain("not a verified filing");
  });
  test("unregistered entity charges/claims no sales tax in estimate", () => {
    const r = calculateTaxEstimate({
      annualSalary: 0, companyProfit: 0, taxableSales: 1000000, taxablePurchases: 500000,
      registrationStatus: "unregistered",
    }, DEFAULT_RULES);
    expect(r.outputTax).toBe(0);
    expect(r.inputTax).toBe(0);
  });
});

describe("csv safety", () => {
  test("parses quoted cells with commas and escaped quotes", () => {
    const rows = parseCsv('2026-11-30,"Supplier, ""special"" purchase",ABC,-250000\n');
    expect(rows[0]).toEqual(["2026-11-30", 'Supplier, "special" purchase', "ABC", "-250000"]);
  });
  test("export escapes quotes and neutralizes formula injection", () => {
    expect(escapeCsvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(escapeCsvCell("+2+2")).toBe("'+2+2");
    expect(escapeCsvCell("plain")).toBe("plain");
    expect(escapeCsvCell(-231000)).toBe("-231000");
    expect(toCsv([["a", 'b,"c"']])).toBe('a,"b,""c"""\n');
  });
  test("mime sniffing by signature", () => {
    expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png");
    expect(sniffMime(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBe("application/pdf");
    expect(sniffMime(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull();
  });
});

describe("security context", () => {
  const fakeCtx = (viewer: unknown) => ({ viewer } as unknown as Ctx);
  test("peer view role cannot approve; owner can", () => {
    const peer = actorFromCtx(fakeCtx({ source: "peer", authenticated: true, spaceSlug: "finpilot", museId: "m1", role: "view", isOwner: false }));
    expect(() => requireApprover(peer)).toThrow();
    const owner = actorFromCtx(fakeCtx({ source: "local", authenticated: true, spaceSlug: "finpilot", userId: "u1", ownerUserId: "u1", isOwner: true }));
    expect(owner.actorId).toBe("user:u1");
    expect(() => requireApprover(owner)).not.toThrow();
  });
  test("share viewer is not an approver", () => {
    const share = actorFromCtx(fakeCtx({ source: "cloudflare", authenticated: true, shareId: "s1", spaceSlug: "finpilot", isOwner: false, tokenExpiresAt: 0, tokenId: "t1" }));
    expect(() => requireApprover(share)).toThrow();
  });
});

import { periodGuard, scoreBankCandidates, isAmbiguous, settlementCode, isPnlActivity, paymentSettlementLines, postedTransactionsForBankMatch, requiresInvoiceAllocation, transactionTypeMatchesKind } from "./accounting";
import { requireCanMutate, PERMISSIONS } from "./security";
import { anomalyScores, classifyWithHistory, vendorConcentration } from "./ml";
import { extractTextFromContentStream, extractPdfText } from "./pdf";
import { connectorHealth, CONNECTOR_REGISTRY } from "./integrations";

describe("phase 1 critical fixes", () => {
  test("closed period blocks posting at approval-time revalidation", () => {
    const periods = [{ label: "2026-11", status: "closed" }, { label: "2026-12", status: "open" }];
    // Draft created while open, period then closed -> guard must refuse.
    expect(periodGuard("2026-11-15", periods).ok).toBe(false);
    expect(periodGuard("2026-12-01", periods).ok).toBe(true);
    expect(periodGuard("2026-10-01", periods).ok).toBe(true);
  });
  test("missing user identity becomes restricted internal agent, never an approver", () => {
    const anon = actorFromCtx({ viewer: undefined } as unknown as Ctx);
    expect(anon.role).toBe("agent");
    expect(anon.isOwner).toBe(false);
    expect(() => requireApprover(anon)).toThrow(); // no human approval authority
    const unauth = actorFromCtx({ viewer: { source: "local", authenticated: false } } as unknown as Ctx);
    expect(unauth.role).toBe("unauthenticated");
    expect(() => requireCanMutate(unauth)).toThrow();
    expect(() => requireApprover(unauth)).toThrow();
  });
  test("agent and use/share/view roles can never approve", () => {
    for (const role of ["agent", "use", "share", "view"] as const) {
      expect(PERMISSIONS[role].approve).toBe(false);
      expect(() => requireApprover({ actorId: "x", label: "x", isOwner: false, role, workspaceId: "default" })).toThrow();
    }
    expect(PERMISSIONS.owner.approve).toBe(true);
    expect(PERMISSIONS.edit.approve).toBe(true);
    expect(PERMISSIONS.view.mutate).toBe(false);
    expect(PERMISSIONS.share.mutate).toBe(false);
  });
});

describe("accounting classifications & AP/AR", () => {
  test("explicit txn types settle to the right accounts", () => {
    expect(settlementCode({ kind: "income", source: "csv", txnType: "cash_sale" })).toBe("1000");
    expect(settlementCode({ kind: "income", source: "csv", txnType: "credit_sale" })).toBe("1100");
    expect(settlementCode({ kind: "expense", source: "csv", txnType: "credit_purchase" })).toBe("2010");
    expect(settlementCode({ kind: "expense", source: "csv", txnType: "bank_expense" })).toBe("1010");
    const pay = journalLinesFor({ kind: "expense", category: "COGS", accountCode: "5010", amount: -100000, source: "bank", txnType: "supplier_payment" }, 18);
    expect(pay).toEqual([{ code: "2010", debit: 100000, credit: 0 }, { code: "1010", debit: 0, credit: 100000 }]);
    const receipt = journalLinesFor({ kind: "income", category: "Sales", accountCode: "4010", amount: 100000, source: "bank", txnType: "customer_receipt" }, 18);
    expect(receipt[1]).toEqual({ code: "1100", debit: 0, credit: 100000 });
  });
  test("input tax requires document evidence, not category alone; services are output-taxable", () => {
    const noDoc = journalLinesFor({ kind: "expense", category: "Office", accountCode: "5070", amount: -118000, source: "bank", hasDoc: 0 }, 18);
    expect(noDoc.some(l => l.code === "1300")).toBe(false);
    const withDoc = journalLinesFor({ kind: "expense", category: "Office", accountCode: "5070", amount: -118000, source: "invoice", hasDoc: 1 }, 18);
    expect(withDoc.some(l => l.code === "1300" && l.debit === 18000)).toBe(true);
    const svc = journalLinesFor({ kind: "income", category: "Services", accountCode: "4020", amount: 118000, source: "invoice" }, 18);
    expect(svc.some(l => l.code === "2100" && l.credit === 18000)).toBe(true);
  });
  test("partial + multiple allocations, over-allocation refused", () => {
    const a = allocatePayment(100000, 0, 40000);
    expect(a.ok && a.status).toBe("partial");
    const b = allocatePayment(100000, 40000, 60000);
    expect(b.ok && b.status).toBe("paid");
    expect(allocatePayment(100000, 90000, 20000).ok).toBe(false);
    expect(allocatePayment(100000, 100000, 1).ok).toBe(false);
  });
  test("bank matching: confidence, direction, ambiguity not auto-matched", () => {
    const line = { date: "2026-11-10", amount: -50000, description: "Bank: payment INV-9" };
    const cands = scoreBankCandidates(line, [
      { id: 1, date: "2026-11-10", amount: -50000, counterparty: "ABC", ref: "INV-9" },
      { id: 2, date: "2026-11-10", amount: -50000, counterparty: "XYZ", ref: "—" },
      { id: 3, date: "2026-11-10", amount: 50000, counterparty: "ABC", ref: "INV-9" },
    ]);
    expect(cands[0]?.txnId).toBe(1);
    expect(cands[0]?.confidence).toBe(100);
    expect(cands.some(c => c.txnId === 3)).toBe(false); // wrong direction excluded
    const amb = scoreBankCandidates({ date: "2026-11-10", amount: -50000, description: "payment" }, [
      { id: 1, date: "2026-11-10", amount: -50000, counterparty: "A", ref: "—" },
      { id: 2, date: "2026-11-10", amount: -50000, counterparty: "B", ref: "—" },
    ]);
    expect(isAmbiguous(amb)).toBe(true);
  });
});

describe("tax corrections", () => {
  test("unknown registration is NOT treated as registered", () => {
    const r = calculateTaxEstimate({ annualSalary: 0, companyProfit: 0, taxableSales: 1000000, taxablePurchases: 500000, registrationStatus: "unknown" }, DEFAULT_RULES);
    expect(r.outputTax).toBe(0);
    expect(r.inputTax).toBe(0);
    expect(r.registrationAssumed).toBe(false);
    expect(r.breakdown.some(b => b.formula.includes("UNKNOWN"))).toBe(true);
  });
  test("salary (personal) and company liabilities are separate", () => {
    const r = calculateTaxEstimate({ annualSalary: 1800000, companyProfit: 1000000, taxableSales: 0, taxablePurchases: 0, registrationStatus: "registered" }, DEFAULT_RULES);
    expect(r.personalTaxPayable).toBe(72000);
    expect(r.companyTaxPayable).toBe(290000);
    expect(r.totalPayable).toBe(290000); // company only, salary not silently merged or dropped
  });
  test("invalid/negative salary handled by slabs without crash", () => {
    expect(salaryTax(0).tax).toBe(0);
    expect(salaryTax(600000).tax).toBe(0);
    expect(salaryTax(1200000).tax).toBe(6000);
  });
});

describe("ml baseline (illustrative labeled fixtures, no accuracy claim)", () => {
  test("robust anomaly scorer flags extreme outlier, not normal rows", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: i + 1, date: "2026-11-10", amount: -(48000 + i * 500), category: "Office", counterparty: "Stationery", hasDoc: 1,
    }));
    rows.push({ id: 99, date: "2026-11-15", amount: -2000000, category: "Office", counterparty: "Unknown Co", hasDoc: 0 });
    const scores = anomalyScores(rows);
    expect(scores[0]?.txnId).toBe(99);
    expect(scores.every(s => s.txnId === 99)).toBe(true);
  });
  test("classification from counterparty history", () => {
    const hist = [
      { counterparty: "LESCO", category: "Utilities", accountCode: "5040" },
      { counterparty: "LESCO", category: "Utilities", accountCode: "5040" },
      { counterparty: "LESCO", category: "Office", accountCode: "5070" },
    ];
    expect(classifyWithHistory("LESCO", hist)?.category).toBe("Utilities");
    expect(classifyWithHistory("New Vendor", hist)).toBeNull();
  });
  test("vendor concentration", () => {
    const c = vendorConcentration([
      { counterparty: "A", amount: -800 }, { counterparty: "B", amount: -200 },
    ]);
    expect(c.topVendor).toBe("A");
    expect(c.topSharePct).toBe(80);
  });
  test("forecast compares methods and labels band honestly", () => {
    const f = forecast([100, 110, 105, 120, 130, 125]);
    expect(f.method).toContain("holdout");
    expect(f.bandNote).toContain("not a statistically validated");
    expect(f.next).toBeGreaterThan(0);
  });
});

describe("document pdf extraction", () => {
  test("extracts Tj/TJ text from content streams", () => {
    const text = extractTextFromContentStream("BT (Punjab Distributors) Tj [(Invoice ) 10 (PO-902)] TJ (Total 588200) Tj ET");
    expect(text).toContain("Punjab Distributors");
    expect(text).toContain("Invoice PO-902");
    expect(text).toContain("Total 588200");
  });
  test("extracts uncompressed multi-page PDF text; scanned PDF yields empty", async () => {
    const pdf = "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Length 60 >> stream\nBT (Vendor ABC Total 125000) Tj ET\nendstream endobj\n%%EOF";
    const r = await extractPdfText(new TextEncoder().encode(pdf));
    expect(r.text).toContain("Vendor ABC Total 125000");
    const scanned = "%PDF-1.4\n1 0 obj << /Type /Page /Subtype /Image >> stream\n\x89PNGbinary\nendstream endobj";
    const r2 = await extractPdfText(new TextEncoder().encode(scanned));
    expect(r2.text.trim()).toBe("");
  });
});

describe("integrations honesty", () => {
  test("no connector fabricates a live connection", () => {
    for (const c of CONNECTOR_REGISTRY) {
      const h = connectorHealth(c.name);
      if (c.status !== "connected") expect(h.message).toContain("No live call was made");
    }
    expect(connectorHealth("FBR IRIS").status).toBe("sandbox");
    expect(connectorHealth("Nonexistent").status).toBe("not_configured");
  });
});
describe("AP/AR ledger integration and transaction controls", () => {
  test("customer invoices debit AR and credit revenue without inventing tax", () => {
    const lines = journalLinesFor({ kind: "income", category: "Sales", accountCode: "4010", amount: 125000, source: "invoice", taxClass: "unassessed", txnType: "credit_sale" }, 18);
    expect(lines).toEqual([{ code: "1100", debit: 125000, credit: 0 }, { code: "4010", debit: 0, credit: 125000 }]);
    expect(validateJournal(lines, codes).ok).toBe(true);
  });

  test("supplier invoices debit classified expense and credit AP", () => {
    const lines = journalLinesFor({ kind: "expense", category: "Rent", accountCode: "5030", amount: -80000, source: "invoice", taxClass: "unassessed", txnType: "credit_purchase" }, 18);
    expect(lines).toEqual([{ code: "5030", debit: 80000, credit: 0 }, { code: "2010", debit: 0, credit: 80000 }]);
    expect(validateJournal(lines, codes).ok).toBe(true);
  });

  test("customer receipts, supplier payments and transfers do not inflate P&L activity", () => {
    expect(isPnlActivity({ kind: "income", txnType: "customer_receipt" })).toBe(false);
    expect(isPnlActivity({ kind: "expense", txnType: "supplier_payment" })).toBe(false);
    expect(isPnlActivity({ kind: "income", txnType: "transfer" })).toBe(false);
    expect(isPnlActivity({ kind: "income", txnType: "credit_sale" })).toBe(true);
    expect(isPnlActivity({ kind: "expense", txnType: "bank_expense" })).toBe(true);
  });

  test("bank candidates exclude pending and draft transactions", () => {
    const candidates = postedTransactionsForBankMatch([
      { id: 1, status: "posted" }, { id: 2, status: "pending" }, { id: 3, status: "draft" },
    ]);
    expect(candidates.map(t => t.id)).toEqual([1]);
  });

  test("transaction type must agree with income/expense direction", () => {
    expect(transactionTypeMatchesKind("income", "credit_sale")).toBe(true);
    expect(transactionTypeMatchesKind("expense", "supplier_payment")).toBe(true);
    expect(transactionTypeMatchesKind("income", "supplier_payment")).toBe(false);
    expect(transactionTypeMatchesKind("expense", "customer_receipt")).toBe(false);
    expect(transactionTypeMatchesKind("expense", "transfer")).toBe(true);
  });

  test("settlement types require a specific invoice allocation", () => {
    expect(requiresInvoiceAllocation("customer_receipt")).toBe(true);
    expect(requiresInvoiceAllocation("supplier_payment")).toBe(true);
    expect(requiresInvoiceAllocation("bank_receipt")).toBe(false);
  });

  test("pending payment reservations are counted before another allocation", () => {
    expect(allocatePayment(100000, 70000, 30000)).toMatchObject({ ok: true, outstanding: 0, status: "paid" });
    expect(allocatePayment(100000, 70000, 30001).ok).toBe(false);
  });

  test("AR and AP payment settlements post to the correct balance-sheet accounts", () => {
    expect(paymentSettlementLines("receivable", "cash", 25000)).toEqual([
      { code: "1000", debit: 25000, credit: 0 }, { code: "1100", debit: 0, credit: 25000 },
    ]);
    expect(paymentSettlementLines("payable", "bank", 40000)).toEqual([
      { code: "2010", debit: 40000, credit: 0 }, { code: "1010", debit: 0, credit: 40000 },
    ]);
    expect(validateJournal(paymentSettlementLines("receivable", "cash", 25000), codes).ok).toBe(true);
    expect(validateJournal(paymentSettlementLines("payable", "cheque", 40000), codes).ok).toBe(true);
    expect(() => paymentSettlementLines("receivable", "other", 1000)).toThrow();
    expect(() => paymentSettlementLines("payable", "bank", 0)).toThrow();
  });
});

