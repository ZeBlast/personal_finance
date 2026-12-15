import { eq, inArray, sql, type SQL } from "drizzle-orm";
import { transactions } from "../../../drizzle/schema.js";
import type { AppDb } from "../db/client.js";
import { AppError, notFound } from "../utils/errors.js";
import { STORE_CREDIT_SUBTYPE } from "./account-scope.js";
import { amountKey, byAmount, type Within } from "./amount-groups.js";
import { isInstalmentPurchase, resetInstalments } from "./instalment.service.js";
import { detectMirrors, resetMirrors } from "./paypal-mirror.service.js";
import { detectRefunds, resetRefunds } from "./refund.service.js";

/**
 * Transfers between the user's own accounts.
 *
 * Moving money from checking to savings is neither income nor spending, so it must not count in
 * either. Paying or receiving money from another person (a Zelle to a friend, rent to a landlord)
 * is both of those things, and does count. The difference is who is on the other side, which the
 * bank's description cannot say reliably, so this finds it by matching: an outgoing transaction on
 * one of the user's accounts and an incoming one of exactly the same amount on another of their
 * accounts, a few days apart, where at least one of them reads like a transfer or a payment.
 *
 * The user always has the last word. A flag they set by hand (`transfer_source = 'manual'`) is
 * never changed here, and one the app set (`auto`) goes away when its match does (for example when
 * the other side is deleted), because every run starts by clearing the automatic flags. A flag from
 * a category (`category`, see syncCategoryTransfers) is cleared too, so such a transaction can still
 * be matched with its other side; only if it finds none is the category's flag put back.
 */

/** How many days apart the two sides of a transfer can post. */
export const MATCH_WINDOW_DAYS = 4;

/**
 * How far apart a card payment and the money that paid it can be. Banks often post a card payment
 * days before the paying account shows the money leaving (or after), so this is wider.
 */
export const CARD_PAYMENT_WINDOW_DAYS = 10;

/**
 * Credits on a card that are not payments: promotions, cashback and rewards redemptions, refunds,
 * and adjustments. These are never matched with money from another account.
 */
const NOT_A_PAYMENT =
  /\b(cash ?back|rewards?|redemption|refund|return|promo(tion)?|statement credit|adjustment|bonus|dispute|benefit|claim|protection)\b|credit thank you/i;
const PAYMENT_WORDS = /\b(payment|pymt|pmt|autopay|auto pay|thank you|epay|online pmt|bill pay)\b/i;

/** Whether money coming into a credit card or loan is a payment toward it (not a credit or refund). */
export function isCardPayment(c: { category: string | null; name: string }): boolean {
  if (NOT_A_PAYMENT.test(c.name)) return false;
  // Plaid files benefit payouts and the like as income: money given, not a payment made.
  if ((c.category ?? "").startsWith("INCOME")) return false;
  const category = c.category ?? "";
  return (
    category.startsWith("LOAN_PAYMENTS") || category === "TRANSFER_IN" || PAYMENT_WORDS.test(c.name)
  );
}

/**
 * Pairs each payment into a credit card or loan with the money that left another of the user's
 * accounts to pay it: the same amount, within CARD_PAYMENT_WINDOW_DAYS days either way, preferring
 * one that reads like a payment and then the closest in time. Pure, for testing.
 */
export function matchCardPayments(
  payments: Candidate[],
  funding: Candidate[],
): Array<[number, number]> {
  const used = new Set<number>();
  const pairs: Array<[number, number]> = [];
  const ordered = [...payments].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  // Only the same amount can match, so each payment looks at just those (not at every row).
  const fundingByAmount = byAmount(funding, (c) => c.amount);
  for (const pay of ordered) {
    let best: Candidate | null = null;
    let bestScore = Infinity;
    for (const out of fundingByAmount.get(amountKey(pay.currency, -pay.amount)) ?? []) {
      if (used.has(out.id) || out.accountId === pay.accountId) continue;
      if (out.currency !== pay.currency || out.amount !== -pay.amount) continue;
      const gap = Math.abs(dayNumber(out.date) - dayNumber(pay.date));
      if (gap > CARD_PAYMENT_WINDOW_DAYS) continue;
      // Reading like a payment counts for more than a few days' difference.
      const score = gap + (readsLikeTransfer(out) ? 0 : 100);
      if (score < bestScore || (score === bestScore && best !== null && out.id < best.id)) {
        best = out;
        bestScore = score;
      }
    }
    if (best) {
      used.add(best.id);
      pairs.push([best.id, pay.id]);
    }
  }
  return pairs;
}

