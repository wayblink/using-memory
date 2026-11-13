import assert from "node:assert/strict";
import test from "node:test";

import { renderSnapshot, ruleLines } from "../src/snapshot.js";

test("ruleLines drops the heading and preamble, joins continuations", () => {
  const doc = [
    "# Spec",
    "This file lists rules.",
    "",
    "- Never force-push main.",
    "  Rationale: shared branch.",
    "- [2026-01-02] Use absolute paths.",
  ].join("\n");
  assert.deepEqual(ruleLines(doc), [
    "Never force-push main. Rationale: shared branch.",
    "Use absolute paths.",
  ]);
});

test("renderSnapshot orders rules, memory index and recent operations", () => {
  const raw = JSON.stringify({
    mode: "memory",
    preferences: ["# Spec\n\n- Rule one."],
    durable_memory: ["- [decision|2026-01-02|app] Use sqlite"],
    log_entries: [{ ts: "2026-01-03 10:00", tag: "commit", level: "detail", text: "shipped", project: "app" }],
    warnings: [],
  });
  const text = renderSnapshot(raw, "app");
  assert.ok(text !== null);
  assert.ok(text.indexOf("## Active spec") < text.indexOf("## Long-term memory (index)"));
  assert.ok(text.indexOf("## Long-term memory (index)") < text.indexOf("## Recent operations"));
  assert.ok(text.includes("- Rule one."));
  assert.ok(text.includes("[decision 2026-01-02] Use sqlite"));
  assert.ok(text.includes("commit"));
});

test("renderSnapshot filters memory and log rows by repo", () => {
  const raw = JSON.stringify({
    mode: "memory",
    durable_memory: [
      "- [fact|2026-01-01|other] belongs elsewhere",
      "- [fact|2026-01-02] unscoped memory is not shown",
      "- [fact|2026-01-03|app] mine",
    ],
    log_entries: [
      { ts: "t1", tag: "commit", text: "other repo", project: "other" },
      { ts: "t2", tag: "commit", text: "no project" },
    ],
  });
  const text = renderSnapshot(raw, "app");
  assert.ok(text !== null);
  // MEMORY is whitelisted: only entries that name this repository (or nothing at
  // all? no — memory requires the repo), while untagged log rows stay.
  assert.ok(text.includes("mine"));
  assert.ok(!text.includes("belongs elsewhere"));
  assert.ok(!text.includes("unscoped memory is not shown"));
  assert.ok(text.includes("no project"));
  assert.ok(!text.includes("other repo"));
});

test("renderSnapshot reports no-memory mode and returns null when empty", () => {
  const noMemory = renderSnapshot(JSON.stringify({ mode: "no_memory" }), null);
  assert.ok(noMemory !== null && noMemory.includes("Memory not configured"));
  assert.equal(renderSnapshot(JSON.stringify({ mode: "memory" }), null), null);
  assert.equal(renderSnapshot("not json", null), null);
});

test("long log entries are clipped with a visible marker", () => {
  const raw = JSON.stringify({
    mode: "memory",
    log_entries: [{ ts: "t", tag: "note", text: "x".repeat(400) }],
  });
  const text = renderSnapshot(raw, null);
  assert.ok(text !== null);
  assert.ok(text.includes("…"));
  assert.ok(text.length < 500);
});
