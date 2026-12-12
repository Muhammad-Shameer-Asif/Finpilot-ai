/* Ask Gemini — grounded question answering over deterministic engine data.
   Pure module (no DB, no network): builds a context pack from computeState
   output, detects mutating requests that chat must refuse, labels answer
   provenance honestly, and produces a deterministic fallback answer.
   The LLM (Gemini or runtime fallback) only explains figures in the pack;
   it never calculates, posts, approves, pays or files anything. */

export interface AskAnswer {
  answer: string;
  figuresUsed: string[];
  suggestedNextStep: string;
}

export type AskProviderKind = "gemini" | "runtime_llm" | "deterministic" | "guardrail";

export interface AskContextPack {
  clientName: string;
  isSample: boolean;
  trialBalance: { debit: number; credit: number; balanced: boolean };
  kpis: { bank: number; revenue: number; expenses: number; profit: number; taxLiability: number; pendingApprovals: number; openFindings: number };
  statements: { netMargin: number; currentRatio: number; ar: number; ap: number; dsoDays: number };
  tax: { outputTax: number; inputTax: number; salesTaxNet: number; corpTax: number; wht: number; totalPayable: number; rulesVersion: string; isEstimate: true };
  pendingApprovals: { title: string; amount: number; kind: string }[];
  findings: { dept: string; severity: string; title: string; confidence: number }[];
  bankRec: { totalLines: number; matched: number; unmatched: number };
  aging: { arTotal: number; apTotal: number; arOver90: number; apOver90: number; basis: string };
  deadlines: { title: string; authority: string; dueDate: string; status: string }[];
  missing: string[];
}

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === "object" ? (v as Loose) : {});
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const arr = (v: unknown): Loose[] => (Array.isArray(v) ? v.map(obj) : []);

/** Build the grounded context pack from computeState output. Defensive:
    absent sections become zeros plus an explicit missing-data note, so the
    answer can say what it does not have instead of inventing it. */
export function buildAskContextPack(state: unknown): AskContextPack {
  const st = obj(state);
  const client = obj(st.client);
  const kpis = obj(st.kpis);
  const statements = obj(st.statements);
  const tax = obj(st.tax);
  const aging = obj(st.aging);
  const agingAr = obj(aging.ar);
  const agingAp = obj(aging.ap);
  const bankLines = arr(st.bankLines);
  const missing: string[] = [];
  if (!st.client) missing.push("client record");
  if (!st.kpis) missing.push("KPIs");
  if (!st.tax) missing.push("tax estimate");
  if (!bankLines.length) missing.push("bank statement lines (none imported)");
  if (!arr(st.deadlines).length) missing.push("compliance deadlines (none tracked)");
  const debit = num(st.tbDebit);
  const credit = num(st.tbCredit);
  return {
    clientName: str(client.name) || "selected client",
    isSample: client.isSample === 1,
    trialBalance: { debit, credit, balanced: debit === credit },
    kpis: {
      bank: num(kpis.bank), revenue: num(kpis.revenue), expenses: num(kpis.expenses),
      profit: num(kpis.profit), taxLiability: num(kpis.taxLiability),
      pendingApprovals: num(kpis.pendingApprovals), openFindings: num(kpis.discrepancies),
    },
    statements: {
      netMargin: num(statements.netMargin), currentRatio: num(statements.currentRatio),
      ar: num(statements.ar), ap: num(statements.ap), dsoDays: num(statements.dsoDays),
    },
    tax: {
      outputTax: num(tax.outputTax), inputTax: num(tax.inputTax), salesTaxNet: num(tax.salesTaxNet),
      corpTax: num(tax.corpTax), wht: num(tax.wht), totalPayable: num(tax.totalPayable),
      rulesVersion: str(tax.rulesVersion) || "unversioned", isEstimate: true,
    },
    pendingApprovals: arr(st.approvals)
      .filter(a => a.status === "pending")
      .slice(0, 8)
      .map(a => ({ title: str(a.title), amount: num(a.amount), kind: str(a.kind) })),
    findings: arr(st.findings)
      .filter(f => f.status === "open")
      .slice(0, 8)
      .map(f => ({ dept: str(f.dept), severity: str(f.severity), title: str(f.title), confidence: num(f.confidence) })),
    bankRec: {
      totalLines: bankLines.length,
      matched: bankLines.filter(b => b.matchedTxnId != null).length,
      unmatched: bankLines.filter(b => b.matchedTxnId == null).length,
    },
    aging: {
      arTotal: num(agingAr.total), apTotal: num(agingAp.total),
      arOver90: num(agingAr.over90), apOver90: num(agingAp.over90),
      basis: str(aging.basis),
    },
    deadlines: arr(st.deadlines).slice(0, 6).map(d => ({
      title: str(d.title), authority: str(d.authority), dueDate: str(d.dueDate), status: str(d.status),
    })),
    missing,
  };
}

