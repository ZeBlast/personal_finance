import { useEffect, useRef, useState } from "react";
import { AgendaView } from "../components/calendar/AgendaView";
import { FilterBar } from "../components/calendar/FilterBar";
import { ALL_SHOWN, type CalendarFilters } from "../components/calendar/filters";
import { spanTitle } from "../components/calendar/range";
import { HowThisWorks } from "../components/common/HowThisWorks";
import { usePersistentState } from "../hooks/usePersistentState";
import { setDateBasis, useDateBasis } from "../hooks/useDateBasis";
import { CalendarBoard } from "../components/calendar/CalendarBoard";
import { DayPanel } from "../components/calendar/DayPanel";
import type { DaySpan } from "../components/calendar/range";
import { useApi } from "../hooks/useApi";
import { useCategories } from "../hooks/useCategories";
import { calendarSentence, monthTitle } from "../lib/pageSummaries";
import { firstOfMonth, lastOfMonth, monthOf, today } from "../lib/period";
import type { Account } from "../types/api";
import type { PeriodSummary } from "../types/calendar";
import { Select } from "../components/common/Select";

export function CalendarPage() {
  const basis = useDateBasis();
  const todayDay = today();
  const [accountId, setAccountId] = useState("");
  const [selection, setSelection] = useState<DaySpan | null>({ from: todayDay, to: todayDay });
  const accounts = useApi<Account[]>("/accounts");
  const { categories } = useCategories();
  const [view, setView] = usePersistentState<"month" | "agenda">("pf.calendar.view", "month");
  const [filters, setFilters] = useState<CalendarFilters>(ALL_SHOWN);
  /** Days whose projected cash falls below this (cents) are marked. */
  const [lowCash, setLowCash] = usePersistentState<number>("pf.calendar.lowCash", 0);
  // The month the calendar or agenda shows, which they report up for the subtitle.
  const [month, setMonth] = useState(() => monthOf(todayDay));
  const summaryQuery = new URLSearchParams({
    from: firstOfMonth(month),
    to: lastOfMonth(month),
    dateBasis: basis,
  });
  if (accountId) summaryQuery.set("accountId", accountId);
  const summary = useApi<PeriodSummary>(`/calendar/summary?${summaryQuery}`);
  const accountName = accountId
    ? ((accounts.data ?? []).find((a) => String(a.id) === accountId)?.name ?? null)
    : null;
  // In a narrow window the panel sits below the calendar: a button leads to it while it is out
  // of sight.
  const panel = useRef<HTMLDivElement>(null);
  const [panelInView, setPanelInView] = useState(true);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const watch = new IntersectionObserver(
      ([entry]) => setPanelInView(entry?.isIntersecting ?? true),
      {
        threshold: 0.15,
      },
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // The selection stays while other controls are used; the panel's Clear (or Escape on the
  // calendar) clears it.

  return (
    <section className="flex h-full min-h-[36rem] flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Calendar</h1>
          <p className="mt-1 min-h-5 text-sm text-slate-500 dark:text-slate-400">
            {summary.data && calendarSentence(summary.data, monthTitle(month, todayDay))}
          </p>
          <HowThisWorks>
            <p>
              What happened each day, what you expect, and your notes. Click a day, or drag across
              several, to see the balance and what changed.
            </p>
            {view === "month" && (
              <p>
                Click a day, or press on one day and drag to another (or Shift+click), to total up
                the days in between. Turn the mouse wheel to change month. With the keyboard: arrows
                move, Shift+arrows stretch the span, Page Up and Page Down change month, Escape
                clears. Click a chosen day&apos;s note box to write in it; press Enter or click away
                to save. Dots on the left are the kinds of transactions that day (by category);
                logos on the right are the banks involved. ↻ marks an expected transaction, ● a
                pending one.
              </p>
            )}
          </HowThisWorks>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Show as"
            className="inline-flex overflow-hidden rounded border border-slate-300 text-sm dark:border-slate-600"
          >
            {(
              [
                ["month", "Month"],
                ["agenda", "Agenda"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => setView(value)}
                className={`px-3 py-2 ${
                  view === value
                    ? "bg-brand-600 text-white"
                    : "bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div
            data-keep-selection
            role="group"
            aria-label="Place transactions by"
            className="inline-flex overflow-hidden rounded border border-slate-300 text-sm dark:border-slate-600"
          >
            {(
              [
                ["transaction", "Transaction date"],
                ["posted", "Posted date"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={basis === value}
                onClick={() => setDateBasis(value)}
                className={`px-3 py-2 ${
                  basis === value
                    ? "bg-brand-600 text-white"
                    : "bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <Select
            data-keep-selection
            aria-label="Account"
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            className="rounded border border-slate-300 bg-white px-2 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
          >
            <option value="">All accounts</option>
            {(accounts.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <FilterBar
        filters={filters}
        onChange={setFilters}
        searchable={view === "agenda"}
        lowCash={lowCash}
        onLowCash={setLowCash}
      />
      {filters.forecast && accountId && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          The cash forecast covers all your bank accounts together, so it shows with All accounts.
        </p>
      )}

      <div className="grid gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-h-[30rem] min-w-0 lg:min-h-0">
          {view === "agenda" ? (
            <AgendaView
              accountId={accountId}
              accountName={accountName}
              summary={summary}
              filters={filters}
              onResetFilters={() => setFilters(ALL_SHOWN)}
              selection={selection}
              onSelect={setSelection}
              onMonthChange={setMonth}
            />
          ) : (
            <CalendarBoard
              accountId={accountId}
              accountName={accountName}
              summary={summary}
              filters={filters}
              lowCash={lowCash}
              selection={selection}
              onSelect={setSelection}
              onMonthChange={setMonth}
            />
          )}
        </div>
        <div ref={panel} className="flex min-w-0 flex-col lg:min-h-0">
          {selection ? (
            <DayPanel
              span={selection}
              accountId={accountId}
              accounts={accounts.data ?? []}
              categories={categories ?? []}
              today={todayDay}
              showForecast={filters.forecast && !accountId}
              lowCash={lowCash}
              onClear={() => setSelection(null)}
              onPickDay={(day) => setSelection({ from: day, to: day })}
            />
          ) : (
            <aside
              aria-label="Selected days"
              className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-500 dark:border-slate-600 dark:text-slate-400"
            >
              Choose a day to see its balance, what changed, its transactions and note, and to add a
              transaction or an expected one. Drag across days to total up a span.
            </aside>
          )}
        </div>
      </div>
      {selection && !panelInView && (
        <button
          type="button"
          onClick={() => panel.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
          className="fixed right-4 bottom-4 z-30 rounded-full bg-brand-600 px-4 py-2 text-sm font-medium text-white shadow-lg hover:bg-brand-700 lg:hidden"
        >
          Details for {spanTitle(selection)} ↓
        </button>
      )}
    </section>
  );
}
