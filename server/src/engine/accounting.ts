/* Accounting engine — pure, deterministic, integer PKR. No LLM, no DB.
   Formula corrections (see ENGINEERING.md):
   - Current ratio = current assets / current liabilities (was total assets / total liabilities, incl. PPE).
   - DSO = AR / credit (invoice) sales in trailing window x window days (was AR / all-time revenue x 180).
   - Manual cash expenses credit Cash in Hand (1000), not Bank (1010).
   - Revenue/expense (P&L) is period-scoped; balance sheet / trial balance are as-of a date. */

export type AccountDef = { name: string; type: string; current: boolean };
export const COA: Record<string, AccountDef> = {
  "1000": { name: "Cash in Hand", type: "Asset", current: true },
  "1010": { name: "Bank — Current Account", type: "Asset", current: true },
  "1100": { name: "Accounts Receivable", type: "Asset", current: true },
  "1200": { name: "Inventory", type: "Asset", current: true },
  "1300": { name: "Input Sales Tax Receivable", type: "Asset", current: true },
  "1500": { name: "Property, Plant & Equipment", type: "Asset", current: false },
  "2010": { name: "Accounts Payable", type: "Liability", current: true },
  "2100": { name: "Output Sales Tax Payable", type: "Liability", current: true },
  "2200": { name: "Withholding Tax Payable", type: "Liability", current: true },
  "3010": { name: "Owner Capital / Share Capital", type: "Equity", current: false },
  "3020": { name: "Retained Earnings", type: "Equity", current: false },
  "4010": { name: "Sales Revenue", type: "Revenue", current: false },
  "4020": { name: "Service Revenue", type: "Revenue", current: false },
  "5010": { name: "Cost of Goods Sold", type: "Expense", current: false },
  "5020": { name: "Salaries & Wages", type: "Expense", current: false },
  "5030": { name: "Rent Expense", type: "Expense", current: false },
  "5040": { name: "Utilities Expense", type: "Expense", current: false },
  "5050": { name: "Fuel & Transport", type: "Expense", current: false },
  "5060": { name: "Marketing Expense", type: "Expense", current: false },
  "5070": { name: "Office & Admin", type: "Expense", current: false },
  "5080": { name: "Professional Fees", type: "Expense", current: false },
  "5090": { name: "Bank Charges", type: "Expense", current: false },
};
export const TAXABLE_CATEGORIES = new Set(["Sales", "Services", "COGS", "Marketing", "Office", "Professional"]);

export function classify(desc: string, kind: string): { category: string; code: string } {
  const d = desc.toLowerCase();
  if (kind === "income") return /service|consult|saas|subscription/.test(d) ? { category: "Services", code: "4020" } : { category: "Sales", code: "4010" };
  if (/salary|payroll|wage/.test(d)) return { category: "Payroll", code: "5020" };
  if (/rent|lease/.test(d)) return { category: "Rent", code: "5030" };
  if (/electric|lesco|gas|sui|water|internet|ptcl|utility/.test(d)) return { category: "Utilities", code: "5040" };
  if (/fuel|petrol|diesel|transport|freight|delivery|tcs/.test(d)) return { category: "Transport", code: "5050" };
  if (/marketing|ads|advert/.test(d)) return { category: "Marketing", code: "5060" };
  if (/audit|legal|consult|professional|accountant/.test(d)) return { category: "Professional", code: "5080" };
  if (/bank charge/.test(d)) return { category: "Bank Charges", code: "5090" };
  if (/stock|inventory|goods|purchase|supplier|raw material/.test(d)) return { category: "COGS", code: "5010" };
  return { category: "Office", code: "5070" };
}

export type JournalLineInput = { code: string; debit: number; credit: number };
export type TxnType = "cash_sale" | "bank_receipt" | "credit_sale" | "cash_expense" | "bank_expense"
  | "credit_purchase" | "supplier_payment" | "customer_receipt" | "transfer" | "other";
export const TXN_TYPES: TxnType[] = ["cash_sale", "bank_receipt", "credit_sale", "cash_expense", "bank_expense",
  "credit_purchase", "supplier_payment", "customer_receipt", "transfer", "other"];

/** Settlements and internal transfers do not create revenue or expense. */
export function isPnlActivity(t: { kind: string; txnType?: string }): boolean {
  return !["supplier_payment", "customer_receipt", "transfer"].includes(t.txnType ?? "");
}

/** Bank statement matching must only consider transactions already in the posted ledger. */
export function postedTransactionsForBankMatch<T extends { status: string }>(txns: T[]): T[] {
  return txns.filter(t => t.status === "posted");
}