const pkr = (n: number) => `PKR ${Math.round(n).toLocaleString("en-PK")}`;

/** Plain-text rendering of the pack handed to the LLM. Every figure the
    model may cite appears here verbatim; nothing else may be stated. */
export function contextPackToText(p: AskContextPack): string {
  const lines = [
    `Client: ${p.clientName}${p.isSample ? " (SAMPLE data)" : ""}`,
    `Trial balance: debit ${pkr(p.trialBalance.debit)}, credit ${pkr(p.trialBalance.credit)}, ${p.trialBalance.balanced ? "BALANCED" : "OUT OF BALANCE"}.`,
    `KPIs: bank ${pkr(p.kpis.bank)}, revenue ${pkr(p.kpis.revenue)}, expenses ${pkr(p.kpis.expenses)}, profit ${pkr(p.kpis.profit)}, tax liability ${pkr(p.kpis.taxLiability)}, pending approvals ${p.kpis.pendingApprovals}, open findings ${p.kpis.openFindings}.`,
    `Statements: net margin ${p.statements.netMargin}%, current ratio ${p.statements.currentRatio}x, receivables ${pkr(p.statements.ar)}, payables ${pkr(p.statements.ap)}, DSO ~${p.statements.dsoDays} days.`,
    `Tax ESTIMATE (unverified rules ${p.tax.rulesVersion}, not a verified filing): output tax ${pkr(p.tax.outputTax)} - input tax ${pkr(p.tax.inputTax)} = sales tax net ${pkr(p.tax.salesTaxNet)}; income tax estimate ${pkr(p.tax.corpTax)}; withholding tax ${pkr(p.tax.wht)}; total payable estimate ${pkr(p.tax.totalPayable)}.`,
    `Bank reconciliation: ${p.bankRec.matched}/${p.bankRec.totalLines} lines matched, ${p.bankRec.unmatched} unmatched.`,
    `AP/AR aging: receivables total ${pkr(p.aging.arTotal)} (over 90 days ${pkr(p.aging.arOver90)}), payables total ${pkr(p.aging.apTotal)} (over 90 days ${pkr(p.aging.apOver90)}). Basis: ${p.aging.basis || "not stated"}.`,
    p.pendingApprovals.length
      ? `Pending approvals: ${p.pendingApprovals.map(a => `"${a.title}" ${pkr(a.amount)} (${a.kind})`).join("; ")}.`
      : "Pending approvals: none.",
    p.findings.length
      ? `Open findings: ${p.findings.map(f => `[${f.dept}/${f.severity} ${f.confidence}%] ${f.title}`).join("; ")}.`
      : "Open findings: none.",
    p.deadlines.length
      ? `Deadlines: ${p.deadlines.map(d => `${d.title} (${d.authority}, due ${d.dueDate}, ${d.status})`).join("; ")}.`
      : "Deadlines: none tracked.",
  ];
  if (p.missing.length) lines.push(`Missing data (say so if asked): ${p.missing.join(", ")}.`);
  return lines.join("\n");
}

export const ASK_GUARDRAIL =
  "You answer questions about one client's finances using ONLY the figures in the context pack. " +
  "Never invent, estimate or recalculate an accounting or tax amount; cite the pack figures you used. " +
  "Tax figures are unverified estimates, never a verified filing; never claim anything was filed with FBR/SECP. " +
  "You cannot post journals, approve, pay, file or change any record — if asked, refuse and point to the Approval Center. " +
  "A statistical finding is not proof of fraud. If the pack lacks the data, say so plainly. " +
  "Answer in the language the user asked in (English, Urdu or Roman Urdu), simply and directly.";

export function buildAskPrompt(question: string, pack: AskContextPack): string {
  return `${ASK_GUARDRAIL}\n\nContext pack (deterministic engine figures):\n${contextPackToText(pack)}\n\nQuestion: ${question}\n` +
    'Return a JSON object {answer, figuresUsed: [short strings naming each figure cited, e.g. "Trial balance debit PKR 28,300,800"], suggestedNextStep: "one concrete next action and which FinPilot department/tab handles it"}.';
}

