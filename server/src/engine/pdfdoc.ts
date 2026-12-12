/* Deterministic professional PDF writer — no external service, no library.
   FinPilot restrained fintech brand: navy #14213D, blue #2563EB, slate,
   white, thin borders, small radii. Amounts come only from records passed
   in by the caller; this module never invents a tax split or a total. */

export const PDF_MIME = "application/pdf";

const NAVY = "#14213D";
const BLUE = "#2563EB";
const SLATE = "#475569";
const DIM = "#64748B";
const BORDER = "#E2E8F0";
const LIGHT = "#F8FAFC";
const LIGHT_BLUE = "#EFF6FF";
const GREEN = "#15803D";
const AMBER = "#B45309";
const AMBER_BG = "#FFFBEB";
const RED = "#DC2626";
const WHITE = "#FFFFFF";
const BAND_SUB = "#C7D2E0";

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 48;
const CONTENT_W = PAGE_W - MARGIN * 2; // 499
const FOOTER_TOP = PAGE_H - 44;

/* Helvetica AFM widths (units per 1000) for printable ASCII, index = code-32. */
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  222, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** Map common unicode to WinAnsi-safe text; anything else becomes "-". */
export function sanitizePdfText(s: string): string {
  return s
    .replace(/[—–]/g, "-")
    .replace(/·/g, "-")
    .replace(/×/g, "x")
    .replace(/≤/g, "<=")
    .replace(/≥/g, ">=")
    .replace(/→/g, "->")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, "...")
    .replace(/[^\x20-\x7E]/g, "-");
}

