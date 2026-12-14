// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBackend } from "../../test/fakeBackend";
import type { Budget } from "../../types/analytics";
import type { Forecast, ForecastEvent } from "../../types/planning";
import { TodayView } from "./TodayView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Monday 14 December 2026, 9 in the morning, local time. */
const NOW = new Date(2026, 11, 14, 9, 0);
const CAPS = "/budgets?month=2026-12&today=2026-12-14";
const FORECAST = "/forecast?days=14";
const BRIEF = "/brief?bufferMinor=0";

const brief = (over: Record<string, unknown> = {}) => ({
  currency: "USD",
  today: "2026-12-14",
  cashMinor: 250_000,
  accountsCounted: 2,
  nextIncome: {
    date: "2026-12-18",
    label: "Payroll",
    amountMinor: 210_000,
    key: "p",
    chosen: false,
  },
  incomeOptions: [],
  incomeChoiceMissing: false,
  until: "2026-12-18",
  obligations: [],
  obligationsMinor: 0,
  lowest: { date: "2026-12-17", balanceMinor: 120_000 },
  reservedMinor: 0,
  reservedFor: [],
  bufferMinor: 0,
  safeToSpendMinor: 84_250,
  shortMinor: 0,
  perDayMinor: 21_062,
  spentYesterdayMinor: 4_310,
  spentThisMonthMinor: 98_000,
  staleAccounts: [],
  missingAccounts: [],
  capHoldBack: { included: false, inWindowMinor: 0 },
  ...over,
});

const day = (i: number, balanceMinor: number, events: ForecastEvent[] = []) => {
  const d = new Date(2026, 11, 14 + i);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { date, balanceMinor, changeMinor: 0, events };
};

const forecast = (over: Partial<Forecast> = {}): Forecast => ({
  currency: "USD",
  today: "2026-12-14",
  startBalanceMinor: 250_000,
  accountsCounted: 2,
  days: [
    day(0, 250_000),
    day(1, 250_000),
    day(2, 160_000, [{ label: "Rent", amountMinor: -90_000, source: "recurring" }]),
    day(3, 120_000, [
      { label: "Visa (overdue)", amountMinor: -40_000, source: "card_bill", dueOn: "2026-12-10" },
    ]),
    day(4, 330_000, [{ label: "Payroll", amountMinor: 210_000, source: "expected" }]),
    ...Array.from({ length: 10 }, (_, i) => day(5 + i, 330_000)),
  ],
  lowest: { date: "2026-12-17", balanceMinor: 120_000 },
  endBalanceMinor: 330_000,
  capHoldBack: { included: false, totalMinor: 0, caps: [] },
  ...over,
});

const cap = (categoryId: number, categoryName: string, over: Partial<Budget> = {}): Budget =>
  ({
    id: categoryId,
    categoryId,
    categoryName,
    categoryColor: null,
    parentId: null,
    amountMinor: 40_000,
    availableMinor: 40_000,
    spentMinor: 10_000,
    remainingMinor: 30_000,
    percentUsed: 25,
    status: "ok",
    expectedMinor: 18_000,
    projectedMinor: null,
    ...over,
  }) as Budget;

const capsMonth = (budgets: Budget[]) => ({
  month: "2026-12",
  budgets,
  totals: { budgetedMinor: 0, spentMinor: 0, remainingMinor: 0 },
  unbudgetedSpendingMinor: 0,
});

function show(routes: Record<string, unknown> = {}) {
  fakeBackend({
    [BRIEF]: brief(),
    [FORECAST]: forecast(),
    [CAPS]: capsMonth([
      cap(1, "Groceries", { status: "risk", percentUsed: 70, spentMinor: 28_000 }),
      cap(2, "Dining out", { status: "over", percentUsed: 130, spentMinor: 52_000 }),
      cap(3, "Fun"),
    ]),
    "/nav/badges": {},
    ...routes,
  });
  return render(
    <MemoryRouter>
      <TodayView now={NOW} />
    </MemoryRouter>,
  );
}

