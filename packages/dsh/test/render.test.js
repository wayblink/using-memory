import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Mount the browser module against a stub context and a ready summary.
 *
 * Registering the module is not enough: a component that references an
 * undefined value throws on its first render, and the host blanks the slot
 * instead of showing the error. These tests execute component bodies, so that
 * class of bug fails here.
 */
function mount(summary) {
  const registered = new Map();
  const context = {
    effect: (fn) => {
      const disposer = fn();
      return typeof disposer === "function" ? disposer : () => {};
    },
    slots: {
      inject: (_owner, fn) => fn(),
      register: (options, component) => {
        registered.set(`${options.name}:${options.key ?? options.id}`, component);
        return () => {};
      },
    },
    sidebarRightTabs: { register: () => () => {} },
    sidebarRight: { openTab: () => {} },
  };
  const hookValues = [
    { status: "ready", data: summary, error: null, at: Date.now() },
    0,
    new Set(),
  ];
  let hookIndex = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => {
      const value = hookValues[hookIndex];
      hookIndex += 1;
      return [value, () => {}];
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
  };
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load({ factory }) {
          const module = factory((name) => {
            if (name === "react") return React;
            throw new Error(`unexpected require ${name}`);
          });
          module.apply(context);
        },
      },
    },
    document: { baseURI: "http://example/" },
    fetch: async () => ({ ok: true, text: async () => JSON.stringify(summary) }),
    setInterval: () => 0,
    clearInterval: () => {},
    location: { origin: "http://example", href: "http://example/" },
    URL,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(join(here, "..", "client.js"), "utf8"), sandbox, { filename: "client.js" });
  return registered;
}

const SUMMARY = {
  at: "2026-11-13T09:00:00.000Z",
  mode: "memory",
  stats: {
    lifetime: { sessions: 845, log_entries_user: 2328, cumulative_human_turns: 1390, stop_blocks: 725 },
    ratios: { stop_block_ratio: 0.169 },
  },
  totals: { rules: 44, memory: 92, logs: 18, docs: 148, warnings: 0 },
  rules: ["Never force-push main."],
  memory: ["[decision 2026-01-02] Use sqlite"],
  logs: [{ ts: "2026-11-13 10:00", tag: "commit", level: "detail", text: "shipped" }],
  warnings: [],
  truncated: { rules: false, memory: false, logs: false, warnings: false },
  errors: [],
};

/** A `umem` tool view props object whose result text is `value`. */
function toolResult(value) {
  return {
    phase: "result",
    block: { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] },
  };
}

test("the memory panel renders a ready summary", () => {
  const registered = mount(SUMMARY);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  assert.equal(typeof panel, "function", "panel body must be registered");

  const tree = panel({});
  assert.ok(tree && typeof tree === "object", "panel must return an element tree");
  assert.equal(tree.type, "div");
  // The header, the Refresh control and the section titles must all be present.
  const text = JSON.stringify(tree);
  for (const expected of ["Memory", "Refresh", "Stats", "Active spec", "Long-term memory", "Recent operations"]) {
    assert.ok(text.includes(expected), `missing ${expected}`);
  }
});

test("the panel shows exact totals, not the preview length", () => {
  const summary = {
    ...SUMMARY,
    memory: new Array(20).fill("[fact 2026-01-01] saved entry"),
    totals: { ...SUMMARY.totals, memory: 92 },
    truncated: { ...SUMMARY.truncated, memory: true },
  };
  const registered = mount(summary);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const text = JSON.stringify(panel({}));

  assert.ok(text.includes("92"), "the section badge must show the store's count");
  assert.ok(
    text.includes("Showing the newest 20 of 92 entries"),
    "a cut preview must say how much of the list it is showing",
  );
});

test("the composer chip shows the exact count", () => {
  const registered = mount(SUMMARY);
  const chip = registered.get("conversation.composer.dock:umem-chip");
  assert.equal(typeof chip, "function", "the chip must be registered");

  const text = JSON.stringify(chip({}));
  assert.ok(text.includes("92 entries"), `chip text was ${text}`);
});

test("the chip falls back to the preview length when the host has not restarted", () => {
  const { totals, truncated, ...legacy } = SUMMARY;
  const registered = mount(legacy);
  const chip = registered.get("conversation.composer.dock:umem-chip");
  const text = JSON.stringify(chip({}));
  assert.ok(text.includes("1 entry"), `chip text was ${text}`);
});

test("the load tool view counts memory entries, not memory files", () => {
  const entries = ["# MEMORY", ""]
    .concat(Array.from({ length: 92 }, (_, i) => `- [fact|2026-01-01|using-memory] entry ${i + 1}`))
    .join("\n");
  const snapshot = {
    mode: "memory",
    preferences: ["- rule one"],
    durable_memory: [entries],
    log_entries: [],
    docs_index: [],
    warnings: [],
  };

  const registered = mount(SUMMARY);
  const view = registered.get("tool.call.toolview:umem");
  assert.equal(typeof view, "function", "the tool view must be registered");

  const text = JSON.stringify(view(toolResult(snapshot)));
  assert.ok(!text.includes("could not be rendered"), "the load view must render");
  assert.ok(text.includes("92"), "92 entries must not read as 1");
  assert.ok(text.includes("memory entries"));
});

test("the status tool view renders its stats", () => {
  const registered = mount(SUMMARY);
  const view = registered.get("tool.call.toolview:umem");
  const text = JSON.stringify(view(toolResult(SUMMARY.stats)));

  assert.ok(!text.includes("could not be rendered"), "the status view must render");
  assert.ok(text.includes("845"));
  assert.ok(text.includes("sessions"));
});
