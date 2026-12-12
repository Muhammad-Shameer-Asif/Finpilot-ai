# FinPilot AI — Professional Project Log

**Project:** FinPilot AI — Autonomous AI Finance Department for Pakistani SMEs
**Author:** Muhammad Shameer Asif, BS Artificial Intelligence, SZABIST
**Event:** BuilderSpace 2026 (GDGoC IST × GDG Islamabad)
**Date:** 12 December 2026
**Repository:** https://github.com/Muhammad-Shameer-Asif/Finpilot-ai
**Live Deployment:** https://finpilot-391150697536.asia-south1.run.app
**Status:** Deployed on Google Cloud Run with live Gemini integration

---

## 1. Executive Summary

FinPilot AI is a Pakistan-first autonomous finance platform that performs the operational work of an accounting, tax, audit, financial planning, compliance, and forensic accounting department. Six specialised AI departments execute finance workflows under a central orchestrator, while all monetary calculations are performed by a deterministic financial engine and every sensitive action requires explicit human approval.

The system was designed, engineered, tested, documented, published to GitHub, and deployed to Google Cloud Run during BuilderSpace 2026. Gemini is integrated server-side for document extraction, classification, and explanation. It does not calculate accounting or tax amounts, post journals, approve transactions, or submit filings.

**Design principle:** Gemini reads and reasons. The deterministic engine calculates. A human approves.

## 2. Problem Statement

Small and medium-sized enterprises and accounting practices in Pakistan commonly depend on spreadsheets, paper invoices, messaging applications, and part-time accounting support. As a result:

- Month-end closing takes days rather than minutes.
- Bank reconciliation is manual and error-prone.
- Tax deadlines and supporting documents are missed.
- Duplicate payments, missing evidence, and unusual transactions are discovered late.
- Conventional accounting software records what a human types; it does not perform, check, and explain the underlying finance work.

FinPilot addresses this gap with a controlled agent workforce rather than a finance chatbot. Agents gather records, prepare work, identify exceptions, and produce evidence-linked outputs. Deterministic controls and human approval protect correctness.

## 3. Product Architecture

### 3.1 Agent Workforce

FinPilot uses one orchestrator and six department agents. Fifty specialist role labels map to department tools and workflow steps; they are not represented as fifty independent language-model agents.

| Department | Responsibility |
| --- | --- |
| AI Accounting | Transactions, draft journals, ledger, AP/AR, bank reconciliation, trial balance, financial statements |
| AI Tax | Sales, income, and withholding tax estimates with breakdowns; filing-pack preparation for approval |
| AI Audit | Risk assessment, materiality, sampling, evidence checks, exceptions, working papers |
| AI FP&A | Budgets, forecasts, cash-flow and profitability analysis, budget-versus-actual explanations |
| AI Corporate Compliance | Obligations, deadlines, checklists, required documents, filing preparation |
| AI Forensic Accounting | Duplicate payments, unusual amounts, vendor concentration, suspicious-pattern detection |

### 3.2 Control Architecture

Every workflow follows the same controlled path:

1. User instruction
2. Orchestrator and department-agent planning
3. Tool execution against client records
4. Deterministic financial calculation and validation
5. Evidence-linked agent output
6. Human approval for posting, payment, filing preparation, and other sensitive actions
7. Reporting and audit-trail recording

Agents cannot approve their own work. Missing or unauthorised identity fails closed. Approvals bind to exact journal, tax-calculation, invoice, or payment records and are protected against replay.

### 3.3 Technology Stack

- **Frontend:** React, TypeScript, professional fintech interface
- **Backend:** TypeScript server actions and standalone Bun server for Cloud Run
- **Database:** Drizzle ORM with SQLite for the demonstration deployment
- **AI:** Google Gemini `gemini-3.5-flash-lite`, server-side only
- **Document Intelligence:** PDF text extraction, document review workspace, Document AI adapter for scanned documents
- **Cloud:** Google Cloud Run, Secret Manager, Cloud Build, Artifact Registry
- **Reporting:** Professional PDF invoices and reports, CSV and Excel-compatible ledger exports
- **Testing:** 86 automated tests passing

## 4. Development Log

### 4.1 Project Selection — 11 December 2026

Several hackathon concepts were evaluated against a strict agentic criterion: if the core task could be completed by pasting a question or image into a general chatbot, the concept was rejected. Farmer-focused applications, generic chatbots, a tax-portal clone, a prescription decoder, and an offline-limited driver-safety system were removed from consideration.

LifeLine AI 2.0, an autonomous blood-network system, was built and verified as a backup project. The main project direction then moved to a heavy-duty finance platform, resulting in FinPilot.

### 4.2 Initial Build — 12 December 2026, 00:50–00:59 PKT

The FinPilot specification defined a Pakistan-first autonomous finance workforce with six departments, deterministic calculations, human approval, client isolation, document processing, reporting, and honest integration boundaries.

