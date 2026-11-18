# @wayblink/using-memory-dsh

DeepSeek Harness bundle for `using-memory`: the `umem` tool, the `/umem`
command, and the session hooks DSH's event model can carry.

The bundle holds no memory logic. Every read and write goes through
`scripts/memory_tool.py`, the same CLI the `umem` skill, the Codex/Claude hooks
and the web app use.

## Install

From this checkout:

```bash
scripts/install.sh dsh     # link/copy this bundle into the DSH profile
```

Or install the directory directly through DSH's plugin manager: **Plugins** →
**Add plugin** → the absolute path of `packages/dsh`.

The bundle is a normal DSH bundle: `package.json` declares
`dsh.bundle.patch`, and `cordis.patch.yml` inserts the `umem` row.

## Surfaces

- `umem` tool — all eleven CLI actions, typed parameters, one flag per `files` entry; the rule verbs append, rewrite one rule by line, and delete one rule by line.
- `tool:umem` prompt section — the log/MEMORY/SPEC routing rules, always visible.
- `/umem` command — status by default; `help`, `setup`, and every verb pass through.
- Session start — reminder plus a compact snapshot (rules, memory index, recent operations).
- Write gate — after `detail_turn_interval` turns of substantial unrecorded work,
  keeps the turn open once and asks for a log entry.
- Compaction — re-injects the reminder and snapshot after a compaction dropped messages.

## Visualization

`client.js` ships three surfaces: a Tool view for `umem` calls (`status` as a stat
grid, `load` as a section summary), a right-Sidebar `Memory` panel tab, and a
composer chip with the memory-entry count that opens it. The panel and chip read
the bundle's own `GET /api/umem/summary` route; the panel's Spec section appends,
rewrites and deletes rules through `POST /api/umem/spec`, with each write guarded
by the rule text the panel last saw. Plain JS, no build step.

## Tests

```bash
node --test packages/dsh/test
```

The suite covers the pure modules: argv building, config block selection,
snapshot rendering, and the gate's latch and read/write split.
