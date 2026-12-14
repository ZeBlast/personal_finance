import { afterEach, describe, expect, it } from "vitest";
import { planPayment, type PaymentPlan } from "./services/debt.service.js";
import { cashForecast, revolvingPayments, type Forecast } from "./services/forecast.service.js";
import { makeTestApp } from "./test-helpers.js";

/** Each card's payment plan, which the cash forecast and the debt payoff plan both follow. */

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const full: PaymentPlan = { kind: "full", fixedMinor: null };
const minimum: PaymentPlan = { kind: "minimum", fixedMinor: null };
const fixed = (fixedMinor: number): PaymentPlan => ({ kind: "fixed", fixedMinor });

describe("what a plan pays toward a statement", () => {
  it("pays all of it, the minimum, or the set amount (at least the minimum)", () => {
    expect(planPayment(full, 50_000, 3_500)).toBe(50_000);
    expect(planPayment(minimum, 50_000, 3_500)).toBe(3_500);
    expect(planPayment(fixed(20_000), 50_000, 3_500)).toBe(20_000);
    expect(planPayment(fixed(1_000), 50_000, 3_500)).toBe(3_500);
  });

  it("never pays more than the statement, or anything on nothing owed", () => {
    expect(planPayment(minimum, 2_000, 3_500)).toBe(2_000);
    expect(planPayment(fixed(20_000), 5_000, 3_500)).toBe(5_000);
    expect(planPayment(minimum, 0, 3_500)).toBe(0);
    expect(planPayment(full, -1_000, 3_500)).toBe(0);
  });
});

describe("payments on a card that carries a balance", () => {
  const card = {
    plan: minimum,
    aprBps: 2400,
    minimumMinor: 3_500,
    balanceMinor: 25_000,
    statement: { dueOn: "2026-10-20", balanceMinor: 30_000, paidMinor: 0 },
    dues: ["2026-11-20", "2026-12-20", "2027-01-20"],
    charges: new Map<string, number>(),
  };

  it("pays the minimum on each due day, with interest on what is carried", () => {
    expect(revolvingPayments(card, "2026-10-10", "2026-12-31")).toEqual([
      { date: "2026-10-20", amountMinor: 3_500 },
      { date: "2026-11-20", amountMinor: 3_500 },
      { date: "2026-12-20", amountMinor: 3_500 },
    ]);
  });

  it("counts only what the latest statement still asks for once part is paid", () => {
    const paid = { ...card, statement: { ...card.statement, paidMinor: 2_000 } };
    expect(revolvingPayments(paid, "2026-10-10", "2026-10-31")).toEqual([
      { date: "2026-10-20", amountMinor: 1_500 },
    ]);
    const enough = { ...card, statement: { ...card.statement, paidMinor: 5_000 } };
    expect(revolvingPayments(enough, "2026-10-10", "2026-10-31")).toEqual([]);
  });

  it("counts a payment due today or earlier on the first day ahead", () => {
    expect(revolvingPayments(card, "2026-10-22", "2026-10-31")).toEqual([
      { date: "2026-10-23", amountMinor: 3_500, dueOn: "2026-10-20" },
    ]);
  });

  it("adds charges ahead to what is owed, and stops once it is paid off", () => {
    // $150 a month against $250 owed and $100 more charged in the first cycle, no interest.
    const set = {
      ...card,
      plan: fixed(15_000),
      aprBps: null,
      balanceMinor: 25_000,
      statement: { dueOn: "2026-10-20", balanceMinor: 15_000, paidMinor: 15_000 },
      charges: new Map([["2026-11-20", 10_000]]),
    };
    expect(revolvingPayments(set, "2026-10-10", "2027-01-31")).toEqual([
      { date: "2026-11-20", amountMinor: 15_000 },
      { date: "2026-12-20", amountMinor: 15_000 },
      { date: "2027-01-20", amountMinor: 5_000 },
    ]);
  });
});

async function setup() {
  const t = makeTestApp();
  cleanups.push(t.cleanup);
  const account = async (name: string, kind: string) =>
    (await t.call("post", "/api/accounts/manual").send({ name, kind }).expect(201)).body
      .id as number;
  const add = (
    accountId: number,
    date: string,
    merchant: string,
    amountMinor: number,
    direction: "in" | "out" = "out",
  ) =>
    t
      .call("post", "/api/transactions")
      .send({ accountId, date, merchant, amountMinor, direction })
      .expect(201);
  const card = await account("Visa", "credit_card");
  const checking = await account("Checking", "checking");
  await add(checking, "2026-09-01", "Paycheck", 100_000, "in");
  // The statement that closed Sep 25 (due Oct 20) holds $300; $100 of it is paid, $50 charged since.
  await add(card, "2026-09-20", "Groceries Store", 30_000);
  await add(card, "2026-10-01", "Hardware Store", 5_000);
  await add(card, "2026-10-05", "PAYMENT - THANK YOU", 10_000, "in");
  await add(checking, "2026-10-05", "ONLINE PMT VISA", 10_000);
  await t
    .call("put", `/api/accounts/${card}/bill`)
    .send({ closingDay: 25, dueDay: 20, minimumMinor: 3_500 })
    .expect(200);
  await t.call("put", `/api/debt/${card}`).send({ aprBps: 2400 }).expect(200);
  return { t, card, checking };
}

