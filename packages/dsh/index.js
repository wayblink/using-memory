/**
 * umem — DeepSeek Harness bundle for using-memory.
 *
 * This is the DSH counterpart of `packages/pi`: it registers the `umem` tool, the
 * `/umem` command, and the three hook moments DSH's event model can carry —
 * the start-of-session snapshot, the write gate at turn end, and a re-injection
 * after compaction.
 *
 * Like the Pi extension it is deliberately thin: every read and write goes
 * through `scripts/memory_tool.py`, the same CLI the skill, the Codex/Claude
 * hooks and the web app use. There is no second copy of the memory logic here —
 * only argument plumbing, the DSH-specific glue, and the guidance text the model
 * needs before it decides to load the skill.
 *
 * Differences from the Pi port, both forced by the host:
 *  - the gate keeps a turn open with `agent.steer()` instead of returning
 *    `{ continue: true }` from a settle hook;
 *  - per-turn state is a map keyed by session id, because one DSH process runs
 *    many sessions while Pi's hook state was a process global.
 */

import { createReadStream, existsSync, statSync } from "node:fs";
import { Readable } from "node:stream";

import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { defineTool } from "@deepseek-ai/dsh-tools";

import { ACTIONS, LOG_TAGS, MEMORY_TAGS, buildArgs, splitTokens } from "./src/args.js";
import { loadDshConfig, resolveConfigPath } from "./src/config.js";
import { renderGuidance, resolveGuidance } from "./src/guidance.js";
import { pythonExecutable, resolveMemoryTool, resolveRepoName } from "./src/resolve.js";
import { loadHookCopy, runMemoryTool } from "./src/runtime.js";
import { renderSnapshot } from "./src/snapshot.js";
import { buildSummary } from "./src/summary.js";
import { isMemoryWrite, renderGateReason, shouldFireGate } from "./src/turns.js";

export const name = "umem";

/** Services that must exist before this bundle can register anything. */
export const inject = ["tools", "agents"];

const TOOL_NAME = "umem";
const SECTION_NAME = "tool:umem";
const SECTION_ORDER = 150;
const SNAPSHOT_TIMEOUT_MS = 15_000;
const STATUS_TIMEOUT_MS = 10_000;
const DOC_TIMEOUT_MS = 15_000;
/**
 * Longest text body the panel receives inline. Markdown documents in this store
 * run to ~65 KB, so the old 12 KB cut every long design note mid-table; HTML is
 * not sent inline at all — the browser loads it from `/api/umem/doc/raw`.
 */
const DOC_TEXT_LIMIT = 200_000;
const DOC_CACHE_TTL_MS = 60_000;

/** A spec scope names a repo spec file: spec/<scope>.md. */
const SPEC_SCOPE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Document formats the panel can preview, keyed by file extension. */
const DOC_FORMATS = new Map([
  ["md", "markdown"],
  ["markdown", "markdown"],
  ["html", "html"],
  ["htm", "html"],
  ["txt", "text"],
]);

/** @param {string} name @returns {"markdown" | "html" | "text"} */
function docFormatOf(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name));
  return match === null ? "text" : (DOC_FORMATS.get(match[1].toLowerCase()) ?? "text");
}

/**
 * Reject a document name before it reaches a process or the filesystem. The CLI
 * validates too; this keeps a malformed request from spawning anything.
 * @param {string} name
 */
function validDocName(name) {
  return name !== "" && !name.startsWith("/") && !name.includes("..") && !name.includes("\\");
}

/** A caller mistake the document routes can answer with their own status. */
class DocRequestError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   */
  constructor(message, status) {
    super(message);
    this.name = "DocRequestError";
    this.status = status;
  }
}

/**
 * Cap on the model-facing tool result. A bare `load` can return hundreds of
 * kilobytes of JSON, and unlike Pi there is no TUI truncating the rendering —
 * this text goes into the context verbatim. The cap is generous enough that a
 * normal snapshot passes untouched, and the marker names the ways to narrow.
 */
const MAX_TOOL_OUTPUT_CHARS = 64_000;

