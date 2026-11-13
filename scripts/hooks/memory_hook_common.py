#!/usr/bin/env python3
"""Shared hook logic for the using-memory Codex and Claude adapters."""

from __future__ import annotations

import datetime as _dt
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


# Default threshold: every N real human user turns, escalate Stop hook to a
# hard block requiring a detail-level write-log. Config can override this under
# logging.detail_turn_interval.
STOP_DETAIL_TURN_INTERVAL = 20

# Cap on how many summary appends a single session will perform. Belt-and-braces
# against an infinite loop if a hook bug causes Stop to fire repeatedly without
# the turn counter advancing.
SUMMARY_APPEND_SESSION_CAP = 200

# Distillation trigger thresholds.
#   - DISTILL_TURN_INTERVAL: inject candidate bucket list when cumulative human
#     turns advance by at least this many since the last inject.
#   - DISTILL_DAY_INTERVAL_SEC: ...or when at least this much wall-clock has
#     passed since the last inject (1 day).
# A single check satisfying either threshold triggers an inject. Both counters
# update only on a successful inject — the read-only check itself happens on
# every relevant hook and never advances the throttle.
DISTILL_TURN_INTERVAL = 100
DISTILL_DAY_INTERVAL_SEC = 24 * 60 * 60


MEMORY_WRITE_RE = re.compile(
    r"(memory_tool\.py\s+(write-log|write-memory|write-preference|upsert-doc)|\bwrite-log\b|\bwrite-memory\b|\bwrite-preference\b|\bupsert-doc\b)",
    re.IGNORECASE,
)

MEMORY_PROMPT_RE = re.compile(
    r"(memory|remember|forget|preference|prior context|previous work|continue|resume|project history|saved decisions|"
    r"log|operation|commit|push|build|test|deploy|hook)",
    re.IGNORECASE,
)

IMPORTANT_OPERATION_RE = re.compile(
    r"(apply_patch|write|edit|git\s+(commit|push|merge|rebase|cherry-pick|tag)|"
    r"npm\s+(test|run|build)|pnpm\s+(test|run|build)|yarn\s+(test|run|build)|"
    r"pytest|cargo\s+test|go\s+test|mvn\s+test|gradle|"
    r"deploy|release|restart|service|systemctl|docker|kubectl|"
    r"error|failed|failure|fix|debug|hook|settings\.json|hooks\.json|config\.toml|AGENTS\.md|CLAUDE\.md)",
    re.IGNORECASE,
)


def load_payload() -> dict[str, Any]:
    try:
        raw = sys.stdin.read()
        return json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError:
        return {}


def event_name(payload: dict[str, Any]) -> str:
    return str(payload.get("hook_event_name") or payload.get("hookEventName") or payload.get("event") or "")


def turn_key(payload: dict[str, Any]) -> str:
    return str(
        payload.get("turn_id")
        or payload.get("tool_use_id")
        or payload.get("session_id")
        or payload.get("transcript_path")
        or "default"
    )


def session_key(payload: dict[str, Any], host: str) -> str:
    raw = str(payload.get("session_id") or payload.get("transcript_path") or "default")
    safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", raw)[-120:] or "default"
    return f"{host}-{safe}"


def state_path(payload: dict[str, Any], host: str) -> Path:
    root = Path(os.environ.get("USING_MEMORY_HOOK_STATE_DIR", Path(tempfile.gettempdir()) / "using-memory-hooks"))
    root.mkdir(parents=True, exist_ok=True)
    return root / f"{session_key(payload, host)}.json"


def load_state(payload: dict[str, Any], host: str) -> dict[str, Any]:
    path = state_path(payload, host)
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(payload: dict[str, Any], host: str, state: dict[str, Any]) -> None:
    try:
        path = state_path(payload, host)
        path.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except OSError:
        # Best-effort: a failed state write (disk full, permissions, etc.) must
        # not break the hook. Counters may drift for this fire, but the session
        # is never disrupted. The top-level guard in run() is the final catch.
        pass


def stringify(value: Any, limit: int = 4000) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, ensure_ascii=False, sort_keys=True)
        except TypeError:
            text = str(value)
    return text[:limit]


def prompt_text(payload: dict[str, Any]) -> str:
    return "\n".join(
        stringify(payload.get(key))
        for key in ("prompt", "user_prompt", "message", "input")
        if payload.get(key) is not None
    )


def tool_text(payload: dict[str, Any]) -> str:
    parts = [
        stringify(payload.get("tool_name")),
        stringify(payload.get("tool_input")),
        stringify(payload.get("tool_response")),
        stringify(payload.get("tool_output")),
        stringify(payload.get("result")),
    ]
    return "\n".join(part for part in parts if part)


def assistant_text(payload: dict[str, Any]) -> str:
    return stringify(payload.get("last_assistant_message"), limit=6000)


def additional_context(event: str, text: str) -> dict[str, Any]:
    return {
        "hookSpecificOutput": {
            "hookEventName": event,
            "additionalContext": text,
        }
    }


def memory_protocol_reminder(host: str = "generic") -> str:
    """The per-turn memory protocol nudge.

    Host-aware because the *way* the model writes differs: on Codex and Claude
    Code there is no memory tool, so the instruction has to name the Python
    entry point; on Pi the same write is a first-class tool call. Naming a
    shell invocation there would teach the model the wrong door.

    The default is "generic" and its output is byte-identical to the pre-Pi
    version — the Codex and Claude adapters rely on that.
    """
    if host in ("pi", "dsh"):
        return (
            "using-memory hook reminder: consider the using-memory skill for persisted context. "
            "Load memory only when it can change the answer. For writes, default toward recording "
            "concrete operations and key events in <namespace>/log/YYYY-MM-DD.jsonl by calling the "
            "`umem` tool with action=write-log. Do not mirror every tool call or raw transcript. "
            "Rules go to action=write-preference with --scope global (SPEC.md, every project) or "
            "--scope <repo> (spec/<repo>.md, that repo only); stable facts, confirmed decisions, "
            "and lessons go to action=write-memory with --project <repo> (repeatable; omit for "
            "cross-cutting knowledge). Documents are not injected into context: search for one "
            "when a task needs prior write-ups."
        )
    return (
        "using-memory hook reminder: consider the using-memory skill for persisted context. "
        "Load memory only when it can change the answer. For writes, default toward recording "
        "concrete operations and key events to <namespace>/log/YYYY-MM-DD.jsonl via "
        "scripts/memory_tool.py write-log. Do not mirror every tool call or raw transcript. "
        "Rules go to write-preference with --scope global (SPEC.md, every project) or --scope <repo> "
        "(spec/<repo>.md, that repo only); stable facts, confirmed decisions, and lessons go to "
        "write-memory with --project <repo> (repeatable; omit for cross-cutting knowledge). "
        "Documents are not injected into context: search for one when a task needs prior write-ups."
    )


