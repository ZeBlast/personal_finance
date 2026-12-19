import { useEffect, useState } from "react";
import { api, errorMessage } from "../api/client";
import { buttonClass, inputClass } from "../components/investments/styles";
import {
  parsePlanDraft,
  PaymentPlanFields,
  planDraft,
  savePaymentPlan,
} from "../components/planning/PaymentPlanFields";
import { useApi } from "../hooks/useApi";
import { roundTicks } from "../components/charts/math";
import { useMeasuredWidth } from "../hooks/useMeasuredWidth";
import { formatAxisMoney, formatMinor, parseMoneyToMinor } from "../lib/money";
import { monthLabel, monthOf, shiftMonth, today } from "../lib/period";
import { announceDataChanged } from "../lib/syncEvents";
import type { Settings } from "../types/api";
import type { PaymentPlan } from "../types/planning";

export interface PayoffPlan {
  months: number | null;
  totalInterestMinor: number;
  monthlyPaymentMinor: number;
  debts: Array<{ id: number; name: string; payoffMonth: number | null; interestMinor: number }>;
  balances: number[];
}

export interface DebtOverview {
  debts: Array<{
    id: number;
    name: string;
    type: string;
    balanceMinor: number;
    aprBps: number | null;
    minimumMinor: number;
    minimumEstimated: boolean;
    /** A card's payment plan; null for a loan. */
    paymentPlan: PaymentPlan | null;
    /** Paid on it each month: what the card's plan pays, or the minimum. */
    paymentMinor: number;
    inPlan: boolean;
  }>;
  missingRate: string[];
  /** Cards left out of the plan because they are paid in full each month. */
  paidInFull: string[];
  strategy: "avalanche" | "snowball";
  extraMinor: number;
  plan: PayoffPlan;
  minimumsOnly: PayoffPlan;
}

const money = (n: number) => formatMinor(n, "USD");

/** "24.99" (percent) as hundredths of a percent, or null. Pure. */
export function parseApr(text: string): number | null {
  const t = text.trim().replace(/%$/, "");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  const bps = Math.round(Number(t) * 100);
  return bps <= 10_000 ? bps : null;
}

/** When a plan is done, in words: "March 2028 (17 months)". Pure. */
export function payoffWhen(months: number | null, now: string = today()): string {
  if (months === null) return "never: the payments do not cover the interest";
  if (months === 0) return "already paid";
  return `${monthLabel(shiftMonth(monthOf(now), months), "long")} (${months} month${months === 1 ? "" : "s"})`;
}