describe("Today", () => {
  it("greets you and leads with what is safe to spend until the next pay", async () => {
    show();
    screen.getByText("Good morning. It is Monday, December 14.");
    await screen.findByText("$842.50");
    screen.getByText(/safe to spend until Dec 18, 2026, when Payroll brings \$2,100\.00/);
    screen.getByText(/about \$210\.62 a day/);
    screen.getByText(/Spent yesterday \$43\.10/);
  });

  it("says what needs you, or that nothing does", async () => {
    show();
    await screen.findByRole("link", { name: "1 spending cap is over" });
    screen.getByRole("link", { name: "1 spending cap is heading over" });
    cleanup();
    show({ [CAPS]: capsMonth([cap(3, "Fun")]) });
    await screen.findByText("Nothing needs you right now.");
  });

  it("shows a bucket for each cap, the ones that need attention first", async () => {
    show();
    const caps = await screen.findByRole("region", { name: "Spending caps this month" });
    const buckets = await within(caps).findAllByRole("meter");
    expect(buckets.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Dining out spending bucket",
      "Groceries spending bucket",
      "Fun spending bucket",
    ]);
    within(caps).getByText("$520.00 of $400.00");
    within(caps).getByText("18 days left in the month");
  });

  it("links to the rest when there are more caps than fit", async () => {
    show({
      [CAPS]: capsMonth(Array.from({ length: 8 }, (_, i) => cap(i + 1, `Cap ${i + 1}`))),
    });
    const more = await screen.findByRole("link", { name: "2 more caps" });
    expect(more.getAttribute("href")).toBe("/planning/budgets");
    expect(screen.getAllByRole("meter")).toHaveLength(6);
  });

  it("offers to set a cap when there is none", async () => {
    show({ [CAPS]: capsMonth([]) });
    const link = await screen.findByRole("link", { name: "Set a cap" });
    expect(link.getAttribute("href")).toBe("/planning/budgets");
  });

  it("lays out the next two weeks, opening on the first day with a bill", async () => {
    show();
    const weeks = await screen.findByRole("region", { name: "The next two weeks" });
    expect(within(weeks).getAllByRole("listitem").length).toBeGreaterThanOrEqual(14);
    within(weeks).getByText(/^2 bills, \$1,300\.00 going out, \$2,100\.00 coming in/);
    within(weeks).getByText(/1 is already due/);
    const rent = within(weeks).getByRole("button", { pressed: true });
    expect(rent.getAttribute("aria-label")).toMatch(/^Wednesday, December 16: ends at \$1,600\.00/);
    within(weeks).getByRole("heading", { name: "Wednesday, December 16" });
    within(weeks).getByText("−$900.00");
  });

  it("lists a chosen day's bills and marks the low point", async () => {
    show();
    const weeks = await screen.findByRole("region", { name: "The next two weeks" });
    await userEvent.click(within(weeks).getByRole("button", { name: /^Thursday, December 17/ }));
    within(weeks).getByRole("heading", { name: "Thursday, December 17" });
    within(weeks).getByText("Visa (overdue)");
    within(weeks).getByText(/Ends the day at \$1,200\.00 · the lowest point/);
    within(weeks).getByText("card bill");
  });

  it("says so when cash never dips in the two weeks", async () => {
    show({
      [FORECAST]: forecast({
        days: Array.from({ length: 14 }, (_, i) => day(i, 250_000)),
        lowest: { date: "2026-12-14", balanceMinor: 250_000 },
      }),
    });
    await screen.findByText(/No bills expected\. Cash stays at or above today's \$2,500\.00\./);
    expect(screen.queryByText("Low")).toBeNull();
  });

  it("asks for an account before there is anything to count", async () => {
    show({
      [BRIEF]: brief({ accountsCounted: 0 }),
      [FORECAST]: forecast({ accountsCounted: 0 }),
    });
    const links = await screen.findAllByRole("link", { name: "Add an account" });
    expect(links).toHaveLength(2);
  });
});
