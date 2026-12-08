# using-memory

[English](README.md) · [中文](README.zh-CN.md)

> Cross-session memory for coding agents: rules the model has to obey, facts it can look up, and an operation log that survives a restart.

An agent that starts every session from zero will re-litigate decisions you already made and quietly ignore constraints you told it last week. `using-memory` gives it four places to look — and one routing rule for deciding which place a new piece of information belongs in — backed by a plain Git repository of Markdown and JSONL that you can read, diff and attach to any host. It ships as a skill plus the `umem` CLI, with adapters for Codex, Claude Code, Pi and DeepSeek Harness.

![The Memory tab in the DSH sidebar](docs/images/panel.png)

*The `Memory` tab in the DeepSeek Harness sidebar: scoped rules, the memory index with project tags, and the most recent operations — the same snapshot `umem load` prints.*

## Features

- **Four layers, not one bucket.** Rules that must be obeyed (`SPEC.md`, `spec/<repo>.md`) are kept separate from facts that are merely useful (`MEMORY.md`), from the operation ledger (`log/`), and from long-form documents (`docs/`). Each layer is loaded at a different moment, for a different reason.
- **Rules are delivered whole.** A rule that is truncated or indexed away fails silently — the agent behaves as if it does not exist and nothing raises. So scoped rules ship in full at session start, and the scope split exists to keep them short enough to ship in full.
- **Loading is opt-in.** Memory is not injected on every turn. The skill names the triggers (prior context, continuing a project, saved decisions) and the cases where it should stay out of the way.
- **A ledger broad enough to be useful.** Log entries are written with minimal filtering: commands, paths, commit SHAs, failures, exit codes. The log is not a transcript of every tool call, and durable memory is not where a half-finished investigation goes.
- **Distillation with two gates.** Repeated log entries can become a curated document, but only through `maintain --distill` → `maintain --promote` → `upsert-doc`, with a model decision at each gate; the hooks never write a document themselves.
- **One CLI, every surface.** The same `scripts/memory_tool.py` backs the Codex and Claude Code hooks, the Pi extension, the DSH bundle and the optional web app.
- **Counters you can check.** `umem status` reports real events from `STATS.json` — sessions, log entries, stop-hook blocks — with no estimated token savings.

## Install

Requirements: Python 3.10+ (the web app declares it; the CLI itself needs only `PyYAML`), and the host you want to use it from.

From a checkout, the bare command links the skill into Codex and Claude Code — `both` is the default:

```bash
./scripts/link.sh
```

Or pick the hosts explicitly:

```bash
./scripts/link.sh codex          # Codex skill, live-linked
./scripts/link.sh claude-code
./scripts/link.sh pi             # Pi extension + skill package
./scripts/link.sh dsh            # DSH skill link, prints the bundle directory
./scripts/link.sh all            # all four at once

./scripts/install.sh both        # Codex and Claude Code, copied instead of linked
./scripts/install.sh all         # Codex, Claude Code, Pi and DSH
```

`link.sh` reads the checkout through a symlink, so edits to `SKILL.md`, the scripts and the references are live after the next session starts. `install.sh` copies, which is what you want when the host should not see your working tree; it refuses to overwrite an existing destination unless `USING_MEMORY_INSTALL_FORCE=1` is set, and it drops development-only files such as `.git` and `tests/`.

Both scripts install a `umem` wrapper into `~/.local/bin` (override with `UMEM_BIN_DIR`), so you can run `umem <command>` instead of `python3 <skill>/scripts/memory_tool.py <command>`:

```bash
export PATH="$HOME/.local/bin:$PATH"   # add to your shell profile if needed
umem --help
```

Two hosts have a shape of their own. **Pi** gets `packages/pi` linked into `<agent-dir>/extensions/umem` and `<agent-dir>/skills/umem` rather than into a skill tree ([references/pi-integration.md](references/pi-integration.md)). **DeepSeek Harness** gets the skill through `~/.agents/skills/using-memory`, while the bundle at `packages/dsh` — the `umem` tool, the `/umem` command and the host's own event hooks — is installed through **Plugins** → **Add plugin** with the absolute path of `packages/dsh` ([references/dsh-integration.md](references/dsh-integration.md)).

