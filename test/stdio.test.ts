import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { modernRequest } from "./helpers.js";

const CLI_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");

/** Spawns dist/cli.js, writes each request as a line, and collects that many JSON-RPC response lines. */
async function runStdioSession(requests: unknown[]): Promise<Record<string, unknown>[]> {
  const child = spawn(process.execPath, [CLI_PATH], {
    env: { ...process.env, POP_API_KEY: "test" },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses: Record<string, unknown>[] = [];
  const rl = createInterface({ input: child.stdout });

  const done = new Promise<void>((resolve, reject) => {
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      responses.push(JSON.parse(trimmed));
      if (responses.length === requests.length) resolve();
    });
    child.on("error", reject);
    const timer = setTimeout(() => reject(new Error("stdio session timed out")), 8000);
    child.on("exit", () => clearTimeout(timer));
  });

  for (const req of requests) {
    child.stdin.write(`${JSON.stringify(req)}\n`);
  }

  try {
    await done;
  } finally {
    child.kill();
  }

  return responses;
}

test("modern discovery-led stdio session: server/discover then tools/list", async () => {
  const [discover, list] = await runStdioSession([
    modernRequest(1, "server/discover"),
    modernRequest(2, "tools/list"),
  ]);

  const discoverResult = discover.result as { supportedVersions: string[]; resultType: string };
  assert.deepEqual(discoverResult.supportedVersions, ["2026-07-28"]);
  assert.equal(discoverResult.resultType, "complete");

  const listResult = list.result as { tools: { name: string }[] };
  assert.equal(listResult.tools.length, 16);
});

test("direct modern tools/list without a prior discover probe", async () => {
  const [list] = await runStdioSession([modernRequest(1, "tools/list")]);
  const listResult = list.result as { tools: { name: string }[] };
  assert.equal(listResult.tools.length, 16);
});

test("claim-less opening (no _meta) is rejected — legacy: reject, no initialize fallback", async () => {
  const [response] = await runStdioSession([{ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }]);
  const error = response.error as { code: number } | undefined;
  assert.equal(error?.code, -32022);
});

test("tool catalog is identical across two independent stdio connections", async () => {
  const [first] = await runStdioSession([modernRequest(1, "tools/list")]);
  const [second] = await runStdioSession([modernRequest(1, "tools/list")]);
  const namesOf = (r: Record<string, unknown>) => (r.result as { tools: { name: string }[] }).tools.map((t) => t.name);
  assert.deepEqual(namesOf(first), namesOf(second));
});
