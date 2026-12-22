import { afterEach, describe, expect, it } from "vitest";
import {
  loanPayment,
  loanSchedule,
  loanStartDate,
  owedOn,
  sameDayMonthsLater,
  totalInterest,
} from "./services/loan-math.js";
import type { ScenarioAdjustment } from "./services/scenario.service.js";
import { makeTestApp } from "./test-helpers.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const TODAY = "2026-10-09";

const CAR: Extract<ScenarioAdjustment, { kind: "loan" }> = {
  kind: "loan",
  label: "Car loan",
  amountMinor: 3_000_000,
  aprBps: 650,
  termMonths: 60,
  firstPaymentDate: "2026-11-15",
  intoCash: false,
};

describe("loan arithmetic", () => {
  it("works out the usual fixed monthly payment", () => {
    // $30,000 at 6.5% over five years: $586.99 a month.
    expect(loanPayment(3_000_000, 650, 60)).toBe(58_699);
    // No interest: the amount split evenly, rounded up to the cent.
    expect(loanPayment(1_000, 0, 7)).toBe(143);
    expect(loanPayment(0, 650, 60)).toBe(0);
  });

  it("pays the loan down to exactly zero on the last payment", () => {
    const s = loanSchedule(CAR);
    expect(s).toHaveLength(60);
    expect(s[0]).toEqual({
      date: "2026-11-15",
      paymentMinor: 58_699,
      interestMinor: 16_250,
      owedAfterMinor: 2_957_551,
    });
    expect(s.at(-1)!.owedAfterMinor).toBe(0);
    expect(s.at(-1)!.date).toBe("2031-10-15");
    const paid = s.reduce((n, p) => n + p.paymentMinor, 0);
    expect(paid - CAR.amountMinor).toBe(totalInterest(s));
  });

  it("keeps payment days on the same day, or the month's last day", () => {
    expect(sameDayMonthsLater("2027-01-31", 1)).toBe("2027-02-28");
    expect(sameDayMonthsLater("2027-01-31", -1)).toBe("2026-12-31");
    expect(loanStartDate("2026-11-15")).toBe("2026-10-15");
  });

  it("owes the whole amount from the day it is borrowed until the first payment", () => {
    const s = loanSchedule(CAR);
    expect(owedOn(CAR, s, "2026-10-14")).toBe(0);
    expect(owedOn(CAR, s, "2026-10-15")).toBe(3_000_000);
    expect(owedOn(CAR, s, "2026-11-15")).toBe(2_957_551);
    expect(owedOn(CAR, s, "2032-01-01")).toBe(0);
  });
});

async function setup() {
  const t = makeTestApp();
  cleanups.push(t.cleanup);
  await t
    .call("post", "/api/accounts/manual")
    .send({ name: "Checking", kind: "checking" })
    .expect(201);
  const save = async (adjustments: ScenarioAdjustment[]) =>
    (
      await t
        .call("post", "/api/forecast/scenarios")
        .send({ name: "New car", adjustments })
        .expect(201)
    ).body.id as number;
  return { t, save };
}

describe("a loan in a scenario", () => {
  it("takes its monthly payment out of the cash forecast from the first payment day", async () => {
    const { t, save } = await setup();
    const id = await save([CAR]);
    const res = await t
      .call("get", `/api/forecast/scenarios/${id}/compare?days=90&today=${TODAY}`)
      .expect(200);
    const payments = res.body.alt.days.flatMap(
      (d: { date: string; events: Array<{ label: string; amountMinor: number }> }) =>
        d.events.filter((e) => e.label === "Car loan payment").map((e) => [d.date, e.amountMinor]),
    );
    expect(payments).toEqual([
      ["2026-11-15", -58_699],
      ["2026-12-15", -58_699],
    ]);
    expect(res.body.endChangeMinor).toBe(-2 * 58_699);
    expect(res.body.unmatched).toEqual([]);
  });

  it("brings the money borrowed into the bank a month early only when asked", async () => {
    const { t, save } = await setup();
    const id = await save([{ ...CAR, label: "Personal loan", intoCash: true }]);
    const res = await t
      .call("get", `/api/forecast/scenarios/${id}/compare?days=40&today=${TODAY}`)
      .expect(200);
    const day = res.body.alt.days.find((d: { date: string }) => d.date === "2026-10-15");
    expect(day.events).toEqual([
      expect.objectContaining({ label: "Personal loan (borrowed)", amountMinor: 3_000_000 }),
    ]);
  });

  it("says a loan paid off before today changes nothing", async () => {
    const { t, save } = await setup();
    const id = await save([{ ...CAR, firstPaymentDate: "2020-01-15", termMonths: 12 }]);
    const res = await t
      .call("get", `/api/forecast/scenarios/${id}/compare?days=30&today=${TODAY}`)
      .expect(200);
    expect(res.body.unmatched).toEqual([0]);
  });

  it("refuses a loan with no term, a rate over 100% or an amount of zero", async () => {
    const { t } = await setup();
    for (const bad of [
      { ...CAR, termMonths: 0 },
      { ...CAR, aprBps: 10_001 },
      { ...CAR, amountMinor: 0 },
    ]) {
      await t
        .call("post", "/api/forecast/scenarios")
        .send({ name: "Bad", adjustments: [bad] })
        .expect(400);
    }
  });
});

