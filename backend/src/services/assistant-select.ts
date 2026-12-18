import type { AppDb } from "../db/client.js";
import { listAccounts } from "./account.service.js";
import { parseMoney } from "./assistant-calc.js";
import { fmtMoney, PERIOD_HELP, rangeOf } from "./assistant-periods.js";
import type { ToolContext, TxRow } from "./assistant-types.js";
import { listCategories } from "./category.service.js";
import { getSettings } from "./settings.service.js";
import { listTransactions, type TransactionDto } from "./transaction.service.js";

/**
 * Which transactions the assistant means: one filter shared by the tools that read, show and
 * change transactions, resolved here to concrete rows so the model never picks rows by hand.
 */

/** The most transactions one selection may hold (Activity's bulk edit allows the same). */
export const MAX_SELECTION = 500;
const TABLE_ROWS = 200;
const ROWS_FOR_MODEL = 20;
const MAX_MERCHANTS = 100;
const UNCATEGORIZED = "uncategorized";

/** The filter's JSON schema, for tool definitions. */
export const FILTER_SCHEMA = {
  type: "object",
  description: "Which transactions. Leave a field out to not filter on it.",
  properties: {
    period: { type: "string", description: PERIOD_HELP },
    from: { type: "string", description: "Start date YYYY-MM-DD (only without period)" },
    to: { type: "string", description: "End date YYYY-MM-DD (only without period)" },
    accounts: { type: "array", items: { type: "string" }, description: "Account names" },
    merchants: {
      type: "array",
      items: { type: "string" },
      description: "Exact merchant names (as list_merchants gives them)",
    },
    categories: {
      type: "array",
      items: { type: "string" },
      description: 'Category names, or "Uncategorized"',
    },
    q: { type: "string", description: "Search text (merchant, description or amount)" },
    direction: { type: "string", enum: ["in", "out"], description: "Money in or out" },
    min_amount: { type: "number", description: "Smallest amount, dollars" },
    max_amount: { type: "number", description: "Largest amount, dollars" },
    ids: { type: "array", items: { type: "number" }, description: "Transaction ids" },
  },
} as const;

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const names = (value: unknown): string[] =>
  (Array.isArray(value) ? value : typeof value === "string" ? [value] : [])
    .filter((v): v is string => typeof v === "string" && v.trim() !== "")
    .map((v) => v.trim());

function dollars(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  const n = parseMoney(value);
  if (n === null || n < 0) throw new Error(`"${field}" must be an amount in dollars.`);
  return Math.round(n * 100);
}

export function toRow(t: TransactionDto): TxRow {
  return {
    id: t.id,
    date: t.date,
    merchant: t.merchant,
    account: t.accountName,
    category: t.category?.name ?? null,
    amountMinor: -t.amountMinor,
    currency: t.currency,
    notes: t.notes,
    transfer: t.isTransfer,
  };
}