/** Escape a string for a PDF literal string. */
export function escapePdfText(s: string): string {
  return sanitizePdfText(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

export function textWidth(s: string, size: number, bold = false): number {
  let units = 0;
  for (const ch of sanitizePdfText(s)) {
    const code = ch.charCodeAt(0);
    units += HELVETICA_WIDTHS[code - 32] ?? 556;
  }
  return (units / 1000) * size * (bold ? 1.03 : 1);
}

/** Word-wrap to a max width; very long single words are hard-split. */
export function wrapText(s: string, maxWidth: number, size: number, bold = false): string[] {
  const clean = sanitizePdfText(s).replace(/\s+/g, " ").trim();
  if (!clean) return [""];
  const lines: string[] = [];
  let line = "";
  for (const word of clean.split(" ")) {
    let w = word;
    while (textWidth(w, size, bold) > maxWidth && w.length > 1) {
      let cut = w.length - 1;
      while (cut > 1 && textWidth(w.slice(0, cut), size, bold) > maxWidth) cut--;
      if (line) { lines.push(line); line = ""; }
      lines.push(w.slice(0, cut));
      w = w.slice(cut);
    }
    const candidate = line ? `${line} ${w}` : w;
    if (textWidth(candidate, size, bold) <= maxWidth || !line) line = candidate;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

export const pkr = (n: number): string =>
  `PKR ${Math.round(n).toLocaleString("en-US")}`;

/** Pakistani numbering words: crore / lakh / thousand. Deterministic. */
export function amountInWords(n: number): string {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = (x: number): string =>
    x < 20 ? (ones[x] ?? "") : `${tens[Math.floor(x / 10)] ?? ""}${x % 10 ? `-${(ones[x % 10] ?? "").toLowerCase()}` : ""}`;
  const three = (x: number): string =>
    `${x >= 100 ? `${ones[Math.floor(x / 100)] ?? ""} hundred${x % 100 ? " " : ""}` : ""}${x % 100 ? two(x % 100) : ""}`;
  let v = Math.round(Math.abs(n));
  if (v === 0) return "Zero rupees only";
  const parts: string[] = [];
  const crore = Math.floor(v / 10000000); v %= 10000000;
  const lakh = Math.floor(v / 100000); v %= 100000;
  const thousand = Math.floor(v / 1000); v %= 1000;
  if (crore) parts.push(`${two(crore)} crore`);
  if (lakh) parts.push(`${two(lakh)} lakh`);
  if (thousand) parts.push(`${two(thousand)} thousand`);
  if (v) parts.push(three(v));
  const words = parts.join(" ").toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} rupees only`;
}

function rgb(hex: string): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)}`;
}

interface TextOpts { size?: number; bold?: boolean; color?: string; align?: "left" | "right" | "center" }

/** Minimal top-down PDF canvas: y is measured from the top of the page. */
class PdfCanvas {
  private pages: string[][] = [[]];
  constructor(private footerNote: string) {}
  private ops(): string[] {
    const page = this.pages[this.pages.length - 1];
    if (!page) throw new Error("PDF canvas has no page");
    return page;
  }
  newPage(): void { this.pages.push([]); }
  get pageCount(): number { return this.pages.length; }

  rect(x: number, top: number, w: number, h: number, fill?: string, stroke?: string, lineWidth = 0.75): void {
    const y = PAGE_H - top - h;
    const parts: string[] = [];
    if (fill) parts.push(`${rgb(fill)} rg`);
    if (stroke) parts.push(`${rgb(stroke)} RG ${lineWidth} w`);
    parts.push(`${x} ${y} ${w} ${h} re ${fill && stroke ? "B" : fill ? "f" : "S"}`);
    this.ops().push(parts.join(" "));
  }
  roundedRect(x: number, top: number, w: number, h: number, r: number, fill?: string, stroke?: string): void {
    const y = PAGE_H - top - h;
    const k = 0.5523 * r;
    const parts: string[] = [];
    if (fill) parts.push(`${rgb(fill)} rg`);
    if (stroke) parts.push(`${rgb(stroke)} RG 0.75 w`);
    parts.push(
      `${x + r} ${y} m ${x + w - r} ${y} l ${x + w - r + k} ${y} ${x + w} ${y + r - k} ${x + w} ${y + r} c`,
      `${x + w} ${y + h - r} l ${x + w} ${y + h - r + k} ${x + w - r + k} ${y + h} ${x + w - r} ${y + h} c`,
      `${x + r} ${y + h} l ${x + r - k} ${y + h} ${x} ${y + h - r + k} ${x} ${y + h - r} c`,
      `${x} ${y + r} l ${x} ${y + r - k} ${x + r - k} ${y} ${x + r} ${y} c`,
      fill && stroke ? "B" : fill ? "f" : "S",
    );
    this.ops().push(parts.join(" "));
  }
  line(x1: number, top1: number, x2: number, top2: number, color = BORDER, width = 0.75): void {
    this.ops().push(`${rgb(color)} RG ${width} w ${x1} ${PAGE_H - top1} m ${x2} ${PAGE_H - top2} l S`);
  }
  text(x: number, top: number, s: string, opts: TextOpts = {}): void {
    const size = opts.size ?? 10;
    const bold = opts.bold ?? false;
    const clean = sanitizePdfText(s);
    let drawX = x;
    if (opts.align === "right") drawX = x - textWidth(clean, size, bold);
    if (opts.align === "center") drawX = x - textWidth(clean, size, bold) / 2;
    this.ops().push(
      `BT /${bold ? "F2" : "F1"} ${size} Tf ${rgb(opts.color ?? NAVY)} rg ${drawX.toFixed(1)} ${(PAGE_H - top).toFixed(1)} Td (${escapePdfText(clean)}) Tj ET`,
    );
  }
  /** Draw wrapped text; returns the top after the last line. */
  wrapped(x: number, top: number, s: string, maxWidth: number, opts: TextOpts & { lineHeight?: number } = {}): number {
    const size = opts.size ?? 10;
    const lh = opts.lineHeight ?? size * 1.45;
    let y = top;
    for (const lineText of wrapText(s, maxWidth, size, opts.bold ?? false)) {
      this.text(x, y, lineText, opts);
      y += lh;
    }
    return y;
  }

  buildBase64(): string {
    const total = this.pages.length;
    const objects: string[] = [];
    const pageIds = this.pages.map((_, i) => 5 + i * 2);
    objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objects[2] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(" ")}] /Count ${total} >>`;
    objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
    objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
    this.pages.forEach((pageOps, i) => {
      const contentId = 6 + i * 2;
      const footer: string[] = [];
      const fy = PAGE_H - FOOTER_TOP;
      footer.push(`${rgb(BORDER)} RG 0.75 w ${MARGIN} ${fy + 14} m ${PAGE_W - MARGIN} ${fy + 14} l S`);
      footer.push(`BT /F1 8 Tf ${rgb(DIM)} rg ${MARGIN} ${fy} Td (${escapePdfText(this.footerNote)}) Tj ET`);
      const pageLabel = `Page ${i + 1} of ${total}`;
      footer.push(`BT /F1 8 Tf ${rgb(DIM)} rg ${(PAGE_W - MARGIN - textWidth(pageLabel, 8)).toFixed(1)} ${fy} Td (${pageLabel}) Tj ET`);
      const stream = [...pageOps, ...footer].join("\n");
      objects[pageIds[i] ?? 5] =
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentId} 0 R ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`;
      objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    });
    let pdf = "%PDF-1.4\n";
    const offsets: number[] = [0];
    for (let i = 1; i < objects.length; i++) {
      offsets[i] = pdf.length;
      pdf += `${i} 0 obj\n${objects[i] ?? ""}\nendobj\n`;
    }
    const xrefAt = pdf.length;
    pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < objects.length; i++) pdf += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
    return btoa(pdf);
  }
}

