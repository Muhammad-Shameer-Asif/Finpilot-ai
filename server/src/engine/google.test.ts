/* Google integration tests.
   All API payloads below are FIXTURES built from Google's published API
   shapes — they are NOT recordings of live calls, and no test here claims
   a live Gemini/Document AI connection. Live verification happens only via
   the Test status health check once real credentials are configured. */
import { describe, expect, test } from "bun:test";
import {
  readGoogleConfig, googlePublicStatus, validateExtractedDocument, validateClassification,
  validateExplanation, parseGeminiJsonResponse, buildGeminiRequest, geminiExtractDocument,
  geminiHealthCheck, mapDocumentAiDocument, documentAiProcessDocument,
  buildServiceAccountJwtClaims, sanitizeGoogleError, GoogleNotConfiguredError, GoogleApiError,
  type FetchFn,
} from "./google";

const noSleep = async () => {};

describe("google config honesty", () => {
  test("empty env = not configured, missing names reported, no secrets in public status", () => {
    const cfg = readGoogleConfig({});
    expect(cfg.gemini).toBeNull();
    expect(cfg.documentAi).toBeNull();
    expect(cfg.geminiMissing).toEqual(["GEMINI_API_KEY"]);
    expect(cfg.documentAiMissing).toContain("GOOGLE_CLOUD_PROJECT");
    expect(cfg.documentAiMissing).toContain("DOCUMENT_AI_PROCESSOR_ID");
    const pub = googlePublicStatus(cfg);
    expect(pub.gemini.configured).toBe(false);
    expect(pub.documentAi.configured).toBe(false);
    expect(JSON.stringify(pub)).not.toContain("apiKey");
  });

  test("full env configures both; public status masks processor id and hides secrets", () => {
    const cfg = readGoogleConfig({
      GEMINI_API_KEY: "fixture-key-not-real",
      GOOGLE_CLOUD_PROJECT: "gdp-event-fixture",
      GOOGLE_CLOUD_LOCATION: "eu",
      DOCUMENT_AI_PROCESSOR_ID: "abc123processor9999",
      GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        client_email: "finpilot@gdp-event-fixture.iam.gserviceaccount.com",
        private_key: "-----BEGIN PRIVATE KEY-----\nFIXTURE\n-----END PRIVATE KEY-----\n",
      }),
    });
    expect(cfg.gemini?.model).toBe("gemini-3.5-flash-lite");
    expect(cfg.documentAi?.location).toBe("eu");
    const pub = JSON.stringify(googlePublicStatus(cfg));
    expect(pub).not.toContain("fixture-key-not-real");
    expect(pub).not.toContain("PRIVATE KEY");
    expect(pub).not.toContain("abc123processor9999");
    expect(googlePublicStatus(cfg).documentAi.processorIdLast4).toBe("9999");
  });

  test("malformed service-account JSON counts as not configured, never echoed", () => {
    const cfg = readGoogleConfig({
      GOOGLE_CLOUD_PROJECT: "p", DOCUMENT_AI_PROCESSOR_ID: "x",
      GOOGLE_SERVICE_ACCOUNT_JSON: "{not json with secret",
    });
    expect(cfg.documentAi).toBeNull();
    expect(cfg.documentAiMissing.join(" ")).toContain("GOOGLE_SERVICE_ACCOUNT_JSON");
  });

  test("not-configured calls throw before any network access", async () => {
    const cfg = readGoogleConfig({});
    let fetchCalls = 0;
    const fetchFn = (async () => { fetchCalls++; throw new Error("must not be called"); }) as unknown as FetchFn;
    await expect(geminiExtractDocument(cfg, { name: "a.pdf", text: "x" }, { fetchFn, sleep: noSleep }))
      .rejects.toBeInstanceOf(GoogleNotConfiguredError);
    await expect(documentAiProcessDocument(cfg, { dataBase64: "AA==", mimeType: "application/pdf" }, { fetchFn, sleep: noSleep }))
      .rejects.toBeInstanceOf(GoogleNotConfiguredError);
    await expect(geminiHealthCheck(cfg, { fetchFn, sleep: noSleep }))
      .rejects.toBeInstanceOf(GoogleNotConfiguredError);
    expect(fetchCalls).toBe(0);
  });
});

