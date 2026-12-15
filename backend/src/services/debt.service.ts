import { eq } from "drizzle-orm";
import { accounts, cardBills, debtTerms } from "../../../drizzle/schema.js";
import type { AppDb } from "../db/client.js";
import { AppError, notFound } from "../utils/errors.js";
import { listAccounts } from "./account.service.js";
import { getSettings } from "./settings.service.js";

/**
 * Debt payoff: the cards and loans with what they owe, their interest rate and minimum payment,
 * and a month-by-month plan of paying them off with something extra each month.
 *
 * The plan pays every minimum, then puts the extra on one debt at a time: the highest rate first
 * (avalanche, the least interest) or the smallest balance first (snowball, the quickest wins). A
 * paid-off debt's minimum joins the extra, so the monthly total stays the same throughout.
 *
 * Each card has a payment plan, which the cash forecast follows too, so the two agree: paid in full
 * each month (no interest and no debt to plan, so the card is left out of the plan), the minimum,
 * or a set amount (at least the minimum). A card's monthly payment in the plan is what its plan
 * pays; a loan's is its minimum.
 */

export const PAYMENT_PLANS = ["full", "minimum", "fixed"] as const;
export type PaymentPlanKind = (typeof PAYMENT_PLANS)[number];

export interface PaymentPlan {
  kind: PaymentPlanKind;
  /** For `fixed`: the amount paid each month. Null otherwise. */
  fixedMinor: number | null;
}

/**
 * What a card's plan pays toward a statement: all of it, the minimum, or the set amount (never less
 * than the minimum, never more than the statement). Pure.
 */
export function planPayment(
  plan: PaymentPlan,
  statementMinor: number,
  minimumMinor: number,
): number {
  if (statementMinor <= 0) return 0;
  if (plan.kind === "full") return statementMinor;
  const monthly =
    plan.kind === "fixed" ? Math.max(plan.fixedMinor ?? 0, minimumMinor) : minimumMinor;
  return Math.min(statementMinor, monthly);
}

/** A credit card's plan and the terms its payments are worked out from. */
export interface CardTerms {
  plan: PaymentPlan;
  /** Null until the user enters the rate. */
  aprBps: number | null;
  /**
   * The monthly minimum: entered on Debt payoff, else the one entered with the card's bill, else
   * estimated from what is owed now.
   */
  minimumMinor: number;
  minimumEstimated: boolean;
}

/** Every credit card's payment plan and terms, by account. */
export function cardTerms(db: AppDb): Map<number, CardTerms> {
  const terms = new Map(
    db
      .select()
      .from(debtTerms)
      .all()
      .map((t) => [t.accountId, t]),
  );
  const billMinimums = new Map(
    db
      .select({ accountId: cardBills.accountId, minimumMinor: cardBills.minimumMinor })
      .from(cardBills)
      .all()
      .map((b) => [b.accountId, b.minimumMinor]),
  );
  const cards = db
    .select({
      id: accounts.id,
      balance: accounts.currentBalanceMinor,
      plan: accounts.paymentPlan,
      fixedMinor: accounts.paymentFixedMinor,
    })
    .from(accounts)
    .where(eq(accounts.type, "credit"))
    .all();
  return new Map(
    cards.map((c) => {
      const t = terms.get(c.id);
      const entered = t?.minimumMinor ?? billMinimums.get(c.id) ?? null;
      const kind = (PAYMENT_PLANS as readonly string[]).includes(c.plan)
        ? (c.plan as PaymentPlanKind)
        : "full";
      return [
        c.id,
        {
          plan: { kind, fixedMinor: kind === "fixed" ? c.fixedMinor : null },
          aprBps: t?.aprBps ?? null,
          minimumMinor: entered ?? estimateMinimum(Math.max(0, c.balance ?? 0), t?.aprBps ?? 0),
          minimumEstimated: entered === null,
        },
      ];
    }),
  );
}

export type Strategy = "avalanche" | "snowball";

export interface DebtInput {
  id: number;
  name: string;
  balanceMinor: number;
  aprBps: number;
  minimumMinor: number;
}

