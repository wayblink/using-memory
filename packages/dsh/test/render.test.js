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
function mount(summary, options = {}) {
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
    options.collapsed ?? new Set(),
    options.query ?? "",
    options.openDoc ?? "",
    options.docState ?? { path: "", status: "idle", data: null, error: null },
    options.openRow ?? "",
    options.draft ?? null,
    options.pendingDelete ?? null,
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
  totals: { rules: 3, docs: 12, memory: 25, warnings: 0 },
  scopes: [{ scope: "global", source: "SPEC.md" }],
  rules: [{ text: "Never force-push main.", source: "SPEC.md", scope: "global", line: 5 }],
  docs: [
    {
      path: "workflow.md",
      title: "Workflow",
      type: "SOP",
      modified: "2026-11-12",
      projects: ["using-memory"],
      summary: "How work flows",
    },
  ],
  memory: [{ tag: "decision", date: "2026-01-02", projects: ["using-memory"], text: "Use sqlite" }],
  warnings: [],
  errors: [],
  truncated: { rules: false, docs: false, memory: false, warnings: false },
};

/** A `umem` tool view props object whose result text is `value`. */
function toolResult(value) {
  return {
    phase: "result",
    block: { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] },
  };
}

/** Depth-first search of a rendered element tree. */
function find(tree, predicate) {
  if (Array.isArray(tree)) {
    for (const item of tree) {
      const found = find(item, predicate);
      if (found !== null) return found;
    }
    return null;
  }
  if (tree === null || typeof tree !== "object") return null;
  if (predicate(tree)) return tree;
  return find(tree.children ?? [], predicate);
}

test("the memory panel renders the spec, docs and memory sections", () => {
  const registered = mount(SUMMARY);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  assert.equal(typeof panel, "function", "panel body must be registered");

  const tree = panel({});
  assert.ok(tree && typeof tree === "object", "panel must return an element tree");
  assert.equal(tree.type, "div");
  const text = JSON.stringify(tree);
  for (const expected of ["Memory", "Refresh", "Filter rules, docs and memory", "Spec", "Docs", "Memory"]) {
    assert.ok(text.includes(expected), `missing ${expected}`);
  }
  // The operation log is not part of this panel any more.
  assert.ok(!text.includes("Recent operations"), "the panel must not render an operation log");
});

test("the panel shows exact totals, not the preview length", () => {
  const summary = {
    ...SUMMARY,
    memory: new Array(20).fill({ tag: "fact", date: "2026-01-01", projects: [], text: "saved entry" }),
    totals: { ...SUMMARY.totals, memory: 92 },
    truncated: { ...SUMMARY.truncated, memory: true },
  };
  const registered = mount(summary);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const text = JSON.stringify(panel({}));

  assert.ok(text.includes("92"), "the section badge must show the store's count");
  assert.ok(
    text.includes("Showing 20 of 92 entries"),
    "a cut preview must say how much of the list it is showing",
  );
});

test("sections keep their header when collapsed", () => {
  const registered = mount(SUMMARY);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const tree = panel({});
  const header = find(tree, (el) => el.props && el.props.title === "Collapse Docs");
  assert.ok(header !== null, "the Docs section header must be rendered");
  assert.equal(typeof header.props.onClick, "function");
  // The header of a collapsible section is excluded from shrinking.
  assert.equal(header.props.style.flex, "0 0 auto");
});

test("a document row names its file format", () => {
  const registered = mount(SUMMARY);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const tree = panel({});
  const badge = find(
    tree,
    (el) => el.type === "span" && Array.isArray(el.children) && el.children.join("") === "markdown",
  );
  assert.ok(badge !== null, "the document row must show its format badge");
});

test("a document row opens its detail on click", () => {
  const registered = mount(SUMMARY);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const tree = panel({});
  const row = find(tree, (el) => el.props && el.props.title === "Read Workflow");
  assert.ok(row !== null, "the document row must be rendered");
  assert.equal(typeof row.props.onClick, "function");
});

test("a memory row opens the full entry on click", () => {
  const registered = mount(SUMMARY);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const tree = panel({});
  const row = find(tree, (el) => el.props && el.props.title === "Show the whole entry");
  assert.ok(row !== null, "the memory row must be rendered");
  assert.equal(typeof row.props.onClick, "function");
});

