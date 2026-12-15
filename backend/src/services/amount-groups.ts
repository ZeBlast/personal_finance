import type { SQL } from "drizzle-orm";

/**
 * Every match detection makes (a transfer, a copy of a purchase, a refund) is between two
 * transactions of the same amount and currency. So candidates are grouped by amount, and each one
 * is compared with its own group instead of with every other transaction.
 */

export const amountKey = (currency: string, amount: number): string => `${currency}|${amount}`;

/** Candidates grouped by currency and amount, each group in the order given. */
export function byAmount<T extends { currency: string }>(
  rows: T[],
  amount: (row: T) => number,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = amountKey(row.currency, amount(row));
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/**
 * Limits a detection statement to the amounts being looked at: given the statement's amount
 * column, an extra condition (nothing, when everything is looked at). See DetectionScope.
 */
export type Within = (amountColumn: SQL) => SQL;
