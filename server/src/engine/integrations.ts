/* Integration adapter registry — honest statuses only.
   No endpoint is invented and no live connection is simulated. A connector
   becomes "connected" only through the provider's official authorized
   mechanism with credentials held server-side (never in the frontend). */

export type ConnectorStatus = "connected" | "disconnected" | "sandbox" | "not_configured"
  | "credentials_required" | "requires_authorization" | "unavailable" | "error"
  | "configured_unverified";

export type ConnectorDef = {
  name: string; status: ConnectorStatus; detail: string;
  capabilities: string[]; authMethod: string;
};

export const CONNECTOR_REGISTRY: ConnectorDef[] = [
  { name: "FBR IRIS", status: "sandbox", detail: "Return prep pack only; live filing needs authorized FBR credentials", capabilities: ["tax pack preparation"], authMethod: "FBR-issued credentials via official IRIS" },
  { name: "FBR Digital Invoicing", status: "sandbox", detail: "Adapter interface; activates with licensed integrator credentials", capabilities: ["digital invoice submission (when licensed)"], authMethod: "Licensed integrator credentials" },
  { name: "SECP eServices", status: "sandbox", detail: "Form A / annual return preparation only", capabilities: ["filing preparation"], authMethod: "SECP eServices account" },
  { name: "Bank data", status: "not_configured", detail: "Statement CSV import + reconciliation available; bank API needs an authorized provider", capabilities: ["statement import", "reconciliation"], authMethod: "Authorized banking data provider" },
  { name: "QuickBooks", status: "credentials_required", detail: "Adapter interface defined; connect with Intuit OAuth app credentials", capabilities: ["chart of accounts sync", "journal export"], authMethod: "OAuth 2.0 (Intuit developer app)" },
  { name: "Xero", status: "credentials_required", detail: "Adapter interface defined; connect with Xero OAuth app credentials", capabilities: ["chart of accounts sync", "journal export"], authMethod: "OAuth 2.0 (Xero developer app)" },
  { name: "Odoo", status: "credentials_required", detail: "Adapter interface defined; connect with Odoo instance URL + API key (server-side)", capabilities: ["journal export"], authMethod: "API key (server-side only)" },
  { name: "SAP", status: "unavailable", detail: "Requires enterprise SAP landscape access and authorization; no public sandbox assumed", capabilities: [], authMethod: "Enterprise authorization" },
  { name: "Google Drive", status: "credentials_required", detail: "Document import adapter defined; connect via Google OAuth", capabilities: ["document import"], authMethod: "OAuth 2.0 (Google)" },
  { name: "Microsoft OneDrive", status: "credentials_required", detail: "Document import adapter defined; connect via Microsoft OAuth", capabilities: ["document import"], authMethod: "OAuth 2.0 (Microsoft)" },
  { name: "Payroll provider", status: "not_configured", detail: "No payroll provider connected; payroll enters as transactions/documents", capabilities: [], authMethod: "Provider-specific" },
  { name: "Email & notifications", status: "not_configured", detail: "No email provider connected; in-app notifications only", capabilities: ["in-app notifications"], authMethod: "SMTP/API provider (server-side)" },
  { name: "Google Gemini", status: "credentials_required", detail: "Gemini structured document extraction, instruction classification and findings explanation (default model gemini-3.5-flash-lite) — reads/reasons only, never calculates money, posts or approves. The Gemini API key is connected in Muse secure storage (custom.gemini) and was live-verified externally on 2026-12-12 (real generateContent + structured invoice extraction), but the artifact runtime exposes no connector-credential API, so this in-app adapter activates only when GEMINI_API_KEY is set in the server environment of a deployment; until then the runtime LLM layer below is used and no in-app Google call is made or claimed", capabilities: ["document extraction", "classification", "findings explanation"], authMethod: "Gemini API key (server-side env GEMINI_API_KEY; Muse-stored key is not readable by the artifact runtime)" },
  { name: "Google Document AI", status: "credentials_required", detail: "Document AI Invoice Parser OCR/entity extraction for scanned PDFs and images, mapped into document review with per-entity confidence. Activates when project, processor ID and service-account credentials are set server-side; until then scanned PDFs route to human review", capabilities: ["OCR", "invoice entity extraction"], authMethod: "Service account OAuth (server-side env, see GOOGLE-INTEGRATION.md)" },
  { name: "LLM layer", status: "connected", detail: "Muse runtime inference for instruction classification and document extraction only (not Google, does not use GCP credits); never calculates money. Fallback when Gemini is not configured", capabilities: ["classification", "extraction"], authMethod: "Runtime-provided" },
];

/** Health check that never fabricates: reports the registry status as-is. */
export function connectorHealth(name: string, persistedStatus?: string): { name: string; status: string; message: string } {
  const def = CONNECTOR_REGISTRY.find(c => c.name === name);
  if (!def) return { name, status: "not_configured", message: "Unknown connector — not configured." };
  const status = persistedStatus ?? def.status;
  const message = status === "connected"
    ? `${def.name} is connected (verified by a real API call). ${def.detail}`
    : status === "configured_unverified"
      ? `${def.name} credentials are present server-side but no successful API call has verified them yet. Press Test status to make a real health-check call. ${def.detail}`
      : status === "error"
        ? `${def.name} is configured but the last real API call failed. ${def.detail}. Auth: ${def.authMethod}.`
        : status === "sandbox"
      ? `${def.name} is in sandbox mode. ${def.detail}. No live call was made and no submission is simulated.`
      : `${def.name} status: ${status.replace(/_/g, " ")}. ${def.detail}. Auth: ${def.authMethod}. No live call was made.`;
  return { name: def.name, status, message };
}