test("an open document renders its body and summary", () => {
  const registered = mount(SUMMARY, {
    openDoc: "workflow.md",
    docState: {
      path: "workflow.md",
      status: "ready",
      data: {
        path: "workflow.md",
        title: "Workflow",
        summary: "How work flows",
        content: "# workflow body",
        truncated: false,
      },
      error: null,
    },
  });
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const text = JSON.stringify(panel({}));

  assert.ok(text.includes("workflow body"), "the rendered heading text must appear");
  assert.ok(text.includes('"h1"'), "markdown headings must render as heading elements");
  assert.ok(text.includes("How work flows"), "the document summary must render");
  assert.ok(text.includes("workflow.md"), "the document path must render");
});

test("markdown renders tables, emphasis and inline code as elements", () => {
  const registered = mount(SUMMARY, {
    openDoc: "workflow.md",
    docState: {
      path: "workflow.md",
      status: "ready",
      data: {
        path: "workflow.md",
        title: "Workflow",
        summary: "",
        bytes: 2048,
        format: "markdown",
        content: "## 小节\n\n**粗体** 与 `code`\n\n| a | b |\n|---|---|\n| 1 | 2 |",
        truncated: false,
      },
      error: null,
    },
  });
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const text = JSON.stringify(panel({}));

  for (const type of ['"h2"', '"strong"', '"code"', '"table"', '"th"']) {
    assert.ok(text.includes(type), `missing rendered element ${type}`);
  }
  assert.ok(text.includes("粗体"));
});

test("HTML documents preview through the sandboxed raw route, not inline text", () => {
  const htmlSummary = {
    ...SUMMARY,
    docs: [
      {
        path: "design.html",
        title: "Design",
        type: "wiki",
        modified: "2026-11-12",
        projects: [],
        summary: "",
        format: "html",
      },
    ],
  };
  const registered = mount(htmlSummary, {
    openDoc: "design.html",
    docState: {
      path: "design.html",
      status: "ready",
      data: { path: "design.html", title: "Design", summary: "", bytes: 204800, format: "html", content: "", truncated: false },
      error: null,
    },
  });
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const text = JSON.stringify(panel({}));

  assert.ok(text.includes('"iframe"'), "an HTML document must render in an iframe");
  assert.ok(text.includes("api/umem/doc/raw?path=design.html"), "the iframe must load the raw route");
  assert.ok(text.includes('"sandbox":""'), "the iframe must be sandboxed");
});

test("the filter narrows all three sections and reports the remainder", () => {
  const registered = mount(SUMMARY, { query: "sqlite" });
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const text = JSON.stringify(panel({}));

  assert.ok(text.includes("Use sqlite"), "the matching entry must stay");
  assert.ok(!text.includes("Never force-push main."), "non-matching rules must be filtered out");
  assert.ok(!text.includes("Workflow"), "non-matching documents must be filtered out");
  assert.ok(text.includes("1 shown"), "a narrowed section must say how many rows remain");
});

test("a rule row offers edit and delete", () => {
  const registered = mount(SUMMARY);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const tree = panel({});

  assert.ok(find(tree, (el) => el.props && el.props.title === "Edit rule") !== null, "missing edit control");
  assert.ok(find(tree, (el) => el.props && el.props.title === "Delete rule") !== null, "missing delete control");
});

test("the spec section offers adding a rule", () => {
  const registered = mount(SUMMARY);
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const tree = panel({});

  assert.ok(find(tree, (el) => el.props && el.props.title === "Add a rule") !== null, "missing add control");
});

test("the rule editor renders the rule text and its controls", () => {
  const registered = mount(SUMMARY, {
    draft: {
      mode: "edit",
      scope: "global",
      line: 5,
      text: "Never force-push main.",
      expect: "Never force-push main.",
      saving: false,
      error: "",
    },
  });
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const text = JSON.stringify(panel({}));

  assert.ok(text.includes("Edit rule · line 5"));
  assert.ok(text.includes('"textarea"'), "the editor must render a textarea");
  assert.ok(text.includes("Save"));
  assert.ok(text.includes("Cancel"));
});

test("deleting a rule asks for confirmation first", () => {
  const registered = mount(SUMMARY, {
    pendingDelete: {
      scope: "global",
      line: 5,
      expect: "Never force-push main.",
      saving: false,
      error: "",
    },
  });
  const panel = registered.get("sidebar.right.pane.tab:@wayblink/using-memory-dsh/panel");
  const text = JSON.stringify(panel({}));

  assert.ok(text.includes("Delete the rule at line 5?"));
  assert.ok(text.includes("Cancel"));
});

test("the composer chip shows the exact count", () => {
  const registered = mount(SUMMARY);
  const chip = registered.get("conversation.composer.dock:umem-chip");
  assert.equal(typeof chip, "function", "the chip must be registered");

  const text = JSON.stringify(chip({}));
  assert.ok(text.includes("25 entries"), `chip text was ${text}`);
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
