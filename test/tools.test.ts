import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { handleClaudeHttpRequest, handleMcpHttpRequest } from "../src/mcpHandler.js";
import { DEFAULT_TIMEOUT_MS, SEND_TIMEOUT_MS } from "../src/constants.js";
import { buildInvoice, modernHeaders, modernRequest } from "./helpers.js";

// The POP API is replaced: each test sets its answer and reads what was sent to it.

type Json = Record<string, any>;
type ToolResult = { isError?: boolean; content: Json[]; structuredContent?: Json };

let server: Server;
let origin: string;
let sent: InternalAxiosRequestConfig[] = [];
let answer: (config: InternalAxiosRequestConfig) => unknown;
const originalAdapter = axios.defaults.adapter;

before(async () => {
  axios.defaults.adapter = async (config) => {
    sent.push(config);
    return { data: answer(config), status: 200, statusText: "OK", headers: {}, config };
  };
  server = createServer((req, res) =>
    void (req.url === "/claude" ? handleClaudeHttpRequest(req, res) : handleMcpHttpRequest(req, res))
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  axios.defaults.adapter = originalAdapter;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  sent = [];
  answer = () => ({ success: true, message: "stub" });
});

function post(path: string, method: string, params: Json, headers: Record<string, string> = {}, name?: string) {
  return fetch(origin + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test-key",
      ...modernHeaders(method, name),
      ...headers,
    },
    body: JSON.stringify(modernRequest(1, method, params)),
  });
}

async function call(name: string, args: Json, headers: Record<string, string> = {}): Promise<ToolResult> {
  const res = await post("/claude", "tools/call", { name, arguments: args }, headers, name);
  const body = (await res.json()) as Json;
  assert.ok(body.result, JSON.stringify(body));
  return body.result;
}

const payload = (index = 0): Json => JSON.parse(sent[index].data as string);
const fail = (status: number | undefined, code: string, data?: unknown) => (config: InternalAxiosRequestConfig) => {
  throw new AxiosError("failed", code, config, {}, status ? ({ status, data, headers: {}, config, statusText: "" } as never) : undefined);
};
const pdfSettings = { invoice_html: "false", doc_type_title: "Invoice", total_tax: "0.00", head: { store_info_address: "", billing: [] } };
const creditNote = { type: "credit_note", connected_invoice_data: [{ id: "WEB1/2026", date: "2026-10-23" }] };

// ─── Addresses and environments ──────────────────────────────────────────────

test("/claude has the 11 invoice tools, /mcp also the 5 onboarding tools", async () => {
  const names = async (path: string) =>
    ((await (await post(path, "tools/list", {})).json()) as Json).result.tools.map((tool: Json) => tool.name as string);
  const [claude, mcp] = [await names("/claude"), await names("/mcp")];
  assert.equal(claude.length, 11);
  assert.equal(mcp.length, 16);
  assert.deepEqual(mcp.filter((name: string) => !claude.includes(name)).every((name: string) => name.startsWith("pop_onboarding_")), true);
});

test("the environment header chooses the POP server, production without it", async () => {
  await call("pop_create_peppol_invoice", { data: buildInvoice() });
  await call("pop_create_peppol_invoice", { data: buildInvoice() }, { "X-POP-Environment": "production" });
  await call("pop_create_peppol_invoice", { data: buildInvoice() }, { "X-POP-Environment": "Staging" });
  assert.deepEqual(sent.map((config) => new URL(config.url!).hostname), ["popapi.io", "popapi.io", "staging7.popapi.io"]);
  assert.equal(payload(0).environment, undefined);
});

test("an unknown environment header is refused on both addresses, never production", async () => {
  for (const path of ["/claude", "/mcp"]) {
    const res = await post(path, "tools/list", {}, { "X-POP-Environment": "stagin" });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as Json).error_code, "invalid_pop_environment");
  }
});

test("staging always uses the sandbox and refuses anything else before calling the API", async () => {
  const staging = { "X-POP-Environment": "staging" };
  await call("pop_create_peppol_invoice", { data: buildInvoice(), submit_to_peppol: true }, staging);
  assert.equal(payload().environment, "sandbox");
  sent = [];
  for (const environment of ["live", "test", "production"]) {
    const result = await call("pop_create_peppol_invoice", { data: buildInvoice(), submit_to_peppol: true, environment }, staging);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /only accepts environment 'sandbox'/);
  }
  assert.equal(sent.length, 0);
});