const billEvents = (f: Forecast) =>
  f.days.flatMap((d) =>
    d.events.filter((e) => e.source === "card_bill").map((e) => [d.date, e.label, e.amountMinor]),
  );

describe("a card's payment plan in the forecast and the debt plan", () => {
  const today = "2026-10-10";

  it("starts paid in full: the forecast takes each statement, and the debt plan leaves it out", async () => {
    const { t, card } = await setup();
    const bill = (await t.call("get", "/api/bills").expect(200)).body.find(
      (b: { accountId: number }) => b.accountId === card,
    );
    expect(bill.paymentPlan).toEqual(full);
    expect(billEvents(cashForecast(t.db, { today, days: 60 }))).toEqual([
      ["2026-10-20", "Visa bill", -20_000],
      ["2026-11-20", "Visa bill (so far)", -5_000],
    ]);
    const debt = (await t.call("get", "/api/debt").expect(200)).body;
    expect(debt.paidInFull).toEqual(["Visa"]);
    expect(debt.missingRate).toEqual([]);
    expect(debt.plan.debts).toEqual([]);
    expect(debt.debts[0]).toMatchObject({ inPlan: false, paymentPlan: full });
  });

  it("pays the minimum in both, the same amount each month", async () => {
    const { t, card } = await setup();
    await t.call("put", `/api/accounts/${card}/payment-plan`).send({ kind: "minimum" }).expect(200);
    // What is already paid toward the latest statement covers its minimum, so the next is November.
    expect(billEvents(cashForecast(t.db, { today, days: 90 }))).toEqual([
      ["2026-11-20", "Visa minimum payment", -3_500],
      ["2026-12-20", "Visa minimum payment", -3_500],
    ]);
    const debt = (await t.call("get", "/api/debt").expect(200)).body;
    expect(debt.debts[0]).toMatchObject({
      inPlan: true,
      minimumMinor: 3_500,
      minimumEstimated: false,
      paymentMinor: 3_500,
    });
    expect(debt.plan.debts.map((d: { name: string }) => d.name)).toEqual(["Visa"]);
    expect(debt.minimumsOnly.monthlyPaymentMinor).toBe(3_500);
  });

  it("pays a set amount in both, until the card is paid off", async () => {
    const { t, card } = await setup();
    const res = await t
      .call("put", `/api/accounts/${card}/payment-plan`)
      .send({ kind: "fixed", fixedMinor: 15_000 })
      .expect(200);
    expect(res.body.paymentPlan).toEqual(fixed(15_000));
    // $50 more toward the latest statement, then $150 a month with 2% a month on what is carried.
    expect(billEvents(cashForecast(t.db, { today, days: 90 }))).toEqual([
      ["2026-10-20", "Visa payment", -5_000],
      ["2026-11-20", "Visa payment", -15_000],
      ["2026-12-20", "Visa payment", -5_406],
    ]);
    const debt = (await t.call("get", "/api/debt").expect(200)).body;
    expect(debt.debts[0]).toMatchObject({ inPlan: true, paymentMinor: 15_000 });
    expect(debt.minimumsOnly.monthlyPaymentMinor).toBe(15_000);
  });

  it("goes back to paying in full, and forgets the set amount", async () => {
    const { t, card } = await setup();
    await t
      .call("put", `/api/accounts/${card}/payment-plan`)
      .send({ kind: "fixed", fixedMinor: 15_000 })
      .expect(200);
    const res = await t
      .call("put", `/api/accounts/${card}/payment-plan`)
      .send({ kind: "full" })
      .expect(200);
    expect(res.body.paymentPlan).toEqual(full);
    expect(billEvents(cashForecast(t.db, { today, days: 60 }))[0]).toEqual([
      "2026-10-20",
      "Visa bill",
      -20_000,
    ]);
  });

  it("needs an amount for a set amount, and a credit card", async () => {
    const { t, card, checking } = await setup();
    await t.call("put", `/api/accounts/${card}/payment-plan`).send({ kind: "fixed" }).expect(400);
    await t
      .call("put", `/api/accounts/${card}/payment-plan`)
      .send({ kind: "fixed", fixedMinor: 0 })
      .expect(400);
    await t
      .call("put", `/api/accounts/${card}/payment-plan`)
      .send({ kind: "sometimes" })
      .expect(400);
    await t
      .call("put", `/api/accounts/${checking}/payment-plan`)
      .send({ kind: "minimum" })
      .expect(400);
    await t.call("put", `/api/accounts/9999/payment-plan`).send({ kind: "minimum" }).expect(404);
  });
});