The first verified build completed a full monthly close consisting of 14 agent steps across all six departments. It drafted journals, reconciled bank lines, produced a balanced trial balance, calculated a tax estimate with breakdown, generated audit and forensic findings, prepared a forecast, and presented compliance deadlines. Draft work remained subject to human approval.

### 4.3 User Experience Direction — 01:10–01:27 PKT

A colourful social-media-inspired interface was prototyped and rejected as unsuitable for professional finance users. The final interface follows established fintech conventions: restrained navy, blue, and slate colours; white surfaces; thin borders; compact navigation; clear tables; and muted status colours. The design prioritises credibility for accountants, auditors, CFOs, and business owners.

### 4.4 Engineering Audit and Hardening — 01:36–02:22 PKT

A deep engineering audit was performed before further feature expansion. Material corrections included:

- Exact-resource approvals with conditional state transitions and replay protection
- Closed-period protection at journal creation and approval
- Fail-closed authorisation; internal agents cannot approve sensitive actions
- Client-scoped idempotency for retried operations
- Searchable audit logging with correlation identifiers
- Corrected accounting ratios, days-sales-outstanding calculation, classifications, and period-scoped statements
- AP/AR subledger with partial payment allocations
- Confidence-scored bank matching with ambiguity protection
- Separate personal and company tax liabilities
- Correct treatment of unknown tax-registration status
- Evidence-based input-tax eligibility
- Real PDF text extraction with original-document hashes and human review
- Real audit sampling and evidence-linked findings
- Transparent statistical anomaly detection with a model card
- FP&A budgets, variance analysis, and compliance checklists
- Honest connector states for sandbox, credentials-required, and unavailable integrations

### 4.5 AP/AR Integrity Patch — 06:12–06:22 PKT

The final accounting-integrity patch was independently reviewed before application. The test suite was executed, all six database migrations were applied to a fresh database, build and type checks were completed, and the package was scanned for secrets.

The patch established the following controls:

- AP/AR invoices create a pending transaction and balanced draft journal.
- An invoice becomes an open aging item only after its exact journal is approved.
- Payments reserve invoice capacity before settlement, preventing concurrent over-allocation.
- Paid amounts change only after settlement-journal approval.
- Bank reconciliation considers posted transactions only.
- Audit and FP&A populations exclude settlements and internal transfers from profit-and-loss activity.
- The complete invoice-to-approval-to-payment loop passed 40 integration checks.

### 4.6 Google AI Integration — 06:23–07:47 PKT

Google Cloud event-credit billing was connected, and server-side Gemini and Document AI adapters were implemented.

Gemini is restricted to structured extraction, classification, and explanation. The deterministic engine remains responsible for every monetary amount. The extraction pipeline applies Document AI, Gemini, a clearly labelled runtime fallback, and a deterministic fallback in sequence, with provenance recorded for each result.

The Gemini API key was connected through secure storage and live-verified, including structured invoice extraction. During verification, `gemini-2.5-flash` returned a 404 response for new users. The default model was therefore updated throughout the codebase and documentation to `gemini-3.5-flash-lite`.

Document AI remains credentials-required until a processor and authorised service credentials are configured. No live Document AI capability is claimed.

### 4.7 Ask Gemini — 10:28–10:39 PKT

An Ask Gemini interface was added to the Financial Command Center. It answers questions using the selected client's deterministic financial context, including trial balance, tax estimate, approvals, findings, bank reconciliation, AP/AR aging, and deadlines.

Each response cites the figures used, identifies a recommended next step, and displays an honest provenance badge. Requests to post, approve, pay, or file are refused and redirected to the Approval Center.

### 4.8 Professional Documents — 11:18–11:22 PKT

Plain-text invoice and report downloads were replaced with professionally designed PDF documents.

Invoice PDFs include the FinPilot header, invoice number and dates, status, billed-from and billed-to parties, line items, total, amount paid, balance due, amount in words, payment terms, and sample-data identification where applicable. Tax is shown as not assessed when no verified tax split exists; no tax amount is invented.

The PDF Report provides a designed trial balance and profit-and-loss statement. Ledger exports remain CSV and are labelled accordingly.

### 4.9 Agent Output Visibility — 13:50–13:56 PKT

A usability review identified that completed department work was not sufficiently visible and that specialist roles could appear idle after completion. The interface was corrected across all six departments:

- Specialist role cards display real status and a one-line result.
- Each department provides an "Agent output — latest workflow" panel.
- Audit output includes overall risk, reasons, materiality, sampling method, sample identifiers, exceptions, and a structured working paper.
- Audit documentation can be downloaded as a professional PDF.
- Roles that have not run, or have no eligible population, state the reason plainly.

The automated test suite reached 86 passing tests at this stage.

### 4.10 Repository and Documentation — 14:07–14:26 PKT

