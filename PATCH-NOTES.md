# FinPilot — Final Engineering Patch Notes

Date: 2026-12-12

## What changed in this source export

1. AP/AR invoices now create a pending transaction and a balanced draft general-ledger journal. The invoice only becomes an open aging item once the exact journal approval posts.
2. AP/AR payments now create an explicit pending allocation, settlement transaction, draft journal and approval. Receivable collections debit cash/bank and credit AR; payable settlements debit AP and credit cash/bank. Invoice paid amount changes only after the settlement journal is approved.
3. Pending allocations reserve invoice capacity through a conditional SQL update before settlement records are created. Concurrent requests cannot reserve more than the remaining invoice balance; approval converts the reservation to paid amount, while rejection releases it.
4. Legacy invoices that have no posted source transaction are preserved for historical aging but cannot accept new payment allocations until reconciled/re-entered.
5. Automatic bank matching now considers posted transactions only. Manual matching rejects pending/draft transactions and deposit/withdrawal direction mismatches.
6. Audit sample population is restricted to posted ledger transactions. Forecast, budget actuals, category analysis, WHT, anomaly scoring and vendor concentration exclude customer/supplier settlements and internal transfers from P&L activity.
7. Income/expense transaction type mismatches are refused. CSV import does not accept AP/AR settlement types without an invoice reference.
8. Unspecified payment method `other` is rejected instead of silently selecting the bank ledger account.
9. Document-review state changes are rolled back if audit logging fails; the approval audit entry is recorded only after the document status update succeeds.
10. Added migrations `drizzle/0005_ap_ar_posting_and_workflow_integrity.sql` and `drizzle/0006_ap_ar_concurrent_allocation_reservations.sql` and regression cases in `server/src/engine/engine.test.ts`.

## Financial behavior notes

- New invoices use `taxClass: unassessed` and do not invent a sales-tax split. Tax treatment needs review before use in an actual tax filing.
- Payment methods map cash to Cash in Hand (1000); bank and cheque map to Bank (1010).
- AP/AR invoice and payment flows still require human approval. These actions do not autonomously post entries.
- Existing allocations are migrated as `posted` to preserve historical invoice `paid_amount` values.

## Verification performed

- Applied all six SQLite migrations in order to a fresh database.
- Checked TypeScript syntax for edited files using TypeScript transpilation.
- Strict-checked `server/src/engine/accounting.ts` independently.
- The 39-case Bun test suite was executed in Muse after this patch was applied to the live artifact: **39 pass / 0 fail / 142 expect() calls** (`bun test server/src/engine/engine.test.ts`). TypeScript `tsc --noEmit` passes for both server and client, and the Muse build succeeds with migrations 0005/0006 applied.
- Live AP/AR loop tested in Muse (2026-12-12): in the artifact sandbox, a PKR 100,000 customer invoice was created as `pending_approval` with a draft journal (Dr Accounts Receivable 1100 / Cr Service Revenue 4020), excluded from AR aging and the trial balance, bound to an exact-resource approval; allocating against it before approval was refused, and the internal agent role was refused approval (agents cannot approve their own work). Because sandbox/probe viewers are that restricted agent role, the human-approval half was verified with an integration harness driving the real action handlers as a human owner against a temp DB with all six migrations (40/40 checks): invoice approval opens the invoice and balances the trial balance; a PKR 40,000 partial allocation reserves capacity without moving `paid_amount`; a PKR 70,000 over-allocation against the reserved balance is refused; rejecting a PKR 10,000 allocation releases its reservation; approving the settlement moves `paid_amount`, aging, bank and AR correctly without inflating revenue; the supplier/AP side (PKR 50,000 rent bill, cash payment) posts Dr expense / Cr AP then Dr AP / Cr Cash and settles to zero. Note: the harness shimmed `db.batch` sequentially (bun-sqlite has no batch); in the Muse runtime approval posting uses the atomic batch. Full monthly close regression in the sandbox: 14 steps, trial balance ties at PKR 28,300,800, 6 draft journals PKR 1,661,530, 8 bank matches, awaiting approval.

## Remaining limitations

- Multi-step invoice/payment creation uses compensating cleanup, not one database transaction. Concurrent over-allocation is blocked by a conditional SQL reservation update and a unique allocation-to-journal index. The complete multi-step workflow still needs a transactional database backend for production.
- This is still a single-workspace prototype. Do not use it for live company books, official tax filings, or statutory audit decisions without production security, tested integration, professional tax/accounting validation and a controlled database deployment.

## Google Gemini + Document AI integration (2026-12-12)

- Added `server/src/engine/google.ts`: Gemini structured extraction, instruction
  classification and findings explanation; Document AI Invoice Parser processing
  with service-account OAuth (RS256 JWT), entity mapping with per-entity
  confidence; timeout + bounded retry; sanitized errors; strict local validation.
- Extraction pipeline: Document AI (files) → Gemini → runtime LLM → deterministic
  fallback, each labelled with provenance on the document. Gemini never calculates,
  posts or approves; deterministic validation + human approval unchanged.
- Connector registry now 15 entries; Google cards in Reports & Integrations show
  honest status (`credentials_required` / `configured_unverified` / `connected`
  only after a real API call / `error`), missing variable names, last success/error,
  and setup steps. Test status makes a real health-check call when configured.
- No credentials were available in this pass, so **no live Google API call was
  made**; 15 new fixture-based tests in `server/src/engine/google.test.ts`
  (54 total, all passing). Setup: GOOGLE-INTEGRATION.md.