def _clean_preference_line(raw: str) -> str:
    line = raw.strip()
    if not line or line.startswith("#"):
        return ""
    line = re.sub(r"^[-*+]\s*", "", line)
    line = re.sub(r"^\d+\.\s*", "", line)
    line = re.sub(r"^\[[0-9]{4}-[0-9]{2}-[0-9]{2}\]\s*", "", line)
    line = re.sub(r"\s+", " ", line).strip()
    return line


def _rule_lines(doc: str) -> list[str]:
    """Return only the actual rule entries from one SPEC file.

    A SPEC file also carries a heading and a one-line preamble explaining what
    the file is and where the project specs live. Those explain the format; they
    are not constraints, and rendering them as bullets makes the model treat
    documentation as instructions. Only content from the first list item onward
    counts — a file with no list items contributes nothing.

    From there, plain lines are treated as continuation of the preceding bullet
    (multi-paragraph rules use `Why:` / `How to apply:` blocks) and are joined
    onto it rather than dropped.
    """
    out: list[str] = []
    started = False
    for raw in doc.splitlines():
        stripped = raw.strip()
        if not stripped:
            continue
        is_bullet = bool(re.match(r"^([-*+]|\d+\.)\s", stripped))
        if not is_bullet:
            if not started:
                continue  # heading / preamble before the first rule
            if stripped.startswith("#"):
                continue
            line = _clean_preference_line(stripped)
            if line and out:
                out[-1] = f"{out[-1]} {line}"
            continue
        started = True
        line = _clean_preference_line(stripped)
        if line:
            out.append(line)
    return out


_MEMORY_ENTRY_RE = re.compile(
    r"^- \[(?P<tag>[A-Za-z0-9_-]+)"
    r"(?:\|(?P<date>\d{4}-\d{2}-\d{2}))?"
    r"(?:\|(?P<projects>[^\]]*))?"
    r"\]\s+(?P<body>.*)$"
)


def memory_index_entries(doc: str) -> list[dict]:
    """Index one MEMORY.md into `{tag, date, projects, title}` rows.

    MEMORY is knowledge, not rules: it is retrieved on demand, and being wrong or
    absent only costs the turn that needed it. So the index is the right
    delivery — the model needs to know *that* a fact exists, not to carry every
    body in context.

    The whole point is completeness. The previous approach (`_brief_tail`) kept
    the tail of the file and dropped the head, which on a curated decision store
    is exactly backwards: it kept the newest environment snapshots and discarded
    the oldest product decisions. An index has no such ordering problem.

    `projects` comes from the optional third marker field, `[tag|date|a,b]`.
    An entry may relate to several repositories, and an entry with no projects
    is cross-cutting — see `render_memory_index` for how that is filtered.
    """
    out: list[dict] = []
    for raw in doc.splitlines():
        m = _MEMORY_ENTRY_RE.match(raw.strip())
        if not m:
            continue
        body = re.sub(r"\s+", " ", m.group("body")).strip()
        if not body:
            continue
        raw_projects = m.group("projects") or ""
        out.append(
            {
                "tag": m.group("tag"),
                "date": m.group("date") or "",
                "projects": [p.strip().lower() for p in raw_projects.split(",") if p.strip()],
                "title": body,
            }
        )
    return out


def _short_title(body: str, limit: int = 110) -> str:
    """First clause of an entry, enough to recognise it later."""
    # A heading-style entry (`## Foo`) carries no extra meaning in an index.
    text = re.sub(r"^#+\s*", "", body)
    text = re.sub(r"\*\*|`", "", text)
    if len(text) <= limit:
        return text
    for sep in ("。", "；", ". ", "; "):
        idx = text.find(sep)
        if 0 < idx <= limit:
            return text[:idx]
    return text[:limit].rstrip() + "…"


def render_memory_index(durable_memory: list[str], project: str | None = None) -> str | None:
    """Render MEMORY as a title index, with an explicit invitation to search.

    The header matters as much as the rows: an index without instructions reads
    like an excerpt, and the model may answer from titles. It is told these are
    pointers and that bodies are one `search` away.

    This is a whitelist: an entry is shown only when its project list contains
    the current repository. Untagged entries are NOT shown. That is deliberate —
    an untagged entry is one whose owner never said which repository it belongs
    to, and showing it everywhere is how 28 of 31 visible entries turned out to
    be about other projects entirely. Cross-cutting knowledge still needs a home,
    so it gets tagged with every repository it applies to.

    With no project resolved (not a git directory, git missing) everything is
    shown: an unrecognisable working directory should cost tokens, not hide
    knowledge the agent cannot then discover.
    """
    wanted = (project or "").lower()
    entries: list[dict] = []
    seen: set[str] = set()
    for doc in durable_memory:
        for entry in memory_index_entries(doc):
            key = str(entry["title"]).casefold()
            if key in seen:
                continue
            projects = entry.get("projects") or []
            if wanted and wanted not in projects:
                continue
            seen.add(key)
            entries.append(entry)

    if not entries:
        return None

    entries.sort(key=lambda e: e["date"], reverse=True)
    lines = [
        "## Long-term memory (index)",
        "",
        f"{len(entries)} saved facts, decisions and lessons. These are titles, not the "
        "entries themselves: when one could change your answer, fetch the body with "
        "`umem search \"<title keywords>\"` before relying on it. Do not guess at the "
        "contents of a title you have not read.",
        "",
    ]
    for entry in entries:
        date = f" {entry['date']}" if entry["date"] else ""
        lines.append(f"- [{entry['tag']}{date}] {_short_title(entry['title'])}")
    return "\n".join(lines)


