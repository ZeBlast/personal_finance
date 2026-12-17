import { formatMinor } from "../../lib/money";
import type { AssistantChart } from "../../types/api";
import { BarList } from "../charts/BarList";
import { ColumnChart } from "../charts/ColumnChart";
import { LineChart } from "../charts/LineChart";
import { BRAND_COLOR, colorAt } from "../charts/palette";

function isEmpty(chart: AssistantChart): boolean {
  switch (chart.kind) {
    case "bars":
      return chart.rows.length === 0;
    case "columns":
      return chart.groups.length === 0;
    case "line":
      return chart.points.length === 0;
  }
}

function Drawing({ chart }: { chart: AssistantChart }) {
  const format = (minor: number) => formatMinor(minor, chart.currency);
  switch (chart.kind) {
    case "bars":
      return (
        <BarList
          format={format}
          rows={chart.rows.map((r, i) => ({
            key: `${i}-${r.label}`,
            label: r.label,
            value: r.valueMinor,
            color: r.color,
          }))}
        />
      );
    case "columns":
      return (
        <ColumnChart
          format={format}
          series={chart.series.map((s, i) => ({ ...s, color: colorAt(i) }))}
          groups={chart.groups.map((g, i) => ({ key: `${i}-${g.label}`, ...g }))}
        />
      );
    case "line":
      return (
        <LineChart
          format={format}
          maxHeight={260}
          series={[
            {
              key: "value",
              label: chart.title,
              color: BRAND_COLOR,
              points: chart.points.map((p) => ({ date: p.date, value: p.valueMinor })),
            },
          ]}
        />
      );
  }
}

/** A chart in an answer, drawn from figures the app looked up (never from the model's text). */
export function AnswerChart({ chart }: { chart: AssistantChart }) {
  return (
    <figure className="my-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <figcaption className="mb-2 text-sm font-semibold">{chart.title}</figcaption>
      {isEmpty(chart) ? (
        <p className="text-sm text-slate-500">Nothing to chart for {chart.period.label}.</p>
      ) : (
        <Drawing chart={chart} />
      )}
    </figure>
  );
}