### First-run setup

On first install or first link, the scripts check for `~/.skills/using-memory/config.yaml` (or `USING_MEMORY_CONFIG`). With no config and an interactive terminal, they start:

```bash
umem setup
```

It prompts for the memory repo path, an optional Git remote, a namespace and a machine ID. With a remote it clones or pulls; without one it initializes a local repo, seeds the namespace layout and prints the command to add a remote later. Non-interactive form:

```bash
umem setup --path ~/.memories --namespace main --machine-id local-main
umem setup --path ~/.memories --remote git@github.com:you/memories.git --namespace main --machine-id local-main
```

Some external skill installers only copy the skill directory and never run `scripts/install.sh`; after those, run `umem setup` yourself. Set `USING_MEMORY_SKIP_SETUP=1` to skip the prompt in automated installs.

Fresh setups write conservative hook defaults:

```yaml
logging:
  silent_summary: false
  detail_turn_interval: 20
  hard_gate:
    memory_prompt: true
    important_interval: true

session_archive:
  enabled: false
  mode: pointer
  auto_load: false
  index_events: true
```

Saved rules still inject at session start; silent auto-summaries and session pointer archives stay off until you ask for them. Older configs inherit the same defaults when the fields are absent — copy the block from [examples/config.example.yaml](examples/config.example.yaml) when you want a machine's tuning written down.

## Usage

### When memory gets loaded

The skill is not a hook that runs on every turn. It is used when one of these is true: the user asks about memory; the prompt uses memory words (remember, preference, prior context, continue, resume, logs, commits, builds, deploys, hooks); the task depends on durable preferences, decisions or project state; or the agent would otherwise guess at a past choice.

It stays out of the way for greetings, one-off questions, simple commands, and isolated coding tasks that carry enough context by themselves. When loading does happen, the order is fixed:

1. `<namespace>/SPEC.md` and the current repo's `<namespace>/spec/<repo>.md`, plus `<namespace>/MEMORY.md`, from every configured repo.
2. `<namespace>/docs/index.json` from every repo; only documents whose metadata matches the task are then read.
3. `<namespace>/log/YYYY-MM-DD.jsonl` from the primary repo, today and yesterday by default; wider windows need `--log-days`, `--log-from` / `--log-to`, or `--log-query`.

`<namespace>/STATS.json` is never part of the snapshot — it is machine-local accounting, read on demand by `status`.

### Reading

| Command | What it does |
|---|---|
| `umem load` | Print the snapshot: rules, durable memory, recent log window, matched docs. Filters for dates, log window, doc type, project and topic. |
| `umem search <query>` | Full-text across `docs/*.md`, `MEMORY.md` and the namespace log. `--project` / `--topic` narrow it, and either axis switches the search to the log only. |
| `umem maintain` | Repair `docs/index.json`, report stale `files` references and corrupt log lines. `--distill` and `--promote` are read-only stages of the distillation pipeline. |
| `umem stats` | Tag counts across the log and `MEMORY.md`. |
| `umem status` | Lifetime dashboard from `STATS.json`. |
| `umem export` | Markdown summary to stdout or `--dest FILE`. |

### Writing

| Command | What it does |
|---|---|
| `umem write-log` | Append one JSONL log entry. Required: `--date --tag --text`; `--project` / `--topic` auto-route when omitted. |
| `umem write-memory` | Append one curated `MEMORY.md` entry — `fact`, `decision` or `lesson`, optionally scoped to one or more projects. |
| `umem write-preference` | Append one rule. `--scope global` writes `SPEC.md`, `--scope <repo>` writes `spec/<repo>.md`, `--scope auto` reads the current Git repo. |
| `umem update-preference` | Rewrite one rule in place by line number; `--expect` refuses the edit if that line changed since you read it. |
| `umem remove-preference` | Delete one rule by line number, same `--expect` guard. |
| `umem upsert-doc` | Write one `docs/*.md` and update `index.json`; `[[log:YYYY-MM-DD#L<n>]]` backlinks are merged in. |
| `umem remove-doc` | Delete a document **and** its index entry; `--dry-run` previews. Recovery is `git checkout -- docs/<rel>`. |
| `umem setup` | Write the machine-local config. |

