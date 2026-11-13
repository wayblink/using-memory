/**
 * Browser half of the using-memory bundle.
 *
 * Registers one atomic Tool view for the `umem` tool. `status` results become a
 * stat grid, `load` results a section summary, everything else the CLI's own
 * text — all read from the transcript, so no Host round trip and no second copy
 * of the memory logic.
 *
 * Plain JS on purpose: the browser module table supplies React, so a bundle
 * needs no build step to ship a client plugin.
 */
window.__ModuleLoader__.load({
  id: "@wayblink/using-memory-dsh",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    /** Neutral, theme-following surfaces: no literal colours. */
    const muted = "color-mix(in srgb, currentColor 62%, transparent)";
    const faint = "color-mix(in srgb, currentColor 30%, transparent)";
    const line = "color-mix(in srgb, currentColor 16%, transparent)";
    const wash = "color-mix(in srgb, currentColor 6%, transparent)";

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

    function stat(label, value) {
      return h(
        "div",
        {
          key: label,
          style: {
            display: "flex",
            flexDirection: "column",
            gap: 2,
            padding: "6px 8px",
            borderRadius: 8,
            background: wash,
            border: `1px solid ${line}`,
            minWidth: 92,
          },
        },
        h("span", { style: { font: "600 15px/1.2 inherit", fontVariantNumeric: "tabular-nums" } }, String(value)),
        h("span", { style: { font: "400 10.5px/1.2 inherit", color: muted, letterSpacing: "0.02em" } }, label),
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

    function header(action, extra) {
      return h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
        h("span", { style: { font: "600 12px/1.2 inherit" } }, "memory"),
        chip(action ? String(action) : "umem", true),
        ...extra,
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
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.inject("tool.call.toolview", () =>
          ctx.slots.register({ name: "tool.call.toolview", key: "umem" }, UmemView),
        );
      },
    };
  },
});
