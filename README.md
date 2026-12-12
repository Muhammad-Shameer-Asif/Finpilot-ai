# FinPilot AI

**An autonomous AI finance department for Pakistani SMEs.**

> **Gemini reads and reasons. Our engine calculates. A human approves.**

FinPilot does the daily finance work that normally needs an accountant, tax consultant, auditor and finance analyst — then stops and asks a human before anything important is posted, paid or filed.

Built for **BuilderSpace 2026** (GDGoC IST × GDG Islamabad) by **Muhammad Shameer Asif**, BS AI student at SZABIST.

---

## The problem

Most Pakistani small businesses run finance on Excel sheets, paper invoices, WhatsApp photos and a part-time accountant.

- Month-end closing takes days
- Bank reconciliation is done by hand
- Tax deadlines are easy to miss
- Duplicate payments and missing documents are found too late
- Nobody can quickly answer: *"Is this number correct, and where did it come from?"*

Normal accounting software only records what a human types. **FinPilot does the work, checks itself, explains itself, and asks for approval.**

## What FinPilot does

One instruction — **Run Full Close** — starts 14 agent steps across six departments:

| Department agent | What it does |
|---|---|
| **Accounting** | Records transactions, drafts journals, reconciles the bank, manages invoices and payments, prepares trial balance and financial statements |
| **Tax** | Calculates sales, income and withholding tax estimates with full breakdowns and prepares the filing pack for approval |
| **Audit** | Samples transactions, checks evidence, finds duplicates, missing documents and errors, and writes a working paper |
| **FP&A** | Makes budgets, forecasts cash flow and profit, and explains budget-vs-actual differences |
| **Compliance** | Tracks deadlines, checklists, required documents and filing preparation |
| **Forensic** | Detects suspicious patterns like duplicate payments, unusual amounts and vendor concentration |

Every agent task shows **visible output**. Click *Risk Assessment* and you see the risk level and the reasons. Click *Audit Documentation* and you see the working paper, downloadable as PDF.

## How it works

```text
User instruction
      ↓
Orchestrator  (1 orchestrator + 6 department agents)
      ↓
Department agents use tools
      ↓
Deterministic financial engine  ← every calculation happens here
      ↓
Independent validation
      ↓
Human Approval Center  ← a human approves before posting / paying / filing
      ↓
Reports (professional PDF invoices, trial balance, P&L, aging, audit paper)
```

### The trust design

- **The LLM never calculates.** Gemini extracts, classifies and explains. Balances, debit/credit, tax and journal amounts are calculated by deterministic code.
- **Agents can never approve their own work.** Only an authorized human can approve, and this is enforced in the backend, not just hidden in the UI.
- **Approving one journal posts only that journal** — atomically and idempotently. Replaying an approval changes nothing.
- **Closed periods are protected.** A draft created in an open period cannot be posted after the period is closed.
- **Invoices and payments are linked to the ledger.** An invoice enters aging only after its journal is approved. A payment reduces the balance only after its settlement journal is approved. Concurrent payments cannot over-allocate an invoice.
- **Bank matching is careful.** Only posted transactions match, direction is checked, and ambiguous matches wait for a human.
- **Documents are evidence.** Originals are stored with a SHA-256 hash, extraction shows confidence, and missing dates or totals are never invented.
- **Everything is logged.** Actor, action, client, timestamp and correlation ID in a searchable audit trail.

## Ask Gemini

At the top of the Financial Command Center there is an **Ask Gemini** bar. Ask things like:

- *"What tax is due and why?"*
- *"Which approvals are waiting?"*
- *"Explain this duplicate payment in simple Urdu/English."*

Answers are grounded in the selected client's real figures and cite the numbers used. Ask Gemini explains only — it cannot post, approve, pay or file, and it refuses such requests.

## Google integration

- **Gemini** (`gemini-3.5-flash-lite`) is integrated server-side for document extraction, classification and explanation. The API key was connected securely and **live-verified with real calls** on 12 Dec 2026, including structured invoice extraction.
- **Document AI** adapter is built for scanned PDF / invoice OCR into human review.
- Deployment path: **Google Cloud Run + Secret Manager** (`GEMINI_API_KEY` as a server environment variable). On Cloud Run, the Ask Gemini bar is answered by real Gemini.
- Roadmap: Firebase Auth, Cloud SQL / Firestore, BigQuery for FP&A, Cloud Scheduler for compliance reminders.

Setup details: see [`GOOGLE-INTEGRATION.md`](GOOGLE-INTEGRATION.md).

## Tech stack

- **Frontend:** React + TypeScript, professional fintech UI (Stripe / Ramp / Mercury inspired)
- **Backend:** TypeScript server actions, modular engine (`server/src/engine/`)
- **Database:** Drizzle ORM + SQLite, migrations `0001`–`0006`
- **AI:** Google Gemini, Document AI adapter, provider-independent LLM layer
- **Reports:** Built-in professional PDF generator (invoices, financial reports, audit working papers) + CSV exports

## Run it

FinPilot currently runs as a Muse full-stack web artifact. Open the FinPilot artifact, seed the labelled **SAMPLE** workspace from the empty state, or add a real client. Sample data is clearly labelled and can be deleted in *Clients & Documents*.

### Demo flow (90 seconds)

1. **Command Center → Run Full Close** — 14 agent steps, journals drafted (not posted), bank lines reconciled, trial balance ties (debit = credit).
2. **Approval Center** — approve one journal; only that journal posts.
3. **AI Audit → Risk Assessment / Audit Documentation** — visible agent output and downloadable working paper PDF.
4. **Ask Gemini** — *"What tax is due and why?"* — grounded answer with cited figures.
5. **AI Accounting → AP/AR → Invoice PDF** — beautiful professional invoice PDF.

## Tests

```bash
bun test server/src/engine/
```

**86/86 tests pass** — accounting rules, tax breakdowns, approval safety, closed-period protection, AP/AR allocations, bank-matching ambiguity, CSV injection protection, Gemini/Document AI adapters, Ask Gemini guardrails, PDF generation and agent-output assembly. TypeScript checks are clean for server and client.

## Honest limitations

We would rather be honest than impressive:

- Tax figures are **unverified estimates** with breakdowns — not official filing calculations. Verify rules against the current Finance Act and use a licensed reviewer before filing.
- **FBR / SECP / bank / ERP** connections are labelled sandbox or credentials-required adapters. Live filing needs authorized credentials and human sign-off. FinPilot never fakes a submission.
- Statutory audit opinions and signatures remain with **licensed auditors**. FinPilot prepares evidence and working papers.
- An anomaly is a **flag, not proof of fraud**. No trained ML model or accuracy is claimed; forensic detection uses a transparent statistical baseline with a model card.
- The hosted demo is a **single-workspace prototype**. Production needs real authentication, multi-tenancy, a transactional database backend, backups and monitoring.
- In the hosted demo, Ask Gemini answers carry an honest provenance badge. Real in-app Gemini activates when `GEMINI_API_KEY` is configured in a deployment server environment.

Full engineering report: [`ENGINEERING.md`](ENGINEERING.md) · Patch history: [`PATCH-NOTES.md`](PATCH-NOTES.md)

## Why it matters

Pakistan has millions of SMEs that cannot afford a full finance team. FinPilot gives them one — supervised by a human, with every number traceable to evidence. The same architecture extends to other countries through versioned tax rules and jurisdiction adapters.

---

**FinPilot AI** — *Gemini reads and reasons. Our engine calculates. A human approves.*
