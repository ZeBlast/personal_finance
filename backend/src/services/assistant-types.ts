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

/** One transaction as the chat shows it. Money out is negative, in minor units. */
export interface TxRow {
  id: number;
  date: string;
  merchant: string;
  account: string;
  category: string | null;
  amountMinor: number;
  currency: string;
  notes: string | null;
  transfer: boolean;
}

/** One transaction a proposed change touches: as it is and as it would be (null when added or deleted). */
export interface ProposalRow {
  key: string;
  before: TxRow | null;
  after: TxRow | null;
  /** Which of its fields change: category, merchant, notes, transfer, date, amount, account. */
  changed: string[];
}

/** A transaction the change cannot touch, and why. */
export interface ProposalBlocked {
  key: string;
  row: TxRow | null;
  reason: string;
}

/** A change the assistant suggests. Nothing is written until the user confirms it. */
export interface AssistantProposal {
  id: string;
  action: "update" | "delete" | "add";
  title: string;
  /** A category the change would create, when confirmed. */
  newCategory: string | null;
  rows: ProposalRow[];
  blocked: ProposalBlocked[];
  /** Matching transactions that are already as asked, so are left alone. */
  unchanged: number;
  /** The exact request (action, filter, set or transactions) as JSON, so a refinement starts from it. */
  request: string;
}

/** Transactions shown in an answer: the first rows, and how many matched in all. */
export interface AssistantTable {
  title: string;
  total: number;
  rows: TxRow[];
}

/** What one chat collects from its tool calls, besides the text the model reads. */
export interface ToolContext {
  periods: ResolvedPeriod[];
  charts: AssistantChart[];
  tables: AssistantTable[];
  /** The change the answer suggests, if any (the latest wins). */
  proposal: AssistantProposal | null;
}

export const emptyContext = (): ToolContext => ({
  periods: [],
  charts: [],
  tables: [],
  proposal: null,
});