describe("gemini response parsing (fixtures)", () => {
  test("parses candidates[0] JSON text and validates extraction fields", () => {
    const fixture = {
      candidates: [{ content: { parts: [{ text: JSON.stringify({
        vendor: "Punjab Distributors", total: 588200, date: "2026-11-05", kind: "expense",
        description: "Rice sacks", confidence: 92, invoiceNo: "PO-902", currency: "pkr",
        subtotal: 498474, taxAmount: 89726, docType: "invoice",
        lineItems: [{ description: "Rice", amount: 498474 }],
      }) }] }, finishReason: "STOP" }],
    };
    const out = validateExtractedDocument(parseGeminiJsonResponse(fixture));
    expect(out.vendor).toBe("Punjab Distributors");
    expect(out.total).toBe(588200);
    expect(out.date).toBe("2026-11-05");
    expect(out.currency).toBe("PKR");
    expect(out.lineItems).toHaveLength(1);
  });

  test("missing date/total stay null — never invented; bad date discarded", () => {
    const out = validateExtractedDocument({
      vendor: "X", total: null, date: "05/11/2026", kind: "expense", confidence: 0.4,
    });
    expect(out.total).toBeNull();
    expect(out.date).toBeNull();
    expect(out.confidence).toBe(40); // 0-1 scale normalised
  });

  test("blocked/empty/non-JSON responses are errors, not silent data", () => {
    expect(() => parseGeminiJsonResponse({ promptFeedback: { blockReason: "SAFETY" } }))
      .toThrow(GoogleApiError);
    expect(() => parseGeminiJsonResponse({ candidates: [] })).toThrow(GoogleApiError);
    expect(() => parseGeminiJsonResponse({
      candidates: [{ content: { parts: [{ text: "not json" }] } }],
    })).toThrow(GoogleApiError);
  });

  test("request carries guardrail + JSON mode, key never in body", () => {
    const body = JSON.stringify(buildGeminiRequest("extract", { mimeType: "application/pdf", dataBase64: "AA==" }));
    expect(body).toContain("never calculate accounting or tax amounts");
    expect(body).toContain("application/json");
    expect(body).toContain("inlineData");
  });

  test("classification keeps only valid departments; explanation requires text", () => {
    expect(validateClassification({ departments: ["tax", "bogus", "tax"], intent: "file" }))
      .toEqual({ departments: ["tax"], intent: "file" });
    expect(() => validateClassification({ departments: ["bogus"] })).toThrow();
    expect(validateExplanation({ explanation: "e", suggestedNextStep: "s", caution: "c" }).explanation).toBe("e");
    expect(() => validateExplanation({ explanation: "" })).toThrow();
  });

  test("HTTP error surfaces sanitized, retries bounded on 5xx", async () => {
    const cfg = readGoogleConfig({ GEMINI_API_KEY: "fixture-key" });
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: "key AIzaSyFIXTUREKEY1234567890 invalid" } }),
        { status: 500, headers: { "Content-Type": "application/json" } });
    }) as unknown as FetchFn;
    const err = await geminiExtractDocument(cfg, { name: "a", text: "x" },
      { fetchFn, sleep: noSleep, maxRetries: 2 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleApiError);
    expect(calls).toBe(3); // initial + 2 retries, then stops
    expect((err as Error).message).not.toContain("AIzaSyFIXTURE");
    expect((err as Error).message).toContain("[redacted-api-key]");
  });
});

