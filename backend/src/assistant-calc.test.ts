import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { evaluate, parseMoney } from "./services/assistant-calc.js";
import { executeReadOnlyTool } from "./services/local-llm.service.js";
import { makeTestApp } from "./test-helpers.js";

describe("assistant calculator", () => {
  it("does arithmetic with the usual precedence", () => {
    assert.equal(evaluate("1200 * 12"), 14400);
    assert.equal(evaluate("(2500 - 1800) / 2"), 350);
    assert.equal(evaluate("2 + 3 * 4"), 14);
    assert.equal(evaluate("-5 + 2"), -3);
    assert.equal(evaluate("-(3 - 10)"), 7);
    assert.equal(evaluate(" 12.5 * 4 "), 50);
  });

  it("reads a percentage as a fraction", () => {
    assert.equal(evaluate("450 * 20%"), 90);
    assert.equal(evaluate("80%"), 0.8);
  });

  it("refuses to divide by zero", () => {
    assert.throws(() => evaluate("1/0"), /divide by zero/);
  });

  it("refuses anything but arithmetic", () => {
    for (const bad of [
      "process.exit()",
      "2 ** 3",
      "",
      "1 +",
      "(1 + 2",
      "1,000 + 2",
      "a + 1",
      "1 2",
    ]) {
      assert.throws(() => evaluate(bad), Error, `should refuse ${JSON.stringify(bad)}`);
    }
    assert.throws(() => evaluate("1+".repeat(150) + "1"), /too long/);
  });

  it("parses money strings", () => {
    assert.equal(parseMoney("$1,500"), 1500);
    assert.equal(parseMoney("1500.00"), 1500);
    assert.equal(parseMoney(-20), -20);
    assert.equal(parseMoney(" 2,345.67 USD"), 2345.67);
    assert.equal(parseMoney("about 5"), null);
    assert.equal(parseMoney(Number.NaN), null);
    assert.equal(parseMoney(undefined), null);
  });

  it("is a tool the model can call, rounding to cents", () => {
    const t = makeTestApp();
    try {
      const out = JSON.parse(executeReadOnlyTool(t.db, "calculate", { expression: "100 / 3" }));
      assert.deepEqual(out, { expression: "100 / 3", result: 33.33 });
    } finally {
      t.cleanup();
    }
  });
});
