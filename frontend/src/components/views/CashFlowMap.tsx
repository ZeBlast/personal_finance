import type { KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useMeasuredWidth } from "../../hooks/useMeasuredWidth";
import { summaryPath } from "../../lib/analytics";
import { rolledUpTitle } from "../../lib/categoryRollup";
import { firstOfMonth, lastOfMonth } from "../../lib/period";
import {
  cashFlowModel,
  spreadLabels,
  stackColumn,
  type FlowBand,
  type FlowRow,
} from "../../lib/views";
import { colorAt } from "../charts/palette";

/** The summary a month's map is drawn from. */
export const cashFlowPath = (month: string): string =>
  summaryPath({
    from: firstOfMonth(month),
    to: lastOfMonth(month),
    groupBy: "category",
    rollupToParent: true,
  });

const SAVED = "#3a944b";
const NEUTRAL = "#92a2a4";
const LABEL_HEIGHT = 18;

function bandColor(band: FlowBand, index: number): string {
  if (band.kind === "saved") return SAVED;
  if (band.kind === "other" || band.kind === "shortfall") return NEUTRAL;
  if (band.kind === "source") return band.color ?? NEUTRAL;
  return band.color ?? colorAt(index);
}

/**
 * A curved band from one bar to the middle, `thickness` thick where it starts and `endThickness`
 * where it ends. A side's bars leave gaps between them and the middle bar does not, so a band is a
 * little thinner at its own bar than at the middle: each end then fits its bar exactly, and the
 * bands still add up to the middle bar. Pure.
 */
export function flowPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  thickness: number,
  endThickness: number = thickness,
): string {
  const mid = (x1 + x2) / 2;
  return `M${x1},${y1}C${mid},${y1} ${mid},${y2} ${x2},${y2}V${y2 + endThickness}C${mid},${y2 + endThickness} ${mid},${y1 + thickness} ${x1},${y1 + thickness}Z`;
}

/**
 * Where a month's money came from and went: income on the left, categories on the right, and what
 * was saved, or what came from savings, so both sides add up. Click a category for its transactions.
 */
