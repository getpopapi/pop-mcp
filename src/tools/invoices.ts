import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { apiGet, apiPost, handleApiError, RequestError } from "../client.js";
import { API_ENDPOINTS, VERSION } from "../constants.js";
import {
  InvoiceDataSchema,
  SdiIntegrationSchema,
  PeppolIntegrationSchema,
  WebhookIntegrationSchema,
  FattureIntegrationSchema,
} from "../schemas/invoice.js";
import { toApiData, toApiPageData } from "../payload.js";
import type { ApiContext, CreateInvoiceResponse } from "../types.js";

const AnyIntegrationSchema = z.discriminatedUnion("use", [
  SdiIntegrationSchema,
  PeppolIntegrationSchema,
  WebhookIntegrationSchema,
  FattureIntegrationSchema,
]);

const CreateSdiInvoiceSchema = z.object({
  data: InvoiceDataSchema.describe("Full invoice data object"),
  submit_to_sdi: z.boolean().default(false)
    .describe("If true, automatically submits the invoice to the Italian SdI (Sistema di Interscambio). Requires active SdI via POP integration (Growth+ plan)."),
  integration: z.union([
    SdiIntegrationSchema,
    WebhookIntegrationSchema,
    FattureIntegrationSchema,
  ]).optional().describe("Integration configuration — use this to override the default behaviour or deliver via webhook/Fatture in Cloud. Overrides submit_to_sdi if set."),
  plugin_version: z.string().optional().describe("Caller application version"),
  site_title: z.string().optional().describe("Site/shop title"),
  site_url: z.string().url().optional().describe("Site/shop URL"),
  environment: z.string().optional().describe("Target environment (e.g. 'sandbox')"),
});

const CreatePeppolInvoiceSchema = z.object({
  data: InvoiceDataSchema.describe("Full invoice data object. Note: Peppol only supports company and freelance customer types. data.nature is the VAT exemption code chosen by the user (never by the model); data.delivery_data.country is needed for 'VATEX-EU-IC'."),
  submit_to_peppol: z.boolean().default(false)
    .describe("If true, automatically submits to the Peppol network. Requires active Peppol via POP integration."),
  integration: z.union([
    PeppolIntegrationSchema,
    WebhookIntegrationSchema,
  ]).optional().describe("Integration configuration override"),
  plugin_version: z.string().optional(),
  site_title: z.string().optional(),
  site_url: z.string().url().optional(),
  environment: z.string().optional().describe("Target environment (e.g. 'sandbox')"),
});

const CreatePdfInvoiceSchema = z.object({
  data: InvoiceDataSchema.describe("Full invoice data object. Must include data.pdf configuration for PDF-specific settings."),
  send_email: z.boolean().default(false)
    .describe("If true, emails the PDF to recipients in data.pdf.email_invoice.to (max 3 addresses, Basic+ plan required)."),
  plugin_version: z.string().optional(),
  site_title: z.string().optional(),
  site_url: z.string().url().optional(),
  environment: z.string().optional().describe("Target environment (e.g. 'sandbox')"),
});

const CreateKsefInvoiceSchema = z.object({
  data: InvoiceDataSchema.describe("Full invoice data object for KSeF FA(3) generation"),
  integration: z.object({
    use: z.enum(["ksef", "ksef-via-pop"]),
    action: z.enum(["create"]).default("create"),
  }).strict().optional().describe("Optional KSeF provider submission configuration"),
  plugin_version: z.string().optional(),
  site_title: z.string().optional(),
  site_url: z.string().url().optional(),
  environment: z.string().optional().describe("Target environment (e.g. 'sandbox')"),
});

const CreateZugferdInvoiceSchema = z.object({
  data: InvoiceDataSchema.describe("Full invoice data object for ZUGFeRD/Factur-X generation"),
  plugin_version: z.string().optional(),
  site_title: z.string().optional(),
  site_url: z.string().url().optional(),
  environment: z.string().optional().describe("Target environment (e.g. 'sandbox')"),
});

const SyncZohoDocumentSchema = z.object({
  data: InvoiceDataSchema.describe("Full invoice data object for Zoho synchronization"),
  check_connector_status: z.boolean().default(true)
    .describe("Check that the account's Zoho connector is active before synchronizing"),
  plugin_version: z.string().optional(),
  site_title: z.string().optional(),
  site_url: z.string().url().optional(),
  environment: z.string().optional().describe("Target environment (e.g. 'sandbox')"),
});

