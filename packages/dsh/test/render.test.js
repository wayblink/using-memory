import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Render the panel once with a ready summary.
 *
 * Registering the module is not enough: a component that references an
 * undefined value throws on its first render, and the host blanks the slot
 * instead of showing the error. This executes the component body so that class
 * of bug fails here.
 */
test("the memory panel renders a ready summary", () => {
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

  const summary = {
    at: "2026-11-13T09:00:00.000Z",
    mode: "memory",
    stats: { lifetime: { sessions: 845, log_entries_user: 2288, cumulative_human_turns: 1390, stop_blocks: 725 } },
    rules: ["Never force-push main."],
    memory: ["[decision 2026-01-02] Use sqlite"],
    logs: [{ ts: "2026-11-13 10:00", tag: "commit", level: "detail", text: "shipped" }],
    docs: 66,
    warnings: [],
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
    useMemo: (fn) => fn(),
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
    localStorage: { getItem: () => null, setItem: () => {} },
    URL,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(join(here, "..", "client.js"), "utf8"), sandbox, { filename: "client.js" });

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
