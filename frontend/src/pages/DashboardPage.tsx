import ReactGridLayout, { useContainerWidth, type Layout } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ConfirmDialog } from "../components/common/Modal";
import { DashboardActions } from "../components/dashboard/DashboardActions";
import { DashboardSwitcher } from "../components/dashboard/DashboardSwitcher";
import { TodayView } from "../components/dashboard/TodayView";
import { Welcome } from "../components/onboarding/Welcome";
import type { Account, Settings } from "../types/api";
import { useApi } from "../hooks/useApi";
import type { DashboardList } from "../types/analytics";
import { useDashboard } from "../hooks/useDashboard";
import { GRID_COLUMNS, GRID_SCALE, nextFreeY, placeNew, toGrid } from "../widgets/layout";
import { AddWidgetDialog } from "../widgets/AddWidgetDialog";
import { fitLayout, isReadyMade, rowsFor } from "../widgets/fit";
import { addDefaultViews } from "../widgets/presets";
import { getWidget } from "../widgets/registry";
import { WidgetCard } from "../widgets/WidgetCard";
import { WidgetSettingsDialog } from "../widgets/WidgetSettingsDialog";
import type { PlacedWidget } from "../widgets/types";
import { LoadingDashboard } from "../components/common/Loading";

/** A classic row (60px) split into GRID_SCALE steps, with the gaps between them. */
const MARGIN: [number, number] = [28, 18];
const ROW_HEIGHT = (60 + MARGIN[1]) / GRID_SCALE - MARGIN[1];

const buttonClass =
  "rounded-md border border-slate-300 px-3 py-2 text-sm hover:bg-slate-100 disabled:opacity-60 dark:border-slate-600 dark:hover:bg-slate-700";
const primaryClass =
  "rounded-md bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-60";

/**
 * The grid drawn behind the widgets while editing: one line where each column and row starts, so
 * what a widget will snap to is plain to see. Pure.
 */