function buildBasePayload(
  apiKey: string,
  data: Record<string, unknown>,
  extras?: {
    plugin_version?: string;
    site_title?: string;
    site_url?: string;
    environment?: string;
  }
): Record<string, unknown> {
  return {
    license_key: apiKey,
    user_agent: "pop-mcp",
    user_agent_version: VERSION,
    ...(extras?.plugin_version ? { plugin_version: extras.plugin_version } : {}),
    ...(extras?.site_title ? { site_title: extras.site_title } : {}),
    ...(extras?.site_url ? { site_url: extras.site_url } : {}),
    ...(extras?.environment ? { environment: extras.environment } : {}),
    data,
  };
}

/**
 * The answer of /create-xml and /create-ubl when it is not a plain document. The API
 * answers with HTTP 200 also when SdI, Peppol or the integration refused the invoice.
 */
function toInvoiceResult(result: CreateInvoiceResponse, trackingTool: string) {
  const structuredContent = result as unknown as Record<string, unknown>;
  const lines: string[] = [];

  if (result.success === false) {
    const { xml_string: _xml, body: _body, ...details } = structuredContent;
    const code = Number(result.code);
    // 0: no answer. 5xx, or 2xx without a readable body: it may have been accepted.
    const unknown = Boolean(result.integration) && (code === 0 || code === 200 || code === 202 || code >= 500);
    lines.push(
      unknown ? "# Result unknown" : "# The invoice was NOT sent",
      "",
      unknown
        ? "The document may have been sent. Do NOT send it again: first check on popapi.io whether it went through."
        : "Show the user the reason and ask how to proceed.",
      "",
      JSON.stringify(details, null, 2)
    );
    return { isError: true, content: [{ type: "text" as const, text: lines.join("\n") }], structuredContent };
  }

  lines.push("# Invoice Created Successfully", "");
  if (result.document_number) lines.push(`**Document Number:** ${result.document_number}`);
  if (result.message) lines.push(`**Status:** ${result.message}`);
  if (result.integration) {
    lines.push("", "## Submission Details");
    lines.push(`**Integration:** ${result.integration}`);
    if (result.data?.uuid) {
      lines.push(`**UUID:** ${result.data.uuid}`);
      lines.push("", `_Use \`${trackingTool}\` with this UUID to track the invoice._`);
    }
    if (result.code) lines.push(`**Code:** ${result.code}`);
  }
  if (result.pdf_url) {
    lines.push("", `**PDF URL:** ${result.pdf_url}`);
  }
  return { content: [{ type: "text" as const, text: lines.join("\n") }], structuredContent };
}

