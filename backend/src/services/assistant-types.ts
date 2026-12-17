/** Shapes shared by the assistant and its tools. */

/** A date range a lookup used, with how to say it ("last month"). */
export interface ResolvedPeriod {
  from: string;
  to: string;
  label: string;
}

/** A chart for an answer, drawn by the page from these figures (in minor units). Never sent to the model. */
export type AssistantChart =
  | {
      kind: "bars";
      title: string;
      period: ResolvedPeriod;
      currency: string;
      rows: Array<{ label: string; valueMinor: number; color: string | null }>;
    }
  | {
      kind: "columns";
      title: string;
      period: ResolvedPeriod;
      currency: string;
      series: Array<{ key: string; label: string }>;
      groups: Array<{ label: string; values: number[] }>;
    }
  | {
      kind: "line";
      title: string;
      period: ResolvedPeriod;
      currency: string;
      points: Array<{ date: string; valueMinor: number }>;
    };

/** What one chat collects from its tool calls, besides the text the model reads. */
export interface ToolContext {
  periods: ResolvedPeriod[];
  charts: AssistantChart[];
}
