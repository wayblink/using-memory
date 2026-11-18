/**
 * args.js — structured tool params → `umem` CLI argv.
 *
 * Ported from `packages/pi/extensions/umem/args.ts`. Pure and host-free so it is
 * unit-testable without a DSH runtime. The CLI owns parsing and validation; this
 * module only decides which flag a field becomes. Every judgement here is about
 * *shape* (which flags are repeatable, which are positional), never about
 * whether a value is legal — a bad value should surface as the CLI's own error,
 * not as a second, differently-worded one from the tool schema.
 */

export const ACTIONS = /** @type {const} */ ([
  "load",
  "search",
  "write-log",
  "write-memory",
  "write-preference",
  "update-preference",
  "remove-preference",
  "upsert-doc",
  "maintain",
  "stats",
  "status",
]);

/**
 * The tag vocabulary `write-log` accepts.
 *
 * Kept as documentation in the parameter description rather than an enum:
 * 25 values in the schema is a lot of tokens on every request, and the CLI
 * already rejects an unknown tag with a message that lists the legal set.
 */
export const LOG_TAGS = /** @type {const} */ ([
  "operation",
  "progress",
  "milestone",
  "state",
  "result",
  "output",
  "verification",
  "issue",
  "debug",
  "error",
  "fix",
  "decision",
  "analysis",
  "consideration",
  "build",
  "deploy",
  "release",
  "commit",
  "test",
  "benchmark",
  "lesson",
  "fact",
  "pattern",
  "insight",
  "note",
  "context",
]);

/** `write-memory` accepts a curated subset. */
export const MEMORY_TAGS = /** @type {const} */ (["fact", "decision", "lesson"]);

/**
 * @typedef {object} UmemParams
 * @property {string} action
 * @property {string} [config]
 * @property {string} [query]
 * @property {string} [text]
 * @property {string} [tag]
 * @property {"detail" | "summary"} [level]
 * @property {string} [date]
 * @property {string[]} [files]
 * @property {string} [project]
 * @property {string} [topic]
 * @property {string} [scope]
 * @property {number} [line]
 * @property {string} [expect]
 * @property {number} [confidence]
 * @property {string} [source]
 * @property {number} [logDays]
 * @property {string} [logFrom]
 * @property {string} [logTo]
 * @property {string} [logQuery]
 * @property {string} [doc]
 * @property {string} [docType]
 * @property {string[]} [docTags]
 * @property {string} [docQuery]
 * @property {string} [docTitle]
 * @property {string} [summary]
 * @property {boolean} [distill]
 * @property {string} [promote]
 * @property {string} [dest]
 */

/**
 * @typedef {object} ArgDefaults
 * @property {string | null} config
 * @property {string} date `YYYY-MM-DD`, supplied when the caller did not choose a date.
 */

/** Actions that need `--date`; `write-preference` defaults it in argparse. */
const NEEDS_DATE = new Set(["write-log", "write-memory"]);

/**
 * Build the CLI argv for a tool call.
 *
 * Two flags the model should never have to think about are injected via
 * `defaults`: `--config` (the write verbs require it in argparse) and `--date`
 * ("today" is always the right answer from a tool call). `--json` is always
 * appended: the tool renders structured output.
 *
 * @param {UmemParams} params
 * @param {ArgDefaults} [defaults]
 * @returns {string[]}
 */
