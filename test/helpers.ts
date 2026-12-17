export const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

export function modernRequest(id: number, method: string, params: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: { ...params, _meta: MODERN_META },
  };
}

/**
 * Per SEP-2243, every HTTP request MUST carry MCP-Protocol-Version (matching
 * the body's _meta) and Mcp-Method (matching the body's method); Mcp-Name is
 * required in addition for tools/call, resources/read, and prompts/get.
 */
export function modernHeaders(method: string, name?: string): Record<string, string> {
  return {
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
    ...(name ? { "Mcp-Name": name } : {}),
  };
}

/** A valid Peppol invoice, with synthetic data. */
export function buildInvoice(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    filename: "BE0123456789_00001",
    type: "invoice",
    version: "FPR12",
    sdi_type: "0000000",
    customer_type: "company",
    nature: "VATEX-EU-IC",
    transmitter_data: {
      transmitter_id: { country_id: "BE", id_code: "0123456789" },
      progressive: "00001",
      transmitter_format: "FPR12",
      sdi_code: "0000000",
      transmitter_contact: { phone: "+32 2 123 45 67", email: "info@example.be" },
    },
    transfer_lender: {
      personal_data: {
        tax_id_vat: { country_id: "BE", id_code: "0123456789", tax_regime: "RF01" },
        company_name: "Seller BV",
      },
      place: { address: "Rue 1", zip_code: "1000", city: "Brussels", country_id: "BE" },
      contact: { phone: "+32 2 123 45 67", email: "info@example.be" },
    },
    transferee_client: {
      personal_data: {
        tax_id_vat: { country_id: "FR", id_code: "12345678901" },
        company_name: "Client SARL",
      },
      place: { address: "Rue 2", zip_code: "75001", city: "Paris", country_id: "FR" },
    },
    invoice_body: {
      general_data: { doc_type: "TD01", currency: "EUR", date: "2026-10-23", invoice_number: "WEB1/2026" },
      total_document_amount: "100.00",
    },
    order_items: [{
      item_code: { type: "INTERNO", value: "001" },
      item_type: "product",
      gift_product: null,
      description: "Goods",
      quantity: "1.00",
      unit: "N.",
      unit_price: "100.00",
      total_price: "100.00",
      rate: "0.00",
      total_tax: 0,
    }],
    payment_data: { terms_payment: "TP02", payment_details: "MP19", payment_amount: "100.00" },
    purchase_order_data: { id: "PO-1", date: "2026-10-01" },
    overrides: { language: "en", bollo_force_apply: false },
    ...overrides,
  };
}
