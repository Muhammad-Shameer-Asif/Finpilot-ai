/* Tax engine — deterministic, versioned, explainable.
   IMPORTANT: rates/slabs below are the pre-existing configured defaults, carried
   forward unchanged. They are UNVERIFIED ESTIMATES, not validated law. Every
   calculation carries its inputs, formula, rule version and estimate flag, and
   must be checked against the current Finance Act / FBR before any filing.
   FinPilot does not claim tax compliance. */

export type TaxRules = {
  salesTaxRate: number; corporateRate: number; whtServicesRate: number; whtGoodsRate: number;
  version: string; effectiveFrom: string; jurisdiction: string; status: "unverified_estimate" | "custom_unverified";
};
export const DEFAULT_RULES: TaxRules = {
  salesTaxRate: 18, corporateRate: 29, whtServicesRate: 8, whtGoodsRate: 5,
  version: "PK ruleset v2026.1 (unverified estimate — verify against current Finance Act / FBR before filing)",
  effectiveFrom: "2026-07-01", jurisdiction: "Federal (FBR)", status: "unverified_estimate",
};

export const SALARY_SLABS = [
  { upTo: 600000, rate: 0, fixed: 0 }, { upTo: 1200000, rate: 1, fixed: 0 },
  { upTo: 2200000, rate: 11, fixed: 6000 }, { upTo: 3200000, rate: 23, fixed: 116000 },
  { upTo: 4100000, rate: 30, fixed: 346000 }, { upTo: Infinity, rate: 35, fixed: 616000 },
];

export type BreakdownLine = { label: string; formula: string; amount: number };

export function salaryTax(annual: number): { tax: number; breakdown: BreakdownLine[] } {
  let prev = 0;
  for (const s of SALARY_SLABS) {
    if (annual <= s.upTo) {
      const tax = Math.round(s.fixed + ((annual - prev) * s.rate) / 100);
      return {
        tax,
        breakdown: [{
          label: "Salary tax (annual)",
          formula: `Slab ${prev.toLocaleString()}–${s.upTo === Infinity ? "above" : s.upTo.toLocaleString()} @ ${s.rate}% + fixed ${s.fixed.toLocaleString()}: ${s.fixed.toLocaleString()} + (${annual.toLocaleString()} − ${prev.toLocaleString()}) × ${s.rate}%`,
          amount: tax,
        }],
      };
    }
    prev = s.upTo;
  }
  return { tax: 0, breakdown: [] };
}

export type TaxCalcInput = {
  annualSalary: number; companyProfit: number; taxableSales: number; taxablePurchases: number;
  exemptSales?: number; exemptPurchases?: number; whtCategory?: "services" | "goods" | "none";
  whtBase?: number; adjustments?: number; credits?: number;
  entityType?: string; jurisdiction?: string; registrationStatus?: string;
};
export function calculateTaxEstimate(input: TaxCalcInput, rules: TaxRules) {
  const breakdown: BreakdownLine[] = [];
  const sal = salaryTax(input.annualSalary);
  breakdown.push(...sal.breakdown);
  const regStatus = (input.registrationStatus ?? "unknown").toLowerCase();
  const registered = regStatus.startsWith("registered"); // unknown is NOT registered
  const outputTax = registered ? Math.round((input.taxableSales * rules.salesTaxRate) / 100) : 0;
  const inputTax = registered ? Math.round((input.taxablePurchases * rules.salesTaxRate) / 100) : 0;
  breakdown.push({
    label: "Output sales tax",
    formula: registered
      ? `Taxable sales ${input.taxableSales.toLocaleString()} × ${rules.salesTaxRate}% (exempt sales ${(input.exemptSales ?? 0).toLocaleString()} excluded)`
      : regStatus === "unregistered" ? "Not sales-tax registered — output tax not charged in this estimate" : "Registration status UNKNOWN — output tax not assumed; confirm registration before relying on this estimate",
    amount: outputTax,
  });
  breakdown.push({
    label: "Input sales tax (eligible)",
    formula: registered
      ? `Taxable purchases ${input.taxablePurchases.toLocaleString()} × ${rules.salesTaxRate}% (exempt purchases ${(input.exemptPurchases ?? 0).toLocaleString()} excluded)`
      : regStatus === "unregistered" ? "Not sales-tax registered — input tax not claimable in this estimate" : "Registration status UNKNOWN — input tax eligibility not assumed",
    amount: -inputTax,
  });
  const salesTaxNet = outputTax - inputTax;
  const taxableProfit = Math.max(0, input.companyProfit + (input.adjustments ?? 0));
  const corporateTax = Math.round((taxableProfit * rules.corporateRate) / 100);
  breakdown.push({
    label: `Income / corporate tax (${input.entityType || "entity not specified"})`,
    formula: `max(0, profit ${input.companyProfit.toLocaleString()} + adjustments ${(input.adjustments ?? 0).toLocaleString()}) × ${rules.corporateRate}%`,
    amount: corporateTax,
  });
  const whtRate = input.whtCategory === "goods" ? rules.whtGoodsRate : input.whtCategory === "services" ? rules.whtServicesRate : 0;
  const wht = Math.round(((input.whtBase ?? 0) * whtRate) / 100);
  if (whtRate > 0) breakdown.push({
    label: `Withholding tax (${input.whtCategory})`,
    formula: `Base ${(input.whtBase ?? 0).toLocaleString()} × ${whtRate}%`,
    amount: wht,
  });
  const credits = input.credits ?? 0;
  if (credits) breakdown.push({ label: "Tax credits", formula: "User-supplied credits deducted", amount: -credits });
  return {
    salaryTax: sal.tax, monthlySalaryTax: Math.round(sal.tax / 12),
    corporateTax, salesTaxNet, outputTax, inputTax, wht,
    // Personal (salary) and company liabilities are separate — never combined silently.
    personalTaxPayable: sal.tax,
    companyTaxPayable: Math.max(0, salesTaxNet) + Math.max(0, corporateTax - credits) + wht,
    totalPayable: Math.max(0, salesTaxNet) + Math.max(0, corporateTax - credits) + wht, // company only; salary shown separately
    registrationAssumed: registered,
    breakdown, rulesVersion: rules.version, effectiveFrom: rules.effectiveFrom,
    jurisdiction: input.jurisdiction || rules.jurisdiction,
    isEstimate: true as const,
    disclaimer: "Simplified estimate from unverified configured rules — not a verified filing calculation. Validate against the current Finance Act with a qualified tax professional before filing.",
    slabs: SALARY_SLABS.map(s => ({ upTo: s.upTo === Infinity ? 0 : s.upTo, rate: s.rate })),
  };
}
