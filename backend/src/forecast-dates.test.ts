import { afterEach, describe, expect, it } from "vitest";
import { cashForecast, type Forecast } from "./services/forecast.service.js";
import { planDatesIn } from "./services/plan-dates.js";
import { nextAfter, recurringReport, seriesDatesIn } from "./services/recurring.service.js";
import { makeTestApp } from "./test-helpers.js";
import { localToday } from "./utils/dates.js";

/** The forecast on the days that matter: bills already due, today's date, repeating dates. */

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function setup() {
  const t = makeTestApp();
  cleanups.push(t.cleanup);
  const account = async (name: string, kind: string) =>
    (await t.call("post", "/api/accounts/manual").send({ name, kind }).expect(201)).body
      .id as number;
  const add = async (
    accountId: number,
    date: string,
    merchant: string,
    amountMinor: number,
    direction: "in" | "out" = "out",
  ) =>
    (
      await t
        .call("post", "/api/transactions")
        .send({ accountId, date, merchant, amountMinor, direction })
        .expect(201)
    ).body.id as number;
  return { t, account, add };
}

/** A card whose statement closed Sep 25 (due Oct 20) with 200.00 left to pay, and checking. */
async function wallet() {
  const s = await setup();
  const card = await s.account("Visa", "credit_card");
  const checking = await s.account("Checking", "checking");
  await s.add(checking, "2026-09-01", "Paycheck", 100_000, "in");
  await s.add(card, "2026-09-20", "Groceries Store", 30_000);
  await s.add(card, "2026-10-01", "Hardware Store", 5_000);
  await s.add(card, "2026-10-05", "PAYMENT - THANK YOU", 10_000, "in");
  await s.add(checking, "2026-10-05", "ONLINE PMT VISA", 10_000);
  await s.t
    .call("put", `/api/accounts/${card}/bill`)
    .send({ closingDay: 25, dueDay: 20 })
    .expect(200);
  return { ...s, card, checking };
}

/** Every event in the forecast as [day, label, amount]. */
const eventsOf = (f: Forecast) =>
  f.days.flatMap((d) => d.events.map((e) => [d.date, e.label, e.amountMinor] as const));

describe("bills already due and not paid", () => {
  it("counts a card bill due today, unpaid, on the first day ahead", async () => {
    const { t } = await wallet();
    const f = cashForecast(t.db, { today: "2026-10-20", days: 30 });
    const tomorrow = f.days.find((d) => d.date === "2026-10-21")!;
    expect(tomorrow.events).toContainEqual(
      expect.objectContaining({
        label: "Visa bill (due today)",
        amountMinor: -20_000,
        source: "card_bill",
        dueOn: "2026-10-20",
      }),
    );
    expect(tomorrow.balanceMinor).toBe(f.startBalanceMinor - 20_000);
    // Today's line is still what is in the bank.
    expect(f.days[0]).toMatchObject({ date: "2026-10-20", changeMinor: 0 });
  });

  it("keeps an overdue card bill in the forecast until it is paid", async () => {
    const { t, add, card, checking } = await wallet();
    const late = cashForecast(t.db, { today: "2026-10-23", days: 30 });
    expect(eventsOf(late)).toContainEqual(["2026-10-24", "Visa bill (overdue)", -20_000]);
    expect(late.lowest.balanceMinor).toBeLessThanOrEqual(late.startBalanceMinor - 20_000);

    // Paid: nothing is left of that statement, so nothing more is taken off.
    await add(card, "2026-10-23", "PAYMENT - THANK YOU", 20_000, "in");
    await add(checking, "2026-10-23", "ONLINE PMT VISA", 20_000);
    const paid = cashForecast(t.db, { today: "2026-10-23", days: 30 });
    expect(eventsOf(paid).some(([, label]) => label === "Visa bill (overdue)")).toBe(false);
  });

  it("counts a recurring charge that is late, but not a late deposit", async () => {
    const { t, account, add } = await setup();
    const checking = await account("Checking", "checking");
    for (const month of ["06", "07", "08", "09"]) {
      await add(checking, `2026-${month}-01`, "ACME PAYROLL", 300_000, "in");
      await add(checking, `2026-${month}-03`, "City Apartments", 150_000);
    }
    // October's rent (due the 3rd) and pay (due the 1st) have not come through by the 9th.
    const f = cashForecast(t.db, { today: "2026-10-09", days: 60 });
    const events = eventsOf(f);
    expect(events).toContainEqual(["2026-10-10", "City Apartments (overdue)", -150_000]);
    expect(f.days.find((d) => d.date === "2026-10-10")!.events[0]).toMatchObject({
      source: "recurring",
      dueOn: "2026-10-03",
    });
    expect(events.filter(([, label]) => label.startsWith("ACME PAYROLL"))).toEqual([
      ["2026-11-01", "ACME PAYROLL", 300_000],
      ["2026-12-01", "ACME PAYROLL", 300_000],
    ]);
    // The next ones stay on their own days.
    expect(events).toContainEqual(["2026-11-03", "City Apartments", -150_000]);

    // Due today, not posted yet: counted tomorrow, money in as well as out.
    const onTheDay = eventsOf(cashForecast(t.db, { today: "2026-10-01", days: 30 }));
    expect(onTheDay).toContainEqual(["2026-10-02", "ACME PAYROLL (due today)", 300_000]);
    expect(onTheDay).toContainEqual(["2026-10-03", "City Apartments", -150_000]);
  });

  it("counts an expected transaction due today on the first day ahead", async () => {
    const { t, account } = await setup();
    const checking = await account("Checking", "checking");
    await t
      .call("post", "/api/planned")
      .send({
        merchant: "Dentist",
        amountMinor: 12_000,
        direction: "out",
        accountId: checking,
        startDate: "2026-10-09",
        frequency: "once",
      })
      .expect(201);
    const f = cashForecast(t.db, { today: "2026-10-09", days: 30 });
    expect(eventsOf(f)).toContainEqual(["2026-10-10", "Dentist (due today)", -12_000]);
    // A day later it is no longer counted: the app cannot tell whether it was paid.
    expect(eventsOf(cashForecast(t.db, { today: "2026-10-10", days: 30 }))).toEqual([]);
  });
});

