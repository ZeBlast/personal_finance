import { eq, sql } from "drizzle-orm";
import { transactions } from "../../../drizzle/schema.js";
import type { AppDb } from "../db/client.js";
import { addDays, localToday } from "../utils/dates.js";
import { AppError, notFound } from "../utils/errors.js";
import { amountKey, byAmount, type Within } from "./amount-groups.js";
import { namesAgree } from "./paypal-mirror.service.js";
import {
  clearRefundAllocation,
  ensureRefundAllocation,
  reallocateRefundsOf,
  refundAllocation,
} from "./refund-allocation.service.js";
import { isKeptSplit } from "./split.service.js";
import { getTransaction, type TransactionDto } from "./transaction.service.js";

/**
 * A refund linked to the charge it gives back. Totals then count the refund against that charge:
 * on the charge's date and in its category (see the transaction_lines view), and never as income,
 * so a returned purchase stops counting as spending. Several refunds may give back one charge,
 * but together never more than it.
 */

/** How long after a charge its refund may come. */
export const REFUND_WINDOW_DAYS = 180;

/** Detection only links a refund to a charge at most this many days before it. */
export const AUTO_REFUND_DAYS = 90;

/** Money between people, never a refund of a purchase however the names line up. */
const PERSON_TO_PERSON = /\b(zelle|venmo|cash ?app|apple cash)\b/i;

export interface RefundCandidate {
  id: number;
  /** Positive cents: what the refund gives back, or what the charge took. */
  amount: number;
  currency: string;
  /** Transaction date (authorized, else posted). */
  date: string;
  text: string;
  /** For a charge: it already has a refund linked. */
  refunded?: boolean;
}

const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/**
 * Refunds that clearly give back one charge: the same amount and currency, the same merchant
 * (by name, see namesAgree), the charge up to AUTO_REFUND_DAYS days before the refund (or a day
 * after, as banks post them), and not money between people. A refund with no such charge, or
 * with several equally good ones, is left for the user. Each charge is used once. Returns
 * `[refund, charge]` pairs. Pure, for testing.
 */
export function matchRefunds(
  refunds: RefundCandidate[],
  charges: RefundCandidate[],
): Array<[number, number]> {
  const used = new Set<number>();
  const pairs: Array<[number, number]> = [];
  const ordered = [...refunds].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  // Only the same amount can match, so each refund looks at just those (not at every row).
  const chargesByAmount = byAmount(charges, (c) => c.amount);
  for (const r of ordered) {
    // A reward or payout is left for the user to check (see the Review page).
    if (PERSON_TO_PERSON.test(r.text) || GENERIC_CREDIT.test(r.text)) continue;
    const fits = (chargesByAmount.get(amountKey(r.currency, r.amount)) ?? []).filter((c) => {
      if (used.has(c.id) || c.refunded || c.amount !== r.amount || c.currency !== r.currency) {
        return false;
      }
      const gap = dayNumber(r.date) - dayNumber(c.date);
      return (
        gap >= -1 &&
        gap <= AUTO_REFUND_DAYS &&
        !PERSON_TO_PERSON.test(c.text) &&
        namesAgree(r.text, c.text)
      );
    });
    if (fits.length !== 1) continue;
    used.add(fits[0]!.id);
    pairs.push([r.id, fits[0]!.id]);
  }
  return pairs;
}

type Tx = Pick<AppDb, "all" | "run" | "update">;

/** Clears what detection linked last time, so it is worked out again. Part of detection. */
export function resetRefunds(tx: Tx, within: Within = () => sql``): number[] {
  tx.run(sql`update transactions set refund_of_id = null, refund_source = null
    where refund_source = 'auto'${within(sql`amount_minor`)}`);
  // A link the user made whose charge is gone (removed by a sync) is dropped.
  const dangling = tx
    .all<{ id: number }>(
      sql`select id from transactions
      where refund_of_id is not null
        and not exists (select 1 from transactions o where o.id = transactions.refund_of_id)`,
    )
    .map((r) => r.id);
  if (dangling.length > 0) {
    tx.run(sql`update transactions set refund_of_id = null, refund_source = null
      where refund_of_id is not null
        and not exists (select 1 from transactions o where o.id = transactions.refund_of_id)`);
  }
  return dangling;
}

