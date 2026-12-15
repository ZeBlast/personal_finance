import { useState } from "react";
import { api, errorMessage } from "../../api/client";
import type { DashboardList } from "../../types/analytics";

/**
 * Tabs for Today and the named dashboards, in the same style as the section tabs of Planning and
 * Transactions. Today comes first and is not a saved dashboard: choosing it changes nothing on the
 * server. Switching is disabled while a dashboard is being edited, so a half-finished edit is never
 * carried (or lost) by accident. New, Rename and Delete are in `DashboardActions`.
 */
const tabClass = (selected: boolean): string =>
  `-mb-px border-b-2 px-3 py-2 text-sm disabled:opacity-60 ${
    selected
      ? "border-blue-600 font-medium text-blue-700 dark:text-blue-300"
      : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
  }`;

export function DashboardSwitcher({
  list,
  disabled,
  today,
  onToday,
  onBoard,
  onChanged,
  onError,
}: {
  list: DashboardList;
  /** True while editing: finish with Done or Cancel first. */
  disabled: boolean;
  /** True while Today is showing rather than a saved dashboard. */
  today: boolean;
  /** Today's tab was chosen. */
  onToday: () => void;
  /** A saved dashboard's tab was chosen: called once it is the active one. */
  onBoard: () => void;
  /** Called after any change, to reload the list; `list` then shows the new active dashboard. */
  onChanged: () => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function switchTo(id: number): Promise<void> {
    // The active dashboard is only hidden behind Today: show it again, with nothing to save.
    if (id === list.active) {
      onBoard();
      return;
    }
    setBusy(true);
    try {
      await api(`/dashboards/${id}/activate`, { method: "POST", body: "{}" });
      onBoard();
      onChanged();
    } catch (e) {
      onError(errorMessage(e, "Could not switch dashboards."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="tablist"
      aria-label="Choose a dashboard"
      className="flex flex-wrap gap-1 border-b border-slate-200 @max-6xl:order-last @max-6xl:w-full dark:border-slate-700"
    >
      <button
        type="button"
        role="tab"
        aria-selected={today}
        disabled={disabled || busy}
        onClick={() => !today && onToday()}
        className={tabClass(today)}
      >
        Today
      </button>
      {list.dashboards.map((d) => {
        const selected = !today && d.id === list.active;
        return (
          <button
            key={d.id}
            type="button"
            role="tab"
            aria-selected={selected}
            disabled={disabled || busy}
            onClick={() => !selected && void switchTo(d.id)}
            className={tabClass(selected)}
          >
            {d.name}
          </button>
        );
      })}
    </div>
  );
}
