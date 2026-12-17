import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { apiPost, handleApiError } from "../client.js";
import { API_ENDPOINTS, CHARACTER_LIMIT } from "../constants.js";
import type { ApiContext, NotificationsResponse, DocumentNotification } from "../types.js";

const GetInvoiceStatusSchema = z.object({
  uuid: z.string().uuid().describe("Invoice UUID returned by pop_create_sdi_invoice when submit_to_sdi=true"),
  response_format: z.enum(["markdown", "json"]).default("markdown")
    .describe("Output format: 'markdown' for human-readable, 'json' for structured data"),
  environment: z.string().optional().describe("Target environment (e.g. 'sandbox')"),
});

const GetPeppolDocumentSchema = z.object({
  uuid: z.string().uuid().describe("Peppol document UUID returned by pop_create_peppol_invoice when submit_to_peppol=true"),
  zone: z.string().length(2).optional()
    .describe("Country code of the Peppol access point zone (e.g. 'BE' for Belgium). Required for some countries."),
  type: z.enum(["invoice", "credit-note"]).default("invoice")
    .describe("Document type to retrieve: invoice or credit-note"),
  response_format: z.enum(["markdown", "json"]).default("markdown"),
  environment: z.string().optional().describe("Target environment (e.g. 'sandbox')"),
});

const GetSdiDocumentSchema = z.object({
  uuid: z.string().uuid().describe("SdI document UUID to retrieve"),
  response_format: z.enum(["markdown", "json"]).default("markdown"),
  environment: z.string().optional().describe("Target environment (e.g. 'sandbox')"),
});

const SDI_NOTIFICATIONS: Record<string, string> = {
  RC: "delivered to the customer",
  MC: "accepted by SdI, but not delivered to the customer",
  NS: "REJECTED by SdI",
  NE: "answer of the customer",
  DT: "no answer from the customer within the time limit",
  AT: "accepted by SdI, but delivery was not possible",
};

function formatNotifications(
  notifications: DocumentNotification[],
  uuid: string
): string {
  if (!notifications.length) {
    return `# SdI Status for Invoice ${uuid}\n\nNo notifications available yet. The invoice may still be processing. Try again in a few minutes.`;
  }

  const lines = [`# SdI notifications for invoice ${uuid}`];
  for (const { type, created_at: date, message } of notifications) {
    lines.push("", `## ${type}: ${SDI_NOTIFICATIONS[type] ?? "see the details"}`);
    if (date) lines.push(`- Date: ${date}`);
    // Without the JSON-LD fields and the empty ones.
    const details = Object.entries(message ?? {}).filter(([key, value]) => !key.startsWith("@") && value !== null);
    for (const [key, value] of details) {
      lines.push(`- ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
    }
  }
  return lines.join("\n");
}

export function registerStatusTools(server: McpServer, ctx: ApiContext): void {
  // ── Get Invoice Status (SdI Notifications) ───────────────────────────────
  server.registerTool(
    "pop_get_invoice_status",
    {
      title: "Get SdI Invoice Status",
      description: `Retrieve the SdI processing status and notifications for a submitted invoice.

After submitting an invoice to the Italian SdI (Sistema di Interscambio), the system processes it asynchronously and sends notifications. This tool polls the current status and all notifications.

SdI notification statuses:
${Object.entries(SDI_NOTIFICATIONS).map(([code, meaning]) => `  - ${code}: ${meaning}`).join("\n")}

Note: SdI processing can take from minutes to hours. No notifications, or a 404 error, means that SdI has not answered yet: wait and retry, and never submit the invoice again because of it.

Args:
  - uuid: The UUID returned by pop_create_sdi_invoice (when submit_to_sdi=true)
  - response_format: 'markdown' for readable output, 'json' for structured data`,
      inputSchema: GetInvoiceStatusSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const result = await apiPost<NotificationsResponse>(
          API_ENDPOINTS.documentNotifications,
          {
            license_key: ctx.apiKey,
            ...(params.environment ? { environment: params.environment } : {}),
            integration: { uuid: params.uuid },
          },
          ctx
        );

        if (params.response_format === "json") {
          const text = JSON.stringify(result, null, 2);
          return {
            content: [{ type: "text", text }],
            structuredContent: result as unknown as Record<string, unknown>,
          };
        }

        const text = formatNotifications(result.data?.["hydra:member"] ?? [], params.uuid);
        return {
          content: [{ type: "text", text }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: handleApiError(error) }],
        };
      }
    }
  );

  // ── Get Peppol Document ───────────────────────────────────────────────────
  server.registerTool(
    "pop_get_peppol_document",
    {
      title: "Get Peppol Document",
      description: `Retrieve a Peppol document from the network by UUID.

After a Peppol invoice is submitted, use this tool to retrieve the processed document or check its delivery status on the Peppol network.

Args:
  - uuid: The Peppol document UUID from pop_create_peppol_invoice
  - zone: Country code for the Peppol access point (e.g. 'BE' for Belgium). Required for some regions.
  - response_format: Output format`,
      inputSchema: GetPeppolDocumentSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const integration: Record<string, string> = { uuid: params.uuid };
        if (params.zone) integration.zone = params.zone.toUpperCase();

        const result = await apiPost<unknown>(
          API_ENDPOINTS.peppolDocumentGet,
          {
            license_key: ctx.apiKey,
            ...(params.environment ? { environment: params.environment } : {}),
            integration,
            type: params.type,
          },
          ctx
        );

        let text: string;
        if (typeof result === "string") {
          text = result;
        } else {
          text = JSON.stringify(result, null, 2);
        }

        if (text.length > CHARACTER_LIMIT) {
          text = text.substring(0, CHARACTER_LIMIT) + "\n\n[Response truncated — document exceeds character limit]";
        }

        return { content: [{ type: "text", text }] };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: handleApiError(error) }],
        };
      }
    }
  );

  // ── Get SdI Document ─────────────────────────────────────────────────────
  server.registerTool(
    "pop_get_sdi_document",
    {
      title: "Get SdI Document",
      description: `Retrieve an SdI document from POP storage by UUID.

Fetches a previously submitted or preserved SdI (FatturaPA) document. Useful for auditing, re-downloading, or verifying stored invoices.

Requires: Growth+ plan with active SdI via POP integration.

Args:
  - uuid: The SdI document UUID
  - response_format: 'markdown' for readable summary, 'json' for raw data`,
      inputSchema: GetSdiDocumentSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const result = await apiPost<unknown>(
          API_ENDPOINTS.sdiDocumentGet,
          {
            license_key: ctx.apiKey,
            ...(params.environment ? { environment: params.environment } : {}),
            integration: { uuid: params.uuid },
          },
          ctx
        );

        let text: string;
        if (typeof result === "string") {
          text = result;
        } else {
          text = JSON.stringify(result, null, 2);
        }

        if (text.length > CHARACTER_LIMIT) {
          text = text.substring(0, CHARACTER_LIMIT) + "\n\n[Response truncated]";
        }

        return { content: [{ type: "text", text }] };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: handleApiError(error) }],
        };
      }
    }
  );
}
