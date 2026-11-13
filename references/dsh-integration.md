# DeepSeek Harness Integration

`using-memory` ships a DSH bundle at `packages/dsh`. It gives DSH the same three
things the other hosts get — a memory tool, a `/umem` command, and the session
hooks — on DSH's own event model.

## Why a bundle and not just a skill

A skill alone reaches DSH through `~/.agents/skills/using-memory`, and that is
already enough for the model to read `SKILL.md` and run the CLI. What a skill
cannot do is make the protocol *load-bearing*: the routing rules that decide
which file a write goes to (`SPEC.md` / `spec/<repo>.md` vs `MEMORY.md` vs
`log/*.jsonl`) have to be in the system prompt before the model decides to open
the skill. The bundle registers them with `ctx.systemPrompt.section()` and
carries the hooks; the skill body keeps the long-form reference.

## Install

```bash
scripts/link.sh dsh     # expose the skill at ~/.agents/skills/using-memory
```

Then install the bundle directory in DSH: **Plugins** → **Add plugin** →
`<checkout>/packages/dsh`. The directory is linked into the profile, not copied,
so a `git pull` is live after DSH reloads.

`scripts/install.sh dsh` does the same and prints the same instruction; DSH
stores the bundle inside its own profile, which is why there is nothing else for
a shell script to copy.

## What it registers

| Surface | DSH mechanism |
|---|---|
| `umem` tool | `ctx.tools.register(defineTool(...))` |
| routing rules | `ctx.systemPrompt.section({ name: 'tool:umem', order: 150 })` |
| `/umem` command | `ctx.commands.register({ name: 'umem', ... })` |
| session start | `agent/created` + `agent.inject()` |
| write gate | `agent/turn-stopping` + `agent.steer()` |
| compaction | `compaction/end` session event |

## Event mapping

DSH fires different events with different payloads than Pi.

| Pi | DSH | Fidelity |
|---|---|---|
| `session_start` | `agent/created` (`source: startup \| resume \| clear \| compact`) | full; `resume` skips injection, like Pi's `reload` |
| `before_agent_start` | `turn/start` (session event) | full; resets the per-turn evidence |
| `tool_execution_end` | `tools/result` | full; records one label per operation |
| `tool_call` | — | not needed: the bundle owns the `umem` tool, so it marks writes after a successful `write-*` call |
| `agent_before_settle` | `agent/turn-stopping` | full; `agent.steer()` keeps the turn open instead of `continue: true` |
| `session_before_compact` | `compaction/end` | partial: DSH does not expose "how many messages were dropped", so a successful compaction is treated as loss |
| `sessionManager.getBranch()` | recorded `turn` number | branch-aware because the session log is written per branch |

## The gate

DSH has no hook that can refuse to close a turn. The equivalent is
`agent/turn-stopping`: a listener may steer input, which keeps the turn open for
one more step. Two consequences, both identical to the Pi port:

1. **It costs a step.** The threshold is therefore looser than the hook hosts'
   20 turns: `dsh.detail_turn_interval` defaults to **30**.
2. **It can loop.** The gate is latched per turn (`firedAtTurn`) and the latch is
   written *before* the steer, so a throw cannot re-fire.

State is per session (a `Map` keyed by session id), because one DSH process runs
many sessions; Pi's hook state was a process global.

## Configuration

The bundle reads the same `config.yaml` as the hooks. It prefers a `dsh:` block
and falls back to the existing `pi:` block, so an install that already configures
Pi needs no edit:

```yaml
dsh:
  gate: message            # message | off
  detail_turn_interval: 30
  silent_summary: false
  inject_preferences: true
  brief_snapshot: true
  memory_tool_path: ~/.skills/using-memory/scripts/memory_tool.py
  memory_web_path: ~/.local/bin/memory-web
```

A row-level `config` in `cordis.patch.yml` overrides the file.

## The `/umem` command

`/umem` alone prints the lifetime dashboard. `help`, `setup` and every CLI verb
pass through. There is no `/umem web`: the web UI needs a detached process owned
by one session, and this bundle does not own that lifecycle yet — run
`memory-web` yourself.

## Bounds the Pi port does not need

Pi truncates *rendering* in its TUI; DSH puts the tool result into context
verbatim. A bare `load` returns roughly 300 KB of JSON on a mature store, so the
tool caps its output at 64,000 characters and appends a marker naming the ways to
narrow it (`logDays`, `logQuery`, `doc` filters, `search`). The injected snapshot
is unaffected: it is already capped by the Python renderer.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| No Discover-style entry / row failed to import | a peer package missing | the bundle declares peers; DSH resolves them from its installation. Reinstall or restart |
| `umem: memory_tool.py not found at …` | CLI not installed where expected | run `scripts/install.sh`, or set `dsh.memory_tool_path` |
| Tool works, nothing injected at session start | `inject_preferences: false`, or the session is a resume | expected |
| Gate never fires | `gate: off`, fewer than `detail_turn_interval` turns, or every turn wrote memory | lower the interval to test |
| Gate fires once per turn forever | the latch broke — a bug | report it; the latch is written before the steer by construction |

## Tests

```bash
node --test packages/dsh/test/*.test.js
```

The suite covers the pure modules: argv building, config block selection,
snapshot rendering and the gate's latch and read/write split. Hook behaviour that
needs a live host is verified by installing the bundle and observing a new
session's injected context.
