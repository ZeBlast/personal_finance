import { AlertTriangle, Check, CircleDot } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { CapStatusLabel } from "../charts/CapMeter";
import { SpendingBucket } from "../charts/SpendingBucket";
import { AnimatedNumber } from "../common/AnimatedNumber";
import { useBadges } from "../layout/NavBadge";
import { useApi } from "../../hooks/useApi";
import { capReading, daysLeftIn } from "../../lib/caps";
import { formatMinor } from "../../lib/money";
import { firstOfMonth, lastOfMonth, monthOf, today } from "../../lib/period";
import { formatDay } from "../../lib/time";
import { greeting, TODAY_DAYS, todayBuckets } from "../../lib/today";
import { attentionItems } from "../../lib/views";
import type { BudgetMonth } from "../../types/analytics";
import type { Forecast } from "../../types/planning";
import {
  briefSteps,
  freshnessWarning,
  holdBackNote,
  missingWarning,
  type DailyBrief,
} from "../../widgets/DailyBriefWidget";
import { WidgetState } from "../../widgets/WidgetFrame";
import { NextTwoWeeks } from "./NextTwoWeeks";

/** A part of Today: a small heading with an optional note on the right, then its content. */
function Part({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="pf-rise-in space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-slate-200 pb-1.5 dark:border-slate-700">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside && <div className="text-xs text-slate-500 dark:text-slate-400">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

const warnBox =
  "rounded bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200";

/** Safe to spend, said the way the daily brief says it, with anything that needs attention. */
function SafeToSpend({
  brief,
  forecast,
  caps,
}: {
  brief: DailyBrief;
  forecast: Forecast | null;
  caps: BudgetMonth | null;
}) {
  const badges = useBadges();
  const money = (n: number) => formatMinor(n, brief.currency);
  const items = attentionItems({
    forecast,
    brief,
    capsOver: caps?.budgets.filter((c) => c.status === "over").length ?? 0,
    capsAtRisk: caps?.budgets.filter((c) => c.status === "risk").length ?? 0,
    toReview: badges["/transactions/review"]?.count ?? 0,
    money,
  });
  const short = brief.shortMinor > 0;
  return (
    <div className="@container">
      <div className="grid gap-x-10 gap-y-4 @min-[44rem]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-2">
          <p
            className={`text-5xl font-semibold tracking-tight tabular-nums ${short ? "text-red-700 dark:text-red-400" : ""}`}
          >
            <AnimatedNumber value={brief.safeToSpendMinor} format={money} />
          </p>
          <p className="text-base text-slate-700 dark:text-slate-200">
            safe to spend until {formatDay(brief.until)}
            {brief.nextIncome
              ? `, when ${brief.nextIncome.label} brings ${money(brief.nextIncome.amountMinor)}`
              : ", with no income expected before then"}
            {brief.perDayMinor !== null && `. That is about ${money(brief.perDayMinor)} a day.`}
          </p>
          {short && (
            <p className="text-sm text-red-700 dark:text-red-400">
              {money(brief.shortMinor)} short of your goals and buffer at the lowest point.
            </p>
          )}
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Spent yesterday {money(brief.spentYesterdayMinor)}, and{" "}
            {money(brief.spentThisMonthMinor)} so far this month.
          </p>
          {freshnessWarning(brief) && (
            <p role="status" className={warnBox}>
              {freshnessWarning(brief)}
            </p>
          )}
          {missingWarning(brief) && (
            <p role="status" className={warnBox}>
              {missingWarning(brief)}
            </p>
          )}
          <details className="text-sm">
            <summary className="cursor-pointer text-xs text-blue-600 dark:text-blue-400">
              How this is worked out
            </summary>
            <ul className="mt-1.5 max-w-md space-y-1">
              {briefSteps(brief).map((s) => (
                <li key={s.label}>
                  <div className="flex justify-between gap-2">
                    <span>{s.label}</span>
                    <span className="tabular-nums">{money(s.amountMinor)}</span>
                  </div>
                  {s.note && <div className="text-xs text-slate-500">{s.note}</div>}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-slate-500">
              {holdBackNote(brief, money)} Card purchases count once, when their bill is paid.
            </p>
          </details>
        </div>
        <div>
          <h3 className="mb-2 text-xs font-medium tracking-wide text-slate-500 uppercase dark:text-slate-400">
            Needs you
          </h3>
          {items.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
              <Check aria-hidden="true" className="h-4 w-4 text-green-700 dark:text-green-400" />
              Nothing needs you right now.
            </p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {items.map((item) => (
                <li key={item.text}>
                  <Link to={item.to} className="flex items-center gap-2 hover:underline">
                    {item.tone === "warn" ? (
                      <AlertTriangle
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                      />
                    ) : (
                      <CircleDot
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400"
                      />
                    )}
                    {item.text}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** A bucket for each spending cap that matters most this month, side by side. */
function Buckets({ data, day }: { data: BudgetMonth; day: string }) {
  const money = (n: number) => formatMinor(n, "USD");
  const month = monthOf(day);
  const daysLeft = daysLeftIn(month, day);
  const { shown } = todayBuckets(data.budgets);
  if (shown.length === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-slate-300 px-4 py-3 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300">
        <span>
          Give a category a spending cap and it shows here as a bucket that fills as you spend.
        </span>
        <Link
          to="/planning/budgets"
          className="rounded-md border border-slate-300 px-3 py-1.5 font-medium hover:bg-slate-50 dark:border-slate-600 dark:hover:bg-slate-800"
        >
          Set a cap
        </Link>
      </div>
    );
  }
  return (
    <ul className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 xl:grid-cols-6">
      {shown.map((cap) => (
        <li key={cap.categoryId} className="flex min-w-0 flex-col items-center text-center">
          <div className="h-28 w-full">
            <SpendingBucket
              spentMinor={cap.spentMinor}
              capMinor={cap.availableMinor}
              expectedMinor={cap.expectedMinor}
              status={cap.status}
              label={`${cap.categoryName} spending bucket`}
              description={capReading(cap, daysLeft, money)}
            />
          </div>
          <Link
            to={`/transactions?${new URLSearchParams({
              category: String(cap.categoryId),
              from: firstOfMonth(month),
              to: lastOfMonth(month),
            }).toString()}`}
            className="mt-1 block max-w-full truncate text-sm font-semibold hover:underline"
          >
            {cap.categoryName}
          </Link>
          <div className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
            {money(cap.spentMinor)} of {money(cap.availableMinor)}
          </div>
          <div className="mt-0.5">
            <CapStatusLabel status={cap.status} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The dashboard's opening view, for the question asked every day: what can I spend, and what is
 * coming. Safe to spend and anything that needs you first, then this month's spending caps as
 * buckets, then the next two weeks day by day. It is not a grid of widgets and has nothing to edit:
 * the dashboards beside it in the tabs are the ones to arrange.
 */
export function TodayView({ now = new Date() }: { now?: Date }) {
  const day = today(now);
  const brief = useApi<DailyBrief>("/brief?bufferMinor=0");
  const forecast = useApi<Forecast>(`/forecast?days=${TODAY_DAYS}`);
  const caps = useApi<BudgetMonth>(`/budgets?month=${monthOf(day)}&today=${day}`);
  const longDate = now.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  const capCount = caps.data ? todayBuckets(caps.data.budgets) : null;
  const daysLeft = daysLeftIn(monthOf(day), day);

  return (
    <div className="max-w-6xl space-y-8">
      <p className="text-sm text-slate-500 dark:text-slate-400">
        {greeting(now.getHours())}. It is {longDate}.
      </p>

      <section aria-label="Safe to spend" className="pf-rise-in">
        <WidgetState
          loading={brief.loading}
          error={brief.error}
          empty={brief.data !== null && brief.data.accountsCounted === 0}
          emptyText="Add a checking or savings account to see what is safe to spend."
          emptyAction={{ to: "/accounts", label: "Add an account" }}
        >
          {brief.data && (
            <SafeToSpend brief={brief.data} forecast={forecast.data} caps={caps.data} />
          )}
        </WidgetState>
      </section>

      <Part
        title="Spending caps this month"
        aside={
          capCount && capCount.more > 0 ? (
            <Link to="/planning/budgets" className="text-blue-600 underline dark:text-blue-400">
              {capCount.more} more {capCount.more === 1 ? "cap" : "caps"}
            </Link>
          ) : daysLeft !== null ? (
            `${daysLeft} day${daysLeft === 1 ? "" : "s"} left in the month`
          ) : undefined
        }
      >
        <WidgetState loading={caps.loading} error={caps.error}>
          {caps.data && <Buckets data={caps.data} day={day} />}
        </WidgetState>
      </Part>

      <Part title="The next two weeks">
        <WidgetState
          loading={forecast.loading}
          error={forecast.error}
          empty={forecast.data !== null && forecast.data.accountsCounted === 0}
          emptyText="Add a checking or savings account to see the days ahead."
          emptyAction={{ to: "/accounts", label: "Add an account" }}
        >
          {forecast.data && <NextTwoWeeks forecast={forecast.data} />}
        </WidgetState>
      </Part>
    </div>
  );
}
