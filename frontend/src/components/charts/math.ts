/** Chart arithmetic, kept apart from drawing so it can be tested on its own. */

/** A round number at or above `value` to use as the top of an axis (1, 2, 2.5, 5 times a power of ten). */
export function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const exponent = Math.floor(Math.log10(value));
  const base = 10 ** exponent;
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (value <= step * base) return step * base;
  }
  return 10 * base;
}

/** Evenly spaced tick values from 0 up to `max` (inclusive). */
export function ticks(max: number, count = 4): number[] {
  return Array.from({ length: count + 1 }, (_, i) => (max * i) / count);
}

export interface Arc {
  /** Fraction of the circle where the slice starts and how much of it it covers (both 0 to 1). */
  start: number;
  fraction: number;
}

/** Slice positions for a donut chart. Zero and negative values are left out. */
export function donutArcs(values: number[]): Arc[] {
  const positive = values.map((v) => (v > 0 ? v : 0));
  const total = positive.reduce((sum, v) => sum + v, 0);
  if (total === 0) return values.map(() => ({ start: 0, fraction: 0 }));
  let start = 0;
  return positive.map((v) => {
    const fraction = v / total;
    const arc = { start, fraction };
    start += fraction;
    return arc;
  });
}

/** Percent of `part` in `whole`, rounded, and 0 when there is no whole. */
export function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

/**
 * A vertical range for a line chart that need not start at zero (a portfolio worth 98,000 to
 * 102,000 would be a flat line on a zero-based axis). Pads the data a little and never goes below 0
 * for non-negative data.
 */
export function paddedRange(min: number, max: number): { low: number; high: number } {
  if (!(Number.isFinite(min) && Number.isFinite(max)) || min > max) return { low: 0, high: 1 };
  const spread = max - min;
  const pad = spread > 0 ? spread * 0.12 : Math.abs(max) * 0.05 || 1;
  const low = min - pad;
  return { low: min >= 0 && low < 0 ? 0 : low, high: max + pad };
}

/** A round step (1, 2, 2.5 or 5 times a power of ten) at or above `raw`. */
function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const base = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5]) if (raw <= m * base * (1 + 1e-9)) return m * base;
  return 10 * base;
}

/**
 * A vertical range for a line chart whose gridlines land on round numbers (0 / 5k / 10k, not
 * 0 / 4.95k / 9.9k). Like `paddedRange` it need not start at zero and leaves a little room around
 * the data; `values` are the gridlines, lowest first, about `lines` of them.
 */
export function roundRange(
  min: number,
  max: number,
  lines = 4,
): { low: number; high: number; values: number[] } {
  const padded = paddedRange(min, max);
  const round = roundTicks(padded.low, padded.high, lines);
  // Padding must not push a chart of amounts that never go negative below zero.
  return min >= 0 && round.low < 0 ? roundTicks(0, padded.high, lines) : round;
}

/**
 * The round numbers that enclose `low` to `high`: the nearest round value at or below `low`, at or
 * above `high`, and the round steps between (about `lines` gridlines in all).
 */
export function roundTicks(
  low: number,
  high: number,
  lines = 4,
): { low: number; high: number; values: number[] } {
  if (!(Number.isFinite(low) && Number.isFinite(high)) || low > high) {
    return { low: 0, high: 1, values: [0, 1] };
  }
  const step = niceStep((high - low || Math.abs(high) || 1) / Math.max(1, lines - 1));
  const bottom = Math.floor(low / step + 1e-9) * step;
  let top = Math.ceil(high / step - 1e-9) * step;
  if (top <= bottom) top = bottom + step;
  const count = Math.round((top - bottom) / step);
  // Whole multiples of the step, so 0.1 + 0.2 never shows as 0.30000000000000004.
  const values = Array.from({ length: count + 1 }, (_, i) =>
    Number((bottom + i * step).toPrecision(12)),
  );
  return { low: values[0]!, high: values[values.length - 1]!, values };
}

/** Position of `value` between `low` and `high` as 0 to 1 (0.5 when the range is empty). */
export function fraction(value: number, low: number, high: number): number {
  return high > low ? (value - low) / (high - low) : 0.5;
}

