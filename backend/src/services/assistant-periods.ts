import {
  addDays,
  addMonths,
  firstOfMonth,
  isRealMonth,
  lastOfMonth,
  localToday,
  monthOf,
} from "../utils/dates.js";
import type { ResolvedPeriod } from "./assistant-types.js";

/** Money as the assistant's tools give it to the model: "1234.50 USD". */
export function fmtMoney(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined) return "unknown";
  return `${(minor / 100).toFixed(2)} ${currency}`;
}

/** The periods a tool accepts by name; a month written YYYY-MM is accepted too. */
export const PERIOD_NAMES = [
  "this_month",
  "last_month",
  "last_30_days",
  "last_90_days",
  "this_year",
  "last_year",
] as const;

export const PERIOD_HELP = `A period by name (${PERIOD_NAMES.join(", ")}) or a month written YYYY-MM.`;

/**
 * The exact dates of a named period, worked out from today here rather than by the model: small
 * models often get "last month" wrong, and a wrong range gives a confident, wrong total. A period
 * that has not ended yet runs to today and says "so far". Anything else is null.
 */
export function resolvePeriod(name: unknown, today: string = localToday()): ResolvedPeriod | null {
  const month = monthOf(today);
  const year = Number(today.slice(0, 4));
  switch (name) {
    case "this_month":
      return { from: firstOfMonth(month), to: today, label: "this month so far" };
    case "last_month": {
      const last = addMonths(month, -1);
      return { from: firstOfMonth(last), to: lastOfMonth(last), label: "last month" };
    }
    case "last_30_days":
      return { from: addDays(today, -29), to: today, label: "the last 30 days" };
    case "last_90_days":
      return { from: addDays(today, -89), to: today, label: "the last 90 days" };
    case "this_year":
      return { from: `${year}-01-01`, to: today, label: "this year so far" };
    case "last_year":
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31`, label: "last year" };
  }
  if (typeof name === "string" && isRealMonth(name) && name <= month) {
    const [y, m] = name.split("-").map(Number) as [number, number];
    const label = new Date(y, m - 1, 1).toLocaleString("en-US", { month: "long", year: "numeric" });
    return name === month
      ? { from: firstOfMonth(name), to: today, label: `${label} so far` }
      : { from: firstOfMonth(name), to: lastOfMonth(name), label };
  }
  return null;
}

/**
 * The range a tool call asked for: a `period` (preferred), else `from`/`to` dates as given (the
 * app's own check turns a bad one into an error the model can correct), else `fallback`.
 */
export function rangeOf(
  args: Record<string, unknown>,
  fallback: ResolvedPeriod | null,
): ResolvedPeriod | null {
  if (args.period !== undefined) {
    const named = resolvePeriod(args.period);
    if (named) return named;
    throw new Error(`Unknown period "${String(args.period)}". ${PERIOD_HELP}`);
  }
  if (typeof args.from === "string" || typeof args.to === "string") {
    const today = localToday();
    const from = typeof args.from === "string" ? args.from : (fallback?.from ?? today);
    const to = typeof args.to === "string" ? args.to : today;
    return { from, to, label: `${from} to ${to}` };
  }
  return fallback;
}