const CATEGORY = /^(TRANSFER_|LOAN_PAYMENTS)/;
// "mobile" only as banking: alone it matches "T-Mobile", whose bill and refund could pair up.
const WORDS =
  /\b(transfer|xfer|trnsfr|payment|pmt|zelle|ach|funds|online banking|mobile (banking|transfer|xfer))\b/i;

interface Candidate {
  id: number;
  accountId: number;
  date: string;
  amount: number;
  currency: string;
  category: string | null;
  name: string;
}

const readsLikeTransfer = (c: Candidate): boolean =>
  (c.category !== null && CATEGORY.test(c.category)) || WORDS.test(c.name);

const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/**
 * Pairs up outgoing and incoming candidates. Pure, so it can be tested without a database.
 *
 * Pairs where both sides read like a transfer are made first, so a purchase of the same amount a
 * day earlier cannot take the other side of a real transfer; only then may one side alone read like
 * one. A promotion, cashback, reward or refund is never one side of a transfer.
 */
export function matchTransfers(candidates: Candidate[]): Array<[number, number]> {
  const eligible = candidates.filter((c) => !NOT_A_PAYMENT.test(c.name));
  const outgoing = eligible
    .filter((c) => c.amount > 0)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  // Only the same amount can match, so each outgoing row looks at just those (not at every row).
  const incoming = byAmount(
    eligible.filter((c) => c.amount < 0),
    (c) => -c.amount,
  );
  const used = new Set<number>();
  const pairs: Array<[number, number]> = [];

  for (const bothSides of [true, false]) {
    for (const out of outgoing) {
      if (used.has(out.id)) continue;
      let best: Candidate | null = null;
      let bestGap = Infinity;
      for (const inn of incoming.get(amountKey(out.currency, out.amount)) ?? []) {
        if (used.has(inn.id) || inn.accountId === out.accountId) continue;
        if (inn.currency !== out.currency || -inn.amount !== out.amount) continue;
        const gap = Math.abs(dayNumber(inn.date) - dayNumber(out.date));
        if (gap > MATCH_WINDOW_DAYS) continue;
        // An exact amount on a different account is not enough on its own (a refund can equal a
        // purchase): one side must read like a transfer or a payment, and first both.
        const reads = Number(readsLikeTransfer(out)) + Number(readsLikeTransfer(inn));
        if (reads < (bothSides ? 2 : 1)) continue;
        if (gap < bestGap || (gap === bestGap && best !== null && inn.id < best.id)) {
          best = inn;
          bestGap = gap;
        }
      }
      if (best) {
        used.add(out.id);
        used.add(best.id);
        pairs.push([out.id, best.id]);
      }
    }
  }
  return pairs;
}

/**
 * The transactions one change touched, so detection can look at those alone instead of at
 * everything: the ones that still exist by id, and the amounts of ones that were removed or had
 * another amount before.
 *
 * This gives the same result as looking at everything, because every match detection makes
 * (a transfer, a copy of a purchase, a refund) is between two transactions of the same amount:
 * a change to one transaction can only alter matches among transactions of its amount.
 */
export interface DetectionScope {
  ids?: ReadonlyArray<number | null | undefined>;
  amounts?: ReadonlyArray<number | null | undefined>;
}

/** A change touching more amounts than this is looked at as a whole instead. */
const MAX_SCOPE_AMOUNTS = 200;

/** The scope was too narrow after all (see `detect`); everything is looked at instead. */
class OutsideScope extends Error {}

/** The amounts in a scope, each as money out and as money in. */
function scopeAmounts(db: AppDb, scope: DetectionScope): number[] {
  const ids = (scope.ids ?? []).filter((id): id is number => typeof id === "number");
  const amounts = new Set<number>();
  for (const a of scope.amounts ?? []) if (typeof a === "number") amounts.add(Math.abs(a));
  if (ids.length > 0) {
    const rows = db
      .select({ amount: transactions.amountMinor })
      .from(transactions)
      .where(inArray(transactions.id, ids))
      .all();
    for (const r of rows) amounts.add(Math.abs(r.amount));
  }
  return [...amounts].flatMap((a) => (a === 0 ? [0] : [a, -a]));
}

/**
 * Finds transfers between the user's own accounts and flags both sides. Safe to run any time and as
 * often as wanted. Returns how many pairs were matched among what was looked at.
 *
 * With a `scope` (what one edit touched), only transactions of those amounts are worked out again,
 * which is the same result for far less work. Without one, everything is: at launch, after a sync
 * and after an import, which also puts right anything changed without detection running.
 */