function headerBand(c: PdfCanvas, title: string, subtitle: string, rightLines: string[]): void {
  c.rect(0, 0, PAGE_W, 96, NAVY);
  c.rect(0, 96, PAGE_W, 4, BLUE);
  c.text(MARGIN, 42, "FinPilot", { size: 22, bold: true, color: WHITE });
  c.text(MARGIN, 62, "Autonomous finance department", { size: 9.5, color: BAND_SUB });
  c.text(MARGIN, 77, subtitle, { size: 8.5, color: BAND_SUB });
  c.text(PAGE_W - MARGIN, 44, title, { size: 24, bold: true, color: WHITE, align: "right" });
  let y = 64;
  for (const lineText of rightLines) {
    c.text(PAGE_W - MARGIN, y, lineText, { size: 10, color: BAND_SUB, align: "right" });
    y += 14;
  }
}

function sampleBanner(c: PdfCanvas, top: number, text: string): number {
  c.roundedRect(MARGIN, top, CONTENT_W, 24, 6, AMBER_BG, "#FDE68A");
  c.text(MARGIN + 14, top + 16, text, { size: 9.5, bold: true, color: AMBER });
  return top + 36;
}

export interface InvoicePdfData {
  clientName: string;
  clientSector?: string;
  clientEntityType?: string;
  clientNtn?: string;
  isSample: boolean;
  kind: "receivable" | "payable";
  counterparty: string;
  invoiceNo: string;
  description: string;
  issueDate: string;
  dueDate: string;
  status: string;
  amount: number;
  paidAmount: number;
  reservedAmount?: number;
  generatedDate: string;
  today: string;
}

export function invoiceDisplayStatus(d: InvoicePdfData): { label: string; color: string } {
  const outstanding = d.amount - d.paidAmount;
  const overdue = outstanding > 0 && d.dueDate !== "" && d.dueDate < d.today &&
    (d.status === "open" || d.status === "partial");
  if (d.status === "pending_approval") return { label: "Pending approval", color: AMBER };
  if (d.status === "paid" || outstanding <= 0) return { label: "Paid", color: GREEN };
  if (overdue) return { label: d.status === "partial" ? "Partially paid - overdue" : "Overdue", color: RED };
  if (d.status === "partial") return { label: "Partially paid", color: BLUE };
  if (d.status === "open") return { label: "Open", color: BLUE };
  return { label: d.status.replace(/_/g, " "), color: SLATE };
}

export function invoicePdfFilename(d: Pick<InvoicePdfData, "invoiceNo">, invoiceId: number): string {
  const ref = (d.invoiceNo || `invoice-${invoiceId}`).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `finpilot-invoice-${ref || invoiceId}.pdf`;
}

