import { useState } from "react";
import { useMeasuredWidth } from "../../hooks/useMeasuredWidth";
import { drawnSize, roundTicks } from "./math";

export interface ColumnSeries {
  key: string;
  label: string;
  color: string;
}

export interface ColumnGroup {
  key: string;
  label: string;
  /** One value per series, in the same order. */
  values: number[];
}

const DEFAULT_WIDTH = 480;
const DEFAULT_HEIGHT = 200;
const LEFT = 52;
const RIGHT = 8;
const TOP = 10;
const BOTTOM = 24;

/**
 * Columns grouped by period (one column per series), with a labelled axis, a zero line, and a tooltip
 * on each column. Negative values hang below the zero line, which is what a net cash-flow chart needs.
 * `colorFor` lets a series change color by value (for example green above zero, red below).
 */
export function ColumnChart({
  series,
  groups,
  format,
  formatAxis,
  colorFor,
  fit = false,
  drawToWidth = !fit,
}: {
  series: ColumnSeries[];
  groups: ColumnGroup[];
  format: (value: number) => string;
  formatAxis?: (value: number) => string;
  colorFor?: (value: number, seriesIndex: number) => string;
  /**
   * Shrink to fit the height of the box it is in (keeping its shape), legend included, instead of
   * growing with its width. For a dashboard widget that may be short and wide.
   */
  fit?: boolean;
  /**
   * Draw at the real width in pixels rather than scaling one drawing up or down, so its text stays
   * the same size however wide it is. Its height then follows, within limits. On unless turned
   * off, or the chart is fitted to its box.
   */
  drawToWidth?: boolean;
}) {
  const measured = useMeasuredWidth();
  /** The period under the pointer, or chosen with the arrow keys. */
  const [active, setActive] = useState<number | null>(null);
  const { width, height } = drawToWidth
    ? drawnSize(measured.width)
    : { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  const labelClass = drawToWidth ? "fill-slate-500 text-[11px]" : "fill-slate-500 text-[9px]";
  const all = groups.flatMap((g) => g.values);
  // Round gridlines that just enclose the data (5.03k tops out at 6k, not at 10k).
  const range = roundTicks(Math.min(0, ...all), Math.max(0, ...all) || 1);
  const top = range.high;
  const bottom = range.low;
  const span = top - bottom || 1;

  const plotW = width - LEFT - RIGHT;
  const plotH = height - TOP - BOTTOM;
  const y = (value: number): number => TOP + ((top - value) / span) * plotH;
  const zero = y(0);

  const groupW = plotW / Math.max(1, groups.length);
  const barW = Math.min(22, (groupW * 0.7) / Math.max(1, series.length));
  const axis = formatAxis ?? format;
  const gridValues = range.values;
  // As many period labels as fit, about one per 44px (twelve months in a narrow widget crowd).
  const labelEvery = Math.max(1, Math.ceil(groups.length / Math.max(2, Math.floor(plotW / 44))));
  const shownActive = active !== null && active < groups.length ? active : null;
  const share = shownActive === null ? 0 : (LEFT + (shownActive + 0.5) * groupW) / width;
  const step = (by: number) =>
    setActive((a) =>
      a === null
        ? by > 0
          ? 0
          : groups.length - 1
        : Math.min(groups.length - 1, Math.max(0, a + by)),
    );

  const summary = groups
    .map(
      (g) =>
        `${g.label}: ${series.map((s, i) => `${s.label} ${format(g.values[i] ?? 0)}`).join(", ")}`,
    )
    .join("; ");

  return (
    <div ref={measured.ref} className={fit ? "relative flex h-full min-h-0 flex-col" : "relative"}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={summary || "No data"}
        tabIndex={groups.length > 0 ? 0 : undefined}
        className={`rounded outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${fit ? "min-h-0 w-full flex-1" : "h-auto w-full"}`}
        // Hover, a tap, or the arrow keys once focused show a period's figures.
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          if (box.width === 0) return;
          const vx = ((e.clientX - box.left) / box.width) * width;
          const i = Math.floor((vx - LEFT) / groupW);
          setActive(i >= 0 && i < groups.length ? i : null);
        }}
        onPointerDown={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          if (box.width === 0) return;
          const vx = ((e.clientX - box.left) / box.width) * width;
          const i = Math.floor((vx - LEFT) / groupW);
          setActive(i >= 0 && i < groups.length ? i : null);
        }}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            step(e.key === "ArrowLeft" ? -1 : 1);
          } else if (e.key === "Escape") setActive(null);
        }}
      >
        {shownActive !== null && (
          <rect
            x={LEFT + shownActive * groupW}
            y={TOP}
            width={groupW}
            height={height - TOP - BOTTOM}
            className="fill-slate-100 dark:fill-slate-800"
          />
        )}
        {gridValues.map((value) => (
          <g key={value}>
            <line
              x1={LEFT}
              x2={width - RIGHT}
              y1={y(value)}
              y2={y(value)}
              className="stroke-slate-200 dark:stroke-slate-700"
              strokeWidth="1"
            />
            <text x={LEFT - 6} y={y(value) + 3} textAnchor="end" className={labelClass}>
              {axis(value)}
            </text>
          </g>
        ))}
        <line
          x1={LEFT}
          x2={width - RIGHT}
          y1={zero}
          y2={zero}
          className="stroke-slate-400"
          strokeWidth="1"
        />
        {groups.map((group, gi) => {
          const groupX = LEFT + gi * groupW;
          const used = barW * series.length;
          const startX = groupX + (groupW - used) / 2;
          return (
            <g key={group.key}>
              {series.map((s, si) => {
                const value = group.values[si] ?? 0;
                const barTop = Math.min(y(value), zero);
                const height = Math.max(Math.abs(y(value) - zero), value === 0 ? 0 : 1);
                return (
                  <rect
                    key={s.key}
                    className="pf-grow-up"
                    x={startX + si * barW}
                    y={barTop}
                    width={Math.max(1, barW - 2)}
                    height={height}
                    rx="3"
                    fill={colorFor ? colorFor(value, si) : s.color}
                    fillOpacity={0.9}
                  >
                    <title>{`${group.label}, ${s.label}: ${format(value)}`}</title>
                  </rect>
                );
              })}
              {(gi % labelEvery === 0 || gi === shownActive) && (
                <text
                  x={groupX + groupW / 2}
                  y={height - 8}
                  textAnchor="middle"
                  className={labelClass}
                >
                  {group.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {shownActive !== null && (
        <div
          role="status"
          className="pointer-events-none absolute top-0 z-10 min-w-32 rounded-md border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs shadow-md dark:border-slate-600 dark:bg-slate-800/95"
          style={
            share > 0.6 ? { right: `${(1 - share) * 100 + 2}%` } : { left: `${share * 100 + 2}%` }
          }
        >
          <div className="mb-0.5 font-medium">{groups[shownActive]!.label}</div>
          {series.map((s, si) => (
            <div key={s.key} className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-sm"
                  style={{ backgroundColor: s.color }}
                />
                {s.label}
              </span>
              <span className="font-medium tabular-nums">
                {format(groups[shownActive]!.values[si] ?? 0)}
              </span>
            </div>
          ))}
        </div>
      )}
      {series.length > 1 && (
        <ul className="mt-1 flex flex-wrap gap-3 text-xs text-slate-600 dark:text-slate-300">
          {series.map((s) => (
            <li key={s.key} className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: s.color }}
              />
              {s.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