/** @param {string} text */
function boundOutput(text) {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  const cut = text.lastIndexOf("\n", MAX_TOOL_OUTPUT_CHARS);
  const end = cut > 0 ? cut : MAX_TOOL_OUTPUT_CHARS;
  return `${text.slice(0, end)}\n… (output truncated at ${MAX_TOOL_OUTPUT_CHARS} chars — narrow it with logDays/logQuery/doc filters or use search)`;
}

const TOOL_DESCRIPTION = [
  "Persisted memory for this machine: user preferences, durable facts and decisions, an operation",
  "log, and indexed docs. Use `load` before answering anything that turns on prior context, and",
  "`write-log`/`write-memory`/`write-preference` to record what should survive the session.",
  "Do not load memory every turn; route each write by kind (see the guidelines).",
  "Log bodies are structured Markdown (## title, Context, Operations, Result, Decisions).",
].join(" ");

const HELP = [
  "umem — persisted memory for this session and the next",
  "/umem                      status (lifetime dashboard)",
  "/umem load [--log-days N]  read the snapshot",
  "/umem search <query>       full-text search over logs, docs, MEMORY",
  "/umem write-preference --scope S --text ...  append a rule",
  "/umem update-preference --line N --text ...  edit one rule",
  "/umem remove-preference --line N             delete one rule",
  "/umem write-log --tag T --text ...",
  "/umem stats | status | maintain [--distill]",
  "/umem setup                prints how to run the interactive setup",
  "/umem help                 this text",
].join("\n");

