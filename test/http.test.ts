import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { handleMcpHttpRequest, handleMcpOptions } from "../src/mcpHandler.js";
import { modernRequest, modernHeaders } from "./helpers.js";

let server: Server;
let baseUrl: string;

before(async () => {
  server = createServer((req, res) => {
    if (req.method === "OPTIONS") {
      handleMcpOptions(res);
      return;
    }
    void handleMcpHttpRequest(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected server to bind to a port");
  }
  baseUrl = `http://127.0.0.1:${address.port}/mcp`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

function post(body: unknown, headers: Record<string, string> = {}) {
  return fetch(baseUrl, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

/** A fully spec-conformant modern request: body + matching MCP-Protocol-Version/Mcp-Method headers. */
function modernPost(id: number, method: string, apiKey = "test") {
  return post(modernRequest(id, method), {
    authorization: `Bearer ${apiKey}`,
    ...modernHeaders(method),
  });
}

test("missing Authorization header returns 401 unauthorized_user", async () => {
  const res = await post(modernRequest(1, "tools/list"), modernHeaders("tools/list"));
  assert.equal(res.status, 401);
  const body = (await res.json()) as { error_code: string };
  assert.equal(body.error_code, "unauthorized_user");
});

test("malformed Authorization header (no Bearer scheme) returns 401", async () => {
  const res = await post(modernRequest(1, "tools/list"), {
    authorization: "Basic abc123",
    ...modernHeaders("tools/list"),
  });
  assert.equal(res.status, 401);
  const body = (await res.json()) as { error_code: string };
  assert.equal(body.error_code, "unauthorized_user");
});

test("OPTIONS preflight returns 204 with modern CORS headers, no session id", async () => {
  const res = await fetch(baseUrl, { method: "OPTIONS" });
  assert.equal(res.status, 204);
  const allowHeaders = res.headers.get("access-control-allow-headers") ?? "";
  assert.match(allowHeaders, /MCP-Protocol-Version/i);
  assert.match(allowHeaders, /Mcp-Method/i);
  assert.match(allowHeaders, /Mcp-Name/i);
  assert.doesNotMatch(allowHeaders, /Mcp-Session-Id/i);
  assert.equal(res.headers.get("access-control-expose-headers"), null);
});

test("modern server/discover succeeds and carries cache hints", async () => {
  const res = await modernPost(1, "server/discover");
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    result: { resultType: string; supportedVersions: string[]; ttlMs: number; cacheScope: string };
  };
  assert.equal(body.result.resultType, "complete");
  assert.deepEqual(body.result.supportedVersions, ["2026-07-28"]);
  assert.equal(body.result.ttlMs, 3_600_000);
  assert.equal(body.result.cacheScope, "public");
});

test("modern tools/list returns all 16 tools with cache hints, no handshake required", async () => {
  const res = await modernPost(1, "tools/list");
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    result: { tools: { name: string }[]; resultType: string; ttlMs: number; cacheScope: string };
  };
  assert.equal(body.result.resultType, "complete");
  assert.equal(body.result.tools.length, 16);
  assert.equal(body.result.ttlMs, 3_600_000);
  assert.equal(body.result.cacheScope, "public");
});

test("tools/list ordering is deterministic across requests", async () => {
  const [first, second] = await Promise.all([modernPost(1, "tools/list"), modernPost(2, "tools/list")]);
  const a = (await first.json()) as { result: { tools: { name: string }[] } };
  const b = (await second.json()) as { result: { tools: { name: string }[] } };
  assert.deepEqual(
    a.result.tools.map((t) => t.name),
    b.result.tools.map((t) => t.name)
  );
});

test("no response ever exposes an Mcp-Session-Id header", async () => {
  const res = await modernPost(1, "tools/list");
  assert.equal(res.headers.get("mcp-session-id"), null);
});

test("MCP-Protocol-Version/Mcp-Method headers are required (SEP-2243)", async () => {
  // Valid _meta body, but no Mcp-Method / MCP-Protocol-Version headers at all.
  const res = await post(modernRequest(1, "tools/list"), { authorization: "Bearer test" });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: { code: number } };
  assert.equal(body.error?.code, -32020, "expected HeaderMismatch for a missing required header");
});

test("Mcp-Method header that disagrees with the body is rejected (HeaderMismatch)", async () => {
  const res = await post(modernRequest(1, "tools/list"), {
    authorization: "Bearer test",
    ...modernHeaders("server/discover"), // wrong method on purpose
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: { code: number } };
  assert.equal(body.error?.code, -32020);
});

test("request missing required _meta fields is rejected as malformed (-32602)", async () => {
  // Headers are correct and modern, but the body carries no _meta at all —
  // per spec this is Invalid params, distinct from a claim-less/legacy opening.
  const res = await post(
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    { authorization: "Bearer test", ...modernHeaders("tools/list") }
  );
  const body = (await res.json()) as { error?: { code: number } };
  assert.equal(body.error?.code, -32602);
});

test("clients of an older MCP version are served: initialize, then tools/list", async () => {
  const headers = { authorization: "Bearer test", accept: "application/json, text/event-stream" };
  const opened = await post(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "x", version: "1" } },
    },
    headers
  );
  assert.equal(opened.status, 200);
  assert.match(await opened.text(), /"protocolVersion":"2025-11-25"/);

  // Also the curl example of the public guide, which names no version at all.
  const listed = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, headers);
  assert.equal(listed.status, 200);
  assert.match(await listed.text(), /pop_create_sdi_invoice/);
});

test("GET is unsupported on the stateless endpoint", async () => {
  const res = await fetch(baseUrl, { method: "GET", headers: { authorization: "Bearer test" } });
  assert.equal(res.status, 405);
});

test("DELETE is unsupported on the stateless endpoint", async () => {
  const res = await fetch(baseUrl, { method: "DELETE", headers: { authorization: "Bearer test" } });
  assert.equal(res.status, 405);
});
