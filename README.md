<<<<<<< HEAD
# FinPilot — Autonomous AI Accounting, Tax, Audit & Financial Intelligence

Pakistan-first finance workforce: 1 orchestrator + 6 department agents (50 specialist role labels map onto their tools — not 50 independent LLM agents),
deterministic calculation engine (LLM never calculates), human approval gate, audit trail.

## Run
Built as a Muse web artifact (React + TypeScript server actions + Drizzle/SQLite).
Open the FinPilot artifact; from the empty state, seed the labeled SAMPLE workspace or add a real client (reads never mutate).
Delete sample in Clients & Documents; add real clients with isolated books.

## Architecture
Instruction -> Orchestrator -> Department agents -> Tool layer -> Deterministic engine
(double-entry, ledger, trial balance, statements, versioned PK tax rules, forecast)
-> Independent validation -> Human approval -> Sandbox integrations (FBR/SECP) -> Reports.

LLM layer is provider-independent (extraction/interpretation only, schema-validated).
Google Gemini + Document AI adapters are implemented (server/src/engine/google.ts),
default model `gemini-3.5-flash-lite` (`gemini-2.5-flash` 404s for new users).
The Gemini API key is connected in Muse secure storage and was live-verified
externally on 2026-12-12 (real generateContent + structured invoice extraction);
the artifact runtime cannot read Muse-stored credentials, so the in-app Gemini
adapter and Document AI OCR activate when server-side env credentials are
configured in a deployment — until then status is honestly
`credentials_required`, the runtime LLM layer is the labelled fallback, and no
in-app Google call is made or claimed. See GOOGLE-INTEGRATION.md for evidence
and setup.
FBR/SECP/bank connectors are labeled sandbox adapters until authorized credentials connect —
FinPilot never fakes a filing or submission.

## Honest scope
Working: accounting close, exact-resource approvals, bank-statement import + reconciliation (auto + manual), period statements, AP/AR aging, tax estimates with breakdowns + sandbox filing pack,
audit/forensic findings, FP&A forecast/scenarios, compliance calendar, document extraction
(text + invoice photo), CSV import, downloadable reports, approvals, audit log.
Sandbox/adapter: live FBR IRIS submission, SECP filing, bank APIs, ERP sync.
Statutory audit opinion remains with licensed auditors. Anomalies are flags, not proof of fraud.
Verify tax rules against the current Finance Act before filing (rules are editable in AI Tax;
all tax output is an unverified estimate, not a filing calculation).
Single-workspace prototype: the runtime provides viewer identity but no organization
membership API — not production multi-tenancy. See ENGINEERING.md for the full audit report.
**Ask Gemini** bar (top of the Command Center): ask questions about the selected client; answers are grounded in a deterministic context pack (trial balance, KPIs, approvals, findings, tax estimate, bank rec, aging, deadlines), cite the figures used, and carry an honest provenance badge — real Gemini `gemini-3.5-flash-lite` when `GEMINI_API_KEY` is set in the server environment, otherwise a clearly labelled runtime-LLM fallback (not Google), otherwise a deterministic summary. It explains only: it cannot post, approve, pay or file, and refuses such requests. See GOOGLE-INTEGRATION.md.
Tests: `bun test server/src/engine/` — executed in Muse: 76/76 pass (39 engine + 15 Google fixture + 8 Ask Gemini + 14 PDF invoice/report tests), 306 assertions; `tsc --noEmit` clean for server and client; Muse build succeeds. See ENGINEERING.md and PATCH-NOTES.md for the implemented safeguards and remaining limitations.

## Master engineering pass (Dec 12, 2026) — included in this export

See ENGINEERING.md for the full completed / partial / not-implemented report.