/** Reject contradictory income/expense and transaction-type combinations. */
export function transactionTypeMatchesKind(kind: string, txnType?: string): boolean {
  if (!txnType || txnType === "other" || txnType === "transfer") return true;
  const incomeTypes = new Set(["cash_sale", "bank_receipt", "credit_sale", "customer_receipt"]);
  const expenseTypes = new Set(["cash_expense", "bank_expense", "credit_purchase", "supplier_payment"]);
  return kind === "income" ? incomeTypes.has(txnType) : kind === "expense" && expenseTypes.has(txnType);
}

/** Invoice settlements must be created against a specific AP/AR invoice. */
export function requiresInvoiceAllocation(txnType?: string): boolean {
  return txnType === "supplier_payment" || txnType === "customer_receipt";
}

/** Deterministic double-entry for approved AP/AR settlement allocations. */
export function paymentSettlementLines(invoiceKind: string, method: string, amount: number): JournalLineInput[] {
  if (!Number.isInteger(amount) || amount <= 0) throw new Error("Settlement amount must be a positive integer PKR amount.");
  if (invoiceKind !== "receivable" && invoiceKind !== "payable") throw new Error("Unknown invoice kind for settlement.");
  if (!["bank", "cash", "cheque"].includes(method)) throw new Error("Settlement method must be bank, cash, or cheque; do not guess an accounting account for an unspecified method.");
  const settlementAccount = method === "cash" ? "1000" : "1010";
  return invoiceKind === "receivable"
    ? [{ code: settlementAccount, debit: amount, credit: 0 }, { code: "1100", debit: 0, credit: amount }]
    : [{ code: "2010", debit: amount, credit: 0 }, { code: settlementAccount, debit: 0, credit: amount }];
}
/** Explicit classification -> settlement account. No silent assumption that
    income = credit sale or expense = bank payment: the type decides. */
export function settlementCode(t: { kind: string; source: string; txnType?: string }): string {
  switch (t.txnType) {
    case "cash_sale": case "cash_expense": return "1000";
    case "bank_receipt": case "bank_expense": case "supplier_payment": case "customer_receipt": case "transfer": return "1010";
    case "credit_sale": return "1100";
    case "credit_purchase": return "2010";
    default:
      if (t.kind === "income") return t.source === "bank" ? "1010" : t.source === "manual" ? "1000" : "1100";
      return t.source === "invoice" ? "2010" : t.source === "manual" ? "1000" : "1010";
  }
}
export type TxnLike = { kind: string; category: string; accountCode: string; amount: number; source: string;
  taxClass?: string; txnType?: string; hasDoc?: number; inputTaxEligible?: boolean };

/** Gross amount is tax-inclusive for taxable categories; exempt class never splits tax.
    INPUT tax is claimed only with document evidence (hasDoc / explicit eligibility) —
    never from a broad category name alone. Output tax applies to taxable sales AND services. */
export function journalLinesFor(t: TxnLike, salesTaxRate: number): JournalLineInput[] {
  const gross = Math.abs(t.amount);
  const categoryTaxable = TAXABLE_CATEGORIES.has(t.category) && (t.taxClass ?? "taxable") === "taxable";
  const inputEligible = t.inputTaxEligible ?? (t.hasDoc === 1);
  const taxable = t.kind === "income" ? categoryTaxable : categoryTaxable && inputEligible;
  const net = taxable ? Math.round(gross / (1 + salesTaxRate / 100)) : gross;
  const tax = gross - net;
  const settle = settlementCode(t);
  if (t.txnType === "supplier_payment") // Dr AP / Cr Bank — settles a bill, not a new expense
    return [{ code: "2010", debit: gross, credit: 0 }, { code: settle, debit: 0, credit: gross }];
  if (t.txnType === "customer_receipt") // Dr Bank / Cr AR — settles an invoice, not new revenue
    return [{ code: settle, debit: gross, credit: 0 }, { code: "1100", debit: 0, credit: gross }];
  if (t.txnType === "transfer") // bank <-> cash
    return t.amount >= 0
      ? [{ code: "1010", debit: gross, credit: 0 }, { code: "1000", debit: 0, credit: gross }]
      : [{ code: "1000", debit: gross, credit: 0 }, { code: "1010", debit: 0, credit: gross }];
  if (t.kind === "income") {
    const lines: JournalLineInput[] = [{ code: settle, debit: gross, credit: 0 }, { code: t.accountCode, debit: 0, credit: net }];
    if (tax > 0) lines.push({ code: "2100", debit: 0, credit: tax });
    return lines;
  }
  const lines: JournalLineInput[] = [{ code: t.accountCode, debit: net, credit: 0 }];
  if (tax > 0) lines.push({ code: "1300", debit: tax, credit: 0 });
  lines.push({ code: settle, debit: 0, credit: gross });
  return lines;
}