export function detectInternalTransfers(
  db: AppDb,
  now: string = new Date().toISOString(),
  scope?: DetectionScope,
): number {
  if (scope) {
    const amounts = scopeAmounts(db, scope);
    if (amounts.length <= MAX_SCOPE_AMOUNTS * 2) {
      try {
        return detect(db, now, amounts);
      } catch (error) {
        // Nothing was changed (the transaction was rolled back); look at everything instead.
        if (!(error instanceof OutsideScope)) throw error;
      }
    }
  }
  return detect(db, now, null);
}

function detect(db: AppDb, now: string, amounts: number[] | null): number {
  const list = (values: number[]): SQL =>
    sql.join(
      values.map((v) => sql`${v}`),
      sql`, `,
    );
  const within: Within = (column) =>
    amounts === null ? sql`` : sql` and ${column} in (${list(amounts)})`;
  return db.transaction((tx) => {
    // Start from a clean slate for what the app decided (matches, and flags from a category);
    // keep what the user and the system decided.
    tx.run(sql`update transactions
      set is_transfer = 0, transfer_source = null, transfer_pair_id = null
      where transfer_source in ('auto', 'category')${within(sql`amount_minor`)}`);
    // A link the user made whose other side is gone (removed by a sync, or its account deleted)
    // stays a transfer, just no longer linked, so it shows up as one-sided rather than pointing
    // at nothing.
    tx.run(sql`update transactions set transfer_pair_id = null
      where transfer_source = 'manual' and transfer_pair_id is not null
        and not exists (select 1 from transactions p
          where p.id = transactions.transfer_pair_id and p.transfer_pair_id = transactions.id)`);
    // Copies of one purchase on two accounts (PayPal and the card that paid) are found again
    // after transfers, from what is left.
    const restored = resetMirrors(tx, now, within);
    // Refunds linked by the app are worked out again at the end, once copies are known.
    restored.push(...resetRefunds(tx, within));
    // Repayments of a purchase that is gone go back to being ordinary transactions.
    restored.push(...resetInstalments(tx, now));
    // A link undone above leaves a transaction that can be matched again, among transactions of
    // its own amount. If that amount is not one being looked at, the scope was too narrow.
    if (amounts !== null && restored.length > 0) {
      const outside = tx.all<{ id: number }>(sql`select id from transactions
        where id in (${list(restored)}) and amount_minor not in (${list(amounts)}) limit 1`);
      if (outside.length > 0) throw new OutsideScope();
    }

    const rows = tx.all<{
      id: number;
      account_id: number;
      date: string;
      amount_minor: number;
      currency: string;
      category: string | null;
      name: string;
      account_type: string;
      transaction_date: string;
    }>(sql`
      select t.id, t.account_id, t.date, t.amount_minor, t.currency,
        t.plaid_category_primary as category,
        coalesce(t.plaid_category_detailed, '') || ' ' || t.name as name,
        a.type as account_type, coalesce(t.authorized_date, t.date) as transaction_date
      from transactions t join accounts a on a.id = t.account_id
      where t.transfer_source is null and t.amount_minor <> 0 and t.refund_of_id is null
        and not exists (select 1 from instalment_purchases ip where ip.transaction_id = t.id)
        and coalesce(a.subtype, '') <> ${STORE_CREDIT_SUBTYPE}${within(sql`t.amount_minor`)}`);
    const toCandidate = (r: (typeof rows)[number], useTransactionDate = false): Candidate => ({
      id: r.id,
      accountId: r.account_id,
      date: useTransactionDate ? r.transaction_date : r.date,
      amount: r.amount_minor,
      currency: r.currency,
      category: r.category,
      name: r.name,
    });

    // First, every payment into a card or loan, with the money that paid it.
    const debt = (r: (typeof rows)[number]) =>
      r.account_type === "credit" || r.account_type === "loan";
    const cardPairs = matchCardPayments(
      rows
        .filter((r) => debt(r) && r.amount_minor < 0 && isCardPayment(toCandidate(r)))
        .map((r) => toCandidate(r)),
      rows.filter((r) => !debt(r) && r.amount_minor > 0).map((r) => toCandidate(r, true)),
    );
    const paired = new Set(cardPairs.flat());

    // Then any other move between the user's own accounts.
    // Money coming into a card or loan that is not a payment (a promotion, cashback, a refund) is
    // never the other side of a transfer.
    const candidates = rows
      .filter((r) => !paired.has(r.id))
      .filter((r) => !(debt(r) && r.amount_minor < 0 && !isCardPayment(toCandidate(r))))
      .map((r) => toCandidate(r));
    const pairs = [...cardPairs, ...matchTransfers(candidates)];
    for (const [a, b] of pairs) {
      for (const [id, other] of [
        [a, b],
        [b, a],
      ] as const) {
        tx.update(transactions)
          .set({ isTransfer: true, transferSource: "auto", transferPairId: other, updatedAt: now })
          .where(eq(transactions.id, id))
          .run();
      }
    }
    // What found no match, but sits in a category that moves the user's own money, is a transfer.
    syncCategoryTransfers(tx, now);
    detectMirrors(tx, now, within);
    detectRefunds(tx, now, within);
    return pairs.length;
  });
}

