import type { IncomingMessage, ServerResponse } from "node:http";
import { handleClaudeHttpRequest, handleMcpOptions } from "../src/mcpHandler.js";

// Vercel Node.js serverless function backing the /claude endpoint (see
// vercel.json), used by the Claude plugin. Same as api/mcp.ts, without the
// onboarding tools.
export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  if (req.method === "OPTIONS") {
    handleMcpOptions(res);
    return;
  }

  await handleClaudeHttpRequest(req, res);
}