/** Cards and loans: what they cost in interest, and how soon paying a little more clears them. */
export function DebtPage() {
  const [extra, setExtra] = useState("100");
  const [strategy, setStrategy] = useState<DebtOverview["strategy"]>("avalanche");
  const extraMinor = parseMoneyToMinor(extra, "USD", { allowZero: true }) ?? 0;
  const { data, error, reload } = useApi<DebtOverview>(
    `/debt?extraMinor=${extraMinor}&strategy=${strategy}`,
  );
  const plan = data?.plan;
  const base = data?.minimumsOnly;
  // The extra the forecast counts (a setting), which can differ from the one being tried here.
  const settings = useApi<Settings>("/settings");
  const counted = settings.data?.debtExtraInForecastMinor ?? 0;
  async function countInForecast(minor: number): Promise<void> {
    await api("/settings", {
      method: "PATCH",
      body: JSON.stringify({ debtExtraInForecastMinor: minor }),
    });
    settings.reload();
    announceDataChanged();
  }

  return (
    <section className="@container max-w-6xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Debt payoff</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Enter each card&apos;s or loan&apos;s interest rate (and its minimum, if you know it) to
          see when it is paid off and what paying a little more each month saves.
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {data && data.debts.length === 0 && (
        <p className="text-sm text-slate-500">No card or loan owes anything right now.</p>
      )}
      {data && data.debts.length > 0 && (
        <div className="grid items-start gap-4 @min-[60rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="space-y-2 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
            <h2 className="font-semibold">What you owe</h2>
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.debts.map((d) => (
                <DebtRow key={d.id} debt={d} onSaved={reload} />
              ))}
            </ul>
            {data.missingRate.length > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Left out of the plan until their rate is entered: {data.missingRate.join(", ")}.
              </p>
            )}
            {data.paidInFull.length > 0 && (
              <p className="text-xs text-slate-500">
                Paid in full each month, so left out of the plan: {data.paidInFull.join(", ")}. If
                you carry a balance on one, choose the minimum or a set amount for it.
              </p>
            )}
          </div>

          <div className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
            <h2 className="font-semibold">The plan</h2>
            <div className="flex flex-wrap gap-3 text-sm">
              <label className="block">
                <span className="font-medium">Extra each month</span>
                <input
                  inputMode="decimal"
                  value={extra}
                  onChange={(e) => setExtra(e.target.value)}
                  className={`${inputClass} w-28`}
                />
              </label>
              <fieldset>
                <legend className="font-medium">Put the extra on</legend>
                <label className="mr-3 inline-flex items-center gap-1">
                  <input
                    type="radio"
                    checked={strategy === "avalanche"}
                    onChange={() => setStrategy("avalanche")}
                  />
                  Highest rate first
                </label>
                <label className="inline-flex items-center gap-1">
                  <input
                    type="radio"
                    checked={strategy === "snowball"}
                    onChange={() => setStrategy("snowball")}
                  />
                  Smallest balance first
                </label>
              </fieldset>
            </div>
            {plan && base && plan.debts.length > 0 && (
              <>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-slate-500">Paying each month</dt>
                  <dd className="tabular-nums">{money(plan.monthlyPaymentMinor)}</dd>
                  <dt className="text-slate-500">Debt-free</dt>
                  <dd>{payoffWhen(plan.months)}</dd>
                  <dt className="text-slate-500">Interest paid</dt>
                  <dd className="tabular-nums">{money(plan.totalInterestMinor)}</dd>
                </dl>
                {base.months !== plan.months && (
                  <p className="rounded-md bg-gain-50 px-3 py-2 text-sm text-gain-900 dark:bg-gain-950/40 dark:text-gain-200">
                    Against the minimums alone ({payoffWhen(base.months)}
                    {base.months !== null &&
                      `, ${money(base.totalInterestMinor)} of interest`}):{" "}
                    {base.months !== null && plan.months !== null
                      ? `${base.months - plan.months} months sooner and ${money(base.totalInterestMinor - plan.totalInterestMinor)} less interest.`
                      : "this plan pays it off."}
                  </p>
                )}
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={counted > 0}
                    disabled={extraMinor === 0}
                    onChange={(e) => void countInForecast(e.target.checked ? extraMinor : 0)}
                  />
                  <span>
                    Count {money(counted > 0 ? counted : extraMinor)} a month in the cash forecast
                    <span className="block text-xs text-slate-500">
                      Taken off on the 1st of each month until the plan is done, so the forecast and
                      safe-to-spend do not treat it as free cash.
                      {counted > 0 && counted !== extraMinor && (
                        <>
                          {" "}
                          <button
                            type="button"
                            className="text-brand-600 underline"
                            onClick={() => void countInForecast(extraMinor)}
                          >
                            Use {money(extraMinor)} instead
                          </button>
                        </>
                      )}
                    </span>
                  </span>
                </label>
                <BalanceChart
                  plan={plan.balances}
                  minimums={base.balances}
                  planMonths={plan.months}
                  minimumsMonths={base.months}
                />
                <ol className="space-y-1 text-sm">
                  {plan.debts.map((d) => (
                    <li key={d.id} className="flex justify-between gap-2">
                      <span>{d.name}</span>
                      <span className="text-slate-500">
                        {d.payoffMonth === null
                          ? "not paid off"
                          : monthLabel(shiftMonth(monthOf(today()), d.payoffMonth))}{" "}
                        · {money(d.interestMinor)} interest
                      </span>
                    </li>
                  ))}
                </ol>
              </>
            )}
            <p className="text-xs text-slate-500">
              An estimate: interest is charged monthly at the rate you enter, and new purchases are
              not counted. Highest rate first pays the least interest; smallest balance first clears
              whole debts sooner.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

function DebtRow({ debt, onSaved }: { debt: DebtOverview["debts"][number]; onSaved: () => void }) {
  const [apr, setApr] = useState(debt.aprBps === null ? "" : (debt.aprBps / 100).toFixed(2));
  const [minimum, setMinimum] = useState(
    debt.minimumEstimated ? "" : (debt.minimumMinor / 100).toFixed(2),
  );
  const [plan, setPlan] = useState(() =>
    planDraft(debt.paymentPlan ?? { kind: "full", fixedMinor: null }),
  );
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [apr, minimum, plan]);

  async function save(): Promise<void> {
    const paymentPlan = debt.paymentPlan === null ? null : parsePlanDraft(plan, "USD");
    if (paymentPlan !== null && "error" in paymentPlan) return setError(paymentPlan.error);
    // A card paid in full needs no rate: its plan can be saved on its own.
    const planOnly = paymentPlan !== null && apr.trim() === "" && minimum.trim() === "";
    const aprBps = parseApr(apr);
    if (!planOnly && aprBps === null) {
      return setError("Enter the rate as a percent, such as 24.99.");
    }
    const minimumMinor = minimum.trim() === "" ? null : parseMoneyToMinor(minimum, "USD");
    if (minimum.trim() !== "" && minimumMinor === null) {
      return setError("Enter the minimum as an amount, or leave it empty to estimate it.");
    }
    try {
      if (paymentPlan !== null) await savePaymentPlan(debt.id, paymentPlan);
      if (!planOnly) {
        await api(`/debt/${debt.id}`, {
          method: "PUT",
          body: JSON.stringify({ aprBps, minimumMinor }),
        });
      }
      onSaved();
      announceDataChanged();
    } catch (e) {
      setError(errorMessage(e, "Could not save that."));
    }
  }

  return (
    <li className="space-y-1 py-2 text-sm">
      <div className="flex justify-between gap-2">
        <span className="font-medium">{debt.name}</span>
        <span className="tabular-nums">{money(debt.balanceMinor)}</span>
      </div>
      {debt.paymentPlan !== null && (
        <PaymentPlanFields
          draft={plan}
          onChange={setPlan}
          minimumMinor={debt.minimumMinor}
          minimumEstimated={debt.minimumEstimated}
          currency="USD"
        />
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label className="block text-xs">
          Rate (APR %)
          <input
            inputMode="decimal"
            value={apr}
            placeholder="24.99"
            onChange={(e) => setApr(e.target.value)}
            className={`${inputClass} w-24`}
          />
        </label>
        <label className="block text-xs">
          Minimum a month
          <input
            inputMode="decimal"
            value={minimum}
            placeholder={`about ${(debt.minimumMinor / 100).toFixed(0)}`}
            onChange={(e) => setMinimum(e.target.value)}
            className={`${inputClass} w-28`}
          />
        </label>
        <button type="button" className={buttonClass} onClick={() => void save()}>
          Save
        </button>
      </div>
      {debt.minimumEstimated && (
        <p className="text-xs text-slate-500">
          Minimum estimated as a month&apos;s interest plus 1% ({money(debt.minimumMinor)}).
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}
    </li>
  );
}

/** The month a plan ends, for a chart label: "Oct 2029", or "Not paid off". Pure. */
export function payoffMonthLabel(months: number | null, now: string = today()): string {
  return months === null ? "Not paid off" : monthLabel(shiftMonth(monthOf(now), months));
}

const CHART = { left: 44, right: 12, top: 16, bottom: 22, height: 170, labelWidth: 56 };

/**
 * How many months the chart spans: all of both lines, unless the minimums-only line runs far past
 * the plan, when it stops at two and a half times the plan's length (at least five years) so the
 * plan keeps room to be read. Pure.
 */
export function chartMonths(plan: number, minimums: number): number {
  const longest = Math.min(Math.max(plan, minimums), 361);
  return Math.min(longest, Math.max(61, Math.ceil(plan * 2.5)));
}

/**
 * What is owed month by month: this plan against the minimums only, with round gridlines, the end
 * dates, and the gap between the two shaded. Hover, or focus and use the arrow keys, for a month's
 * figures.
 */
function BalanceChart({
  plan,
  minimums,
  planMonths,
  minimumsMonths,
}: {
  plan: number[];
  minimums: number[];
  planMonths: number | null;
  minimumsMonths: number | null;
}) {
  const { ref, width } = useMeasuredWidth();
  const [hover, setHover] = useState<number | null>(null);
  const length = chartMonths(plan.length, minimums.length);
  const cut = Math.max(plan.length, minimums.length) > length;
  const at = (values: number[], i: number) => (i < values.length ? values[i]! : 0);
  const grid = roundTicks(0, Math.max(1, ...plan.slice(0, length), ...minimums.slice(0, length)));
  const top = grid.high;
  const plotWidth = Math.max(1, width - CHART.left - CHART.right);
  const baseline = CHART.height - CHART.bottom;
  const x = (i: number) => CHART.left + (i / Math.max(1, length - 1)) * plotWidth;
  const y = (v: number) => CHART.top + (1 - v / top) * (baseline - CHART.top);
  const months = Array.from({ length }, (_, i) => i);
  const line = (values: number[]) =>
    values
      .slice(0, length)
      .map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`)
      .join(" ");
  // The gap between the two lines: along the minimums, back along the plan (zero once it is paid).
  const gap = `M${[
    ...months.map((i) => `${x(i).toFixed(1)},${y(at(minimums, i)).toFixed(1)}`),
    ...[...months].reverse().map((i) => `${x(i).toFixed(1)},${y(at(plan, i)).toFixed(1)}`),
  ].join("L")}Z`;
  const planEnd = x(Math.min(plan.length, length) - 1);
  const minimumsEnd = x(Math.min(minimums.length, length) - 1);
  // Each label sits just above the baseline at the end of its line; the second goes higher if close.
  const planOnLeft = planEnd > width - CHART.right - CHART.labelWidth;
  const crowded = minimumsEnd - planEnd < CHART.labelWidth * 2 + 8;
  const now = today();
  const axisText = "fill-slate-500 text-[11px] dark:fill-slate-400";
  const endText =
    "text-[11px] font-medium tabular-nums stroke-white dark:stroke-slate-900 [paint-order:stroke]";
  const step = (by: number) =>
    setHover((h) =>
      h === null ? (by > 0 ? 0 : length - 1) : Math.min(length - 1, Math.max(0, h + by)),
    );
  const share = hover === null ? 0 : x(hover) / width;
  return (
    <figure>
      <div ref={ref} className="relative">
        <svg
          width={width}
          height={CHART.height}
          className="block cursor-crosshair touch-none rounded outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          role="img"
          tabIndex={0}
          aria-label={`What is owed over time. This plan is paid off ${payoffMonthLabel(planMonths, now)}; the minimums only, ${payoffMonthLabel(minimumsMonths, now)}. Use the arrow keys for each month's figures.`}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const fraction = (e.clientX - box.left - CHART.left) / plotWidth;
            setHover(Math.min(length - 1, Math.max(0, Math.round(fraction * (length - 1)))));
          }}
          onPointerLeave={() => setHover(null)}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              // Shift steps a year at a time.
              step((e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 12 : 1));
            } else if (e.key === "Escape") setHover(null);
          }}
        >
          {grid.values.map((v) => (
            <g key={v}>
              <line
                x1={CHART.left}
                x2={width - CHART.right}
                y1={y(v)}
                y2={y(v)}
                className={
                  v === 0
                    ? "stroke-slate-400 dark:stroke-slate-500"
                    : "stroke-slate-200 dark:stroke-slate-700"
                }
              />
              <text
                x={CHART.left - 6}
                y={y(v) + 4}
                textAnchor="end"
                className={`${axisText} tabular-nums`}
              >
                {formatAxisMoney(v)}
              </text>
            </g>
          ))}
          <text x={CHART.left} y={CHART.height - 6} className={axisText}>
            {payoffMonthLabel(0, now)}
          </text>
          <text x={width - CHART.right} y={CHART.height - 6} textAnchor="end" className={axisText}>
            {payoffMonthLabel(length - 1, now)}
            {cut ? " →" : ""}
          </text>
          <path d={gap} className="fill-brand-500" fillOpacity={0.1} />
          <polyline
            points={line(minimums)}
            fill="none"
            strokeWidth={1.5}
            className="stroke-slate-400"
          />
          <polyline
            points={line(plan)}
            fill="none"
            strokeWidth={2}
            className="stroke-brand-600 dark:stroke-brand-400"
          />
          <text
            x={planOnLeft ? planEnd : planEnd + 4}
            y={baseline - 6}
            textAnchor={planOnLeft ? "end" : "start"}
            strokeWidth={3}
            className={`${endText} fill-brand-700 dark:fill-brand-300`}
          >
            {payoffMonthLabel(planMonths, now)}
          </text>
          <text
            x={minimumsEnd}
            y={baseline - 6 - (crowded ? 14 : 0)}
            textAnchor="end"
            strokeWidth={3}
            className={`${endText} fill-slate-600 dark:fill-slate-300`}
          >
            {cut
              ? `→ ${payoffMonthLabel(minimumsMonths, now)}`
              : payoffMonthLabel(minimumsMonths, now)}
          </text>
          {hover !== null && (
            <g pointerEvents="none">
              <line
                x1={x(hover)}
                x2={x(hover)}
                y1={CHART.top}
                y2={baseline}
                className="stroke-slate-400 dark:stroke-slate-500"
                strokeDasharray="3 3"
              />
              <circle cx={x(hover)} cy={y(at(minimums, hover))} r={4} className="fill-slate-400" />
              <circle
                cx={x(hover)}
                cy={y(at(plan, hover))}
                r={4}
                className="fill-brand-600 dark:fill-brand-400"
              />
            </g>
          )}
        </svg>
        {hover !== null && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 min-w-40 rounded-md border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs shadow-md dark:border-slate-600 dark:bg-slate-800/95"
            style={
              share > 0.6 ? { right: `${(1 - share) * 100 + 2}%` } : { left: `${share * 100 + 2}%` }
            }
          >
            <div className="mb-0.5 font-medium">{payoffMonthLabel(hover, now)}</div>
            <div className="flex justify-between gap-3">
              <span className="text-brand-700 dark:text-brand-300">This plan</span>
              <span className="tabular-nums">{money(at(plan, hover))}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-600 dark:text-slate-300">Minimums only</span>
              <span className="tabular-nums">{money(at(minimums, hover))}</span>
            </div>
          </div>
        )}
      </div>
      <figcaption className="text-xs text-slate-500">
        <span className="text-brand-600">This plan</span> against{" "}
        <span className="text-slate-400">the minimums only</span>. The shaded gap is how much less
        you would owe each month.
        {cut ? " The minimums-only line runs on past the right edge." : ""}
      </figcaption>
    </figure>
  );
}
