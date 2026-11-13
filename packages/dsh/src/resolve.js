/**
 * resolve.js — where the Python side actually lives.
 *
 * Ported from `packages/pi/extensions/umem/resolve.ts`; the precedence must stay
 * identical to `resolve_memory_tool_path()` in `scripts/hooks/memory_hook_common.py`,
 * otherwise the bundle reads one memory repo while the hooks write another.
 *
 * The only DSH-specific change is the "this checkout" fallback: this file lives
 * at `packages/dsh/src/`, so the skill root is three directories up instead of
 * the Pi extension's four.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** `packages/dsh/src/resolve.js` → the checkout root that holds `scripts/`. */
const SKILL_ROOT = resolve(here, "..", "..", "..");

/** @param {string | undefined} path */
function expandHome(path) {
  return path === undefined ? undefined : path.replace(/^~(?=$|\/)/, homedir());
}

/**
 * `<skill>/scripts/memory_tool.py` relative to a candidate skill root, ranked by
 * how likely that root is the one the user actually configured.
 * @param {string | undefined} explicit
 * @returns {string[]}
 */
function memoryToolCandidates(explicit) {
  const home = homedir();
  /** @type {string[]} */
  const out = [];
  if (explicit) out.push(/** @type {string} */ (expandHome(explicit)));

  // USING_MEMORY_CONFIG points at <skill>/config.yaml, so the CLI is its
  // sibling. This is the one that keeps the bundle and the hooks in step.
  const envConfig = process.env.USING_MEMORY_CONFIG?.trim();
  if (envConfig) {
    out.push(join(dirname(/** @type {string} */ (expandHome(envConfig))), "scripts", "memory_tool.py"));
  }

  out.push(
    join(home, ".skills", "using-memory", "scripts", "memory_tool.py"),
    join(process.env.CODEX_HOME?.trim() || join(home, ".codex"), "skills", "using-memory", "scripts", "memory_tool.py"),
    join(process.env.CLAUDE_HOME?.trim() || join(home, ".claude"), "skills", "using-memory", "scripts", "memory_tool.py"),
  );

  out.push(join(SKILL_ROOT, "scripts", "memory_tool.py"));
  return out;
}

/**
 * First existing candidate; otherwise the candidate the caller most likely
 * meant, so the resulting error message names a path that would actually fix the
 * problem.
 * @param {string} [explicit]
 * @returns {string}
 */
export function resolveMemoryTool(explicit) {
  const candidates = memoryToolCandidates(explicit);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  if (explicit) return /** @type {string} */ (expandHome(explicit));
  const envConfig = process.env.USING_MEMORY_CONFIG?.trim();
  if (envConfig) {
    return join(dirname(/** @type {string} */ (expandHome(envConfig))), "scripts", "memory_tool.py");
  }
  // Last resort: this checkout. It is the copy the user can fix.
  return join(SKILL_ROOT, "scripts", "memory_tool.py");
}

/**
 * The `memory-web` console script.
 *
 * Unlike `memory_tool.py` this is not a script invoked with `python3 <path>` — it
 * is an installed entry point, and it usually lives in the `web/` venv rather
 * than on PATH. Preference: `memory_web_path`, then the venvs, then PATH.
 * @param {string} [explicit]
 * @returns {string | null}
 */
export function resolveMemoryWeb(explicit) {
  const home = homedir();
  /** @type {string[]} */
  const candidates = [];
  if (explicit) candidates.push(/** @type {string} */ (expandHome(explicit)));

  candidates.push(
    join(SKILL_ROOT, "web", ".venv", "bin", "memory-web"),
    join(home, ".skills", "using-memory", "web", ".venv", "bin", "memory-web"),
    join(home, ".local", "bin", "memory-web"),
  );

  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of pathDirs) candidates.push(join(dir, "memory-web"));

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** `python3`, unless the environment names something better. */
export function pythonExecutable() {
  return process.env.UMEM_PYTHON?.trim() || "python3";
}

/**
 * The enclosing git repository's name, or null when not in a repo.
 *
 * It must be the repository root's name, not the working directory's: a session
 * started in `dozo/src/api/` should narrow to dozo's documents, and using
 * `basename(cwd)` there would look for a project called `api` that has none.
 *
 * @param {string} [cwd]
 * @returns {string | null}
 */
export function resolveRepoName(cwd) {
  const dir = cwd ?? process.cwd();
  try {
    const out = execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (out === "") return null;
    return basename(out) || null;
  } catch {
    return null;
  }
}