export interface DebtAccount {
  id: number;
  name: string;
  type: string;
  balanceMinor: number;
  /** Null until the user enters the rate. */
  aprBps: number | null;
  /** The minimum used: entered, or estimated. */
  minimumMinor: number;
  minimumEstimated: boolean;
  /** A card's payment plan; null for a loan. */
  paymentPlan: PaymentPlan | null;
  /** What is paid on it each month: what the card's plan pays (all of it when in full), or the minimum. */
  paymentMinor: number;
  /** In the payoff plan: its rate is entered, and it is not a card paid in full each month. */
  inPlan: boolean;
  /**
   * This debt on its own, paying only its minimum: months until paid off (null when the minimum
   * never catches up with the interest) and the interest paid. Null until the rate is entered.
   */
  alone: { months: number | null; interestMinor: number } | null;
}

export interface PayoffPlan {
  /** Months until the last debt is paid, or null when the payments never catch up. */
  months: number | null;
  totalInterestMinor: number;
  monthlyPaymentMinor: number;
  /** In the order they are paid off. */
  debts: Array<{ id: number; name: string; payoffMonth: number | null; interestMinor: number }>;
  /** What is owed in all at the end of each month, for a chart (month 0 is now). */
  balances: number[];
}

export interface DebtOverview {
  debts: DebtAccount[];
  /** Debts left out of the plan because their rate is not entered yet. */
  missingRate: string[];
  /** Cards left out of the plan because they are paid in full each month. */
  paidInFull: string[];
  strategy: Strategy;
  extraMinor: number;
  plan: PayoffPlan;
  /** The same debts with only their monthly payments (the minimums, or what each card's plan pays). */
  minimumsOnly: PayoffPlan;
}

/** The most months a plan looks ahead: 50 years. */
const MAX_MONTHS = 600;

/** A card's minimum when none is entered: a month's interest plus 1% of the balance, at least $25. */
export function estimateMinimum(balanceMinor: number, aprBps: number): number {
  const interest = Math.round((balanceMinor * aprBps) / 10_000 / 12);
  return Math.min(balanceMinor, Math.max(2500, interest + Math.round(balanceMinor / 100)));
}

/** Pays the debts off month by month. Pure. */
export function simulatePayoff(
  input: DebtInput[],
  extraMinor: number,
  strategy: Strategy,
): PayoffPlan {
  const debts = input
    .filter((d) => d.balanceMinor > 0)
    .map((d) => ({ ...d, left: d.balanceMinor, interest: 0, payoffMonth: null as number | null }));
  const budget = debts.reduce((n, d) => n + d.minimumMinor, 0) + Math.max(0, extraMinor);
  const order = [...debts].sort((a, b) =>
    strategy === "avalanche"
      ? b.aprBps - a.aprBps || a.left - b.left
      : a.left - b.left || b.aprBps - a.aprBps,
  );
  const balances = [debts.reduce((n, d) => n + d.left, 0)];
  let month = 0;
  while (debts.some((d) => d.left > 0) && month < MAX_MONTHS) {
    month += 1;
    for (const d of debts) {
      if (d.left <= 0) continue;
      const interest = Math.round((d.left * d.aprBps) / 10_000 / 12);
      d.left += interest;
      d.interest += interest;
    }
    let money = budget;
    for (const d of debts) {
      const pay = Math.min(d.minimumMinor, d.left, money);
      d.left -= pay;
      money -= pay;
    }
    for (const d of order) {
      if (money <= 0) break;
      const pay = Math.min(d.left, money);
      d.left -= pay;
      money -= pay;
    }
    for (const d of debts) if (d.left <= 0 && d.payoffMonth === null) d.payoffMonth = month;
    balances.push(debts.reduce((n, d) => n + Math.max(0, d.left), 0));
  }
  const done = debts.every((d) => d.left <= 0);
  return {
    months: done ? month : null,
    totalInterestMinor: debts.reduce((n, d) => n + d.interest, 0),
    monthlyPaymentMinor: budget,
    debts: [...debts]
      .sort((a, b) => (a.payoffMonth ?? Infinity) - (b.payoffMonth ?? Infinity))
      .map((d) => ({
        id: d.id,
        name: d.name,
        payoffMonth: d.payoffMonth,
        interestMinor: d.interest,
      })),
    balances,
  };
}

