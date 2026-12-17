import { McpServer } from "@modelcontextprotocol/server";
import { registerInvoiceTools } from "./tools/invoices.js";
import { registerStatusTools } from "./tools/status.js";
import { registerAdvancedTools } from "./tools/advanced.js";
import { registerOnboardingTools } from "./tools/onboarding.js";
import { VERSION } from "./constants.js";
import type { ApiContext } from "./types.js";

/**
 * Builds a fresh McpServer with all registered tools against the given
 * ApiContext. Shared by the stdio entry point (src/cli.ts) and the
 * Vercel HTTP entry point (src/mcpHandler.ts) so tool wiring only lives
 * in one place. The Claude plugin address leaves the onboarding tools out:
 * its users create their account on popapi.io.
 */
export function createPopServer(ctx: ApiContext, { onboarding = true } = {}): McpServer {
  const server = new McpServer(
    {
      name: "pop-mcp",
      version: VERSION,
    },
    {
      // The tool catalog of an address is identical for every POP license key,
      // so it's safe for shared/public caching across tenants.
      cacheHints: {
        "tools/list": { ttlMs: 3_600_000, cacheScope: "public" },
        "server/discover": { ttlMs: 3_600_000, cacheScope: "public" },
      },
    }
  );

  registerInvoiceTools(server, ctx);
  registerStatusTools(server, ctx);
  registerAdvancedTools(server, ctx);
  if (onboarding) registerOnboardingTools(server, ctx);

  return server;
}