export function validateAskAnswer(raw: unknown): AskAnswer {
  if (!raw || typeof raw !== "object") throw new Error("Ask answer was not an object.");
  const o = raw as Record<string, unknown>;
  const answer = str(o.answer).trim();
  if (!answer) throw new Error("Ask answer was empty.");
  const figuresUsed = (Array.isArray(o.figuresUsed) ? o.figuresUsed : [])
    .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
    .slice(0, 8).map(f => f.slice(0, 160));
  return {
    answer: answer.slice(0, 3000),
    figuresUsed,
    suggestedNextStep: str(o.suggestedNextStep).slice(0, 400),
  };
}

/** Chat must never mutate the books. Detect requests to post/approve/pay/
    file/delete so the action can refuse deterministically, before any LLM. */
export function isMutatingRequest(question: string): boolean {
  const q = question.toLowerCase();
  if (/\b(why|what|which|how|explain|summar|tell me|show me|list|describe)\b/.test(q) &&
      !/\b(please|go ahead|do it|now)\b/.test(q)) return false;
  return /\b(post|approve|reject|pay|file|submit|delete|remove|create|add|record|reverse|close the period|mark .* (paid|filed|done))\b/.test(q) &&
    /\b(journal|approval|invoice|payment|tax|return|filing|fbr|secp|transaction|period|it|this|that|them|all)\b/.test(q);
}

export function mutatingRefusal(pack: AskContextPack): AskAnswer {
  return {
    answer:
      `I can't post, approve, pay, file or change records from chat — Ask Gemini only explains ${pack.clientName}'s figures. ` +
      `Anything that changes the books goes through the Approval Center, where a human approves the exact journal, tax pack or payment. ` +
      `Right now ${pack.pendingApprovals.length} approval(s) are waiting there.`,
    figuresUsed: [`Pending approvals: ${pack.pendingApprovals.length}`],
    suggestedNextStep: "Open the Approval Center in the Command Center and approve or reject the exact item there.",
  };
}

/** Honest provenance badge for every answer. Fallback output is never
    labelled as Gemini. */
export function askProvenanceLabel(kind: AskProviderKind, model?: string): string {
  switch (kind) {
    case "gemini": return `Answered by Gemini (${model || "gemini-3.5-flash-lite"})`;
    case "runtime_llm":
      return "Answered by runtime LLM fallback (not Google) — Gemini key verified in Muse, set GEMINI_API_KEY in deployment for in-app Gemini";
    case "deterministic":
      return "Answered by deterministic summary (no LLM) — figures from the FinPilot engine";
    case "guardrail":
      return "FinPilot guardrail (no LLM) — Ask Gemini explains only; it cannot post, approve, pay or file";
  }
}

/** Deterministic fallback: keyword-routed summary straight from the pack,
    used when neither Gemini nor the runtime LLM is available. */
