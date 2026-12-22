// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { today } from "../lib/period";
import { fakeBackend } from "../test/fakeBackend";
import type { Forecast, Scenario, ScenarioEffects } from "../types/planning";
import type { OutlookInputs, YearAhead } from "../types/planTools";
import { WhatIfPage } from "./WhatIfPage";

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const d = today();
const day = (date: string, balanceMinor: number) => ({
  date,
  balanceMinor,
  changeMinor: 0,
  events: [],
});
const forecast = (later: number): Forecast => ({
  currency: "USD",
  today: d,
  startBalanceMinor: 500_000,
  accountsCounted: 1,
  days: [day(d, 500_000), day("2999-01-01", later)],
  lowest: { date: "2999-01-01", balanceMinor: later },
  endBalanceMinor: later,
  capHoldBack: { included: false, totalMinor: 0, caps: [] },
});
const loan = {
  kind: "loan" as const,
  label: "Car loan",
  amountMinor: 3_000_000,
  aprBps: 650,
  termMonths: 60,
  firstPaymentDate: "2027-01-15",
  intoCash: false,
};
const scenario: Scenario = {
  id: 3,
  name: "New car",
  adjustments: [loan],
  skipped: 0,
  createdAt: "",
  updatedAt: "",
};
const month = (m: string, netMinor: number) => ({
  month: m,
  incomeMinor: 0,
  billsMinor: 0,
  capsMinor: 0,
  usualMinor: 0,
  netMinor,
  short: netMinor < 0,
  items: [],
});
const year = (net: number): YearAhead => ({
  currency: "USD",
  today: d,
  months: [month("2027-01", net), month("2027-02", net)],
});
const inputs: OutlookInputs = {
  currency: "USD",
  today: "2026-12-21",
  cashMinor: 500_000,
  investmentsMinor: 0,
  otherAssetsMinor: 0,
  debtMinor: 0,
  netWorthMinor: 500_000,
  monthlyIncomeMinor: 0,
  monthlySpendingMinor: 0,
  monthsAveraged: 0,
  debtBalances: [0],
  debtFreeMonths: 0,
  debtOutsidePlanMinor: 0,
  debtPaidInFullMinor: 0,
  debtPayments: { cardMinor: 0, loanMinor: 0 },
  goals: [],
};
const effects: ScenarioEffects = {
  scenario: { id: 3, name: "New car" },
  currency: "USD",
  today: d,
  months: Array.from({ length: 24 }, (_, k) => ({
    month: "",
    incomeMinor: 0,
    spendingMinor: k === 0 ? 0 : 58_699,
    loanOwedMinor: 3_000_000,
    items:
      k === 1
        ? [{ date: "2027-01-15", label: "Car loan: first payment", amountMinor: -58_699 }]
        : [],
  })),
  loans: [
    {
      label: "Car loan",
      amountMinor: 3_000_000,
      aprBps: 650,
      termMonths: 60,
      paymentMinor: 58_699,
      firstPaymentDate: "2027-01-15",
      lastPaymentDate: "2031-12-15",
      totalInterestMinor: 521_900,
      intoCash: false,
    },
  ],
  notCounted: [],
};

function routes(scenarios: Scenario[] = [scenario]) {
  return fakeBackend({
    "/forecast/scenarios": scenarios,
    [`/forecast/scenarios/3/compare?days=180&today=${d}`]: {
      scenario,
      base: forecast(400_000),
      alt: forecast(282_602),
      lowestChangeMinor: -117_398,
      endChangeMinor: -117_398,
      unmatched: [],
    },
    [`/year-ahead?today=${d}`]: year(50_000),
    [`/year-ahead?today=${d}&scenario=3`]: year(-8_699),
    [`/outlook?today=${d}`]: inputs,
    [`/forecast/scenarios/3/effects?months=720&today=${d}`]: effects,
  });
}

const show = () =>
  render(
    <MemoryRouter>
      <WhatIfPage />
    </MemoryRouter>,
  );

describe("What if page", () => {
  it("asks for a scenario when none is chosen, and reads nothing else", async () => {
    const calls = routes();
    show();
    expect(await screen.findByText("Pick a scenario, or make one.")).toBeTruthy();
    expect(calls.map((c) => c.path)).toEqual(["/forecast/scenarios"]);
  });

  it("follows a loan scenario from the next months to the years ahead", async () => {
    routes();
    const user = userEvent.setup();
    show();
    await screen.findByText("Pick a scenario, or make one.");
    await user.click(screen.getByRole("combobox", { name: "Scenario" }));
    await user.click(screen.getByRole("option", { name: "New car" }));
    expect(await screen.findByText("$586.99 a month")).toBeTruthy();
    expect(screen.getByText("For 5 years, until Dec 15, 2031")).toBeTruthy();
    // Lowest cash: $2,826.02 with the scenario, $1,173.98 lower than now.
    expect(screen.getByText("$1,173.98 lower than now")).toBeTruthy();
    // Left over over the twelve months: −$173.98 with the loan against $1,000.00 now.
    expect(screen.getByText("−$1,173.98 vs now")).toBeTruthy();
    expect(screen.getAllByText("−$586.99").length).toBeGreaterThan(0);
    expect(screen.getByText("Car loan: first payment")).toBeTruthy();
    expect(screen.getByText(/\$5,219\.00 of interest in all/)).toBeTruthy();
    // The choice is kept for the other planning pages.
    expect(window.sessionStorage.getItem("pf.whatIfScenario")).toBe("3");
  });
});