/**
 * Links refunds to the charges they give back where it is clear (see matchRefunds). Only rows
 * that count are looked at: a copy of a purchase shown on two accounts (PayPal and the card that
 * paid) is skipped, so a refund links to the charge that counts. Part of detection.
 */
export function detectRefunds(tx: Tx, now: string, within: Within = () => sql``): number {
  const text = sql`coalesce(t.merchant_name_user, '') || ' ' || coalesce(t.merchant_name, '') || ' ' || t.name`;
  const counted = sql`t.is_transfer = 0 and t.pending = 0 and a.hidden = 0
    and a.type in ('credit', 'depository')`;
  const refunds = tx.all<{
    id: number;
    amount: number;
    currency: string;
    date: string;
    text: string;
  }>(sql`
    select t.id, -t.amount_minor as amount, t.currency, coalesce(t.authorized_date, t.date) as date,
      ${text} as text
    from transactions t join accounts a on a.id = t.account_id
      left join categories c on c.id = t.category_id
    where ${counted} and t.amount_minor < 0 and t.refund_of_id is null and t.refund_blocked = 0
      and t.instalment_of_id is null
      and coalesce(nullif(trim(t.sender_user), ''), nullif(trim(t.sender), '')) is null
      and coalesce(c.income_treatment, '') <> 'income'
      and coalesce(t.plaid_category_primary, '') <> 'INCOME'${within(sql`t.amount_minor`)}`);
  if (refunds.length === 0) return 0;
  const charges = tx.all<{
    id: number;
    amount: number;
    currency: string;
    date: string;
    text: string;
    refunded: number;
  }>(sql`
    select t.id, t.amount_minor as amount, t.currency, coalesce(t.authorized_date, t.date) as date,
      ${text} as text,
      exists (select 1 from transactions r where r.refund_of_id = t.id) as refunded
    from transactions t join accounts a on a.id = t.account_id
    where ${counted} and t.amount_minor > 0 and t.refund_of_id is null and t.instalment_of_id is null
      and coalesce(nullif(trim(t.recipient_user), ''), nullif(trim(t.recipient), '')) is null
      ${within(sql`t.amount_minor`)}`);
  const pairs = matchRefunds(
    refunds,
    charges.map((c) => ({ ...c, refunded: c.refunded === 1 })),
  );
  for (const [refund, charge] of pairs) {
    tx.update(transactions)
      .set({ refundOfId: charge, refundSource: "auto", updatedAt: now })
      .where(eq(transactions.id, refund))
      .run();
    // A refund of a split purchase is divided across its categories.
    ensureRefundAllocation(tx, refund, now);
  }
  return pairs.length;
}

function load(db: Pick<AppDb, "all">, id: number) {
  const row = db.all<{
    id: number;
    account_id: number;
    amount: number;
    currency: string;
    day: string;
    refund_of_id: number | null;
    transfer_pair_id: number | null;
    transfer_source: string | null;
    instalment_of_id: number | null;
    text: string;
  }>(sql`
    select id, account_id, amount_minor as amount, currency, coalesce(authorized_date, date) as day,
      refund_of_id, transfer_pair_id, transfer_source, instalment_of_id,
      coalesce(merchant_name_user, '') || ' ' || coalesce(merchant_name, '') || ' ' || name as text
    from transactions where id = ${id}`)[0];
  if (!row) throw notFound("That transaction");
  return row;
}

/** What has already been given back of a charge, apart from one refund (cents, positive). */
function refundedBy(db: Pick<AppDb, "all">, originalId: number, except: number): number {
  return (
    db.all<{ n: number | null }>(sql`
      select -sum(amount_minor) as n from transactions
      where refund_of_id = ${originalId} and id <> ${except}`)[0]?.n ?? 0
  );
}

