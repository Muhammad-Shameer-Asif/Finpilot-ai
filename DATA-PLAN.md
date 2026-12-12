# Data Plan

## Context provenance
- `Use realistic sample client data to demonstrate workflows, but explicitly label it as sample data.` (verbatim request; seed is labeled SAMPLE in UI, user can add real clients/transactions and delete sample)
- `Tax calculations must be performed by a deterministic calculation engine using versioned, validated rules, not by an LLM guessing numbers.` (verbatim; all money math in server code with integer paisa, LLM only extracts/interprets)
- `If a public API is unavailable, build a connector interface and a clearly labeled simulation mode.` (verbatim; FBR/SECP/bank connectors are labeled Sandbox — no fake success)
- `Never present a statistical anomaly as proven fraud.` (verbatim; forensic findings carry confidence + 'not proof' wording)
- Hackathon context from memory: BuilderSpace Dec 12 2026, rubric weights Google/tech + live demo; therefore one-click full-close demo loop above the fold.

## Tested sources
### ctx.inference.complete (provider-independent LLM layer)
**Used by**: interpretInstruction, extractDocument
**Test command**: `bun /opt/muse/assets/spaces/ts-runtime/dist/probe-ctx.js < /tmp/probe-fin.ts` extracting vendor/total/date from invoice text with zod schema
**Sample output**: `{"vendor":"ABC Traders","total":125000,"date":"2026-11-05"}`
**Processing**: Schema-validated extraction only; deterministic fallback parser if inference fails; extracted values never post without approval.

## Long-term data behavior
- **Refresh policy**: No external live data; FBR/SECP sandbox only. No cron.
- **Growth**: Clients, transactions, journals, documents, workflows, approvals, findings, deadlines persist in ctx.db; sample seed idempotent (only when empty), deletable.
- **Ordering**: Workflows/findings newest first; ledger chronological; deadlines by due date.
- **Time semantics**: Transaction dates are calendar dates (PKT business dates); created_at instants rendered viewer-local.

## Rejected approaches
- **Tried**: Next.js/FastAPI/LangGraph/Postgres stack from prompt
  **Why rejected**: Artifact runtime is React+TypeScript actions+Drizzle; same modular architecture implemented inside it (orchestrator, tool registry, deterministic engine as separate server modules in one actions file). Honestly reported in UI architecture panel.
- **Tried**: Live FBR/SECP APIs
  **Why rejected**: No authorized credentials; labeled sandbox adapters per request instruction 6.

## Engineering corrections (2026-12-12)
- Runtime viewer identity inspected in SDK server contract: local/peer/share viewer, no org membership API → single-workspace prototype, owner/editor-gated sensitive actions, actor IDs in audit log.
- Approvals bind exact journal/tax-calculation IDs; conditional transitions; idempotency keys/fingerprints.
- Formula corrections: current ratio (current assets/liabilities), DSO (30-day credit sales), manual entries settle via Cash 1000, period-scoped P&L. Sample TB and sales-tax net unchanged.
- Tax output relabeled unverified estimate with breakdowns; no new rates invented.
- Bank statement import separate from transactions; document originals stored with SHA-256; reports use complete queries with CSV injection protection.
- Full report: ENGINEERING.md. Tests: server/src/engine/engine.test.ts (14 passing).

## Master engineering pass (2026-12-12)
- No new external sources. PDF extraction, ML baseline, connector registry are local deterministic code; tax rules remain unverified estimates; FBR/SECP/ERP remain sandbox/credentials-required.

## Final AP/AR patch applied live (2026-12-12)
- Source: user-uploaded `finpilot-final.zip` (AP/AR posting/workflow integrity, migrations 0005/0006). Applied to live artifact; professional UI preserved. One import fix: invoice description input spreads FIELDS.createInvoice.description.
- Verified in Muse: bun test 39/39 pass (142 assertions), tsc clean server+client, build applies 0005/0006, sandbox AP/AR pending/guards, owner-handler integration harness 40/40 for approval/allocation/rejection/over-allocation/AP loop, full-close regression 14 steps TB PKR 28,300,800. Details in PATCH-NOTES.md / ENGINEERING.md.