Every command accepts `--config` and `--json`. When a flag is uncertain, `umem <command> --help` is the reference of record; [references/cli-reference.md](references/cli-reference.md) has the full table.

### Hooks

The shared adapter at `scripts/hooks/memory_hook_common.py` is wired into Claude Code through `~/.claude/settings.json` and into Codex through `~/.codex/hooks.json`. Both call the same `run()`, so a hook change lands on both hosts at once.

| Event | Action |
|---|---|
| **SessionStart** | Inject the memory-protocol reminder, a compact summary of the scoped rules, and distillation candidates when they are due. |
| **UserPromptSubmit** | Set a per-turn flag when the prompt contains memory keywords; emit the reminder when set. Session-lifetime counters are untouched. |
| **PostToolUse** / **PostToolBatch** | Track `important_events` and `memory_written`. |
| **Stop** / **SubagentStop** | Layered throttle. `stop_hook_active` short-circuits to `{}`. A final message that already contains a memory write passes through. Otherwise real human turns are counted from the transcript, and the hook blocks once with a short reason when the hard gate fires or the delta since the last write reaches `logging.detail_turn_interval` (default `20`). Silent `level=summary` appends only happen with `logging.silent_summary: true`, and `session_archive.enabled: true` appends a cold pointer to `<namespace>/sessions/index.jsonl`. |
| **PreCompact** | Disabled. Blocking compaction was observed to hang the pipeline; the handler returns `{}` and new installs should not wire it. |

Block reasons are deliberately short — around 200 characters. They are a trigger to call `write-log`, not a place to replay the model's own history.

For Codex, enable the feature and point the events at the checkout:

```toml
[features]
codex_hooks = true
```

Then wire `SessionStart`, `UserPromptSubmit`, `PostToolUse` and `Stop` in `~/.codex/hooks.json` to `~/.codex/skills/using-memory/scripts/hooks/codex_memory_hook.py`. For Claude Code, `SessionStart` goes to `claude_session_start_hook.py` (so startup carries both `using-superpowers` and `using-memory`), and `UserPromptSubmit`, `PostToolUse`, `PostToolBatch`, `ConfigChange` and `Stop` go to `claude_memory_hook.py`. Do not add `PreCompact`. Full JSON examples and smoke tests are in [references/machine-setup.md](references/machine-setup.md).

After pulling a change that touches hook behavior, re-run `./scripts/link.sh` or `./scripts/install.sh both` before restarting the host — a copied install keeps the old helper scripts until it is reinstalled.

### Web browser (optional)

`web/` is a standalone FastAPI service over the same repo and the same `config.yaml`. The panel in the screenshot at the top belongs to the DSH bundle; this browser shows the same data in a normal tab:

```bash
cd web
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
memory-web --open          # http://127.0.0.1:8765
```

Pages: `/` dashboard, `/logs` with tag / level / source / project / topic filters, `/search?q=…`, `/docs` with type and format filters, plus per-document edit, raw and download routes. The same process exposes `/api/v1` — `POST` a log entry, memory entry, rule or document, `GET load`, `search` and `health` — which is what `remote.endpoint` forwards to. Non-loopback `/api/v1` clients need `Authorization: Bearer <token>` once `remote.token` is set; loopback calls stay exempt so local CLI forwarding keeps working.

## Configuration

`umem` resolves config in this order:

1. The path in `USING_MEMORY_CONFIG`.
2. `~/.skills/using-memory/config.yaml`.

With no config, `load` enters `no_memory` mode and warns that setup is needed; write commands still require a writable primary root. A minimal file:

```yaml
version: 1
memory_roots:
  - path: /absolute/path/to/memory-repo
    role: primary
    writable: true
    namespace: main
    machine_id: local-main
    priority: 100

defaults:
  read_today: true
  read_yesterday: true
  load_docs_on_demand: true
```

Two things are easy to get wrong. `path` is the **parent** directory that contains namespace directories: use `path: ~/.memories` with `namespace: main`, not `path: ~/.memories/main`, which the write commands reject to avoid `main/main/log/`. And only the primary root is writable by default; additional roots are read-only context, which is what you want for a shared team repo.

Optional HTTP backend:

