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
- **Right-Sidebar panel** — a `Memory` page tab (`umem-memory`) built from the
  same section language as the kanban panel: collapsible colored sections
  (Stats, Active spec, Long-term memory, Recent operations, Warnings), each with
  a tinted header, a left accent bar and a count, and rows styled like cards. The
  area hues are violet `#7c3aed` (stats), blue `#2563eb` (spec), green `#16a34a`
  (memory), amber `#d97706` (log) and red `#d13438` (warnings). It is listed in
  the Sidebar guide as well.
- **Composer chip** — `memory N facts`, opening the panel.

The panel and chip read one Host route, `GET /api/umem/summary`, which runs
`status` and `load` and reduces them to exact per-section totals plus bounded
previews (100 rows per section, five warnings), cached for ten seconds and shared
between concurrent clients. The chip and the section badges show the totals, so a
store with 92 memory entries reads `92` — never the preview length — and a
section that had to stop says `Showing the newest 20 of 92`. A CLI call that
fails becomes a `Problems` section instead of an empty store, and the `load` tool
view counts MEMORY entries rather than MEMORY documents.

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