// ─── Documents ───────────────────────────────────────────────────────────────

test("a credit note sends its original invoice as one object, with every tool", async () => {
  answer = () => ({ success: true, data: { active_connector: "zoho", zoho_connected: true } });
  for (const tool of [
    "pop_create_sdi_invoice", "pop_create_peppol_invoice", "pop_create_ksef_invoice",
    "pop_create_zugferd_invoice", "pop_create_pdf_invoice", "pop_sync_zoho_document",
  ]) {
    sent = [];
    if (tool === "pop_create_pdf_invoice") answer = () => Buffer.from("%PDF-1.7");
    await call(tool, { data: buildInvoice(creditNote), check_connector_status: false });
    assert.deepEqual(payload().data.connected_invoice_data, { id: "WEB1/2026", date: "2026-10-23" }, tool);
    answer = () => ({ success: true });
  }
});

test("two original invoices are refused with a clear reason", async () => {
  const two = [{ id: "1", date: "2026-10-01" }, { id: "2", date: "2026-10-02" }];
  const res = await post("/claude", "tools/call",
    { name: "pop_create_peppol_invoice", arguments: { data: buildInvoice({ ...creditNote, connected_invoice_data: two }) } }, {}, "pop_create_peppol_invoice");
  assert.match(await res.text(), /only one original invoice/);
  assert.equal(sent.length, 0);
});

test("the PDF comes back undamaged, as a file", async () => {
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xe9])]);
  answer = () => pdf;
  const result = await call("pop_create_pdf_invoice", { data: buildInvoice({ pdf: pdfSettings }) });
  const { resource } = result.content[1];
  assert.equal(resource.mimeType, "application/pdf");
  assert.deepEqual(Buffer.from(resource.blob, "base64"), pdf);
  assert.equal(sent[0].responseType, "arraybuffer");
});

test("the HTML version comes back as text", async () => {
  answer = () => Buffer.from("<html>Fattura è</html>");
  const result = await call("pop_create_pdf_invoice", { data: buildInvoice({ pdf: { ...pdfSettings, invoice_html: "true" } }) });
  assert.equal(result.content[0].text, "<html>Fattura è</html>");
});

test("PDF and ZUGFeRD pages get the customer and the supplier of the invoice", async () => {
  for (const tool of ["pop_create_pdf_invoice", "pop_create_zugferd_invoice"]) {
    sent = [];
    answer = () => (tool === "pop_create_pdf_invoice" ? Buffer.from("%PDF-1.7") : { success: true });
    await call(tool, { data: buildInvoice({ pdf: pdfSettings }) });
    const { pdf } = payload().data;
    assert.equal(pdf.billing.company, "Client SARL", tool);
    assert.equal(pdf.billing.city, "Paris", tool);
    assert.equal(pdf.head.store_info_address, "Rue 1, 1000 Brussels, BE", tool);
  }
});

test("given billing and shipping addresses are used, with both address lines", async () => {
  answer = () => Buffer.from("%PDF-1.7");
  const address = { company: "Other SA", address_1: "Rue 9", address_2: "B 2", city: "Lyon", postcode: "69001", country: "FR" };
  const head = { store_info_address: "My shop", billing: [address], shipping: [{ ...address, city: "Nice" }] };
  await call("pop_create_pdf_invoice", { data: buildInvoice({ pdf: { ...pdfSettings, head } }) });
  const { pdf } = payload().data;
  assert.deepEqual([pdf.billing.company, pdf.billing.address_1, pdf.shipping.city, pdf.head.store_info_address], ["Other SA", "Rue 9, B 2", "Nice", "My shop"]);
});

test("the PDF is emailed only when send_email is true", async () => {
  answer = () => Buffer.from("%PDF-1.7");
  const data = buildInvoice({ pdf: { ...pdfSettings, email_invoice: { to: ["customer@example.com"] } } });
  const result = await call("pop_create_pdf_invoice", { data });
  assert.equal(payload().data.pdf.email_invoice, undefined);
  assert.match(result.content[0].text, /No email was sent/);

  answer = () => Buffer.from('{"success":true,"sent_to":["customer@example.com"]}');
  await call("pop_create_pdf_invoice", { data, send_email: true });
  assert.deepEqual(payload(1).data.pdf.email_invoice, { to: ["customer@example.com"] });
});

