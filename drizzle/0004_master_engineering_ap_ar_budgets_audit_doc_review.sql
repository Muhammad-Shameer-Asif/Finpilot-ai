ALTER TABLE transactions ADD COLUMN txn_type TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE bank_lines ADD COLUMN match_confidence INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE deadlines ADD COLUMN recurrence TEXT NOT NULL DEFAULT 'none';
--> statement-breakpoint
ALTER TABLE deadlines ADD COLUMN assignee TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE deadlines ADD COLUMN checklist TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE deadlines ADD COLUMN evidence_ref TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN correlation_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN resource TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN prev_state TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN new_state TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE approvals ADD COLUMN decision_reason TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN extraction_version TEXT NOT NULL DEFAULT 'v1';
--> statement-breakpoint
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  kind TEXT NOT NULL,
  counterparty TEXT NOT NULL,
  invoice_no TEXT NOT NULL DEFAULT '',
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL,
  paid_amount INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  document_id INTEGER,
  transaction_id INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_invoices_client_status ON invoices(client_id, status);
--> statement-breakpoint
CREATE TABLE payment_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  amount INTEGER NOT NULL,
  payment_date TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'bank',
  reference TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_allocations_invoice ON payment_allocations(invoice_id);
--> statement-breakpoint
CREATE TABLE budgets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  label TEXT NOT NULL,
  month TEXT NOT NULL,
  category TEXT NOT NULL,
  account_code TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'approved',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_budgets_client_month_category ON budgets(client_id, month, category);
--> statement-breakpoint
CREATE INDEX idx_audit_correlation ON audit_log(correlation_id);
