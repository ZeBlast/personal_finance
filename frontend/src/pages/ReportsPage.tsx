import { useState } from "react";
import { Link } from "react-router-dom";
import { CapHistoryChart, CapMeter, CapStatusLabel } from "../components/charts/CapMeter";
import { useApi } from "../hooks/useApi";
import { reportVerdict } from "../lib/caps";
import { formatMinor } from "../lib/money";
import { monthLabel, monthOf, shiftMonth, today } from "../lib/period";
import { formatDay } from "../lib/time";
import type { MonthReport } from "../types/planning";
import { Loading } from "../components/common/Loading";

/** The month-end report: how a month went, next to the month before. */
export function ReportsPage() {
  // The last whole month by default.
  const [month, setMonth] = useState(() => shiftMonth(monthOf(today()), -1));
  const { data, error, loading } = useApi<MonthReport>(`/reports/month?month=${month}`);
  const money = (n: number) => formatMinor(n, data?.currency ?? "USD");
  const change = (now: number, before: number, goodWhenLower = false) => {
    const diff = now - before;
    if (diff === 0) return <span className="text-slate-500">same as before</span>;
    const good = goodWhenLower ? diff < 0 : diff > 0;
    return (
      <span className={good ? "text-gain-700 dark:text-gain-400" : "text-red-600"}>
        {diff > 0 ? "+" : "−"}
        {money(Math.abs(diff))} vs {monthLabel(shiftMonth(month, -1))}
      </span>
    );
  };

  return (
    <section className="@container max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Monthly summary</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Income, spending, and what changed. Moves between your own accounts and card payments
            are left out.
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => setMonth(shiftMonth(month, -1))}
            className="rounded border border-slate-300 px-3 py-1 dark:border-slate-600"
          >
            ‹
          </button>
          <span className="min-w-32 text-center font-medium">{monthLabel(month, "long")}</span>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => setMonth(shiftMonth(month, 1))}
            className="rounded border border-slate-300 px-3 py-1 dark:border-slate-600"
          >
            ›
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {!data && loading && <Loading />}
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Card
              label="Income"
              value={money(data.incomeMinor)}
              sub={change(data.incomeMinor, data.previous.incomeMinor)}
            />
            <Card
              label="Spending"
              value={money(data.spendingMinor)}
              sub={change(data.spendingMinor, data.previous.spendingMinor, true)}
            />
            <Card
              label="Saved"
              value={money(data.savedMinor)}
              sub={
                data.savingsRatePercent === null ? (
                  <span className="text-slate-500">no income this month</span>
                ) : (
                  <span>{data.savingsRatePercent}% of income</span>
                )
              }
              warn={data.savedMinor < 0}
            />
            <Card
              label="Net worth change"
              value={data.netWorth.changeMinor === null ? "—" : money(data.netWorth.changeMinor)}
              sub={
                data.netWorth.endMinor === null ? (
                  <span className="text-slate-500">not enough history</span>
                ) : (
                  <span>now {money(data.netWorth.endMinor)}</span>
                )
              }
              warn={(data.netWorth.changeMinor ?? 0) < 0}
            />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Card label="Paid toward debt" value={money(data.debtPaidMinor)} />
            <Card label="Cashback earned" value={money(data.cashbackMinor)} />
            <Card
              label="Spending caps"
              value={
                data.budgets.count === 0
                  ? "None set"
                  : `${data.budgets.count - data.budgets.overspent} of ${data.budgets.count} held`
              }
              sub={
                data.budgets.count > 0 ? (
                  <span>
                    {money(data.budgets.spentMinor)} of {money(data.budgets.budgetedMinor)}
                    {data.budgets.overspent > 0 && (
                      <span className="text-red-600 dark:text-red-400">
                        {" "}
                        · {data.budgets.overspent} over
                      </span>
                    )}
                  </span>
                ) : undefined
              }
            />
            <Card label="Transactions" value={String(data.transactionCount)} />
          </div>

          <section
            aria-label="Spending caps"
            className="rounded-lg border border-slate-200 p-4 dark:border-slate-700"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-semibold">Spending caps</h2>
              <Link
                to="/planning/budgets"
                className="text-xs text-brand-600 underline dark:text-brand-400"
              >
                {data.budgets.count === 0 ? "Set a cap" : "Open spending caps"}
              </Link>
            </div>
            {data.budgets.count === 0 ? (
              <p className="mt-1 text-sm text-slate-500">
                No caps this month. With a cap on a category, this report shows whether the month
                stayed within it.
              </p>
            ) : (
              <>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                  <CapsVerdict items={data.budgets.items} money={money} />
                </p>
                <ul className="mt-3 grid gap-x-6 gap-y-3 @min-[56rem]:grid-cols-2">
                  {data.budgets.items.map((c) => (
                    <li key={c.categoryId} className="flex items-center gap-3 text-sm">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-medium">{c.label}</span>
                          <span className="shrink-0 tabular-nums">
                            {money(c.spentMinor)}
                            <span className="text-slate-500"> of {money(c.capMinor)}</span>
                          </span>
                        </div>
                        <CapMeter
                          spentMinor={c.spentMinor}
                          capMinor={c.capMinor}
                          color={c.color}
                          status={c.status === "risk" ? "ok" : c.status}
                          label={`${c.label} cap`}
                          description={`${money(c.spentMinor)} of ${money(c.capMinor)}`}
                        />
                        <div className="flex flex-wrap items-center gap-x-2">
                          <CapStatusLabel status={c.status === "risk" ? "ok" : c.status} />
                          <span className="text-xs text-slate-500">
                            {c.remainingMinor < 0
                              ? `by ${money(-c.remainingMinor)}`
                              : c.remainingMinor === 0
                                ? "Exactly at the cap"
                                : `${money(c.remainingMinor)} under`}
                          </span>
                        </div>
                      </div>
                      <CapHistoryChart history={c.history} />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          {/* Categories and the largest purchases side by side when the page has room. */}
          <div className="grid items-start gap-4 @min-[60rem]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-700">
              <h2 className="mb-2 font-semibold">Spending by category</h2>
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-1 font-medium">Category</th>
                    <th className="py-1 text-right font-medium">{monthLabel(month)}</th>
                    <th className="py-1 text-right font-medium">
                      {monthLabel(shiftMonth(month, -1))}
                    </th>
                    <th className="py-1 text-right font-medium">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {/* The biggest first, like every other list of categories. */}
                  {[...data.categories]
                    .sort((a, b) => b.spendingMinor - a.spendingMinor)
                    .map((c) => (
                      <tr key={c.label} className="border-t border-slate-100 dark:border-slate-800">
                        <td className="py-1">
                          <span
                            aria-hidden="true"
                            className="mr-2 inline-block h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: c.color ?? "#92a2a4" }}
                          />
                          {c.label}
                        </td>
                        <td className="py-1 text-right tabular-nums">{money(c.spendingMinor)}</td>
                        <td className="py-1 text-right text-slate-500 tabular-nums">
                          {money(c.previousMinor)}
                        </td>
                        <td
                          className={`py-1 text-right tabular-nums ${c.changeMinor > 0 ? "text-loss-600" : c.changeMinor < 0 ? "text-gain-700 dark:text-gain-400" : ""}`}
                        >
                          {c.changeMinor > 0 ? "+" : c.changeMinor < 0 ? "−" : ""}
                          {money(Math.abs(c.changeMinor))}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-700">
              <h2 className="mb-2 font-semibold">Largest purchases</h2>
              <ul className="space-y-1 text-sm">
                {data.largest.map((t) => (
                  <li key={t.id} className="flex justify-between gap-2">
                    <span>
                      {t.merchant}{" "}
                      <span className="text-xs text-slate-500">
                        {formatDay(t.date)} · {t.accountName}
                      </span>
                    </span>
                    <span className="tabular-nums">{money(t.amountMinor)}</span>
                  </li>
                ))}
                {data.largest.length === 0 && <li className="text-slate-500">No purchases.</li>}
              </ul>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function Card({
  label,
  value,
  sub,
  warn,
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  warn?: boolean;
}) {
  return (
    <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${warn ? "text-loss-600" : ""}`}>
        {value}
      </div>
      {sub && <div className="text-xs">{sub}</div>}
    </div>
  );
}

/** How the caps went: the count in the page's own colour, only what went over in red. */
function CapsVerdict({
  items,
  money,
}: {
  items: Parameters<typeof reportVerdict>[0];
  money: (minor: number) => string;
}) {
  const verdict = reportVerdict(items, money);
  return (
    <>
      {verdict.held}
      {verdict.over && <span className="text-loss-600 dark:text-loss-400"> {verdict.over}</span>}
    </>
  );
}
