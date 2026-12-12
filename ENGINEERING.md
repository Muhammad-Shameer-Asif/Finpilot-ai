# FinPilot — Deep Engineering Audit: Corrections Report

Date: 2026-12-12. Scope: all 9 phases, without UI redesign and without replacing
working functionality. Professional fintech UI preserved.

## Runtime security finding (Phase 1 blocker, stated honestly)

The Muse runtime (`@hatch/space-sdk` server contract) provides `ctx.viewer`:
local owner (`userId`, `ownerUserId`, `isOwner`), peer (`museId`, role
`view|use|edit`), or cloudflare share (`shareId`, `isOwner`). It provides **no
organization/workspace-membership API**. Therefore FinPilot is a
**single-workspace prototype** (labeled in the sidebar and in state), not
production multi-tenancy. Implemented on top of the real identity:

- Actor ID (`user:…` / `peer:…` / `share:…` / `system:agent`) recorded on audit
  log rows, approvals (`decided_by`), bank matches, reconciliation runs.
- Server-side authorization on every sensitive action: view-only peers cannot
  mutate; approvals/rejections, sample deletion, tax-rule changes, period
  close, and integration-auth requests require owner or `edit` role.
- Every client-scoped action validates the client exists and belongs to the
  workspace; findings/deadlines/bank lines/journals are resolved through their
  owning client (no cross-client access by ID guessing).
- Audit log scoped by `workspace_id` + `client_id`; state only returns the
  active client's (plus workspace-system) entries. Journal lines are filtered
  to the client's journals (previously all lines were loaded).
- Indexes on all client/status/date join paths; foreign keys on new tables
  (approval_resources, bank_imports, reconciliation_runs, accounts,
  accounting_periods, tax_calculations). Existing tables keep code-level
  referential validation (SQLite cannot add FKs to existing tables without a
  rebuild; orphan prevention is enforced in actions, e.g. deleteSample removes
  children first, approvals verify journal ownership).
- Idempotency: transaction idempotency keys (unique index), workflow
  idempotency keys, CSV file fingerprints, bank-line fingerprints, journal
  idempotency keys, and conditional approval transitions.

## Phase 2 — Approvals (critical fix)

Before: approving one `journal_posting` approval posted **all** draft journals
and **all** pending transactions of the client.

Now: every approval binds exact resources at creation in `approval_resources`
(journal IDs, tax-calculation IDs) and shows them in the UI
("Authorizes only: journal #49"). `decideApproval`:

- conditional atomic transition `pending → approved|rejected` (repeat decisions
  are safe no-ops with an explicit message),
- posts/rejects only bound journals still in `draft` belonging to that client
  (batched), marks only their linked transactions posted,
- rejection leaves transactions pending for re-drafting,
- full audit record with resource list and actor.

Legacy pending approvals from before this change are bound once at upgrade to
the then-unbound draft journals (documented in the approval detail).
Orchestrator drafts only pending transactions lacking a draft journal, so
simultaneous approvals never overlap.