export function buildInvoicePdf(d: InvoicePdfData): string {
  const balance = d.amount - d.paidAmount;
  const status = invoiceDisplayStatus(d);
  const isReceivable = d.kind === "receivable";
  const footer = `Generated by FinPilot on ${d.generatedDate} - amounts from the deterministic ledger engine` +
    (d.isSample ? " - SAMPLE DATA" : "");
  const c = new PdfCanvas(footer);
  headerBand(c, "INVOICE",
    isReceivable ? "Customer invoice (accounts receivable)" : "Supplier bill (accounts payable)",
    [`No. ${d.invoiceNo || "not numbered"}`, `Issued ${d.issueDate}`]);

  let y = 122;
  if (d.isSample) y = sampleBanner(c, y, "SAMPLE DATA - demonstration only. This is not a real invoice.");

  /* Meta row */
  const meta: [string, string][] = [
    ["INVOICE NUMBER", d.invoiceNo || "Not numbered"],
    ["ISSUE DATE", d.issueDate],
    ["DUE DATE", d.dueDate || "On receipt"],
  ];
  const colW = CONTENT_W / 4;
  meta.forEach(([label, value], i) => {
    const x = MARGIN + i * colW;
    c.text(x, y, label, { size: 8, bold: true, color: DIM });
    c.wrapped(x, y + 16, value, colW - 10, { size: 11, bold: true, color: NAVY, lineHeight: 14 });
  });
  const statusX = MARGIN + 3 * colW;
  c.text(statusX, y, "STATUS", { size: 8, bold: true, color: DIM });
  const pillW = Math.min(colW - 4, textWidth(status.label, 9.5, true) + 22);
  c.roundedRect(statusX, y + 6, pillW, 20, 10, WHITE, status.color);
  c.text(statusX + pillW / 2, y + 19.5, status.label, { size: 9.5, bold: true, color: status.color, align: "center" });
  y += 52;

  /* Billed from / to */
  const boxW = (CONTENT_W - 16) / 2;
  const boxH = 96;
  const fromName = isReceivable ? d.clientName : d.counterparty;
  const toName = isReceivable ? d.counterparty : d.clientName;
  const clientLines = [d.clientSector, d.clientEntityType, d.clientNtn ? `NTN: ${d.clientNtn}` : ""]
    .filter((s): s is string => Boolean(s && s.trim()));
  const fromLines = isReceivable ? clientLines : ["Supplier"];
  const toLines = isReceivable ? ["Customer"] : clientLines;
  const partyBox = (x: number, label: string, name: string, lines: string[]): void => {
    c.roundedRect(x, y, boxW, boxH, 8, LIGHT, BORDER);
    c.text(x + 16, y + 22, label, { size: 8, bold: true, color: BLUE });
    let ly = c.wrapped(x + 16, y + 42, name, boxW - 32, { size: 13, bold: true, color: NAVY, lineHeight: 16 });
    for (const lineText of lines.slice(0, 3)) {
      if (ly > y + boxH - 8) break;
      ly = c.wrapped(x + 16, ly + 2, lineText, boxW - 32, { size: 9.5, color: SLATE, lineHeight: 13 });
    }
  };
  partyBox(MARGIN, "BILLED FROM", fromName, fromLines);
  partyBox(MARGIN + boxW + 16, "BILLED TO", toName, toLines);
  y += boxH + 24;

  /* Line items */
  const descX = MARGIN + 14;
  const qtyX = MARGIN + 330;
  const unitRight = MARGIN + 425;
  const amountRight = PAGE_W - MARGIN - 14;
  c.roundedRect(MARGIN, y, CONTENT_W, 28, 6, NAVY);
  c.text(descX, y + 18, "DESCRIPTION", { size: 8.5, bold: true, color: WHITE });
  c.text(qtyX, y + 18, "QTY", { size: 8.5, bold: true, color: WHITE, align: "center" });
  c.text(unitRight, y + 18, "UNIT PRICE", { size: 8.5, bold: true, color: WHITE, align: "right" });
  c.text(amountRight, y + 18, "AMOUNT", { size: 8.5, bold: true, color: WHITE, align: "right" });
  y += 28;
  const descLines = wrapText(d.description || (isReceivable ? "Customer sales invoice" : "Supplier purchase invoice"),
    300, 10.5);
  const rowH = Math.max(44, descLines.length * 15 + 26);
  let dy = y + 20;
  for (const lineText of descLines) { c.text(descX, dy, lineText, { size: 10.5, color: NAVY }); dy += 15; }
  c.text(descX, dy + 1, "Currency: PKR - Tax treatment: unassessed, no tax split recorded", { size: 8.5, color: DIM });
  c.text(qtyX, y + 20, "1", { size: 10.5, color: SLATE, align: "center" });
  // Table amounts are plain numbers (currency is PKR, stated in the totals)
  // so unit price and amount columns never collide on large invoices.
  const plainAmount = Math.round(d.amount).toLocaleString("en-US");
  c.text(unitRight, y + 20, plainAmount, { size: 10.5, color: SLATE, align: "right" });
  c.text(amountRight, y + 20, plainAmount, { size: 10.5, bold: true, color: NAVY, align: "right" });
  y += rowH;
  c.line(MARGIN, y, PAGE_W - MARGIN, y);
  y += 22;

  /* Amount in words (left) + totals (right) */
  const totalsX = MARGIN + 275;
  const totalsW = CONTENT_W - 275;
  c.text(MARGIN, y, "AMOUNT IN WORDS", { size: 8, bold: true, color: DIM });
  c.wrapped(MARGIN, y + 16, amountInWords(d.amount), 250, { size: 10, color: SLATE, lineHeight: 14 });

  const totalRow = (label: string, value: string, opts: { bold?: boolean; color?: string; size?: number } = {}): void => {
    c.text(totalsX, y, label, { size: opts.size ?? 10, bold: opts.bold, color: opts.color ?? SLATE });
    c.text(totalsX + totalsW, y, value, { size: opts.size ?? 10, bold: opts.bold, color: opts.color ?? NAVY, align: "right" });
    y += 19;
  };
  totalRow("Subtotal", pkr(d.amount));
  totalRow("Tax (not assessed)", "-");
  c.line(totalsX, y - 6, totalsX + totalsW, y - 6);
  y += 4;
  totalRow("Total", pkr(d.amount), { bold: true, size: 11.5 });
  totalRow("Amount paid", pkr(d.paidAmount));
  c.roundedRect(totalsX - 10, y - 4, totalsW + 10, 30, 6, LIGHT_BLUE, "#BFDBFE");
  c.text(totalsX, y + 15, "Balance due", { size: 11.5, bold: true, color: NAVY });
  c.text(totalsX + totalsW, y + 15, pkr(balance), { size: 13, bold: true, color: BLUE, align: "right" });
  y += 48;

  /* Notes */
  const notes: string[] = [];
  notes.push(isReceivable
    ? `Payment terms: please pay by ${d.dueDate || "the due date above"} and quote invoice ${d.invoiceNo || "number"} with your payment.`
    : `Payment terms: payment is due by ${d.dueDate || "the date above"}. Quote invoice ${d.invoiceNo || "number"} when paying the supplier.`);
  if (d.status === "pending_approval")
    notes.push("This invoice is pending internal approval in FinPilot and has not yet been posted to the ledger.");
  if ((d.reservedAmount ?? 0) > 0)
    notes.push(`A payment of ${pkr(d.reservedAmount ?? 0)} is recorded and awaiting approval; the balance due reduces only after that approval.`);
  if (status.label.includes("overdue") || status.label === "Overdue")
    notes.push("This invoice is past its due date. Please arrange payment or contact us to agree a revised date.");
  if (isReceivable && balance > 0) notes.push("Thank you for your business.");
  if (balance <= 0) notes.push("This invoice is fully paid. Thank you.");

  if (y > FOOTER_TOP - 90) { c.newPage(); y = 64; }
  c.text(MARGIN, y, "NOTES", { size: 8, bold: true, color: DIM });
  y += 16;
  for (const note of notes) y = c.wrapped(MARGIN, y, note, CONTENT_W, { size: 9.5, color: SLATE, lineHeight: 14 }) + 4;

  return c.buildBase64();
}