```yaml
remote:
  endpoint: http://127.0.0.1:8765
  token: change-me
```

With `remote.endpoint` set, `load`, `search`, `write-log`, `write-memory`, `write-preference` and `upsert-doc` call `/api/v1` first. Rule editing (`update-preference` / `remove-preference`) is local-only and refuses to run while an endpoint is configured. Connection failures, timeouts and HTTP 5xx fall back to the local files with a warning; HTTP 4xx is treated as a command error. This is a different thing from `umem setup --remote`, which is the Git URL used to sync the repo.

The complete annotated example is [examples/config.example.yaml](examples/config.example.yaml).

## How it works

### The four layers

| Axis | What it holds | File | Lifecycle |
|---|---|---|---|
| Rules, global | Constraints that apply in every project — things the agent *obeys* | `<namespace>/SPEC.md` | Curated, very narrow |
| Rules, per repo | Constraints that apply only inside one repository | `<namespace>/spec/<repo>.md` | Curated, very narrow |
| Knowledge | Stable facts, confirmed decisions, lessons — things the agent *retrieves* | `<namespace>/MEMORY.md` | Curated, narrow |
| Operations | What happened, in order | `<namespace>/log/YYYY-MM-DD.jsonl` | Append-only, broad |

Long-form documents (`docs/*.md`) are a fifth store but not a fifth layer of the snapshot: `docs/index.json` is read every time, documents themselves only when the task matches an entry. Project structure snapshots — the per-project file index — used to live here and now belong to a separate skill, `using-anatomy`.

The split between the knowledge file and the two rule files is *when they have to take effect*, not what they are about. A rule must already be in force before the question arises, so it is delivered whole at session start; knowledge can be indexed to a title list and opened on demand, because being absent only costs the turn that needed it. The same test decides where a write goes: if getting it wrong would corrupt every turn, it is a rule; if it would only mislead one turn, it is knowledge. A repo-specific rule written into `SPEC.md` makes every other project pay for it on every turn.

### Memory repo layout

The repo root is only the Git checkout; memory files start at `<namespace>/`.

```text
memory-repo/
+-- main/
    +-- SPEC.md                  # global rules
    +-- spec/
    |   +-- project-alpha.md     # rules for one repository
    +-- MEMORY.md
    +-- STATS.json               # machine-local counters, never auto-loaded
    +-- docs/
    |   +-- index.json
    |   +-- writing-rules.md
    +-- log/
        +-- 2026-05-06.jsonl
```

`namespace` is a single path segment and defaults to `main`. Use a stable value — a user name, machine ID or environment name — when several machines share one Git repo. `docs/index.json` carries the title, type, tags, modified time and project list for each document, which is what makes on-demand loading possible without injecting the documents.

### What a log entry looks like

One JSON object per line:

```json
{"ts":"2026-05-06T18:30:00+08:00","date":"2026-05-06","tag":"lesson","level":"summary","source":"user","text":"insight sentence","confidence":8,"files":["deploy.py"],"project":"using-memory","topic":"hooks"}
```

`text` is the entry. For `operation`, `build`, `deploy`, `test`, `debug`, `fix`, `decision` and similar tags it is expected to be a small Markdown document with `## <title>`, `Context`, `Operations`, `Result` and `Decisions` / `Open` — 800–3000 characters at `level=detail`, 300–800 at `level=summary`. A one-sentence entry usually means Context, Operations or Result was dropped, and it will be useless in three days. Failures and skipped steps belong in `Result` explicitly: an entry that hides a failure is worse than no entry, because the next session trusts it.

`files` is an index, not prose: one path per entry, as a JSON array. Joining several paths into one string breaks stale-reference detection in `maintain`.

### Two axes on the log

Every log record can carry a `project` and a `topic`, both optional, both lowercase `[a-z0-9._-]`, 1–64 characters:

- `project` auto-routes from the cwd basename, falling back to the parent directory of the first `--files` path.
- `topic` auto-routes from text keywords (`hook`, `build`, `deploy`, `test`, …); the `commit` / `deploy` / `release` / `build` / `test` tags short-circuit to themselves.

They are written only when present, so older entries are not polluted with nulls. Filtering follows SQL-ish logic — repeats on one axis are OR, the two axes are AND:

