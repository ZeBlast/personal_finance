import type { AppDb } from "../db/client.js";
import {
  addDays,
  addMonths,
  isRealDate,
  lastOfMonth,
  localToday,
  monthOf,
} from "../utils/dates.js";
import { AppError } from "../utils/errors.js";
import { listOccurrences } from "./calendar.service.js";
import { loanPayment, loanSchedule, loanStartDate, owedOn, totalInterest } from "./loan-math.js";
import { activeSeries, sameMerchant, seriesDatesIn } from "./plan-dates.js";
import type { Cadence } from "./recurring.service.js";
import type { ScenarioAdjustment } from "./scenario.service.js";
import { getSettings } from "./settings.service.js";

/**
 * What a scenario changes month by month, for the views that look further than the cash forecast
 * (the year ahead and the long-range outlook): how much more (or less) comes in and goes out each
 * month, and what a new loan still has owing at each month's end. Only days after today count: a
 * scenario can't change what already happened. Nothing is stored or changed.
 *
 * A goal's contribution is left out on purpose: money set aside for a goal is still yours, so it
 * changes the cash you can spend (the cash forecast shows it) but not what you earn, spend or own.
 */

export interface EffectItem {
  date: string;
  label: string;
  /** Positive is money coming in, negative going out; 0 for a milestone (a loan paid off). */
  amountMinor: number;
}

export interface MonthEffect {
  month: string;
  /** How much more comes in this month (less when below zero, as with a pay cut). */
  incomeMinor: number;
  /** How much more goes out this month (less when below zero, as with a bill stopped). */
  spendingMinor: number;
  /** What the scenario's new loans have owing at the end of the month. */
  loanOwedMinor: number;
  /** The scenario's own dated amounts and loan milestones this month, to point out. */
  items: EffectItem[];
}

export interface LoanSummary {
  label: string;
  amountMinor: number;
  aprBps: number;
  termMonths: number;
  paymentMinor: number;
  firstPaymentDate: string;
  lastPaymentDate: string;
  totalInterestMinor: number;
  intoCash: boolean;
}

export interface ScenarioEffects {
  currency: string;
  today: string;
  months: MonthEffect[];
  loans: LoanSummary[];
  /** Changes these views leave out: a goal's contribution, or a payment or plan that isn't found. */
  notCounted: Array<{ index: number; reason: "goal" | "unmatched" }>;
}

/** The most months asked for at once: sixty years, as far as the outlook looks. */
export const MAX_EFFECT_MONTHS = 720;
/** Expected transactions are only looked up this far ahead (the calendar's limit). */
const PLANNED_REACH_DAYS = 3_650;

/**
 * A schedule's days in a span. Weekly and biweekly ones are found a year at a time, each year
 * starting from the last day found, since one lookup only steps so far from its starting day.
 */
function datesAcross(
  anchor: string,
  cadence: Cadence,
  from: string,
  to: string,
  pairDate?: string,
): string[] {
  if (cadence !== "weekly" && cadence !== "biweekly") {
    return seriesDatesIn(anchor, cadence, from, to, pairDate);
  }
  const out: string[] = [];
  let at = anchor;
  for (let start = from; start <= to; ) {
    const stop = addDays(start, 364) < to ? addDays(start, 364) : to;
    const found = seriesDatesIn(at, cadence, start, stop);
    out.push(...found);
    if (found.length > 0) at = found[found.length - 1]!;
    start = addDays(stop, 1);
  }
  return out;
}

