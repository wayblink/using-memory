/**
 * runtime.js — the only place that starts the Python process.
 *
 * Everything the bundle knows about memory comes from `scripts/memory_tool.py`;
 * there is no second copy of the memory logic here. This module owns invocation,
 * the cached host copy (`hook-context`), and the session snapshot (`load`).
 */

import { execFile } from "node:child_process";

/**
 * @typedef {object} CliResult
 * @property {number} code
 * @property {string} output stdout and stderr joined, trimmed, `(no output)` when empty
 * @property {string} stdout stdout only, untrimmed-json-safe
 */

/**
 * Run `python3 <memory_tool.py> ...argv`.
 *
 * Never rejects for a non-zero exit: the caller decides what an exit code means.
 * Cancellation rejects, so a cancelled tool call cannot leave a live child.
 *
 * @param {object} options
 * @param {string} options.python
 * @param {string} options.toolPath
 * @param {readonly string[]} options.argv
 * @param {AbortSignal | undefined} [options.signal]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<CliResult>}
 */
export function runMemoryTool({ python, toolPath, argv, signal, timeoutMs = 120_000 }) {
  return new Promise((resolve, reject) => {
    execFile(
      python,
      [toolPath, ...argv],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        ...(signal === undefined ? {} : { signal }),
      },
      (error, stdout, stderr) => {
        if (error !== null && /** @type {any} */ (error).name === "AbortError") {
          reject(error);
          return;
        }
        const code =
          error === null
            ? 0
            : typeof /** @type {any} */ (error).code === "number"
              ? /** @type {any} */ (error).code
              : 1;
        const output = [stdout, stderr].filter(Boolean).join("\n").trim() || "(no output)";
        resolve({ code, output, stdout });
      },
    );
  });
}

const FALLBACK_INSTRUCTION =
  "Before stopping, call the `umem` tool with action=write-log to record this turn";

/**
 * The host copy, asked for once per process and cached.
 *
 * The Python layer owns the wording; `host=dsh` selects it. When the call fails
 * (an old CLI without the flag, a missing store) the fallbacks below stay usable
 * instead of leaving the session with no instructions at all.
 *
 * @param {(argv: readonly string[]) => Promise<CliResult>} run
 * @returns {Promise<{ reminder: string, gateInstruction: string }>}
 */
export async function loadHookCopy(run) {
  const fallback = {
    reminder:
      "using-memory: recall saved preferences and decisions when they could change the answer, and record this turn's concrete operations with the `umem` tool (action=write-log) when they should survive the session.",
    gateInstruction: FALLBACK_INSTRUCTION,
  };
  try {
    const { code, output } = await run(["hook-context", "--host", "dsh", "--json"]);
    if (code !== 0) return fallback;
    const parsed = JSON.parse(output);
    return {
      reminder: typeof parsed.reminder === "string" ? parsed.reminder : fallback.reminder,
      gateInstruction:
        typeof parsed.gate_instruction === "string"
          ? parsed.gate_instruction
          : fallback.gateInstruction,
    };
  } catch {
    return fallback;
  }
}
