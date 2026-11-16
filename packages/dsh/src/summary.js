/**
 * summary.js — reduce the two CLI payloads into the web panel's answer.
 *
 * The panel needs two different things from the store: an exact number per
 * section, and a list short enough to render. Deriving the number from the
 * rendered list (which is what this replaces) caps the visible total at the
 * preview size — the composer chip read "20 facts" for a store holding 92.
 * Totals are therefore computed first, the preview is cut afterwards, and the
 * payload records which sections were cut.
 *
 * Pure: parsing and shaping only, so the reduction is testable without a host.
 */

import { dedupeLines, memoryIndex, ruleLines } from "./snapshot.js";

/** Rows rendered per section; totals are never bounded by this. */
export const PREVIEW_LIMIT = 100;

/** Warnings are advisory: five lines is a panel, seven is a wall of text. */
export const WARNING_LIMIT = 5;

/** Longest log body the panel renders; CLI entries run to paragraphs. */
const LOG_TEXT_LIMIT = 240;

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

  const rules = dedupeLines(
    (Array.isArray(data?.preferences) ? data.preferences : [])
      .filter((doc) => typeof doc === "string")
      .flatMap((doc) => ruleLines(doc)),
  );
  const memory = memoryIndex(Array.isArray(data?.durable_memory) ? data.durable_memory : [], null);
  const logs = (Array.isArray(data?.log_entries) ? data.log_entries : [])
    .filter((entry) => typeof entry === "object" && entry !== null)
    .map((entry) => {
      const text = String(entry.text ?? "").replace(/\s+/g, " ").trim();
      return {
        ts: typeof entry.ts === "string" ? entry.ts : "",
        tag: typeof entry.tag === "string" ? entry.tag : "",
        level: typeof entry.level === "string" ? entry.level : "",
        text: text.length > LOG_TEXT_LIMIT ? `${text.slice(0, LOG_TEXT_LIMIT).trimEnd()}…` : text,
      };
    });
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
      memory: memory.length,
      logs: logs.length,
      docs: Array.isArray(data?.docs_index) ? data.docs_index.length : 0,
      warnings: warnings.length,
    },
    rules: bound(rules),
    memory: bound(memory),
    logs: bound(logs),
    warnings: warnings.slice(0, WARNING_LIMIT),
    truncated: {
      rules: rules.length > limit,
      memory: memory.length > limit,
      logs: logs.length > limit,
      warnings: warnings.length > WARNING_LIMIT,
    },
    errors,
  };
}