describe("what a scenario changes month by month", () => {
  it("counts a loan's payments as spending and follows what is owed", async () => {
    const { t, save } = await setup();
    const id = await save([
      CAR,
      { kind: "goal", goalId: 1, forecast: null },
      { kind: "one_off", label: "Down payment", date: "2026-10-20", amountMinor: -500_000 },
    ]);
    const res = await t
      .call("get", `/api/forecast/scenarios/${id}/effects?months=72&today=${TODAY}`)
      .expect(200);
    const months = res.body.months as Array<{
      month: string;
      incomeMinor: number;
      spendingMinor: number;
      loanOwedMinor: number;
      items: Array<{ label: string }>;
    }>;
    expect(months).toHaveLength(72);
    expect(months[0]).toMatchObject({
      month: "2026-10",
      incomeMinor: 0,
      spendingMinor: 500_000,
      loanOwedMinor: 3_000_000,
    });
    expect(months[1]).toMatchObject({
      month: "2026-11",
      spendingMinor: 58_699,
      loanOwedMinor: 2_957_551,
    });
    // The last payment in October 2031, nothing after.
    expect(months[60]!.loanOwedMinor).toBe(0);
    expect(months[60]!.items.map((i) => i.label)).toContain("Car loan paid off");
    expect(months[61]!.spendingMinor).toBe(0);
    expect(res.body.loans).toEqual([
      expect.objectContaining({
        label: "Car loan",
        paymentMinor: 58_699,
        lastPaymentDate: "2031-10-15",
      }),
    ]);
    expect(res.body.notCounted).toEqual([{ index: 1, reason: "goal" }]);
    expect(res.body.scenario).toEqual({ id, name: "New car" });
  });

  it("counts a new regular amount only after today and until its end", async () => {
    const { t, save } = await setup();
    const id = await save([
      {
        kind: "recurring",
        label: "Side job",
        amountMinor: 40_000,
        cadence: "monthly",
        startDate: "2026-09-01",
        endDate: "2027-01-31",
      },
    ]);
    const res = await t
      .call("get", `/api/forecast/scenarios/${id}/effects?months=6&today=${TODAY}`)
      .expect(200);
    expect(res.body.months.map((m: { incomeMinor: number }) => m.incomeMinor)).toEqual([
      0, 40_000, 40_000, 40_000, 0, 0,
    ]);
  });

  it("lays a scenario over the year ahead", async () => {
    const { t, save } = await setup();
    const id = await save([CAR]);
    const base = (await t.call("get", `/api/year-ahead?today=${TODAY}`).expect(200)).body;
    const alt = (await t.call("get", `/api/year-ahead?today=${TODAY}&scenario=${id}`).expect(200))
      .body;
    expect(alt.months[0].billsMinor).toBe(base.months[0].billsMinor);
    expect(alt.months[1].billsMinor - base.months[1].billsMinor).toBe(58_699);
    expect(alt.months[1].netMinor - base.months[1].netMinor).toBe(-58_699);
    expect(alt.months[1].short).toBe(true);
    expect(alt.months[1].items).toEqual([
      {
        date: "2026-11-15",
        label: "Car loan: first payment",
        amountMinor: -58_699,
        kind: "scenario",
      },
    ]);
    await t.call("get", `/api/year-ahead?today=${TODAY}&scenario=999`).expect(404);
  });
});
