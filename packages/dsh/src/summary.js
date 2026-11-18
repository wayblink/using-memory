/**
 * summary.js — reduce the two CLI payloads into the web panel's answer.
 *
 * The panel shows three kinds of knowledge: the rules in effect (SPEC), the
 * document catalogue, and the MEMORY index. Two things matter about how it is
 * built here:
 *
 *  - totals are computed before any list is cut, so a count can never become an
 *    artefact of the preview limit (the composer chip once read "20 facts" for
 *    a store holding 92);
 *  - the full text of a rule and of a MEMORY entry travels with the payload, so
 *    a row can expand without a second round trip. Documents are the exception:
 *    their bodies are fetched per document when a row is opened.
 *
 * Pure: parsing and shaping only, so the reduction is testable without a host.
 */

import { dedupeLines, memoryEntries, ruleLines } from "./snapshot.js";

/** Rows rendered per section; totals are never bounded by this. */
export const PREVIEW_LIMIT = 200;

/** Warnings are advisory: five lines is a panel, seven is a wall of text. */
export const WARNING_LIMIT = 5;

/**
 * @typedef {object} CliResult
 * @property {number} code exit code
 * @property {string} output stdout and stderr joined
 * @property {string} stdout stdout only
 */

/**
 * @param {unknown} value
 * @returns {Record<string, any> | null}
 */
function asObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? /** @type {Record<string, any>} */ (value)
    : null;
}

/**
 * Parse one CLI result, recording why it produced nothing usable.
 *
 * A failed call must not read as an empty store: the panel shows the reason.
 *
 * @param {string} label
 * @param {CliResult | undefined} result
 * @param {string[]} errors
 * @returns {Record<string, any> | null}
 */
function parse(label, result, errors) {
  if (result === undefined) {
    errors.push(`${label} was not run`);
    return null;
  }
  try {
    const parsed = asObject(JSON.parse(result.stdout));
    if (parsed !== null) return parsed;
    errors.push(`${label} returned JSON that is not an object`);
  } catch {
    const detail = String(result.output ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
    const suffix = detail === "" ? "" : `: ${detail}`;
    errors.push(
      result.code === 0
        ? `${label} did not return JSON${suffix}`
        : `${label} failed (exit ${result.code})${suffix}`,
    );
  }
  return null;
}

/**
 * A short, stable label for the file a rule came from: `SPEC.md` for the global
 * spec, `spec/<repo>.md` for a repository spec.
 *
 * @param {Record<string, any>} source one entry of `load --json`'s `sources`
 * @returns {string}
 */
function sourceLabel(source) {
  const file = typeof source.path === "string" ? source.path : "";
  const parts = file.split("/").filter((part) => part !== "");
  const type = typeof source.type === "string" ? source.type : "";
  if (type.startsWith("spec:") && parts.length >= 2) return parts.slice(-2).join("/");
  if (parts.length > 0) return parts[parts.length - 1];
  return type === "" ? "spec" : type;
}

/**
 * The rules in effect, each paired with the file that declares it.
 *
 * `preferences` is the legacy shape (bare contents); `sources` carries the
 * paths, so a payload with sources wins and the legacy shape is only a
 * fallback for a host mid-upgrade.
 *
 * @param {Record<string, any> | null} data
 * @returns {{ text: string, source: string }[]}
 */
function rulesOf(data) {
  const sources = Array.isArray(data?.sources) ? data.sources : [];
  /** @type {{ label: string, content: string }[]} */
  const files = [];
  for (const source of sources) {
    if (typeof source !== "object" || source === null) continue;
    const type = typeof source.type === "string" ? source.type : "";
    if (type !== "preferences" && !type.startsWith("spec:")) continue;
    if (typeof source.content !== "string" || source.content === "") continue;
    files.push({ label: sourceLabel(source), content: source.content });
  }
  if (files.length === 0) {
    for (const content of Array.isArray(data?.preferences) ? data.preferences : []) {
      if (typeof content === "string" && content !== "") files.push({ label: "", content });
    }
  }

  /** @type {{ text: string, source: string }[]} */
  const rows = [];
  const seen = new Set();
  for (const file of files) {
    for (const text of dedupeLines(ruleLines(file.content))) {
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ text, source: file.label });
    }
  }
  return rows;
}

/** Document formats the panel knows how to preview, keyed by extension. */
const DOC_FORMATS = new Map([
  ["md", "markdown"],
  ["markdown", "markdown"],
  ["html", "html"],
  ["htm", "html"],
  ["txt", "text"],
]);

/** @param {string} path @returns {"markdown" | "html" | "text"} */
function docFormatOf(path) {
  const match = /\.([a-z0-9]+)$/i.exec(String(path));
  return match === null ? "text" : (DOC_FORMATS.get(match[1].toLowerCase()) ?? "text");
}

/**
 * @param {Record<string, any> | null} data
 * @returns {{ path: string, title: string, type: string, modified: string, projects: string[], summary: string, format: string }[]}
 */
function docsOf(data) {
  const entries = Array.isArray(data?.docs_index) ? data.docs_index : [];
  return entries
    .filter((entry) => typeof entry === "object" && entry !== null)
    .map((entry) => ({
      path: String(entry.path ?? ""),
      title: String(entry.title ?? ""),
      type: String(entry.type ?? ""),
      modified: String(entry.modified ?? "").slice(0, 10),
      projects: Array.isArray(entry.projects) ? entry.projects.map((p) => String(p)) : [],
      summary: String(entry.summary ?? ""),
      format: docFormatOf(String(entry.path ?? "")),
    }))
    .filter((entry) => entry.path !== "")
    .sort((a, b) => (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0));
}

/**
 * Build the payload the browser half renders.
 *
 * @param {object} input
 * @param {CliResult} [input.status] `umem status --json`
 * @param {CliResult} [input.snapshot] `umem load --json --brief`
 * @param {string} [input.at] ISO timestamp, echoed for the panel's clock
 * @param {number} [input.limit] rows per section
 */
export function buildSummary({ status, snapshot, at = new Date().toISOString(), limit = PREVIEW_LIMIT }) {
  const errors = [];
  const stats = parse("`umem status --json`", status, errors);
  const data = parse("`umem load --json`", snapshot, errors);

  const rules = rulesOf(data);
  const docs = docsOf(data);
  const memory = memoryEntries(Array.isArray(data?.durable_memory) ? data.durable_memory : []);
  const warnings = (Array.isArray(data?.warnings) ? data.warnings : []).filter(
    (warning) => typeof warning === "string",
  );

  const bound = (list) => list.slice(0, limit);
  return {
    at,
    mode: typeof data?.mode === "string" ? data.mode : null,
    stats,
    totals: {
      rules: rules.length,
      docs: docs.length,
      memory: memory.length,
      warnings: warnings.length,
    },
    rules: bound(rules),
    docs: bound(docs),
    memory: bound(memory),
    warnings: warnings.slice(0, WARNING_LIMIT),
    truncated: {
      rules: rules.length > limit,
      docs: docs.length > limit,
      memory: memory.length > limit,
      warnings: warnings.length > WARNING_LIMIT,
    },
    errors,
  };
}
