import assert from "node:assert/strict";
import test from "node:test";

import { buildSummary } from "../src/summary.js";

/** A CliResult the way src/runtime.js reports it. */
function cli(value) {
  const stdout = typeof value === "string" ? value : JSON.stringify(value);
  return { code: 0, output: stdout, stdout };
}

function failed(code, output) {
  return { code, output, stdout: "" };
}

/** n MEMORY entries, one per line. */
function memoryDoc(n) {
  const lines = ["# MEMORY", ""];
  for (let i = 0; i < n; i += 1) {
    const day = String((i % 28) + 1).padStart(2, "0");
    lines.push(`- [fact|2026-01-${day}|using-memory] saved entry number ${i + 1}`);
  }
  return lines.join("\n");
}

const SPEC = ["# SPEC.md", "", "Rules for this project.", "", "- never force-push main", "- keep replies in Chinese"].join(
  "\n",
);

function snapshotOf(overrides = {}) {
  return {
    mode: "memory",
    preferences: [SPEC],
    durable_memory: [memoryDoc(25)],
    log_entries: Array.from({ length: 3 }, (_, i) => ({
      ts: `2026-11-16 10:0${i}`,
      tag: "commit",
      level: "summary",
      project: "using-memory",
      text: `operation ${i + 1}`,
    })),
    docs_index: new Array(148).fill({ path: "docs/x.md", title: "x" }),
    warnings: [],
    ...overrides,
  };
}

const STATUS = {
  lifetime: { sessions: 845, log_entries_user: 2321, stop_blocks: 725, cumulative_human_turns: 1390 },
  ratios: { stop_block_ratio: 0.169 },
};

test("totals stay exact while the preview is bounded", () => {
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf()), limit: 20 });

  assert.equal(summary.totals.memory, 25, "the count must not be the preview length");
  assert.equal(summary.memory.length, 20);
  assert.equal(summary.truncated.memory, true);
  assert.equal(summary.totals.rules, 2);
  assert.equal(summary.rules.length, 2);
  assert.equal(summary.truncated.rules, false);
  assert.equal(summary.totals.logs, 3);
  assert.equal(summary.totals.docs, 148);
  assert.equal(summary.mode, "memory");
  assert.deepEqual(summary.errors, []);
});

test("nothing is truncated when the store fits under the limit", () => {
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf()), limit: 100 });

  assert.equal(summary.totals.memory, 25);
  assert.equal(summary.memory.length, 25);
  assert.equal(summary.truncated.memory, false);
});

test("warnings are capped but counted whole", () => {
  const warnings = Array.from({ length: 7 }, (_, i) => `warning ${i + 1}`);
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf({ warnings })) });

  assert.equal(summary.totals.warnings, 7);
  assert.equal(summary.warnings.length, 5);
  assert.equal(summary.truncated.warnings, true);
});

test("a broken status call is reported instead of showing empty stats", () => {
  const summary = buildSummary({ status: failed(2, "Traceback: store missing"), snapshot: cli(snapshotOf()) });

  assert.equal(summary.stats, null);
  assert.equal(summary.errors.length, 1);
  assert.match(summary.errors[0], /umem status --json/);
  assert.match(summary.errors[0], /store missing/);
  // The snapshot itself still succeeded, so the memory section keeps working.
  assert.equal(summary.totals.memory, 25);
});

test("a broken load call is reported instead of looking like an empty store", () => {
  const summary = buildSummary({ status: cli(STATUS), snapshot: failed(1, "no such config") });

  assert.equal(summary.mode, null);
  assert.equal(summary.totals.memory, 0);
  assert.deepEqual(summary.memory, []);
  assert.equal(summary.errors.length, 1);
  assert.match(summary.errors[0], /umem load --json/);
});

test("non-JSON output is an error, not a silent zero", () => {
  const summary = buildSummary({ status: cli("not json"), snapshot: cli("also not json") });

  assert.equal(summary.stats, null);
  assert.equal(summary.errors.length, 2);
  assert.equal(summary.rules.length, 0);
});

test("rules are de-duplicated the way the injected snapshot does it", () => {
  const spec = ["- never force-push main", "- Never force-push main", "- run tests first"].join("\n");
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf({ preferences: [spec] })) });

  assert.equal(summary.totals.rules, 2);
});

test("log rows keep their identity fields and clip long bodies", () => {
  const long = "x".repeat(400);
  const summary = buildSummary({
    status: cli(STATUS),
    snapshot: cli(
      snapshotOf({
        log_entries: [{ ts: "2026-11-16 10:00", tag: "build", level: "detail", project: "p", text: long }],
      }),
    ),
  });

  assert.equal(summary.logs.length, 1);
  assert.equal(summary.logs[0].tag, "build");
  assert.equal(summary.logs[0].ts, "2026-11-16 10:00");
  assert.ok(summary.logs[0].text.length <= 241, "a log body must be clipped");
  assert.ok(summary.logs[0].text.endsWith("…"));
});

test("the timestamp is passed through untouched", () => {
  const at = "2026-11-16T04:20:00.000Z";
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf()), at });
  assert.equal(summary.at, at);
});
