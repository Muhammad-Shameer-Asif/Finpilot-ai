/* Professional PDF invoice/report tests. Fixtures only — amounts are
   deterministic record values, tax is never invented. */
import { describe, expect, test } from "bun:test";
import {
  buildInvoicePdf, buildFinancialReportPdf, buildTextReportPdf,
  invoiceDisplayStatus, invoicePdfFilename, amountInWords,
  escapePdfText, wrapText, PDF_MIME, type InvoicePdfData,
} from "./pdfdoc";

const decode = (b64: string): string => atob(b64);

const invoice: InvoicePdfData = {
  clientName: "ABC Traders (Sample)", clientSector: "Wholesale trade",
  clientEntityType: "Private Limited", clientNtn: "1234567-8", isSample: true,
  kind: "receivable", counterparty: "Punjab Distributors (Pvt) Ltd \\ Lahore",
  invoiceNo: "INV-2026-1042", description: "Wholesale stock supply - December order",
  issueDate: "2026-12-01", dueDate: "2026-12-31", status: "partial",
  amount: 588200, paidAmount: 200000, reservedAmount: 0,
  generatedDate: "2026-12-12", today: "2026-12-12",
};

describe("invoice PDF", () => {
  test("is a real PDF binary, not renamed text", () => {
    const pdf = decode(buildInvoicePdf(invoice));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("%%EOF");
    expect(pdf).toContain("/BaseFont /Helvetica-Bold");
    expect(PDF_MIME).toBe("application/pdf");
  });

  test("filename is a sanitized .pdf name", () => {
    expect(invoicePdfFilename(invoice, 7)).toBe("finpilot-invoice-INV-2026-1042.pdf");
    expect(invoicePdfFilename({ invoiceNo: "" }, 7)).toBe("finpilot-invoice-invoice-7.pdf");
    expect(invoicePdfFilename({ invoiceNo: "INV 9/2026" }, 7)).toBe("finpilot-invoice-INV-9-2026.pdf");
  });

  test("contains parties, dates, totals and balance from the record", () => {
    const pdf = decode(buildInvoicePdf(invoice));
    expect(pdf).toContain("INVOICE");
    expect(pdf).toContain("INV-2026-1042");
    expect(pdf).toContain("ABC Traders (Sample)".replace("(", "\\(").replace(")", "\\)"));
    expect(pdf).toContain("2026-12-01");
    expect(pdf).toContain("2026-12-31");
    expect(pdf).toContain("PKR 588,200"); // total
    expect(pdf).toContain("PKR 200,000"); // amount paid
    expect(pdf).toContain("PKR 388,200"); // balance due = 588200 - 200000
    expect(pdf).toContain("Balance due");
    expect(pdf).toContain("Partially paid");
  });

  test("sample data is labelled; real client is not", () => {
    expect(decode(buildInvoicePdf(invoice))).toContain("SAMPLE DATA");
    const real = decode(buildInvoicePdf({ ...invoice, isSample: false, clientName: "Real Traders" }));
    expect(real).not.toContain("SAMPLE DATA");
  });

  test("tax is shown as not assessed, never an invented split", () => {
    const pdf = decode(buildInvoicePdf(invoice));
    expect(pdf).toContain("Tax \\(not assessed\\)");
    expect(pdf).toContain("no tax split recorded");
    expect(pdf).not.toContain("18%");
    expect(pdf).not.toContain("Sales tax");
  });

  test("escapes parentheses and backslashes in names", () => {
    const pdf = decode(buildInvoicePdf(invoice));
    expect(pdf).toContain("Punjab Distributors \\(Pvt\\) Ltd \\\\");
    expect(escapePdfText("a(b)c\\d")).toBe("a\\(b\\)c\\\\d");
  });

  test("status labels: pending, overdue, paid", () => {
    expect(invoiceDisplayStatus({ ...invoice, status: "pending_approval" }).label).toBe("Pending approval");
    expect(invoiceDisplayStatus({ ...invoice, status: "open", paidAmount: 0, dueDate: "2026-12-01" }).label).toBe("Overdue");
    expect(invoiceDisplayStatus({ ...invoice, status: "paid", paidAmount: 588200 }).label).toBe("Paid");
    const pendingPdf = decode(buildInvoicePdf({ ...invoice, status: "pending_approval", paidAmount: 0 }));
    expect(pendingPdf).toContain("pending internal approval");
    expect(pendingPdf).toContain("not yet been posted");
  });

  test("payable invoice bills from supplier to client", () => {
    const pdf = decode(buildInvoicePdf({ ...invoice, kind: "payable", counterparty: "Karachi Steel Suppliers" }));
    expect(pdf).toContain("Supplier bill \\(accounts payable\\)");
    expect(pdf).toContain("Karachi Steel Suppliers");
    expect(pdf).toContain("BILLED FROM");
    expect(pdf).toContain("BILLED TO");
  });

  test("long descriptions wrap instead of overflowing", () => {
    const lines = wrapText("A very long invoice description ".repeat(12), 300, 10.5);
    expect(lines.length).toBeGreaterThan(3);
    const pdf = decode(buildInvoicePdf({ ...invoice, description: "Stock ".repeat(80) }));
    expect(pdf.startsWith("%PDF")).toBe(true);
  });
});

