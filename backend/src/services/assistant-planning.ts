import type { AppDb } from "../db/client.js";
import { addDays, isRealDate, localToday } from "../utils/dates.js";
import { parseMoney } from "./assistant-calc.js";
import { fmtMoney } from "./assistant-periods.js";
import type { ToolContext } from "./assistant-types.js";
import { cashForecast } from "./forecast.service.js";
import { listGoals } from "./goal.service.js";
import { detectPaychecks } from "./paycheck.service.js";
import type { Cadence } from "./recurring.service.js";
import { previewAdjustments, type ScenarioAdjustment } from "./scenario.service.js";
import { getSettings } from "./settings.service.js";
import { subscriptionReview } from "./subscriptions.service.js";

/**
 * The assistant's forward-looking tools: the cash forecast, what-ifs laid over it (never saved),
 * and the recurring charges and pay they rest on. Amounts from the model are in dollars.
 */

const CADENCES: readonly Cadence[] = [
  "weekly",
  "biweekly",
  "semimonthly",
  "monthly",
  "quarterly",
  "yearly",
];
const CHANGE_TYPES = "one_off, recurring, change_recurring, goal_contribution";
/** Dated events the forecast tool lists. */
const MAX_EVENTS = 15;
/** Recurring charges the recurring tool lists, the costliest first. */
const MAX_RECURRING = 25;

const currencyOf = (db: AppDb): string => getSettings(db).currency;

/** A whole number of days, kept between 7 and 90. */
function daysArg(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.min(90, Math.max(7, Math.round(n))) : fallback;
}

/** Positive cents from a dollar amount the model gave, or an error naming the field. */
function centsOf(value: unknown, field: string): number {
  const dollars = parseMoney(value);
  if (dollars === null || dollars <= 0) {
    throw new Error(`"${field}" must be a positive amount in dollars, such as 1500 or "$1,500".`);
  }
  return Math.round(dollars * 100);
}

function dateArg(value: unknown, field: string, fallback?: string): string {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value === "string" && isRealDate(value)) return value;
  throw new Error(`"${field}" must be a date written YYYY-MM-DD.`);
}

/** The forecast's balance path over the next days: where it starts, dips lowest and ends. */
export function forecastTool(db: AppDb, args: Record<string, unknown>, ctx: ToolContext): string {
  const days = daysArg(args.days, 30);
  const f = cashForecast(db, { days });
  const currency = f.currency;
  const last = f.days.at(-1)?.date ?? addDays(f.today, days - 1);
  ctx.periods.push({ from: f.today, to: last, label: `the next ${days} days` });
  const events = f.days
    .flatMap((d) =>
      d.events.map((e) => ({ date: d.date, label: e.label, amountMinor: e.amountMinor })),
    )
    .filter((e) => e.date > f.today)
    .slice(0, MAX_EVENTS)
    .map((e) => ({ date: e.date, label: e.label, amount: fmtMoney(e.amountMinor, currency) }));
  return JSON.stringify({
    today: f.today,
    startBalance: fmtMoney(f.startBalanceMinor, currency),
    accountsCounted: f.accountsCounted,
    lowest: { date: f.lowest.date, balance: fmtMoney(f.lowest.balanceMinor, currency) },
    endBalance: fmtMoney(f.endBalanceMinor, currency),
    events,
  });
}

