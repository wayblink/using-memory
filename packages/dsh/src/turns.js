/**
 * turns.js — the write gate and the read/write classification.
 *
 * Ported from `packages/pi/extensions/umem/turns.ts`, minus the branch walker:
 * DSH records a monotonic `turn` number per event, so the counter is turns
 * rather than a transcript scan. What survives verbatim is the part that has
 * bitten before — the latch and the read-vs-write split.
 *
 * Pure and host-free so the tricky part is testable without a runtime.
 */

/** Our own injected content carries this source kind. */
export const UMEM_SOURCE_KIND = "umem";

/** Actions that count as "the model wrote memory". */
export const WRITE_ACTIONS = new Set([
  "write-log",
  "write-memory",
  "write-preference",
  "upsert-doc",
]);

/**
 * Which tool calls count as "the model wrote memory".
 *
 * This is a tool identity, not a regex over text: the write verbs are `umem`
 * calls with a `write-*` action. Reading the action out of the call's input is
 * what distinguishes a `write-log` from a `load` — a bare tool name would treat
 * every read as a write and silently disable the gate.
 *
 * @param {string} toolName
 * @param {unknown} input
 * @returns {boolean}
 */
export function isMemoryWrite(toolName, input) {
  if (toolName !== UMEM_SOURCE_KIND) return false;
  if (typeof input !== "object" || input === null) return false;
  const action = /** @type {{ action?: unknown }} */ (input).action;
  return typeof action === "string" && WRITE_ACTIONS.has(action);
}

/**
 * @typedef {object} GateInputs
 * @property {"message" | "off"} gate `off` never fires.
 * @property {boolean} substantial Did this turn touch anything worth recording?
 * @property {number} delta Turns since the last recorded write.
 * @property {boolean} memoryWritten The model already called a umem write this turn.
 * @property {boolean} firedThisTurn The latch: has the gate already fired for this turn?
 * @property {number} threshold
 */

/**
 * @typedef {object} GateDecision
 * @property {boolean} fire
 * @property {"fired" | "disabled" | "not-substantial" | "below-threshold" | "already-written" | "already-fired-this-turn"} reason
 */

/**
 * Decide whether to inject the write gate.
 *
 * Order matters: the latch is checked last but only because every earlier
 * condition is cheaper to evaluate and strictly narrower. What must never
 * happen is `fire` with `firedThisTurn` true — keeping a turn open asks the
 * model for another step and then settles again, so an unlatched gate loops
 * until the session is killed.
 *
 * @param {GateInputs} inputs
 * @returns {GateDecision}
 */
export function shouldFireGate(inputs) {
  if (inputs.gate === "off") return { fire: false, reason: "disabled" };
  if (!inputs.substantial) return { fire: false, reason: "not-substantial" };
  if (inputs.memoryWritten) return { fire: false, reason: "already-written" };
  if (inputs.firedThisTurn) return { fire: false, reason: "already-fired-this-turn" };
  if (inputs.delta < inputs.threshold) return { fire: false, reason: "below-threshold" };
  return { fire: true, reason: "fired" };
}

/**
 * Compose the gate text: the CLI's own wording plus this turn's events.
 *
 * @param {string} instruction
 * @param {readonly string[]} events
 * @returns {string}
 */
export function renderGateReason(instruction, events) {
  if (events.length === 0) {
    return `${instruction}'s concrete operations, result, identifiers, verification, and unresolved risks.`;
  }
  /** @type {string[]} */
  const kinds = [];
  for (const event of events) {
    const kind = event.split(":")[0]?.trim() ?? event.slice(0, 20).trim();
    if (kind !== "" && !kinds.includes(kind)) kinds.push(kind);
    if (kinds.length >= 5) break;
  }
  const label = kinds.length > 0 ? kinds.join(", ") : "operation";
  return (
    `${instruction}: ${events.length} important event(s) [${label}]. ` +
    "Include affected files, result, identifiers (commit/PR/deploy), verification, and unresolved risks."
  );
}
