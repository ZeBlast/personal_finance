import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { LineChart } from "../components/charts/LineChart";
import { BRAND_COLOR, NEUTRAL_COLOR } from "../components/charts/palette";
import { Loading } from "../components/common/Loading";
import { buttonClass, primaryClass } from "../components/common/styles";
import { ScenarioDialog, useScenarioPickers } from "../components/views/ScenarioDialog";
import { ScenarioPicker, useChosenScenario } from "../components/views/ScenarioPicker";
import { useApi } from "../hooks/useApi";
import { termText } from "../lib/loan";
import { formatAxisMoney, formatMinor } from "../lib/money";
import { defaultSaving, projectOutlook } from "../lib/outlook";
import { today } from "../lib/period";
import { differenceText, signedMoney } from "../lib/scenarios";
import { formatDay } from "../lib/time";
import type { ScenarioComparison, ScenarioEffects } from "../types/planning";
import type { OutlookInputs, YearAhead } from "../types/planTools";

/** The cash forecast's reach: six months. */
const DAYS = 180;
/** Sixty years of months, as far as the long view goes. */
const MONTHS = 720;
const YEAR_CHOICES = [10, 20, 30] as const;

const monthShort = (month: string): string =>
  new Date(`${month}-15T12:00:00`).toLocaleString(undefined, { month: "short", year: "2-digit" });

/** The lowest balance after today, or today's when nothing is lower. Pure. */
function lowestAhead(days: Array<{ date: string; balanceMinor: number }>, todayDate: string) {
  const later = days.filter((d) => d.date > todayDate);
  return later.length === 0
    ? (days[0]?.balanceMinor ?? 0)
    : Math.min(...later.map((d) => d.balanceMinor));
}

function Stat({
  label,
  value,
  note,
  warn,
}: {
  label: string;
  value: string;
  note?: string | undefined;
  warn?: boolean;
}) {
  return (
    <div className="rounded-md border border-slate-200 px-3 py-2 dark:border-slate-700">
      <dt className="text-xs text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className={`text-lg font-semibold tabular-nums ${warn ? "text-loss-600" : ""}`}>
        {value}
      </dd>
      {note && <dd className="text-xs text-violet-700 dark:text-violet-300">{note}</dd>}
    </div>
  );
}

/**
 * Planning > What if: one saved scenario (a new loan, a raise, a bill that goes up) followed from
 * the next six months of cash, through the next twelve months, to the years ahead, each drawn
 * against how things are now. Nothing here changes your data.
 */