export function buildArgs(params, defaults) {
  /** @type {string[]} */
  const args = [];
  /** @param {string} name @param {string | number | boolean | undefined} value */
  const flag = (name, value) => {
    if (value === undefined || value === false) return;
    if (value === true) {
      args.push(name);
      return;
    }
    args.push(name, String(value));
  };
  /** @param {string} name @param {readonly string[] | undefined} values */
  const repeated = (name, values) => {
    for (const value of values ?? []) {
      // One flag per path. A comma-joined list is the single most common way to
      // corrupt a `files` field: it becomes one bogus path at index time.
      args.push(name, value);
    }
  };

  switch (params.action) {
    case "search":
      if (params.query !== undefined) args.push(params.query);
      flag("--project", params.project);
      flag("--topic", params.topic);
      break;
    case "load":
      flag("--date", params.date);
      flag("--log-days", params.logDays);
      flag("--log-from", params.logFrom);
      flag("--log-to", params.logTo);
      flag("--log-query", params.logQuery);
      flag("--doc", params.doc);
      flag("--doc-type", params.docType);
      repeated("--doc-tag", params.docTags);
      flag("--project", params.project);
      flag("--topic", params.topic);
      flag("--doc-query", params.docQuery);
      break;

    case "write-log":
      flag("--date", params.date);
      flag("--tag", params.tag);
      flag("--text", params.text);
      flag("--level", params.level);
      flag("--confidence", params.confidence);
      flag("--source", params.source);
      repeated("--files", params.files);
      flag("--project", params.project);
      flag("--topic", params.topic);
      break;

    case "write-memory":
      flag("--date", params.date);
      flag("--tag", params.tag);
      flag("--text", params.text);
      break;

    case "write-preference":
      flag("--date", params.date);
      flag("--text", params.text);
      flag("--scope", params.scope);
      break;
    case "update-preference":
      flag("--line", params.line);
      flag("--text", params.text);
      flag("--date", params.date);
      flag("--scope", params.scope);
      flag("--expect", params.expect);
      break;
    case "remove-preference":
      flag("--line", params.line);
      flag("--scope", params.scope);
      flag("--expect", params.expect);
      break;
    case "upsert-doc":
      flag("--doc", params.doc);
      flag("--text", params.text);
      flag("--title", params.docTitle);
      flag("--doc-type", params.docType);
      repeated("--doc-tag", params.docTags);
      flag("--project", params.project);
      flag("--summary", params.summary);
      break;

    case "maintain":
      flag("--distill", params.distill);
      flag("--promote", params.promote);
      break;

    case "stats":
    case "status":
      break;

    default:
      break;
  }

  args.push("--json");

  // An explicit `config` param beats the resolved default, so it goes in first.
  if (params.config !== undefined && !args.includes("--config")) {
    args.push("--config", params.config);
  }

  // Injected last, and only when the model did not supply them: an explicit
  // value from the model always wins.
  if (defaults !== undefined) {
    if (defaults.config !== null && !args.includes("--config")) {
      args.push("--config", defaults.config);
    }
    if (NEEDS_DATE.has(params.action) && params.date === undefined) {
      args.push("--date", defaults.date);
    }
  }

  return [params.action, ...args];
}

/**
 * A compact one-line echo for the tool-call header.
 * @param {UmemParams} params
 * @returns {string}
 */
export function summarizeCall(params) {
  /** @type {string[]} */
  const parts = [params.action];
  if (params.action === "search" && params.query !== undefined) {
    parts.push(quote(params.query));
  }
  if (params.action === "write-log" && params.tag !== undefined) {
    parts.push(params.tag);
  }
  if (params.action === "upsert-doc" && params.doc !== undefined) {
    parts.push(quote(params.doc));
  }
  if (params.action === "maintain" && params.promote !== undefined) {
    parts.push(`--promote ${quote(params.promote)}`);
  }
  if (params.action === "maintain" && params.distill === true) {
    parts.push("--distill");
  }
  if (params.project !== undefined) parts.push(`--project ${params.project}`);
  if (params.text !== undefined && params.action !== "search") parts.push("--text …");
  return parts.join(" ");
}

/** @param {string} value */
function quote(value) {
  return /[\s"']/.test(value) ? JSON.stringify(value) : value;
}

/**
 * Split a slash-command string into argv tokens, honouring quotes.
 * @param {string} input
 * @returns {string[]}
 */
export function splitTokens(input) {
  /** @type {string[]} */
  const tokens = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  for (const match of input.matchAll(pattern)) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens;
}
