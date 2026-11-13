/**
 * Browser half of the using-memory bundle.
 *
 * Three surfaces:
 *  - a Tool view for `umem` calls: `status` becomes a stat grid, `load` a
 *    section summary, everything else a card with the CLI's own text;
 *  - a right-Sidebar panel tab (`umem-memory`) with the live dashboard, the
 *    active rules, the memory index and the recent log;
 *  - a composer chip with the memory-entry count that opens that panel.
 *
 * Plain JS on purpose: the browser module table supplies React, so a DSH bundle
 * needs no build step to ship a client plugin.
 */
window.__ModuleLoader__.load({
  id: "@wayblink/using-memory-dsh",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;
    /** Latest client context, for the chip's click handler. */
    const ctxRef = { current: null };

    /** Host theme tokens, each with a neutral fallback so a rename degrades. */
    const T = {
      text: "var(--dsw-alias-label-primary, currentColor)",
      text2: "var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 70%, transparent))",
      text3: "var(--dsw-alias-label-tertiary, color-mix(in srgb, currentColor 52%, transparent))",
      caption: "var(--dsw-alias-label-caption, color-mix(in srgb, currentColor 45%, transparent))",
      base: "var(--dsw-alias-bg-base, transparent)",
      layer1: "var(--dsw-alias-bg-layer-1, color-mix(in srgb, currentColor 4%, transparent))",
      layer2: "var(--dsw-alias-bg-layer-2, color-mix(in srgb, currentColor 7%, transparent))",
      card: "var(--dsw-alias-card-fill, color-mix(in srgb, currentColor 3%, transparent))",
      border1: "var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 10%, transparent))",
      border2: "var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 16%, transparent))",
      border3: "var(--dsw-alias-border-l3, color-mix(in srgb, currentColor 26%, transparent))",
      hover: "var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 7%, transparent))",
      accent: "var(--dsw-alias-brand-primary, currentColor)",
      warn: "var(--dsw-alias-state-warn-primary, color-mix(in srgb, currentColor 55%, transparent))",
      danger: "var(--dsw-alias-state-error-primary, color-mix(in srgb, currentColor 80%, transparent))",
    };

    // Older helpers in this file use these names; keep them as token aliases.
    const muted = T.text2;
    const faint = T.text3;
    const line = T.border1;
    const wash = T.layer1;

    const TAB_KIND = "umem-memory";
    const TAB_ID = "@wayblink/using-memory-dsh/panel";

    /* ------------------------------- rendering ------------------------------- */

    function chip(text, strong) {
      return h(
        "span",
        {
          style: {
            display: "inline-flex",
            alignItems: "center",
            padding: "0 6px",
            height: 18,
            borderRadius: 9,
            font: "500 11px/1 inherit",
            color: strong ? "inherit" : muted,
            background: wash,
            border: `1px solid ${line}`,
            whiteSpace: "nowrap",
          },
        },
        text,
      );
    }

    /* One hue per memory area, matching how the kanban board colors its states. */
    const HUE = {
      stats: "#7c3aed",
      spec: "#2563eb",
      memory: "#16a34a",
      log: "#d97706",
      warn: "#d13438",
    };

    function statCard(label, value, hue) {
      return h(
        "div",
        {
          key: label,
          style: {
            display: "flex",
            flexDirection: "column",
            gap: 2,
            padding: "8px 10px",
            borderRadius: 9,
            background: `color-mix(in srgb, ${hue} 6%, ${T.card})`,
            border: `1px solid color-mix(in srgb, ${hue} 24%, ${T.border1})`,
            minWidth: 96,
            flex: "0 1 auto",
          },
        },
        h(
          "span",
          { style: { font: "650 17px/1.15 inherit", fontVariantNumeric: "tabular-nums", color: T.text } },
          String(value),
        ),
        h(
          "span",
          { style: { font: "500 10px/1.2 inherit", color: T.text3, letterSpacing: "0.04em", textTransform: "uppercase" } },
          label,
        ),
      );
    }

    function row(text, hue, index) {
      return h(
        "div",
        {
          key: `${index}:${text.slice(0, 24)}`,
          style: {
            font: "400 12px/1.5 inherit",
            color: T.text2,
            padding: "6px 9px",
            borderRadius: 8,
            background: T.card,
            border: `1px solid ${T.border1}`,
            borderLeft: `2px solid color-mix(in srgb, ${hue} 55%, transparent)`,
            overflowWrap: "anywhere",
          },
        },
        text,
      );
    }

    function panelSection(spec, children) {
      const { title, count, hue, collapsed, onToggle } = spec;
      return h(
        "section",
        {
          key: title,
          style: {
            display: "flex",
            flexDirection: "column",
            borderRadius: 12,
            border: `1px solid ${T.border1}`,
            borderLeft: `3px solid ${hue}`,
            background: `color-mix(in srgb, ${hue} 3%, ${T.base})`,
            overflow: "hidden",
          },
        },
        h(
          "div",
          {
            onClick: onToggle,
            role: "button",
            tabIndex: 0,
            title: collapsed ? `Show ${title}` : `Collapse ${title}`,
            style: {
              display: "flex",
              alignItems: "center",
              gap: 7,
              padding: "7px 10px",
              cursor: "pointer",
              background: `color-mix(in srgb, ${hue} 11%, ${T.base})`,
              borderBottom: collapsed ? "none" : `1px solid ${T.border1}`,
            },
          },
          h("span", { style: { width: 8, height: 8, borderRadius: 999, background: hue, flex: "0 0 auto" } }),
          h(
            "span",
            { style: { font: "700 11px/1.2 inherit", letterSpacing: "0.06em", textTransform: "uppercase", color: hue } },
            title,
          ),
          typeof count === "number"
            ? h(
                "span",
                {
                  style: {
                    font: "600 10.5px/1 inherit",
                    color: hue,
                    background: `color-mix(in srgb, ${hue} 16%, transparent)`,
                    border: `1px solid color-mix(in srgb, ${hue} 30%, transparent)`,
                    borderRadius: 999,
                    padding: "1px 6px",
                  },
                },
                String(count),
              )
            : null,
          h("span", { style: { flex: "1 1 auto" } }),
          h("span", { style: { font: "600 10px/1 inherit", color: T.text3 } }, collapsed ? "▸" : "▾"),
        ),
        collapsed ? null : h("div", { style: { display: "flex", flexDirection: "column", gap: 4, padding: 8 } }, children),
      );
    }

    function output(text) {
      const lines = text.split("\n");
      const shown = lines.slice(0, 24);
      return h(
        "pre",
        {
          style: {
            margin: "6px 0 0",
            padding: "6px 8px",
            borderRadius: 6,
            background: wash,
            border: `1px solid ${line}`,
            font: "400 11.5px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            maxHeight: 220,
            overflow: "auto",
          },
        },
        shown.join("\n") + (lines.length > shown.length ? "\n…" : ""),
      );
    }

    function header(action, extra) {
      return h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
        h("span", { style: { font: "600 12px/1.2 inherit" } }, "memory"),
        chip(action ? String(action) : "umem", true),
        ...extra,
      );
    }

    /* --------------------------------- data ---------------------------------- */

    /**
     * Candidate URLs for the host route. The app may be served from a sub-path,
     * from `dsh-app://app/`, or with an SPA route already in `document.baseURI`;
     * trying each and taking the first that answers JSON covers all of them.
     */
    /**
     * A memory chip for the guide entry. The contract is
     * `({ size?: number, className?: string })`; without an icon the guide draws
     * its placeholder cube.
     */
    function MemoryGlyph({ size = 22, className } = {}) {
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          className,
          "aria-hidden": true,
          style: { display: "block" },
        },
        h("rect", { x: 6, y: 6, width: 12, height: 12, rx: 2.5, fill: "none", stroke: "currentColor", strokeWidth: 1.7 }),
        h("rect", { x: 10, y: 10, width: 4, height: 4, rx: 1, fill: "currentColor" }),
        h("path", {
          d: "M9 3.5v2.5M12 3.5v2.5M15 3.5v2.5M9 18v2.5M12 18v2.5M15 18v2.5M3.5 9H6M3.5 12H6M3.5 15H6M18 9h2.5M18 12h2.5M18 15h2.5",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.5,
          strokeLinecap: "round",
        }),
      );
    }

    function summaryUrls() {
      const bases = [];
      try { bases.push(document.baseURI); } catch { /* no document base */ }
      try { if (location.origin && location.origin !== "null") bases.push(`${location.origin}/`); } catch { /* no origin */ }
      try { bases.push(location.href); } catch { /* no location */ }
      const candidates = [];
      for (const base of bases) {
        try {
          candidates.push(new URL("api/umem/summary", base).toString());
        } catch {
          // An unusable base contributes no candidate.
        }
      }
      try {
        candidates.push(new URL("/api/umem/summary", location.origin).toString());
      } catch {
        // `file:` and similar origins have no usable origin.
      }
      return [...new Set(candidates)];
    }

    async function readSummaryJson() {
      const tried = [];
      for (const url of summaryUrls()) {
        tried.push(url);
        try {
          const response = await fetch(url, { headers: { accept: "application/json" } });
          const text = await response.text();
          let body;
          try {
            body = JSON.parse(text);
          } catch {
            continue;
          }
          if (body && typeof body === "object" && body.error) {
            return { ok: false, error: String(body.error), tried };
          }
          if (!response.ok) continue;
          return { ok: true, body, tried };
        } catch {
          // Try the next candidate.
        }
      }
      return { ok: false, error: `no candidate answered JSON; tried ${tried.join(", ")}`, tried };
    }

    function useSummary() {
      const [state, setState] = useState({ status: "loading", data: null, error: null, at: null });
      const [nonce, setNonce] = useState(0);
      const refresh = useCallback(() => setNonce((value) => value + 1), []);
      useEffect(() => {
        let alive = true;
        const read = async () => {
          const result = await readSummaryJson();
          if (!alive) return;
          if (!result.ok) {
            setState({ status: "error", data: null, error: result.error, at: null });
            return;
          }
          setState({ status: "ready", data: result.body, error: null, at: Date.now() });
        };
        void read();
        const timer = setInterval(read, 30_000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [nonce]);
      return { ...state, refresh };
    }

    function countOf(data) {
      return data && Array.isArray(data.memory) ? data.memory.length : 0;
    }

    /* --------------------------------- panel --------------------------------- */

    function MemoryPanel() {
      const { status, data, error, at, refresh } = useSummary();
      const [collapsed, setCollapsed] = useState(() => new Set());
      const lifetime = data && data.stats && typeof data.stats.lifetime === "object" ? data.stats.lifetime : {};
      const toggle = useCallback((key) => {
        setCollapsed((current) => {
          const next = new Set(current);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
      }, []);

      const cells = [
        ["sessions", lifetime.sessions],
        ["log entries", lifetime.log_entries_user],
        ["auto", lifetime.log_entries_auto],
        ["turns", lifetime.cumulative_human_turns],
        ["gate fires", lifetime.stop_blocks],
        ["docs", data?.docs],
      ].filter(([, value]) => typeof value === "number");

      return h(
        "div",
        { style: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, color: T.text } },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: 8, padding: "12px 14px 10px", flexWrap: "wrap", borderBottom: `1px solid ${T.border1}` } },
          h("span", { style: { font: "650 14px/1.2 inherit", letterSpacing: "-0.01em" } }, "Memory"),
          data?.mode ? chip(data.mode === "no_memory" ? "not configured" : data.mode) : null,
          at !== null ? h("span", { style: { font: "400 10.5px/1 inherit", color: T.caption } }, new Date(at).toLocaleTimeString()) : null,
          h("span", { style: { flex: "1 1 auto" } }),
          h(
            "button",
            {
              type: "button",
              onClick: refresh,
              title: "Refresh memory",
              style: {
                height: 28,
                padding: "0 10px",
                borderRadius: 8,
                border: `1px solid ${T.border1}`,
                background: "transparent",
                color: T.text2,
                font: "500 11px/1 inherit",
                cursor: "pointer",
              },
            },
            "Refresh",
          ),
        ),
        status === "loading"
          ? h("div", { style: { padding: "18px 14px", font: "400 12px/1.5 inherit", color: T.text3 } }, "Reading memory…")
          : null,
        status === "error"
          ? h("div", { style: { padding: "16px 14px", font: "400 12px/1.5 inherit", color: T.text2 } }, `Could not read memory: ${error}`)
          : null,
        status === "ready"
          ? h(
              "div",
              {
                style: {
                  flex: "1 1 auto",
                  minHeight: 0,
                  overflow: "auto",
                  padding: "10px 14px 14px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                },
              },
              panelSection(
                { title: "Stats", hue: HUE.stats, collapsed: collapsed.has("stats"), onToggle: () => toggle("stats") },
                [h("div", { key: "grid", style: { display: "flex", flexWrap: "wrap", gap: 6 } }, ...cells.map(([label, value]) => statCard(label, value, HUE.stats)))],
              ),
              panelSection(
                {
                  title: "Active spec",
                  count: Array.isArray(data.rules) ? data.rules.length : 0,
                  hue: HUE.spec,
                  collapsed: collapsed.has("spec"),
                  onToggle: () => toggle("spec"),
                },
                data.rules.length === 0
                  ? [h("div", { key: "empty", style: { font: "400 11.5px/1.4 inherit", color: T.caption, padding: "2px" } }, "No rules configured.")]
                  : data.rules.map((rule, index) => row(rule, HUE.spec, index)),
              ),
              panelSection(
                {
                  title: "Long-term memory",
                  count: Array.isArray(data.memory) ? data.memory.length : 0,
                  hue: HUE.memory,
                  collapsed: collapsed.has("memory"),
                  onToggle: () => toggle("memory"),
                },
                data.memory.length === 0
                  ? [h("div", { key: "empty", style: { font: "400 11.5px/1.4 inherit", color: T.caption, padding: "2px" } }, "No durable entries yet.")]
                  : data.memory.map((entry, index) => row(entry, HUE.memory, index)),
              ),
              panelSection(
                {
                  title: "Recent operations",
                  count: Array.isArray(data.logs) ? data.logs.length : 0,
                  hue: HUE.log,
                  collapsed: collapsed.has("log"),
                  onToggle: () => toggle("log"),
                },
                data.logs.length === 0
                  ? [h("div", { key: "empty", style: { font: "400 11.5px/1.4 inherit", color: T.caption, padding: "2px" } }, "No recent log entries.")]
                  : data.logs.map((entry, index) => row(`${entry.ts} · ${entry.tag} — ${entry.text}`, HUE.log, index)),
              ),
              (data.warnings ?? []).length > 0
                ? panelSection(
                    { title: "Warnings", count: data.warnings.length, hue: HUE.warn, collapsed: false, onToggle: () => {} },
                    data.warnings.map((warning, index) => row(String(warning), HUE.warn, index)),
                  )
                : null,
            )
          : null,
      );
    }

    /* ---------------------------------- chip --------------------------------- */

    function MemoryChip() {
      const { status, data } = useSummary();
      const open = useCallback(() => {
        try {
          ctxRef.current.sidebarRight.openTab(TAB_KIND);
        } catch (error) {
          console.warn("[umem] could not open the memory panel", error);
        }
      }, []);
      if (status !== "ready") return null;
      const facts = countOf(data);
      return h(
        "button",
        {
          type: "button",
          onClick: open,
          title: "Open the memory dashboard",
          style: {
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            margin: "0 0 6px 2px",
            padding: "3px 8px",
            borderRadius: 999,
            border: `1px solid ${line}`,
            background: wash,
            color: "inherit",
            font: "500 11px/1.2 inherit",
            cursor: "pointer",
          },
        },
        h("span", { style: { color: muted } }, "memory"),
        h("span", null, `${facts} facts`),
      );
    }

    /* -------------------------------- tool view ------------------------------- */

    function textOf(value) {
      if (typeof value === "string") return value;
      if (!Array.isArray(value)) return "";
      let out = "";
      for (const block of value) {
        if (block && block.type === "text" && typeof block.text === "string") {
          out += (out === "" ? "" : "\n") + block.text;
        }
      }
      return out;
    }

    function argsOf(props) {
      const block = props && props.block;
      if (!block) return {};
      if (typeof block.argsRaw === "string") {
        try {
          return JSON.parse(block.argsRaw);
        } catch {
          return {};
        }
      }
      return {};
    }

    function statsView(stats) {
      const lifetime = stats && typeof stats.lifetime === "object" && stats.lifetime !== null ? stats.lifetime : {};
      const ratios = stats && typeof stats.ratios === "object" && stats.ratios !== null ? stats.ratios : {};
      const cells = [
        ["sessions", lifetime.sessions],
        ["log entries", lifetime.log_entries_user],
        ["auto entries", lifetime.log_entries_auto],
        ["human turns", lifetime.cumulative_human_turns],
        ["gate fires", lifetime.stop_blocks],
      ].filter(([, value]) => typeof value === "number");
      const ratio =
        typeof ratios.stop_block_ratio === "number" ? `${Math.round(ratios.stop_block_ratio * 100)}% gate ratio` : null;
      return h(
        "div",
        { style: { display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 } },
        ...cells.map(([label, value]) => stat(label, value)),
        ratio ? chip(ratio) : null,
      );
    }

    function loadView(snapshot) {
      const rules = Array.isArray(snapshot.preferences) ? snapshot.preferences.length : 0;
      const memory = Array.isArray(snapshot.durable_memory) ? snapshot.durable_memory.length : 0;
      const logs = Array.isArray(snapshot.log_entries) ? snapshot.log_entries.length : 0;
      const docs = Array.isArray(snapshot.docs_index) ? snapshot.docs_index.length : 0;
      const warnings = Array.isArray(snapshot.warnings) ? snapshot.warnings : [];
      return h(
        "div",
        { style: { display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6, alignItems: "center" } },
        chip(snapshot.mode === "no_memory" ? "no memory configured" : "memory"),
        stat("spec sources", rules),
        stat("memory entries", memory),
        stat("log entries", logs),
        stat("docs", docs),
        ...warnings.slice(0, 3).map((warning) => chip(String(warning))),
      );
    }

    function UmemView(props) {
      try {
        const args = argsOf(props);
        const action = typeof args.action === "string" ? args.action : "umem";
        const extra = [];
        if (typeof args.project === "string") extra.push(chip(args.project));
        if (typeof args.tag === "string") extra.push(chip(args.tag));
        if (typeof args.query === "string") extra.push(chip(`"${args.query.slice(0, 40)}"`));

        if (props.phase !== "result") {
          return h("div", { style: { padding: "4px 2px" } }, header(action, extra));
        }

        const text = textOf(props.block && props.block.content);
        if (props.block && props.block.isError) {
          return h("div", { style: { padding: "4px 2px" } }, header(action, [...extra, chip("failed")]), output(text));
        }

        let parsed = null;
        if (text.trim().startsWith("{")) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = null;
          }
        }

        if (parsed !== null && typeof parsed === "object") {
          if (typeof parsed.lifetime === "object" && parsed.lifetime !== null) {
            return h("div", { style: { padding: "4px 2px" } }, header(action, extra), statsView(parsed));
          }
          if (Array.isArray(parsed.preferences) || parsed.mode !== undefined) {
            return h("div", { style: { padding: "4px 2px" } }, header(action, extra), loadView(parsed));
          }
        }

        return h(
          "div",
          { style: { padding: "4px 2px", minWidth: 0 } },
          header(action, [...extra, chip(`${text.split("\n").length} lines`)]),
          output(text),
        );
      } catch (error) {
        return h(
          "div",
          { style: { padding: "4px 2px", font: "400 12px/1.4 inherit", color: muted } },
          `umem result could not be rendered: ${String(error && error.message ? error.message : error)}`,
        );
      }
    }

    return {
      inject: ["slots", "sidebarRight", "sidebarRightTabs"],
      apply(ctx) {
        ctxRef.current = ctx;
        ctx.effect(() =>
          ctx.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            title: () => "Memory",
            guide: [
              {
                id: "umem-panel",
                order: 61,
                title: () => "Memory dashboard",
                description: () => "Saved rules, memory index and recent operations",
                icon: MemoryGlyph,
              },
            ],
          }),
        );
        ctx.effect(() =>
          ctx.slots.inject("sidebar.right.pane.tab", () =>
            ctx.slots.register({ name: "sidebar.right.pane.tab", key: TAB_ID }, MemoryPanel),
          ),
        );
        ctx.effect(() =>
          ctx.slots.inject("conversation.composer.dock", () =>
            ctx.slots.register({ name: "conversation.composer.dock", id: "umem-chip", order: 21 }, MemoryChip),
          ),
        );
        ctx.effect(() =>
          ctx.slots.inject("tool.call.toolview", () =>
            ctx.slots.register({ name: "tool.call.toolview", key: "umem" }, UmemView),
          ),
        );
      },
    };
  },
});