def render_recent_log(entries: list[dict], limit: int = 240) -> str | None:
    """Render the auto log window as one line per operation.

    This is the "continue where I left off" section: what was done, in order,
    recently enough to still be in progress. It carries the same weight as the
    MEMORY index — a bare list of titles tells the agent what exists, this tells
    it what it was doing.

    Bodies are clipped hard. A `detail` entry runs 800-3000 characters and the
    heading plus first sentence is what identifies it; the full text is one
    `umem search` away.
    """
    rows: list[str] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        head = " ".join(
            str(entry.get(k) or "").strip() for k in ("ts", "tag", "level")
        ).strip()
        body = " ".join(str(entry.get("text") or "").split())
        if not body:
            continue
        if len(body) > limit:
            body = body[:limit].rstrip() + "…"
        rows.append(f"- {head}: {body}".replace("- : ", "- "))
    if not rows:
        return None
    return "## Recent operations\n\n" + "\n".join(rows)


def render_docs_index(entries: list[dict], project: str | None = None) -> str | None:
    """Render the documents catalogue, narrowed to the current repository.

    Documents are knowledge like MEMORY: retrieved on demand, so titles are what
    the context needs. The catalogue is 66 entries on this machine and most of
    them belong to other repositories; sending all of them would spend tokens on
    documents the model will never open in this session. Two kinds are kept:

      - documents tagged with the current repo
      - documents tagged with no project at all (cross-cutting guides, references)

    Everything else belongs to a different repository and is dropped. With no
    project resolved, the whole catalogue is shown — better to spend tokens than
    to hide a document because the working directory was unrecognisable.
    """
    if not entries:
        return None

    project_norm = (project or "").lower()
    chosen: list[dict] = []
    for entry in entries:
        projects = [str(p).lower() for p in (entry.get("projects") or [])]
        if project_norm and projects and project_norm not in projects:
            continue
        chosen.append(entry)

    if not chosen:
        return None

    chosen.sort(key=lambda e: str(e.get("modified") or ""), reverse=True)
    scope = f" for `{project_norm}`" if project_norm else ""
    lines = [
        "## Documents (index)",
        "",
        f"{len(chosen)} documents{scope}. These are titles, not contents: when one matches "
        'the task, read it with `umem load --doc <path>` or via the docs index. Do not '
        "assume what a document says from its title.",
        "",
    ]
    for entry in chosen:
        kind = str(entry.get("type") or "doc")
        path = str(entry.get("path") or "")
        lines.append(f"- [{kind}] {entry.get('title') or path} ({path})")
    return "\n".join(lines)


def render_preference_summary(preferences: list[str]) -> str | None:
    """Render every loaded SPEC rule for SessionStart.

    Rules are delivered whole and unabridged. An earlier version scored the
    lines with `_score_preference_line` and kept only the top `max_items=4`,
    which silently dropped any rule that did not happen to contain words like
    "reply" or "always" — the worktree-isolation rule and most operational
    discipline vanished that way, with no error and no way for the model to
    notice the absence. A rule that is not delivered is a rule that does not
    exist, so there is no budget to trade here: the scoping (SPEC.md vs
    spec/<repo>.md) is what keeps the list short enough to send whole.

    Duplicate lines across roots are collapsed; a rule appearing twice in the
    context is noise, not emphasis.
    """
    picked: list[str] = []
    seen: set[str] = set()
    for doc in preferences:
        for line in _rule_lines(doc):
            key = line.casefold()
            if key in seen:
                continue
            seen.add(key)
            picked.append(line)

    if not picked:
        return None

    lines = [
        "## Active spec",
        "",
        "Rules for this project. They are constraints, not suggestions — apply them unless "
        "the user explicitly overrides one in the current turn:",
        "",
    ]
    lines.extend(f"- {line}" for line in picked)
    return "\n".join(lines)


def stop_gate_instruction(host: str = "generic") -> str:
    """The instruction sentence alone, with no event list appended.

    Split out so a host that builds the reason synchronously (the Pi extension,
    which cannot await a subprocess inside a gate decision) appends its own
    event list without re-implementing the wording. The wording itself stays
    here, in one language.
    """
    if host in ("pi", "dsh"):
        return (
            "Before stopping, call the `umem` tool with action=write-log to record this turn"
        )
    return (
        "Before stopping, run scripts/memory_tool.py write-log to record this turn"
    )


def stop_gate_reason(
    events: list[str],
    last_message: str,
    distill_md: str | None = None,
    host: str = "generic",
) -> str:
    """Block reason for the Stop gate.

    Kept short on purpose. The model already has the full operation history
    in its own conversation context for the current turn — replaying tool
    payloads through this reason is wasted tokens and noisy stderr for the
    user. We surface just enough signal (event count + tool kinds) for the
    model to know what to record.

    When ``distill_md`` is provided, the distillation-candidate summary is
    appended below the write-log instruction so a single block can carry
    both signals.

    ``host`` selects the phrasing of the write instruction: Pi calls a tool,
    the other hosts shell out. The default stays "generic" so an un-parameterised
    caller (including the existing tests) gets the original string.
    """
    instruction = stop_gate_instruction(host)
    count = len(events)
    if count:
        kinds = []
        seen: set[str] = set()
        for evt in events:
            # _compact_event_summary always produces "kind: ..." prefixes,
            # but historical state files may still hold raw payloads. Be
            # defensive about the parse so we never fall over.
            kind = evt.split(":", 1)[0].strip() if ":" in evt else evt[:20].strip()
            if kind and kind not in seen:
                seen.add(kind)
                kinds.append(kind)
            if len(kinds) >= 5:
                break
        kinds_label = ", ".join(kinds) if kinds else "operation"
        base = (
            f"{instruction}: "
            f"{count} important event(s) [{kinds_label}]. Include affected files, result, "
            f"identifiers (commit/PR/deploy), verification, and unresolved risks."
        )
    else:
        base = (
            f"{instruction}'s "
            "concrete operations, result, identifiers, verification, and unresolved risks."
        )
    if distill_md:
        return base + "\n\n" + distill_md
    return base


# Tool-input keys whose value is the most useful one-line hint for the
# event summary. Ordered by preference: shell command beats file path beats
# generic URL/query. Used by _summarise_single_tool_call.
_TOOL_INPUT_HINT_KEYS = (
    "command", "file_path", "path", "notebook_path", "url", "query", "pattern"
)
# Keys we explicitly skip when falling back to stringify on tool_input — they
# carry environmental metadata, not what the tool is actually doing.
_TOOL_INPUT_METADATA_KEYS = {"cwd", "description", "effort", "permission_mode", "timeout"}


