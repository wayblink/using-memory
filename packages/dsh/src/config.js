/**
 * config.js — the DSH block of the using-memory `config.yaml`.
 *
 * Ported from `packages/pi/extensions/umem/config.ts`, with one deliberate
 * difference: this reader understands a `dsh:` block and falls back to the
 * existing `pi:` block, so one config file configures both hosts and an
 * existing install needs no edit.
 *
 * The Python side owns this file; this module only reads the handful of values
 * the bundle needs at load time (which tool to call, how big a snapshot to
 * inject, whether the gate runs). It deliberately does not write.
 *
 * There is no YAML parser here on purpose: adding a dependency for six scalar
 * keys would drag a runtime package into a skill that otherwise has none. The
 * block is flat `key: value` with optional comments, so a small
 * indentation-aware scan covers it, and anything it cannot parse falls back to
 * the default rather than failing the session.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Resolve the config file the same way the Python hooks do.
 * @param {string} [explicit]
 * @returns {string | null}
 */
export function resolveConfigPath(explicit) {
  const env = process.env.USING_MEMORY_CONFIG?.trim();
  if (env) {
    const expanded = env.replace(/^~(?=$|\/)/, homedir());
    if (existsSync(expanded)) return expanded;
  }
  if (explicit) {
    const expanded = explicit.replace(/^~(?=$|\/)/, homedir());
    if (existsSync(expanded)) return expanded;
  }
  const fallback = join(homedir(), ".skills", "using-memory", "config.yaml");
  return existsSync(fallback) ? fallback : null;
}

/**
 * @typedef {object} UmemDshConfig
 * @property {"message" | "off"} gate `message` injects the write gate; `off` disables it.
 * @property {number} detailTurnInterval Turns between gate fires.
 * @property {boolean} silentSummary
 * @property {boolean} injectPreferences
 * @property {boolean} briefSnapshot
 * @property {string | undefined} memoryToolPath
 * @property {string | undefined} memoryWebPath
 * @property {boolean} configFound
 * @property {string} block Which block supplied the values: `dsh`, `pi`, or `default`.
 */

/** @type {UmemDshConfig} */
export const DEFAULT_DSH_CONFIG = {
  gate: "message",
  detailTurnInterval: 30,
  silentSummary: false,
  injectPreferences: true,
  briefSnapshot: true,
  configFound: false,
  block: "default",
};

/**
 * @param {string} value
 * @returns {string}
 */
function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Flatten one indented top-level block into key → raw string value.
 * @param {string} yaml
 * @param {string} blockName
 * @returns {Record<string, string>}
 */
export function parseBlock(yaml, blockName) {
  /** @type {Record<string, string>} */
  const out = {};
  const lines = yaml.split("\n");
  let inBlock = false;
  let blockIndent = -1;
  const opener = new RegExp(`^\\s*${blockName}:\\s*$`);

  for (const raw of lines) {
    const withoutComment = raw.replace(/(^|\s)#.*$/, "");
    if (withoutComment.trim() === "") continue;
    const indent = withoutComment.length - withoutComment.trimStart().length;

    if (!inBlock) {
      if (opener.test(withoutComment)) {
        inBlock = true;
        blockIndent = indent;
      }
      continue;
    }

    // A line at or left of the block header ends the block.
    if (indent <= blockIndent) break;

    const match = /^\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(withoutComment);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      out[match[1]] = unquote(match[2]);
    }
  }
  return out;
}

/**
 * @param {string | undefined} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
function asBool(value, fallback) {
  if (value === undefined) return fallback;
  const lowered = value.trim().toLowerCase();
  if (["1", "true", "yes", "on", "enabled"].includes(lowered)) return true;
  if (["0", "false", "no", "off", "disabled"].includes(lowered)) return false;
  return fallback;
}

/**
 * @param {string | undefined} value
 * @param {number} fallback
 * @returns {number}
 */
function asPositiveInt(value, fallback) {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

/**
 * Read the `dsh:` block, falling back to `pi:` and then to defaults.
 *
 * A row-level `config` object from `cordis.patch.yml` wins over the file, so a
 * profile can pin a value without touching the shared config file.
 *
 * @param {Record<string, unknown>} [overrides]
 * @param {string} [explicit]
 * @returns {UmemDshConfig}
 */
export function loadDshConfig(overrides, explicit) {
  const path = resolveConfigPath(explicit);
  /** @type {Record<string, string>} */
  let block = {};
  let blockName = "default";

  if (path !== null) {
    /** @type {string} */
    let yaml;
    try {
      yaml = readFileSync(path, "utf8");
    } catch {
      yaml = "";
    }
    if (yaml !== "") {
      const dshBlock = parseBlock(yaml, "dsh");
      if (Object.keys(dshBlock).length > 0) {
        block = dshBlock;
        blockName = "dsh";
      } else {
        const piBlock = parseBlock(yaml, "pi");
        if (Object.keys(piBlock).length > 0) {
          block = piBlock;
          blockName = "pi";
        }
      }
    }
  }

  const row = overrides ?? {};
  const pickString = (key, fromBlock) => {
    const value = row[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    const raw = fromBlock[key];
    return raw === undefined || raw === "" ? undefined : raw;
  };
  const pickBool = (key, fromBlock, fallback) => {
    const value = row[key];
    if (typeof value === "boolean") return value;
    return asBool(fromBlock[key], fallback);
  };

  const gateRaw = pickString("gate", block);
  const gate = gateRaw?.trim().toLowerCase() === "off" ? "off" : "message";
  const intervalRaw = row["detail_turn_interval"];
  const detailTurnInterval =
    typeof intervalRaw === "number" && Number.isFinite(intervalRaw) && intervalRaw >= 1
      ? Math.floor(intervalRaw)
      : asPositiveInt(block["detail_turn_interval"], DEFAULT_DSH_CONFIG.detailTurnInterval);
  const toolPath = pickString("memory_tool_path", block);
  const webPath = pickString("memory_web_path", block);

  return {
    gate,
    detailTurnInterval,
    silentSummary: pickBool("silent_summary", block, DEFAULT_DSH_CONFIG.silentSummary),
    injectPreferences: pickBool(
      "inject_preferences",
      block,
      DEFAULT_DSH_CONFIG.injectPreferences,
    ),
    briefSnapshot: pickBool("brief_snapshot", block, DEFAULT_DSH_CONFIG.briefSnapshot),
    ...(toolPath === undefined ? {} : { memoryToolPath: toolPath }),
    ...(webPath === undefined ? {} : { memoryWebPath: webPath }),
    configFound: path !== null,
    block: blockName,
  };
}