A clean source package was exported without databases, build output, dependencies, or secrets. The full source was published to the public GitHub repository. A README merge conflict was resolved, and the README was rewritten in clear language suitable for judges and non-specialist readers while retaining honest limitations.

### 4.11 Cloud Deployment Package — 14:27–14:32 PKT

A standalone Google Cloud Run package was prepared with npm dependencies, a Bun server, a Dockerfile, environment documentation, Secret Manager instructions, and a deployment guide. The package was tested locally for installation, build, startup, sample seeding, full close, approvals, invoice PDF generation, reporting, and honest behaviour when no Gemini key is configured.

### 4.12 Google Cloud Run Deployment — 14:55–15:42 PKT

The Default Gemini Project and BuilderSpace 2026 event project did not permit Cloud Run API enablement. A dedicated FinPilot-AI Google Cloud project was therefore created and linked to the BuilderSpace event-credit billing account.

The Gemini API key was stored in Google Secret Manager and was not placed in chat, source code, or GitHub. Because the Windows Google Cloud CLI installation failed, deployment was completed through Google Cloud Shell. A nested-folder upload issue and a Secret Manager IAM permission issue were diagnosed and corrected.

FinPilot was deployed successfully to:

https://finpilot-391150697536.asia-south1.run.app

### 4.13 Live Gemini Verification — 15:46–15:48 PKT

The labelled sample workspace was seeded on Cloud Run with ABC Traders, TechNova, and GreenFoods. For ABC Traders (Sample), Ask Gemini answered "What tax is due and why?" with a total estimate of PKR 2,146,953, comprising sales tax net PKR 1,404,246, income tax PKR 733,107, and withholding tax PKR 9,600. The response correctly identified the figures as unverified estimates and displayed the badge "Answered by Gemini (gemini-3.5-flash-lite)".

A full close was then executed on Cloud Run: 14 agent steps, 6 journals drafted, 8 bank matches, and 8 new findings, awaiting human approval.

## 5. Verification Summary

| Area | Verification |
| --- | --- |
| Automated tests | 86/86 passing |
| Database | 6 migrations applied cleanly to a fresh database |
| Type safety | TypeScript checks passing for client and server |
| Accounting | Balanced journals and trial balance; exact-resource approvals |
| AP/AR | 40-check invoice, approval, allocation, and settlement harness |
| Documents | Valid A4 PDF invoices and reports |
| Gemini | Live extraction and in-app Ask Gemini response verified |
| Deployment | Google Cloud Run service returning HTTP 200 |
| Security | Secrets excluded from source and stored in Secret Manager |

## 6. Demonstration Plan

The demonstration uses clearly labelled sample clients:

1. **ABC Traders (Sample)** as the primary demonstration client
2. Ask Gemini: "What tax is due and why?"
3. Run Full Close and show 14 agent steps awaiting approval
4. Approve journals in the Approval Center
5. Review Audit risk assessment, sampling, and working-paper PDF
6. Download a professional AP/AR invoice PDF
7. Briefly switch to TechNova and GreenFoods to demonstrate client isolation
8. Close with the design principle: "Gemini reads and reasons. Our engine calculates. A human approves."

## 7. Known Limitations

FinPilot is presented honestly as a hackathon-stage platform, not a production accounting system.

- Tax outputs are unverified estimates and must be validated against the current Finance Act and qualified professional advice before filing.
- FBR, SECP, banking, and ERP integrations are sandbox or credentials-required until authorised access is granted.
- Document AI requires processor configuration and authorised credentials.
- Statutory audit opinions and signatures remain the responsibility of licensed auditors.
- Forensic anomalies are investigative flags, not proof of fraud.
- No trained machine-learning accuracy is claimed; anomaly detection uses a transparent statistical baseline.
- The Cloud Run demonstration database is temporary, and demonstration authentication must be replaced before real client data is used.
- Production deployment requires managed database storage, organisation-level tenancy, real authentication, backup and retention controls, monitoring, and professional tax and accounting validation.

## 8. Production Roadmap

1. Firebase Authentication or Identity-Aware Platform with organisation and role-based access control
2. Cloud SQL or Firestore for durable multi-tenant data
3. Document AI processor configuration for scanned invoices and statements
4. Authorised FBR, SECP, banking, and ERP integrations where official access is available
5. Verified, versioned Pakistan tax-rule governance with qualified reviewer approval
6. Background scheduling and notifications through Cloud Scheduler and a managed notification provider
7. BigQuery-based financial analytics and management reporting
8. Independent security review, backup testing, observability, and production incident procedures

## 9. Conclusion

FinPilot demonstrates a controlled autonomous finance workforce for Pakistani SMEs. Its central innovation is not the use of a language model alone, but the separation of responsibilities between AI reasoning, deterministic financial calculation, evidence-linked workflow execution, and human approval. The project is publicly available on GitHub, deployed on Google Cloud Run, integrated with live Gemini, and supported by automated tests and explicit limitations.