/** Whole days from one `YYYY-MM-DD` day to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

/** Pairs of neighbouring points, each marked when the stretch between them is a gap (at least `gapDays`). */
export function segmentsOf<T extends { date: string }>(
  points: T[],
  gapDays: number | undefined,
): Array<{ from: T; to: T; gap: boolean }> {
  return points.slice(1).map((to, i) => {
    const from = points[i]!;
    return { from, to, gap: gapDays !== undefined && daysBetween(from.date, to.date) >= gapDays };
  });
}

/** The size to draw a chart a real number of pixels wide, its height following within limits. Pure. */
export function drawnSize(width: number): { width: number; height: number } {
  return { width, height: Math.min(320, Math.max(160, Math.round((width * 200) / 480))) };
}

/** A date label on a chart's time axis: the day it marks and the words to write under it. */
export interface AxisDate {
  /** `YYYY-MM-DD`. */
  date: string;
  label: string;
}

const MONTH_SHORT = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const DAY_SHORT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const DAY_YEAR = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "2-digit",
  timeZone: "UTC",
});
const noon = (date: string): number => Date.parse(`${date}T12:00:00Z`);

/** True when every day is the 1st of January: one point a year, best read as plain years. */
export function isYearly(dates: string[]): boolean {
  return dates.length > 0 && dates.every((d) => d.slice(5) === "01-01");
}

/** A day as the words a time axis or readout uses: "2031" for a yearly chart, else "Mar 5, 26". */
export function dayLabel(date: string, yearly: boolean): string {
  if (yearly) return date.slice(0, 4);
  return DAY_YEAR.format(noon(date));
}

/**
 * The days to label along a time axis from `first` to `last` (`YYYY-MM-DD`), at most `maxLabels`
 * of them, on round steps: whole years for a yearly chart, the 1st of the month for a span of
 * more than about ten weeks, else evenly spaced days. The ends are always labelled. Pure.
 */
export function axisDates(
  first: string,
  last: string,
  maxLabels: number,
  yearly = false,
): AxisDate[] {
  const most = Math.max(2, Math.floor(maxLabels));
  if (first === last) return [{ date: first, label: dayLabel(first, yearly) }];
  const inner: string[] = [];
  if (yearly) {
    const a = Number(first.slice(0, 4));
    const b = Number(last.slice(0, 4));
    const step = Math.max(1, Math.ceil((b - a) / (most - 1)));
    for (let year = a + step; year < b; year += step) inner.push(`${year}-01-01`);
  } else if (daysBetween(first, last) > 75) {
    const months: string[] = [];
    let y = Number(first.slice(0, 4));
    let m = Number(first.slice(5, 7));
    for (;;) {
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
      const day = `${y}-${String(m).padStart(2, "0")}-01`;
      if (day >= last) break;
      months.push(day);
    }
    const step = Math.max(1, Math.ceil((months.length + 2) / most));
    for (let i = step - 1; i < months.length; i += step) inner.push(months[i]!);
  } else {
    const span = daysBetween(first, last);
    const step = Math.max(1, Math.ceil(span / (most - 1)));
    for (let d = step; d < span; d += step) {
      inner.push(new Date(noon(first) + d * 86_400_000).toISOString().slice(0, 10));
    }
  }
  const spansYears = first.slice(0, 4) !== last.slice(0, 4);
  const label = (date: string, end: boolean): string => {
    if (yearly || end) return dayLabel(date, yearly);
    if (date.slice(8) === "01" && daysBetween(first, last) > 75) {
      const month = MONTH_SHORT.format(noon(date));
      return spansYears ? `${month} '${date.slice(2, 4)}` : month;
    }
    return DAY_SHORT.format(noon(date));
  };
  // Leave out an inner label that would crowd an end label (those are the widest).
  const gap = daysBetween(first, last) / most;
  const kept = inner.filter(
    (d) => daysBetween(first, d) >= gap && daysBetween(d, last) >= gap,
  );
  return [
    { date: first, label: label(first, true) },
    ...kept.map((date) => ({ date, label: label(date, false) })),
    { date: last, label: label(last, true) },
  ];
}