export function scenarioEffects(
  db: AppDb,
  adjustments: ScenarioAdjustment[],
  options: { today?: string | undefined; months?: number | undefined } = {},
): ScenarioEffects {
  const today = options.today ?? localToday();
  if (!isRealDate(today)) throw new AppError(400, "invalid_date", "Use a real day.");
  const count = Math.min(Math.max(Math.round(options.months ?? 12), 1), MAX_EFFECT_MONTHS);
  const settings = getSettings(db);
  const first = monthOf(today);
  const months: MonthEffect[] = Array.from({ length: count }, (_, k) => ({
    month: addMonths(first, k),
    incomeMinor: 0,
    spendingMinor: 0,
    loanOwedMinor: 0,
    items: [],
  }));
  const tomorrow = addDays(today, 1);
  const end = lastOfMonth(months[count - 1]!.month);
  const indexOf = (date: string): number => {
    const [y, m] = date.split("-").map(Number) as [number, number];
    const [fy, fm] = first.split("-").map(Number) as [number, number];
    return (y - fy) * 12 + (m - fm);
  };
  /** Counts a change on a day (after today, inside the span) as income or as spending. */
  const shift = (date: string, field: "incomeMinor" | "spendingMinor", minor: number): void => {
    if (date <= today || date > end || minor === 0) return;
    const m = months[indexOf(date)];
    if (m) m[field] += minor;
  };
  /** New money on a day: coming in (+) is income, going out (-) is spending. */
  const money = (date: string, amountMinor: number): void => {
    if (amountMinor > 0) shift(date, "incomeMinor", amountMinor);
    else shift(date, "spendingMinor", -amountMinor);
  };
  /** A regular payment's new amount against its usual one, as income or spending by its direction. */
  const changed = (
    date: string,
    direction: "in" | "out",
    usual: number,
    next: number | null,
  ): void => shift(date, direction === "in" ? "incomeMinor" : "spendingMinor", (next ?? 0) - usual);
  const note = (date: string, label: string, amountMinor: number): void => {
    if (date <= today || date > end) return;
    months[indexOf(date)]?.items.push({ date, label, amountMinor });
  };

  const loans: LoanSummary[] = [];
  const notCounted: ScenarioEffects["notCounted"] = [];

  // Only looked up when a change points at a payment or plan.
  const changes = adjustments.some((a) => a.kind === "change_series");
  const series =
    changes && adjustments.some((a) => a.kind === "change_series" && "seriesKey" in a.target)
      ? activeSeries(db, today)
      : [];
  const plannedEnd = (() => {
    const reach = addDays(tomorrow, PLANNED_REACH_DAYS - 1);
    return reach < end ? reach : end;
  })();
  const occurrences = changes
    ? listOccurrences(db, tomorrow, plannedEnd, { includeResolved: true }).filter(
        (o) => o.status !== "skipped",
      )
    : [];

  adjustments.forEach((a, index) => {
    switch (a.kind) {
      case "one_off":
        money(a.date, a.amountMinor);
        note(a.date, a.label, a.amountMinor);
        break;
      case "recurring": {
        const from = a.startDate > today ? a.startDate : tomorrow;
        const until = a.endDate !== null && a.endDate < end ? a.endDate : end;
        if (until < from) break;
        for (const d of datesAcross(a.startDate, a.cadence, from, until)) money(d, a.amountMinor);
        if (a.startDate > today) note(a.startDate, `${a.label} starts`, a.amountMinor);
        if (a.endDate !== null && a.endDate > today) note(a.endDate, `${a.label} ends`, 0);
        break;
      }
      case "loan": {
        const schedule = loanSchedule(a);
        const start = loanStartDate(a.firstPaymentDate);
        if (a.intoCash) {
          money(start, a.amountMinor);
          note(start, `${a.label}: money borrowed`, a.amountMinor);
        }
        for (const p of schedule) money(p.date, -p.paymentMinor);
        const payment = loanPayment(a.amountMinor, a.aprBps, a.termMonths);
        note(a.firstPaymentDate, `${a.label}: first payment`, -payment);
        const last = schedule.at(-1)?.date ?? a.firstPaymentDate;
        note(last, `${a.label} paid off`, 0);
        for (const m of months) m.loanOwedMinor += owedOn(a, schedule, lastOfMonth(m.month));
        loans.push({
          label: a.label,
          amountMinor: a.amountMinor,
          aprBps: a.aprBps,
          termMonths: a.termMonths,
          paymentMinor: payment,
          firstPaymentDate: a.firstPaymentDate,
          lastPaymentDate: last,
          totalInterestMinor: totalInterest(schedule),
          intoCash: a.intoCash,
        });
        break;
      }
      case "change_series": {
        const from = a.fromDate > today ? a.fromDate : tomorrow;
        if ("seriesKey" in a.target) {
          const key = a.target.seriesKey;
          const s = series.find((x) => x.key === key);
          if (!s) {
            notCounted.push({ index, reason: "unmatched" });
            break;
          }
          // As in the year ahead: an expected payment to the same payee that month counts instead.
          const covered = new Set(
            occurrences
              .filter((o) => sameMerchant(o.merchant, s.merchant))
              .map((o) => monthOf(o.date)),
          );
          for (const d of datesAcross(s.lastDate, s.cadence, from, end, s.firstDate)) {
            if (s.stopOn !== null && d >= s.stopOn) break;
            if (covered.has(monthOf(d))) continue;
            changed(d, s.direction, s.typicalAmountMinor, a.amountMinor);
          }
        } else {
          const id = a.target.plannedId;
          const mine = occurrences.filter((o) => o.plannedId === id);
          if (mine.length === 0) {
            notCounted.push({ index, reason: "unmatched" });
            break;
          }
          for (const o of mine) {
            if (o.date < from) continue;
            changed(o.date, o.direction, o.amountMinor, a.amountMinor);
          }
        }
        break;
      }
      case "goal":
        notCounted.push({ index, reason: "goal" });
        break;
    }
  });

  for (const m of months) m.items.sort((x, y) => x.date.localeCompare(y.date));
  return { currency: settings.currency, today, months, loans, notCounted };
}