export function WhatIfPage() {
  const pick = useChosenScenario();
  const [managing, setManaging] = useState(false);
  const pickers = useScenarioPickers(managing);
  const [years, setYears] = useState<(typeof YEAR_CHOICES)[number]>(10);
  const id = pick.chosen?.id;
  const day = today();

  const compare = useApi<ScenarioComparison>(
    id ? `/forecast/scenarios/${id}/compare?days=${DAYS}&today=${day}` : null,
  );
  const baseYear = useApi<YearAhead>(id ? `/year-ahead?today=${day}` : null);
  const altYear = useApi<YearAhead>(id ? `/year-ahead?today=${day}&scenario=${id}` : null);
  const inputs = useApi<OutlookInputs>(id ? `/outlook?today=${day}` : null);
  const effects = useApi<ScenarioEffects>(
    id ? `/forecast/scenarios/${id}/effects?months=${MONTHS}&today=${day}` : null,
  );

  const outlooks = useMemo(() => {
    if (!inputs.data || !effects.data) return null;
    const options = {
      years,
      savingPerMonthMinor: defaultSaving(inputs.data),
      rates: [0.03, 0.05, 0.07] as const,
      multiple: 25,
    };
    return {
      base: projectOutlook(inputs.data, options),
      alt: projectOutlook(inputs.data, options, effects.data),
    };
  }, [inputs.data, effects.data, years]);

  const currency = compare.data?.alt.currency ?? effects.data?.currency ?? "USD";
  const money = (n: number) => formatMinor(n, currency);
  const name = pick.chosen?.name ?? "";
  const error =
    compare.error ?? baseYear.error ?? altYear.error ?? inputs.error ?? effects.error ?? null;
  const ready =
    compare.data && baseYear.data && altYear.data && outlooks && effects.data ? true : false;

  // The figures for the tiles.
  const lows =
    compare.data &&
    ({
      base: lowestAhead(compare.data.base.days, compare.data.base.today),
      alt: lowestAhead(compare.data.alt.days, compare.data.alt.today),
    } as const);
  const yearNet = (y: YearAhead | null) => (y ? y.months.reduce((n, m) => n + m.netMinor, 0) : 0);
  const netBase = yearNet(baseYear.data);
  const netAlt = yearNet(altYear.data);
  const lastBase = outlooks?.base.points.at(-1);
  const lastAlt = outlooks?.alt.points.at(-1);
  const loans = effects.data?.loans ?? [];
  const perMonth = loans.reduce((n, l) => n + l.paymentMinor, 0);
  const items = effects.data?.months.slice(0, 12).flatMap((m) => m.items) ?? [];
  const goalsLeftOut = effects.data?.notCounted.some((n) => n.reason === "goal") ?? false;

  return (
    <section className="max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">What if</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            See how a big change, like a new loan, a raise or a bigger rent, plays out over the next
            six months, the next year and the years after, next to how things are now.
          </p>
        </div>
        <div className="flex items-end gap-2">
          <div className="w-60">
            <ScenarioPicker
              label="Scenario"
              scenarios={pick.scenarios}
              chosen={pick.chosen}
              onChoose={pick.choose}
            />
          </div>
          <button type="button" className={buttonClass} onClick={() => setManaging(true)}>
            Scenarios...
          </button>
        </div>
      </div>

      {!pick.chosen && !pick.loading && (
        <div className="rounded-lg border border-dashed border-slate-300 p-6 text-sm dark:border-slate-600">
          <p className="font-medium">Pick a scenario, or make one.</p>
          <p className="mt-1 text-slate-600 dark:text-slate-300">
            A scenario is a list of changes you&apos;re thinking about: a new loan (its payment is
            worked out for you), a new regular amount, a one-off cost, or a regular payment that
            changes or stops. Saving one changes nothing real.
          </p>
          <button
            type="button"
            className={`${primaryClass} mt-3`}
            onClick={() => setManaging(true)}
          >
            New scenario
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {pick.chosen && !ready && !error && <Loading lines={8} />}

      {pick.chosen && ready && compare.data && lows && outlooks && lastBase && lastAlt && (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat
              label="New loan payments"
              value={perMonth > 0 ? `${money(perMonth)} a month` : "None"}
              note={
                loans.length === 1
                  ? `For ${termText(loans[0]!.termMonths)}, until ${formatDay(loans[0]!.lastPaymentDate)}`
                  : loans.length > 1
                    ? `${loans.length} loans`
                    : undefined
              }
            />
            <Stat
              label={`Lowest cash, next ${DAYS / 30} months`}
              value={money(lows.alt)}
              warn={lows.alt < 0}
              note={
                lows.alt === lows.base
                  ? "Same as now"
                  : `${differenceText(lows.alt - lows.base, currency)} than now`
              }
            />
            <Stat
              label="Left over, next 12 months"
              value={money(netAlt)}
              warn={netAlt < 0}
              note={
                netAlt === netBase
                  ? "Same as now"
                  : `${signedMoney(netAlt - netBase, currency)} vs now`
              }
            />
            <Stat
              label={`Net worth in ${years} years`}
              value={money(lastAlt.mid)}
              note={
                lastAlt.mid === lastBase.mid
                  ? "Same as now"
                  : `${signedMoney(lastAlt.mid - lastBase.mid, currency)} vs now`
              }
            />
          </dl>

          <div>
            <h2 className="text-lg font-semibold">Next six months: cash in the bank</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Day by day, from the cash forecast. More on{" "}
              <Link to="/planning" className="text-brand-700 hover:underline dark:text-brand-400">
                Cash forecast
              </Link>
              .
            </p>
            <div className="mt-2">
              <LineChart
                maxHeight={260}
                format={money}
                formatAxis={formatAxisMoney}
                dots={false}
                series={[
                  {
                    key: "base",
                    label: "As you are",
                    color: NEUTRAL_COLOR,
                    dashed: true,
                    points: compare.data.base.days.map((d) => ({
                      date: d.date,
                      value: d.balanceMinor,
                    })),
                  },
                  {
                    key: "alt",
                    label: `With ${name}`,
                    color: BRAND_COLOR,
                    points: compare.data.alt.days.map((d) => ({
                      date: d.date,
                      value: d.balanceMinor,
                    })),
                  },
                ]}
              />
            </div>
          </div>

          <div>
            <h2 className="text-lg font-semibold">Next twelve months: left over each month</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Money coming in less bills, spending caps and usual spending, from the{" "}
              <Link
                to="/planning/year"
                className="text-brand-700 hover:underline dark:text-brand-400"
              >
                Year ahead
              </Link>
              .
            </p>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead className="text-left text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-1 pr-3 font-medium">Month</th>
                    <th className="py-1 pr-3 text-right font-medium">As you are</th>
                    <th className="py-1 pr-3 text-right font-medium">With {name}</th>
                    <th className="py-1 text-right font-medium">Change</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                  {altYear.data!.months.map((m, k) => {
                    const b = baseYear.data!.months[k]!;
                    const change = m.netMinor - b.netMinor;
                    return (
                      <tr key={m.month}>
                        <td className="py-1 pr-3">{monthShort(m.month)}</td>
                        <td className={`py-1 pr-3 text-right ${b.short ? "text-loss-600" : ""}`}>
                          {signedMoney(b.netMinor, currency)}
                        </td>
                        <td className={`py-1 pr-3 text-right ${m.short ? "text-loss-600" : ""}`}>
                          {signedMoney(m.netMinor, currency)}
                        </td>
                        <td className="py-1 text-right text-slate-500 dark:text-slate-400">
                          {change === 0 ? "" : signedMoney(change, currency)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {items.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {items.map((i, k) => (
                  <li key={`${i.date}-${k}`} className="flex gap-3">
                    <span className="w-28 shrink-0 text-slate-500 dark:text-slate-400">
                      {formatDay(i.date)}
                    </span>
                    <span className="flex-1">{i.label}</span>
                    {i.amountMinor !== 0 && (
                      <span className="tabular-nums">{signedMoney(i.amountMinor, currency)}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">The years ahead: net worth</h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  At 5% growth a year, with what&apos;s usually left over each month invested.
                  Change these on{" "}
                  <Link
                    to="/planning/outlook"
                    className="text-brand-700 hover:underline dark:text-brand-400"
                  >
                    Long-range
                  </Link>
                  .
                </p>
              </div>
              <div role="group" aria-label="Years shown" className="flex gap-1">
                {YEAR_CHOICES.map((y) => (
                  <button
                    key={y}
                    type="button"
                    aria-pressed={years === y}
                    onClick={() => setYears(y)}
                    className={`rounded-md border px-2 py-1 text-xs ${
                      years === y
                        ? "border-brand-600 bg-brand-50 text-brand-800 dark:bg-brand-950/50 dark:text-brand-200"
                        : "border-slate-300 dark:border-slate-600"
                    }`}
                  >
                    {y} years
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-2">
              <LineChart
                maxHeight={260}
                format={money}
                formatAxis={formatAxisMoney}
                dots={false}
                series={[
                  {
                    key: "base",
                    label: "As you are",
                    color: NEUTRAL_COLOR,
                    dashed: true,
                    points: outlooks.base.points.map((p) => ({
                      date: `${p.year}-01-01`,
                      value: p.mid,
                    })),
                  },
                  {
                    key: "alt",
                    label: `With ${name}`,
                    color: BRAND_COLOR,
                    points: outlooks.alt.points.map((p) => ({
                      date: `${p.year}-01-01`,
                      value: p.mid,
                    })),
                  },
                ]}
              />
            </div>
          </div>

          {loans.length > 0 && (
            <div>
              <h2 className="text-lg font-semibold">The loans in this scenario</h2>
              <ul className="mt-2 divide-y divide-slate-200 text-sm dark:divide-slate-700">
                {loans.map((l, k) => (
                  <li key={`${l.label}-${k}`} className="py-2">
                    <span className="font-medium">{l.label}:</span> {money(l.amountMinor)} at{" "}
                    {l.aprBps / 100}% over {termText(l.termMonths)}. {money(l.paymentMinor)} a month
                    from {formatDay(l.firstPaymentDate)} to {formatDay(l.lastPaymentDate)}, and{" "}
                    {money(l.totalInterestMinor)} of interest in all.
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="text-xs text-slate-500 dark:text-slate-400">
            Estimates. The scenario only changes what you see here and on the other planning pages;
            your transactions, plans and goals stay as they are. What a loan buys, like a car,
            isn&apos;t counted as something you own, and the long view uses today&apos;s money with
            steady growth.
            {goalsLeftOut &&
              " A change to a goal's contribution shows in the cash, but not in the year or the long view, since money set aside is still yours."}
          </p>
        </>
      )}

      {managing && (
        <ScenarioDialog
          scenarios={pick.scenarios}
          pickers={pickers}
          currency={currency}
          today={day}
          days={DAYS}
          unmatched={null}
          onChanged={(savedId) => {
            pick.reload();
            compare.reload();
            altYear.reload();
            effects.reload();
            if (savedId !== undefined) pick.choose(String(savedId));
          }}
          onClose={() => setManaging(false)}
        />
      )}
    </section>
  );
}