Verified live in sandbox: TEST-A (journal #49) approved → posted; TEST-B
(journal #48) remained pending/draft; replaying approval #2 changed nothing.

## Phase 3 — Accounting formulas: before → after

| Item | Before | After |
|---|---|---|
| Current ratio | total assets / total liabilities (incl. PPE) = 2.77× | current assets / current liabilities = **2.41×** |
| DSO | AR / all-time revenue × 180 | AR / trailing-30-day credit (invoice) sales × 30 = **30 days** |
| Manual expense settlement | credited Bank 1010 | credits **Cash in Hand 1000** (new account) |
| Revenue/expense | all-time only | period-scoped P&L (`from`/`to`); TB/BS as-of period end |
| Journal validation | debit=credit only | ≥2 lines, debit XOR credit per line, integer PKR, known account, total > 0, valid date, closed-period refusal |
| Expense mix | hardcoded Nov 2026 | latest month with posted expenses |

Unchanged (verified): trial balance Dr = Cr PKR 28,300,800 on sample data;
sales-tax net PKR 1,305,094; salary tax PKR 1.8M → 72,000.

Added: per-client financial-year start month + jurisdiction + registration
status; monthly accounting periods with close/reopen (journals dated in a
closed period are refused); opening-balance entry (draft + approval);
journal reversal corrections (originals never edited); customizable chart of
accounts per client; AP/AR aging by due date (open invoices not settled by a
same-counterparty equal bank receipt/payment).

## Phase 4 — Tax engine

No tax law was invented: pre-existing configured rates/slabs carried forward
unchanged and relabeled **unverified estimates**. Architecture now supports
tax-year/effective dates, entity type, federal/provincial jurisdiction,
registration status (unregistered ⇒ no output/input sales tax in estimate),
taxable vs exempt sales/purchases and per-transaction tax class, input/output
eligibility, WHT by category (services/goods), salary slabs, corporate tax,
adjustments and credits, versioned rule history (`tax_rule_versions`),
persisted calculations (`tax_calculations`), and a breakdown line with
formula + inputs for every amount. UI and reports state: estimate, not a
verified filing; validate against the current Finance Act. No compliance claim.

## Phase 5 — Bank & documents

- Separate bank-statement import (`importBankStatement`) with column mapping;
  rows land **only** in `bank_lines`, never as accounting transactions.
  Duplicate lines detected by fingerprint (verified: re-import = 2 duplicates,
  0 imported). Import history (`bank_imports`), reconciliation runs
  (`reconciliation_runs`), automatic matching, manual match/unmatch with
  same-client and double-match protection, unmatched handling in UI.
- Transaction CSV import is now header-aware with quoted-cell parsing and
  whole-file duplicate detection.
- Documents: original PDF/JPEG/PNG stored in blobs with SHA-256, MIME sniffed
  by file signature (declared-type mismatch refused), 6 MB limit, extraction
  confidence + field validation. Missing date/total is **never invented**
  (the old `2026-11-30` default is gone); uncertain extractions go to
  `needs_review` with no transaction created (verified live).

## Phase 6 — Reporting

Ledger CSV previously exported the 80-row UI slice. Reports now run complete
filtered queries. Added: period trial balance, P&L, balance sheet, cash-flow
(bank direct method, honestly labeled all-operating), tax schedule with
formulas, audit working papers, forecast, ledger CSV, Excel-compatible CSV
(BOM), and a generated PDF. CSV cells are quote-escaped and
spreadsheet-formula-injection neutralized for text cells (numeric cells stay
numeric — bug found and fixed during testing).

## Phase 7 — AI architecture (transparency)

The 50 names are **specialist role labels**, not 50 independent agents. The
executing system is 1 orchestrator + 6 department agents + 1 validation agent
(`AGENT_REGISTRY` in state), each with a named tool registry; workflow steps
record tool name and duration. The instruction-classification LLM call whose
result was previously discarded is now **used** to build the plan (schema-
validated, one retry, deterministic keyword fallback, plan source shown in
the timeline). LLMs only classify and extract; all arithmetic is code.
Anomaly detection is rule-based and labeled as such — no trained ML model is
claimed. Forecast is a labeled linear-trend model with confidence interval.

## Phase 8 — Integrations

Connector registry persisted with honest statuses: `sandbox` (FBR IRIS, FBR
Digital Invoicing, SECP), `not_configured` (bank API, ERP, email),
`connected` (runtime LLM layer only), `requires_authorization` (settable via
action; credentials are never collected in the frontend). Test-status action
logs and never fabricates a live connection. No secrets reach the client.

## Phase 9 — Code quality & tests

Monolith split: `server/src/engine/accounting.ts`, `tax.ts`, `security.ts`,
`csv.ts` (pure, typed, no `any` in engines); `actions.ts` orchestrates.
`server/src/engine/engine.test.ts` began with 14 cases in the initial audit
revision. The current export now contains 39 cases; verification status for this
revision is recorded at the end of this report. Historical sandbox scenarios
verified in the earlier Muse session included: approval
isolation + replay, transaction idempotency, bank import duplicates, document
needs-review, full close (14 steps, 6 journals PKR 1,661,530 bound to one
approval, 10 bank matches, 4 findings), complete ledger CSV, tax breakdown.

## Files changed

- `server/src/actions.ts` (rewritten), `server/src/schema.ts`,
  `server/src/engine/{accounting,tax,security,csv}.ts` (new),
  `server/src/engine/engine.test.ts` (new),
  `drizzle/0003_engineering_corrections_approvals_security_bank_docs.sql` (new),
  `client/src/App.tsx` (targeted wiring/copy only), `ENGINEERING.md`,
  `README.md`, `DATA-PLAN.md`.

## Still incomplete / honest limitations

- No production multi-tenancy (runtime blocker above); one workspace per artifact.
- Existing-table foreign keys are code-enforced, not DB-enforced.
- Tax rules remain unverified estimates until a qualified professional validates them.
- FBR/SECP/bank/ERP/email remain sandbox/not-configured until authorized credentials exist.
- PDF extraction uses text/vision limits of the runtime (PDF originals are stored
  as evidence; extraction from PDF binary text is not performed — paste text or
  upload an image for extraction).
- Cash-flow statement does not split investing/financing.
- Legacy AP/AR aging still uses conservative posted-invoice estimates. Newly entered subledger invoices require explicit invoice-linked payment allocations; their balances change only after the linked settlement journal is approved.

---

# Master Engineering Improvement — Implementation Report (2026-12-12, second pass)

Inventory before this pass: working = exact-resource approvals, deterministic
engine, bank import/rec, document hash storage, reports, sandbox connectors.
Partial/unreliable = period protection at approval, authorization of missing
identity, idempotency scoping, read-path mutations, tax registration/input-tax
assumptions, AP/AR aging basis, audit "sampling", forecast interval claim,
PDF extraction, ledger pagination/search, hardcoded UI dates, theme persistence,
findings filter. Missing = AP/AR subledger+allocations, budgets, document
review workspace, connector registry breadth, ML baseline, audit-log search.

## Completed in this pass
- **Closed-period protection (critical)**: period re-validated at approval time
  before any transition; blocked approval stays pending, journals stay draft,
  no balances change, attempt audit-logged (`approval_blocked_closed_period`).
  Also validated at journal creation, transaction creation, document approval.
  Period close/reopen is owner/editor-only, reason recorded, pending-draft
  warning returned.
- **Authorization fail-closed**: explicit permission matrix
  (owner/edit approve; use mutate-only; view/share read-only; internal agent
  execute-only, can NEVER approve its own work; unauthenticated nothing).
  Missing user identity maps to the restricted internal-agent identity, never
  to human approval authority. Tax-rule changes are owner-only (admin).
  Verified live: agent `decideApproval` is refused.
- **Atomicity**: approval transition + journal postings + transaction updates
  in one DB batch; journal lines and approval-resource bindings are batched.
  Multi-step AP/AR creation uses compensating cleanup if a later step fails; it
  is not a single interactive database transaction. Periods are validated
  before writes. (Runtime has no interactive transactions; Drizzle `batch` is
  the atomic unit available to the action contract.)
- **Idempotency scoping**: keys scoped workspace+client+actor+operation;
  two clients can reuse the same external key; cross-client key leakage fixed.
- **Read purity**: `getState`/`computeState` no longer seed, repair approvals,
  or ensure rows. Seeding/repair/registry sync happen in explicit mutations.
- **Audit log**: actor+role, client/workspace, resource, prev/new state,
  correlation ID; searchable via `searchAuditLog` + UI.
- **Accounting**: explicit transaction types (cash/bank/credit sale & expense,
  credit purchase, supplier payment Dr AP, customer receipt Cr AR, transfer)
  in add-transaction and CSV import (column mapping incl. debit/credit
  columns); input tax only with document evidence; services output-taxable.
- **AP/AR subledger**: `invoices` + `payment_allocations` tables, partial and
  multiple payments, over-allocation refused (verified live), aging from
  subledger outstanding when present (basis labeled in UI/reports).
- **Bank reconciliation**: confidence scoring (amount/direction/date/reference/
  counterparty), ambiguous candidates flagged and NOT auto-matched, manual
  match records confidence and warns on amount differences, bank-rec report.
- **Tax**: unknown registration is NOT registered (verified live); personal
  (salary) vs company liabilities separated (`personalTaxPayable` /
  `companyTaxPayable`); breakdowns explain every amount. Rules remain
  unverified estimates — no law invented.
- **Documents**: real text-based PDF extraction (FlateDecode inflate, Tj/TJ,
  multi-page; verified live on a generated PDF), doc-type classification,
  invoice no./currency/subtotal/tax/line items, deterministic arithmetic
  validation, duplicate-original refusal by SHA-256, human review workspace
  (view original, correct fields, accounting/tax treatment, approve/reject/
  request-info). Scanned PDFs: no text => needs_review, OCR not pretended.
- **Audit**: real sampling — materiality 1% of posted revenue (floor 50k),
  all material items + deterministic 25% sample below, IDs and rationale in
  the timeline, sampled-no-evidence findings.
- **Forensic/ML**: transparent robust-statistics anomaly baseline
  (median/MAD modified z, counterparty frequency, round amount, weekend,
  missing doc) with model card; vendor concentration; classification from
  counterparty history. No trained model claimed (no labeled dataset);
  evaluated on illustrative fixtures only.
- **FP&A**: budgets table + versioned revisions + budget-vs-actual variance;
  forecast method chosen by holdout MAE (linear/naive/mean), empirical band
  labeled not-a-validated-interval (the old "80% CI" claim removed).
- **Compliance**: recurrence (next occurrence auto-created on filing),
  assignee, document checklist, evidence reference, overdue escalation wording.
  Deadlines remain user-entered; no official dates invented.
- **Integrations**: registry module with 13 connectors (FBR, FBR DI, SECP,
  bank, QuickBooks, Xero, Odoo, SAP, Drive, OneDrive, payroll, email, LLM)
  and honest statuses; health check never fabricates.
- **Frontend**: server-side ledger pagination/search/sort, global search over
  full dataset, theme persistence (localStorage), dynamic dates/month labels,
  real role display, audit findings filter fixed (dept + status), AP/AR,
  budget, document-review and audit-search UIs, new report kinds
  (AR/AP aging, bank rec, expense/revenue analysis, budget vs actual).
- **Migration**: `drizzle/0004_master_engineering_ap_ar_budgets_audit_doc_review.sql`
  (invoices, payment_allocations, budgets, txn_type, match_confidence,
  deadline recurrence/assignee/checklist/evidence, audit correlation/resource/
  states, approval decision_reason, document extraction_version; FKs on new
  tables, indexes).
- **Tests**: the current file contains 39 cases covering closed-period guard,
  permission matrix, transaction classification, settlements, tax handling,
  allocation math, bank ambiguity, ML fixtures, PDF extraction and connector
  honesty. Executed in Muse after the final patch was applied live:
  39 pass / 0 fail / 142 expect() calls.

## Partially completed / not implemented (honest)
- Production multi-tenancy: still blocked by runtime (no org membership API);
  single-workspace prototype labeling retained.
- Existing-table FKs remain code-enforced (SQLite rebuild required for DB FKs).
- Scanned-PDF/image OCR beyond vision-LLM extraction: not implemented;
  routed to human review.
- Trained ML (Isolation Forest etc.): not implemented — no validated labeled
  data; robust statistical baseline instead, no accuracy claimed.
- Live FBR/SECP/bank/ERP/Drive connections: adapters + registry only until
  authorized credentials exist; nothing simulated as success.
- Background scheduler/notifications: in-app only (no email provider, no cron
  wired to compliance in this pass).
- Cash-flow investing/financing split, credit/debit notes as first-class
  documents, multi-currency: not implemented.
- Tax rules: still unverified estimates pending qualified validation.

## Run / deploy
Run: open the FinPilot artifact in Muse (sample workspace seeds explicitly
from the empty-state action; existing workspaces keep their data). Tests:
`bun test server/src/engine/engine.test.ts`. Deploy beyond Muse requires
replacing the Muse SDK action layer + auth with a real backend (Postgres,
org tenancy, secrets manager, job queue) — the engine modules under
`server/src/engine/` are portable pure TypeScript.


# Final AP/AR and reconciliation integrity pass (2026-12-12)

The follow-up implementation closes gaps found after the master engineering pass:

- **AP/AR invoice-to-GL linkage:** `createInvoice` now inserts an invoice source transaction and a balanced draft journal (AR: Dr Accounts Receivable / Cr revenue; AP: Dr classified expense / Cr Accounts Payable). The invoice stays `pending_approval`; it becomes open only when that exact journal is approved. Tax class is `unassessed` for this path, so no sales-tax amount is fabricated or split.
- **Payment allocation-to-GL linkage:** `recordAllocation` now requires an approved, posted source invoice, reserves capacity with a conditional SQL update (so concurrent requests cannot reserve beyond the invoice balance), and creates a pending settlement transaction + draft journal + exact-resource approval. AR receipts Dr cash/bank and Cr AR; AP payments Dr AP and Cr cash/bank. `paid_amount` and invoice status update only when the settlement journal is approved; rejection marks the allocation rejected and releases the reservation without reducing the invoice balance.
- **Legacy invoices:** unlinked legacy invoices remain visible for historical aging but cannot receive a new allocation until reconciled/re-entered with a posted ledger source. This avoids silently changing the subledger without a corresponding general-ledger entry.
- **Bank reconciliation:** automatic matching candidates are filtered to `posted` transactions only. Manual matching rejects deposits against withdrawals and vice versa, and also rejects non-posted transactions.
- **Audit and FP&A:** sample population is posted ledger transactions; P&L forecasts, category spend, WHT base, budget actuals, anomaly scoring and vendor concentration exclude supplier/customer settlements and transfers.
- **Classification:** income/expense transaction type mismatches are rejected. CSV import refuses unlinked AP/AR settlement types because no invoice ID is available in the current import format.
- **Document review audit ordering:** document state is changed before audit logging; on logging failure, the state and newly-created pending transaction are restored/removed, preventing a false success audit entry.
- **Settlement method safety:** only bank, cash and cheque methods are accepted. An unspecified `other` method is not silently treated as a bank account.
- **Migrations 0005–0006:** add allocation status/journal linkage, invoice `reserved_amount`, invoice/status lookup and unique allocation-to-journal indexes. Existing allocations default to `posted` to preserve legacy paid amounts.

## Verification status for this export

- All six SQL migrations were applied in order to a fresh SQLite database during this pass; schema migration completed successfully.
- TypeScript syntax transpilation was checked for the edited server/client files, and the pure accounting engine passed strict standalone TypeScript checking.
- The 39-case Bun test suite was executed in Muse once this patch was applied to the live artifact: **39 pass / 0 fail / 142 expect() calls**. `tsc --noEmit` passes for server and client; the Muse build succeeds and applies migrations 0005/0006. One client fix was needed on import: the new invoice description input now spreads `{...FIELDS.createInvoice.description}` so the form carries the server's maxLength limit.
- Interactive AP/AR loop tested live in Muse (2026-12-12). Sandbox (restricted internal-agent role): PKR 100,000 customer invoice created `pending_approval` with draft journal Dr 1100 / Cr 4020, excluded from aging/trial balance, exact-resource approval; pre-approval allocation refused; agent approval refused. Human-approval half verified via an integration harness driving the real action handlers as an owner viewer against a temp DB with all six migrations — 40/40 checks covering invoice approval opening aging, partial allocation reserving without moving `paid_amount`, over-allocation refusal counting reservations, rejection releasing the reservation, settlement approval updating paid/aging/bank/AR without inflating revenue, and the full AP supplier-bill-to-cash-payment loop. The harness shimmed `db.batch` sequentially because bun-sqlite lacks it; the Muse runtime executes approval posting as an atomic batch, so atomicity itself rests on the runtime contract, not the harness.
- Full monthly-close regression in the sandbox after the patch: 14 agent steps, trial balance ties Dr = Cr PKR 28,300,800, 6 draft journals PKR 1,661,530 held for approval, 8 bank matches (2 ambiguous held for a human), findings raised, awaiting approval.
- Multi-step invoice/payment creation uses compensating rollback, not a single interactive database transaction. The Muse action contract exposes batched writes for approval posting but no interactive transaction scope. Production use requires a transactional backend and concurrency-safe allocation constraint.

## Google Gemini + Document AI pass (2026-12-12)

- Runtime secret mechanism investigated: the Muse SDK server contract exposes
  no env/secret-store API on `Ctx`; configuration is read from server process
  environment variables injected by the hosting environment (Secret Manager in a
  standalone deployment). Secrets never reach the client, DB, logs or exports;
  public status exposes only configured/missing names, model, project, location
  and processor-ID last 4.
- `server/src/engine/google.ts`: Gemini (Generative Language API, `x-goog-api-key`
  header, JSON mode + strict local validation, guardrail system instruction) and
  Document AI (`{location}-documentai.googleapis.com/v1/.../processors/{id}:process`,
  service-account RS256 JWT → OAuth access token, cached). Timeout + bounded
  retry on 429/5xx; error sanitization redacts keys/tokens/private keys.
- Wiring: `extractDocument` pipeline Document AI → Gemini → runtime inference →
  deterministic, with provider/provenance/entities persisted in the extraction
  record; `runWorkflow` classification Gemini-first when configured;
  `explainFinding` action + UI; `testIntegration` performs real health checks
  for Google connectors and records connected/error + last success/error.
- Honesty: with no credentials every Google function throws not-configured
  before any network access (unit-tested); "connected" requires a real
  successful call. No live Google call was made in this pass (no key/processor
  provided); tests are fixture-based and labelled as such.
- Tests: 54 pass / 0 fail (39 engine + 15 Google), 208 assertions.
  Full setup and limitations: GOOGLE-INTEGRATION.md.

## Gemini key connected + live verification (2026-12-12, later same day)

- Muhammad connected his Gemini API key through Muse secure storage as the
  `custom.gemini` connector (host `generativelanguage.googleapis.com`,
  placement `custom_header:x-goog-api-key`). The key value never entered chat,
  code, the database, logs or exports.
- Real live calls through the agent-side connector helper:
  `gemini-2.5-flash` → HTTP 404 "no longer available to new users … use
  models/gemini-3.5-flash-lite"; `gemini-3.5-flash-lite` generateContent →
  exactly "FinPilot Gemini live" (totalTokenCount 12, confirmed twice);
  structured extraction on a sample PKR invoice → vendor, invoice_number,
  invoice_date, currency, subtotal, tax_amount, total_amount, confidence 1.0.
- Default model updated everywhere to `gemini-3.5-flash-lite`
  (`DEFAULT_GEMINI_MODEL` in `server/src/engine/google.ts`, `.env.example`,
  UI fallback copy, docs, test fixture). No default that 404s remains; the
  two remaining `gemini-2.5-flash` mentions are comments documenting the 404.
- Connector-access investigation: the SDK server contract (`Ctx` =
  db/blobs/viewer/agent/inference/tool/emit/invalidateQueries/
  executePrivileged) exposes no connector, credential, env or secret API —
  grep of the SDK type definitions for connector/credential/secret is empty.
  There is therefore no legitimate supported path for an action to use the
  Muse-stored `custom.gemini` credential synchronously. Shelling out from
  artifact code to the agent-side connector helper was rejected: machine-
  specific path, bypasses capability declaration, breaks shared/standalone
  deployments. `ctx.agent.spawnTask` is an async agent loop, unsuitable for
  the synchronous extraction pipeline / Test button, and was not wired in.
- Honest state, stated in UI/docs/Test-button message: Gemini credential
  connected in Muse and live-verified externally (model + date + sample
  extraction above); in-app adapter remains `credentials_required` until
  `GEMINI_API_KEY` is set in the server environment of a deployment, at which
  point the existing adapter/Test/extraction pipeline make real calls with no
  code change. Document AI remains credentials-required (no processor ID or
  service account yet). The in-app Test button claims a live call only when
  it actually made one.