def _summarise_single_tool_call(call: dict[str, Any]) -> str:
    """Render one tool call as ``ToolName: hint`` (max 100 chars).

    A ``call`` shape can be either the outer hook payload itself (PostToolUse)
    or one entry of a PostToolBatch's ``tool_calls`` list. We support both by
    only reading the relevant fields.
    """
    tool_name = str(
        call.get("tool_name") or call.get("toolName") or ""
    ).strip()
    ti = call.get("tool_input") or call.get("toolInput") or {}
    hint = ""
    if isinstance(ti, dict):
        for key in _TOOL_INPUT_HINT_KEYS:
            value = ti.get(key)
            if isinstance(value, str) and value.strip():
                hint = value.strip()
                break
        if not hint:
            # Filter out environment/metadata keys before JSON-dumping so the
            # summary never starts with cwd/effort/permission_mode noise.
            filtered = {
                k: v for k, v in ti.items()
                if k not in _TOOL_INPUT_METADATA_KEYS
            }
            if filtered:
                try:
                    hint = json.dumps(filtered, ensure_ascii=False)[:80]
                except Exception:
                    hint = str(filtered)[:80]
    if tool_name:
        hint_part = f": {hint}" if hint else ""
        summary = f"{tool_name}{hint_part}"
    else:
        summary = hint
    return re.sub(r"\s+", " ", summary).strip()[:100]


def _compact_event_summary(payload: dict[str, Any], fallback_text: str) -> str:
    """Build a short event summary for a PostToolUse / PostToolBatch payload.

    PostToolUse delivers one tool call inline (tool_name / tool_input on the
    root payload). PostToolBatch delivers a ``tool_calls`` list of entries
    with the same per-call shape. For batches, summarise the first call so
    the surrounding event list keeps to one slot per hook fire.

    Falls back to a whitespace-collapsed snippet of ``fallback_text`` when no
    recognisable tool call is present. Output hard-capped at 100 chars.
    """
    # PostToolBatch: pick the first tool call and summarise that.
    tool_calls = payload.get("tool_calls") or payload.get("toolCalls")
    if isinstance(tool_calls, list) and tool_calls:
        first = tool_calls[0]
        if isinstance(first, dict):
            summary = _summarise_single_tool_call(first)
            if summary:
                # Hint at additional batched calls when present.
                extra = len(tool_calls) - 1
                if extra > 0:
                    summary = f"{summary} (+{extra} more)"
                return summary[:100]

    # PostToolUse: tool_name / tool_input are top-level.
    summary = _summarise_single_tool_call(payload)
    if summary:
        return summary

    # No recognisable tool call (ConfigChange / PermissionDenied / odd
    # event names): fall back to a whitespace-collapsed snippet of the raw
    # text, but make sure we don't surface a JSON dump of the whole payload.
    cleaned = re.sub(r"\s+", " ", fallback_text or "").strip()
    if cleaned.startswith("{") and "tool_name" not in cleaned:
        # Strip leading JSON object syntax so the summary doesn't start with
        # `{"cwd"` etc.
        cleaned = re.sub(r"^[\{\[\"][^\"]*[\"\}\]:,\s]*", "", cleaned).strip()
    return cleaned[:100]


def count_human_turns(transcript_path: str | None) -> int:
    """Count real human user turns in a Claude Code transcript JSONL.

    Filters out tool_result list-form user entries and synthetic str entries
    that begin with system/command tags or echo "Stop hook feedback:". Returns
    0 on any error (best-effort, hook must never fail).
    """
    if not transcript_path:
        return 0
    try:
        path = Path(transcript_path)
        if not path.exists() or not path.is_file():
            return 0
        count = 0
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if entry.get("type") != "user":
                    continue
                msg = entry.get("message", {})
                if not isinstance(msg, dict):
                    continue
                content = msg.get("content", "")
                if not isinstance(content, str):
                    # tool_result list-form — not a human turn
                    continue
                stripped = content.lstrip()
                if not stripped:
                    continue
                if stripped.startswith("<"):
                    # <system-reminder>, <command-message>, <user-prompt-submit-hook>, <command-name>, ...
                    continue
                if stripped.startswith("Stop hook feedback:"):
                    continue
                count += 1
        return count
    except Exception:
        return 0


def _resolve_memory_config() -> str | None:
    """Locate the using-memory config file. Returns None if not found."""
    env = os.environ.get("USING_MEMORY_CONFIG")
    if env and Path(env).expanduser().exists():
        return str(Path(env).expanduser())
    fallback = Path.home() / ".skills" / "using-memory" / "config.yaml"
    if fallback.exists():
        return str(fallback)
    return None