export interface FinancialReportData {
  clientName: string;
  isSample: boolean;
  generatedDate: string;
  periodNote: string;
  asOfDate: string;
  trialBalance: { code: string; name: string; balance: number }[];
  tbDebit: number;
  tbCredit: number;
  revenue: number;
  expenses: number;
  profit: number;
  netMargin: number;
  taxPayable: number;
}

export function buildFinancialReportPdf(d: FinancialReportData): string {
  const footer = `Generated by FinPilot on ${d.generatedDate} - deterministic engine` +
    (d.isSample ? " - SAMPLE DATA" : "");
  const c = new PdfCanvas(footer);
  headerBand(c, "FINANCIAL REPORT", "Trial balance and profit & loss",
    [d.clientName.length > 42 ? `${d.clientName.slice(0, 42)}...` : d.clientName, d.periodNote]);
  let y = 122;
  if (d.isSample) y = sampleBanner(c, y, "SAMPLE DATA - demonstration only.");
  c.text(MARGIN, y, `Client: ${d.clientName}`, { size: 11, bold: true, color: NAVY });
  y += 16;
  c.text(MARGIN, y, `${d.periodNote} - generated ${d.generatedDate}`, { size: 9.5, color: DIM });
  y += 30;

  const sectionTitle = (title: string): void => {
    if (y > FOOTER_TOP - 80) { c.newPage(); y = 64; }
    c.text(MARGIN, y, title, { size: 13, bold: true, color: NAVY });
    c.line(MARGIN, y + 8, MARGIN + 44, y + 8, BLUE, 2.5);
    y += 28;
  };

  sectionTitle(`Trial balance (as of ${d.asOfDate})`);
  const codeX = MARGIN + 12;
  const nameX = MARGIN + 78;
  const debitRight = MARGIN + 395;
  const creditRight = PAGE_W - MARGIN - 12;
  const tableHeader = (): void => {
    c.roundedRect(MARGIN, y, CONTENT_W, 26, 6, NAVY);
    c.text(codeX, y + 17, "CODE", { size: 8.5, bold: true, color: WHITE });
    c.text(nameX, y + 17, "ACCOUNT", { size: 8.5, bold: true, color: WHITE });
    c.text(debitRight, y + 17, "DEBIT", { size: 8.5, bold: true, color: WHITE, align: "right" });
    c.text(creditRight, y + 17, "CREDIT", { size: 8.5, bold: true, color: WHITE, align: "right" });
    y += 26;
  };
  tableHeader();
  d.trialBalance.forEach((row, i) => {
    const nameLines = wrapText(row.name, 240, 9.5);
    const rowH = Math.max(21, nameLines.length * 13 + 8);
    if (y + rowH > FOOTER_TOP - 40) { c.newPage(); y = 64; tableHeader(); }
    if (i % 2 === 1) c.rect(MARGIN, y, CONTENT_W, rowH, LIGHT);
    c.text(codeX, y + 15, row.code, { size: 9.5, color: DIM });
    let ny = y + 15;
    for (const lineText of nameLines) { c.text(nameX, ny, lineText, { size: 9.5, color: NAVY }); ny += 13; }
    if (row.balance >= 0) c.text(debitRight, y + 15, pkr(row.balance), { size: 9.5, color: NAVY, align: "right" });
    else c.text(creditRight, y + 15, pkr(-row.balance), { size: 9.5, color: NAVY, align: "right" });
    y += rowH;
    c.line(MARGIN, y, PAGE_W - MARGIN, y, "#EEF2F7", 0.5);
  });
  c.line(MARGIN, y + 2, PAGE_W - MARGIN, y + 2, NAVY, 1.25);
  y += 20;
  c.text(nameX, y, "Totals", { size: 10.5, bold: true, color: NAVY });
  c.text(debitRight, y, pkr(d.tbDebit), { size: 10.5, bold: true, color: NAVY, align: "right" });
  c.text(creditRight, y, pkr(d.tbCredit), { size: 10.5, bold: true, color: NAVY, align: "right" });
  y += 18;
  const balanced = d.tbDebit === d.tbCredit;
  c.text(MARGIN, y, balanced
    ? `Balanced: total debits equal total credits at ${pkr(d.tbDebit)}.`
    : `OUT OF BALANCE by ${pkr(Math.abs(d.tbDebit - d.tbCredit))} - investigate before relying on this report.`,
    { size: 9.5, bold: true, color: balanced ? GREEN : RED });
  y += 36;

  sectionTitle("Profit & loss summary");
  const plRows: [string, string, boolean][] = [
    ["Revenue", pkr(d.revenue), false],
    ["Expenses", pkr(d.expenses), false],
    [`Net profit (${d.netMargin}% margin)`, pkr(d.profit), true],
    ["Tax estimate payable (unverified estimate, not a filing)", pkr(d.taxPayable), false],
  ];
  for (const [label, value, bold] of plRows) {
    if (y > FOOTER_TOP - 40) { c.newPage(); y = 64; }
    if (bold) c.roundedRect(MARGIN, y - 14, CONTENT_W, 28, 6, LIGHT_BLUE, "#BFDBFE");
    c.wrapped(MARGIN + 12, y, label, 330, { size: 10.5, bold, color: bold ? NAVY : SLATE, lineHeight: 14 });
    c.text(PAGE_W - MARGIN - 12, y, value, { size: 10.5, bold, color: bold ? BLUE : NAVY, align: "right" });
    y += 28;
    if (!bold) c.line(MARGIN, y - 8, PAGE_W - MARGIN, y - 8, "#EEF2F7", 0.5);
  }
  y += 8;
  c.wrapped(MARGIN, y,
    "Prepared by the FinPilot deterministic engine from posted journals only. Tax figures are unverified estimates from configured rules and are not a filing.",
    CONTENT_W, { size: 9, color: DIM, lineHeight: 13 });

  return c.buildBase64();
}

