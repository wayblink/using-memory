/**
 * snapshot.js — turn `load --json --brief` into the text injected into context,
 * and expose the MEMORY index as structured rows for the web panel.
 *
 * Ported from `packages/pi/extensions/umem/snapshot.ts`; the rendering rules are
 * shared by both hosts on purpose, because a rule shown partially or a title
 * truncated differently reads as a different rule. Pure: no I/O, no imports.
 */

/**
 * Collapse duplicate rules; the same rule twice is noise, not emphasis.
 * @param {string[]} lines
 * @returns {string[]}
 */
export function dedupeLines(lines) {
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const line of lines) {
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out;
}

/**
 * Strip list markers and the leading date, as the Python renderer does.
 * @param {string} raw
 * @returns {string}
 */
export function cleanRuleLine(raw) {
  return raw
    .replace(/^[-*+]\s*/, "")
    .replace(/^\d+\.\s*/, "")
    .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Return only the actual rule entries from a SPEC document.
 *
 * Content before the first list item is the file's heading and preamble, which
 * explain the format rather than constrain the agent. From there, plain lines
 * continue the preceding rule (multi-paragraph rules use `Why:` / `How to
 * apply:` blocks) and are joined onto it rather than dropped.
 *
 * @param {string} doc
 * @returns {string[]}
 */
export function ruleLines(doc) {
  /** @type {string[]} */
  const out = [];
  let started = false;
  for (const raw of doc.split("\n")) {
    const stripped = raw.trim();
    if (stripped === "") continue;
    const isBullet = /^([-*+]|\d+\.)\s/.test(stripped);
    if (!isBullet) {
      if (!started) continue;
      if (stripped.startsWith("#")) continue;
      const line = cleanRuleLine(stripped);
      if (line !== "" && out.length > 0) out[out.length - 1] = `${out[out.length - 1]} ${line}`;
      continue;
    }
    started = true;
    const line = cleanRuleLine(stripped);
    if (line !== "") out.push(line);
  }
  return out;
}

const MEMORY_ENTRY_RE = /^- \[([A-Za-z0-9_-]+)(?:\|(\d{4}-\d{2}-\d{2}))?(?:\|([^\]]*))?\]\s+(.*)$/;

/**
 * First clause of an entry, enough to recognise it later.
 * @param {string} body
 * @param {number} [limit]
 * @returns {string}
 */
function shortTitle(body, limit = 110) {
  const text = body.replace(/^#+\s*/, "").replace(/\*\*|`/g, "").trim();
  if (text.length <= limit) return text;
  for (const sep of ["。", "；", ". ", "; "]) {
    const idx = text.indexOf(sep);
    if (idx > 0 && idx <= limit) return text.slice(0, idx);
  }
  return `${text.slice(0, limit).trimEnd()}…`;
}

/**
 * Parse MEMORY into structured rows, newest first, de-duplicated.
 *
 * The full body is kept: the injected snapshot shortens it to a title, but the
 * panel lets a row expand, so it needs the text the title was derived from.
 *
 * @param {readonly string[]} docs
 * @returns {{ tag: string, date: string, projects: string[], text: string }[]}
 */
export function memoryEntries(docs) {
  /** @type {{ tag: string, date: string, projects: string[], text: string }[]} */
  const rows = [];
  const seen = new Set();
  for (const doc of docs) {
    if (typeof doc !== "string") continue;
    for (const raw of doc.split("\n")) {
      const m = MEMORY_ENTRY_RE.exec(raw.trim());
      if (m === null) continue;
      const text = (m[4] ?? "").replace(/\s+/g, " ").trim();
      if (text === "") continue;
      const projects = (m[3] ?? "")
        .split(",")
        .map((p) => p.trim().toLowerCase())
        .filter((p) => p !== "");
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ tag: m[1] ?? "", date: m[2] ?? "", projects, text });
    }
  }
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return rows;
}

/**
 * Index MEMORY as `[tag date] title` rows, newest first, de-duplicated.
 *
 * MEMORY is knowledge, not rules: it is retrieved on demand, so the model needs
 * to know *that* a fact exists rather than to carry every body in context.
 *
 * @param {readonly string[]} docs
 * @param {string | null} [project]
 * @returns {string[]}
 */
