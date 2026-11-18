# Memory (umem) for DeepSeek Harness

This bundle gives DeepSeek Harness the same three things `packages/pi` gives Pi —
a `umem` tool, a `/umem` command, and session hooks — using the host's own event
model instead of a settle hook.

## What it registers

| Surface | DSH mechanism | What it does |
|---|---|---|
| `umem` tool | `ctx.tools.register` | Every action of the CLI as one typed tool: `load`, `search`, `write-log`, `write-memory`, `write-preference`, `upsert-doc`, `maintain`, `stats`, `status` |
| prompt section | `ctx.systemPrompt.section` | The routing rules that decide log vs MEMORY vs SPEC, present before the model decides to open the skill |
| `/umem` command | `ctx.commands.register` | `/umem` alone prints the lifetime dashboard; `help`, `setup` and every CLI verb pass through |
| session start | `agent/created` + `agent.inject` | The protocol reminder and a compact snapshot (rules, memory index, recent operations) |
| write gate | `agent/turn-stopping` + `agent.steer` | Keeps the turn open when N turns of substantial work went unrecorded |
| compaction | `compaction/end` session event | Re-injects the reminder and snapshot after a compaction dropped messages |

## Visualization

The bundle also ships a browser half (`client.js`, declared through `dsh.client`).
- **Tool view** — `status` becomes a stat grid (sessions, log entries, human
  turns, gate fires, gate ratio), `load` becomes a section summary (spec sources,
  memory entries, log entries, docs, warnings), everything else a card with the
  CLI's own text.
- **Right-Sidebar panel** — a `Memory` page tab (`umem-memory`) with a fixed
  header (title, refresh, exact counts for rules, docs and memory, and a
  filter box) over one scrolling body. The body holds three collapsible
  sections — **Spec**, **Docs** and **Memory** — each with a tinted sticky
  header, a left accent bar and a count, plus `Problems` and `Warnings` when
  there is something to report. The operation log is not shown: this panel is
  for the knowledge that outlives a session, not for the session's own trail.
  Rows expand in place: a rule shows its full text and the file that declares
  it, a MEMORY entry shows its whole body, and a document row opens a preview.
  The Spec section edits in place too: a pencil rewrites the rule, a cross asks
  before deleting it, and "＋ Add" opens a new-rule box with a scope picker when
  both `SPEC.md` and a `spec/<repo>.md` are loaded. Each write carries the rule
  text the panel last saw, so a stale line is refused instead of editing the
  wrong rule.
  Every document row names its format (`MD`, `HTML`, `TXT`) beside the document
  type; the preview matches it — Markdown is rendered (headings, tables, fenced
  code, lists, quotes and inline emphasis, as React elements rather than injected
  HTML), HTML is rendered in a sandboxed iframe that loads the stored file, and
  plain text keeps its line breaks. The filter box narrows all three sections at
  once and reports how many rows remain.
  Section headers are `flex: 0 0 auto` and sticky: a shrinkable section inside
  the scrolling column was compressed to the viewport, so the panel scrolled
  nowhere and clipped every list mid-row.
- **Composer chip** — `memory N entries`, opening the panel.

The panel and chip read three Host routes and write through a fourth. `GET /api/umem/summary` runs `status`
and `load` and reduces them to exact per-section totals plus bounded previews
(200 rows per section, five warnings, cached for ten seconds and shared between
concurrent clients). `GET /api/umem/doc?path=<name>` runs `load --doc <name>` and
returns one document's metadata — type, format, size — and its text body (200 000
characters, one-minute cache). `GET /api/umem/doc/raw?path=<name>` streams the
stored file itself for the HTML preview; it carries `text/html` with a
`Content-Security-Policy: sandbox` header and `nosniff`, so scripts and forms
stay disabled even if the URL is opened outside the panel.

`POST /api/umem/spec` edits one rule: `{ action: "append" | "update" | "remove",
scope, line?, text?, expect? }` runs `write-preference`, `update-preference` or
`remove-preference`. Because a write endpoint lives on the same loopback server
the page is served from, it requires a JSON content type and an `x-umem-write: 1`
header — both force a CORS preflight this server never answers — and refuses a
cross-origin `Origin`. A successful write invalidates the summary cache so the
panel reads the stored file on its next refresh.
The chip and the section badges show the totals, so a store with 94 memory
entries reads `94` — never the preview length — and a section that had to stop
says `Showing 190 of 260 …`. A CLI call that fails becomes a `Problems` section
instead of an empty store, and the `load` tool view counts MEMORY entries rather
than MEMORY documents.

It is plain JS on purpose: the browser module table supplies React, so a DSH
bundle needs no build step. A page refresh after installation is enough.

## Configuration

The bundle reads the same `config.yaml` as the hooks, so both stay in step. It
prefers a `dsh:` block and falls back to the existing `pi:` block, so an existing
install needs no edit:

```yaml
dsh:
  gate: message              # message | off
  detail_turn_interval: 30   # turns between gate fires
  inject_preferences: true   # inject the snapshot at session start
  brief_snapshot: true       # use load --json --brief
  memory_tool_path: ~/.skills/using-memory/scripts/memory_tool.py
```

A row-level `config` in `cordis.patch.yml` overrides the file.

## What differs from the Pi port

- **The gate is a soft continue.** Pi cannot refuse to stop; DSH's
  `agent/turn-stopping` can keep the turn open by steering input, which is the
  same trade: one extra model request, so the default interval stays 30.
- **State is per session.** One DSH process runs many sessions, so the counters,
  latches and per-turn evidence live in a map keyed by session id instead of a
  process-global record.
- **Turn counting uses the recorded turn number**, seeded from
  `turnBoundaryOf(session)` on resume, rather than a branch walk.
- **No `/umem web` yet.** The web UI needs a detached, session-owned process; it
  remains available as the `memory-web` binary until this bundle owns that
  lifecycle.

## Limitations

- The gate cannot refuse a turn the way a blocking `Stop` hook can; it asks for
  one more step and stops asking after one fire per turn.
- `agent.inject` lands in the next admitted step, so an injection can miss a
  request whose pre-step already claimed its batch.
- Everything memory-related is the Python CLI's behavior; this bundle reuses the
  CLI's wording and rendering, and adds nothing the CLI cannot do.
