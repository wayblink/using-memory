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
            fontWeight: 500, fontSize: 11, lineHeight: 1,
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
      doc: "#0891b2",
      memory: "#16a34a",
      log: "#d97706",
      warn: "#d13438",
    };

    /** One accent per file format, so the badge reads without parsing the text. */
    const FORMAT_HUE = {
      markdown: "#7c3aed",
      html: "#d97706",
      text: "#64748b",
    };

    /** A compact count pill for the inline tool view, where the panel's cards are too wide. */
    function stat(label, value) {
      return h(
        "span",
        {
          key: `${label}:${value}`,
          style: {
            display: "inline-flex",
            alignItems: "baseline",
            gap: 4,
            padding: "1px 8px",
            borderRadius: 9,
            background: wash,
            border: `1px solid ${line}`,
            fontWeight: 500, fontSize: 11, lineHeight: 1.5,
            color: muted,
          },
        },
        h("span", { style: { color: T.text, fontVariantNumeric: "tabular-nums", fontWeight: 650 } }, String(value)),
        h("span", null, label),
      );
    }

    /* ------------------------------ panel pieces ------------------------------ */

    function emptyLine(text) {
      return h(
        "div",
        { key: `empty:${text}`, style: { fontWeight: 400, fontSize: 11.5, lineHeight: 1.45, color: T.caption, padding: "2px" } },
        text,
      );
    }

    /** A dot + number + label: the panel header's one-line summary of the store. */
    function countPill(label, value, hue) {
      return h(
        "span",
        { key: label, style: { display: "inline-flex", alignItems: "center", gap: 4, color: T.text3 } },
        h("span", { style: { width: 6, height: 6, borderRadius: 999, background: hue, flex: "0 0 auto" } }),
        h("span", { style: { color: T.text, fontWeight: 600, fontVariantNumeric: "tabular-nums" } }, String(value)),
        h("span", null, label),
      );
    }

    function searchInput(value, onChange) {
      return h(
        "label",
        {
          style: {
            display: "flex",
            alignItems: "center",
            gap: 6,
            height: 28,
            padding: "0 8px",
            borderRadius: 8,
            border: `1px solid ${T.border1}`,
            background: T.layer1,
            flex: "0 0 auto",
          },
        },
        h(
          "svg",
          { width: 13, height: 13, viewBox: "0 0 24 24", "aria-hidden": true, style: { flex: "0 0 auto", opacity: 0.6 } },
          h("circle", { cx: 11, cy: 11, r: 7, fill: "none", stroke: "currentColor", strokeWidth: 2 }),
          h("path", { d: "M16.5 16.5 21 21", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" }),
        ),
        h("input", {
          value,
          onChange: (event) => onChange(event.target.value),
          placeholder: "Filter rules, docs and memory…",
          "aria-label": "Filter memory",
          style: {
            flex: "1 1 auto",
            minWidth: 0,
            border: "none",
            outline: "none",
            background: "transparent",
            color: T.text,
            fontWeight: 400, fontSize: 12, lineHeight: 1,
          },
        }),
        value === ""
          ? null
          : h(
              "button",
              {
                type: "button",
                onClick: () => onChange(""),
                "aria-label": "Clear the filter",
                title: "Clear the filter",
                style: {
                  border: "none",
                  background: "transparent",
                  color: T.text3,
                  cursor: "pointer",
                  fontWeight: 500, fontSize: 13, lineHeight: 1,
                  padding: 0,
                },
              },
              "×",
            ),
      );
    }

    /**
     * One collapsible section.
     *
     * `flex: "0 0 auto"` is load-bearing: a shrinkable section inside the
     * panel's scrolling column (with `overflow: hidden` for its rounded corners)
     * is compressed to the viewport instead of overflowing it, so the body never
     * scrolls and every list is clipped mid-row. The header line must not shrink
     * either, or a collapsed section loses its own title.
     */
    function section({ title, hue, count, shown, collapsed, onToggle, action, children }) {
      return h(
        "section",
        {
          key: title,
          style: {
            display: "flex",
            flexDirection: "column",
            flex: "0 0 auto",
            borderRadius: 12,
            border: `1px solid ${T.border1}`,
            borderLeft: `3px solid ${hue}`,
            background: `color-mix(in srgb, ${hue} 3%, ${T.base})`,
          },
        },
        h(
          "div",
          {
            onClick: onToggle,
            role: "button",
            tabIndex: 0,
            "aria-expanded": !collapsed,
            title: collapsed ? `Show ${title}` : `Collapse ${title}`,
            onKeyDown: (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onToggle();
              }
            },
            style: {
              display: "flex",
              alignItems: "center",
              gap: 7,
              padding: "7px 10px",
              cursor: "pointer",
              flex: "0 0 auto",
              position: "sticky",
              top: 0,
              zIndex: 1,
              // The head of a long list stays reachable: the panel scrolls, and a
              // header that scrolls away leaves no way back to its own toggle.
              borderRadius: collapsed ? 10 : "10px 10px 0 0",
              background: `color-mix(in srgb, ${hue} 11%, ${T.base})`,
              backdropFilter: "blur(6px)",
              borderBottom: collapsed ? "none" : `1px solid ${T.border1}`,
            },
          },
          h("span", { style: { width: 8, height: 8, borderRadius: 999, background: hue, flex: "0 0 auto" } }),
          h(
            "span",
            { style: { fontWeight: 700, fontSize: 11, lineHeight: 1.2, letterSpacing: "0.06em", textTransform: "uppercase", color: hue } },
            title,
          ),
          h(
            "span",
            {
              style: {
                fontWeight: 600, fontSize: 10.5, lineHeight: 1,
                color: hue,
                background: `color-mix(in srgb, ${hue} 16%, transparent)`,
                border: `1px solid color-mix(in srgb, ${hue} 30%, transparent)`,
                borderRadius: 999,
                padding: "1px 6px",
                fontVariantNumeric: "tabular-nums",
              },
            },
            String(count),
          ),
          shown !== undefined && shown < count
            ? h("span", { style: { fontWeight: 500, fontSize: 10, lineHeight: 1, color: T.text3 } }, `${shown} shown`)
            : null,
          h("span", { style: { flex: "1 1 auto" } }),
          action ?? null,
          h("span", { style: { fontWeight: 600, fontSize: 10, lineHeight: 1, color: T.text3 } }, collapsed ? "▸" : "▾"),
        ),
        collapsed ? null : h("div", { style: { display: "flex", flexDirection: "column", gap: 4, padding: 8 } }, children),
      );
    }

    function ruleRow(rule, index, expanded, onToggle, onEdit, onDelete) {
      // Keyed by text, not position: filtering renumbers the list, and an open
      // rule must not turn into a different rule when the filter changes.
      const key = `rule:${rule.text}`;
      const editable = Number.isInteger(rule.line) && rule.line > 0;
      return h(
        "div",
        {
          key,
          style: {
            padding: "6px 9px",
            borderRadius: 8,
            background: T.card,
            border: `1px solid ${T.border1}`,
            borderLeft: `2px solid color-mix(in srgb, ${HUE.spec} 55%, transparent)`,
          },
        },
        h(
          "div",
          {
            onClick: () => onToggle(key),
            role: "button",
            tabIndex: 0,
            "aria-expanded": expanded,
            title: expanded ? "Collapse this rule" : "Show the whole rule",
            onKeyDown: (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onToggle(key);
              }
            },
            style: { display: "flex", alignItems: "baseline", gap: 8, cursor: "pointer" },
          },
          h(
            "span",
            {
              style: {
                flex: "1 1 auto",
                fontWeight: 400, fontSize: 13, lineHeight: 1.5,
                color: T.text2,
                overflowWrap: "anywhere",
                ...(expanded
                  ? {}
                  : { display: "-webkit-box", WebkitLineClamp: "3", WebkitBoxOrient: "vertical", overflow: "hidden" }),
              },
            },
            rule.text,
          ),
          rule.source === ""
            ? null
            : h(
                "span",
                {
                  style: {
                    flex: "0 0 auto",
                    fontWeight: 500, fontSize: 9.5, lineHeight: 1.7,
                    color: T.text3,
                    background: wash,
                    border: `1px solid ${line}`,
                    borderRadius: 6,
                    padding: "0 5px",
                    whiteSpace: "nowrap",
                  },
                },
                rule.source,
              ),
          editable
            ? h(
                "span",
                { style: { display: "inline-flex", alignItems: "center", gap: 2, flex: "0 0 auto" } },
                iconButton("✎", "Edit rule", () => onEdit(rule)),
                iconButton("✕", "Delete rule", () => onDelete(rule)),
              )
            : null,
        ),
      );
    }

    function iconButton(label, title, onClick) {
      return h(
        "button",
        {
          type: "button",
          title,
          onClick: (event) => {
            event.stopPropagation();
            onClick();
          },
          style: {
            width: 20,
            height: 20,
            padding: 0,
            border: "none",
            background: "transparent",
            color: T.text3,
            fontWeight: 500,
            fontSize: 12,
            lineHeight: 1,
            cursor: "pointer",
            flex: "0 0 auto",
          },
        },
        label,
      );
    }

    function miniButton(label, title, onClick, color, disabled) {
      return h(
        "button",
        {
          type: "button",
          title,
          onClick: (event) => {
            event.stopPropagation();
            onClick();
          },
          disabled: disabled === true,
          style: {
            height: 22,
            padding: "0 8px",
            borderRadius: 6,
            border: `1px solid color-mix(in srgb, ${color} 35%, transparent)`,
            background: `color-mix(in srgb, ${color} 10%, transparent)`,
            color,
            fontWeight: 600,
            fontSize: 10.5,
            lineHeight: 1,
            cursor: disabled === true ? "default" : "pointer",
            opacity: disabled === true ? 0.6 : 1,
          },
        },
        label,
      );
    }

    /** Inline editor for one rule (edit) or a new one (add). */
    function draftEditor(draft, scopes, handlers) {
      return h(
        "div",
        {
          key: `draft:${draft.mode}:${draft.scope}:${draft.line}`,
          style: {
            display: "flex",
            flexDirection: "column",
            gap: 6,
            padding: "8px 9px",
            borderRadius: 8,
            background: T.card,
            border: `1px solid color-mix(in srgb, ${HUE.spec} 40%, ${T.border1})`,
          },
        },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } },
          h(
            "span",
            {
              style: {
                fontWeight: 600,
                fontSize: 10,
                lineHeight: 1.2,
                letterSpacing: "0.05em",
                textTransform: "uppercase",
                color: HUE.spec,
              },
            },
            draft.mode === "edit" ? `Edit rule · line ${draft.line}` : "New rule",
          ),
          draft.mode === "add" && scopes.length > 1
            ? h(
                "select",
                {
                  value: draft.scope,
                  onChange: (event) => handlers.onScope(event.target.value),
                  "aria-label": "Rule scope",
                  style: {
                    height: 22,
                    borderRadius: 6,
                    border: `1px solid ${T.border1}`,
                    background: T.base,
                    color: T.text,
                    fontWeight: 400,
                    fontSize: 11,
                    lineHeight: 1,
                  },
                },
                ...scopes.map((item) => h("option", { key: item.scope, value: item.scope }, item.source)),
              )
            : null,
        ),
        h("textarea", {
          value: draft.text,
          onChange: (event) => handlers.onText(event.target.value),
          rows: 3,
          "aria-label": "Rule text",
          style: {
            width: "100%",
            boxSizing: "border-box",
            resize: "vertical",
            minHeight: 54,
            padding: "6px 8px",
            borderRadius: 6,
            border: `1px solid ${T.border1}`,
            background: T.base,
            color: T.text,
            fontWeight: 400,
            fontSize: 12,
            lineHeight: 1.5,
            fontFamily: "inherit",
          },
        }),
        draft.error === ""
          ? null
          : h(
              "div",
              { style: { fontWeight: 400, fontSize: 11, lineHeight: 1.4, color: T.warn, overflowWrap: "anywhere" } },
              draft.error,
            ),
        h(
          "div",
          { style: { display: "flex", gap: 6 } },
          miniButton(draft.saving ? "Saving…" : "Save", "Save the rule", handlers.onSave, HUE.spec, draft.saving),
          miniButton("Cancel", "Discard this edit", handlers.onCancel, T.text3, false),
        ),
      );
    }

    /** Two-step deletion: the panel never destroys a rule on one click. */
    function deleteConfirm(pending, handlers) {
      return h(
        "div",
        {
          key: `delete:${pending.scope}:${pending.line}`,
          style: {
            display: "flex",
            flexDirection: "column",
            gap: 6,
            padding: "8px 9px",
            borderRadius: 8,
            background: T.card,
            border: `1px solid color-mix(in srgb, ${HUE.warn} 40%, ${T.border1})`,
          },
        },
        h(
          "div",
          { style: { fontWeight: 500, fontSize: 11.5, lineHeight: 1.4, color: T.text } },
          `Delete the rule at line ${pending.line}?`,
        ),
        h(
          "div",
          { style: { fontWeight: 400, fontSize: 10.5, lineHeight: 1.4, color: T.text3, overflowWrap: "anywhere" } },
          pending.expect,
        ),
        pending.error === ""
          ? null
          : h("div", { style: { fontWeight: 400, fontSize: 11, lineHeight: 1.4, color: T.warn } }, pending.error),
        h(
          "div",
          { style: { display: "flex", gap: 6 } },
          miniButton(pending.saving ? "Deleting…" : "Delete", "Delete this rule", handlers.onConfirm, HUE.warn, pending.saving),
          miniButton("Cancel", "Keep this rule", handlers.onCancel, T.text3, false),
        ),
      );
    }

    /** Long HTML bodies read as noise; the preview shows their text, not their tags. */
    function previewText(content, path) {
      if (!/\.html?$/i.test(path)) return content;
      return content
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&(nbsp|amp|lt|gt|quot);/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }

    /* ---------------------------- document preview ---------------------------- */

    const DOC_FORMAT_BY_EXT = { md: "markdown", markdown: "markdown", html: "html", htm: "html", txt: "text" };

    function docFormat(path) {
      const match = /\.([a-z0-9]+)$/i.exec(String(path));
      return match === null ? "text" : (DOC_FORMAT_BY_EXT[match[1].toLowerCase()] ?? "text");
    }

    function docExtension(path) {
      const match = /\.([a-z0-9]+)$/i.exec(String(path));
      return match === null ? "file" : match[1].toLowerCase();
    }

    /** The badge text: a Markdown file is spelled out, the rest are extensions. */
    function docFormatLabel(path) {
      const kind = docFormat(path);
      if (kind === "markdown") return "markdown";
      if (kind === "html") return "html";
      return docExtension(path);
    }

    function humanSize(bytes) {
      if (typeof bytes !== "number" || Number.isNaN(bytes) || bytes <= 0) return "";
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    /** The HTML preview loads the stored file itself, not a truncated copy. */
    function rawDocUrl(name) {
      const query = `api/umem/doc/raw?path=${encodeURIComponent(name)}`;
      try {
        return new URL(`/${query}`, location.origin).toString();
      } catch {
        const candidates = routeUrls(query);
        return candidates.length > 0 ? candidates[0] : "";
      }
    }

    /**
     * A small Markdown renderer: the docs in this store use headings, fenced
     * code, tables, list nesting, blockquotes and inline emphasis. Rendering is
     * React elements, never HTML strings, so document text cannot inject markup.
     */
    const MD = {
      wrap: { fontWeight: 400, fontSize: 12, lineHeight: 1.6, color: T.text2, overflowWrap: "anywhere" },
      headings: [
        { fontWeight: 700, fontSize: 15, lineHeight: 1.35, margin: "12px 0 6px", color: T.text },
        { fontWeight: 700, fontSize: 14, lineHeight: 1.35, margin: "12px 0 5px", color: T.text },
        { fontWeight: 700, fontSize: 13, lineHeight: 1.4, margin: "10px 0 4px", color: T.text },
        { fontWeight: 650, fontSize: 12.5, lineHeight: 1.4, margin: "9px 0 4px", color: T.text },
        { fontWeight: 650, fontSize: 12, lineHeight: 1.4, margin: "8px 0 3px", color: T.text },
        { fontWeight: 650, fontSize: 12, lineHeight: 1.4, margin: "8px 0 3px", color: T.text3 },
      ],
      p: { margin: "6px 0", fontWeight: 400, fontSize: 12, lineHeight: 1.6, color: T.text2, overflowWrap: "anywhere" },
      pre: {
        margin: "8px 0",
        padding: "8px 10px",
        borderRadius: 6,
        background: T.layer1,
        border: `1px solid ${T.border1}`,
        overflow: "auto",
        maxHeight: 260,
      },
      codeBlock: {
        font: "400 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace",
        whiteSpace: "pre",
        color: T.text,
      },
      code: {
        font: "400 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace",
        background: wash,
        border: `1px solid ${line}`,
        borderRadius: 4,
        padding: "0 3px",
      },
      list: { margin: "6px 0", paddingLeft: 18, fontWeight: 400, fontSize: 12, lineHeight: 1.6, color: T.text2 },
      li: { margin: "2px 0" },
      quote: {
        margin: "8px 0",
        padding: "2px 10px",
        borderLeft: `3px solid color-mix(in srgb, ${HUE.spec} 45%, transparent)`,
        background: T.layer1,
        color: T.text2,
      },
      hr: { border: 0, borderTop: `1px solid ${T.border1}`, margin: "10px 0" },
      table: { borderCollapse: "collapse", width: "100%", margin: "8px 0", fontWeight: 400, fontSize: 11.5, lineHeight: 1.5 },
      th: {
        border: `1px solid ${T.border1}`,
        padding: "3px 6px",
        background: wash,
        textAlign: "left",
        color: T.text,
        fontWeight: 600, fontSize: 11, lineHeight: 1.5,
      },
      td: { border: `1px solid ${T.border1}`, padding: "3px 6px", color: T.text2, verticalAlign: "top" },
      link: { color: T.accent, textDecoration: "underline" },
    };

    const MD_LINK_RE = /^(https?:|mailto:)/i;

    function mdInlineNodes(text, prefix) {
      const nodes = [];
      let rest = String(text);
      let key = 0;
      const token = /(`[^`\n]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(~~[^~]+~~)|(!?\[[^\]]*\]\([^)\s]+\))|(\*[^*\n]+\*)|(_[^_\n]+_)/;
      while (rest !== "") {
        const match = token.exec(rest);
        if (match === null) {
          nodes.push(rest);
          break;
        }
        if (match.index > 0) nodes.push(rest.slice(0, match.index));
        const value = match[0];
        const keyName = `${prefix}:${key}`;
        key += 1;
        if (value.startsWith("`")) {
          nodes.push(h("code", { key: keyName, style: MD.code }, value.slice(1, -1)));
        } else if (value.startsWith("**") || value.startsWith("__")) {
          nodes.push(h("strong", { key: keyName }, ...mdInlineNodes(value.slice(2, -2), keyName)));
        } else if (value.startsWith("~~")) {
          nodes.push(h("del", { key: keyName }, ...mdInlineNodes(value.slice(2, -2), keyName)));
        } else if (value.startsWith("[") || value.startsWith("![")) {
          const image = value.startsWith("!");
          const body = image ? value.slice(1) : value;
          const split = body.indexOf("](");
          const label = body.slice(1, split);
          const href = body.slice(split + 2, -1);
          if (!image && MD_LINK_RE.test(href)) {
            nodes.push(
              h(
                "a",
                { key: keyName, href, target: "_blank", rel: "noreferrer noopener", style: MD.link },
                ...mdInlineNodes(label, keyName),
              ),
            );
          } else {
            nodes.push(...mdInlineNodes(label, keyName));
          }
        } else {
          nodes.push(h("em", { key: keyName }, ...mdInlineNodes(value.slice(1, -1), keyName)));
        }
        rest = rest.slice(match.index + value.length);
      }
      return nodes;
    }

    function mdCells(line) {
      return line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim());
    }

    function mdList(lines, start, prefix) {
      const first = /^(\s*)([-*+]|\d+\.)\s+/.exec(lines[start]);
      const indent = first[1].length;
      const ordered = /^\d+\./.test(first[2]);
      const items = [];
      let index = start;
      let count = 0;
      while (index < lines.length) {
        const match = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(lines[index]);
        if (match === null || match[1].length !== indent || /^\d+\./.test(match[2]) !== ordered) break;
        const text = [match[3]];
        const nested = [];
        index += 1;
        while (index < lines.length) {
          const child = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(lines[index]);
          if (child !== null && child[1].length > indent) {
            const sub = mdList(lines, index, `${prefix}:n${count}`);
            nested.push(sub.element);
            index = sub.next;
            continue;
          }
          if (lines[index].trim() !== "") {
            if (/^\s+\S/.test(lines[index]) && child === null) {
              text.push(lines[index].trim());
              index += 1;
              continue;
            }
            break;
          }
          const peek = /^(\s*)([-*+]|\d+\.)\s+/.exec(lines[index + 1] ?? "");
          if (peek !== null && peek[1].length >= indent) {
            index += 1;
            continue;
          }
          break;
        }
        items.push(
          h(
            "li",
            { key: `${prefix}:i${count}`, style: MD.li },
            ...mdInlineNodes(text.join(" "), `${prefix}:t${count}`),
            ...nested,
          ),
        );
        count += 1;
      }
      return {
        element: h(ordered ? "ol" : "ul", { key: `${prefix}:list`, style: MD.list }, ...items),
        next: index,
      };
    }

    function mdBlocks(source, prefix) {
      const lines = String(source).replace(/\r\n?/g, "\n").split("\n");
      const blocks = [];
      let index = 0;
      const keyOf = () => `${prefix}:b${blocks.length}`;
      while (index < lines.length) {
        const line = lines[index];
        if (line.trim() === "") {
          index += 1;
          continue;
        }

        const fence = /^\s*```+\s*[\w+#-]*\s*$/.exec(line);
        if (fence !== null) {
          index += 1;
          const body = [];
          while (index < lines.length && !/^\s*```+\s*$/.test(lines[index])) {
            body.push(lines[index]);
            index += 1;
          }
          if (index < lines.length) index += 1;
          blocks.push(
            h("pre", { key: keyOf(), style: MD.pre }, h("code", { style: MD.codeBlock }, body.join("\n"))),
          );
          continue;
        }

        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading !== null) {
          const level = heading[1].length;
          blocks.push(
            h(`h${level}`, { key: keyOf(), style: MD.headings[level - 1] }, ...mdInlineNodes(heading[2], keyOf())),
          );
          index += 1;
          continue;
        }

        if (/^\s*((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line)) {
          blocks.push(h("hr", { key: keyOf(), style: MD.hr }));
          index += 1;
          continue;
        }

        if (/^\s*>/.test(line)) {
          const quote = [];
          while (index < lines.length && /^\s*>/.test(lines[index])) {
            quote.push(lines[index].replace(/^\s*>\s?/, ""));
            index += 1;
          }
          blocks.push(h("blockquote", { key: keyOf(), style: MD.quote }, ...mdBlocks(quote.join("\n"), keyOf())));
          continue;
        }

        if (
          /^\s*\|/.test(line) &&
          index + 1 < lines.length &&
          /^-/.test(lines[index + 1].replace(/[|\s]/g, "").replace(/^:/, "")) &&
          /^[\s|:-]+$/.test(lines[index + 1])
        ) {
          const header = mdCells(line);
          index += 2;
          const rows = [];
          while (index < lines.length && /^\s*\|/.test(lines[index])) {
            rows.push(mdCells(lines[index]));
            index += 1;
          }
          blocks.push(
            h(
              "table",
              { key: keyOf(), style: MD.table },
              h(
                "thead",
                null,
                h(
                  "tr",
                  null,
                  ...header.map((cell, cellIndex) =>
                    h("th", { key: `th:${cellIndex}`, style: MD.th }, ...mdInlineNodes(cell, `th:${cellIndex}`)),
                  ),
                ),
              ),
              h(
                "tbody",
                null,
                ...rows.map((row, rowIndex) =>
                  h(
                    "tr",
                    { key: `tr:${rowIndex}` },
                    ...row.map((cell, cellIndex) =>
                      h(
                        "td",
                        { key: `td:${cellIndex}`, style: MD.td },
                        ...mdInlineNodes(cell, `td:${rowIndex}:${cellIndex}`),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          );
          continue;
        }

        if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
          const list = mdList(lines, index, prefix);
          blocks.push(list.element);
          index = list.next;
          continue;
        }

        const paragraph = [line];
        index += 1;
        while (index < lines.length) {
          const next = lines[index];
          if (
            next.trim() === "" ||
            /^(#{1,6}\s|```|\s*>)/.test(next) ||
            /^\s*([-*+]|\d+\.)\s+/.test(next) ||
            /^\s*\|/.test(next)
          ) {
            break;
          }
          paragraph.push(next);
          index += 1;
        }
        blocks.push(h("p", { key: keyOf(), style: MD.p }, ...mdInlineNodes(paragraph.join(" "), keyOf())));
      }
      return blocks;
    }

    function docDetail(doc, state) {
      const format = docFormat(doc.path);
      const body = state && state.status === "ready" ? state.data : null;
      const loading = state === undefined || state === null || state.status === "loading";
      const failed = state !== undefined && state !== null && state.status === "error";
      const meta = [
        docFormatLabel(doc.path).toUpperCase(),
        body !== null && typeof body.bytes === "number" ? humanSize(body.bytes) : "",
      ]
        .filter((part) => part !== "")
        .join(" · ");

      const content = body === null ? "" : String(body.content ?? "");
      const preview =
        format === "html"
          ? h("iframe", {
              key: "html",
              src: rawDocUrl(doc.path),
              sandbox: "",
              title: doc.title === "" ? doc.path : doc.title,
              style: {
                width: "100%",
                height: "68vh",
                minHeight: 420,
                border: `1px solid ${T.border1}`,
                borderRadius: 6,
                background: "#fff",
                display: "block",
              },
            })
          : format === "markdown"
            ? body === null
              ? null
              : h(
                  "div",
                  { key: "markdown", style: { maxHeight: "68vh", overflow: "auto", padding: "2px 2px 0", ...MD.wrap } },
                  ...mdBlocks(content, "md"),
                )
            : body === null
              ? null
              : h(
                  "pre",
                  {
                    key: "text",
                    style: {
                      margin: 0,
                      padding: "6px 8px",
                      borderRadius: 6,
                      background: T.base,
                      border: `1px solid ${T.border1}`,
                      font: "400 11.5px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      maxHeight: "68vh",
                      overflow: "auto",
                    },
                  },
                  content,
                );

      return h(
        "div",
        {
          style: {
            display: "flex",
            flexDirection: "column",
            gap: 6,
            padding: "8px 9px 10px",
            borderTop: `1px solid ${T.border1}`,
            background: T.layer1,
          },
        },
        h(
          "div",
          { style: { display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" } },
          h(
            "span",
            {
              style: {
                font: "400 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace",
                color: T.text3,
                overflowWrap: "anywhere",
              },
            },
            doc.path,
          ),
          meta === "" ? null : h("span", { style: { fontWeight: 500, fontSize: 10, lineHeight: 1.5, color: T.text3 } }, meta),
        ),
        body?.summary
          ? h("div", { style: { fontWeight: 400, fontSize: 11.5, lineHeight: 1.5, color: T.text2 } }, String(body.summary))
          : null,
        loading && format !== "html"
          ? h("div", { style: { fontWeight: 400, fontSize: 11.5, lineHeight: 1.4, color: T.text3 } }, "Reading the document…")
          : null,
        failed
          ? h(
              "div",
              { style: { fontWeight: 400, fontSize: 11.5, lineHeight: 1.4, color: T.warn, overflowWrap: "anywhere" } },
              `Could not read it: ${state.error}`,
            )
          : null,
        preview,
        body?.truncated
          ? h(
              "div",
              { style: { fontWeight: 400, fontSize: 10.5, lineHeight: 1.4, color: T.text3 } },
              "Preview clipped; open the file for the whole document.",
            )
          : null,
      );
    }

    function docRow(doc, expanded, state, onToggle) {
      const formatHue = FORMAT_HUE[docFormat(doc.path)] ?? FORMAT_HUE.text;
      return h(
        "div",
        {
          key: doc.path,
          style: {
            borderRadius: 8,
            background: T.card,
            border: `1px solid ${T.border1}`,
            borderLeft: `2px solid color-mix(in srgb, ${HUE.doc} 55%, transparent)`,
            overflow: "hidden",
          },
        },
        h(
          "div",
          {
            onClick: () => onToggle(doc.path),
            role: "button",
            tabIndex: 0,
            "aria-expanded": expanded,
            title: expanded ? `Collapse ${doc.title || doc.path}` : `Read ${doc.title || doc.path}`,
            onKeyDown: (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onToggle(doc.path);
              }
            },
            style: { display: "flex", alignItems: "flex-start", gap: 8, padding: "6px 9px", cursor: "pointer" },
          },
          h(
            "div",
            { style: { flex: "1 1 auto", minWidth: 0 } },
            h(
              "div",
              {
                style: {
                  fontWeight: 500, fontSize: 13, lineHeight: 1.35,
                  color: T.text,
                  overflowWrap: "anywhere",
                  ...(expanded
                    ? {}
                    : { display: "-webkit-box", WebkitLineClamp: "2", WebkitBoxOrient: "vertical", overflow: "hidden" }),
                },
              },
              doc.title === "" ? doc.path : doc.title,
            ),
            h(
              "div",
              { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 2 } },
              h(
                "span",
                {
                  style: {
                    fontWeight: 600, fontSize: 9.5, lineHeight: 1.6,
                    letterSpacing: "0.03em",
                    textTransform: "uppercase",
                    color: HUE.doc,
                    background: `color-mix(in srgb, ${HUE.doc} 12%, transparent)`,
                    border: `1px solid color-mix(in srgb, ${HUE.doc} 28%, transparent)`,
                    borderRadius: 5,
                    padding: "0 4px",
                    whiteSpace: "nowrap",
                  },
                },
                doc.type === "" ? "doc" : doc.type,
              ),
              h(
                "span",
                {
                  style: {
                    font: "700 9.5px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace",
                    letterSpacing: "0.04em",
                    textTransform: "uppercase",
                    color: formatHue,
                    background: `color-mix(in srgb, ${formatHue} 16%, transparent)`,
                    border: `1px solid color-mix(in srgb, ${formatHue} 40%, transparent)`,
                    borderRadius: 5,
                    padding: "0 5px",
                    whiteSpace: "nowrap",
                  },
                },
                docFormatLabel(doc.path),
              ),
              h(
                "span",
                { style: { fontWeight: 400, fontSize: 11, lineHeight: 1.4, color: T.text3 } },
                [doc.modified, ...(doc.projects ?? []).map((project) => `#${project}`)]
                  .filter((part) => part !== "")
                  .join(" · "),
              ),
            ),
          ),
          h("span", { style: { flex: "0 0 auto", color: T.text3, fontWeight: 600, fontSize: 10, lineHeight: 1.6 } }, expanded ? "▾" : "▸"),
        ),
        expanded ? docDetail(doc, state) : null,
      );
    }

    function memoryKey(entry) {
      return `${entry.tag}|${entry.date}|${String(entry.text).slice(0, 48)}`;
    }

    function memoryRow(entry, key, expanded, onToggle) {
      const meta = [
        entry.tag === "" ? null : chip(entry.tag),
        entry.date === "" ? null : h("span", { style: { fontWeight: 400, fontSize: 11, lineHeight: 1.4, color: T.text3 } }, entry.date),
        ...(Array.isArray(entry.projects) ? entry.projects : []).map((project) =>
          h("span", { key: `project:${project}`, style: { fontWeight: 400, fontSize: 11, lineHeight: 1.4, color: T.text3 } }, `#${project}`),
        ),
      ].filter(Boolean);
      return h(
        "div",
        {
          key,
          style: {
            borderRadius: 8,
            background: T.card,
            border: `1px solid ${T.border1}`,
            borderLeft: `2px solid color-mix(in srgb, ${HUE.memory} 55%, transparent)`,
          },
        },
        h(
          "div",
          {
            onClick: () => onToggle(key),
            role: "button",
            tabIndex: 0,
            "aria-expanded": expanded,
            title: expanded ? "Collapse this entry" : "Show the whole entry",
            onKeyDown: (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onToggle(key);
              }
            },
            style: { display: "flex", flexDirection: "column", gap: 3, padding: "6px 9px", cursor: "pointer" },
          },
          h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } }, ...meta),
          h(
            "div",
            {
              style: {
                fontWeight: 400, fontSize: 13, lineHeight: 1.5,
                color: T.text2,
                overflowWrap: "anywhere",
                ...(expanded
                  ? {}
                  : { display: "-webkit-box", WebkitLineClamp: "2", WebkitBoxOrient: "vertical", overflow: "hidden" }),
              },
            },
            entry.text,
          ),
        ),
      );
    }

    /** A bounded preview that stopped early says so. */
    function truncatedNote(data, key, noun) {
      if (!truncatedOf(data, key)) return null;
      const shown = Array.isArray(data[key]) ? data[key].length : 0;
      return h(
        "div",
        { key: `truncated:${key}`, style: { fontWeight: 400, fontSize: 10.5, lineHeight: 1.5, color: T.text3, padding: "2px 2px 0" } },
        `Showing ${shown} of ${totalOf(data, key)} ${noun}. Narrow it with a filter, or run \`umem load\` for the full list.`,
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
        h("span", { style: { fontWeight: 600, fontSize: 12, lineHeight: 1.2 } }, "memory"),
        chip(action ? String(action) : "umem", true),
        ...extra,
      );
    }

    /* --------------------------------- data ---------------------------------- */

    /**
     * Candidate URLs for a host route. The app may be served from a sub-path,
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

    function routeUrls(path) {
      const bases = [];
      try { bases.push(document.baseURI); } catch { /* no document base */ }
      try { if (location.origin && location.origin !== "null") bases.push(`${location.origin}/`); } catch { /* no origin */ }
      try { bases.push(location.href); } catch { /* no location */ }
      const candidates = [];
      for (const base of bases) {
        try {
          candidates.push(new URL(path, base).toString());
        } catch {
          // An unusable base contributes no candidate.
        }
      }
      try {
        candidates.push(new URL(`/${path}`, location.origin).toString());
      } catch {
        // `file:` and similar origins have no usable origin.
      }
      return [...new Set(candidates)];
    }

    async function readJson(path) {
      const tried = [];
      for (const url of routeUrls(path)) {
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

    /** The write route is one absolute path; the server owns it, not the SPA. */
    function writeUrl() {
      try {
        return new URL("/api/umem/spec", location.origin).toString();
      } catch {
        const candidates = routeUrls("api/umem/spec");
        return candidates.length > 0 ? candidates[0] : "";
      }
    }

    async function writeSpec(payload) {
      try {
        const response = await fetch(writeUrl(), {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            // Custom header + JSON body: both force a CORS preflight a
            // cross-origin page cannot satisfy against this server.
            "x-umem-write": "1",
          },
          body: JSON.stringify(payload),
        });
        const text = await response.text();
        let body = null;
        try {
          body = JSON.parse(text);
        } catch {
          body = null;
        }
        if (!response.ok) {
          return { ok: false, error: body && body.error ? String(body.error) : `write failed (${response.status})` };
        }
        return { ok: true, body };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    function useSummary() {
      const [state, setState] = useState({ status: "loading", data: null, error: null, at: null });
      const [nonce, setNonce] = useState(0);
      const refresh = useCallback(() => setNonce((value) => value + 1), []);
      useEffect(() => {
        let alive = true;
        const read = async () => {
          const result = await readJson("api/umem/summary");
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

    /**
     * The exact section total. The payload computes `totals` before it cuts the
     * preview; the fallback keeps an older host usable, but its number is only
     * as good as the preview it can see.
     */
    function totalOf(data, key) {
      const totals = data && typeof data.totals === "object" && data.totals !== null ? data.totals : null;
      if (totals !== null && typeof totals[key] === "number") return totals[key];
      const list = data && Array.isArray(data[key]) ? data[key] : [];
      return list.length;
    }

    function truncatedOf(data, key) {
      const flags = data && typeof data.truncated === "object" && data.truncated !== null ? data.truncated : null;
      return flags !== null && flags[key] === true;
    }

    /** Say out loud that a section stopped early; a silent cut reads as the whole list. */
    function truncationNote(data, key, noun, order) {
      if (!truncatedOf(data, key)) return null;
      const shown = Array.isArray(data[key]) ? data[key].length : 0;
      return h(
        "div",
        {
          key: `truncated:${key}`,
          style: { fontWeight: 400, fontSize: 11, lineHeight: 1.5, color: T.text3, padding: "2px 2px 0" },
        },
        `Showing the ${order} ${shown} of ${totalOf(data, key)} ${noun} — run \`umem load\` for the rest.`,
      );
    }

    /* --------------------------------- panel --------------------------------- */

    function MemoryPanel() {
      const { status, data, error, at, refresh } = useSummary();
      const [collapsedState, setCollapsed] = useState(() => new Set());
      const [queryState, setQuery] = useState("");
      const [openDocState, setOpenDoc] = useState("");
      const [docState, setDocState] = useState({ path: "", status: "idle", data: null, error: null });
      const [openRowState, setOpenRow] = useState("");
      const [draftState, setDraft] = useState(null);
      const [pendingDeleteState, setPendingDelete] = useState(null);

      // Defensive reads: a host that has not restarted yet, or a stub in a test,
      // can hand a component fewer state slots than this version expects.
      const collapsed = collapsedState && typeof collapsedState.has === "function" ? collapsedState : new Set();
      const query = typeof queryState === "string" ? queryState : "";
      const openDoc = typeof openDocState === "string" ? openDocState : "";
      const openRow = typeof openRowState === "string" ? openRowState : "";
      const draft = draftState !== null && typeof draftState === "object" ? draftState : null;
      const pendingDelete = pendingDeleteState !== null && typeof pendingDeleteState === "object" ? pendingDeleteState : null;

      const toggle = useCallback((key) => {
        setCollapsed((current) => {
          const next = new Set(current);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
      }, []);
      const toggleDoc = useCallback((path) => setOpenDoc((current) => (current === path ? "" : path)), []);
      const toggleRow = useCallback((key) => setOpenRow((current) => (current === key ? "" : key)), []);

      // Spec editing: one draft at a time, written through /api/umem/spec and
      // followed by a refreshed summary so the panel shows the stored text.
      const setDraftText = useCallback(
        (value) => setDraft((current) => (current === null ? null : { ...current, text: value })),
        [],
      );
      const setDraftScope = useCallback(
        (value) => setDraft((current) => (current === null ? null : { ...current, scope: value })),
        [],
      );
      const startEdit = useCallback(
        (rule) => {
          setDraft({
            mode: "edit",
            scope: rule.scope,
            line: rule.line,
            text: rule.text,
            expect: rule.text,
            saving: false,
            error: "",
          });
          setPendingDelete(null);
        },
        [],
      );
      const startAdd = useCallback(() => {
        setDraft({ mode: "add", scope: "global", line: 0, text: "", expect: "", saving: false, error: "" });
        setPendingDelete(null);
      }, []);
      const cancelDraft = useCallback(() => setDraft(null), []);
      const saveDraft = useCallback(async () => {
        const current = draft;
        if (current === null || current.saving === true) return;
        setDraft({ ...current, saving: true, error: "" });
        const result = await writeSpec(
          current.mode === "edit"
            ? { action: "update", scope: current.scope, line: current.line, text: current.text, expect: current.expect }
            : { action: "append", scope: current.scope, text: current.text },
        );
        if (result.ok) {
          setDraft(null);
          refresh();
          return;
        }
        setDraft({ ...current, saving: false, error: result.error });
      }, [draft, refresh]);
      const askDelete = useCallback((rule) => {
        setPendingDelete({ scope: rule.scope, line: rule.line, expect: rule.text, saving: false, error: "" });
        setDraft(null);
      }, []);
      const cancelDelete = useCallback(() => setPendingDelete(null), []);
      const confirmDelete = useCallback(async () => {
        const current = pendingDelete;
        if (current === null || current.saving === true) return;
        setPendingDelete({ ...current, saving: true, error: "" });
        const result = await writeSpec({
          action: "remove",
          scope: current.scope,
          line: current.line,
          expect: current.expect,
        });
        if (result.ok) {
          setPendingDelete(null);
          refresh();
          return;
        }
        setPendingDelete({ ...current, saving: false, error: result.error });
      }, [pendingDelete, refresh]);

      // One open document at a time; its body is fetched on first open and the
      // panel keeps the answer for the rest of this mount.
      useEffect(() => {
        if (openDoc === "") return undefined;
        let alive = true;
        setDocState({ path: openDoc, status: "loading", data: null, error: null });
        readJson(`api/umem/doc?path=${encodeURIComponent(openDoc)}`).then((result) => {
          if (!alive) return;
          setDocState(
            result.ok
              ? { path: openDoc, status: "ready", data: result.body, error: null }
              : { path: openDoc, status: "error", data: null, error: result.error },
          );
        });
        return () => {
          alive = false;
        };
      }, [openDoc]);

      // Normalise rows so an older host payload (bare strings) still renders
      // while a restarted app is serving the structured one.
      const rules = (Array.isArray(data?.rules) ? data.rules : []).map((rule) =>
        typeof rule === "string"
          ? { text: rule, source: "", scope: "global", line: 0 }
          : {
              text: String(rule?.text ?? ""),
              source: String(rule?.source ?? ""),
              scope: String(rule?.scope ?? "global"),
              line: Number.isInteger(rule?.line) ? rule.line : 0,
            },
      );
      const docs = (Array.isArray(data?.docs) ? data.docs : []).map((doc) => ({
        path: String(doc?.path ?? ""),
        title: String(doc?.title ?? ""),
        type: String(doc?.type ?? ""),
        modified: String(doc?.modified ?? ""),
        projects: Array.isArray(doc?.projects) ? doc.projects : [],
        summary: String(doc?.summary ?? ""),
      }));
      const memory = (Array.isArray(data?.memory) ? data.memory : []).map((entry) =>
        typeof entry === "string"
          ? { tag: "", date: "", projects: [], text: entry }
          : {
              tag: String(entry?.tag ?? ""),
              date: String(entry?.date ?? ""),
              projects: Array.isArray(entry?.projects) ? entry.projects : [],
              text: String(entry?.text ?? ""),
            },
      );
      const warnings = Array.isArray(data?.warnings) ? data.warnings : [];
      const errors = Array.isArray(data?.errors) ? data.errors : [];

      const needle = query.trim().toLowerCase();
      const matches = (...values) => values.join(" ").toLowerCase().includes(needle);
      const visibleRules = needle === "" ? rules : rules.filter((rule) => matches(rule.text, rule.source));
      const visibleDocs =
        needle === ""
          ? docs
          : docs.filter((doc) => matches(doc.title, doc.path, doc.type, doc.summary, ...(doc.projects ?? [])));
      const visibleMemory =
        needle === ""
          ? memory
          : memory.filter((entry) => matches(entry.text, entry.tag, entry.date, ...(entry.projects ?? [])));

      const scopes =
        Array.isArray(data?.scopes) && data.scopes.length > 0
          ? data.scopes
          : [{ scope: "global", source: "SPEC.md" }];
      const draftHandlers = {
        onText: setDraftText,
        onScope: setDraftScope,
        onSave: saveDraft,
        onCancel: cancelDraft,
      };
      const rulesChildren = [];
      if (draft !== null && draft.mode === "add") {
        rulesChildren.push(draftEditor(draft, scopes, draftHandlers));
      }
      for (const [index, rule] of visibleRules.entries()) {
        const editing =
          draft !== null && draft.mode === "edit" && draft.scope === rule.scope && draft.line === rule.line;
        const deleting =
          pendingDelete !== null && pendingDelete.scope === rule.scope && pendingDelete.line === rule.line;
        if (editing) {
          rulesChildren.push(draftEditor(draft, scopes, draftHandlers));
          continue;
        }
        if (deleting) {
          rulesChildren.push(
            deleteConfirm(pendingDelete, { onConfirm: confirmDelete, onCancel: cancelDelete }),
          );
          continue;
        }
        rulesChildren.push(
          ruleRow(rule, index, openRow === `rule:${rule.text}`, toggleRow, startEdit, askDelete),
        );
      }
      if (rulesChildren.length === 0) {
        rulesChildren.push(emptyLine(needle === "" ? "No rules for this workspace." : "No rules match the filter."));
      }
      rulesChildren.push(truncatedNote(data, "rules", "rules"));

      const addRuleButton = h(
        "button",
        {
          type: "button",
          title: "Add a rule",
          onClick: (event) => {
            event.stopPropagation();
            startAdd();
          },
          style: {
            height: 20,
            padding: "0 7px",
            marginRight: 2,
            borderRadius: 6,
            border: `1px solid color-mix(in srgb, ${HUE.spec} 35%, transparent)`,
            background: `color-mix(in srgb, ${HUE.spec} 10%, transparent)`,
            color: HUE.spec,
            fontWeight: 600,
            fontSize: 9.5,
            lineHeight: 1,
            cursor: "pointer",
            flex: "0 0 auto",
          },
        },
        "＋ Add",
      );

      const counts = [
        ["rules", totalOf(data, "rules"), HUE.spec],
        ["docs", totalOf(data, "docs"), HUE.doc],
        ["memory", totalOf(data, "memory"), HUE.memory],
      ];

      return h(
        "div",
        {
          style: {
            display: "flex",
            flexDirection: "column",
            height: "100%",
            maxHeight: "100%",
            minHeight: 0,
            overflow: "hidden",
            color: T.text,
          },
        },
        h(
          "div",
          {
            style: {
              display: "flex",
              flexDirection: "column",
              gap: 8,
              padding: "12px 12px 10px",
              borderBottom: `1px solid ${T.border1}`,
              flex: "0 0 auto",
            },
          },
          h(
            "div",
            { style: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } },
            h("span", { style: { fontWeight: 650, fontSize: 14, lineHeight: 1.2, letterSpacing: "-0.01em" } }, "Memory"),
            data?.mode && data.mode !== "memory"
              ? chip(data.mode === "no_memory" ? "not configured" : data.mode)
              : null,
            at !== null
              ? h("span", { style: { fontWeight: 400, fontSize: 10.5, lineHeight: 1, color: T.caption } }, new Date(at).toLocaleTimeString())
              : null,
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
                  fontWeight: 500, fontSize: 11, lineHeight: 1,
                  cursor: "pointer",
                },
              },
              "Refresh",
            ),
          ),
          h(
            "div",
            {
              style: {
                display: "flex",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
                fontWeight: 500, fontSize: 11, lineHeight: 1.4,
                color: T.text3,
                fontVariantNumeric: "tabular-nums",
              },
            },
            ...counts.map(([label, value, hue]) => countPill(label, value, hue)),
          ),
          searchInput(query, setQuery),
        ),
        status === "loading"
          ? h("div", { style: { padding: "18px 14px", fontWeight: 400, fontSize: 12, lineHeight: 1.5, color: T.text3 } }, "Reading memory…")
          : null,
        status === "error"
          ? h(
              "div",
              { style: { padding: "16px 14px", fontWeight: 400, fontSize: 12, lineHeight: 1.5, color: T.text2 } },
              `Could not read memory: ${error}`,
            )
          : null,
        status === "ready"
          ? h(
              "div",
              {
                style: {
                  flex: "1 1 auto",
                  minHeight: 0,
                  overflowY: "auto",
                  overflowX: "hidden",
                  padding: "10px 12px 16px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  scrollbarWidth: "thin",
                },
              },
              errors.length > 0
                ? section({
                    title: "Problems",
                    hue: HUE.warn,
                    count: errors.length,
                    collapsed: collapsed.has("problems"),
                    onToggle: () => toggle("problems"),
                    children: errors.map((entry, index) =>
                      h(
                        "div",
                        {
                          key: `error:${index}`,
                          style: {
                            fontWeight: 400, fontSize: 11.5, lineHeight: 1.5,
                            color: T.text2,
                            padding: "6px 9px",
                            borderRadius: 8,
                            background: T.card,
                            border: `1px solid ${T.border1}`,
                            overflowWrap: "anywhere",
                          },
                        },
                        String(entry),
                      ),
                    ),
                  })
                : null,
              section({
                title: "Spec",
                hue: HUE.spec,
                count: totalOf(data, "rules"),
                shown: needle === "" ? undefined : visibleRules.length,
                collapsed: collapsed.has("spec"),
                onToggle: () => toggle("spec"),
                action: addRuleButton,
                children: rulesChildren,
              }),
              section({
                title: "Docs",
                hue: HUE.doc,
                count: totalOf(data, "docs"),
                shown: needle === "" ? undefined : visibleDocs.length,
                collapsed: collapsed.has("docs"),
                onToggle: () => toggle("docs"),
                children:
                  visibleDocs.length === 0
                    ? [emptyLine(needle === "" ? "No documents indexed." : "No documents match the filter.")]
                    : [
                        ...visibleDocs.map((doc) =>
                          docRow(doc, openDoc === doc.path, openDoc === doc.path ? docState : null, toggleDoc),
                        ),
                        truncatedNote(data, "docs", "documents"),
                      ],
              }),
              section({
                title: "Memory",
                hue: HUE.memory,
                count: totalOf(data, "memory"),
                shown: needle === "" ? undefined : visibleMemory.length,
                collapsed: collapsed.has("memory"),
                onToggle: () => toggle("memory"),
                children:
                  visibleMemory.length === 0
                    ? [emptyLine(needle === "" ? "No durable entries yet." : "No entries match the filter.")]
                    : [
                        ...visibleMemory.map((entry) => {
                          const key = memoryKey(entry);
                          return memoryRow(entry, key, openRow === key, toggleRow);
                        }),
                        truncatedNote(data, "memory", "entries"),
                      ],
              }),
              warnings.length > 0
                ? section({
                    title: "Warnings",
                    hue: HUE.warn,
                    count: warnings.length,
                    collapsed: false,
                    onToggle: () => {},
                    children: warnings.map((warning, index) =>
                      h(
                        "div",
                        {
                          key: `warning:${index}`,
                          style: {
                            fontWeight: 400, fontSize: 11.5, lineHeight: 1.5,
                            color: T.text2,
                            padding: "6px 9px",
                            borderRadius: 8,
                            background: T.card,
                            border: `1px solid ${T.border1}`,
                            overflowWrap: "anywhere",
                          },
                        },
                        String(warning),
                      ),
                    ),
                  })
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
      const total = totalOf(data, "memory");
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
            fontWeight: 500, fontSize: 11, lineHeight: 1.2,
            cursor: "pointer",
          },
        },
        h("span", { style: { color: muted } }, "memory"),
        h("span", null, `${total} ${total === 1 ? "entry" : "entries"}`),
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

    /**
     * Count MEMORY entries, not MEMORY files: the store keeps every saved fact
     * in one document, and counting documents reported "1 entry" for 92.
     */
    const MEMORY_ENTRY_LINE = /^- \[[^\]]+\]\s+\S/;

    function countMemoryEntries(docs) {
      if (!Array.isArray(docs)) return 0;
      let count = 0;
      for (const doc of docs) {
        if (typeof doc !== "string") continue;
        for (const line of doc.split("\n")) {
          if (MEMORY_ENTRY_LINE.test(line.trim())) count += 1;
        }
      }
      return count;
    }

    function loadView(snapshot) {
      const rules = Array.isArray(snapshot.preferences) ? snapshot.preferences.length : 0;
      const memory = countMemoryEntries(snapshot.durable_memory);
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
          { style: { padding: "4px 2px", fontWeight: 400, fontSize: 12, lineHeight: 1.4, color: muted } },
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
