import { useState } from "react";
import { Link } from "react-router-dom";
import { formatMinor } from "../../lib/money";
import { formatDay } from "../../lib/time";
import {
  dayReading,
  firstDayOfNote,
  nextTwoWeeks,
  windowTotals,
  type TodayDay,
} from "../../lib/today";
import { holdBackLine, holdBackSummary } from "../../lib/views";
import type { Forecast } from "../../types/planning";

const dateOf = (day: string): Date => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
};
const weekday = (day: string): string =>
  dateOf(day).toLocaleDateString(undefined, { weekday: "short" });
const longDay = (day: string): string =>
  dateOf(day).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

/** The water in a day's gauge: the bucket's blue, amber at the low point, red below zero. */
function waterClass(d: TodayDay): string {
  if (d.belowZero) return "bg-red-600/80";
  if (d.isLowest) return "bg-amber-500/80";
  return "bg-blue-600/70 dark:bg-blue-500/70";
}

/**
 * One day of the strip: its name and date, a gauge whose water stands as high as the day's closing
 * cash (the same water as the spending buckets), and a dot for each bill or payment.
 */
function DayCell({
  day,
  selected,
  onSelect,
  money,
}: {
  day: TodayDay;
  selected: boolean;
  onSelect: () => void;
  money: (minor: number) => string;
}) {
  const outs = day.items.filter((i) => i.amountMinor < 0);
  const ins = day.items.filter((i) => i.amountMinor > 0);
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={dayReading(day, money, longDay)}
        title={dayReading(day, money, longDay)}
        className={`group flex w-full flex-col items-center gap-1 rounded-lg px-1 pt-1.5 pb-2 text-center transition-colors ${
          selected
            ? "bg-blue-50 ring-2 ring-blue-600 dark:bg-blue-950/50 dark:ring-blue-400"
            : "hover:bg-slate-100 dark:hover:bg-slate-800"
        }`}
      >
        <span
          className={`text-[11px] tracking-wide uppercase ${
            day.isToday ? "font-semibold text-blue-700 dark:text-blue-300" : "text-slate-500"
          }`}
        >
          {day.isToday ? "Today" : weekday(day.date)}
        </span>
        <span className="text-sm font-semibold tabular-nums">{dateOf(day.date).getDate()}</span>
        <span
          aria-hidden="true"
          className={`relative h-12 w-full max-w-9 overflow-hidden rounded-b-md border-x-2 border-b-2 ${
            day.isLowest
              ? "border-amber-500"
              : "border-slate-300 group-hover:border-slate-400 dark:border-slate-600"
          }`}
        >
          <span
            className={`pf-grow-up absolute inset-x-0 bottom-0 rounded-t-[3px] ${waterClass(day)}`}
            style={{ height: `${Math.round(day.level * 100)}%` }}
          />
        </span>
        <span aria-hidden="true" className="flex h-2 items-center gap-0.5">
          {outs.slice(0, 3).map((i, n) => (
            <span
              key={`o${n}`}
              className={`h-1.5 w-1.5 rounded-full ${i.late ? "bg-red-600" : "bg-slate-500 dark:bg-slate-400"}`}
            />
          ))}
          {ins.slice(0, 2).map((_, n) => (
            <span key={`i${n}`} className="h-1.5 w-1.5 rounded-full bg-green-600" />
          ))}
        </span>
        {day.isPayday ? (
          <span className="rounded bg-green-100 px-1 text-[10px] font-medium text-green-800 dark:bg-green-950 dark:text-green-300">
            Pay
          </span>
        ) : day.isLowest ? (
          <span className="rounded bg-amber-100 px-1 text-[10px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
            Low
          </span>
        ) : (
          <span className="h-[15px]" />
        )}
      </button>
    </li>
  );
}

/** What one chosen day holds, in full. */
function DayDetail({ day, money }: { day: TodayDay; money: (minor: number) => string }) {
  return (
    <div className="pf-fade-in rounded-lg bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-800/60">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="font-medium">
          {day.isToday ? `Today, ${longDay(day.date)}` : longDay(day.date)}
        </h3>
        <span
          className={`tabular-nums ${day.belowZero ? "text-red-700 dark:text-red-400" : "text-slate-600 dark:text-slate-300"}`}
        >
          Ends the day at {money(day.balanceMinor)}
          {day.isLowest && " · the lowest point"}
        </span>
      </div>
      {day.items.length === 0 ? (
        <p className="mt-1 text-slate-500 dark:text-slate-400">No bills or pay expected.</p>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {day.items.map((i, n) => (
            <li key={`${i.label}-${n}`} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate">
                {i.label}
                {i.source === "card_bill" && (
                  <span className="ml-1.5 text-xs text-slate-500">card bill</span>
                )}
              </span>
              <span
                className={`shrink-0 tabular-nums ${
                  i.amountMinor > 0 ? "text-green-700 dark:text-green-400" : ""
                }`}
              >
                {i.amountMinor > 0 ? "+" : "−"}
                {money(Math.abs(i.amountMinor))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {day.heldBackMinor > 0 && (
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Plus {money(day.heldBackMinor)} held back for your spending caps.
        </p>
      )}
    </div>
  );
}

/**
 * The next two weeks as a strip of days, today first: how much cash each day ends with (as water in
 * a gauge, like the spending buckets), which days bills and pay land on, and the lowest point.
 * Choosing a day lists what happens on it.
 */
export function NextTwoWeeks({ forecast }: { forecast: Forecast }) {
  const money = (n: number) => formatMinor(n, forecast.currency);
  const days = nextTwoWeeks(forecast);
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = chosen ?? firstDayOfNote(days);
  const day = days.find((d) => d.date === selected) ?? days[0];
  const totals = windowTotals(days);
  const held = holdBackSummary(forecast.days.filter((d) => days.some((x) => x.date === d.date)));

  if (days.length === 0) return null;
  const low = days.find((d) => d.isLowest);
  const weeks = [days.slice(0, 7), days.slice(7)].filter((w) => w.length > 0);

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        {totals.bills === 0
          ? "No bills expected"
          : `${totals.bills} bill${totals.bills === 1 ? "" : "s"}, ${money(totals.outMinor)} going out`}
        {totals.inMinor > 0 && `, ${money(totals.inMinor)} coming in`}
        {totals.late > 0 && (
          <span className="text-red-700 dark:text-red-400">
            {`. ${totals.late} ${totals.late === 1 ? "is" : "are"} already due`}
          </span>
        )}
        .{" "}
        {low
          ? `Lowest ${money(low.balanceMinor)} on ${formatDay(low.date)}.`
          : `Cash stays at or above today's ${money(days[0]!.balanceMinor)}.`}
      </p>
      <div className="space-y-1">
        {weeks.map((week, n) => (
          <ol
            key={week[0]!.date}
            aria-label={n === 0 ? "This week" : "Next week"}
            className="grid grid-cols-7 gap-1"
          >
            {week.map((d) => (
              <DayCell
                key={d.date}
                day={d}
                selected={d.date === day?.date}
                onSelect={() => setChosen(d.date)}
                money={money}
              />
            ))}
          </ol>
        ))}
      </div>
      {day && <DayDetail key={day.date} day={day} money={money} />}
      <p className="text-xs text-slate-500 dark:text-slate-400">
        {held && `${holdBackLine(held, money)}. `}
        <Link to="/planning" className="text-blue-600 underline dark:text-blue-400">
          The whole cash forecast
        </Link>
      </p>
    </div>
  );
}