describe("amount in words (lakh/crore)", () => {
  test("deterministic Pakistani numbering", () => {
    expect(amountInWords(0)).toBe("Zero rupees only");
    expect(amountInWords(588200)).toBe("Five lakh eighty-eight thousand two hundred rupees only");
    expect(amountInWords(28300800)).toBe("Two crore eighty-three lakh eight hundred rupees only");
    expect(amountInWords(100000)).toBe("One lakh rupees only");
  });
});

describe("financial report PDF", () => {
  const report = {
    clientName: "ABC Traders (Sample)", isSample: true, generatedDate: "2026-12-12",
    periodNote: "All posted history", asOfDate: "2026-12-12",
    trialBalance: [
      { code: "1010", name: "Bank", balance: 4200000 },
      { code: "3000", name: "Owner equity", balance: -4200000 },
    ],
    tbDebit: 4200000, tbCredit: 4200000,
    revenue: 12500000, expenses: 9100000, profit: 3400000, netMargin: 27.2,
    taxPayable: 1305094,
  };
  test("real PDF with tying trial balance and P&L", () => {
    const pdf = decode(buildFinancialReportPdf(report));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("FINANCIAL REPORT");
    expect(pdf).toContain("Trial balance \\(as of 2026-12-12\\)");
    expect(pdf).toContain("PKR 4,200,000");
    expect(pdf).toContain("Balanced: total debits equal total credits");
    expect(pdf).toContain("Net profit \\(27.2% margin\\)");
    expect(pdf).toContain("PKR 3,400,000");
    expect(pdf).toContain("SAMPLE DATA");
    expect(pdf).toContain("not a filing");
  });
  test("out-of-balance is stated, not hidden", () => {
    const pdf = decode(buildFinancialReportPdf({ ...report, tbCredit: 4000000 }));
    expect(pdf).toContain("OUT OF BALANCE by PKR 200,000");
  });
  test("long trial balance paginates", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({
      code: String(1000 + i), name: `Account number ${i} with a reasonably long name`,
      balance: i % 2 ? -1000 : 1000,
    }));
    const pdf = decode(buildFinancialReportPdf({ ...report, trialBalance: many }));
    expect(pdf).toContain("Page 2 of");
  });
});

describe("text report PDF", () => {
  test("structured body renders as professional PDF", () => {
    const pdf = decode(buildTextReportPdf({
      title: "AR Aging", clientName: "ABC Traders (Sample)", isSample: true,
      generatedDate: "2026-12-12", periodNote: "All posted history",
      body: "ACCOUNTS RECEIVABLE AGING (as of 2026-12-12)\nCurrent PKR 500,000\nTotal outstanding PKR 500,000",
    }));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("AR Aging");
    expect(pdf).toContain("PKR 500,000");
    expect(pdf).toContain("SAMPLE DATA");
  });
});
