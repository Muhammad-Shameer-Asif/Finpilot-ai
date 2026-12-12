# FinPilot — Google Gemini + Document AI Integration

Date: 2026-12-12 · Status: **Gemini key connected in Muse secure storage and
live-verified externally; in-app adapter credentials-required via server env
var; Document AI credentials-required** (see "Live verification evidence" and
"What is live vs credentials-required" below).

## Architecture

```
Document upload ──► 1. Google Document AI (Invoice Parser)   [if configured]
                    2. Google Gemini structured extraction   [if configured]
                    3. Muse runtime LLM layer                [fallback, not Google]
                    4. Deterministic text fallback           [last resort]
                         │  every result labelled with provenance + confidence
                         ▼
              Deterministic validation (arithmetic checks, date/total presence)
                         ▼
              Human review workspace ──► pending transaction ──► draft journal
                         ▼
              Human approval gate (exact-resource) ──► posted ledger
```

**Gemini reads and reasons, the deterministic engine calculates, a human
approves.** Gemini is used for structured document extraction, instruction
classification (which departments a request needs) and plain-language findings
explanation. It never calculates accounting/tax amounts, posts journals, or
approves anything — the system instruction says so and, more importantly, no
code path lets it: amounts are validated by deterministic code, journals are
built by the accounting engine, and posting requires the human approval gate.

Document AI closes the previous "scanned PDFs route to human review" gap when
configured: the Invoice Parser OCRs scanned PDFs/images and returns entities
(supplier, invoice number, date, totals, tax, line items) with per-entity
confidence, mapped into the existing document-review workspace. The original
file and its SHA-256 hash are preserved as evidence either way. Missing
dates/totals stay missing and route to human review — never invented.

Implementation: `server/src/engine/google.ts` (adapters, config, validation,
service-account OAuth via RS256 JWT → access token, timeout + bounded retry,
error sanitization), wired in `server/src/actions.ts`
(`extractDocument`, `runWorkflow` classification, `explainFinding`,
`testIntegration` real health checks). Connector status lives in the existing
registry (`server/src/engine/integrations.ts`) and is shown in
Reports & Integrations → "Google Cloud — Gemini + Document AI".

## Honest status model

| Status | Meaning |
|---|---|
| `credentials_required` | Server-side config missing. **No Google API call is made.** UI lists the missing variable names. |
| `configured_unverified` | Credentials present, but no successful API call has verified them yet. |
| `connected` | A real Google API call succeeded (health check or extraction/classification). Last-success time shown. |
| `error` | Configured, but the last real API call failed. Sanitized error shown (never credentials). |

The Muse runtime LLM layer is **not** Google and does not use GCP credits;
it remains the labelled fallback so the demo works with zero Google config.

## Configuration (server-side only)

The Muse artifact runtime exposes **no secret-store or connector-credential
API** on the action context (checked against the SDK server contract: `Ctx`
has db/blobs/viewer/agent/inference/tool/emit/invalidateQueries/
executePrivileged — no connector, credential, env or secret member; a grep of
the SDK type definitions for connector/credential/secret returns nothing).
Configuration is therefore read from **server process environment variables**,
injected by the hosting environment. In a standalone deployment these come
from Google Secret Manager / the host's secret store. Secrets are never
accepted from the frontend, stored in the database, logged, or included in
exports. `.env.example` lists empty placeholders only.

**Muse-stored Gemini key (2026-12-12):** Muhammad connected his Gemini API key
through Muse secure storage as the `custom.gemini` connector (host
`generativelanguage.googleapis.com`, placement `custom_header:x-goog-api-key`).
That credential is usable by Muse's agent-side helper, and real calls through
it are verified below — but the artifact runtime offers actions no supported
way to read or use a Muse-stored connector credential. Shelling out from
artifact code to the agent-side connector helper would embed a machine-specific
path, bypass capability declaration, and break in any shared/standalone
deployment, so it is deliberately not done. The legitimate in-app path remains
`GEMINI_API_KEY` in the server environment of a deployment; the moment it is
set, the existing adapter, Test button and extraction pipeline make real calls
with no code change.

| Variable | Secret? | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | **Yes** | Gemini API key from AI Studio, created under the event project, restricted to the Gemini API |
| `GEMINI_MODEL` | No | Optional, default `gemini-3.5-flash-lite` (`gemini-2.5-flash` returns 404 for new users — verified live, see below) |
| `GOOGLE_CLOUD_PROJECT` | No | GCP project ID (shareable) |
| `GOOGLE_CLOUD_LOCATION` | No | Document AI location, default `us` (shareable) |
| `DOCUMENT_AI_PROCESSOR_ID` | No | Invoice Parser processor ID (shareable; UI shows last 4 only) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | **Yes** | Full service-account key JSON, or use the two variables below |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | No | Service-account email (alternative to JSON) |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | **Yes** | PKCS#8 PEM private key (alternative to JSON; `\n` escapes accepted) |

## GCP setup steps (for Muhammad)

1. **Check your credits first:** Google Cloud Console → Billing → **Incentives**
   — note the BuilderSpace credit amount and expiry date. Then Billing →
   **Budgets and caps** → set a budget alert so credits cannot silently burn.