/** Closed-period guard, checked at journal creation AND again at approval. */
export function periodGuard(date: string, periods: { label: string; status: string }[]): { ok: true } | { ok: false; error: string } {
  const label = date.slice(0, 7);
  const p = periods.find(x => x.label === label);
  if (p?.status === "closed")
    return { ok: false, error: `Accounting period ${label} is closed; posting dated ${date} is blocked. Reopen the period (owner/editor, audit-logged) or book a correction in an open period.` };
  return { ok: true };
}

/** Bank-match scoring: exact amount + direction + date proximity + reference/counterparty.
    Returns candidates with confidence; ambiguous (2+ strong) must not auto-post. */
export type BankCandidate = { txnId: number; confidence: number; reasons: string[] };
export function scoreBankCandidates(
  line: { date: string; amount: number; description: string },
  txns: { id: number; date: string; amount: number; counterparty: string; ref: string }[],
): BankCandidate[] {
  const out: BankCandidate[] = [];
  for (const t of txns) {
    if (Math.sign(t.amount) !== Math.sign(line.amount)) continue;
    const reasons: string[] = [];
    let score = 0;
    if (t.amount === line.amount) { score += 60; reasons.push("exact amount"); }
    else if (Math.abs(Math.abs(t.amount) - Math.abs(line.amount)) <= Math.abs(line.amount) * 0.01) { score += 25; reasons.push("amount within 1% (possible partial/fee)"); }
    else continue;
    const days = Math.abs(new Date(`${t.date}T00:00:00Z`).getTime() - new Date(`${line.date}T00:00:00Z`).getTime()) / 864e5;
    if (days === 0) { score += 25; reasons.push("same date"); }
    else if (days <= 3) { score += 18; reasons.push(`date within ${days}d`); }
    else if (days <= 7) { score += 8; reasons.push(`date within ${days}d`); }
    else continue;
    const desc = line.description.toLowerCase();
    if (t.ref && t.ref !== "—" && desc.includes(t.ref.toLowerCase())) { score += 15; reasons.push(`reference ${t.ref}`); }
    else if (t.counterparty && desc.includes(t.counterparty.toLowerCase().split(" ")[0] ?? "")) { score += 8; reasons.push("counterparty in narration"); }
    out.push({ txnId: t.id, confidence: Math.min(100, score), reasons });
  }
  return out.sort((a, b) => b.confidence - a.confidence);
}
export function isAmbiguous(candidates: BankCandidate[]): boolean {
  return candidates.length >= 2 && (candidates[0]?.confidence ?? 0) - (candidates[1]?.confidence ?? 0) <= 10;
}

/** AP/AR allocation math: partial + multiple payments, never over-allocate. */
export function allocatePayment(invoiceAmount: number, alreadyPaid: number, payment: number):
  { ok: true; paid: number; outstanding: number; status: "open" | "partial" | "paid" } | { ok: false; error: string } {
  if (!Number.isInteger(payment) || payment <= 0) return { ok: false, error: "Payment must be a positive integer PKR amount." };
  const outstanding = invoiceAmount - alreadyPaid;
  if (outstanding <= 0) return { ok: false, error: "Invoice is already fully settled." };
  if (payment > outstanding) return { ok: false, error: `Payment PKR ${payment.toLocaleString()} exceeds outstanding PKR ${outstanding.toLocaleString()} — over-allocation refused.` };
  const paid = alreadyPaid + payment;
  return { ok: true, paid, outstanding: invoiceAmount - paid, status: paid >= invoiceAmount ? "paid" : "partial" };
}

export function validateJournal(lines: JournalLineInput[], knownCodes: Set<string>): { ok: true; total: number } | { ok: false; error: string } {
  if (lines.length < 2) return { ok: false, error: "Journal needs at least two lines." };
  let dr = 0, cr = 0;
  for (const l of lines) {
    if (!knownCodes.has(l.code)) return { ok: false, error: `Unknown account code ${l.code}.` };
    if (!Number.isInteger(l.debit) || !Number.isInteger(l.credit) || l.debit < 0 || l.credit < 0)
      return { ok: false, error: "Journal amounts must be non-negative integer PKR." };
    if ((l.debit > 0) === (l.credit > 0)) return { ok: false, error: "Each journal line must be debit XOR credit, never both or neither." };
    dr += l.debit; cr += l.credit;
  }
  if (dr === 0) return { ok: false, error: "Journal total must be greater than zero." };
  if (dr !== cr) return { ok: false, error: `Unbalanced journal refused: Dr ${dr} != Cr ${cr}.` };
  return { ok: true, total: dr };
}

export type Balance = { code: string; name: string; type: string; current: boolean; debit: number; credit: number; balance: number };
export function balancesFromLines(
  lines: { accountCode: string; accountName: string; debit: number; credit: number }[],
  accountMeta: Record<string, AccountDef>,
): Balance[] {
  const map = new Map<string, Balance>();
  for (const l of lines) {
    const meta = accountMeta[l.accountCode];
    const b = map.get(l.accountCode) ?? {
      code: l.accountCode, name: meta?.name ?? l.accountName, type: meta?.type ?? "Other",
      current: meta?.current ?? false, debit: 0, credit: 0, balance: 0,
    };
    b.debit += l.debit; b.credit += l.credit; b.balance = b.debit - b.credit;
    map.set(l.accountCode, b);
  }
  return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
}

