import type { Budget } from "../types/analytics";
import type { Forecast, ForecastEvent } from "../types/planning";
import { sortCaps } from "./caps";

/** How many days the Today view looks ahead, today included. */
export const TODAY_DAYS = 14;

/** How many spending-cap buckets stand side by side on Today before the rest go behind a link. */
export const TODAY_BUCKETS = 6;

/** One thing that moves money on a day, as Today lists it. */
export interface TodayItem {
  label: string;
  amountMinor: number;
  source: ForecastEvent["source"];
  /** Already late (due before today) or due today and still owed. */
  late: "overdue" | "due today" | null;
}

/** One day of the next two weeks. */
export interface TodayDay {
  date: string;
  /** Cash at the end of the day. */
  balanceMinor: number;
  /** Money in and out that day, the biggest first, without the spending-cap hold-back. */
  items: TodayItem[];
  /** The spending-cap hold-back spread over the day, as a positive amount. */
  heldBackMinor: number;
  isToday: boolean;
  /** The day ahead when cash is lowest, if it dips below today's: the earliest when several tie. */
  isLowest: boolean;
  /** Money comes in. */
  isPayday: boolean;
  /** Cash ends the day below zero. */
  belowZero: boolean;
  /** How full the day's level is against the window's highest balance, from 0 to 1. */
  level: number;
}

/** What Today says about a forecast item that was due on or before today. Pure. */
export function lateness(e: ForecastEvent, today: string): TodayItem["late"] {
  if (!e.dueOn) return null;
  return e.dueOn < today ? "overdue" : "due today";
}

/**
 * The next two weeks from a forecast, today first: each day's closing cash, what moves money and
 * how high the cash stands against the window's best day, so the strip can draw a water level.
 * Scenarios are left out (Today shows the plan as it is), and the daily hold-back for spending caps
 * is a figure of its own, not an item. Pure.
 */
export function nextTwoWeeks(
  forecast: Pick<Forecast, "today" | "days">,
  count: number = TODAY_DAYS,
): TodayDay[] {
  const window = forecast.days.filter((d) => d.date >= forecast.today).slice(0, count);
  const top = Math.max(0, ...window.map((d) => d.balanceMinor));
  // The low point worth pointing at: a later day that ends below today. When cash never dips under
  // today's, nothing is marked.
  let lowest: string | null = null;
  let lowestMinor = window[0]?.balanceMinor ?? 0;
  for (const d of window.slice(1)) {
    if (d.balanceMinor < lowestMinor) {
      lowestMinor = d.balanceMinor;
      lowest = d.date;
    }
  }
  return window.map((d) => {
    const items = d.events
      .filter((e) => e.source !== "cap_holdback" && e.source !== "scenario")
      .map((e) => ({
        label: e.label,
        amountMinor: e.amountMinor,
        source: e.source,
        late: lateness(e, forecast.today),
      }))
      .sort((a, b) => Math.abs(b.amountMinor) - Math.abs(a.amountMinor));
    const heldBackMinor = d.events
      .filter((e) => e.source === "cap_holdback")
      .reduce((n, e) => n - e.amountMinor, 0);
    return {
      date: d.date,
      balanceMinor: d.balanceMinor,
      items,
      heldBackMinor,
      isToday: d.date === forecast.today,
      isLowest: d.date === lowest,
      isPayday: items.some((i) => i.amountMinor > 0),
      belowZero: d.balanceMinor < 0,
      level: top <= 0 ? 0 : Math.max(0, Math.min(1, d.balanceMinor / top)),
    };
  });
}

/**
 * The day the strip opens on: the first day ahead with something to show (a bill, pay, or the
 * low point), or today when the fortnight is quiet. Pure.
 */
export function firstDayOfNote(days: TodayDay[]): string | null {
  const ahead = days.filter((d) => !d.isToday);
  const noted = ahead.find((d) => d.items.length > 0 || d.isLowest);
  return noted?.date ?? days[0]?.date ?? null;
}

/** What goes out and comes in over the window, and how many bills there are. Pure. */
export function windowTotals(days: TodayDay[]): {
  outMinor: number;
  inMinor: number;
  bills: number;
  late: number;
} {
  let outMinor = 0;
  let inMinor = 0;
  let bills = 0;
  let late = 0;
  for (const d of days) {
    for (const i of d.items) {
      if (i.amountMinor < 0) {
        outMinor -= i.amountMinor;
        bills += 1;
      } else inMinor += i.amountMinor;
      if (i.late) late += 1;
    }
  }
  return { outMinor, inMinor, bills, late };
}

/** A day in words for screen readers and the strip's tooltip. Pure. */
export function dayReading(
  d: TodayDay,
  money: (minor: number) => string,
  dayName: (day: string) => string,
): string {
  const parts = [`${d.isToday ? "Today" : dayName(d.date)}: ends at ${money(d.balanceMinor)}`];
  if (d.isLowest) parts.push("the lowest point of the two weeks");
  if (d.belowZero) parts.push("below zero");
  for (const i of d.items) {
    parts.push(`${i.label} ${i.amountMinor > 0 ? "+" : ""}${money(i.amountMinor)}`);
  }
  if (d.items.length === 0) parts.push("nothing planned");
  return `${parts.join(", ")}.`;
}

/**
 * The caps Today shows as buckets: the ones that need attention first, then the fullest, and no
 * more than `max`. Pure.
 */
export function todayBuckets<T extends Pick<Budget, "status" | "percentUsed">>(
  caps: T[],
  max: number = TODAY_BUCKETS,
): { shown: T[]; more: number } {
  const top = sortCaps(caps);
  return { shown: top.slice(0, max), more: Math.max(0, top.length - max) };
}

/** "Good morning" and the like for the hour, so Today greets like a person would. Pure. */
export function greeting(hour: number): string {
  if (hour < 5) return "Up late";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}
