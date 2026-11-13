import assert from "node:assert/strict";
import test from "node:test";

import { buildArgs, splitTokens, summarizeCall } from "../src/args.js";

test("buildArgs always appends --json", () => {
  assert.deepEqual(buildArgs({ action: "status" }), ["status", "--json"]);
});

test("buildArgs emits one --files per path", () => {
  const argv = buildArgs({ action: "write-log", tag: "operation", files: ["/a/b.ts", "/c/d.ts"] });
  assert.deepEqual(argv.slice(0, 4), ["write-log", "--tag", "operation", "--files"]);
  assert.equal(argv.filter((token) => token === "--files").length, 2);
  assert.ok(argv.includes("/a/b.ts"));
  assert.ok(argv.includes("/c/d.ts"));
});

test("buildArgs injects config and date only when the model omitted them", () => {
  const defaults = { config: "/tmp/config.yaml", date: "2026-01-02" };
  const injected = buildArgs({ action: "write-log", text: "x" }, defaults);
  assert.ok(injected.includes("--config"));
  assert.deepEqual(injected.slice(injected.indexOf("--date"), injected.indexOf("--date") + 2), [
    "--date",
    "2026-01-02",
  ]);

  const explicit = buildArgs({ action: "write-log", text: "x", date: "2026-02-03", config: "/x.yaml" }, defaults);
  assert.equal(explicit.filter((token) => token === "--date").length, 1);
  assert.equal(explicit.filter((token) => token === "--config").length, 1);
  assert.ok(explicit.includes("2026-02-03"));
  assert.ok(explicit.includes("/x.yaml"));
});

test("read verbs do not get an injected date", () => {
  const argv = buildArgs({ action: "load" }, { config: null, date: "2026-01-02" });
  assert.ok(!argv.includes("--date"));
});

test("write-preference maps scope to --scope", () => {
  const argv = buildArgs({ action: "write-preference", text: "rule", scope: "repo-x" });
  assert.deepEqual(argv.slice(0, 4), ["write-preference", "--text", "rule", "--scope"]);
  assert.ok(argv.includes("repo-x"));
});

test("summarizeCall names the action and the interesting argument", () => {
  assert.equal(summarizeCall({ action: "search", query: "hello world" }), 'search "hello world"');
  assert.equal(summarizeCall({ action: "write-log", tag: "commit", text: "..." }), "write-log commit --text …");
});

test("splitTokens honours quotes", () => {
  assert.deepEqual(splitTokens('search "two words" --project x'), ["search", "two words", "--project", "x"]);
  assert.deepEqual(splitTokens("status"), ["status"]);
});