/** @param {Date} now */
function today(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The session's working directory, which is what memory scoping needs. */
function sessionCwd(agent) {
  const cwd = agent?.session?.header?.cwd;
  return typeof cwd === "string" && cwd !== "" ? cwd : process.cwd();
}

/**
 * @typedef {object} SessionState
 * @property {number} turns latest recorded turn number
 * @property {number} lastSaveTurn turn of the last recorded memory write
 * @property {number} firedAtTurn latch: turn the gate last fired in
 * @property {number} injectedAtTurn turn the snapshot was last injected in
 * @property {number} writeAtTurn turn of the last `umem` write call
 * @property {string[]} events substantial operations observed this turn
 */

export function apply(ctx, rowConfig = {}) {
  const config = loadDshConfig(rowConfig);
  const guidance = resolveGuidance(rowConfig.guidance);
  const toolPath = resolveMemoryTool(config.memoryToolPath);
  const configPath = resolveConfigPath();
  const python = pythonExecutable();

  /** @type {Map<string, SessionState>} */
  const states = new Map();
  ctx.effect(() => () => states.clear());

  /** @param {string} sessionId */
  const stateOf = (sessionId) => {
    let state = states.get(sessionId);
    if (state === undefined) {
      state = {
        turns: 0,
        lastSaveTurn: 0,
        firedAtTurn: Number.NaN,
        injectedAtTurn: Number.NaN,
        writeAtTurn: Number.NaN,
        events: [],
      };
      states.set(sessionId, state);
    }
    return state;
  };

  /** @param {string} message */
  const userMessage = (message) =>
    createUserMessage({ content: [{ type: "text", text: message }], source: { kind: "umem" } });

  /** Run the CLI with the resolved python and tool path. */
  const run = (argv, signal, timeoutMs) =>
    runMemoryTool({ python, toolPath, argv, signal, timeoutMs });

  /* ------------------------------- system prompt ------------------------------ */

  const systemPrompt = ctx.get("systemPrompt");
  if (systemPrompt !== undefined) {
    ctx.effect(() =>
      systemPrompt.section({
        name: SECTION_NAME,
        order: SECTION_ORDER,
        text: renderGuidance(guidance),
      }),
    );
  }

  /* ----------------------------------- tool ---------------------------------- */

  const tool = defineTool({
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: {
      action: {
        type: "string",
        enum: [...ACTIONS],
        required: true,
        description:
          "load reads the snapshot; search queries logs/docs/MEMORY; write-log, write-memory, write-preference (append a rule), update-preference and remove-preference (edit one rule by line) and upsert-doc record; maintain/stats/status inspect.",
      },
      query: { type: "string", description: "search: the query string" },
      text: {
        type: "string",
        description:
          "The entry body. For write-log this must be structured Markdown: '## <title>', then Context, Operations, Result/Verification, Decisions/Open. 800–3000 chars for level=detail, 300–800 for summary.",
      },
      tag: {
        type: "string",
        description: `write-log tag — one of: ${LOG_TAGS.join(", ")}. write-memory accepts only: ${MEMORY_TAGS.join(", ")}.`,
      },
      level: {
        type: "string",
        enum: ["detail", "summary"],
        description:
          "detail for a full operation record, summary for key results and milestones (default: detail)",
      },
      date: { type: "string", description: "YYYY-MM-DD; defaults to today" },
      files: {
        type: "array",
        items: { type: "string" },
        description:
          "Related file paths, one entry per file. Absolute paths preferred. Never join several paths into one string.",
      },
      project: { type: "string", description: "Project axis slug, e.g. using-memory" },
      scope: {
        type: "string",
        description:
          "write/update/remove-preference: 'global' (default) writes SPEC.md and applies to every project; a repo name writes spec/<repo>.md and applies only inside that repository; 'auto' derives the current git repo.",
      },
      line: {
        type: "integer",
        description:
          "update-preference/remove-preference: 1-based line number of the rule bullet. `load --json`'s preference sources carry the file lines; the panel passes the line it rendered.",
      },
      expect: {
        type: "string",
        description:
          "update-preference/remove-preference: the rule text last seen. The write is refused when that line no longer holds it, so a stale reference cannot edit the wrong rule.",
      },
      topic: { type: "string", description: "Topic axis slug, e.g. hooks" },
      confidence: { type: "integer", description: "Optional 1-10 confidence" },
      source: { type: "string", description: "Origin of the entry, e.g. user, auto, observed" },
      logDays: { type: "integer", description: "load: how many days of log to read back" },
      logFrom: { type: "string", description: "load: log start date, YYYY-MM-DD" },
      logTo: { type: "string", description: "load: log end date, YYYY-MM-DD" },
      logQuery: { type: "string", description: "load: filter log entries by text" },
      doc: { type: "string", description: "Doc slug for load/upsert-doc" },
      docType: {
        type: "string",
        description:
          "wiki | lesson | troubleshooting | decision-record | runbook | SOP | project (default wiki)",
      },
      docTags: {
        type: "array",
        items: { type: "string" },
        description: "Doc tags, one entry per tag",
      },
      docQuery: { type: "string", description: "load: filter docs by query" },
      docTitle: { type: "string", description: "upsert-doc: title (defaults to first H1)" },
      summary: { type: "string", description: "upsert-doc: one-line summary" },
      distill: { type: "boolean", description: "maintain: list candidate buckets for distillation" },
      promote: { type: "string", description: "maintain: render the promote prompt for TOPIC[/FAMILY]" },
      dest: { type: "string", description: "export: destination file" },
    },
    output: {
      schema: { type: "string" },
      render: (_args, value) => [{ type: "text", text: value }],
    },
    timeoutMs: 120_000,
    async execute(args, exec) {
      const params = /** @type {import("./src/args.js").UmemParams} */ (args);
      const { code, output } = await run(buildArgs(params, { config: configPath, date: today() }), exec.signal);
      if (code === 0 && isMemoryWrite(TOOL_NAME, params) && exec.agent !== undefined) {
        const state = stateOf(exec.agent.session.id);
        state.writeAtTurn = state.turns;
        state.lastSaveTurn = state.turns;
      }
      if (code !== 0) throw new Error(output);
      return boundOutput(output);
    },
  });

  ctx.tools.register(tool);

  /* --------------------------------- command --------------------------------- */

  const commands = ctx.get("commands");
  if (commands !== undefined) {
    ctx.effect(() =>
      commands.register({
        name: "umem",
        description:
          "using-memory — status (no args) | load | search | write-log | write-memory | write-preference | upsert-doc | maintain | stats | setup | help",
        input: { hint: "[status|load|search|write-log|...]" },
        handler: async ({ agent, rawInput, signal }) => {
          const tokens = splitTokens((rawInput ?? "").trim());
          const verb = tokens[0]?.toLowerCase();
          if (verb === "help") return { kind: "success", text: HELP };
          if (verb === "setup") {
            return {
              kind: "success",
              text: [
                "umem setup is interactive and needs a terminal. Run it in your shell:",
                `  python3 ${toolPath} setup`,
                "It will ask for the memory path, an optional git remote, the namespace and a machine id.",
              ].join("\n"),
            };
          }
          const argv = tokens.length > 0 ? tokens : ["status"];
          try {
            // The command surface shows the CLI's human text, exactly like Pi's
            // `/umem`: `--json` is a tool-call concern, not a human one.
            const { code, output } = await run(argv, signal);
            return { kind: code === 0 ? "success" : "error", text: output };
          } catch (error) {
            return { kind: "error", text: error instanceof Error ? error.message : String(error) };
          }
        },
      }),
    );
  }

  /* ---------------------------------- hooks ---------------------------------- */

  const ready = existsSync(toolPath);
  if (!ready) {
    ctx.logger?.warn?.(
      `[umem] memory_tool.py not found at ${toolPath}; hooks stay off. Install with scripts/install.sh (or set dsh.memory_tool_path in config.yaml).`,
    );
  }

  /** @type {{ reminder: string, gateInstruction: string }} */
  let hookCopy = {
    reminder:
      "using-memory: recall saved preferences and decisions when they could change the answer, and record this turn's concrete operations with the `umem` tool (action=write-log) when they should survive the session.",
    gateInstruction: "Before stopping, call the `umem` tool with action=write-log to record this turn",
  };
  const copyReady = ready
    ? loadHookCopy((argv) => run(argv, undefined)).then((copy) => {
        hookCopy = copy;
        return copy;
      })
    : Promise.resolve(hookCopy);

  /**
   * Build the text injected at the start of a session (and after compaction).
   * A failed `load` degrades to the reminder alone: a session with a broken
   * store should still be told the protocol exists.
   */
  async function composeInjection(agent) {
    const cwd = sessionCwd(agent);
    const repo = resolveRepoName(cwd);
    let snapshot = null;
    if (config.injectPreferences) {
      try {
        const argv = [
          "load",
          "--json",
          ...(config.briefSnapshot ? ["--brief"] : []),
          "--cwd",
          cwd,
          ...(repo === null ? [] : ["--project", repo]),
        ];
        const { code, stdout } = await run(argv, undefined, SNAPSHOT_TIMEOUT_MS);
        if (code === 0) snapshot = renderSnapshot(stdout, repo);
      } catch {
        snapshot = null;
      }
    }
    const { reminder } = hookCopy;
    return snapshot === null ? reminder : `${reminder}\n\n---\n\n${snapshot}`;
  }

  ctx.on("agent/created", async ({ agent, source }) => {
    const state = stateOf(agent.session.id);
    // The counter starts at zero for a resumed session too: the delta only has
    // to measure work done in *this* run, and starting from the historical count
    // would fire the gate on the first settle of a long resumed session.
    state.lastSaveTurn = state.turns;
    if (!ready || source === "resume") return;
    await copyReady;
    try {
      const text = await composeInjection(agent);
      if (text !== "") {
        agent.inject(userMessage(text));
        state.injectedAtTurn = state.turns;
      }
    } catch (error) {
      ctx.logger?.warn?.(`[umem] snapshot injection failed: ${String(error)}`);
    }
  });

  ctx.on("agent/turn-stopping", ({ agent, turn }) => {
    const state = stateOf(agent.session.id);
    state.turns = Math.max(state.turns, turn);
    const decision = shouldFireGate({
      gate: config.gate,
      substantial: state.events.length > 0,
      delta: state.turns - state.lastSaveTurn,
      memoryWritten: state.writeAtTurn === state.turns,
      firedThisTurn: state.firedAtTurn === state.turns,
      threshold: config.detailTurnInterval,
    });
    // The sentence is composed before the evidence is reset: the CLI's own
    // wording plus this turn's events is the whole point of the message.
    const reason =
      decision.fire
        ? renderGateReason(hookCopy.gateInstruction, state.events)
        : "";
    // Reset the per-turn evidence even when the gate does not fire.
    state.events = [];
    if (!decision.fire) {
      if (state.writeAtTurn === state.turns) state.lastSaveTurn = state.turns;
      return;
    }
    // The latch is written before the injection: keeping the turn open asks for
    // another step, and an unlatched gate would loop until the session died.
    state.firedAtTurn = state.turns;
    agent.steer(userMessage(reason));
  });

  ctx.on("tools/result", (exec, result) => {
    const agent = exec.agent;
    if (agent === undefined) return;
    const state = stateOf(agent.session.id);
    const failed = result?.isError === true;
    const label = `${exec.name}${failed ? " (failed)" : ""}`;
    if (!state.events.includes(label)) state.events.push(label);
    if (state.events.length > 20) state.events = state.events.slice(-20);
  });

  ctx.on("session/event", (session, event) => {
    const type = event?.type;
    if (type === "turn/start") {
      const state = stateOf(session.id);
      const turn = event.data?.turn;
      if (typeof turn === "number") state.turns = Math.max(state.turns, turn);
      return;
    }
    if (type !== "compaction/end") return;
    if (event.data?.error !== undefined) return;
    if (!ready) return;
    const agent = ctx.agents.get(session.id);
    if (agent === undefined) return;
    const state = stateOf(session.id);
    // At most one re-injection per turn: `compaction/end` can land right after
    // the start-of-session injection, and the same text twice is pure cost.
    if (state.injectedAtTurn === state.turns) return;
    void composeInjection(agent)
      .then((text) => {
        if (text === "") return;
        agent.inject(userMessage(text));
        state.injectedAtTurn = state.turns;
      })
      .catch((error) => {
        ctx.logger?.warn?.(`[umem] post-compaction injection failed: ${String(error)}`);
      });
  });

  /* ------------------------------ web panel data ----------------------------- */

  // The browser half (client.js) renders a memory panel; the browser cannot read
  // the store, so two exact routes answer it from the same CLI the tool uses:
  // `/summary` (rules, document catalogue, MEMORY index) and `/doc` (one
  // document's body, fetched when its row is opened).
  // The reduction lives in src/summary.js: exact totals first, then bounded
  // previews, so a count can never become an artefact of the preview limit.
  // `ctx.get` is empty during apply; the routes register when the service is
  // actually available, and stay dormant in a profile without a webserver.
  ctx.inject(["webServer"], (scope) => {
    const webServer = scope.webServer;
    /**
     * The last good payload. One refresh costs two Python processes and the
     * panel polls, so the answer is shared for ten seconds — and concurrent
     * clients share one in-flight pair rather than each spawning their own.
     * @type {{ at: number, value: unknown }}
     */
    const cache = { at: 0, value: null };
    /** @type {Promise<unknown> | null} */
    let inflight = null;

    const readSummary = () => {
      if (cache.value !== null && Date.now() - cache.at < 10_000) return Promise.resolve(cache.value);
      if (inflight !== null) return inflight;
      inflight = (async () => {
        const [status, snapshot] = await Promise.all([
          run(["status", "--json"], undefined, STATUS_TIMEOUT_MS),
          run(["load", "--json", "--brief", "--log-days", "2"], undefined, SNAPSHOT_TIMEOUT_MS),
        ]);
        const value = buildSummary({ status, snapshot, at: new Date().toISOString() });
        cache.at = Date.now();
        cache.value = value;
        return value;
      })().finally(() => {
        inflight = null;
      });
      return inflight;
    };

    const SPEC_WRITE_TIMEOUT_MS = 30_000;

    /** Read a request body, bounded: an edit is a few KB, not a file upload. */
    const readRequestBody = (request) =>
      new Promise((resolve, reject) => {
        /** @type {Buffer[]} */
        const chunks = [];
        let length = 0;
        request.on("data", (chunk) => {
          length += chunk.length;
          if (length > 64 * 1024) {
            reject(new Error("request body too large"));
            request.destroy();
            return;
          }
          chunks.push(chunk);
        });
        request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        request.on("error", reject);
      });

    /**
     * One document: its metadata plus the absolute file the CLI resolved. The
     * file stays here (the JSON payload gets `path`, not the filesystem path) and
     * is what `/doc/raw` streams.
     * @type {Map<string, { at: number, file: string, value: unknown }>}
     */
    const docs = new Map();

    const readDoc = async (name) => {
      const hit = docs.get(name);
      if (hit !== undefined && Date.now() - hit.at < DOC_CACHE_TTL_MS) return hit;
      const { code, stdout, output } = await run(
        ["load", "--json", "--brief", "--doc", name],
        undefined,
        DOC_TIMEOUT_MS,
      );
      if (code !== 0) throw new Error(output.slice(0, 240));
      /** @type {any} */
      let parsed = null;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        throw new Error("umem load --doc did not return JSON");
      }
      const hits = Array.isArray(parsed?.doc_hits) ? parsed.doc_hits : [];
      const entry = hits.find((item) => item?.metadata?.path === name) ?? hits[0];
      if (entry === undefined) throw new Error(`no document named ${name}`);
      const metadata = entry.metadata ?? {};
      const file = typeof entry.path === "string" ? entry.path : "";
      const format = docFormatOf(file === "" ? name : file);
      const content = String(entry.content ?? "");
      let bytes = content.length;
      if (file !== "") {
        try {
          const stat = statSync(file);
          if (stat.isFile()) bytes = stat.size;
        } catch {
          // Keep the character count; the file is unreadable and the raw route
          // will report it.
        }
      }
      const hitEntry = {
        at: Date.now(),
        file,
        value: {
          path: String(metadata.path ?? name),
          title: String(metadata.title ?? ""),
          type: String(metadata.type ?? ""),
          modified: String(metadata.modified ?? "").slice(0, 10),
          projects: Array.isArray(metadata.projects) ? metadata.projects.map(String) : [],
          tags: Array.isArray(metadata.tags) ? metadata.tags.map(String) : [],
          summary: String(metadata.summary ?? ""),
          format,
          bytes,
          // An HTML preview is rendered from the raw route, so shipping it here
          // would be a multi-megabyte JSON answer nobody reads.
          content: format === "html" ? "" : content.slice(0, DOC_TEXT_LIMIT),
          truncated: format !== "html" && content.length > DOC_TEXT_LIMIT,
        },
      };
      docs.set(name, hitEntry);
      // A panel session opens a handful of documents; keeping the map at a
      // page of them bounds memory without an eviction policy to reason about.
      if (docs.size > 24) {
        const oldest = docs.keys().next().value;
        if (oldest !== undefined) docs.delete(oldest);
      }
      return hitEntry;
    };

    /** @param {unknown} value @param {number} [status] */
    const jsonResponse = (value, status = 200) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });

    const failure = (error, status = 500) =>
      jsonResponse({ error: error instanceof Error ? error.message : String(error) }, status);

    const readDocName = (request) => {
      const name = new URL(request.url).searchParams.get("path") ?? "";
      if (!validDocName(name)) throw new DocRequestError("invalid document path", 400);
      return name;
    };

    ctx.effect(() =>
      webServer.register({
        kind: "exact",
        path: "/api/umem/summary",
        resource: async () => {
          try {
            return jsonResponse(await readSummary());
          } catch (error) {
            return failure(error);
          }
        },
      }),
    );

    ctx.effect(() =>
      webServer.register({
        kind: "exact",
        path: "/api/umem/doc",
        resource: async (request) => {
          try {
            return jsonResponse((await readDoc(readDocName(request))).value);
          } catch (error) {
            if (error instanceof DocRequestError) return failure(error.message, error.status);
            const message = error instanceof Error ? error.message : String(error);
            // A name that matches nothing in the index is the caller's mistake,
            // not a broken store.
            return failure(message, message.startsWith("no document named") ? 404 : 500);
          }
        },
      }),
    );

    /**
     * Edit one rule (or append one) from the panel. A browser can only reach
     * this with a JSON content type and a custom header, both of which force a
     * CORS preflight this server never answers; the Origin check covers
     * same-origin hosts.
     */
    ctx.effect(() =>
      webServer.register({
        kind: "exact",
        path: "/api/umem/spec",
        handler: async (request, response) => {
          /** @param {number} status @param {unknown} value */
          const send = (status, value) => {
            response.writeHead(status, {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
            });
            response.end(JSON.stringify(value));
          };
          try {
            if (request.method !== "POST") {
              response.writeHead(405, { allow: "POST" });
              response.end();
              return;
            }
            const origin = typeof request.headers.origin === "string" ? request.headers.origin : "";
            if (origin !== "") {
              let host = "";
              try {
                host = new URL(origin).host;
              } catch {
                host = "";
              }
              if (host !== request.headers.host) {
                send(403, { error: "cross-origin write refused" });
                return;
              }
            }
            const type = String(request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
            if (type !== "application/json") {
              send(415, { error: "expected application/json" });
              return;
            }
            if (request.headers["x-umem-write"] !== "1") {
              send(403, { error: "missing x-umem-write header" });
              return;
            }

            const body = await readRequestBody(request);
            /** @type {any} */
            let payload = null;
            try {
              payload = JSON.parse(body);
            } catch {
              payload = null;
            }
            if (typeof payload !== "object" || payload === null) {
              send(400, { error: "expected a JSON object" });
              return;
            }
            const action = typeof payload.action === "string" ? payload.action : "";
            const scope = typeof payload.scope === "string" && payload.scope !== "" ? payload.scope : "global";
            if (scope !== "global" && !SPEC_SCOPE_RE.test(scope)) {
              send(400, { error: `invalid scope: ${scope}` });
              return;
            }
            const text = typeof payload.text === "string" ? payload.text : "";
            const expect = typeof payload.expect === "string" ? payload.expect : "";
            const date = typeof payload.date === "string" && payload.date !== "" ? payload.date : "";
            const line = Number(payload.line);

            /** @type {string[] | null} */
            let argv = null;
            if (action === "append") {
              if (text.trim() === "") {
                send(400, { error: "text must not be empty" });
                return;
              }
              argv = ["write-preference", "--config", configPath, "--scope", scope, "--text", text];
              if (date !== "") argv.push("--date", date);
            } else if (action === "update") {
              if (!Number.isInteger(line) || line < 1) {
                send(400, { error: "line must be a positive integer" });
                return;
              }
              if (text.trim() === "") {
                send(400, { error: "text must not be empty" });
                return;
              }
              argv = ["update-preference", "--config", configPath, "--scope", scope, "--line", String(line), "--text", text];
              if (expect !== "") argv.push("--expect", expect);
              if (date !== "") argv.push("--date", date);
            } else if (action === "remove") {
              if (!Number.isInteger(line) || line < 1) {
                send(400, { error: "line must be a positive integer" });
                return;
              }
              argv = ["remove-preference", "--config", configPath, "--scope", scope, "--line", String(line)];
              if (expect !== "") argv.push("--expect", expect);
            } else {
              send(400, { error: `unknown action: ${action}` });
              return;
            }

            const { code, output, stdout } = await run(argv, undefined, SPEC_WRITE_TIMEOUT_MS);
            if (code !== 0) {
              send(400, { error: output.slice(0, 400) });
              return;
            }
            // The next panel read must see the edit, not the ten-second cache.
            cache.at = 0;
            cache.value = null;
            /** @type {unknown} */
            let result = null;
            try {
              result = JSON.parse(stdout);
            } catch {
              result = null;
            }
            send(200, result === null || typeof result !== "object" ? { changed: true } : result);
          } catch (error) {
            send(500, { error: error instanceof Error ? error.message : String(error) });
          }
        },
      }),
    );

    // The raw body for the HTML preview. The panel renders it in a sandboxed
    // iframe; `sandbox` in the CSP keeps scripts and forms off even when the URL
    // is opened on its own, and the header stays off the app's origin.
    ctx.effect(() =>
      webServer.register({
        kind: "exact",
        path: "/api/umem/doc/raw",
        resource: async (request) => {
          try {
            const hit = await readDoc(readDocName(request));
            if (hit.file === "") throw new DocRequestError("document has no file", 404);
            const format = docFormatOf(hit.file);
            return new Response(Readable.toWeb(createReadStream(hit.file)), {
              headers: {
                "content-type":
                  format === "html" ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
                "content-security-policy":
                  "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: https: http:; font-src data: https: http:; media-src data: https: http:",
                "x-content-type-options": "nosniff",
                "cache-control": "no-store",
              },
            });
          } catch (error) {
            if (error instanceof DocRequestError) return failure(error.message, error.status);
            const message = error instanceof Error ? error.message : String(error);
            return failure(message, message.startsWith("no document named") ? 404 : 500);
          }
        },
      }),
    );
  });
}
