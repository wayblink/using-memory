/**
 * guidance.js — the prompt copy the `umem` tool advertises to the model.
 *
 * Ported from `packages/pi/extensions/umem/guidance.ts`. Pure and host-free so
 * it is unit-testable and config-overridable.
 *
 * Why these live here and not only in `SKILL.md`: a skill's *name and
 * description* reach the system prompt, while the body loads only when the model
 * chooses to open it. The routing rules below are the ones that decide whether a
 * write goes to the log, to MEMORY, or to SPEC — if the model has to load a
 * skill to learn them, it will have already written to the wrong file. So the
 * load-bearing rules go into the system-prompt section this bundle registers,
 * and the skill body keeps the long-form reference.
 */

export const PROMPT_SNIPPET =
  "Persisted memory: recall saved preferences/decisions/logs, and record operations that should survive this session.";

export const PROMPT_GUIDELINES = [
  "Do not load memory on every turn. Decide first whether persisted context could change this answer — prior preferences, a decision already made, previous work on the same project — and call `load` only when it could. A greeting, a one-off command, or a task with enough local context skips it.",
  "When memory is needed, `load` first (it returns the rules, a memory index, and the recent log window), then `search` for anything older or not covered. Documents are NOT in your context by default — when a task involves design rationale, runbooks or prior write-ups, `search` for them; a document worth consulting often is named in SPEC.md. Do not guess at a past decision or a document you could look up.",
  "Route every write by kind, not by convenience: a rule the agent must obey goes to `write-preference`, with `scope: global` for `SPEC.md` (applies to every project) or `scope: <repo>` for `spec/<repo>.md` (that repository only) — never put a repo-specific rule in the global file, it makes every other project pay for it on every turn; a stable fact, confirmed decision, or long-lived lesson goes to `write-memory`; an operation, build, deploy, commit, test, debug trace, or fix goes to `write-log`. Open questions and unverified assumptions go nowhere — they belong in the conversation, not in durable memory.",
  "`write-log` bodies must be structured Markdown with `## <one-line title>`, then `Context`, `Operations`, `Result`/`Verification`, and `Decisions`/`Open` sections — 800–3000 chars for level=detail, 300–800 for level=summary. A one-sentence entry is almost always missing Context or Result and will be useless in three days.",
  "Inside a log body, use absolute paths and concrete identifiers — commands, parameters, commit SHAs, branch names, versions, row counts, exit codes. Record failures and skipped steps explicitly; an entry that hides a failure is worse than no entry, because the next session trusts it.",
  "`files` takes one path per entry. Never join several paths into one comma-separated string — the field is an index, so a joined value becomes one bogus path.",
  "Never write a per-tool-call transcript, raw command output that a summary would convey, or unverified claims. The log is a continuity ledger, not a mirror of the conversation.",
  "`maintain` is the maintenance door: plain `maintain` repairs stale file references and the docs index, `--distill` lists candidate buckets of repeated log entries, and `--promote <topic>` renders the prompt for turning one bucket into a doc. Both are read-only until `upsert-doc` writes.",
];

/**
 * @param {{ promptSnippet?: string, promptGuidelines?: readonly string[] }} [overrides]
 * @returns {{ promptSnippet: string, promptGuidelines: readonly string[] }}
 */
export function resolveGuidance(overrides) {
  return {
    promptSnippet: overrides?.promptSnippet ?? PROMPT_SNIPPET,
    promptGuidelines: overrides?.promptGuidelines ?? PROMPT_GUIDELINES,
  };
}

/**
 * The section text registered with `ctx.systemPrompt.section()`.
 *
 * `systemPrompt.section()` carries one flat string, so the snippet and the
 * numbered-routing bullets are joined here instead of relying on the host to
 * render a structure it does not have.
 *
 * @param {{ promptSnippet: string, promptGuidelines: readonly string[] }} guidance
 * @returns {string}
 */
export function renderGuidance(guidance) {
  const bullets = guidance.promptGuidelines.map((line) => `- ${line}`).join("\n");
  return `${guidance.promptSnippet}\n\n${bullets}`;
}
