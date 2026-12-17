import type { IncomingMessage, ServerResponse } from "node:http";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createPopServer } from "./mcpServer.js";
import type { Environment } from "./types.js";

// Node-http handlers for the Vercel serverless functions backing /mcp and
// /claude (see api/ + vercel.json). They differ only in their tools: /claude,
// used by the Claude plugin, leaves the onboarding tools out. MCP 2026-07-28 is stateless: every request
// self-describes its protocol version and capabilities, so createMcpHandler
// builds one fresh McpServer per request from the factory below — no session
// ID, no handshake to track. Multi-tenant: the POP license key arrives
// per-request via Authorization: Bearer <key> and is never stored
// server-side (see ApiContext in src/types.ts).

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, X-POP-Environment",
};

/**
 * X-POP-Environment chooses the POP server, otherwise the deployment's default is
 * used. Undefined for an unknown value: it must never become production by mistake.
 */
function resolveEnvironment(header: string | null | undefined): Environment | undefined {
  const value = (header?.trim() || process.env.POP_ENVIRONMENT || "production").toLowerCase();
  return value === "production" || value === "staging" ? value : undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", ...CORS_HEADERS });
  res.end(JSON.stringify(body));
}

function unauthorized(res: ServerResponse, message: string): void {
  sendJson(res, 401, { error_code: "unauthorized_user", message });
}

function extractBearerToken(authHeader: string | null | undefined): string | undefined {
  const [scheme, token] = (authHeader ?? "").split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : undefined;
}

// Built once per process and reused across requests (the recommended
// createMcpHandler usage): the handler itself holds no per-tenant state,
// only per-request McpServer instances minted by the factory below.
// legacy: "stateless" also serves clients that use an MCP version before 2026-07-28.
function createNodeHandler(options: { onboarding: boolean }) {
  return toNodeHandler(
    createMcpHandler(
      (ctx) => {
        const headers = ctx.requestInfo?.headers;
        const environment = resolveEnvironment(headers?.get("x-pop-environment"));
        if (!environment) throw new Error("Unknown POP environment");
        return createPopServer(
          { apiKey: extractBearerToken(headers?.get("authorization")) ?? "", environment },
          options
        );
      },
      { legacy: "stateless" }
    )
  );
}

const fullHandler = createNodeHandler({ onboarding: true });
const claudeHandler = createNodeHandler({ onboarding: false });

/**
 * Handles CORS preflight for the MCP endpoints. Shared by local dev
 * (node:http) and the Vercel serverless function.
 */
export function handleMcpOptions(res: ServerResponse): void {
  res.writeHead(204, CORS_HEADERS);
  res.end();
}

/**
 * Handles a single MCP HTTP request. The Authorization header is validated
 * here, ahead of the SDK handler, so a missing/malformed key gets our own
 * `401 unauthorized_user` shape instead of a generic protocol error.
 */
async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  nodeHandler: typeof fullHandler
): Promise<void> {
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    res.setHeader(key, value);
  }

  if (!extractBearerToken(req.headers.authorization)) {
    unauthorized(
      res,
      "Missing or invalid Authorization header. Expected: Authorization: Bearer <license_key>"
    );
    return;
  }

  const environment = req.headers["x-pop-environment"];
  if (!resolveEnvironment(Array.isArray(environment) ? environment.join() : environment)) {
    sendJson(res, 400, {
      error_code: "invalid_pop_environment",
      message: "X-POP-Environment must be 'production' or 'staging'.",
    });
    return;
  }

  try {
    await nodeHandler(req, res);
  } catch (error) {
    console.error("Error handling MCP request:", error instanceof Error ? error.message : error);
    if (!res.headersSent) {
      sendJson(res, 500, { error: "Internal server error" });
    }
  }
}

/** /mcp: all the tools. */
export function handleMcpHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  return handleRequest(req, res, fullHandler);
}

/** /claude: the tools of the Claude plugin, without onboarding. */
export function handleClaudeHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  return handleRequest(req, res, claudeHandler);
}