- Closed-period approval blocking, fail-closed permission matrix (agents can never approve), atomic approval/posting batches with compensating cleanup for multi-step writes, client-scoped idempotency, pure-read getState, searchable audit log with correlation IDs.
- Explicit transaction types, evidence-based input tax, AP/AR invoices and payment allocations linked to draft/approved ledger journals, confidence-scored bank matching with ambiguity protection.
- Unknown-registration tax fix, separate personal/company liabilities.
- Real PDF text extraction + document review workspace; scanned PDFs routed to human review (Google Document AI OCR path implemented, credentials-required — see GOOGLE-INTEGRATION.md).
- Real audit sampling, transparent statistical anomaly baseline with model card (no trained ML claimed), FP&A budgets/variance, compliance recurrence/assignee/checklist/evidence, 15-connector honest registry (incl. Google Gemini + Document AI).
- Server-side ledger pagination/search, theme persistence, dynamic dates.
- Tests: 39 unit tests — executed in Muse after applying the final AP/AR patch to the live artifact: 39/39 pass (142 assertions), typecheck and build clean. The interactive AP/AR invoice → approval → partial allocation → approval loop, rejection releasing the reservation, and over-allocation refusal were also tested live (see PATCH-NOTES.md).
- Remaining limits: single-workspace prototype (runtime has no org API), tax remains unverified estimates, FBR/SECP/ERP sandbox/credentials-required.

## Latest accounting integrity pass (Dec 12, 2026)

- New AP/AR invoices create a matching draft general-ledger journal and remain pending until the exact journal is approved.
- Invoice payments create explicit pending allocations, settlement transactions, draft journals and approval records. Paid amounts and aging reduce only after that settlement journal is approved.
- Bank reconciliation only auto-matches posted ledger transactions; manual matches reject deposit/withdrawal direction mismatches.
- Audit sampling and FP&A calculations use posted ledger entries and keep customer/supplier settlements and internal transfers out of P&L activity.
- Transaction types are checked against income/expense direction. Unlinked receipt/payment imports are refused instead of silently creating a disconnected subledger.
- Migrations `0005_ap_ar_posting_and_workflow_integrity.sql` and `0006_ap_ar_concurrent_allocation_reservations.sql` add approval state, journal/transaction references and database-level capacity reservations for concurrent payment allocations.

See `PATCH-NOTES.md` for exact behavior and verification limits.

## GitHub upload

This folder is the clean source export for GitHub — no node_modules, no app.db, no dist, no audits.

```
unzip finpilot-final.zip
cd finpilot-final
git init
git add .
git commit -m "FinPilot - Autonomous AI Accounting, Tax, Audit & Financial Intelligence"
git branch -M main
git remote add origin https://github.com/<your-username>/finpilot.git
git push -u origin main
```

Create the empty `finpilot` repo on GitHub first.

## Standalone run (outside Muse)

As built, this runs as a Muse full-stack artifact. Two dependencies in `package.json` are Muse-only `file:` packages:

- `@hatch/space-sdk`
- `lucide-react` (file: tgz)

To run standalone:
1. `bun install`
2. Replace `lucide-react` file: dep with `lucide-react: latest` from npm.
3. Replace `@hatch/space-sdk/client` in `client/src/api.ts` / `main.tsx` with a plain `fetch('./actions')` RPC wrapper and a plain `QueryClient` from `@tanstack/react-query`.
4. Replace `client/build.mjs` `buildClient()` with Vite / esbuild, or `bun build ./src/main.tsx --outdir=dist`.
5. Wrap `server/src/actions.ts` in Express / Fastify / Bun.serve with a `POST /actions` endpoint, backed by SQLite via Drizzle (`drizzle/*.sql`). Seed with the sample workspace.

The core logic judges care about is in `server/src/actions.ts` and `server/src/engine/` — deterministic double-entry, ledger, trial balance, bank reconciliation, versioned PK tax rules, forecasting, audit/forensic findings — plain TypeScript + SQLite, no Muse dependency.
=======
# Finpilot-ai
AI finance workforce for Pakistani SMEs: accounting, tax, audit, forensic and compliance agents. The LLM reads and explains, deterministic code calculates, and a human approves.
>>>>>>> 9315f03585cf219291eff9c873201b14e73879a7