export interface TextReportData {
  title: string;
  clientName: string;
  isSample: boolean;
  generatedDate: string;
  periodNote: string;
  body: string;
}

/** Professional PDF rendering of a structured plain-text report body. */
export function buildTextReportPdf(d: TextReportData): string {
  const footer = `Generated by FinPilot on ${d.generatedDate} - deterministic engine` +
    (d.isSample ? " - SAMPLE DATA" : "");
  const c = new PdfCanvas(footer);
  headerBand(c, "REPORT", d.title,
    [d.clientName.length > 42 ? `${d.clientName.slice(0, 42)}...` : d.clientName, d.periodNote]);
  let y = 122;
  if (d.isSample) y = sampleBanner(c, y, "SAMPLE DATA - demonstration only.");
  c.text(MARGIN, y, d.title, { size: 15, bold: true, color: NAVY });
  y += 18;
  c.text(MARGIN, y, `${d.clientName} - ${d.periodNote} - generated ${d.generatedDate}`, { size: 9.5, color: DIM });
  y += 26;

  for (const rawLine of d.body.split("\n")) {
    const lineText = rawLine.trim();
    if (!lineText) { y += 8; continue; }
    const isHeading = lineText.length <= 80 && lineText === lineText.toUpperCase() && /[A-Z]/.test(lineText);
    const wrapped = wrapText(lineText, CONTENT_W, isHeading ? 11 : 9.5, isHeading);
    const needed = wrapped.length * (isHeading ? 16 : 14) + (isHeading ? 10 : 2);
    if (y + needed > FOOTER_TOP - 16) { c.newPage(); y = 64; }
    if (isHeading) {
      y += 8;
      for (const w of wrapped) { c.text(MARGIN, y, w, { size: 11, bold: true, color: NAVY }); y += 16; }
      c.line(MARGIN, y - 4, MARGIN + 44, y - 4, BLUE, 2.5);
      y += 6;
    } else {
      for (const w of wrapped) { c.text(MARGIN, y, w, { size: 9.5, color: SLATE }); y += 14; }
      y += 2;
    }
  }
  return c.buildBase64();
}