## Google Gemini + Document AI integration (2026-12-12)
- User chose Gemini + Document AI integration for BuilderSpace Google-ecosystem marks; he has a "GDP Event Credit: BuilderSpace" billing account ($0 spent at screenshot), credit amount/expiry unconfirmed, and has NOT provided a Gemini key, service account, or processor ID.
- Implemented server-side adapters (engine/google.ts) with honest credentials-required fallback; no live Google API call made or claimed. API shapes verified via web search of Google API documentation summaries (Gemini v1beta generateContent + x-goog-api-key; Document AI regional :process endpoint + OAuth bearer). Runtime has no secret-store API on Ctx, so config is server env vars; see GOOGLE-INTEGRATION.md.

## Gemini key connected + model correction (2026-12-12)
- Muhammad connected his Gemini API key via Muse secure storage (custom.gemini connector). Live-verified externally with real calls: gemini-2.5-flash 404 (no longer available to new users; API recommends gemini-3.5-flash-lite), gemini-3.5-flash-lite generateContent OK ("FinPilot Gemini live", 12 tokens, twice), structured sample-invoice extraction OK (all fields, confidence 1.0).
- Default model changed to gemini-3.5-flash-lite everywhere (code constant, .env.example, UI, docs, tests).
- Investigated artifact access to the Muse-stored connector credential: SDK Ctx has no connector/credential/secret API (verified in server-contract types), so no legitimate in-app path exists; in-app adapter stays credentials-required via server env GEMINI_API_KEY, stated plainly in UI/docs. Document AI still credentials-required.

## Ask Gemini bar (2026-12-12)
- User asked where the Gemini search/ask bar is; none existed (Gemini was backend extraction/classification/explanation only). Added prominent Ask Gemini panel at top of Command Center + askGemini action grounded in a deterministic context pack (engine/ask.ts). Provider routing: Gemini gemini-3.5-flash-lite only when GEMINI_API_KEY is in server env (labelled as Gemini); otherwise runtime LLM fallback labelled "not Google" with the Muse-verified-key note; otherwise deterministic summary. Mutating chat requests refused deterministically; asks audit-logged. No new external source; tests 62/62.

## Professional PDF invoices & reports (2026-12-12)
- User reported downloads arriving as .txt and asked for a beautiful professional PDF invoice.
- New deterministic PDF writer (engine/pdfdoc.ts, no external service): per-invoice PDF download in AP/AR subledger (downloadInvoicePdf action), PDF Report card now a designed trial-balance + P&L PDF, and every non-CSV report downloads as PDF instead of .txt. Ledger/Excel exports stay CSV.
- Invoice PDF: navy/blue FinPilot header, status pill (pending approval/open/partial/paid/overdue), billed from/to, line item, subtotal, tax shown as not assessed (no invented split), total, amount paid, balance due, amount in words (lakh/crore), payment terms, sample-data label. Amounts only from stored records.
- Tests 76/76 (14 new PDF tests: magic bytes, filename/mime, totals/balance, sample label, no invented tax, escaping, pagination).

## Agent output visibility (2026-12-12)
- User screenshot: AI Audit badge "Completed" but all 9 specialist roles "Idle", output not findable. Root cause: workflow steps recorded under department-agent name, never mapped to roles; dept status read only the newest workflow overall.
- Fix: server/src/engine/outputs.ts assembles per-department/per-role outputs from stored workflow steps (explicit role on new steps, action-text parse for legacy), findings, and deterministic ledger facts; getState returns agentOutputs + outputFacts. Dept status = department's own latest workflow.
- UI: clickable role cards (real status + one-line result) and an "Agent output — latest workflow" panel under the roles on all six department pages. Audit panel: risk assessment with reasons, sampling method/list, evidence status, ledger verification, internal-control observations, testing exceptions, structured working paper with PDF download (audit_paper report now uses the same structured text). Not-run and no-output (e.g. no posted transactions) states are explicit.
- No new external source; all figures from stored records. Tests 86/86 (10 new output-assembly tests).