export function registerInvoiceTools(server: McpServer, ctx: ApiContext): void {
  // ── Create SdI (FatturaPA XML) Invoice ───────────────────────────────────
  server.registerTool(
    "pop_create_sdi_invoice",
    {
      title: "Create SdI / FatturaPA Invoice (XML)",
      description: `Generate an Italian FatturaPA electronic invoice in XML format and optionally submit it to the SdI (Sistema di Interscambio).

This tool creates a compliant FatturaPA XML document that satisfies Italian e-invoicing regulations (D.Lgs. 127/2015). The invoice can be generated locally (XML only) or submitted directly to SdI for B2B/B2C delivery.

Key facts:
- Supports invoice types: TD01 (invoice) and TD04 (credit note)
- Customer types: private, company, freelance
- For Private customers: sdi_type must be '0000000' and tax_id_code (codice fiscale) is required
- Invoices to the Public Administration (version 'FPA12') are not supported yet
- VAT rates: 22%, 10%, 5%, 4%, 0% (with nature code required when 0%)
- Submission to SdI requires Growth+ plan with active SdI via POP integration

Returns: XML document string when not submitting, or JSON with UUID when submitting.

Args:
  - data: Complete invoice data (transmitter, supplier, customer, line items, payment)
  - submit_to_sdi: Set true to automatically submit to SdI (requires active integration)
  - integration: Override integration config (sdi-via-pop, pop-to-webhook, fatture-in-cloud)`,
      inputSchema: CreateSdiInvoiceSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const integration =
          params.integration ??
          (params.submit_to_sdi ? { use: "sdi-via-pop" as const, action: "create" as const } : undefined);

        const payload = {
          ...buildBasePayload(ctx.apiKey, toApiData(params.data), {
            plugin_version: params.plugin_version,
            site_title: params.site_title,
            site_url: params.site_url,
            environment: params.environment,
          }),
          ...(integration ? { integration } : {}),
        };

        const result = await apiPost<string | CreateInvoiceResponse>(
          API_ENDPOINTS.createXml,
          payload,
          ctx,
          { sends: Boolean(integration) }
        );

        if (typeof result === "string") {
          try {
            return toInvoiceResult(JSON.parse(result) as CreateInvoiceResponse, "pop_get_invoice_status");
          } catch {
            return { content: [{ type: "text", text: result }] };
          }
        }

        return toInvoiceResult(result, "pop_get_invoice_status");
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: handleApiError(error, { sends: params.submit_to_sdi || Boolean(params.integration) }) }],
        };
      }
    }
  );

  server.registerTool(
    "pop_create_ksef_invoice",
    {
      title: "Create KSeF Invoice (FA(3) XML)",
      description: `Generate a Polish KSeF FA(3) XML invoice or credit note.

The POP Cloud API performs the authoritative KSeF fiscal validation and can optionally submit the document through the configured KSeF provider integration. KSeF onboarding and legal-entity configuration must be completed for provider submission.`,
      inputSchema: CreateKsefInvoiceSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      try {
        const payload = {
          ...buildBasePayload(ctx.apiKey, toApiData(params.data), {
            plugin_version: params.plugin_version,
            site_title: params.site_title,
            site_url: params.site_url,
            environment: params.environment,
          }),
          ...(params.integration ? { integration: params.integration } : {}),
        };
        const result = await apiPost<unknown>(API_ENDPOINTS.createKsefXml, payload, ctx, { sends: Boolean(params.integration) });
        return { content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }], structuredContent: typeof result === "object" && result !== null ? result as Record<string, unknown> : undefined };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: handleApiError(error, { sends: Boolean(params.integration) }) }] };
      }
    }
  );

  server.registerTool(
    "pop_create_zugferd_invoice",
    {
      title: "Create ZUGFeRD / Factur-X Invoice",
      description: `Generate a ZUGFeRD/Factur-X document package containing a visual PDF, EN16931 CII XML, and hybrid PDF with embedded XML.

The POP Cloud API performs the authoritative document and fiscal validation and returns structured generation metadata.`,
      inputSchema: CreateZugferdInvoiceSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      try {
        const result = await apiPost<unknown>(
          API_ENDPOINTS.createZugferd,
          buildBasePayload(ctx.apiKey, toApiPageData(params.data), {
            plugin_version: params.plugin_version,
            site_title: params.site_title,
            site_url: params.site_url,
            environment: params.environment,
          }),
          ctx
        );
        return { content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }], structuredContent: typeof result === "object" && result !== null ? result as Record<string, unknown> : undefined };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: handleApiError(error) }] };
      }
    }
  );

  server.registerTool(
    "pop_sync_zoho_document",
    {
      title: "Sync Invoice to Zoho",
      description: `Synchronize an invoice or credit note with the account's native Zoho Books/Invoice connector.

The connector status is checked first by default. TD04 credit notes require a reference in connected_invoice_data, and the POP Cloud API performs the authoritative Zoho payload validation and mapping.`,
      inputSchema: SyncZohoDocumentSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      try {
        if (params.check_connector_status) {
          const status = await apiGet<{ data?: { active_connector?: string; zoho_connected?: boolean } }>(API_ENDPOINTS.zohoStatus, ctx);
          if (status?.data?.active_connector !== "zoho" || status?.data?.zoho_connected !== true) {
            throw new RequestError("Zoho integration is not active for this account. Enable it from the POP account panel before using this action.");
          }
        }
        const result = await apiPost<unknown>(
          API_ENDPOINTS.zohoSync,
          buildBasePayload(ctx.apiKey, toApiData(params.data), {
            plugin_version: params.plugin_version,
            site_title: params.site_title,
            site_url: params.site_url,
            environment: params.environment,
          }),
          ctx,
          { sends: true }
        );
        return { content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }], structuredContent: typeof result === "object" && result !== null ? result as Record<string, unknown> : undefined };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: handleApiError(error, { sends: true }) }] };
      }
    }
  );

  // ── Create Peppol (UBL) Invoice ───────────────────────────────────────────
  server.registerTool(
    "pop_create_peppol_invoice",
    {
      title: "Create Peppol / UBL Invoice",
      description: `Generate a Peppol e-invoice in UBL 2.1 format and optionally submit it to the Peppol network.

Peppol (Pan-European Public Procurement Online) enables cross-border B2B electronic invoicing across Europe. The API generates a compliant UBL 2.1 XML document.

Restrictions:
- Customer type must be 'company' or 'freelance' (Peppol does not support private individuals)
- Submission requires active Peppol via POP integration (Basic+ plan)
- The customer must have a valid Peppol participant ID

VAT exemption (zero-rate lines):
- data.nature is the VAT exemption code (a VATEX code such as VATEX-EU-G, VATEX-EU-IC, VATEX-EU-AE or VATEX-EU-O; these are examples, not a complete list). The POP API verifies the code and is the only judge of whether it is valid.
- You must NOT choose the exemption code yourself. It comes from the user: if it is missing, ask. Never infer it from the countries, the vies flag or the VAT rate, and never change it.
- The POP API requires data.delivery_data.country (ISO alpha-2, country only, never the address) when the code is 'VATEX-EU-IC'. Ask the user for it, do not guess. data.delivery_data.date is optional (defaults to the document date).
- A credit note must carry the same delivery_data (same country) as the invoice it reverses.
- If the API returns an error, show it to the user in your own words and ask how to proceed. Do NOT retry with a different exemption code.

Returns: UBL XML string or JSON with UUID when submitting to the network.

Args:
  - data: Complete invoice data (customer_type must be 'company' or 'freelance')
  - submit_to_peppol: Set true to submit to Peppol network
  - integration: Override integration config`,
      inputSchema: CreatePeppolInvoiceSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const integration =
          params.integration ??
          (params.submit_to_peppol ? { use: "peppol-via-pop" as const, action: "create" as const } : undefined);

        const payload = {
          ...buildBasePayload(ctx.apiKey, toApiData(params.data), {
            plugin_version: params.plugin_version,
            site_title: params.site_title,
            site_url: params.site_url,
            environment: params.environment,
          }),
          ...(integration ? { integration } : {}),
        };

        const result = await apiPost<string | CreateInvoiceResponse>(
          API_ENDPOINTS.createUbl,
          payload,
          ctx,
          { sends: Boolean(integration) }
        );

        if (typeof result === "string") {
          try {
            return toInvoiceResult(JSON.parse(result) as CreateInvoiceResponse, "pop_get_peppol_document");
          } catch {
            return { content: [{ type: "text", text: result }] };
          }
        }

        return toInvoiceResult(result, "pop_get_peppol_document");
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: handleApiError(error, { sends: params.submit_to_peppol || Boolean(params.integration) }) }],
        };
      }
    }
  );

  // ── Create PDF Invoice ────────────────────────────────────────────────────
  server.registerTool(
    "pop_create_pdf_invoice",
    {
      title: "Create PDF Invoice",
      description: `Generate a PDF invoice with optional branding and email delivery.

Creates a printable PDF invoice. Can include company logo, custom footer, and billing/shipping addresses. The PDF can be emailed automatically to up to 3 recipients (Basic+ plan required for email).

Configuration via data.pdf:
  - invoice_html: 'true' to get a printable HTML version instead of the PDF file
  - doc_type_title: Title shown on document (e.g. 'Invoice', 'Receipt', 'Credit Note')
  - logo_url: Company logo URL (HTTPS)
  - head.store_info_address: Supplier address displayed in header
  - head.billing: One customer billing address. With an empty list, the customer of the invoice is used
  - email_invoice.to: Array of up to 3 recipient emails (requires Basic+ plan)
  - email_invoice.from: Reply-to email address
  - footer_text: Custom footer message

Returns: the PDF as an attached file, the HTML text, or confirmation JSON with email delivery status.

Args:
  - data: Invoice data with data.pdf configuration populated
  - send_email: Set true to deliver PDF via email (requires email_invoice in data.pdf). Otherwise no email is sent`,
      inputSchema: CreatePdfInvoiceSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        // The API sends the email whenever data.pdf.email_invoice is present.
        const data = toApiPageData(params.data);
        const { email_invoice: email, ...page } = data.pdf;
        const sends = params.send_email && Boolean(email);
        const payload = buildBasePayload(ctx.apiKey, { ...data, pdf: sends ? data.pdf : page }, {
          plugin_version: params.plugin_version,
          site_title: params.site_title,
          site_url: params.site_url,
          environment: params.environment,
        });

        const body = Buffer.from(
          await apiPost<ArrayBuffer>(API_ENDPOINTS.createPdf, payload, ctx, { sends, binary: true })
        );
        if (body.subarray(0, 5).toString("latin1") !== "%PDF-") {
          // The HTML version, or the JSON answer after an email.
          return { content: [{ type: "text", text: body.toString("utf8") }] };
        }

        const filename = `${params.data.filename.replace(/\.pdf$/i, "")}.pdf`;
        const note = params.send_email
          ? " No email was sent, because data.pdf.email_invoice is missing."
          : email
            ? " No email was sent, because send_email is not true."
            : "";
        return {
          content: [
            { type: "text", text: `PDF created: ${filename} (${body.length} bytes). The file is attached.${note}` },
            {
              type: "resource",
              resource: {
                uri: `pop://invoices/${encodeURIComponent(filename)}`,
                mimeType: "application/pdf",
                blob: body.toString("base64"),
              },
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: handleApiError(error, { sends: params.send_email }) }],
        };
      }
    }
  );
}