/** Signed total for a type: assets/expenses debit-positive, others credit-positive. */
export function sumType(tb: Balance[], type: string): number {
  return tb.filter(x => x.type === type).reduce((a, x) => a + (type === "Asset" || type === "Expense" ? x.balance : -x.balance), 0);
}
export function currentRatio(tb: Balance[]): number {
  const ca = tb.filter(x => x.type === "Asset" && x.current).reduce((a, x) => a + x.balance, 0);
  const cl = tb.filter(x => x.type === "Liability" && x.current).reduce((a, x) => a - x.balance, 0);
  return cl > 0 ? Math.round((ca / cl) * 100) / 100 : 0;
}
/** DSO over a trailing window using credit (invoice) sales only. Returns 0 when no credit sales in window. */
export function dsoDays(ar: number, creditSalesInWindow: number, windowDays: number): number {
  if (creditSalesInWindow <= 0 || ar <= 0) return 0;
  return Math.round((ar / creditSalesInWindow) * windowDays);
}

export type AgingItem = { date: string; dueDate: string; amount: number };
export function agingBuckets(items: AgingItem[], asOf: string): { current: number; d1_30: number; d31_60: number; d61_90: number; over90: number; total: number } {
  const out = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over90: 0, total: 0 };
  const asOfMs = new Date(`${asOf}T00:00:00Z`).getTime();
  for (const it of items) {
    const due = it.dueDate || it.date;
    const overdueDays = Math.floor((asOfMs - new Date(`${due}T00:00:00Z`).getTime()) / 864e5);
    const amt = Math.abs(it.amount);
    out.total += amt;
    if (overdueDays <= 0) out.current += amt;
    else if (overdueDays <= 30) out.d1_30 += amt;
    else if (overdueDays <= 60) out.d31_60 += amt;
    else if (overdueDays <= 90) out.d61_90 += amt;
    else out.over90 += amt;
  }
  return out;
}

export function forecast(series: number[]) {
  const n = series.length;
  if (n < 2) return { slope: 0, next: series[0] ?? 0, low: 0, high: 0, r2: 0, method: "insufficient history", bandNote: "Empirical residual band — not a validated prediction interval." };
  const mx = (n - 1) / 2, my = series.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  series.forEach((y, x) => { num += (x - mx) * (y - my); den += (x - mx) ** 2; });
  const slope = den ? num / den : 0, intercept = my - slope * mx;
  const resid = series.map((y, x) => y - (intercept + slope * x));
  const sd = Math.sqrt(resid.reduce((a, r) => a + r * r, 0) / Math.max(1, n - 2));
  const ssTot = series.reduce((a, y) => a + (y - my) ** 2, 0);
  const next = Math.max(0, Math.round(intercept + slope * n));
  // Model comparison by holdout: linear trend vs naive last-value vs 3-month mean.
  const holdout = Math.min(3, n - 2);
  let linErr = 0, naiveErr = 0, meanErr = 0;
  for (let i = n - holdout; i < n; i++) {
    const actual = series[i] ?? 0;
    linErr += Math.abs(actual - (intercept + slope * i));
    naiveErr += Math.abs(actual - (series[i - 1] ?? actual));
    const w = series.slice(Math.max(0, i - 3), i);
    meanErr += Math.abs(actual - (w.reduce((a, b) => a + b, 0) / Math.max(1, w.length)));
  }
  const best = [["linear trend", linErr], ["naive last value", naiveErr], ["3-month mean", meanErr]]
    .sort((a, b) => Number(a[1]) - Number(b[1]))[0]?.[0] as string;
  const chosen = best === "naive last value" ? (series[n - 1] ?? next)
    : best === "3-month mean" ? Math.round(series.slice(-3).reduce((a, b) => a + b, 0) / Math.min(3, n)) : next;
  return {
    slope: Math.round(slope), next: Math.max(0, Math.round(chosen)),
    low: Math.max(0, Math.round(chosen - 1.28 * sd)), high: Math.round(chosen + 1.28 * sd),
    r2: ssTot ? Math.round((1 - resid.reduce((a, r) => a + r * r, 0) / ssTot) * 100) : 0,
    method: `${best} (chosen by ${holdout}-month holdout MAE vs linear/naive/mean)`,
    bandNote: "Empirical residual band (±1.28σ) — not a statistically validated 80% prediction interval.",
  };
}

export function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function periodLabel(date: string): string { return date.slice(0, 7); }