describe("document ai entity mapping (fixtures)", () => {
  const fixtureDocument = {
    text: "Punjab Distributors Invoice PO-902 Total PKR 588,200",
    entities: [
      { type: "supplier_name", mentionText: "Punjab Distributors", confidence: 0.98 },
      { type: "invoice_id", mentionText: "PO-902", confidence: 0.95 },
      { type: "invoice_date", mentionText: "5 Nov 2026", confidence: 0.9,
        normalizedValue: { dateValue: { year: 2026, month: 11, day: 5 } } },
      { type: "total_amount", mentionText: "PKR 588,200", confidence: 0.97,
        normalizedValue: { moneyValue: { units: "588200", nanos: 0, currencyCode: "PKR" } } },
      { type: "net_amount", mentionText: "498,474", confidence: 0.9,
        normalizedValue: { moneyValue: { units: "498474", nanos: 0 } } },
      { type: "total_tax_amount", mentionText: "89,726", confidence: 0.9,
        normalizedValue: { moneyValue: { units: "89726", nanos: 0 } } },
      { type: "currency", mentionText: "PKR", confidence: 0.99,
        normalizedValue: { text: "PKR" } },
      { type: "line_item", mentionText: "Rice sacks 498,474", confidence: 0.88, properties: [
        { type: "line_item/description", mentionText: "Rice sacks", confidence: 0.9 },
        { type: "line_item/amount", mentionText: "498,474", confidence: 0.9,
          normalizedValue: { moneyValue: { units: "498474", nanos: 0 } } },
      ] },
    ],
  };

  test("maps invoice-parser entities with per-entity confidence evidence", () => {
    const { extracted, entities, ocrTextChars } = mapDocumentAiDocument(fixtureDocument);
    expect(extracted.vendor).toBe("Punjab Distributors");
    expect(extracted.invoiceNo).toBe("PO-902");
    expect(extracted.date).toBe("2026-11-05");
    expect(extracted.total).toBe(588200);
    expect(extracted.subtotal).toBe(498474);
    expect(extracted.taxAmount).toBe(89726);
    expect(extracted.lineItems).toEqual([{ description: "Rice sacks", amount: 498474 }]);
    expect(extracted.confidence).toBe(95); // mean of supplier/total/date
    expect(entities.find(e => e.type === "total_amount")?.confidence).toBe(97);
    expect(ocrTextChars).toBeGreaterThan(0);
  });

  test("missing key entities lower confidence and stay null for human review", () => {
    const { extracted } = mapDocumentAiDocument({ text: "blurry scan", entities: [
      { type: "supplier_name", mentionText: "Some Shop", confidence: 0.6 },
    ] });
    expect(extracted.total).toBeNull();
    expect(extracted.date).toBeNull();
    expect(extracted.confidence).toBe(20); // (60+0+0)/3 → routes to review
  });

  test("empty/garbage document maps to review-bound extraction, no invented values", () => {
    const { extracted } = mapDocumentAiDocument(null);
    expect(extracted.vendor).toBe("Unknown vendor");
    expect(extracted.total).toBeNull();
    expect(extracted.confidence).toBe(0);
  });
});

describe("service-account oauth + error sanitization", () => {
  test("JWT claims target Google token endpoint with bounded expiry", () => {
    const claims = buildServiceAccountJwtClaims("sa@proj.iam.gserviceaccount.com", 1_700_000_000,
      "https://www.googleapis.com/auth/cloud-platform");
    expect(claims.aud).toBe("https://oauth2.googleapis.com/token");
    expect(claims.exp - claims.iat).toBe(3600);
    expect(claims.iss).toContain("gserviceaccount.com");
  });

  test("sanitizer redacts keys, tokens and private keys", () => {
    const dirty = 'key AIzaSyABCDEFGHIJKLMNOP123456 token ya29.AHES6ZRfixture ' +
      '"private_key":"-----BEGIN PRIVATE KEY-----\\nMIIfixture\\n-----END PRIVATE KEY-----\\n"';
    const clean = sanitizeGoogleError(dirty);
    expect(clean).not.toContain("AIzaSy");
    expect(clean).not.toContain("ya29.");
    expect(clean).not.toContain("MIIfixture");
  });
});
