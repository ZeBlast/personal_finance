import type { AppDb } from "../db/client.js";
import { addMonths, firstOfMonth, lastOfMonth } from "../utils/dates.js";
import { summarize } from "./analytics.service.js";
import { cancelledSeries } from "./forecast.service.js";
import { recurringReport, seriesDatesIn, type RecurringSeries } from "./recurring.service.js";

/** Shared by the month plan and the year ahead: when recurring money is expected, by month. */

// The schedule itself now lives next to `nextAfter`, so the forecast uses it too.
export { seriesDatesIn };

export type PlanSeries = RecurringSeries & {
  /** The day its charges stop, when the user said it is cancelled. */
  stopOn: string | null;
};

const norm = (s: string): string => s.trim().toLowerCase();

/** Whether two merchant names are the same payee (any case, stray spaces). Pure. */
export function sameMerchant(a: string, b: string): boolean {
  return norm(a) === norm(b);
}

/** The recurring series that count in a plan: active and not dismissed, with any stop day. */
export function activeSeries(db: AppDb, today: string): PlanSeries[] {
  const stops = cancelledSeries(db);
  return recurringReport(db, { today })
    .series.filter((s) => s.status === "active" && !s.dismissed)
    .map((s) => ({ ...s, stopOn: stops.get(s.key) ?? null }));
}

/** A plan series' dates in a span, leaving out those on or after its stop. Pure. */
export function planDatesIn(s: PlanSeries, from: string, to: string): string[] {
  return seriesDatesIn(s.lastDate, s.cadence, from, to, s.firstDate).filter(
    (d) => s.stopOn === null || d < s.stopOn,
  );
}

const USUAL_MONTHS = 3;

/**
 * A usual month of spending per category (its own transactions, not its subcategories'; 0 is
 * uncategorized): the average of the three complete months before `baseMonth`, over the months
 * that had any spending. Refunds can leave a category below zero; it then counts as 0.
 */
export function usualByLeaf(
  db: AppDb,
  environment: string,
  baseMonth: string,
): Map<number, number> {
  const totals = new Map<number, number>();
  let months = 0;
  for (let k = 1; k <= USUAL_MONTHS; k += 1) {
    const month = addMonths(baseMonth, -k);
    const s = summarize(db, {
      from: firstOfMonth(month),
      to: lastOfMonth(month),
      groupBy: "category",
      includeTransfers: false,
      includePending: false,
      fill: false,
      environment,
    });
    if (s.totals.spendingMinor > 0) months += 1;
    for (const r of s.rows) {
      const id = Number(r.key);
      totals.set(id, (totals.get(id) ?? 0) + r.spendingMinor);
    }
  }
  const out = new Map<number, number>();
  for (const [id, total] of totals)
    out.set(id, Math.max(0, Math.round(total / Math.max(1, months))));
  return out;
}

/**
 * Usual spending with no cap, by top-level category: each uncapped category's usual month, less
 * what the plan already counts as bills there (`billsByTop`, a month's worth). Pure.
 */
export function usualLines(
  byLeaf: Map<number, number>,
  parentOf: Map<number, number | null>,
  nameOf: Map<number, string>,
  isCapped: (categoryId: number | null) => boolean,
  billsByTop: Map<number, number>,
): Array<{ topId: number; label: string; amountMinor: number }> {
  const byTop = new Map<number, number>();
  for (const [leaf, amount] of byLeaf) {
    if (leaf !== 0 && isCapped(leaf)) continue;
    const top = leaf === 0 ? 0 : (parentOf.get(leaf) ?? leaf);
    byTop.set(top, (byTop.get(top) ?? 0) + amount);
  }
  const out: Array<{ topId: number; label: string; amountMinor: number }> = [];
  for (const [top, amount] of byTop) {
    const left = amount - (billsByTop.get(top) ?? 0);
    if (left <= 0) continue;
    out.push({
      topId: top,
      label: top === 0 ? "Uncategorized" : (nameOf.get(top) ?? "Other"),
      amountMinor: left,
    });
  }
  return out.sort((a, b) => b.amountMinor - a.amountMinor);
}

/** The top-level category a bill belongs to (0 for none). Pure. */
export function topOf(categoryId: number | null, parentOf: Map<number, number | null>): number {
  if (categoryId === null) return 0;
  return parentOf.get(categoryId) ?? categoryId;
}
