import assert from "node:assert/strict";
import test from "node:test";

import { isMemoryWrite, renderGateReason, shouldFireGate } from "../src/turns.js";

const base = {
  gate: "message",
  substantial: true,
  delta: 30,
  memoryWritten: false,
  firedThisTurn: false,
  threshold: 30,
};

test("the gate fires only when every condition holds", () => {
  assert.deepEqual(shouldFireGate(base), { fire: true, reason: "fired" });
  assert.equal(shouldFireGate({ ...base, gate: "off" }).reason, "disabled");
  assert.equal(shouldFireGate({ ...base, substantial: false }).reason, "not-substantial");
  assert.equal(shouldFireGate({ ...base, memoryWritten: true }).reason, "already-written");
  assert.equal(shouldFireGate({ ...base, delta: 29 }).reason, "below-threshold");
});

test("the latch is the narrowest condition and always wins", () => {
  const decision = shouldFireGate({ ...base, firedThisTurn: true });
  assert.equal(decision.fire, false);
  assert.equal(decision.reason, "already-fired-this-turn");
});

test("reads are not writes", () => {
  assert.equal(isMemoryWrite("umem", { action: "write-log" }), true);
  assert.equal(isMemoryWrite("umem", { action: "write-preference" }), true);
  assert.equal(isMemoryWrite("umem", { action: "load" }), false);
  assert.equal(isMemoryWrite("umem", { action: "search" }), false);
  assert.equal(isMemoryWrite("bash", { action: "write-log" }), false);
  assert.equal(isMemoryWrite("umem", null), false);
});

test("the gate reason names the operation kinds", () => {
  const text = renderGateReason("Record this turn", ["bash", "write", "bash", "edit"]);
  assert.ok(text.startsWith("Record this turn"));
  assert.ok(text.includes("4 important event(s)"));
  assert.ok(text.includes("bash, write, edit"));
});
