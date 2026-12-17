import { formatMinor } from "../../lib/money";
import { formatDay } from "../../lib/time";
import type { AssistantTable, TxRow } from "../../types/api";

export const money = (row: Pick<TxRow, "amountMinor" | "currency">) =>
  formatMinor(row.amountMinor, row.currency || "USD");

export const cellClass = "border-b border-slate-200 px-2 py-1 dark:border-slate-700";
export const headClass =
  "border-b border-slate-300 px-2 py-1 text-left font-semibold dark:border-slate-600";

/** Transactions an answer brought up. */
export function TransactionTable({ table }: { table: AssistantTable }) {
  return (
    <figure className="my-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <figcaption className="mb-2 text-sm font-semibold">{table.title}</figcaption>
      {table.rows.length === 0 ? (
        <p className="text-sm text-slate-500">No transactions match.</p>
      ) : (
        <div className="max-h-96 overflow-auto">
          <table className="min-w-full border-collapse text-sm">
            <thead>
              <tr>
                <th className={headClass}>Date</th>
                <th className={headClass}>Merchant</th>
                <th className={headClass}>Account</th>
                <th className={headClass}>Category</th>
                <th className={`${headClass} text-right`}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r) => (
                <tr key={r.id}>
                  <td className={`${cellClass} whitespace-nowrap`}>{formatDay(r.date)}</td>
                  <td className={cellClass}>{r.merchant}</td>
                  <td className={cellClass}>{r.account}</td>
                  <td className={cellClass}>{r.category ?? "Uncategorized"}</td>
                  <td className={`${cellClass} text-right whitespace-nowrap tabular-nums`}>
                    {money(r)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {table.total > table.rows.length && (
        <p className="mt-2 text-xs text-slate-500">
          Showing {table.rows.length} of {table.total}.
        </p>
      )}
    </figure>
  );
}
