import axios, { AxiosError } from "axios";
import { API_BASE_URLS, ONBOARDING_BASE_URLS, DEFAULT_TIMEOUT_MS, SEND_TIMEOUT_MS, USER_AGENT } from "./constants.js";
import type { ApiContext, Environment } from "./types.js";

export function getApiKey(): string {
  const key = process.env.POP_API_KEY;
  if (!key) {
    throw new Error(
      "POP_API_KEY environment variable is not set. " +
      "Please set it to your POP API license key."
    );
  }
  return key;
}

export function getEnvironment(): Environment {
  const env = process.env.POP_ENVIRONMENT?.toLowerCase();
  if (env === "staging") return "staging";
  return "production";
}

/** A problem found before calling the API. Its message is shown as it is. */
export class RequestError extends Error {}

export interface PostOptions {
  /** The call sends, emails, syncs or archives a document. */
  sends?: boolean;
  /** Return the body as a Buffer. */
  binary?: boolean;
}

/**
 * Staging is for tests, so it must never send a real document: "sandbox" is the
 * default there, and any other value is refused.
 */
function withSafeEnvironment(payload: Record<string, unknown>, ctx: ApiContext): Record<string, unknown> {
  if (ctx.environment !== "staging") return payload;
  const requested = String(payload.environment ?? "sandbox").trim().toLowerCase();
  if (requested !== "sandbox") {
    throw new RequestError("POP staging only accepts environment 'sandbox'. Nothing was sent.");
  }
  return { ...payload, environment: "sandbox" };
}

export async function apiPost<T>(
  endpoint: string,
  payload: Record<string, unknown>,
  ctx: ApiContext,
  { sends = false, binary = false }: PostOptions = {}
): Promise<T> {
  const response = await axios.post<T>(
    `${API_BASE_URLS[ctx.environment]}${endpoint}`,
    withSafeEnvironment(payload, ctx),
    {
      timeout: sends ? SEND_TIMEOUT_MS : DEFAULT_TIMEOUT_MS,
      ...(binary ? { responseType: "arraybuffer" as const } : {}),
      headers: {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        "X-API-Key": ctx.apiKey,
      },
    }
  );
  return response.data;
}

/** Error bodies of a binary call are binary too. */
function parseErrorBody(body: unknown): Record<string, unknown> | undefined {
  if (!(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body)) {
    return body as Record<string, unknown> | undefined;
  }
  try {
    return JSON.parse(Buffer.from(body as Uint8Array).toString("utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** True when the request left but no answer of the API came back. */
function hasUnknownOutcome(error: AxiosError): boolean {
  if (error.response) return [502, 503, 504].includes(error.response.status);
  return !["ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN"].includes(error.code ?? "");
}

export async function apiGet<T>(
  endpoint: string,
  ctx: ApiContext
): Promise<T> {
  const response = await axios.get<T>(
    `${API_BASE_URLS[ctx.environment]}${endpoint}`,
    {
      timeout: DEFAULT_TIMEOUT_MS,
      headers: {
        "User-Agent": USER_AGENT,
        "X-API-Key": ctx.apiKey,
      },
    }
  );
  return response.data;
}

export function handleApiError(error: unknown, { sends = false }: Pick<PostOptions, "sends"> = {}): string {
  if (error instanceof RequestError) return `Error: ${error.message}`;
  if (error instanceof AxiosError) {
    if (sends && hasUnknownOutcome(error)) {
      return "Error: POP did not answer in time, so the result is unknown. The document may have been sent. " +
        "Do NOT send it again: first check on popapi.io, or with its UUID, whether it went through.";
    }
    if (error.response) {
      const data = parseErrorBody(error.response.data);
      const message =
        (data?.message as string) ||
        (data?.error as string) ||
        `HTTP ${error.response.status}`;
      const code = (data?.error_code as string) || (data?.code as string);
      const hint = getErrorHint(error.response.status, code);
      return `POP API Error (${error.response.status}): ${message}${code ? ` [${code}]` : ""}${hint}`;
    }
    if (error.code === "ECONNABORTED") {
      return "Error: Request timed out. The POP API did not respond in time. Please try again.";
    }
    if (error.code === "ENOTFOUND" || error.code === "ECONNREFUSED") {
      return "Error: Cannot reach POP API. Check your internet connection or try the staging environment (set POP_ENVIRONMENT=staging).";
    }
  }
  const msg = error instanceof Error ? error.message : String(error);
  return `Unexpected error: ${msg}`;
}

function getOnboardingBaseUrl(environment: Environment): string {
  return ONBOARDING_BASE_URLS[environment];
}

export async function apiOnboardingPost<T>(
  endpoint: string,
  payload: Record<string, unknown>,
  environment: Environment,
  token?: string
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
  };
  if (token) headers["X-Onboarding-Token"] = token;
  const response = await axios.post<T>(
    `${getOnboardingBaseUrl(environment)}${endpoint}`,
    payload,
    { headers, timeout: DEFAULT_TIMEOUT_MS }
  );
  return response.data;
}

export async function apiOnboardingGet<T>(
  endpoint: string,
  token: string,
  environment: Environment
): Promise<T> {
  const response = await axios.get<T>(
    `${getOnboardingBaseUrl(environment)}${endpoint}`,
    {
      headers: {
        "User-Agent": USER_AGENT,
        "X-Onboarding-Token": token,
      },
      timeout: DEFAULT_TIMEOUT_MS,
    }
  );
  return response.data;
}

function getErrorHint(status: number, code?: string): string {
  if (code === "unauthorized_user") {
    return "\nHint: Verify your POP license key is correct.";
  }
  if (code === "insufficient_level") {
    return "\nHint: This operation requires a higher plan level (Basic/Growth/Pro).";
  }
  if (code === "business_not_registered") {
    return "\nHint: Register your business details on popapi.io before using SdI/Peppol features.";
  }
  if (code === "integration_inactive") {
    return "\nHint: Activate the SdI or Peppol integration on your POP account.";
  }
  if (status === 403) {
    return "\nHint: Your plan may not include this feature. Check your subscription on popapi.io.";
  }
  if (status === 404) {
    return "\nHint: The resource was not found. Check the UUID or license key.";
  }
  return "";
}