/** Links a refund with the charge it gives back, or (originalId null) unlinks it. */
export function setRefundOf(
  db: AppDb,
  id: number,
  originalId: number | null,
  now = new Date().toISOString(),
): TransactionDto {
  const refund = load(db, id);
  if (originalId !== null) {
    if (refund.instalment_of_id !== null) {
      throw new AppError(
        400,
        "instalment_linked",
        "This pays off a purchase made in instalments, so it isn't a refund.",
      );
    }
    if (refund.amount >= 0) {
      throw new AppError(400, "not_a_refund", "Only money coming back can be a refund.");
    }
    if (originalId === id) {
      throw new AppError(400, "same_transaction", "Choose the charge this gives back.");
    }
    const original = load(db, originalId);
    if (original.instalment_of_id !== null) {
      throw new AppError(
        400,
        "instalment_linked",
        "That pays off a purchase made in instalments, so it isn't a charge to refund.",
      );
    }
    if (original.amount <= 0) {
      throw new AppError(400, "not_a_charge", "A refund gives back a charge: money that went out.");
    }
    if (original.refund_of_id !== null) {
      throw new AppError(400, "not_a_charge", "That transaction is itself a refund.");
    }
    if (original.currency !== refund.currency) {
      throw new AppError(409, "currency_mismatch", "The two use different currencies.");
    }
    if (original.day > addDays(refund.day, 3)) {
      throw new AppError(400, "refund_before_charge", "A refund can't come before its charge.");
    }
    if (refundedBy(db, originalId, id) - refund.amount > original.amount) {
      throw new AppError(
        409,
        "refunds_exceed_charge",
        "Together with the refunds already linked, this would give back more than was charged.",
      );
    }
    if (refund.transfer_pair_id !== null) {
      throw new AppError(
        409,
        "linked_transfer",
        "This is linked as a transfer between your accounts. Unlink that first.",
      );
    }
  }
  // A refund that divided a split purchase across its categories stops doing so once unlinked or
  // linked to another purchase; on a split purchase it is divided again (see refund-allocation).
  const wasAllocated =
    refund.refund_of_id !== null && refund.refund_of_id !== originalId && refundAllocation(db, id);
  // A purchase split by what was kept, which this reimbursement leaves: its parts no longer add up.
  const previous = refund.refund_of_id;
  const leavesKeptSplit = previous !== null && previous !== originalId && isKeptSplit(db, previous);
  db.update(transactions)
    .set({
      refundOfId: originalId,
      // The user's choice: detection leaves it alone, and after "not a refund" never links it.
      refundSource: originalId === null ? null : "manual",
      refundBlocked: originalId === null,
      // A refund is spending given back, not money moved between the user's own accounts.
      ...(originalId !== null &&
      (refund.transfer_source === "auto" || refund.transfer_source === "category")
        ? { isTransfer: false, transferSource: "manual" }
        : {}),
      updatedAt: now,
    })
    .where(eq(transactions.id, id))
    .run();
  if (wasAllocated) clearRefundAllocation(db, id);
  // Without this reimbursement the kept parts no longer add up, so the purchase counts whole again
  // (the user can split it once more).
  if (leavesKeptSplit) {
    db.run(sql`delete from transaction_splits where transaction_id = ${previous}`);
    reallocateRefundsOf(db, previous!, now);
  }
  if (originalId !== null) ensureRefundAllocation(db, id, now);
  return getTransaction(db, id);
}

/** Credits that are rewards, interest or payouts rather than money back for a purchase. */
export const GENERIC_CREDIT =
  /\b(cash ?back|rewards?|bonus|promo(tion)?|incentive|interest|dividend|statement credit|courtesy credit|adjustment|payout|winnings|fanduel|draftkings|casino|financial aid|disbursement)\b/i;

export type RefundConfidence = "high" | "medium" | "low";

