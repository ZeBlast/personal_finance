import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";
import { buildChart } from "./services/assistant-charts.js";
import { makeTestApp } from "./test-helpers.js";

describe("assistant charts", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  /** A household on 2026-12-16: rent and food in November, food in December, pay in November. */
  async function household(extraCategories = 0) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 16, 12, 0, 0));
    cleanups.push(() => vi.useRealTimers());
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    const checking = (
      await t.call("post", "/api/accounts/manual").send({ name: "Checking", kind: "checking" })
    ).body.id as number;
    const category = async (name: string) =>
      (await t.call("post", "/api/categories").send({ name }).expect(201)).body.id as number;
    const add = (
      date: string,
      merchant: string,
      amountMinor: number,
      direction: "in" | "out",
      categoryId: number,
    ) =>
      t
        .call("post", "/api/transactions")
        .send({ accountId: checking, date, merchant, amountMinor, direction, categoryId })
        .expect(201);
    const food = await category("Food");
    const rent = await category("Rent");
    const income = await category("Income");
    await add("2026-11-01", "Landlord", 120_000, "out", rent);
    await add("2026-11-10", "Market", 10_000, "out", food);
    await add("2026-12-05", "Market", 4_000, "out", food);
    await add("2026-11-15", "ACME PAYROLL", 300_000, "in", income);
    for (let i = 1; i <= extraCategories; i++) {
      await add("2026-11-20", `Shop ${i}`, 1_000 * i, "out", await category(`Extra ${i}`));
    }
    return t;
  }

  it("spending by category for last month, biggest first", async () => {
    const t = await household();
    const { chart, summary } = buildChart(t.db, "spending_by_category", "last_month");
    assert.equal(chart.kind, "bars");
    assert.equal(chart.period.label, "last month");
    assert.ok(chart.kind === "bars");
    assert.deepEqual(
      chart.rows.map((r) => [r.label, r.valueMinor]),
      [
        ["Rent", 120_000],
        ["Food", 10_000],
      ],
    );
    assert.match(summary, /Rent: 1200\.00 USD/);
  });

  it("income against spending, by month, this year", async () => {
    const t = await household();
    const { chart } = buildChart(t.db, "income_vs_spending", "this_year");
    assert.ok(chart.kind === "columns");
    assert.deepEqual(
      chart.series.map((s) => s.label),
      ["Income", "Spending"],
    );
    const november = chart.groups.find((g) => g.label.startsWith("Nov"));
    assert.deepEqual(november?.values, [300_000, 130_000]);
  });

  it("keeps the top 10 and adds the rest up as Other", async () => {
    const t = await household(10); // 12 spending categories in November
    const { chart } = buildChart(t.db, "spending_by_category", "last_month");
    assert.ok(chart.kind === "bars");
    assert.equal(chart.rows.length, 11);
    // The two smallest: Extra 1 (10.00) and Extra 2 (20.00).
    assert.deepEqual(chart.rows.at(-1), { label: "Other", valueMinor: 3_000, color: null });
  });

  it("spending over time inside one month falls back to categories", async () => {
    const t = await household();
    const { chart } = buildChart(t.db, "spending_over_time", "last_month");
    assert.equal(chart.kind, "bars");
  });

  it("net worth over time is a line ending today", async () => {
    const t = await household();
    const { chart } = buildChart(t.db, "net_worth_over_time", undefined);
    assert.ok(chart.kind === "line");
    assert.equal(chart.period.to, "2026-12-16");
    assert.equal(chart.period.from, "2026-01-01");
  });

  it("an unknown kind is an error listing the kinds", async () => {
    const t = await household();
    assert.throws(
      () => buildChart(t.db, "pie_of_everything", "last_month"),
      /spending_by_category/,
    );
  });
});