describe("today's date", () => {
  it("is the local date, not the UTC one", () => {
    // Built in the machine's own time zone, so this holds wherever the tests run.
    expect(localToday(new Date(2026, 11, 13, 20, 30))).toBe("2026-12-13");
    expect(localToday(new Date(2026, 11, 13, 23, 59))).toBe("2026-12-13");
    expect(localToday(new Date(2027, 0, 1, 0, 5))).toBe("2027-01-01");
  });

  it("is what the forecast uses when no day is given", async () => {
    const { t } = await setup();
    expect(cashForecast(t.db).today).toBe(localToday());
  });
});

describe("dates that repeat", () => {
  it("keeps a monthly date on its day after a short month", () => {
    expect(seriesDatesIn("2026-08-31", "monthly", "2026-09-01", "2027-03-31")).toEqual([
      "2026-09-30",
      "2026-10-31",
      "2026-11-30",
      "2026-12-31",
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
    ]);
  });

  it("keeps twice-a-month dates on the two days seen", () => {
    expect(nextAfter("2026-11-15", "semimonthly", "2026-06-01")).toBe("2026-12-01");
    expect(nextAfter("2026-11-01", "semimonthly", "2026-06-15")).toBe("2026-11-15");
    // Without a second day to go by: half a month from the last one.
    expect(nextAfter("2026-11-01", "semimonthly")).toBe("2026-11-16");
    expect(
      seriesDatesIn("2026-09-15", "semimonthly", "2026-09-16", "2026-11-30", "2026-06-01"),
    ).toEqual(["2026-10-01", "2026-10-15", "2026-11-01", "2026-11-15"]);
  });

  it("forecasts a bill on the 31st on the last day of each month", async () => {
    const { t, account, add } = await setup();
    const checking = await account("Checking", "checking");
    await add(checking, "2026-05-01", "Paycheck", 500_000, "in");
    for (const day of ["2026-05-31", "2026-06-30", "2026-07-31", "2026-08-31"]) {
      await add(checking, day, "Gym Club", 5_000);
    }
    const f = cashForecast(t.db, { today: "2026-09-05", days: 150 });
    const gym = eventsOf(f)
      .filter(([, label]) => label === "Gym Club")
      .map(([day]) => day);
    expect(gym).toEqual(["2026-09-30", "2026-10-31", "2026-11-30", "2026-12-31", "2027-01-31"]);
  });

  it("forecasts pay on the 1st and the 15th on those days, as the month plan does", async () => {
    const { t, account, add } = await setup();
    const checking = await account("Checking", "checking");
    for (const month of ["06", "07", "08", "09"]) {
      await add(checking, `2026-${month}-01`, "State Payroll", 200_000, "in");
      await add(checking, `2026-${month}-15`, "State Payroll", 200_000, "in");
    }
    const f = cashForecast(t.db, { today: "2026-09-20", days: 60 });
    const pay = eventsOf(f)
      .filter(([, label]) => label === "State Payroll")
      .map(([day]) => day);
    expect(pay).toEqual(["2026-10-01", "2026-10-15", "2026-11-01", "2026-11-15"]);

    const series = recurringReport(t.db, { today: "2026-09-20" }).series.find(
      (s) => s.merchant === "State Payroll",
    )!;
    expect(series).toMatchObject({ cadence: "semimonthly", nextExpected: "2026-10-01" });
    expect(planDatesIn({ ...series, stopOn: null }, "2026-10-01", "2026-11-30")).toEqual(pay);
  });
});