```bash
umem load --project spark-ann
umem load --project spark-ann --topic build
umem search "regression" --project spark-ann
```

Calling `search` with either axis narrows it to the log, since documents and `MEMORY.md` do not carry these fields yet.

### From log to doc: the distillation pipeline

Promotion is the only path that creates documents out of log activity, and it is a three-stage, two-gate process:

```text
log/*.jsonl --[1] distill--> candidate buckets --[2] promote--> prompt --[3] upsert-doc--> docs/*.md
```

1. `maintain --distill` groups the log by `(topic, tag family)` and returns candidates, filtered by `--min-entries` and `--min-days`. Read-only.
2. `maintain --promote TOPIC[/FAMILY]` re-reads the source entries in full and emits a synthesis prompt for a subagent. Read-only.
3. `upsert-doc` is the only writing stage, and it merges `[[log:YYYY-MM-DD#L<n>]]` backlinks into a `## Related log entries` section.

**Gate A** is the main session deciding whether to delegate a candidate at all; **Gate B** is the subagent deciding whether the synthesis actually coheres — if it does not, it writes nothing. A log entry already cited by a backlink is excluded from future buckets, so nothing gets promoted twice. The hooks run the cheap read-only distill check at session start and on stop, and inject a candidate summary when `cumulative_human_turns` has moved 100 turns or a day has passed since the last injection.

### Health dashboard

`STATS.json` is event-driven, not estimated: every counter comes from a hook or a write command.

```bash
umem status            # human-readable
umem status --json     # raw dict
```

It reports `sessions`, `log_entries_user` / `log_entries_auto`, `stop_blocks`, `stop_throttled_passthrough`, `precompact_blocks`, `cumulative_human_turns` and the distillation timestamps. The interesting derived number is:

```text
stop_block_ratio = stop_blocks / (stop_blocks + stop_throttled_passthrough)
```

A high ratio means the model is being interrupted often — raise `logging.detail_turn_interval` or narrow `logging.hard_gate`. Near zero means the hook is mostly passing through. The ratio is diagnostic, not a performance claim: the system can see what it injected and what it blocked, and has no visibility into real API token counts, so it never reports a savings percentage.

For Claude Code, `~/.claude/commands/memstatus.md` adds a `/memstatus` slash command that runs the dashboard and asks the model for a three-part readout: what is happening, what the ratios mean, and one concrete next action.

## Further reading

- [SKILL.md](SKILL.md) — the runtime entry point and the model-facing instructions.
- [references/repo-layout.md](references/repo-layout.md) — repo structure, file responsibilities, tag conventions.
- [references/startup-and-write-rules.md](references/startup-and-write-rules.md) — load order, doc matching, write routing, failure degradation.
- [references/log-entry-examples.md](references/log-entry-examples.md) — a good entry and a bad one, side by side.
- [references/distillation.md](references/distillation.md) — tag families, backlink semantics, hook triggers, the subagent prompt.
- [references/cli-reference.md](references/cli-reference.md) — every flag.
- [references/machine-setup.md](references/machine-setup.md) — Codex, Claude Code and Pi installation, new-machine setup, smoke tests.
- [references/pi-integration.md](references/pi-integration.md) and [references/dsh-integration.md](references/dsh-integration.md) — the two extension packages.
- [web/README.md](web/README.md) — pages, architecture, API remote behavior.
- [examples/memory-repo/](examples/memory-repo/) — sample memory content.

## Development

The skill version lives in `version.txt` (4.1.0 today); the web app's version pill reads it, and the DSH and Pi packages are versioned separately in their own `package.json` files.

```bash
.venv/bin/python -m pytest -q; echo EXIT:$?
```

Trust the exit code, not the summary line. The web/API suite runs on FastAPI's `TestClient`, so Starlette deprecation warnings can appear while the behavior still passes. The DSH bundle has its own suite over the pure modules — argv building, config block selection, snapshot rendering, and the write gate's latch:

```bash
node --test packages/dsh/test
```

Work in the checkout with `link.sh`; use `install.sh` only when you want a snapshot of a known-good state.

## License

MIT. `packages/dsh` and `packages/pi` declare it in `package.json`; the repository does not carry a top-level `LICENSE` file yet.
