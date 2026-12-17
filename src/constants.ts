export const API_BASE_URLS = {
  production: "https://popapi.io/wp-json/api/v2",
  staging: "https://staging7.popapi.io/wp-json/api/v2",
} as const;

export const API_ENDPOINTS = {
  createXml: "/create-xml",
  createUbl: "/create-ubl",
  createPdf: "/create-pdf",
  createKsefXml: "/create-ksef-xml",
  createZugferd: "/create-zugferd",
  zohoStatus: "/integration/zoho/status",
  zohoSync: "/integration/zoho/sync",
  documentNotifications: "/sdi/document-notifications",
  peppolDocumentGet: "/peppol/document-get",
  sdiDocumentVerify: "/sdi/document-verify",
  sdiDocumentPreserve: "/sdi/document-preserve",
  sdiDocumentGet: "/sdi/document-get",
} as const;

export const ONBOARDING_BASE_URLS = {
  production: "https://popapi.io/wp-json/api/onboarding/v1",
  staging: "https://staging7.popapi.io/wp-json/api/onboarding/v1",
} as const;

export const ONBOARDING_ENDPOINTS = {
  requestOtp:   "/request-otp",
  verifyOtp:    "/verify-otp",
  status:       "/status",
  accountSetup: "/account-setup",
} as const;

export const CHARACTER_LIMIT = 25000;

export const DEFAULT_TIMEOUT_MS = 30000;

// For calls that send a document. The API itself waits up to 120 seconds for SdI
// and Peppol. Giving up earlier would report an error for an invoice that was sent.
// Keep it below maxDuration in vercel.json.
export const SEND_TIMEOUT_MS = 130000;

// Keep it equal to package.json and server.json (checked by test/version.test.ts).
export const VERSION = "2.2.0";

export const USER_AGENT = `pop-mcp/${VERSION}`;
