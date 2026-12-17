import type { AppDb } from "../db/client.js";
import { addMonths, firstOfMonth, localToday, monthOf } from "../utils/dates.js";
import { summarize } from "./analytics.service.js";
import { fmtMoney, PERIOD_HELP, resolvePeriod } from "./assistant-periods.js";
import type { AssistantChart, ResolvedPeriod } from "./assistant-types.js";
import { netWorthSeries } from "./networth-series.service.js";
import { getSettings } from "./settings.service.js";

/**
 * The charts the assistant can put in an answer. Each is drawn from the same queries as the
 * Reports pages, so a chart never shows a figure the model typed.
 */
export const CHART_KINDS = [
  "spending_by_category",
  "spending_by_merchant",
  "spending_over_time",
  "income_vs_spending",
  "net_worth_over_time",
] as const;
type ChartKind = (typeof CHART_KINDS)[number];

const TITLES: Record<ChartKind, string> = {
  spending_by_category: "Spending by category",
  spending_by_merchant: "Spending by merchant",
  spending_over_time: "Spending by month",
  income_vs_spending: "Income and spending by month",
  net_worth_over_time: "Net worth",
};

/** Bars shown before the rest are added up as "Other". */
const TOP_BARS = 10;
/** Lines of the text summary the model reads about a chart. */
const SUMMARY_LINES = 15;

const isKind = (kind: string): kind is ChartKind =>
  (CHART_KINDS as readonly string[]).includes(kind);

/** The period a chart covers when none is asked for. */
function defaultPeriod(kind: ChartKind, today: string): ResolvedPeriod {
  if (kind === "net_worth_over_time") {
    return {
      from: firstOfMonth(addMonths(monthOf(today), -11)),
      to: today,
      label: "the last 12 months",
    };
  }
  const name =
    kind === "spending_by_category" || kind === "spending_by_merchant" ? "this_month" : "this_year";
  return resolvePeriod(name, today)!;
}

const monthsIn = (p: ResolvedPeriod): number => {
  const [fy, fm] = monthOf(p.from).split("-").map(Number) as [number, number];
  const [ty, tm] = monthOf(p.to).split("-").map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm) + 1;
};

const monthLabel = (month: string): string => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "short", year: "numeric" });
};

/**
 * One chart for an answer, with a short text version for the model to talk about. Throws, with
 * what is allowed, for an unknown kind or period (the chat hands that back to the model).
 */
export function buildChart(
  db: AppDb,
  requestedKind: string,
  period: unknown,
): { chart: AssistantChart; summary: string } {
  if (!isKind(requestedKind)) {
    throw new Error(`Unknown chart "${requestedKind}". Choose one of: ${CHART_KINDS.join(", ")}.`);
  }
  const today = localToday();
  const range =
    period === undefined || period === null || period === ""
      ? defaultPeriod(requestedKind, today)
      : resolvePeriod(period, today);
  if (!range) throw new Error(`Unknown period "${String(period)}". ${PERIOD_HELP}`);

  // A month-by-month chart of a single month says nothing: show where the money went instead.
  const kind: ChartKind =
    (requestedKind === "spending_over_time" || requestedKind === "income_vs_spending") &&
    monthsIn(range) < 2
      ? "spending_by_category"
      : requestedKind;

  const settings = getSettings(db);
  const currency = settings.currency;
  const title = `${TITLES[kind]} · ${range.label}`;
  const totals = (groupBy: "category" | "merchant" | "month") =>
    summarize(db, {
      from: range.from,
      to: range.to,
      groupBy,
      includeTransfers: false,
      includePending: true,
      fill: groupBy === "month",
      environment: settings.plaidEnvironment,
    });
  const lines = (items: string[]) =>
    [`${title} (${range.from} to ${range.to}):`, ...items.slice(0, SUMMARY_LINES)].join("\n");

  switch (kind) {
    case "spending_by_category":
    case "spending_by_merchant": {
      const ranked = totals(kind === "spending_by_category" ? "category" : "merchant")
        .rows.filter((r) => r.spendingMinor > 0)
        .sort((a, b) => b.spendingMinor - a.spendingMinor);
      const rows = ranked
        .slice(0, TOP_BARS)
        .map((r) => ({ label: r.label, valueMinor: r.spendingMinor, color: r.color }));
      const rest = ranked.slice(TOP_BARS).reduce((n, r) => n + r.spendingMinor, 0);
      if (rest > 0) rows.push({ label: "Other", valueMinor: rest, color: null });
      return {
        chart: { kind: "bars", title, period: range, currency, rows },
        summary: lines(rows.map((r) => `${r.label}: ${fmtMoney(r.valueMinor, currency)}`)),
      };
    }

    case "spending_over_time":
    case "income_vs_spending": {
      const both = kind === "income_vs_spending";
      const months = totals("month").rows;
      const groups = months.map((r) => ({
        label: monthLabel(r.key),
        values: both ? [r.incomeMinor, r.spendingMinor] : [r.spendingMinor],
      }));
      const series = both
        ? [
            { key: "income", label: "Income" },
            { key: "spending", label: "Spending" },
          ]
        : [{ key: "spending", label: "Spending" }];
      return {
        chart: { kind: "columns", title, period: range, currency, series, groups },
        summary: lines(
          groups.map((g) =>
            both
              ? `${g.label}: income ${fmtMoney(g.values[0], currency)}, spending ${fmtMoney(g.values[1], currency)}`
              : `${g.label}: ${fmtMoney(g.values[0], currency)}`,
          ),
        ),
      };
    }

    case "net_worth_over_time": {
      const series = netWorthSeries(db, {
        granularity: "month",
        from: range.from,
        to: range.to,
        today,
      });
      const points = series.points.map((p) => ({ date: p.date, valueMinor: p.netWorthMinor }));
      return {
        chart: { kind: "line", title, period: range, currency, points },
        summary: lines(points.map((p) => `${p.date}: ${fmtMoney(p.valueMinor, currency)}`)),
      };
    }
  }
}