export function gridLines(width: number): CSSProperties {
  const column = (width - MARGIN[0] * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
  const stepX = column + MARGIN[0];
  const stepY = ROW_HEIGHT + MARGIN[1];
  const line = "var(--pf-grid-line)";
  return {
    backgroundImage: `linear-gradient(to right, ${line} 1px, transparent 1px), linear-gradient(to bottom, ${line} 1px, transparent 1px)`,
    backgroundSize: `${stepX}px ${stepY}px`,
    minHeight: stepY * 40,
  };
}

/**
 * The draggable grid. It lives in its own component so that the width measurement starts when its
 * container exists: measuring from the page itself would start while "Loading..." is shown, find
 * no container, and never measure, leaving the grid stuck at its default width.
 */
function WidgetGrid({
  layout,
  fit,
  editing,
  onLayoutChange,
  children,
}: {
  layout: Layout;
  /** For a dashboard that fits the window: where things go at this width. */
  fit?: ((width: number) => Layout) | undefined;
  editing: boolean;
  onLayoutChange: (next: Layout) => void;
  children: ReactNode;
}) {
  const { width, containerRef, mounted } = useContainerWidth();
  return (
    <div
      ref={containerRef}
      className={editing ? "pf-dash-edit" : undefined}
      style={editing ? gridLines(width) : undefined}
    >
      {mounted && (
        <ReactGridLayout
          width={width}
          layout={fit ? fit(width) : layout}
          gridConfig={{
            cols: GRID_COLUMNS,
            rowHeight: ROW_HEIGHT,
            margin: MARGIN,
            containerPadding: [0, 0],
            maxRows: Infinity,
          }}
          dragConfig={{
            enabled: editing,
            handle: ".widget-drag-handle",
            bounded: false,
            threshold: 3,
            // Pressing a button in a widget's title bar clicks it instead of starting a drag.
            cancel: "button",
          }}
          // Resize from any edge or corner.
          resizeConfig={{ enabled: editing, handles: ["se", "sw", "ne", "nw", "s", "n", "e", "w"] }}
          onLayoutChange={onLayoutChange}
        >
          {children}
        </ReactGridLayout>
      )}
    </div>
  );
}

/** A new copy's identity and place, leaving out any saved ID. */
const withoutId = ({ key, x, y }: PlacedWidget) => ({ id: undefined, key, x, y });

/**
 * One dashboard's widgets and the edit-mode controls. `switcher` is drawn beside the title and
 * `actions` beside "Edit dashboard" (not while editing).
 */
function DashboardView({
  dashboardId,
  name,
  switcher,
  actions,
}: {
  dashboardId: number;
  name: string;
  switcher: (editing: boolean) => ReactNode;
  actions: ReactNode;
}) {
  const dashboard = useDashboard(dashboardId, name);
  const { widgets, editing, update } = dashboard;
  const [adding, setAdding] = useState(false);
  const [configuring, setConfiguring] = useState<PlacedWidget | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [contentRows, setContentRows] = useState<Record<string, number>>({});

  if (widgets === null) {
    return (
      <section>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <LoadingDashboard />
      </section>
    );
  }

  const visible = widgets.filter((w) => w.enabled);
  const hidden = widgets.filter((w) => !w.enabled);

  const layout: Layout = visible.map((w) => {
    const min = getWidget(w.widgetType)?.minSize;
    // Declared minimums are in the classic units; the grid is GRID_SCALE times finer.
    const minGrid = min ? toGrid(min) : { w: 2, h: 2 };
    return { i: w.key, x: w.x, y: w.y, w: w.w, h: w.h, minW: minGrid.w, minH: minGrid.h };
  });

  // A ready-made dashboard fits the window until its layout is changed. Nothing here is saved, and
  // editing shows the plan, which is what gets saved.
  const fits = !editing && isReadyMade(widgets);
  const noteHeight = (key: string, pixels: number): void => {
    const rows = rowsFor(pixels, ROW_HEIGHT, MARGIN[1]);
    setContentRows((current) => (current[key] === rows ? current : { ...current, [key]: rows }));
  };

  /** Moving or resizing in edit mode updates the draft; ignored otherwise and when nothing changed. */
  function onLayoutChange(next: Layout): void {
    if (!editing) return;
    update((current) => {
      let changed = false;
      const result = current.map((w) => {
        const item = next.find((n) => n.i === w.key);
        if (!item || (item.x === w.x && item.y === w.y && item.w === w.w && item.h === w.h))
          return w;
        changed = true;
        return { ...w, x: item.x, y: item.y, w: item.w, h: item.h };
      });
      return changed ? result : current;
    });
  }

  const patch = (key: string, change: Partial<PlacedWidget>): void =>
    update((current) => current.map((w) => (w.key === key ? { ...w, ...change } : w)));

  const configuringDefinition = configuring ? getWidget(configuring.widgetType) : undefined;

  return (
    <section className="space-y-4">
      <div className="@container">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
          <h1 className="mr-1 text-2xl font-semibold">Dashboard</h1>
          {switcher(editing)}
          <div className="ml-auto flex flex-wrap gap-2">
            {editing ? (
              <>
                <button type="button" className={primaryClass} onClick={() => setAdding(true)}>
                  + Add widget
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => setConfirmReset(true)}
                  disabled={dashboard.saving}
                >
                  Reset to default
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={dashboard.cancelEditing}
                  disabled={dashboard.saving}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={primaryClass}
                  onClick={() => void dashboard.save()}
                  disabled={dashboard.saving}
                >
                  {dashboard.saving ? "Saving..." : "Done"}
                </button>
              </>
            ) : (
              <>
                {actions}
                <button type="button" className={buttonClass} onClick={dashboard.startEditing}>
                  Edit dashboard
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {dashboard.error && (
        <p
          role="alert"
          className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900 dark:bg-red-950/60 dark:text-red-200"
        >
          {dashboard.error}
        </p>
      )}
      {editing && (
        <div
          role="status"
          className="pf-fade-in rounded-md border border-brand-300 bg-brand-50 px-3 py-2 text-sm text-brand-900 dark:border-brand-800 dark:bg-brand-950 dark:text-brand-100"
        >
          <strong>Editing your dashboard.</strong> Drag a widget by its title to move it, and drag
          any edge or corner to resize it. Everything snaps to the grid. Press <strong>Done</strong>{" "}
          to save, or <strong>Cancel</strong> to throw the changes away.
        </div>
      )}

      {widgets.length === 0 && !editing && (
        <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500 dark:border-slate-600">
          Your dashboard is empty. Choose Edit dashboard, then + Add widget.
        </div>
      )}

      {visible.length > 0 && (
        <WidgetGrid
          layout={layout}
          fit={fits ? (width) => fitLayout(visible, width, MARGIN[0], contentRows) : undefined}
          editing={editing}
          onLayoutChange={onLayoutChange}
        >
          {visible.map((w) => (
            <div key={w.key}>
              <WidgetCard
                widget={w}
                editing={editing}
                {...(fits
                  ? { onContentHeight: (pixels: number) => noteHeight(w.key, pixels) }
                  : {})}
                onConfigure={() => setConfiguring(w)}
                onHide={() => patch(w.key, { enabled: false })}
                onRemove={() => update((current) => current.filter((x) => x.key !== w.key))}
                {...(getWidget(w.widgetType)?.singleton
                  ? {}
                  : {
                      onDuplicate: () =>
                        update((current) => [
                          ...current,
                          {
                            ...w,
                            ...withoutId(placeNew(getWidget(w.widgetType)!, current)),
                            w: w.w,
                            h: w.h,
                            config: w.config,
                          },
                        ]),
                    })}
              />
            </div>
          ))}
        </WidgetGrid>
      )}

      {editing && hidden.length > 0 && (
        <section
          aria-label="Hidden widgets"
          className="rounded-lg border border-slate-200 p-3 dark:border-slate-700"
        >
          <h2 className="text-sm font-semibold">Hidden widgets</h2>
          <ul className="mt-2 space-y-1">
            {hidden.map((w) => (
              <li key={w.key} className="flex items-center justify-between gap-3 text-sm">
                <span>{getWidget(w.widgetType)?.title ?? `Unavailable (${w.widgetType})`}</span>
                <span className="flex gap-1">
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() =>
                      // A re-shown widget goes to the bottom of the dashboard, where it will not overlap anything.
                      update((current) =>
                        current.map((x) =>
                          x.key === w.key
                            ? { ...x, enabled: true, x: 0, y: nextFreeY(current) }
                            : x,
                        ),
                      )
                    }
                  >
                    Show
                  </button>
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => update((c) => c.filter((x) => x.key !== w.key))}
                  >
                    Remove
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {adding && (
        <AddWidgetDialog
          placed={widgets}
          onClose={() => setAdding(false)}
          onAdd={(definition) => {
            update((current) => [...current, placeNew(definition, current)]);
            setAdding(false);
          }}
        />
      )}

      {configuring && configuringDefinition && (
        <WidgetSettingsDialog
          widget={configuring}
          definition={configuringDefinition}
          onCancel={() => setConfiguring(null)}
          onSave={(config) => {
            patch(configuring.key, { config });
            setConfiguring(null);
          }}
        />
      )}

      {confirmReset && (
        <ConfirmDialog
          title="Reset the dashboard?"
          message="This replaces your current widgets and their settings with the default dashboard. This cannot be undone."
          confirmLabel="Reset"
          danger
          busy={dashboard.saving}
          onConfirm={() => {
            setConfirmReset(false);
            void dashboard.resetToDefault();
          }}
          onCancel={() => setConfirmReset(false)}
        />
      )}
    </section>
  );
}

const VIEW_KEY = "pf.dashboard.view";

/**
 * What the dashboard opens on: Today, unless a saved dashboard was chosen since the app opened, so
 * coming back to the page from elsewhere keeps the dashboard you were on. Each launch starts on
 * Today again.
 */
export function openingView(): "today" | "board" {
  try {
    return sessionStorage.getItem(VIEW_KEY) === "board" ? "board" : "today";
  } catch {
    return "today";
  }
}

function rememberView(view: "today" | "board"): void {
  try {
    sessionStorage.setItem(VIEW_KEY, view);
  } catch {
    // Without storage, the dashboard simply opens on Today next time.
  }
}

/** Only one attempt at a time, however many times the page draws while it runs. */
let addingViews: Promise<void> | null = null;

export function DashboardPage() {
  const boards = useApi<DashboardList>("/dashboards");
  const [problem, setProblem] = useState<string | null>(null);
  const settings = useApi<Settings>("/settings");
  const accounts = useApi<Account[]>("/accounts");
  const [showEmpty, setShowEmpty] = useState(false);
  const [showToday, setShowToday] = useState(() => openingView() === "today");
  const choose = (view: "today" | "board"): void => {
    rememberView(view);
    setShowToday(view === "today");
  };
  const welcoming = settings.data !== null && !settings.data.welcomeDismissed;
  const reloadBoards = boards.reload;
  const reloadSettings = settings.reload;

  // The ready-made dashboards become tabs, once. A failure tries again next time the page opens.
  const viewsDue = settings.data !== null && !settings.data.dashboardViewsAdded;
  const boardNames = boards.data?.dashboards.map((d) => d.name).join("\n") ?? null;
  const accountCount = accounts.data?.length ?? null;
  useEffect(() => {
    if (!viewsDue || boardNames === null || accountCount === null || addingViews) return;
    addingViews = addDefaultViews(boardNames.split("\n"), accountCount === 0)
      .then(() => {
        reloadBoards();
        reloadSettings();
      })
      .catch(() => undefined)
      .finally(() => {
        addingViews = null;
      });
  }, [viewsDue, boardNames, accountCount, reloadBoards, reloadSettings]);

  // Before any account, a page of empty widgets says nothing: the welcome stands alone.
  if (welcoming && accounts.data?.length === 0 && !showEmpty) {
    return (
      <section className="max-w-6xl">
        <Welcome settings={settings.data!} accounts={[]} />
        <button
          type="button"
          onClick={() => setShowEmpty(true)}
          className="text-sm text-slate-500 underline"
        >
          Show the dashboard anyway
        </button>
      </section>
    );
  }

  if (boards.data === null) {
    return (
      <section>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        {boards.error ? (
          <p className="mt-2 text-sm text-red-600 dark:text-red-400">{boards.error}</p>
        ) : (
          <LoadingDashboard />
        )}
      </section>
    );
  }
  const list = boards.data;
  const switcher = (editing: boolean) => (
    <DashboardSwitcher
      list={list}
      disabled={editing}
      today={showToday}
      onToday={() => choose("today")}
      onBoard={() => choose("board")}
      onChanged={() => {
        setProblem(null);
        boards.reload();
      }}
      onError={setProblem}
    />
  );
  return (
    <>
      {welcoming && accounts.data && <Welcome settings={settings.data!} accounts={accounts.data} />}
      {problem && (
        <p
          role="alert"
          className="mb-3 rounded-md bg-red-100 px-3 py-2 text-sm text-red-900 dark:bg-red-950/60 dark:text-red-200"
        >
          {problem}
        </p>
      )}
      {showToday ? (
        <section className="space-y-4">
          <div className="@container">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
              <h1 className="mr-1 text-2xl font-semibold">Dashboard</h1>
              {switcher(false)}
            </div>
          </div>
          <TodayView />
        </section>
      ) : (
        /* Keyed by dashboard, so switching starts the new one with a clean slate. */
        <DashboardView
          key={list.active}
          dashboardId={list.active}
          name={list.dashboards.find((d) => d.id === list.active)?.name ?? ""}
          switcher={switcher}
          actions={
            <DashboardActions
              list={list}
              onChanged={() => {
                setProblem(null);
                boards.reload();
              }}
              onError={setProblem}
            />
          }
        />
      )}
    </>
  );
}