2. Confirm the event project (the one linked to the "GDP Event Credit:
   BuilderSpace" billing account) is selected for everything below, so usage
   bills against the event credits.
3. **Enable APIs** (APIs & Services → Enable APIs): *Generative Language API*
   (Gemini), *Document AI API*. (Vertex AI is the enterprise alternative for
   Gemini; this integration uses the Gemini API key path, which is simpler
   and bills to the same project.)
4. **Gemini key:** done — created in the event project, restricted to the
   Gemini API, connected through Muse secure storage (`custom.gemini`) and
   live-verified 2026-12-12. For a standalone deployment, store the same key
   only as the server-side `GEMINI_API_KEY` secret. **Never paste it in chat,
   the app, or GitHub.**
5. **Document AI processor:** Console → Document AI → Create Processor →
   **Invoice Parser** → choose a location (`us` or `eu`) → note the
   **processor ID**, project ID and location (these three are non-secret and
   safe to share).
6. **Service account:** IAM & Admin → Service Accounts → create one for
   FinPilot → grant **Document AI API User** (`roles/documentai.apiUser`) →
   create a JSON key. Store the JSON only as the server-side
   `GOOGLE_SERVICE_ACCOUNT_JSON` secret. Prefer Secret Manager in production;
   rotate/delete the key after the event.
7. Set the environment variables in the server hosting environment, restart,
   then open FinPilot → Reports & Integrations → **Test connection** on each
   Google card. That makes a real, near-zero-cost health-check call (Gemini
   model metadata / Document AI processor fetch — no generation, no per-page
   charge) and flips the card to `connected` only if Google responds.
8. Upload a scanned invoice PDF in Clients & Documents and confirm the
   document shows "Extracted by Google Document AI …" provenance.

## Cost / credit caution

- Health checks are metadata reads (no generation/per-page cost).
- Gemini extraction/classification bills per token; Document AI Invoice
  Parser bills per page. Both are small at demo scale, but the credit amount
  and expiry are **not yet confirmed** — check Incentives and keep the budget
  alert on. FinPilot makes Google calls only on explicit user actions
  (upload, workflow run, explain, test) — no background polling.

## Live verification evidence (2026-12-12)

Real calls made through the Muse `custom.gemini` connector (key in Muse
secure storage, never exposed to code, chat or logs):

- `gemini-2.5-flash` generateContent → **HTTP 404**: "This model
  models/gemini-2.5-flash is no longer available to new users. Please update
  your code to use models/gemini-3.5-flash-lite." The default model everywhere
  (code, `.env.example`, UI, docs, tests) is therefore
  **`gemini-3.5-flash-lite`**.
- `gemini-3.5-flash-lite` generateContent → success, returned exactly
  "FinPilot Gemini live", usage totalTokenCount 12. (Re-confirmed with a second
  identical call during this update.)
- `gemini-3.5-flash-lite` structured extraction on a sample PKR invoice →
  success, JSON with vendor, invoice_number, invoice_date, currency, subtotal,
  tax_amount, total_amount and confidence 1.0.

These calls prove the key, project billing path and model work. They were made
**externally** (agent-side connector helper), not by the in-app Test button —
the app says so plainly and does not claim them as in-app calls.

## What is live vs credentials-required

- **Live-verified externally:** Gemini API key connected in Muse secure
  storage; real generateContent + structured invoice extraction with
  `gemini-3.5-flash-lite` on 2026-12-12 (evidence above).
- **Live now in-app (no server env credentials):** full FinPilot demo
  unchanged; extraction via runtime LLM/deterministic fallback with honest
  provenance; Google cards show `credentials_required` with missing variable
  names, the external-verification note and setup steps; scanned PDFs route to
  human review. The in-app Test button makes no Google call in this state and
  says so.
- **Implemented and unit-tested, awaiting server env config:** Gemini
  extraction / classification / explanation and Document AI processing code
  paths, including OAuth, retry/timeout, schema validation and entity mapping.
  Unit tests use fixture payloads built from Google's published API shapes,
  labelled as fixtures.
- **Document AI:** still credentials-required — no processor ID or service
  account yet.
- **To go live in-app:** set `GEMINI_API_KEY` (the same restricted key, via
  the deployment's secret store — never chat/frontend/GitHub) in the server
  environment; for Document AI also supply the non-secret project ID, location
  and processor ID plus the service-account JSON through secure server-side
  storage only.

## Ask Gemini bar (Command Center)

The **Ask Gemini** search/ask bar sits at the top of the Financial Command
Center, above the AI command panel, with suggested-question chips and a
session conversation history (clear + copy per answer). It answers questions
about the selected client from a grounded context pack built by the
deterministic engine (trial balance, KPIs, pending approvals, open findings,
tax estimate breakdown, bank-rec status, AP/AR aging, deadlines). The model
only explains those figures and cites the ones it used; it never calculates
amounts, posts journals, approves, pays or files — mutating requests
("approve all journals", "file the tax return") are refused deterministically
before any LLM call and routed to the Approval Center. Every ask is
audit-logged (truncated question, provider, client).

Provider routing, with an honest provenance badge on every answer:

1. `GEMINI_API_KEY` set in the server environment → real Gemini
   `gemini-3.5-flash-lite` call, badge "Answered by Gemini
   (gemini-3.5-flash-lite)".
2. Not configured (current hosted runtime — it cannot read the Muse-stored
   `custom.gemini` key, live-verified externally 2026-12-12) → runtime LLM
   fallback, badge "Answered by runtime LLM fallback (not Google) — Gemini
   key verified in Muse, set GEMINI_API_KEY in deployment for in-app Gemini".
   Fallback output is never labelled as Gemini.
3. Both unavailable → deterministic summary from the context pack, labelled
   as such.

## Remaining limitations

- Document AI online processing only (single document, ≤6 MB app limit);
  batch processing via Cloud Storage is a roadmap item.
- Gemini via API key (Generative Language API), not Vertex AI IAM; migrating
  to Vertex AI is a config/adapter change, named as production path.
- No Cloud Run/Firestore migration in this pass — hosting/database unchanged
  to protect the stable demo. Production path: Cloud Run + Cloud SQL/
  Firestore + Firebase Auth + Secret Manager + BigQuery for FP&A.
- Extraction confidence is the provider's/model's own score; deterministic
  arithmetic validation and human review remain mandatory.
