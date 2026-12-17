import type { ReactNode } from "react";
import type { ProposalState } from "../../lib/assistantStore";
import { formatDay } from "../../lib/time";
import type { AssistantProposal, ProposalRow, TxRow } from "../../types/api";
import { buttonClass, primaryClass } from "../common/styles";
import { cellClass, headClass, money } from "./TransactionTable";

type Column = {
  field: string;
  label: string;
  show: (r: TxRow) => string;
  right?: boolean;
};

const COLUMNS: Column[] = [
  { field: "date", label: "Date", show: (r) => formatDay(r.date) },
  { field: "merchant", label: "Merchant", show: (r) => r.merchant },
  { field: "account", label: "Account", show: (r) => r.account },
  { field: "category", label: "Category", show: (r) => r.category ?? "Uncategorized" },
  { field: "notes", label: "Notes", show: (r) => r.notes ?? "—" },
  { field: "transfer", label: "Transfer", show: (r) => (r.transfer ? "Yes" : "No") },
  { field: "amount", label: "Amount", show: money, right: true },
];

/** A cell: the value, or "before → after" when the change touches it. */
function Cell({ row, column }: { row: ProposalRow; column: Column }) {
  const { before, after } = row;
  let content: ReactNode;
  if (before && after && row.changed.includes(column.field)) {
    content = (
      <>
        <span className="text-slate-500">{column.show(before)}</span>
        {" → "}
        <strong className="text-brand-700 dark:text-brand-300">{column.show(after)}</strong>
      </>
    );
  } else if (after) content = column.show(after);
  else if (before) content = <span className="line-through">{column.show(before)}</span>;
  return (
    <td
      className={`${cellClass} ${column.right ? "text-right whitespace-nowrap tabular-nums" : ""}`}
    >
      {content}
    </td>
  );
}

const label = (row: ProposalRow) => (row.after ?? row.before)?.merchant ?? row.key;

const DONE: Partial<Record<ProposalState["status"], string>> = {
  cancelled: "Cancelled",
  replaced: "Replaced by a newer suggestion",
  undone: "Undone",
};

/** A change the assistant suggests: what it touches, and Confirm or Cancel. */
export function ProposalCard({
  proposal,
  state,
  onToggle,
  onConfirm,
  onCancel,
  onUndo,
}: {
  proposal: AssistantProposal;
  state: ProposalState;
  onToggle: (key: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
  onUndo: () => void;
}) {
  const pending = state.status === "pending";
  // Notes and the transfer flag get a column only when the change touches them.
  const columns = COLUMNS.filter(
    (c) =>
      (c.field !== "notes" && c.field !== "transfer") ||
      proposal.rows.some((r) => r.changed.includes(c.field)),
  );
  const chosen = proposal.rows.filter((r) => !state.excluded.includes(r.key)).length;

  return (
    <section
      aria-label={proposal.title}
      className="my-3 rounded-lg border-2 border-brand-200 p-3 dark:border-brand-900"
    >
      <h3 className="text-sm font-semibold">{proposal.title}</h3>
      {proposal.newCategory && (
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Creates the category "{proposal.newCategory}" when confirmed.
        </p>
      )}

      {proposal.rows.length > 0 ? (
        <div className="mt-2 max-h-96 overflow-auto">
          <table className="min-w-full border-collapse text-sm">
            <thead>
              <tr>
                {pending && (
                  <th className={headClass}>
                    <span className="sr-only">Include</span>
                  </th>
                )}
                {columns.map((c) => (
                  <th key={c.field} className={`${headClass} ${c.right ? "text-right" : ""}`}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {proposal.rows.map((r) => (
                <tr key={r.key} className={state.excluded.includes(r.key) ? "opacity-40" : ""}>
                  {pending && (
                    <td className={cellClass}>
                      <input
                        type="checkbox"
                        aria-label={`Include ${label(r)}`}
                        checked={!state.excluded.includes(r.key)}
                        onChange={() => onToggle(r.key)}
                      />
                    </td>
                  )}
                  {columns.map((c) => (
                    <Cell key={c.field} row={r} column={c} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-2 text-sm text-slate-500">Nothing can be changed as asked.</p>
      )}

      {proposal.unchanged > 0 && (
        <p className="mt-2 text-xs text-slate-500">{proposal.unchanged} already as asked.</p>
      )}
      {proposal.blocked.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-slate-600 dark:text-slate-300">
            {proposal.blocked.length} can't be changed
          </summary>
          <ul className="mt-1 space-y-1 pl-4">
            {proposal.blocked.map((b) => (
              <li key={b.key}>
                {b.row ? `${b.row.merchant} · ${formatDay(b.row.date)} · ${money(b.row)}: ` : ""}
                <span className="text-slate-500">{b.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {state.error && (
        <p
          role="alert"
          className="mt-2 rounded bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300"
        >
          {state.error}
        </p>
      )}

      <div className="mt-3 flex items-center gap-2 text-sm">
        {pending && proposal.rows.length > 0 && (
          <>
            <button
              type="button"
              disabled={chosen === 0}
              onClick={onConfirm}
              className={primaryClass}
            >
              Confirm ({chosen})
            </button>
            <button type="button" onClick={onCancel} className={buttonClass}>
              Cancel
            </button>
          </>
        )}
        {(state.status === "applying" || state.status === "undoing") && (
          <span className="text-slate-500 italic">Working on it…</span>
        )}
        {state.status === "applied" && (
          <>
            <span className="text-slate-700 dark:text-slate-200">
              Done · {state.changed ?? 0} changed
            </span>
            <button type="button" onClick={onUndo} className={buttonClass}>
              Undo
            </button>
          </>
        )}
        {DONE[state.status] && <span className="text-slate-500">{DONE[state.status]}</span>}
      </div>
    </section>
  );
}