test("an API error of the PDF tool keeps its message", async () => {
  answer = fail(422, "ERR_BAD_REQUEST", Buffer.from('{"code":"tax_regime_mismatch","message":"Wrong tax regime"}'));
  const result = await call("pop_create_pdf_invoice", { data: buildInvoice({ pdf: pdfSettings }) });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Wrong tax regime \[tax_regime_mismatch\]/);
});

// ─── SdI status ──────────────────────────────────────────────────────────────

test("the SdI status shows the notifications", async () => {
  const uuid = "00000000-0000-4000-8000-000000000001";
  answer = () => ({
    success: true, code: 200,
    data: { "hydra:member": [{ type: "NS", created_at: "2026-12-01", message: { "@type": "x", lista_errori: ["00311"], note: null } }] },
  });
  const { text } = (await call("pop_get_invoice_status", { uuid })).content[0];
  assert.match(text, /## NS: REJECTED by SdI/);
  assert.match(text, /lista_errori: \["00311"\]/);
  assert.doesNotMatch(text, /@type|note/);

  answer = () => ({ success: true, code: 200, data: { "hydra:member": [] } });
  assert.match((await call("pop_get_invoice_status", { uuid })).content[0].text, /No notifications available yet/);
});

// ─── Sending ─────────────────────────────────────────────────────────────────

test("sending waits longer than generating", async () => {
  await call("pop_create_peppol_invoice", { data: buildInvoice() });
  await call("pop_create_peppol_invoice", { data: buildInvoice(), submit_to_peppol: true });
  assert.deepEqual(sent.map((config) => config.timeout), [DEFAULT_TIMEOUT_MS, SEND_TIMEOUT_MS]);
});

test("no answer after sending warns against sending again, and not after generating", async () => {
  for (const failure of [fail(undefined, "ECONNABORTED"), fail(undefined, "ECONNRESET"), fail(504, "ERR_BAD_RESPONSE", "<html>")]) {
    answer = failure;
    const submitted = await call("pop_create_sdi_invoice", { data: buildInvoice(), submit_to_sdi: true });
    assert.match(submitted.content[0].text, /may have been sent.*Do NOT send it again/s);
    const generated = await call("pop_create_sdi_invoice", { data: buildInvoice() });
    assert.equal(generated.isError, true);
    assert.doesNotMatch(generated.content[0].text, /may have been sent/);
  }
  answer = fail(undefined, "ENOTFOUND");
  const offline = await call("pop_create_sdi_invoice", { data: buildInvoice(), submit_to_sdi: true });
  assert.doesNotMatch(offline.content[0].text, /may have been sent/);
});

test("a refused invoice is never reported as created", async () => {
  answer = () => ({ success: false, integration: "sdi-via-pop", code: 400, message: "Invalid input", xml_string: "<secret/>" });
  const refused = await call("pop_create_sdi_invoice", { data: buildInvoice(), submit_to_sdi: true });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /NOT sent[\s\S]*Invalid input/);
  assert.doesNotMatch(refused.content[0].text, /Successfully|<secret/);

  answer = () => ({ success: false, integration: "peppol-via-pop", code: 0, message: "Request failed - cURL error 28" });
  const unknown = await call("pop_create_peppol_invoice", { data: buildInvoice(), submit_to_peppol: true });
  assert.match(unknown.content[0].text, /Result unknown[\s\S]*Do NOT send it again/);
});

test("a sent invoice shows its UUID and the right tool to follow it", async () => {
  answer = () => ({ success: true, integration: "x", code: 202, message: "Invoice sent successfully!", data: { uuid: "u-1" } });
  const sdi = await call("pop_create_sdi_invoice", { data: buildInvoice(), submit_to_sdi: true });
  assert.match(sdi.content[0].text, /Created Successfully[\s\S]*u-1[\s\S]*pop_get_invoice_status/);
  const peppol = await call("pop_create_peppol_invoice", { data: buildInvoice(), submit_to_peppol: true });
  assert.match(peppol.content[0].text, /pop_get_peppol_document/);
});

test("the tools offer only the create action, which is the only one POP accepts", async () => {
  const integration = { use: "sdi", action: "delete" };
  const res = await post("/claude", "tools/call", { name: "pop_create_sdi_invoice", arguments: { data: buildInvoice(), integration } }, {}, "pop_create_sdi_invoice");
  await res.text();
  assert.equal(sent.length, 0);
});