/**
 * Keeps the transfer flag in line with categories that move the user's own money (a cash
 * withdrawal, savings and investing: `income_treatment = 'transfer'`). A transaction in one is
 * flagged (`transfer_source = 'category'`), so it counts as neither income nor spending anywhere;
 * one moved out of such a category loses that flag. A match between two accounts, or the user's own
 * choice, always wins.
 */
export function syncCategoryTransfers(
  db: Pick<AppDb, "update">,
  now: string = new Date().toISOString(),
): void {
  const moving = sql`(select id from categories where income_treatment = 'transfer')`;
  db.update(transactions)
    .set({ isTransfer: true, transferSource: "category", transferPairId: null, updatedAt: now })
    .where(
      sql`${transactions.transferSource} is null and ${transactions.categoryId} in ${moving}
        and ${transactions.id} not in (select transaction_id from instalment_purchases)`,
    )
    .run();
  db.update(transactions)
    .set({ isTransfer: false, transferSource: null, updatedAt: now })
    .where(
      sql`${transactions.transferSource} = 'category'
        and (${transactions.categoryId} is null or ${transactions.categoryId} not in ${moving})`,
    )
    .run();
}

/**
 * The user's decision about one transaction: `true` (a transfer between my own accounts), `false`
 * (not a transfer, whatever the app thinks), or `null` (let the app decide again). If the
 * transaction was matched with another, that one is released to be matched afresh.
 */
export function setTransferFlag(
  db: AppDb,
  id: number,
  value: boolean | null,
  now: string = new Date().toISOString(),
): void {
  const row = db
    .select({
      source: transactions.transferSource,
      pairId: transactions.transferPairId,
    })
    .from(transactions)
    .where(eq(transactions.id, id))
    .get();
  if (!row) throw notFound("That transaction");
  if (row.source === "mirror") {
    throw new AppError(
      409,
      "mirror_linked",
      "This is a copy of a purchase another account shows. Unlink it first.",
    );
  }
  if (value === true && isInstalmentPurchase(db, id)) {
    throw new AppError(
      409,
      "instalment_purchase",
      "This purchase is paid in instalments, so it counts as spending. Stop treating it as instalments first.",
    );
  }
  if (row.source === "instalment") {
    throw new AppError(
      409,
      "instalment_linked",
      "This pays off a purchase made in instalments. Unlink it from that purchase first.",
    );
  }
  if (row.source === "manual" && row.pairId !== null) {
    // Already a transfer the user linked: saying so again keeps the link.
    if (value === true) return;
    throw new AppError(
      409,
      "linked_transfer",
      "This transfer is linked with a transaction on another account. Unlink it first.",
    );
  }

  db.transaction((tx) => {
    if (row.source === "auto" && row.pairId !== null) {
      // Saying yes to a match confirms it: both sides become the user's decision, still paired.
      if (value === true) {
        tx.update(transactions)
          .set({ transferSource: "manual", updatedAt: now })
          .where(inArray(transactions.id, [id, row.pairId]))
          .run();
        return;
      }
      // Otherwise the partner loses its flag; detection below may match it with something else.
      tx.update(transactions)
        .set({ isTransfer: false, transferSource: null, transferPairId: null })
        .where(eq(transactions.id, row.pairId))
        .run();
    }
    tx.update(transactions)
      .set(
        value === null
          ? { isTransfer: false, transferSource: null, transferPairId: null, updatedAt: now }
          : { isTransfer: value, transferSource: "manual", transferPairId: null, updatedAt: now },
      )
      .where(eq(transactions.id, id))
      .run();
  });
  detectInternalTransfers(db, now, { ids: [id, row.pairId] });
}