/** How sure a suggestion is: a reward-like credit is never better than low. Pure, for testing. */
export function refundConfidence(s: {
  namesAgree: boolean;
  exactAmount: boolean;
  sameAccount: boolean;
  daysBefore: number;
  generic: boolean;
}): RefundConfidence {
  if (s.generic || !s.namesAgree) return "low";
  if (s.exactAmount && s.sameAccount && s.daysBefore >= 0 && s.daysBefore <= AUTO_REFUND_DAYS) {
    return "high";
  }
  return s.exactAmount || s.sameAccount ? "medium" : "low";
}

export interface RefundSuggestion {
  transaction: TransactionDto;
  confidence: RefundConfidence;
  /** The refund is less than what is left of the charge. */
  partial: boolean;
  /** The credit's text looks like a reward, interest or payout. */
  generic: boolean;
  namesAgree: boolean;
  /** The refund is exactly the charge's amount, or exactly what is left of it to give back. */
  exactAmount: boolean;
  /** Days from the charge to the refund (negative when the bank posted the charge later). */
  daysBefore: number;
  /** For a suggested charge: what is left of it to give back, after the refunds already linked. */
  leftMinor: number | null;
}

export interface RefundSuggestions {
  suggestions: RefundSuggestion[];
  /** More fit than were returned (ask with a higher limit). */
  more: boolean;
  /** `recent`: within REFUND_WINDOW_DAYS days; `all`: the whole history (a search, or asked). */
  range: "recent" | "all";
}

export interface RefundSearch {
  /** Words or an amount to look for (see matchesRefundSearch). Searching looks through all history. */
  q?: string;
  /** Look past REFUND_WINDOW_DAYS days. */
  all?: boolean;
  limit?: number;
  /** Only charges on credit and depository accounts, as detection does (for the Review page). */
  counted?: boolean;
}

interface SearchRow {
  text: string;
  account: string;
  category: string;
  /** Positive cents. */
  amount: number;
}

/** "49.99", "$1,250", "49": an amount, in cents, and whether it gave cents. */
function amountOf(word: string): { cents: number; exact: boolean } | null {
  const m = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(word);
  if (!m) return null;
  const dollars = Number(m[1]!.replace(/,/g, ""));
  if (m[2] === undefined) return { cents: dollars * 100, exact: false };
  return { cents: dollars * 100 + Number(m[2].padEnd(2, "0")), exact: true };
}

/**
 * Whether a transaction fits what was typed: every word is in its merchant, the bank's
 * description, its account or its category; or, for a number, its amount ("49.99" exactly, "49"
 * for anything from $49.00 to $49.99). Pure, for testing.
 */
