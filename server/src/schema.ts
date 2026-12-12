import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
const ts = (n: string) => integer(n, { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date());
const tsOpt = (n: string) => integer(n, { mode: "timestamp_ms" });

export const clients = sqliteTable("clients", {
  id: integer("id").primaryKey({ autoIncrement: true }), name: text("name").notNull(), sector: text("sector").notNull(),
  entityType: text("entity_type").notNull(), ntn: text("ntn").notNull(), fyEnd: text("fy_end").notNull(),
  isSample: integer("is_sample").notNull().default(0), createdAt: ts("created_at"),
  workspaceId: text("workspace_id").notNull().default("default"), ownerId: text("owner_id").notNull().default(""),
  fyStartMonth: integer("fy_start_month").notNull().default(7), jurisdiction: text("jurisdiction").notNull().default("Federal (FBR)"),
  registrationStatus: text("registration_status").notNull().default("unknown"),
});
export const transactions = sqliteTable("transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), date: text("date").notNull(),
  description: text("description").notNull(), counterparty: text("counterparty").notNull(), amount: integer("amount").notNull(),
  kind: text("kind").notNull(), category: text("category").notNull(), accountCode: text("account_code").notNull(),
  source: text("source").notNull(), ref: text("ref").notNull(), status: text("status").notNull(), hasDoc: integer("has_doc").notNull().default(1),
  idempotencyKey: text("idempotency_key"), reversalOf: integer("reversal_of"), dueDate: text("due_date").notNull().default(""),
  taxClass: text("tax_class").notNull().default("taxable"), documentId: integer("document_id"), txnType: text("txn_type").notNull().default(""),
});
export const bankLines = sqliteTable("bank_lines", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), date: text("date").notNull(),
  description: text("description").notNull(), amount: integer("amount").notNull(), matchedTxnId: integer("matched_txn_id"),
  importId: integer("import_id"), fingerprint: text("fingerprint").notNull().default(""),
  matchStatus: text("match_status").notNull().default("unmatched"), matchedBy: text("matched_by").notNull().default(""), matchConfidence: integer("match_confidence").notNull().default(0),
});
export const journals = sqliteTable("journals", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), date: text("date").notNull(),
  memo: text("memo").notNull(), status: text("status").notNull(), source: text("source").notNull(), total: integer("total").notNull(),
  transactionId: integer("transaction_id"), idempotencyKey: text("idempotency_key"), reversalOf: integer("reversal_of"),
  period: text("period").notNull().default(""),
});
export const journalLines = sqliteTable("journal_lines", {
  id: integer("id").primaryKey({ autoIncrement: true }), journalId: integer("journal_id").notNull(), accountCode: text("account_code").notNull(),
  accountName: text("account_name").notNull(), debit: integer("debit").notNull(), credit: integer("credit").notNull(),
});
export const documents = sqliteTable("documents", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), name: text("name").notNull(),
  kind: text("kind").notNull(), extracted: text("extracted").notNull(), status: text("status").notNull(), createdAt: ts("created_at"),
  blobKey: text("blob_key").notNull().default(""), sha256: text("sha256").notNull().default(""), mimeType: text("mime_type").notNull().default(""),
  sizeBytes: integer("size_bytes").notNull().default(0), confidence: integer("confidence").notNull().default(0),
  reviewStatus: text("review_status").notNull().default("extracted"), extractionVersion: text("extraction_version").notNull().default("v1"),
});
export const workflows = sqliteTable("workflows", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), instruction: text("instruction").notNull(),
  status: text("status").notNull(), steps: text("steps").notNull(), summary: text("summary").notNull(), createdAt: ts("created_at"),
});
export const approvals = sqliteTable("approvals", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), kind: text("kind").notNull(),
  title: text("title").notNull(), detail: text("detail").notNull(), amount: integer("amount").notNull(), status: text("status").notNull(), createdAt: ts("created_at"),
  resourceKind: text("resource_kind").notNull().default(""), resourceIds: text("resource_ids").notNull().default("[]"), decisionReason: text("decision_reason").notNull().default(""),
  idempotencyKey: text("idempotency_key"), decidedBy: text("decided_by").notNull().default(""), decidedAt: tsOpt("decided_at"),
});
export const findings = sqliteTable("findings", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), dept: text("dept").notNull(),
  severity: text("severity").notNull(), title: text("title").notNull(), detail: text("detail").notNull(), evidence: text("evidence").notNull(),
  confidence: integer("confidence").notNull(), status: text("status").notNull(),
});
export const deadlines = sqliteTable("deadlines", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), title: text("title").notNull(),
  authority: text("authority").notNull(), dueDate: text("due_date").notNull(), status: text("status").notNull(),
  recurrence: text("recurrence").notNull().default("none"), assignee: text("assignee").notNull().default(""),
  checklist: text("checklist").notNull().default(""), evidenceRef: text("evidence_ref").notNull().default(""),
});
export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }), actor: text("actor").notNull(), action: text("action").notNull(),
  detail: text("detail").notNull(), createdAt: ts("created_at"),
  workspaceId: text("workspace_id").notNull().default("default"), clientId: integer("client_id"), actorId: text("actor_id").notNull().default(""),
  correlationId: text("correlation_id").notNull().default(""), resource: text("resource").notNull().default(""),
  prevState: text("prev_state").notNull().default(""), newState: text("new_state").notNull().default(""),
});
export const settings = sqliteTable("settings", { key: text("key").primaryKey(), value: text("value").notNull() });
export const approvalResources = sqliteTable("approval_resources", {
  id: integer("id").primaryKey({ autoIncrement: true }), approvalId: integer("approval_id").notNull(),
  resourceKind: text("resource_kind").notNull(), resourceId: integer("resource_id").notNull(),
});
export const bankImports = sqliteTable("bank_imports", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), filename: text("filename").notNull(),
  fingerprint: text("fingerprint").notNull(), rowCount: integer("row_count").notNull(), duplicateCount: integer("duplicate_count").notNull().default(0),
  createdAt: ts("created_at"),
});
export const reconciliationRuns = sqliteTable("reconciliation_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), matched: integer("matched").notNull(),
  unmatched: integer("unmatched").notNull(), actorId: text("actor_id").notNull().default(""), createdAt: ts("created_at"),
});
export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), code: text("code").notNull(),
  name: text("name").notNull(), type: text("type").notNull(), isCurrent: integer("is_current").notNull().default(0),
});
export const accountingPeriods = sqliteTable("accounting_periods", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), label: text("label").notNull(),
  startDate: text("start_date").notNull(), endDate: text("end_date").notNull(), status: text("status").notNull().default("open"),
});
export const taxRuleVersions = sqliteTable("tax_rule_versions", {
  id: integer("id").primaryKey({ autoIncrement: true }), version: text("version").notNull(), effectiveFrom: text("effective_from").notNull(),
  jurisdiction: text("jurisdiction").notNull(), entityType: text("entity_type").notNull(), rulesJson: text("rules_json").notNull(),
  status: text("status").notNull().default("unverified_estimate"), createdAt: ts("created_at"),
});
export const taxCalculations = sqliteTable("tax_calculations", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(), kind: text("kind").notNull(),
  inputsJson: text("inputs_json").notNull(), breakdownJson: text("breakdown_json").notNull(), total: integer("total").notNull(),
  rulesVersion: text("rules_version").notNull(), isEstimate: integer("is_estimate").notNull().default(1), createdAt: ts("created_at"),
});
export const idempotencyKeys = sqliteTable("idempotency_keys", {
  key: text("key").primaryKey(), action: text("action").notNull(), resultJson: text("result_json").notNull(), createdAt: ts("created_at"),
});
export const integrations = sqliteTable("integrations", {
  id: integer("id").primaryKey({ autoIncrement: true }), name: text("name").notNull(), status: text("status").notNull(),
  detail: text("detail").notNull(), lastSyncAt: tsOpt("last_sync_at"), lastError: text("last_error").notNull().default(""),
});

