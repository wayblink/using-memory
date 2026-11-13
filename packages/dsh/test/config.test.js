import assert from "node:assert/strict";
import test from "node:test";

import { parseBlock } from "../src/config.js";

test("parseBlock reads only the named top-level block", () => {
  const yaml = [
    "version: 1",
    "memory_roots:",
    "  - path: ~/.memories",
    "dsh:",
    "  gate: off",
    "  detail_turn_interval: 12",
    "pi:",
    "  gate: message",
    "  detail_turn_interval: 30",
    "logging:",
    "  silent_summary: false",
  ].join("\n");
  assert.deepEqual(parseBlock(yaml, "dsh"), { gate: "off", detail_turn_interval: "12" });
  assert.deepEqual(parseBlock(yaml, "pi"), { gate: "message", detail_turn_interval: "30" });
  assert.deepEqual(parseBlock(yaml, "missing"), {});
});

test("parseBlock strips comments and quotes", () => {
  const yaml = ["dsh:", "  gate: 'off'   # inline comment", "  memory_tool_path: ~/x/y.py"].join("\n");
  assert.deepEqual(parseBlock(yaml, "dsh"), {
    gate: "off",
    memory_tool_path: "~/x/y.py",
  });
});

test("parseBlock finds a block at any indentation, like the Pi reader", () => {
  const yaml = ["logging:", "  dsh:", "    gate: off"].join("\n");
  assert.deepEqual(parseBlock(yaml, "dsh"), { gate: "off" });
});
