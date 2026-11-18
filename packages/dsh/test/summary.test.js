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

const SPEC = "# SPEC.md\n\nRules for this project.\n\n- never force-push main\n- keep replies in Chinese";
const REPO_SPEC = "# spec/demo.md\n\n- run the tests before merging";

function docsOf(n) {
  return Array.from({ length: n }, (_, i) => ({
    path: `doc-${String(i + 1).padStart(3, "0")}.md`,
    title: `Document ${i + 1}`,
    type: i % 2 === 0 ? "wiki" : "runbook",
    modified: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
    projects: i % 3 === 0 ? ["using-memory"] : [],
    summary: `summary ${i + 1}`,
  }));
}

function snapshotOf(overrides = {}) {
  return {
    mode: "memory",
    sources: [
      { path: "/memories/main/SPEC.md", type: "preferences", content: SPEC },
      { path: "/memories/main/spec/demo.md", type: "spec:demo", content: REPO_SPEC },
    ],
    preferences: [SPEC, REPO_SPEC],
    durable_memory: [memoryDoc(25)],
    log_entries: [{ ts: "2026-11-16 10:00", tag: "commit", text: "not shown in the panel" }],
    docs_index: docsOf(12),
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
  assert.equal(summary.totals.rules, 3);
  assert.equal(summary.rules.length, 3);
  assert.equal(summary.truncated.rules, false);
  assert.equal(summary.totals.docs, 12);
  assert.equal(summary.mode, "memory");
  assert.deepEqual(summary.errors, []);
});

test("nothing is truncated when the store fits under the limit", () => {
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf()), limit: 100 });

  assert.equal(summary.totals.memory, 25);
  assert.equal(summary.memory.length, 25);
  assert.equal(summary.truncated.memory, false);
});

test("rules name the file that declares them", () => {
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf()) });

  assert.deepEqual(summary.rules, [
    { text: "never force-push main", source: "SPEC.md", scope: "global", line: 5 },
    { text: "keep replies in Chinese", source: "SPEC.md", scope: "global", line: 6 },
    { text: "run the tests before merging", source: "spec/demo.md", scope: "demo", line: 3 },
  ]);
});

test("the payload lists the scopes an edit can target", () => {
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf()) });

  assert.deepEqual(summary.scopes, [
    { scope: "global", source: "SPEC.md" },
    { scope: "demo", source: "spec/demo.md" },
  ]);
  // Without a repository spec, global is still offered.
  const globalOnly = buildSummary({
    status: cli(STATUS),
    snapshot: cli(snapshotOf({ sources: [snapshotOf().sources[0]] })),
  });
  assert.deepEqual(globalOnly.scopes, [{ scope: "global", source: "SPEC.md" }]);
});

test("rules are de-duplicated across files, first declaration wins", () => {
  const duplicate = { path: "/memories/main/spec/demo.md", type: "spec:demo", content: "- Never Force-Push main" };
  const summary = buildSummary({
    status: cli(STATUS),
    snapshot: cli(snapshotOf({ sources: [snapshotOf().sources[0], duplicate], preferences: [] })),
  });

  assert.equal(summary.totals.rules, 2);
  assert.equal(summary.rules[0].source, "SPEC.md");
});

test("the document catalogue is mapped, sorted newest first, and counted whole", () => {
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf()) });

  assert.equal(summary.totals.docs, 12);
  assert.equal(summary.docs.length, 12);
  assert.equal(summary.docs[0].modified >= summary.docs[1].modified, true, "newest document first");
  assert.deepEqual(summary.docs.find((doc) => doc.path === "doc-001.md"), {
    path: "doc-001.md",
    title: "Document 1",
    type: "wiki",
    modified: "2026-01-01",
    projects: ["using-memory"],
    summary: "summary 1",
    format: "markdown",
  });
});

test("the catalogue names each document's preview format", () => {
  const summary = buildSummary({
    status: cli(STATUS),
    snapshot: cli(
      snapshotOf({
        docs_index: [
          { path: "design.html", title: "Design", type: "wiki", modified: "2026-01-02", projects: [] },
          { path: "notes.md", title: "Notes", type: "wiki", modified: "2026-01-01", projects: [] },
          { path: "readme.txt", title: "Readme", type: "wiki", modified: "2026-01-01", projects: [] },
        ],
      }),
    ),
  });

  assert.deepEqual(
    summary.docs.map((doc) => doc.format),
    ["html", "markdown", "text"],
  );
});

test("memory entries keep their full text, not the injected title", () => {
  const long = `- [decision|2026-02-01|using-memory] ${"detail ".repeat(80)}`;
  const summary = buildSummary({
    status: cli(STATUS),
    snapshot: cli(snapshotOf({ durable_memory: [`# MEMORY\n\n${long}`] })),
  });

  assert.equal(summary.totals.memory, 1);
  assert.equal(summary.memory[0].tag, "decision");
  assert.equal(summary.memory[0].date, "2026-02-01");
  assert.deepEqual(summary.memory[0].projects, ["using-memory"]);
  assert.equal(summary.memory[0].text.length > 400, true);
  assert.ok(!summary.memory[0].text.endsWith("…"));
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
  // The snapshot itself still succeeded, so the knowledge sections keep working.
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

test("the payload carries no operation log", () => {
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf()) });
  assert.equal("logs" in summary, false);
});

test("the timestamp is passed through untouched", () => {
  const at = "2026-11-16T04:20:00.000Z";
  const summary = buildSummary({ status: cli(STATUS), snapshot: cli(snapshotOf()), at });
  assert.equal(summary.at, at);
});