export const invoices = sqliteTable("invoices", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(),
  kind: text("kind").notNull(), counterparty: text("counterparty").notNull(), invoiceNo: text("invoice_no").notNull().default(""),
  issueDate: text("issue_date").notNull(), dueDate: text("due_date").notNull().default(""),
  amount: integer("amount").notNull(), paidAmount: integer("paid_amount").notNull().default(0),
  reservedAmount: integer("reserved_amount").notNull().default(0),
  status: text("status").notNull().default("open"), documentId: integer("document_id"), transactionId: integer("transaction_id"),
  createdAt: ts("created_at"),
});
export const paymentAllocations = sqliteTable("payment_allocations", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(),
  invoiceId: integer("invoice_id").notNull(), amount: integer("amount").notNull(),
  paymentDate: text("payment_date").notNull(), method: text("method").notNull().default("bank"),
  reference: text("reference").notNull().default(""), createdAt: ts("created_at"),
  status: text("status").notNull().default("posted"), transactionId: integer("transaction_id"), journalId: integer("journal_id"),
}, (t) => [
  index("idx_allocations_invoice_status").on(t.invoiceId, t.status),
  uniqueIndex("idx_allocations_journal_unique").on(t.journalId),
]);
export const budgets = sqliteTable("budgets", {
  id: integer("id").primaryKey({ autoIncrement: true }), clientId: integer("client_id").notNull(),
  label: text("label").notNull(), month: text("month").notNull(), category: text("category").notNull(),
  accountCode: text("account_code").notNull().default(""), amount: integer("amount").notNull(),
  version: integer("version").notNull().default(1), status: text("status").notNull().default("approved"),
  createdAt: ts("created_at"),
});