def _read_memory_config() -> dict[str, Any]:
    """Best-effort YAML config read for hook-local settings.

    Hooks must stay non-fatal even when PyYAML is unavailable or the config is
    half-written during setup, so callers always get a dict.
    """
    try:
        config = _resolve_memory_config()
        if not config:
            return {}
        import yaml as _yaml  # local import: hooks should run without config too
        with open(config, "r", encoding="utf-8") as fh:
            data = _yaml.safe_load(fh) or {}
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _as_bool(value: Any, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {"1", "true", "yes", "on", "enabled"}:
            return True
        if lowered in {"0", "false", "no", "off", "disabled"}:
            return False
    if isinstance(value, (int, float)):
        return bool(value)
    return default


def _as_int(value: Any, default: int, minimum: int = 1) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return parsed if parsed >= minimum else default


def hook_settings() -> dict[str, Any]:
    """Return config-driven hook feature flags with conservative defaults.

    Defaults intentionally prefer fewer automatic writes and fewer injected
    tokens. Existing installs inherit these defaults even before their
    config.yaml grows the explicit fields.
    """
    cfg = _read_memory_config()
    features_cfg = _as_dict(cfg.get("features"))

    logging_cfg = _as_dict(cfg.get("logging"))
    hard_gate_cfg = _as_dict(logging_cfg.get("hard_gate"))

    archive_cfg = _as_dict(cfg.get("session_archive"))
    archive_mode = str(archive_cfg.get("mode") or "pointer").strip().lower()
    if archive_mode != "pointer":
        archive_mode = "pointer"

    return {
        "logging": {
            "silent_summary": _as_bool(logging_cfg.get("silent_summary"), False),
            "detail_turn_interval": _as_int(
                logging_cfg.get("detail_turn_interval"),
                STOP_DETAIL_TURN_INTERVAL,
            ),
            "hard_gate": {
                "memory_prompt": _as_bool(hard_gate_cfg.get("memory_prompt"), True),
                "important_interval": _as_bool(hard_gate_cfg.get("important_interval"), True),
            },
        },
        "session_archive": {
            "enabled": _as_bool(archive_cfg.get("enabled"), False),
            "mode": archive_mode,
            "auto_load": _as_bool(archive_cfg.get("auto_load"), False),
            "index_events": _as_bool(archive_cfg.get("index_events"), True),
        },
    }


PI_DEFAULT_DETAIL_TURN_INTERVAL = 30


def pi_settings() -> dict[str, Any]:
    """Return the `pi:` config block with Pi-specific conservative defaults.

    Pi differs from Codex and Claude Code in one way that matters to these
    numbers: it has no blocking Stop hook. The gate is implemented as an
    injected message plus one extra model request, which is a real cost, so the
    default threshold is looser (30 turns) than the hook hosts' 20. A missing
    `pi:` block means every default here applies.
    """
    cfg = _read_memory_config()
    pi_cfg = _as_dict(cfg.get("pi"))
    gate = str(pi_cfg.get("gate") or "message").strip().lower()
    if gate not in {"message", "off"}:
        gate = "message"
    return {
        "gate": gate,
        "detail_turn_interval": _as_int(
            pi_cfg.get("detail_turn_interval"), PI_DEFAULT_DETAIL_TURN_INTERVAL
        ),
        "silent_summary": _as_bool(pi_cfg.get("silent_summary"), False),
        "inject_preferences": _as_bool(pi_cfg.get("inject_preferences"), True),
        "brief_snapshot": _as_bool(pi_cfg.get("brief_snapshot"), True),
        "memory_tool_path": str(pi_cfg.get("memory_tool_path") or "").strip() or None,
    }


def resolve_memory_tool_path(explicit: str | None = None) -> str:
    """Resolve `scripts/memory_tool.py` the same way from every caller.

    Order: an explicit path (the extension's `pi.memory_tool_path`), then the
    skill directory implied by `USING_MEMORY_CONFIG` (its config lives in the
    skill dir, so `../scripts/` is the sibling), then the conventional
    install locations, then this file's own tree. The Pi extension and the
    Python hooks must agree on one answer, so both go through here.
    """
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(os.path.expanduser(os.path.expandvars(explicit))))

    env_config = os.environ.get("USING_MEMORY_CONFIG")
    if env_config:
        candidates.append(
            Path(os.path.expanduser(env_config)).parent / "scripts" / "memory_tool.py"
        )

    home = Path.home()
    candidates.extend(
        [
            home / ".skills" / "using-memory" / "scripts" / "memory_tool.py",
            Path(os.environ.get("CODEX_HOME", home / ".codex"))
            / "skills"
            / "using-memory"
            / "scripts"
            / "memory_tool.py",
            Path(os.environ.get("CLAUDE_HOME", home / ".claude"))
            / "skills"
            / "using-memory"
            / "scripts"
            / "memory_tool.py",
            # <skill>/scripts/hooks/memory_hook_common.py -> <skill>/scripts/
            Path(__file__).resolve().parent.parent / "memory_tool.py",
        ]
    )

    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    # Nothing found: return the conventional location so the caller's error
    # message names a path the user can act on.
    return str(candidates[0] if explicit else candidates[2])


def _memory_tool_path() -> str:
    return resolve_memory_tool_path(pi_settings().get("memory_tool_path"))


_MACHINE_ID_SAFE_RE = re.compile(r"[^A-Za-z0-9._-]")


def _safe_machine_id(value: str) -> str:
    cleaned = _MACHINE_ID_SAFE_RE.sub("-", (value or "").strip())
    return (cleaned[:64] or "unknown-machine")


def _primary_scope() -> tuple[Path, str] | None:
    """Resolve the writable primary namespace root and machine id."""
    try:
        cfg = _read_memory_config()
        roots = cfg.get("memory_roots") or []
        for root in roots:
            if not isinstance(root, dict):
                continue
            if root.get("role") != "primary":
                continue
            raw = root.get("path")
            if not raw:
                continue
            namespace = root.get("namespace") or "main"
            machine_id = _safe_machine_id(root.get("machine_id") or "")
            base = Path(os.path.expanduser(os.path.expandvars(str(raw))))
            return base / str(namespace), machine_id
    except Exception:
        return None
    return None


def _stats_path() -> Path | None:
    """Resolve ``<primary memory root>/<namespace>/STATS/<machine_id>.json``.

    Returns None when the config isn't readable yet — silent fail keeps
    hook stability strict; STATS shards are best-effort accounting.

    Each machine writes into its own shard so the file is git-syncable
    without merge conflicts; the dashboard aggregates across shards. A
    legacy single-file ``<namespace>/STATS.json`` is migrated into this
    machine's shard on first hook write so existing installs keep their
    counters.
    """
    try:
        primary = _primary_scope()
        if not primary:
            return None
        scoped, machine_id = primary
        shard = scoped / "STATS" / f"{machine_id}.json"
        # Best-effort migrate any pre-shard file into this shard.
        if not shard.exists():
            for legacy in (scoped / "STATS.json", scoped / "local" / "STATS.json"):
                if legacy.is_file():
                    try:
                        shard.parent.mkdir(parents=True, exist_ok=True)
                        legacy.replace(shard)
                    except OSError:
                        pass
                    break
        return shard
    except Exception:
        return None