export function deterministicAskAnswer(question: string, pack: AskContextPack): AskAnswer {
  const q = question.toLowerCase();
  const miss = pack.missing.length ? ` Missing data: ${pack.missing.join(", ")}.` : "";
  if (/trial balance|balanc/.test(q)) {
    return {
      answer: pack.trialBalance.balanced
        ? `The trial balance is balancing: debit ${pkr(pack.trialBalance.debit)} equals credit ${pkr(pack.trialBalance.credit)} for ${pack.clientName}. Draft journals awaiting approval are not in these totals until a human posts them.${miss}`
        : `The trial balance is OUT OF BALANCE: debit ${pkr(pack.trialBalance.debit)} vs credit ${pkr(pack.trialBalance.credit)}, a difference of ${pkr(Math.abs(pack.trialBalance.debit - pack.trialBalance.credit))}. Do not rely on statements until this is investigated.${miss}`,
      figuresUsed: [`Trial balance debit ${pkr(pack.trialBalance.debit)}`, `Trial balance credit ${pkr(pack.trialBalance.credit)}`],
      suggestedNextStep: pack.trialBalance.balanced
        ? "Accounting tab: review draft journals in the Approval Center."
        : "Accounting tab: inspect recent journals for a one-sided or duplicated entry.",
    };
  }
  if (/tax|fbr|withholding/.test(q)) {
    return {
      answer: `Estimated tax payable is ${pkr(pack.tax.totalPayable)}: sales tax net ${pkr(pack.tax.salesTaxNet)} (output ${pkr(pack.tax.outputTax)} - input ${pkr(pack.tax.inputTax)}), income tax estimate ${pkr(pack.tax.corpTax)}, withholding tax ${pkr(pack.tax.wht)}. This is an estimate from unverified rules (${pack.tax.rulesVersion}), not a verified FBR filing.${miss}`,
      figuresUsed: [`Total payable estimate ${pkr(pack.tax.totalPayable)}`, `Sales tax net ${pkr(pack.tax.salesTaxNet)}`, `Withholding tax ${pkr(pack.tax.wht)}`],
      suggestedNextStep: "AI Tax tab: review the breakdown, then approve the tax pack in the Approval Center (sandbox — nothing is submitted to FBR).",
    };
  }
  if (/approval|waiting|pending/.test(q)) {
    return {
      answer: pack.pendingApprovals.length
        ? `${pack.pendingApprovals.length} approval(s) are waiting: ${pack.pendingApprovals.map(a => `"${a.title}" ${pkr(a.amount)}`).join("; ")}. Nothing posts or files until a human approves the exact item.`
        : "No approvals are waiting. Journal posting, tax packs and payments always stop at the Approval Center first.",
      figuresUsed: [`Pending approvals: ${pack.pendingApprovals.length}`],
      suggestedNextStep: "Command Center: open the Approval Center and decide each item.",
    };
  }
  if (/finding|audit|forensic|duplicate|fraud|anomal/.test(q)) {
    return {
      answer: pack.findings.length
        ? `${pack.findings.length} open finding(s): ${pack.findings.map(f => `[${f.dept}/${f.severity}, ${f.confidence}% confidence] ${f.title}`).join("; ")}. A statistical flag is not proof of fraud — each needs human investigation against source documents.${miss}`
        : `No open audit/forensic findings for ${pack.clientName}. Run the full close to refresh audit testing.${miss}`,
      figuresUsed: [`Open findings: ${pack.findings.length}`],
      suggestedNextStep: "AI Audit / Forensic tabs: open the finding, check its evidence, then resolve or escalate.",
    };
  }
  if (/bank|reconcil/.test(q)) {
    return {
      answer: `Bank reconciliation: ${pack.bankRec.matched} of ${pack.bankRec.totalLines} statement lines matched, ${pack.bankRec.unmatched} unmatched. Bank balance per books is ${pkr(pack.kpis.bank)}.${miss}`,
      figuresUsed: [`Matched lines ${pack.bankRec.matched}/${pack.bankRec.totalLines}`, `Bank balance ${pkr(pack.kpis.bank)}`],
      suggestedNextStep: "AI Accounting tab: manually match or investigate the unmatched bank lines.",
    };
  }
  if (/receivable|payable|aging|owe|overdue/.test(q)) {
    return {
      answer: `Receivables total ${pkr(pack.aging.arTotal)} (${pkr(pack.aging.arOver90)} over 90 days); payables total ${pkr(pack.aging.apTotal)} (${pkr(pack.aging.apOver90)} over 90 days). DSO is about ${pack.statements.dsoDays} days.${miss}`,
      figuresUsed: [`AR aging total ${pkr(pack.aging.arTotal)}`, `AP aging total ${pkr(pack.aging.apTotal)}`],
      suggestedNextStep: "AI Accounting tab: chase over-90 receivables and schedule payables.",
    };
  }
  if (/deadline|compliance|secp|due/.test(q)) {
    return {
      answer: pack.deadlines.length
        ? `Tracked deadlines: ${pack.deadlines.map(d => `${d.title} (${d.authority}, due ${d.dueDate}, ${d.status})`).join("; ")}. Deadlines are user-entered obligations; FinPilot does not invent official filing dates.`
        : `No compliance deadlines are tracked for ${pack.clientName} yet.${miss}`,
      figuresUsed: [`Deadlines tracked: ${pack.deadlines.length}`],
      suggestedNextStep: "Compliance tab: add or review FBR/SECP obligations and assignees.",
    };
  }
  return {
    answer: `${pack.clientName} summary: revenue ${pkr(pack.kpis.revenue)}, expenses ${pkr(pack.kpis.expenses)}, profit ${pkr(pack.kpis.profit)} (${pack.statements.netMargin}% net margin), bank ${pkr(pack.kpis.bank)}, estimated tax payable ${pkr(pack.tax.totalPayable)}, ${pack.pendingApprovals.length} approval(s) waiting, ${pack.findings.length} open finding(s), trial balance ${pack.trialBalance.balanced ? "balanced" : "OUT OF BALANCE"} at ${pkr(pack.trialBalance.debit)}.${miss}`,
    figuresUsed: [`Revenue ${pkr(pack.kpis.revenue)}`, `Profit ${pkr(pack.kpis.profit)}`, `Bank ${pkr(pack.kpis.bank)}`],
    suggestedNextStep: "Ask about tax, approvals, findings, bank reconciliation or aging — or run the full close in the Command Center.",
  };
}