export function memoryIndex(docs, project = null) {
  const wanted = (project ?? "").toLowerCase();
  return memoryEntries(docs)
    // Whitelist: only entries that name this repository. An untagged entry is
    // one nobody scoped, and showing those everywhere is how most of the
    // visible index ended up describing other projects.
    .filter((row) => wanted === "" || row.projects.includes(wanted))
    .map((row) => `[${row.tag}${row.date === "" ? "" : ` ${row.date}`}] ${shortTitle(row.text)}`);
}

/**
 * Narrow the document catalogue to the current repository.
 *
 * Documents are knowledge, retrieved on demand, so titles are what the context
 * needs. Two kinds survive: entries tagged with the current repo, and entries
 * tagged with no project at all (cross-cutting guides). With no repo resolved
 * the whole catalogue is shown — the Python side does the same.
 *
 * @param {readonly { path?: string, title?: string, type?: string, modified?: string, projects?: string[] }[]} entries
 * @param {string | null} repo
 * @returns {string[]}
 */
export function docsIndex(entries, repo) {
  const wanted = (repo ?? "").toLowerCase();
  const chosen = entries.filter((e) => {
    const projects = (e.projects ?? []).map((p) => p.toLowerCase());
    if (wanted === "" || projects.length === 0) return true;
    return projects.includes(wanted);
  });
  chosen.sort((a, b) => ((a.modified ?? "") < (b.modified ?? "") ? 1 : -1));
  return chosen.map((e) => {
    const kind = e.type === "" || e.type === undefined ? "doc" : e.type;
    const path = e.path === "" || e.path === undefined ? "?" : e.path;
    return `[${kind}] ${e.title === "" || e.title === undefined ? path : e.title} (${path})`;
  });
}

/**
 * Render the injected snapshot, or null when there is nothing worth injecting.
 * @param {string} raw JSON printed by `memory_tool.py load --json`
 * @param {string | null} [repo]
 * @returns {string | null}
 */
export function renderSnapshot(raw, repo = null) {
  /** @type {any} */
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const data = parsed;

  /** @type {string[]} */
  const sections = [];
  // Rules go first and go whole: they must be in effect before the first answer.
  // Nothing here truncates them — a rule shown partially reads as a complete
  // rule and gets followed literally.
  const rules = dedupeLines((data.preferences ?? []).flatMap((doc) => ruleLines(doc)));
  if (rules.length > 0) {
    sections.push(
      `## Active spec\n\nRules for this project. They are constraints, not suggestions — apply them unless the user explicitly overrides one in the current turn:\n\n${rules.map((r) => `- ${r}`).join("\n")}`,
    );
  }

  const memoryRules = memoryIndex(data.durable_memory ?? [], repo);
  if (memoryRules.length > 0) {
    sections.push(
      `## Long-term memory (index)\n\n${memoryRules.length} saved facts, decisions and lessons. These are titles, not the entries themselves: when one could change your answer, fetch the body with \`umem search "<title keywords>"\` before relying on it. Do not guess at the contents of a title you have not read.\n\n${memoryRules.map((r) => `- ${r}`).join("\n")}`,
    );
  }

  // The log window is "today and yesterday" across every project. Narrowing it
  // to the current repo is the difference between a third of the context being
  // recent work and a third of it being other repositories' deployments.
  const wanted = (repo ?? "").toLowerCase();
  const entries = (data.log_entries ?? []).filter((entry) => {
    const p = (entry.project ?? "").toLowerCase();
    return wanted === "" || p === "" || p === wanted;
  });
  if (entries.length > 0) {
    const lines = entries.map((entry) => {
      const head = [entry.ts, entry.tag, entry.level].filter(Boolean).join(" ");
      // Clip with a visible marker: an entry cut mid-sentence reads as a
      // complete entry, so the model stops looking for the rest.
      const body = (entry.text ?? "").replace(/\s+/g, " ").trim();
      const clipped = body.length > 240 ? `${body.slice(0, 240).trimEnd()}…` : body;
      return `- ${head}: ${clipped}`;
    });
    sections.push(`## Recent operations\n\n${lines.join("\n")}`);
  }

  if (data.mode === "no_memory") {
    sections.push(
      "## Memory not configured\n\nNo memory store is configured on this machine. Run `umem setup` to create one.",
    );
  }

  const warnings = (data.warnings ?? []).filter((w) => typeof w === "string");
  if (warnings.length > 0) {
    sections.push(`## Memory warnings\n\n${warnings.map((w) => `- ${w}`).join("\n")}`);
  }

  return sections.length === 0 ? null : sections.join("\n\n---\n\n");
}