def bump_stats(deltas: dict[str, Any], sets: dict[str, Any] | None = None) -> None:
    """Atomically update <namespace>/STATS.json.

    ``deltas`` keys are integer counters (added to existing value).
    ``sets`` keys are absolute values (overwrite existing value) — used for
    timestamps and similar non-counter state.
    Updates ``last_event_ts`` to wall-clock. Best-effort: any I/O or parsing
    failure is swallowed so hook stability isn't tied to stats.
    """
    if not deltas and not sets:
        return
    path = _stats_path()
    if not path:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            current = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(current, dict):
                current = {}
        except (OSError, json.JSONDecodeError):
            current = {}
        lifetime = current.setdefault("lifetime", {})
        for key, delta in (deltas or {}).items():
            try:
                delta_int = int(delta)
            except (TypeError, ValueError):
                continue
            lifetime[key] = int(lifetime.get(key, 0) or 0) + delta_int
        for key, value in (sets or {}).items():
            lifetime[key] = value
        current["last_event_ts"] = _dt.datetime.now().astimezone().isoformat(timespec="seconds")
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(
            json.dumps(current, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        os.replace(tmp, path)
    except Exception:
        return








def _repo_name_for(cwd: str | None) -> str | None:
    """Resolve the enclosing git repository's name, or None.

    Scoping documents by repository means `git rev-parse --show-toplevel`, not
    the directory name: a session started in `dozo/src/api/` should still narrow
    to dozo's documents rather than to a project called `api` that has none.
    A non-repo directory (or a missing git binary) yields None, which makes the
    caller show the whole catalogue.
    """
    try:
        out = subprocess.run(
            ["git", "-C", cwd or os.getcwd(), "rev-parse", "--show-toplevel"],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if out.returncode != 0:
        return None
    top = out.stdout.strip()
    if not top:
        return None
    return os.path.basename(top) or None


def fetch_session_start_snapshot(payload: dict[str, Any]) -> str | None:
    """Build SessionStart context: SPEC rules, a MEMORY index, and the log window.

    Claude and Codex used to receive only `preferences` from here. `load` returns
    `durable_memory` too, and this function dropped it, so on those hosts the
    model never saw the saved decisions — not even their titles — while Pi
    showed them. Knowledge that is listed nowhere is knowledge the model cannot
    know to look up, so the failure was silent: it answered from general
    reasoning and nothing in the session revealed the gap.

    Everything here is best-effort. A broken CLI must degrade to "no memory this
    session", never block the session from starting.
    """
    try:
        config = _resolve_memory_config()
        if not config:
            return None
        repo = _repo_name_for(payload.get("cwd"))
        cmd = [
            sys.executable or "python3",
            _memory_tool_path(),
            "load",
            "--config", config,
            "--json",
        ]
        if repo:
            # Narrow the log to this repository *before* the entry cap applies.
            # Without it the cap keeps the newest 20 entries overall, most of
            # which belong to whatever else was busy.
            cmd += ["--project", repo]
        result = subprocess.run(cmd, capture_output=True, timeout=20, text=True)
        if result.returncode != 0:
            return None
        data = json.loads(result.stdout or "{}")
        if not isinstance(data, dict):
            return None

        sections: list[str] = []

        preferences = data.get("preferences")
        if isinstance(preferences, list):
            spec_md = render_preference_summary(
                [entry for entry in preferences if isinstance(entry, str)]
            )
            if spec_md:
                sections.append(spec_md)

        durable = data.get("durable_memory")
        if isinstance(durable, list):
            memory_md = render_memory_index(
                [entry for entry in durable if isinstance(entry, str)],
                project=_repo_name_for(payload.get("cwd")),
            )
            if memory_md:
                sections.append(memory_md)

        logs = data.get("log_entries")
        if isinstance(logs, list):
            log_md = render_recent_log([e for e in logs if isinstance(e, dict)])
            if log_md:
                sections.append(log_md)

        return "\n\n---\n\n".join(sections) if sections else None
    except Exception:
        return None


def fetch_distillation_candidates() -> tuple[str | None, dict[str, int]]:
    """Best-effort: call `memory_tool.py maintain --distill --json` and
    return (markdown summary, stats_deltas) when the trigger condition is met.

    The trigger is OR-style: at least DISTILL_TURN_INTERVAL cumulative human
    turns since last inject, OR at least DISTILL_DAY_INTERVAL_SEC of wall
    clock since last inject. distill itself is read-only and runs every
    relevant hook; only the inject (and its STATS update) is throttled.

    Returns (None, {}) when either: no candidates exist, the trigger isn't
    due, or any subprocess error occurs.
    """
    try:
        stats_path = _stats_path()
        if not stats_path:
            return None, {}
        try:
            stats = json.loads(stats_path.read_text(encoding="utf-8")) if stats_path.exists() else {}
        except (OSError, json.JSONDecodeError):
            stats = {}
        lifetime = stats.get("lifetime", {}) if isinstance(stats, dict) else {}
        try:
            cum_turns = int(lifetime.get("cumulative_human_turns") or 0)
        except (TypeError, ValueError):
            cum_turns = 0
        try:
            last_inject_turn = int(lifetime.get("last_distill_inject_turn") or 0)
        except (TypeError, ValueError):
            last_inject_turn = 0
        last_inject_ts = lifetime.get("last_distill_inject_ts")

        turn_due = (cum_turns - last_inject_turn) >= DISTILL_TURN_INTERVAL
        time_due = False
        if isinstance(last_inject_ts, str):
            try:
                last_dt = _dt.datetime.fromisoformat(last_inject_ts)
                age = (_dt.datetime.now().astimezone() - last_dt).total_seconds()
                time_due = age >= DISTILL_DAY_INTERVAL_SEC
            except ValueError:
                time_due = True  # garbage value -> retrigger to refresh
        else:
            time_due = True  # never injected before

        if not (turn_due or time_due):
            return None, {}

        config = _resolve_memory_config()
        if not config:
            return None, {}
        cmd = [
            sys.executable or "python3",
            _memory_tool_path(),
            "maintain",
            "--config", config,
            "--distill",
            "--json",
        ]
        result = subprocess.run(cmd, capture_output=True, timeout=20, text=True)
        if result.returncode != 0:
            return None, {}
        try:
            data = json.loads(result.stdout or "{}")
        except json.JSONDecodeError:
            return None, {}
        buckets = data.get("buckets") if isinstance(data, dict) else None
        if not buckets:
            # Update inject_ts even when there are no buckets, so an empty
            # state doesn't make every hook fire the subprocess. This is a
            # cheap rate-limiter on the read-only distill itself.
            inject_ts = _dt.datetime.now().astimezone().isoformat(timespec="seconds")
            return None, {
                "_set_last_distill_inject_ts": inject_ts,
                "_set_last_distill_inject_turn": cum_turns,
            }

        # Build a compact markdown summary. Keep it short — we don't want to
        # blow the SessionStart additionalContext budget.
        lines = ["## Memory distillation candidates"]
        lines.append("")
        lines.append(
            f"{len(buckets)} log bucket(s) have accumulated enough material "
            "to be worth synthesizing into docs. Promotion is your call — "
            "the main session need not act on this now."
        )
        lines.append("")
        for b in buckets[:6]:  # cap to top 6 so injection stays small
            proj = f", project={b['suggested_project']}" if b.get("suggested_project") else ""
            lines.append(
                f"- **{b['topic']}/{b['family']}** — {b['count']} entries across "
                f"{b['day_span']} day(s), score {b['score']} "
                f"(suggested doc-type={b['suggested_doc_type']}, slug={b['suggested_slug']}{proj})"
            )
        if len(buckets) > 6:
            lines.append(f"- ... and {len(buckets) - 6} more (run `maintain --distill` to see all)")
        lines.append("")
        lines.append(
            "To promote a bucket, delegate to a subagent "
            "(`Agent(subagent_type=\"general-purpose\")`) with the prompt:"
        )
        lines.append("")
        lines.append(
            "> Run `memory_tool.py maintain --promote <topic>[/<family>]`. "
            "Read the source entries, decide whether the material coheres, "
            "and on yes call `upsert-doc --doc <slug> --text-stdin "
            "--doc-type <type> --link-log <ref> ...`. Return only the final "
            "slug + a one-sentence summary."
        )

        inject_ts = _dt.datetime.now().astimezone().isoformat(timespec="seconds")
        deltas = {
            "_set_last_distill_inject_ts": inject_ts,
            "_set_last_distill_inject_turn": cum_turns,
        }
        return "\n".join(lines), deltas
    except Exception:
        return None, {}


def _apply_distill_inject_stats(deltas: dict[str, Any]) -> dict[str, Any]:
    """Split the magic `_set_*` keys (absolute writes) out of ``deltas`` and
    apply them via bump_stats.sets. Returns the residue (counter deltas)
    untouched so the caller can pass it to bump_stats normally.
    """
    sets: dict[str, Any] = {}
    rest: dict[str, Any] = {}
    for k, v in (deltas or {}).items():
        if k == "_set_last_distill_inject_ts":
            sets["last_distill_inject_ts"] = v
        elif k == "_set_last_distill_inject_turn":
            sets["last_distill_inject_turn"] = v
        else:
            rest[k] = v
    if sets:
        bump_stats({}, sets=sets)
    return rest


def silent_summary_write(payload: dict[str, Any], state: dict[str, Any], last_message: str) -> bool:
    """Best-effort: write a level=summary log entry capturing this turn's events.

    Returns True if the subprocess returned 0, False otherwise. Never raises;
    hook stability is more important than log fidelity.
    """
    try:
        events = list(state.get("important_events") or [])
        if not events and not last_message.strip():
            return False
        config = _resolve_memory_config()
        if not config:
            return False
        cwd = payload.get("cwd") or os.getcwd()
        body_lines = ["## Auto-summary (silent hook append)", ""]
        body_lines.append(f"Cwd: {cwd}")
        gb = payload.get("git_branch") or payload.get("gitBranch")
        if gb:
            body_lines.append(f"Git branch: {gb}")
        if events:
            body_lines.append("")
            body_lines.append(f"Events (last {min(6, len(events))}):")
            for evt in events[-6:]:
                body_lines.append(f"- {evt[:240]}")
        if last_message:
            tail = re.sub(r"\s+", " ", last_message).strip()
            if tail:
                body_lines.append("")
                body_lines.append(f"Final: {tail[:400]}")
        text = "\n".join(body_lines)
        cmd = [
            sys.executable or "python3",
            _memory_tool_path(),
            "write-log",
            "--config", config,
            "--date", _dt.date.today().isoformat(),
            "--tag", "progress",
            "--level", "summary",
            "--source", "auto",
            "--text", text,
        ]
        result = subprocess.run(cmd, capture_output=True, timeout=15)
        return result.returncode == 0
    except Exception:
        return False


def archive_session_pointer(
    payload: dict[str, Any],
    host: str,
    state: dict[str, Any],
    current_turns: int,
) -> bool:
    """Append a cold session pointer to <namespace>/sessions/index.jsonl.

    This intentionally does not copy transcript contents or load them back into
    future prompts. It gives maintainers a low-token way to find the raw host
    transcript later when they explicitly need it.
    """
    try:
        settings = hook_settings().get("session_archive", {})
        if not settings.get("enabled"):
            return False
        primary = _primary_scope()
        if not primary:
            return False
        scoped, _machine_id = primary
        sessions_dir = scoped / "sessions"
        sessions_dir.mkdir(parents=True, exist_ok=True)
        transcript_path = payload.get("transcript_path") or payload.get("transcriptPath")
        now = _dt.datetime.now().astimezone()
        record: dict[str, Any] = {
            "ts": now.isoformat(timespec="seconds"),
            "date": now.date().isoformat(),
            "host": host,
            "session_id": payload.get("session_id") or payload.get("sessionId"),
            "turn_id": payload.get("turn_id") or payload.get("turnId"),
            "transcript_path": transcript_path,
            "cwd": payload.get("cwd") or os.getcwd(),
            "git_branch": payload.get("git_branch") or payload.get("gitBranch"),
            "human_turns": current_turns,
            "mode": settings.get("mode") or "pointer",
        }
        if settings.get("index_events"):
            record["important_events"] = list(state.get("important_events") or [])[-20:]
        index_path = sessions_dir / "index.jsonl"
        with index_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n")
        bump_stats({"session_archive_indexed": 1})
        return True
    except Exception:
        return False


def _run_impl(host: str) -> int:
    payload = load_payload()
    event = event_name(payload)
    state = load_state(payload, host)
    current_turn = turn_key(payload)
    settings = hook_settings()

    if event == "SessionStart":
        state.setdefault("turn", current_turn)
        state.setdefault("memory_written", False)
        state.setdefault("important_events", [])
        save_state(payload, host, state)
        reminder = memory_protocol_reminder(host)
        preference_md = fetch_session_start_snapshot(payload)
        distill_md, distill_deltas = fetch_distillation_candidates()
        sections = [reminder]
        if preference_md:
            sections.append(preference_md)
        if distill_md:
            sections.append(distill_md)
        context_text = "\n\n---\n\n".join(sections)
        bump_stats({"sessions": 1})
        # distill_deltas carries either nothing, or the magic _set_* keys
        # signalling we just injected (or just confirmed-no-buckets).
        _apply_distill_inject_stats(distill_deltas)
        print(json.dumps(additional_context(event, context_text), ensure_ascii=False))
        return 0

    if event == "UserPromptSubmit":
        prompt = prompt_text(payload)
        state["turn"] = current_turn
        state["memory_written"] = False
        state["important_events"] = []
        state["prompt_mentions_memory"] = bool(MEMORY_PROMPT_RE.search(prompt))
        # NOTE: do NOT reset last_save_turn / last_summary_turn / summary_append_count
        # here. Those track lifetime-of-session counters used by the Stop throttle.
        save_state(payload, host, state)
        if state["prompt_mentions_memory"]:
            print(json.dumps(additional_context(event, memory_protocol_reminder(host)), ensure_ascii=False))
        return 0

    if event in {"PostToolUse", "PostToolBatch", "PostToolUseFailure", "PermissionDenied", "ConfigChange"}:
        text = tool_text(payload) or stringify(payload)
        if MEMORY_WRITE_RE.search(text):
            state["memory_written"] = True
        if IMPORTANT_OPERATION_RE.search(text):
            events = list(state.get("important_events") or [])
            summary = _compact_event_summary(payload, text)
            if summary and summary not in events:
                events.append(summary)
            state["important_events"] = events[-20:]
        save_state(payload, host, state)
        return 0

    if event in {"Stop", "SubagentStop"}:
        if payload.get("stop_hook_active"):
            print("{}")
            return 0
        last_message = assistant_text(payload)
        transcript_path = payload.get("transcript_path") or payload.get("transcriptPath")
        current_turns = count_human_turns(transcript_path)

        # Accumulate cross-session human-turn count for distill triggers.
        # Idempotent: only the increment since last seen is added, so multiple
        # Stop fires within one human turn cannot double-count.
        last_seen_turns = int(state.get("last_seen_turns") or 0)
        if current_turns > last_seen_turns:
            bump_stats({"cumulative_human_turns": current_turns - last_seen_turns})
            state["last_seen_turns"] = current_turns

        # If the model just wrote memory in this final response, record the
        # checkpoint and pass through.
        if MEMORY_WRITE_RE.search(last_message):
            state["memory_written"] = True
            state["last_save_turn"] = current_turns
            save_state(payload, host, state)
            archive_session_pointer(payload, host, state, current_turns)
            print("{}")
            return 0

        events = list(state.get("important_events") or [])
        prompt_mentions_memory = bool(state.get("prompt_mentions_memory"))
        final_mentions_work = bool(IMPORTANT_OPERATION_RE.search(last_message))
        is_substantial = bool(events or final_mentions_work)

        last_save_turn = int(state.get("last_save_turn") or 0)
        delta = max(0, current_turns - last_save_turn)
        logging_settings = settings["logging"]
        hard_gate_settings = logging_settings["hard_gate"]
        detail_interval = int(logging_settings["detail_turn_interval"])
        threshold_reached = (
            bool(hard_gate_settings["important_interval"])
            and is_substantial
            and delta >= detail_interval
        )

        # Hard gate fires when:
        #   (a) the user explicitly mentioned memory keywords this turn and
        #       logging.hard_gate.memory_prompt is enabled, OR
        #   (b) the throttling threshold is reached (default every N=20 turns of
        #       substantive work).
        # `memory_written` short-circuits both — no need to gate twice.
        should_gate = (
            (bool(hard_gate_settings["memory_prompt"]) and prompt_mentions_memory)
            or threshold_reached
        ) and not state.get("memory_written")

        if should_gate:
            save_state(payload, host, state)
            bump_stats({"stop_blocks": 1})
            # Piggyback distill candidates onto the block reason when due.
            # This is the long-session escape hatch: SessionStart caught the
            # candidate at startup, but if the user keeps talking for hours
            # the model needs a periodic nudge. Throttled by the same OR
            # rule (turns OR time) so it can't spam.
            distill_md, distill_deltas = fetch_distillation_candidates()
            _apply_distill_inject_stats(distill_deltas)
            print(json.dumps(
                {"decision": "block", "reason": stop_gate_reason(events, last_message, distill_md, host)},
                ensure_ascii=False,
            ))
            return 0

        # Quiet path: silently append a level=summary log for substantial work
        # we did not block on. Dedup by current_turns so the same human turn
        # never produces multiple summary entries even if Stop fires several
        # times within it (sub-agent finishes, etc.).
        last_summary_turn = int(state.get("last_summary_turn") or -1)
        summary_count = int(state.get("summary_append_count") or 0)
        wrote_summary = False
        if (
            logging_settings["silent_summary"] and
            is_substantial
            and current_turns > 0
            and current_turns != last_summary_turn
            and summary_count < SUMMARY_APPEND_SESSION_CAP
        ):
            ok = silent_summary_write(payload, state, last_message)
            if ok:
                state["last_summary_turn"] = current_turns
                state["summary_append_count"] = summary_count + 1
                wrote_summary = True

        save_state(payload, host, state)
        archive_session_pointer(payload, host, state, current_turns)
        deltas = {"stop_throttled_passthrough": 1}
        if wrote_summary:
            deltas["log_entries_auto"] = 1
        bump_stats(deltas)
        print("{}")
        return 0

    if event == "PreCompact":
        # PreCompact hook intentionally disabled: blocking compact to force a
        # memory write has been observed to hang the compact pipeline. Leave
        # this as a no-op so any leftover settings.json wiring is harmless.
        print("{}")
        return 0

    print("{}")
    return 0


def run(host: str) -> int:
    """Top-level hook entrypoint.

    Wraps the real handler so that ANY unhandled exception is swallowed and the
    hook still emits an empty JSON object with exit code 0. A memory hook must
    never block or disrupt the host session: a non-zero exit or a traceback on
    stdout/stderr can be interpreted by Claude Code as a Stop-hook block reason.
    """
    try:
        return _run_impl(host)
    except Exception:
        try:
            print("{}")
        except Exception:
            pass
        return 0


if __name__ == "__main__":
    raise SystemExit(run("generic"))