export function CashFlowMap({
  rows,
  month,
  money,
  height = 360,
  childrenOf,
}: {
  rows: FlowRow[];
  month: string;
  money: (minor: number) => string;
  height?: number;
  /** The subcategories a rolled-up category adds together, to list in its tooltip. */
  childrenOf?: (label: string) => string[];
}) {
  const navigate = useNavigate();
  const { ref, width } = useMeasuredWidth();
  const model = cashFlowModel(rows);
  if (model.totalMinor === 0) {
    return (
      <p ref={ref} className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
        Nothing came in or went out this month.
      </p>
    );
  }
  const narrow = width < 620;
  const labelWidth = narrow ? 110 : 200;
  const barWidth = 10;
  const gap = 8;
  // Room above the plot for the middle bar's total.
  const top = 22;
  // Tall enough that every label has its own line.
  const drawn = Math.max(
    height,
    (Math.max(model.sources.length, model.targets.length) + 1) * LABEL_HEIGHT + top * 2,
  );
  const plot = drawn - top * 2;
  const leftX = labelWidth;
  const rightX = Math.max(leftX + 80, width - labelWidth - barWidth);
  // Income is usually one or two large bands: the room goes to where the money splits up.
  const centreX = leftX + barWidth + (rightX - leftX - barWidth) * 0.25;
  const sources = stackColumn(model.sources, model.totalMinor, plot, gap);
  const targets = stackColumn(model.targets, model.totalMinor, plot, gap);
  const sourceLabels = spreadLabels(
    sources.map((s) => s.y + s.height / 2),
    LABEL_HEIGHT,
    plot,
  );
  const targetLabels = spreadLabels(
    targets.map((t) => t.y + t.height / 2),
    LABEL_HEIGHT,
    plot,
  );
  const open = (band: FlowBand) => {
    if (band.kind !== "category") return;
    const query = new URLSearchParams({
      category: band.key === "0" ? "none" : band.key,
      from: firstOfMonth(month),
      to: lastOfMonth(month),
    });
    navigate(`/transactions?${query.toString()}`);
  };

  // Where each band meets the middle bar: stacked in order with no gaps.
  const scale = plot / model.totalMinor;
  const centre = (bands: FlowBand[]): number[] => {
    const total = bands.reduce((sum, b) => sum + b.amountMinor, 0) * scale;
    let y = top + (plot - total) / 2;
    return bands.map((b) => {
      const at = y;
      y += b.amountMinor * scale;
      return at;
    });
  };
  const fromCentre = centre(sources);
  const toCentre = centre(targets);
  const short = (label: string): string =>
    narrow && label.length > 13 ? `${label.slice(0, 12)}…` : label;

  return (
    <div ref={ref}>
      <svg
        role="img"
        aria-label={`Money in ${money(model.incomeMinor)}, money out ${money(model.spendingMinor)}. ${targets.map((t) => `${t.label} ${money(t.amountMinor)}`).join(", ")}.`}
        width={width}
        height={drawn}
        className="pf-reveal-x block"
      >
        {sources.map((s, i) => (
          <g key={s.key}>
            <title>{`${s.label}: ${money(s.amountMinor)}`}</title>
            <path
              d={flowPath(
                leftX + barWidth,
                top + s.y,
                centreX,
                fromCentre[i]!,
                s.height,
                s.amountMinor * scale,
              )}
              fill={bandColor(s, i)}
              fillOpacity={0.16}
            />
            <rect
              x={leftX}
              y={top + s.y}
              width={barWidth}
              height={s.height}
              rx={2}
              fill={bandColor(s, i)}
            />
            {Math.abs(sourceLabels[i]! - (s.y + s.height / 2)) > 4 && (
              <polyline
                points={`${leftX - 1},${top + s.y + s.height / 2} ${leftX - 6},${top + sourceLabels[i]!}`}
                fill="none"
                className="stroke-slate-300 dark:stroke-slate-600"
              />
            )}
            <text
              x={leftX - 8}
              y={top + sourceLabels[i]! + 4}
              textAnchor="end"
              className="fill-slate-900 text-xs dark:fill-slate-100"
            >
              {short(s.label)}{" "}
              <tspan className="fill-slate-500 tabular-nums dark:fill-slate-400">
                {money(s.amountMinor)}
              </tspan>
            </text>
          </g>
        ))}
        {targets.map((t, i) => (
          <g
            key={t.key}
            onClick={() => open(t)}
            // A category opens its transactions from the keyboard too, as a link.
            {...(t.kind === "category"
              ? {
                  role: "link",
                  tabIndex: 0,
                  "aria-label": `${t.label}: ${money(t.amountMinor)}. Open its transactions.`,
                  onKeyDown: (e: KeyboardEvent<SVGGElement>) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      open(t);
                    }
                  },
                }
              : {})}
            className={
              t.kind === "category"
                ? "cursor-pointer outline-none focus-visible:[&>rect]:stroke-brand-600 focus-visible:[&>rect]:stroke-2 focus-visible:[&>text]:underline"
                : undefined
            }
          >
            <title>
              {`${t.kind === "category" ? rolledUpTitle(t.label, childrenOf?.(t.label) ?? []) : t.label}: ${money(t.amountMinor)}${t.kind === "category" ? ". Click for its transactions." : ""}`}
            </title>
            <path
              d={flowPath(
                centreX,
                toCentre[i]!,
                rightX,
                top + t.y,
                t.amountMinor * scale,
                t.height,
              )}
              fill={bandColor(t, i)}
              fillOpacity={0.28}
            />
            <rect
              x={rightX}
              y={top + t.y}
              width={barWidth}
              height={t.height}
              rx={2}
              fill={bandColor(t, i)}
            />
            {Math.abs(targetLabels[i]! - (t.y + t.height / 2)) > 4 && (
              <polyline
                points={`${rightX + barWidth + 1},${top + t.y + t.height / 2} ${rightX + barWidth + 6},${top + targetLabels[i]!}`}
                fill="none"
                className="stroke-slate-300 dark:stroke-slate-600"
              />
            )}
            <text
              x={rightX + barWidth + 8}
              y={top + targetLabels[i]! + 4}
              className="fill-slate-900 text-xs dark:fill-slate-100"
            >
              {short(t.label)}{" "}
              <tspan className="fill-slate-500 tabular-nums dark:fill-slate-400">
                {money(t.amountMinor)}
              </tspan>
            </text>
          </g>
        ))}
        <rect
          x={centreX - 1.5}
          y={top + (plot - model.totalMinor * scale) / 2}
          width={3}
          height={model.totalMinor * scale}
          rx={1.5}
          className="fill-slate-300 dark:fill-slate-600"
        />
        <text
          x={centreX}
          y={top + (plot - model.totalMinor * scale) / 2 - 8}
          textAnchor="middle"
          className="fill-slate-500 text-[11px] tabular-nums dark:fill-slate-400"
        >
          {money(model.totalMinor)}
        </text>
      </svg>
    </div>
  );
}
