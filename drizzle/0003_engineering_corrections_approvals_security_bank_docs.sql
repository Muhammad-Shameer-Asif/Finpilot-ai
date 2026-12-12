ALTER TABLE clients ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default';
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN owner_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN fy_start_month INTEGER NOT NULL DEFAULT 7;
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN jurisdiction TEXT NOT NULL DEFAULT 'Federal (FBR)';
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN registration_status TEXT NOT NULL DEFAULT 'unknown';
--> statement-breakpoint
ALTER TABLE transactions ADD COLUMN idempotency_key TEXT;
--> statement-breakpoint
ALTER TABLE transactions ADD COLUMN reversal_of INTEGER;
--> statement-breakpoint
ALTER TABLE transactions ADD COLUMN due_date TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE transactions ADD COLUMN tax_class TEXT NOT NULL DEFAULT 'taxable';
--> statement-breakpoint
ALTER TABLE transactions ADD COLUMN document_id INTEGER;
--> statement-breakpoint
ALTER TABLE journals ADD COLUMN transaction_id INTEGER;
--> statement-breakpoint
ALTER TABLE journals ADD COLUMN idempotency_key TEXT;
--> statement-breakpoint
ALTER TABLE journals ADD COLUMN reversal_of INTEGER;
--> statement-breakpoint
ALTER TABLE journals ADD COLUMN period TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE bank_lines ADD COLUMN import_id INTEGER;
--> statement-breakpoint
ALTER TABLE bank_lines ADD COLUMN fingerprint TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE bank_lines ADD COLUMN match_status TEXT NOT NULL DEFAULT 'unmatched';
--> statement-breakpoint
ALTER TABLE bank_lines ADD COLUMN matched_by TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE bank_lines SET match_status = 'matched' WHERE matched_txn_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN blob_key TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN sha256 TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN mime_type TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN confidence INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN review_status TEXT NOT NULL DEFAULT 'extracted';
--> statement-breakpoint
ALTER TABLE approvals ADD COLUMN resource_kind TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE approvals ADD COLUMN resource_ids TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE approvals ADD COLUMN idempotency_key TEXT;
--> statement-breakpoint
ALTER TABLE approvals ADD COLUMN decided_by TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE approvals ADD COLUMN decided_at INTEGER;
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default';
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN client_id INTEGER;
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN actor_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE approval_resources (id INTEGER PRIMARY KEY AUTOINCREMENT, approval_id INTEGER NOT NULL REFERENCES approvals(id), resource_kind TEXT NOT NULL, resource_id INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE bank_imports (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL REFERENCES clients(id), filename TEXT NOT NULL, fingerprint TEXT NOT NULL, row_count INTEGER NOT NULL, duplicate_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE reconciliation_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL REFERENCES clients(id), matched INTEGER NOT NULL, unmatched INTEGER NOT NULL, actor_id TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL REFERENCES clients(id), code TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, is_current INTEGER NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE accounting_periods (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL REFERENCES clients(id), label TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open');
--> statement-breakpoint
CREATE TABLE tax_rule_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, version TEXT NOT NULL, effective_from TEXT NOT NULL, jurisdiction TEXT NOT NULL, entity_type TEXT NOT NULL, rules_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'unverified_estimate', created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE tax_calculations (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL REFERENCES clients(id), kind TEXT NOT NULL, inputs_json TEXT NOT NULL, breakdown_json TEXT NOT NULL, total INTEGER NOT NULL, rules_version TEXT NOT NULL, is_estimate INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE idempotency_keys (key TEXT PRIMARY KEY, action TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE integrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, status TEXT NOT NULL, detail TEXT NOT NULL, last_sync_at INTEGER, last_error TEXT NOT NULL DEFAULT '');
--> statement-breakpoint
CREATE INDEX idx_txn_client_date ON transactions(client_id, date);
--> statement-breakpoint
CREATE INDEX idx_txn_client_status ON transactions(client_id, status);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_txn_idempotency ON transactions(idempotency_key) WHERE idempotency_key IS NOT NULL;
--> statement-breakpoint
CREATE INDEX idx_journal_client_status ON journals(client_id, status);
--> statement-breakpoint
CREATE INDEX idx_journal_txn ON journals(transaction_id);
--> statement-breakpoint
CREATE INDEX idx_journal_lines_journal ON journal_lines(journal_id);
--> statement-breakpoint
CREATE INDEX idx_bank_client_match ON bank_lines(client_id, match_status);
--> statement-breakpoint
CREATE INDEX idx_bank_fingerprint ON bank_lines(client_id, fingerprint);
--> statement-breakpoint
CREATE INDEX idx_approvals_client_status ON approvals(client_id, status);
--> statement-breakpoint
CREATE INDEX idx_approval_resources_approval ON approval_resources(approval_id);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_approval_resource_unique ON approval_resources(approval_id, resource_kind, resource_id);
--> statement-breakpoint
CREATE INDEX idx_findings_client_status ON findings(client_id, status);
--> statement-breakpoint
CREATE INDEX idx_audit_client ON audit_log(client_id, id);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_accounts_client_code ON accounts(client_id, code);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_periods_client_label ON accounting_periods(client_id, label);
--> statement-breakpoint
CREATE INDEX idx_docs_client ON documents(client_id, id);
--> statement-breakpoint
CREATE INDEX idx_deadlines_client_due ON deadlines(client_id, due_date);
--> statement-breakpoint
CREATE INDEX idx_workflows_client ON workflows(client_id, id);
