import { describe, expect, it } from "vitest";
import type { OutlookInputs } from "../types/planTools";
import { defaultSaving, projectOutlook } from "./outlook";

const inputs = (over: Partial<OutlookInputs>): OutlookInputs => ({
  currency: "USD",
  today: "2026-10-09",
  cashMinor: 0,
  investmentsMinor: 0,
  otherAssetsMinor: 0,
  debtMinor: 0,
  netWorthMinor: 0,
  monthlyIncomeMinor: 0,
  monthlySpendingMinor: 0,
  monthsAveraged: 0,
  debtBalances: [0],
  debtFreeMonths: 0,
  debtOutsidePlanMinor: 0,
  debtPaidInFullMinor: 0,
  debtPayments: { cardMinor: 0, loanMinor: 0 },
  goals: [],
  ...over,
});
const opts = { years: 1, savingPerMonthMinor: 0, rates: [0.05, 0.05, 0.05] as const, multiple: 25 };

describe("projectOutlook", () => {
  it("grows investments by the rate each year", () => {
    const p = projectOutlook(inputs({ investmentsMinor: 100_000 }), opts);
    expect(p.points).toHaveLength(2);
    expect(p.points[0]).toMatchObject({ year: 2026, mid: 100_000 });
    expect(p.points[1]).toMatchObject({ year: 2027, mid: 105_000 });
  });

  it("adds a year of saving", () => {
    const p = projectOutlook(inputs({ investmentsMinor: 100_000 }), {
      ...opts,
      savingPerMonthMinor: 1_000,
      rates: [0, 0, 0],
    });
    expect(p.points[1]!.mid).toBe(112_000);
  });

  it("keeps the three rates apart, low to high", () => {
    const p = projectOutlook(inputs({ investmentsMinor: 100_000 }), {
      ...opts,
      rates: [0.03, 0.05, 0.07],
    });
    expect(p.points[1]).toMatchObject({ low: 103_000, mid: 105_000, high: 107_000 });
  });

  it("takes debt off as the payoff plan pays it down", () => {
    const balances = Array.from({ length: 25 }, (_, m) => Math.max(0, 24_000 - m * 1_000));
    const p = projectOutlook(
      inputs({ cashMinor: 50_000, debtBalances: balances, debtFreeMonths: 24 }),
      { ...opts, years: 3 },
    );
    expect(p.points.map((x) => x.mid)).toEqual([26_000, 38_000, 50_000, 50_000]);
    expect(p.debtFreeYear).toBe(2);
  });

  it("finds when savings reach the work-optional number", () => {
    const p = projectOutlook(
      inputs({ investmentsMinor: 300_000, monthlySpendingMinor: 1_000 }),
      opts,
    );
    expect(p.workOptionalYear).toBe(0);
    const later = projectOutlook(
      inputs({ investmentsMinor: 100_000, monthlySpendingMinor: 1_000 }),
      { ...opts, years: 30 },
    );
    // 100,000 at 5% passes 300,000 in the 23rd year.
    expect(later.workOptionalYear).toBe(23);
  });

  it("has no work-optional year without spending, and no debt-free year when payments never catch up", () => {
    const p = projectOutlook(inputs({ debtFreeMonths: null }), opts);
    expect(p.workOptionalYear).toBeNull();
    expect(p.debtFreeYear).toBeNull();
  });
});

describe("projectOutlook, after review", () => {
  it("keeps debt the plan leaves out, and has no debt-free year while it is there", () => {
    const p = projectOutlook(
      inputs({ cashMinor: 50_000, debtMinor: 30_000, debtOutsidePlanMinor: 30_000 }),
      { ...opts, years: 2 },
    );
    expect(p.points.map((x) => x.mid)).toEqual([20_000, 20_000, 20_000]);
    expect(p.debtFreeYear).toBeNull();
  });

  it("takes off what is owed on cards paid in full, without counting it as lasting debt", () => {
    const p = projectOutlook(
      inputs({ cashMinor: 50_000, debtMinor: 30_000, debtPaidInFullMinor: 30_000 }),
      { ...opts, years: 2 },
    );
    expect(p.points.map((x) => x.mid)).toEqual([20_000, 20_000, 20_000]);
    expect(p.debtFreeYear).toBe(0);
  });

  it("saves only what card payments leave, until the cards are paid off", () => {
    // 24,000 on cards paid 2,000 a month: gone after a year.
    const balances = Array.from({ length: 13 }, (_, m) => 24_000 - m * 2_000);
    const p = projectOutlook(
      inputs({
        debtMinor: 24_000,
        debtBalances: balances,
        debtFreeMonths: 12,
        debtPayments: { cardMinor: 2_000, loanMinor: 0 },
      }),
      { ...opts, years: 2, savingPerMonthMinor: 5_000, rates: [0, 0, 0] },
    );
    // Year 1: 3,000 a month invested, debt to 0; year 2: all 5,000.
    expect(p.points.map((x) => x.mid)).toEqual([-24_000, 36_000, 96_000]);
  });

  it("adds loan payments to saving once the loans are paid off", () => {
    const p = projectOutlook(
      inputs({
        debtBalances: [0],
        debtFreeMonths: 0,
        debtPayments: { cardMinor: 0, loanMinor: 500 },
      }),
      { ...opts, savingPerMonthMinor: 1_000, rates: [0, 0, 0] },
    );
    expect(p.points[1]!.mid).toBe(18_000);
  });
});

describe("defaultSaving", () => {
  it("is income less spending, never below zero", () => {
    expect(
      defaultSaving(inputs({ monthlyIncomeMinor: 300_000, monthlySpendingMinor: 250_000 })),
    ).toBe(50_000);
    expect(defaultSaving(inputs({ monthlyIncomeMinor: 1, monthlySpendingMinor: 5 }))).toBe(0);
  });

  it("lays a scenario's yearly money and loan balance over the projection", () => {
    // A loan of $1,000 owed now, $100 a month out for the first year, then paid off.
    const months = Array.from({ length: 24 }, (_, m) => ({
      month: "",
      incomeMinor: 0,
      spendingMinor: m < 12 ? 10_000 : 0,
      loanOwedMinor: m < 12 ? 100_000 - m * 8_000 : 0,
      items: [],
    }));
    const base = projectOutlook(inputs({ investmentsMinor: 500_000 }), {
      ...opts,
      years: 2,
      rates: [0, 0, 0],
    });
    const alt = projectOutlook(
      inputs({ investmentsMinor: 500_000 }),
      { ...opts, years: 2, rates: [0, 0, 0] },
      { months },
    );
    // Now: the loan is owed. A year on: $1,200 of payments have gone out, and nothing is owed.
    expect(alt.points[0]!.mid - base.points[0]!.mid).toBe(-100_000);
    expect(alt.points[1]!.mid - base.points[1]!.mid).toBe(-120_000);
    expect(alt.points[2]!.mid - base.points[2]!.mid).toBe(-120_000);
  });
});