export function matchesRefundSearch(q: string, row: SearchRow): boolean {
  const haystack = `${row.text} ${row.account} ${row.category}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => {
      const money = amountOf(word);
      if (money) {
        const fits = money.exact
          ? row.amount === money.cents
          : Math.floor(row.amount / 100) * 100 === money.cents;
        if (fits) return true;
      }
      return haystack.includes(word.replace(/^\$/, ""));
    });
}

/** Cents given back of a charge by its linked refunds, apart from one (positive). */
const refundedSql = (except: number) => sql`coalesce((select -sum(r.amount_minor)
  from transactions r where r.refund_of_id = t.id and r.id <> ${except}), 0)`;

/**
 * For money coming back: the charges it could give back. For a charge: the money coming back that
 * could be its refund. Either way only pairs setRefundOf accepts: the same currency, the charge no
 * more than 3 days after the refund, what is left of the charge at least the refund, neither one a
 * transfer, pending or on a hidden account. Within REFUND_WINDOW_DAYS days unless `all` or a search
 * (which looks through all history). The same merchant first, then the exact amount, then the same
 * account, then anything but pay or interest, then the closest date.
 */
export function refundCandidates(
  db: AppDb,
  id: number,
  { limit = 10, ...search }: RefundSearch = {},
): RefundSuggestions {
  const { ranked, range } = rankCandidates(db, id, search);
  return {
    suggestions: ranked.slice(0, limit).map((s) => ({
      transaction: getTransaction(db, s.id),
      ...suggestionOf(s),
    })),
    more: ranked.length > limit,
    range,
  };
}

type Ranked = ReturnType<typeof rankCandidates>["ranked"][number];

const suggestionOf = (s: Ranked) => ({
  confidence: refundConfidence(s),
  partial: s.partial,
  generic: s.generic,
  namesAgree: s.namesAgree,
  exactAmount: s.exactAmount,
  daysBefore: s.daysBefore,
  leftMinor: s.leftMinor,
});

/** The candidates of refundCandidates, best first, as ids with what ranks them. */
function rankCandidates(
  db: AppDb,
  id: number,
  { q = "", all = false, counted = false }: Omit<RefundSearch, "limit">,
) {
  const self = load(db, id);
  const search = q.trim();
  const range: RefundSuggestions["range"] = all || search !== "" ? "all" : "recent";
  const day = sql`coalesce(t.authorized_date, t.date)`;
  const text = sql`coalesce(t.merchant_name_user, '') || ' ' || coalesce(t.merchant_name, '') || ' ' || t.name`;
  const common = sql`t.id <> ${id} and t.currency = ${self.currency} and t.refund_of_id is null
    and t.instalment_of_id is null and t.is_transfer = 0 and t.pending = 0 and a.hidden = 0
    ${counted ? sql`and a.type in ('credit', 'depository')` : sql``}`;
  // A charge already linked as a refund, or with nothing left to give back, gets no suggestions.
  const isRefund = self.amount < 0;
  const left = isRefund ? 0 : self.amount - refundedBy(db, id, 0);
  if (!isRefund && (self.refund_of_id !== null || left <= 0)) {
    return { ranked: [], range };
  }
  const where = isRefund
    ? sql`${common} and t.amount_minor > 0
        and t.amount_minor - ${refundedSql(id)} >= ${-self.amount}
        and ${day} <= ${addDays(self.day, 3)}
        ${range === "recent" ? sql`and ${day} >= ${addDays(self.day, -REFUND_WINDOW_DAYS)}` : sql``}`
    : sql`${common} and t.amount_minor < 0 and -t.amount_minor <= ${left}
        and t.transfer_pair_id is null
        and ${day} >= ${addDays(self.day, -3)}
        ${range === "recent" ? sql`and ${day} <= ${addDays(self.day, REFUND_WINDOW_DAYS)}` : sql``}`;
  const rows = db.all<{
    id: number;
    amount: number;
    left: number | null;
    days: number;
    text: string;
    account: string;
    category: string;
    same_account: number;
    income: number;
  }>(sql`
    select t.id, abs(t.amount_minor) as amount,
      t.account_id = ${self.account_id} as same_account,
      (coalesce(c.income_treatment, '') = 'income'
        or coalesce(t.plaid_category_primary, '') = 'INCOME') as income,
      ${isRefund ? sql`t.amount_minor - ${refundedSql(id)}` : sql`null`} as "left",
      ${
        isRefund
          ? sql`julianday(${self.day}) - julianday(${day})`
          : sql`julianday(${day}) - julianday(${self.day})`
      } as days,
      ${text} as text, a.name as account, coalesce(c.name, '') as category
    from transactions t join accounts a on a.id = t.account_id
      left join categories c on c.id = t.category_id
    where ${where}
    order by abs(days) limit 5000`);
  // What the refund is and what is left of the charge, from either side.
  const refundAmount = (r: (typeof rows)[number]) => (isRefund ? -self.amount : r.amount);
  const chargeLeft = (r: (typeof rows)[number]) => (isRefund ? r.left! : left);
  const chargeAmount = (r: (typeof rows)[number]) => (isRefund ? r.amount : self.amount);
  const ranked = rows
    .filter((r) => search === "" || matchesRefundSearch(search, r))
    .map((r) => ({
      id: r.id,
      namesAgree: namesAgree(self.text, r.text),
      exactAmount: refundAmount(r) === chargeAmount(r) || refundAmount(r) === chargeLeft(r),
      daysBefore: Math.round(r.days),
      leftMinor: isRefund ? r.left : null,
      // A refund nearly always goes back to the card or account that paid.
      sameAccount: r.same_account === 1,
      // Pay or interest is rarely a refund (still listed, for a search).
      income: r.income === 1,
      partial: refundAmount(r) < chargeLeft(r),
      generic: GENERIC_CREDIT.test(isRefund ? self.text : r.text),
    }))
    .sort(
      (x, y) =>
        Number(y.namesAgree) - Number(x.namesAgree) ||
        Number(y.exactAmount) - Number(x.exactAmount) ||
        Number(y.sameAccount) - Number(x.sameAccount) ||
        Number(x.income) - Number(y.income) ||
        Math.abs(x.daysBefore) - Math.abs(y.daysBefore) ||
        x.id - y.id,
    );
  return { ranked, range };
}

const REVIEW_DAYS = 90;
const REVIEW_MAX = 50;
/** How many of the best purchases are tried for a credit, as earlier suggestions use some up. */
const REVIEW_TRIES = 5;

/**
 * Recent bank credits not yet linked to a purchase, each with the purchase it most likely gives
 * back, for the Review page. Oldest first. A purchase is never promised more than it has left: what
 * is suggested above a credit is taken off before the next is matched, and a credit that no longer
 * fits any purchase is left out. `needsCheck`: it looks like a reward or payout, or the match is weak.
 */
export function refundReview(
  db: AppDb,
  today: string = localToday(),
): Array<{ credit: TransactionDto; suggestion: RefundSuggestion; needsCheck: boolean }> {
  const day = sql`coalesce(t.authorized_date, t.date)`;
  const credits = db.all<{ id: number; text: string }>(sql`
    select t.id,
      coalesce(t.merchant_name_user, '') || ' ' || coalesce(t.merchant_name, '') || ' ' || t.name as text
    from transactions t join accounts a on a.id = t.account_id
      left join categories c on c.id = t.category_id
    where t.amount_minor < 0 and t.refund_of_id is null and t.refund_blocked = 0
      and t.instalment_of_id is null and t.is_transfer = 0 and t.pending = 0 and a.hidden = 0
      and a.type in ('credit', 'depository')
      and ${day} >= ${addDays(today, -REVIEW_DAYS)} and ${day} <= ${today}
      and coalesce(nullif(trim(t.sender_user), ''), nullif(trim(t.sender), '')) is null
      and coalesce(c.income_treatment, '') <> 'income'
      and coalesce(t.plaid_category_primary, '') <> 'INCOME'
    order by ${day}, t.id`);
  // Cents already suggested against each purchase, by the credits above.
  const taken = new Map<number, number>();
  const items: ReturnType<typeof refundReview> = [];
  for (const { id, text } of credits) {
    if (items.length >= REVIEW_MAX) break;
    if (PERSON_TO_PERSON.test(text)) continue;
    const amount = -load(db, id).amount;
    for (const s of rankCandidates(db, id, { counted: true }).ranked.slice(0, REVIEW_TRIES)) {
      const left = (s.leftMinor ?? 0) - (taken.get(s.id) ?? 0);
      if (left < amount) continue;
      taken.set(s.id, (taken.get(s.id) ?? 0) + amount);
      const suggestion = {
        transaction: getTransaction(db, s.id),
        ...suggestionOf(s),
        leftMinor: left,
        partial: amount < left,
      };
      items.push({
        credit: getTransaction(db, id),
        suggestion,
        needsCheck: s.generic || suggestion.confidence === "low",
      });
      break;
    }
  }
  return items;
}

/** The refunds linked to a charge, oldest first. */
export function refundsOf(db: AppDb, id: number): TransactionDto[] {
  load(db, id);
  return db
    .all<{ id: number }>(
      sql`
      select id from transactions where refund_of_id = ${id}
      order by coalesce(authorized_date, date), id`,
    )
    .map((r) => getTransaction(db, r.id));
}