/** The transactions a filter matches, newest first. Throws for unknown names or too many rows. */
export function resolveSelection(db: AppDb, raw: unknown, ctx?: ToolContext): TransactionDto[] {
  const f = asObject(raw);
  const range = rangeOf(f, null);
  if (range && ctx) ctx.periods.push(range);

  const wantedAccounts = names(f.accounts).map((n) => n.toLowerCase());
  let accountIds: Set<number> | null = null;
  if (wantedAccounts.length > 0) {
    const all = listAccounts(db, undefined, true);
    accountIds = new Set();
    for (const wanted of wantedAccounts) {
      const found = all.filter((a) => a.name.toLowerCase() === wanted);
      if (found.length === 0) {
        throw new Error(`No account "${wanted}". Accounts: ${all.map((a) => a.name).join(", ")}.`);
      }
      for (const a of found) accountIds.add(a.id);
    }
  }

  const wantedCategories = names(f.categories).map((n) => n.toLowerCase());
  const categoryFilter: Array<number | "none"> = [];
  if (wantedCategories.length > 0) {
    const all = listCategories(db, true);
    for (const wanted of wantedCategories) {
      if (wanted === UNCATEGORIZED) {
        categoryFilter.push("none");
        continue;
      }
      const found = all.filter((c) => c.name.toLowerCase() === wanted);
      if (found.length === 0) {
        const active = all.filter((c) => c.active).map((c) => c.name);
        throw new Error(
          `No category "${wanted}". Categories: ${active.join(", ")}, Uncategorized.`,
        );
      }
      categoryFilter.push(...found.map((c) => c.id));
    }
  }

  const merchants = new Set(names(f.merchants).map((n) => n.toLowerCase()));
  const ids = new Set(
    (Array.isArray(f.ids) ? f.ids : []).filter((v): v is number => typeof v === "number"),
  );
  const min = dollars(f.min_amount, "min_amount");
  const max = dollars(f.max_amount, "max_amount");
  const direction = f.direction === "in" || f.direction === "out" ? f.direction : undefined;

  const result = listTransactions(db, {
    environment: getSettings(db).plaidEnvironment,
    from: range?.from,
    to: range?.to,
    direction,
    category: categoryFilter.length > 0 ? categoryFilter : undefined,
    accountId: accountIds?.size === 1 ? [...accountIds][0] : undefined,
    q: typeof f.q === "string" && f.q.trim() ? f.q : undefined,
    page: 1,
    pageSize: 50_000,
    sort: "date_desc",
  });
  const rows = result.items.filter(
    (t) =>
      (accountIds === null || accountIds.has(t.accountId)) &&
      (merchants.size === 0 ||
        merchants.has(t.merchant.toLowerCase()) ||
        merchants.has(t.merchantOriginal.toLowerCase())) &&
      (ids.size === 0 || ids.has(t.id)) &&
      (min === null || Math.abs(t.amountMinor) >= min) &&
      (max === null || Math.abs(t.amountMinor) <= max),
  );
  if (rows.length > MAX_SELECTION || result.total > result.items.length) {
    throw new Error(
      `That matches ${Math.max(rows.length, result.total)} transactions; narrow it to ${MAX_SELECTION} or fewer (a shorter period, or particular accounts, merchants or categories).`,
    );
  }
  return rows;
}

/** A row for the model to read. */
export const rowForModel = (r: TxRow) => ({
  id: r.id,
  date: r.date,
  merchant: r.merchant,
  account: r.account,
  category: r.category ?? "Uncategorized",
  amount: fmtMoney(r.amountMinor, r.currency),
});

/** The merchants in a selection, so the model can judge which fit a description. */
export function listMerchantsTool(
  db: AppDb,
  args: Record<string, unknown>,
  ctx: ToolContext,
): string {
  const rows = resolveSelection(db, args.filter, ctx).map(toRow);
  const currency = getSettings(db).currency;
  const byMerchant = new Map<
    string,
    { count: number; totalMinor: number; categories: Set<string> }
  >();
  for (const r of rows) {
    const entry = byMerchant.get(r.merchant) ?? { count: 0, totalMinor: 0, categories: new Set() };
    entry.count += 1;
    entry.totalMinor += r.amountMinor;
    entry.categories.add(r.category ?? "Uncategorized");
    byMerchant.set(r.merchant, entry);
  }
  const merchants = [...byMerchant.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, MAX_MERCHANTS)
    .map(([merchant, e]) => ({
      merchant,
      count: e.count,
      total: fmtMoney(e.totalMinor, currency),
      categories: [...e.categories].sort(),
    }));
  return JSON.stringify({ merchants, transactions: rows.length });
}

/** Shows the matching transactions as a table in the answer. */
export function showTransactionsTool(
  db: AppDb,
  args: Record<string, unknown>,
  ctx: ToolContext,
): string {
  const rows = resolveSelection(db, args.filter, ctx).map(toRow);
  const title =
    typeof args.title === "string" && args.title.trim()
      ? args.title.trim().slice(0, 120)
      : "Transactions";
  ctx.tables.push({ title, total: rows.length, rows: rows.slice(0, TABLE_ROWS) });
  return JSON.stringify({
    shown: "The page shows these as a table under your answer; do not list them again.",
    total: rows.length,
    rows: rows.slice(0, ROWS_FOR_MODEL).map(rowForModel),
  });
}