/** One change the model described, as the forecast's own what-if adjustment, and how to name it. */
function toAdjustment(
  db: AppDb,
  raw: unknown,
  today: string,
): { adjustment: ScenarioAdjustment; name: string } {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const label = typeof c.label === "string" && c.label.trim() ? c.label.trim().slice(0, 80) : "";
  const sign = c.direction === "in" ? 1 : c.direction === "out" ? -1 : 0;
  switch (c.type) {
    case "one_off": {
      if (!sign) throw new Error(`A one_off change needs "direction": "in" or "out".`);
      const name = label || "One-off";
      return {
        name,
        adjustment: {
          kind: "one_off",
          label: name,
          date: dateArg(c.date, "date"),
          amountMinor: sign * centsOf(c.amount, "amount"),
        },
      };
    }
    case "recurring": {
      if (!sign) throw new Error(`A recurring change needs "direction": "in" or "out".`);
      if (!CADENCES.includes(c.cadence as Cadence)) {
        throw new Error(`"cadence" must be one of: ${CADENCES.join(", ")}.`);
      }
      const name = label || "Recurring";
      return {
        name,
        adjustment: {
          kind: "recurring",
          label: name,
          amountMinor: sign * centsOf(c.amount, "amount"),
          cadence: c.cadence as Cadence,
          startDate: dateArg(c.start, "start", today),
          endDate: c.end === undefined || c.end === null ? null : dateArg(c.end, "end"),
        },
      };
    }
    case "change_recurring": {
      if (typeof c.key !== "string" || !c.key) {
        throw new Error(`A change_recurring change needs the "key" get_recurring gives.`);
      }
      return {
        name: c.key,
        adjustment: {
          kind: "change_series",
          target: { seriesKey: c.key },
          fromDate: dateArg(c.from, "from", today),
          amountMinor: c.stop === true ? null : centsOf(c.amount, "amount"),
        },
      };
    }
    case "goal_contribution": {
      const goals = listGoals(db);
      const wanted = String(c.goal ?? "")
        .trim()
        .toLowerCase();
      const goal = goals.find((g) => String(g.id) === wanted || g.name.toLowerCase() === wanted);
      if (!goal) {
        throw new Error(
          `No goal "${String(c.goal ?? "")}". Goals: ${goals.map((g) => g.name).join(", ") || "none"}.`,
        );
      }
      return {
        name: goal.name,
        adjustment: {
          kind: "goal",
          goalId: goal.id,
          forecast:
            c.stop === true
              ? null
              : { monthlyMinor: centsOf(c.monthly, "monthly"), day: goal.forecast?.day ?? 1 },
        },
      };
    }
    default:
      throw new Error(`Each change needs a "type": one of ${CHANGE_TYPES}.`);
  }
}

/** The forecast as it is and with the changes, side by side. Nothing is saved. */
export function whatIfTool(db: AppDb, args: Record<string, unknown>, ctx: ToolContext): string {
  const days = daysArg(args.days, 60);
  const today = localToday();
  const changes = Array.isArray(args.changes) ? args.changes : [];
  if (changes.length === 0) throw new Error(`Give "changes": a list of ${CHANGE_TYPES} changes.`);
  const read = changes.slice(0, 10).map((c) => toAdjustment(db, c, today));
  const result = previewAdjustments(
    db,
    read.map((r) => r.adjustment),
    { days },
  );
  const currency = result.base.currency;
  const last = result.base.days.at(-1)?.date ?? addDays(today, days - 1);
  ctx.periods.push({ from: result.base.today, to: last, label: `the next ${days} days` });
  const signed = (minor: number) => `${minor > 0 ? "+" : ""}${fmtMoney(minor, currency)}`;
  return JSON.stringify({
    days,
    now: {
      lowest: {
        date: result.base.lowest.date,
        balance: fmtMoney(result.base.lowest.balanceMinor, currency),
      },
      endBalance: fmtMoney(result.base.endBalanceMinor, currency),
    },
    withChanges: {
      lowest: {
        date: result.alt.lowest.date,
        balance: fmtMoney(result.alt.lowest.balanceMinor, currency),
      },
      endBalance: fmtMoney(result.alt.endBalanceMinor, currency),
    },
    lowestChange: signed(result.lowestChangeMinor),
    endChange: signed(result.endChangeMinor),
    unmatched: result.unmatched.map((i) => read[i]?.name ?? String(i)),
  });
}

/** Recurring charges with their keys (for what-ifs), what they cost a year, and regular pay. */
export function recurringTool(db: AppDb): string {
  const currency = currencyOf(db);
  const review = subscriptionReview(db);
  const recurring = [...review.subscriptions]
    .sort((a, b) => b.yearlyMinor - a.yearlyMinor)
    .slice(0, MAX_RECURRING)
    .map((s) => ({
      key: s.key,
      merchant: s.merchant,
      direction: s.direction,
      cadence: s.cadence,
      amount: fmtMoney(s.typicalAmountMinor, currency),
      amountVaries: s.amountVaries,
      yearly: fmtMoney(s.yearlyMinor, currency),
      next: s.nextExpected,
      status: s.status,
    }));
  const priceRises = review.changes
    .filter((c) => c.kind === "price_up")
    .map((c) => ({ merchant: c.merchant, date: c.date, from: fmtMoney(c.fromMinor, currency) }));
  const paychecks = detectPaychecks(db).map((p) => ({
    source: p.source,
    cadence: p.cadence,
    typical: fmtMoney(p.typicalMinor, currency),
    next: p.nextExpected,
  }));
  return JSON.stringify({
    totals: {
      monthly: fmtMoney(review.totals.monthlyMinor, currency),
      yearly: fmtMoney(review.totals.yearlyMinor, currency),
    },
    recurring,
    priceRises,
    paychecks,
  });
}
