DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE clients (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sector TEXT NOT NULL, entity_type TEXT NOT NULL, ntn TEXT NOT NULL, fy_end TEXT NOT NULL, is_sample INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, date TEXT NOT NULL, description TEXT NOT NULL, counterparty TEXT NOT NULL, amount INTEGER NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL, account_code TEXT NOT NULL, source TEXT NOT NULL, ref TEXT NOT NULL, status TEXT NOT NULL, has_doc INTEGER NOT NULL DEFAULT 1);
--> statement-breakpoint
CREATE TABLE bank_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, date TEXT NOT NULL, description TEXT NOT NULL, amount INTEGER NOT NULL, matched_txn_id INTEGER);
--> statement-breakpoint
CREATE TABLE journals (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, date TEXT NOT NULL, memo TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, total INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE journal_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, journal_id INTEGER NOT NULL, account_code TEXT NOT NULL, account_name TEXT NOT NULL, debit INTEGER NOT NULL, credit INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE documents (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, extracted TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE workflows (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, instruction TEXT NOT NULL, status TEXT NOT NULL, steps TEXT NOT NULL, summary TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE approvals (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE findings (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, dept TEXT NOT NULL, severity TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, evidence TEXT NOT NULL, confidence INTEGER NOT NULL, status TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE deadlines (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, title TEXT NOT NULL, authority TEXT NOT NULL, due_date TEXT NOT NULL, status TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
