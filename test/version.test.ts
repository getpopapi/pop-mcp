import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SEND_TIMEOUT_MS, VERSION } from "../src/constants.js";

const readJson = (name: string) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

test("the version is the same everywhere", () => {
  const server = readJson("server.json");
  assert.deepEqual(
    [readJson("package.json").version, readJson("package-lock.json").version, server.version, server.packages[0].version],
    [VERSION, VERSION, VERSION, VERSION]
  );
});

test("the function outlives the longest call to the API, which outlives the API's own 120 seconds", () => {
  const { maxDuration } = readJson("vercel.json").functions["api/**/*.js"];
  assert.ok(SEND_TIMEOUT_MS > 120_000);
  assert.ok(maxDuration * 1000 > SEND_TIMEOUT_MS);
});