/** The cards and loans that owe something now, with their terms. */
export function listDebts(db: AppDb): DebtAccount[] {
  const settings = getSettings(db);
  const terms = new Map(
    db
      .select()
      .from(debtTerms)
      .all()
      .map((t) => [t.accountId, t]),
  );
  const cards = cardTerms(db);
  return listAccounts(db)
    .filter(
      (a) =>
        a.countsInTotals &&
        (a.type === "credit" || a.type === "loan") &&
        a.currency === settings.currency &&
        (a.itemId === null || a.connectionEnvironment === settings.plaidEnvironment) &&
        (a.currentBalanceMinor ?? 0) > 0,
    )
    .map((a) => {
      const balance = a.currentBalanceMinor ?? 0;
      const card = cards.get(a.id);
      const t = terms.get(a.id);
      const aprBps = t?.aprBps ?? null;
      const minimumMinor =
        card?.minimumMinor ?? t?.minimumMinor ?? estimateMinimum(balance, aprBps ?? 0);
      const plan = card?.plan ?? null;
      const paymentMinor = plan === null ? minimumMinor : planPayment(plan, balance, minimumMinor);
      const inPlan = aprBps !== null && plan?.kind !== "full";
      const alone = !inPlan
        ? null
        : simulatePayoff(
            [
              {
                id: a.id,
                name: a.name,
                balanceMinor: balance,
                aprBps: aprBps!,
                minimumMinor: paymentMinor,
              },
            ],
            0,
            "avalanche",
          );
      return {
        id: a.id,
        name: a.name,
        type: a.type,
        balanceMinor: balance,
        aprBps,
        minimumMinor,
        minimumEstimated: card?.minimumEstimated ?? t?.minimumMinor == null,
        paymentPlan: plan,
        paymentMinor,
        inPlan,
        alone: alone && { months: alone.months, interestMinor: alone.totalInterestMinor },
      };
    });
}

export function debtOverview(
  db: AppDb,
  options: { extraMinor?: number | undefined; strategy?: Strategy | undefined } = {},
): DebtOverview {
  const debts = listDebts(db);
  const strategy = options.strategy ?? "avalanche";
  const extraMinor = Math.max(0, options.extraMinor ?? 0);
  const planned: DebtInput[] = debts
    .filter((d) => d.inPlan)
    .map((d) => ({
      id: d.id,
      name: d.name,
      balanceMinor: d.balanceMinor,
      aprBps: d.aprBps!,
      minimumMinor: d.paymentMinor,
    }));
  const paidInFull = (d: DebtAccount): boolean => d.paymentPlan?.kind === "full";
  return {
    debts,
    missingRate: debts.filter((d) => d.aprBps === null && !paidInFull(d)).map((d) => d.name),
    paidInFull: debts.filter(paidInFull).map((d) => d.name),
    strategy,
    extraMinor,
    plan: simulatePayoff(planned, extraMinor, strategy),
    minimumsOnly: simulatePayoff(planned, 0, strategy),
  };
}

export function setDebtTerms(
  db: AppDb,
  accountId: number,
  input: { aprBps: number; minimumMinor?: number | null | undefined },
  now = new Date().toISOString(),
): void {
  const account = listAccounts(db, undefined, true).find((a) => a.id === accountId);
  if (!account) throw notFound("That account");
  if (account.type !== "credit" && account.type !== "loan") {
    throw new AppError(400, "not_debt", "Only cards and loans have an interest rate here.");
  }
  const values = { aprBps: input.aprBps, minimumMinor: input.minimumMinor ?? null, updatedAt: now };
  db.insert(debtTerms)
    .values({ accountId, ...values })
    .onConflictDoUpdate({ target: debtTerms.accountId, set: values })
    .run();
}

export function clearDebtTerms(db: AppDb, accountId: number): void {
  db.delete(debtTerms).where(eq(debtTerms.accountId, accountId)).run();
}

/**
 * Sets how a credit card is paid each month: in full, the minimum, or a set amount (which needs an
 * amount above zero).
 */
export function setPaymentPlan(
  db: AppDb,
  accountId: number,
  input: { kind: PaymentPlanKind; fixedMinor?: number | null | undefined },
  now = new Date().toISOString(),
): void {
  const account = db
    .select({ type: accounts.type })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .get();
  if (!account) throw notFound("That account");
  if (account.type !== "credit") {
    throw new AppError(400, "not_a_credit_card", "Only credit cards have a payment plan.");
  }
  const fixedMinor = input.kind === "fixed" ? (input.fixedMinor ?? null) : null;
  if (input.kind === "fixed" && (fixedMinor === null || fixedMinor <= 0)) {
    throw new AppError(400, "invalid_amount", "Enter the amount you pay each month.");
  }
  db.update(accounts)
    .set({ paymentPlan: input.kind, paymentFixedMinor: fixedMinor, updatedAt: now })
    .where(eq(accounts.id, accountId))
    .run();
}
