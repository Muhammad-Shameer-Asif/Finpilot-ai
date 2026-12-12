/* Transparent statistical ML baseline — honestly labeled.
   This is NOT a trained neural/ensemble model and FinPilot does not claim one.
   It is a robust-statistics anomaly scorer (median/MAD modified z-score per
   category + counterparty frequency + round-amount + weekend timing), chosen
   because no validated labeled fraud dataset exists to train on. Model card
   and evaluation on illustrative labeled fixtures live in engine.test.ts.
   Predictions are reviewable flags, never proof of fraud. */

export const ML_MODEL_CARD = {
  name: "Robust statistical anomaly baseline v1",
  type: "Unsupervised robust statistics (median/MAD modified z-score) — not a trained ML model",
  features: ["amount vs category median/MAD", "counterparty frequency", "round amount", "weekend posting", "missing document"],
  trainingData: "None — no validated labeled dataset exists; no accuracy is claimed",
  evaluation: "Unit-tested on illustrative labeled fixtures only (see engine.test.ts)",
  limitations: "Small samples (<8 per category) fall back to global distribution; flags require human investigation",
} as const;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
};

export type AnomalyInput = { id: number; date: string; amount: number; category: string; counterparty: string; hasDoc: number };
export type AnomalyScore = { txnId: number; score: number; reasons: string[] };

export function anomalyScores(txns: AnomalyInput[]): AnomalyScore[] {
  const expenses = txns.filter(t => t.amount < 0);
  const byCat = new Map<string, number[]>();
  for (const t of expenses) byCat.set(t.category, [...(byCat.get(t.category) ?? []), Math.abs(t.amount)]);
  const globalAmounts = expenses.map(t => Math.abs(t.amount));
  const cpCount = new Map<string, number>();
  for (const t of txns) cpCount.set(t.counterparty, (cpCount.get(t.counterparty) ?? 0) + 1);
  const out: AnomalyScore[] = [];
  for (const t of expenses) {
    const amt = Math.abs(t.amount);
    const pool = (byCat.get(t.category)?.length ?? 0) >= 8 ? (byCat.get(t.category) ?? []) : globalAmounts;
    const med = median(pool);
    const mad = median(pool.map(x => Math.abs(x - med))) || med * 0.1 || 1;
    const z = (0.6745 * (amt - med)) / mad; // modified z-score (Iglewicz–Hoaglin)
    const reasons: string[] = [];
    let score = 0;
    if (z > 3.5) { score += Math.min(55, Math.round(z * 8)); reasons.push(`amount ${amt.toLocaleString()} is a robust outlier vs ${t.category} median ${Math.round(med).toLocaleString()} (modified z ${z.toFixed(1)})`); }
    if ((cpCount.get(t.counterparty) ?? 0) === 1 && amt >= 100000) { score += 15; reasons.push("first-time counterparty for a material amount"); }
    if (amt >= 100000 && amt % 50000 === 0) { score += 12; reasons.push("round amount"); }
    const dow = new Date(`${t.date}T00:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6) { score += 8; reasons.push("posted on a weekend"); }
    if (!t.hasDoc && amt >= 80000) { score += 15; reasons.push("no supporting document"); }
    if (score >= 35) out.push({ txnId: t.id, score: Math.min(100, score), reasons });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Transaction classification assisted by the client's own history:
    if this counterparty was consistently categorized before, reuse it
    (reviewable suggestion with its evidence), else fall back to keywords. */
export function classifyWithHistory(
  counterparty: string,
  history: { counterparty: string; category: string; accountCode: string }[],
): { category: string; code: string; basis: string } | null {
  const mine = history.filter(h => h.counterparty.toLowerCase() === counterparty.toLowerCase());
  if (mine.length < 2) return null;
  const counts = new Map<string, { n: number; code: string }>();
  for (const h of mine) counts.set(h.category, { n: (counts.get(h.category)?.n ?? 0) + 1, code: h.accountCode });
  const best = [...counts.entries()].sort((a, b) => b[1].n - a[1].n)[0];
  if (!best || best[1].n / mine.length < 0.6) return null;
  return { category: best[0], code: best[1].code, basis: `${best[1].n}/${mine.length} prior transactions for this counterparty` };
}

/** Vendor concentration (Herfindahl-style share of top vendor). */
export function vendorConcentration(txns: { counterparty: string; amount: number }[]):
  { topVendor: string; topSharePct: number; vendorCount: number } {
  const spend = new Map<string, number>();
  let total = 0;
  for (const t of txns) if (t.amount < 0) { spend.set(t.counterparty, (spend.get(t.counterparty) ?? 0) + Math.abs(t.amount)); total += Math.abs(t.amount); }
  const top = [...spend.entries()].sort((a, b) => b[1] - a[1])[0];
  return { topVendor: top?.[0] ?? "", topSharePct: total && top ? Math.round((top[1] / total) * 100) : 0, vendorCount: spend.size };
}
