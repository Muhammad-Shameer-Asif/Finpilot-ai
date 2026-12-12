/* Ask Gemini tests. Fixtures only — no live Gemini call is made or claimed.
   The configured-path test injects a fixture fetch shaped like Google's
   published generateContent response. */
import { describe, expect, test } from "bun:test";
import {
  buildAskContextPack, contextPackToText, buildAskPrompt, validateAskAnswer,
  isMutatingRequest, mutatingRefusal, askProvenanceLabel, deterministicAskAnswer,
} from "./ask";
import { readGoogleConfig, geminiAskQuestion, GoogleNotConfiguredError, type FetchFn } from "./google";

const fixtureState = {
  client: { name: "Fixture Traders (Sample)", isSample: 1 },
  tbDebit: 28300800, tbCredit: 28300800,
  kpis: { bank: 4200000, revenue: 12500000, expenses: 9100000, profit: 3400000, taxLiability: 1305094, pendingApprovals: 2, discrepancies: 1 },
  statements: { netMargin: 27.2, currentRatio: 2.41, ar: 1800000, ap: 950000, dsoDays: 14 },
  tax: { outputTax: 2250000, inputTax: 944906, salesTaxNet: 1305094, corpTax: 0, wht: 0, totalPayable: 1305094, rulesVersion: "fixture-v1" },
  approvals: [
    { title: "Post 6 agent-prepared journal(s)", amount: 1661530, kind: "journal_posting", status: "pending" },
    { title: "Old approved item", amount: 1000, kind: "payment", status: "approved" },
  ],
  findings: [
    { dept: "Forensic", severity: "high", title: "Possible duplicate payment — ABC Traders PKR 250,000", confidence: 88, status: "open" },
    { dept: "Audit", severity: "low", title: "Resolved item", confidence: 50, status: "resolved" },
  ],
  bankLines: [{ matchedTxnId: 1 }, { matchedTxnId: 2 }, { matchedTxnId: null }],
  aging: { ar: { total: 1800000, over90: 200000 }, ap: { total: 950000, over90: 0 }, basis: "fixture basis" },
  deadlines: [{ title: "Sales tax return", authority: "FBR", dueDate: "2026-12-18", status: "upcoming" }],
};

describe("ask context pack", () => {
  test("builds grounded pack from engine state, pending/open only", () => {
    const pack = buildAskContextPack(fixtureState);
    expect(pack.trialBalance).toEqual({ debit: 28300800, credit: 28300800, balanced: true });
    expect(pack.pendingApprovals).toHaveLength(1);
    expect(pack.findings).toHaveLength(1);
    expect(pack.bankRec).toEqual({ totalLines: 3, matched: 2, unmatched: 1 });
    expect(pack.tax.isEstimate).toBe(true);
    expect(pack.missing).toEqual([]);
    const text = contextPackToText(pack);
    expect(text).toContain("PKR 28,300,800");
    expect(text).toContain("ESTIMATE");
    expect(text).toContain("SAMPLE");
  });

  test("missing data is reported, never invented", () => {
    const pack = buildAskContextPack({});
    expect(pack.missing).toContain("client record");
    expect(pack.missing.join(" ")).toContain("bank statement");
    expect(pack.trialBalance.debit).toBe(0);
    const ans = deterministicAskAnswer("What is the bank balance?", pack);
    expect(ans.answer).toContain("Missing data");
  });

  test("prompt carries guardrails and pack figures only", () => {
    const prompt = buildAskPrompt("What tax is due?", buildAskContextPack(fixtureState));
    expect(prompt).toContain("Never invent");
    expect(prompt).toContain("cannot post journals, approve, pay, file");
    expect(prompt).toContain("PKR 1,305,094");
  });
});

describe("ask provenance honesty", () => {
  test("only the configured Gemini path is labelled Gemini", () => {
    expect(askProvenanceLabel("gemini", "gemini-3.5-flash-lite"))
      .toBe("Answered by Gemini (gemini-3.5-flash-lite)");
    const runtime = askProvenanceLabel("runtime_llm");
    expect(runtime).toContain("runtime LLM fallback (not Google)");
    expect(runtime).toContain("GEMINI_API_KEY");
    expect(runtime).not.toStartWith("Answered by Gemini");
    expect(askProvenanceLabel("deterministic")).toContain("deterministic summary (no LLM)");
    expect(askProvenanceLabel("guardrail")).toContain("guardrail (no LLM)");
  });

  test("not-configured Gemini ask throws before any network access", async () => {
    const cfg = readGoogleConfig({});
    let called = false;
    const fetchFn = (async () => { called = true; throw new Error("must not be called"); }) as unknown as FetchFn;
    await expect(geminiAskQuestion(cfg, "prompt", { fetchFn })).rejects.toBeInstanceOf(GoogleNotConfiguredError);
    expect(called).toBe(false);
  });

  test("configured Gemini ask parses fixture response and validates shape", async () => {
    const cfg = readGoogleConfig({ GEMINI_API_KEY: "fixture-key-not-real" });
    const fetchFn = (async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({
        answer: "Sales tax net is PKR 1,305,094 (estimate).",
        figuresUsed: ["Sales tax net PKR 1,305,094"],
        suggestedNextStep: "AI Tax tab: review the breakdown.",
      }) }] } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as FetchFn;
    const r = await geminiAskQuestion(cfg, "prompt", { fetchFn });
    expect(r.answer).toContain("1,305,094");
    expect(r.figuresUsed).toHaveLength(1);
    expect(() => validateAskAnswer({ answer: "" })).toThrow();
    expect(() => validateAskAnswer(null)).toThrow();
  });
});

describe("ask guardrails", () => {
  test("mutating requests are refused; questions are not", () => {
    expect(isMutatingRequest("Approve all the journals now")).toBe(true);
    expect(isMutatingRequest("Please post this journal")).toBe(true);
    expect(isMutatingRequest("File the tax return with FBR")).toBe(true);
    expect(isMutatingRequest("Which approvals are waiting?")).toBe(false);
    expect(isMutatingRequest("What tax is due and why?")).toBe(false);
    expect(isMutatingRequest("Explain the duplicate payment finding")).toBe(false);
    const refusal = mutatingRefusal(buildAskContextPack(fixtureState));
    expect(refusal.answer).toContain("can't post, approve, pay, file");
    expect(refusal.suggestedNextStep).toContain("Approval Center");
  });

  test("deterministic answers cite pack figures per topic", () => {
    const pack = buildAskContextPack(fixtureState);
    const tb = deterministicAskAnswer("Why is the trial balance not balancing?", pack);
    expect(tb.answer).toContain("balancing");
    expect(tb.figuresUsed.join(" ")).toContain("28,300,800");
    const tax = deterministicAskAnswer("What tax is due and why?", pack);
    expect(tax.answer).toContain("1,305,094");
    expect(tax.answer).toContain("not a verified FBR filing");
    const approvals = deterministicAskAnswer("Which approvals are waiting?", pack);
    expect(approvals.answer).toContain("1 approval(s) are waiting");
    const findings = deterministicAskAnswer("Summarize audit findings", pack);
    expect(findings.answer).toContain("duplicate payment");
    expect(findings.answer).toContain("not proof of fraud");
  });
});
