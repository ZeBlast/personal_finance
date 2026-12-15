import { afterEach, describe, expect, it } from "vitest";
import { linkRepayment, markInstalments } from "./services/instalment.service.js";
import {
  createManualBankAccount,
  createManualTransaction,
  deleteManualTransaction,
  updateAnyTransaction,
} from "./services/manual-transaction.service.js";
import { linkMirror, matchMirrors, unlinkMirror } from "./services/paypal-mirror.service.js";
import { matchRefunds, setRefundOf } from "./services/refund.service.js";
import { pairTransfers, unlinkTransfer } from "./services/transfer-link.service.js";
import {
  detectInternalTransfers,
  matchCardPayments,
  matchTransfers,
  setTransferFlag,
} from "./services/transfer.service.js";
import { makeTestApp } from "./test-helpers.js";
import { AppError } from "./utils/errors.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

/** A repeatable random number generator, so a failure can be run again. */
function random(seed: number) {
  let s = seed >>> 0;
  const next = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (n: number): number => Math.floor(next() * n),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number): boolean => next() < p,
  };
}

// Few amounts and a short span of days, so transactions collide and compete for matches.
const AMOUNTS = [1_000, 2_500, 5_000, 10_000];
const NAMES = [
  "Online transfer to savings",
  "Transfer from checking",
  "Payment thank you",
  "PAYPAL INST XFER",
  "Acme Store",
  "Acme Store",
  "Coffee Hut",
  "Zelle payment",
  "Autopay",
];
const NOW = "2026-03-20T12:00:00.000Z";
const day = (n: number): string => `2026-03-${String(1 + n).padStart(2, "0")}`;

/** Everything detection decides, for every transaction. */
function decided(sqlite: ReturnType<typeof makeTestApp>["sqlite"]): string {
  return JSON.stringify(
    sqlite
      .prepare(
        `select id, amount_minor, is_transfer, transfer_source, transfer_pair_id, mirror_of_id,
           mirror_source, refund_of_id, refund_source, instalment_of_id
         from transactions order by id`,
      )
      .all(),
  );
}

describe("detection after one edit", () => {
  it.each([1, 2, 3, 4, 5, 6])(
    "leaves everything as looking at every transaction would (random edits, seed %i)",
    (seed) => {
      const t = makeTestApp();
      cleanups.push(t.cleanup);
      const { db, sqlite } = t;
      const r = random(seed);
      const accounts = [
        createManualBankAccount(db, { name: "Checking", kind: "checking" }, NOW),
        createManualBankAccount(db, { name: "Savings", kind: "savings" }, NOW),
        createManualBankAccount(db, { name: "Card", kind: "credit_card" }, NOW),
        createManualBankAccount(db, { name: "PayPal", kind: "checking" }, NOW),
      ];
      const ids = (): number[] =>
        (
          sqlite.prepare("select id from transactions order by id").all() as Array<{ id: number }>
        ).map((row) => row.id);
      const add = (): void => {
        createManualTransaction(
          db,
          {
            accountId: r.pick(accounts),
            date: day(r.int(14)),
            merchant: r.pick(NAMES),
            amountMinor: r.pick(AMOUNTS),
            direction: r.chance(0.55) ? "out" : "in",
          },
          NOW,
        );
      };
      for (let i = 0; i < 60; i++) add();
      detectInternalTransfers(db, NOW);

      const counts = { applied: 0, refused: 0 };
      for (let step = 0; step < 220; step++) {
        const all = ids();
        const one = (): number => r.pick(all);
        // Edits that run detection for what they touched.
        const edits: Array<[string, () => unknown]> = [
          ["add", add],
          ["add", add],
          ["amount", () => updateAnyTransaction(db, one(), { amountMinor: r.pick(AMOUNTS) }, NOW)],
          ["date", () => updateAnyTransaction(db, one(), { date: day(r.int(14)) }, NOW)],
          [
            "direction",
            () => updateAnyTransaction(db, one(), { direction: r.pick(["in", "out"]) }, NOW),
          ],
          ["account", () => updateAnyTransaction(db, one(), { accountId: r.pick(accounts) }, NOW)],
          ["delete", () => deleteManualTransaction(db, one(), NOW)],
          ["delete", () => deleteManualTransaction(db, one(), NOW)],
          ["pair", () => pairTransfers(db, one(), one(), NOW)],
          ["unpair", () => unlinkTransfer(db, one(), NOW)],
          ["copy", () => linkMirror(db, one(), one(), NOW)],
          ["uncopy", () => unlinkMirror(db, one(), NOW)],
          ["flag", () => setTransferFlag(db, one(), r.pick([true, false, null]), NOW)],
        ];
        // Links made by hand that do not run detection themselves: a full run follows, as the next
        // sync would give. They are here so the edits above meet them (and their loose ends).
        const links: Array<[string, () => unknown]> = [
          ["refund", () => setRefundOf(db, one(), r.chance(0.8) ? one() : null, NOW)],
          ["instalments", () => markInstalments(db, one(), 2 + r.int(3), NOW)],
          ["repayment", () => linkRepayment(db, one(), r.chance(0.8) ? one() : null, NOW)],
        ];
        const background = r.chance(0.12);
        const [name, run] = r.pick(background ? links : edits);
        try {
          run();
          counts.applied += 1;
        } catch (error) {
          // Most random picks are refused (the same account, the wrong direction, already linked).
          if (!(error instanceof AppError)) throw error;
          counts.refused += 1;
          continue;
        }
        if (background) {
          detectInternalTransfers(db, NOW);
          continue;
        }
        const after = decided(sqlite);
        detectInternalTransfers(db, NOW);
        expect(decided(sqlite), `seed ${seed}, step ${step}: ${name}`).toBe(after);
      }
      // The run did real work: plenty of edits went through, and detection matched things.
      expect(counts.applied).toBeGreaterThan(60);
      const matched = sqlite
        .prepare(
          "select count(*) as n from transactions where transfer_source in ('auto', 'mirror') or refund_source = 'auto'",
        )
        .get() as { n: number };
      expect(matched.n).toBeGreaterThan(0);
    },
    60_000,
  );
});

describe("detection after one edit, when the edit frees a transaction of another amount", () => {
  it("looks at everything instead, so the freed transaction is matched again", () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    const { db, sqlite } = t;
    const card = createManualBankAccount(db, { name: "Card", kind: "credit_card" }, NOW);
    const paypal = createManualBankAccount(db, { name: "PayPal", kind: "checking" }, NOW);
    const add = (accountId: number, merchant: string, amountMinor: number): number =>
      createManualTransaction(
        db,
        { accountId, date: day(3), merchant, amountMinor, direction: "out" },
        NOW,
      ).id;
    // A $10 PayPal purchase the user linked, by hand, as a copy of a $12 card charge.
    const purchase = add(paypal, "Acme Store", 1_000);
    const charge = add(card, "Acme Store", 1_200);
    linkMirror(db, purchase, charge, NOW);
    // The card row that really paid for it: no match while the purchase is linked elsewhere.
    const paid = add(card, "PAYPAL INST XFER", 1_000);
    const mirrorOf = (id: number): number | null =>
      (
        sqlite.prepare("select mirror_of_id as m from transactions where id = ?").get(id) as {
          m: number | null;
        }
      ).m;
    expect(mirrorOf(purchase)).toBe(charge);
    expect(mirrorOf(paid)).toBeNull();

    // Removing the $12 charge touches only that amount, but it frees the $10 purchase.
    deleteManualTransaction(db, charge, NOW);
    expect(mirrorOf(purchase)).toBeNull();
    expect(mirrorOf(paid)).toBe(purchase);
  });
});

describe("matching within each amount", () => {
  // The matchers compare each transaction with those of its own amount only. These are the same
  // matchers written the plain way (every transaction against every other), to check they agree.
  const dayNumber = (d: string): number => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

  it("pairs transfers, card payments, copies and refunds the same as comparing everything", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = random(seed);
      const rows = Array.from({ length: 80 }, (_, i) => ({
        id: i + 1,
        accountId: 1 + r.int(4),
        date: day(r.int(14)),
        amount: r.pick(AMOUNTS) * (r.chance(0.5) ? 1 : -1),
        currency: r.chance(0.9) ? "USD" : "EUR",
        category: r.pick([null, "TRANSFER_OUT", "TRANSFER_IN", "LOAN_PAYMENTS", "GENERAL"]),
        name: r.pick(NAMES),
        text: r.pick(NAMES),
      }));
      const shuffled = [...rows].sort(() => r.int(3) - 1);

      // Given in another order, with other amounts mixed in: the same pairs.
      expect(matchTransfers(shuffled), `transfers, seed ${seed}`).toEqual(matchTransfers(rows));
      const one = rows.filter((x) => Math.abs(x.amount) === AMOUNTS[0]);
      expect(matchTransfers(rows).filter(([a]) => one.some((x) => x.id === a))).toEqual(
        matchTransfers(one),
      );

      const payments = rows.filter((x) => x.amount < 0 && x.accountId === 3);
      const funding = rows.filter((x) => x.amount > 0 && x.accountId !== 3);
      const plainPayments: Array<[number, number]> = [];
      const used = new Set<number>();
      for (const pay of [...payments].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)) {
        const fits = funding
          .filter(
            (o) =>
              !used.has(o.id) &&
              o.currency === pay.currency &&
              o.amount === -pay.amount &&
              Math.abs(dayNumber(o.date) - dayNumber(pay.date)) <= 10,
          )
          .map((o) => ({
            o,
            score:
              Math.abs(dayNumber(o.date) - dayNumber(pay.date)) +
              (/^(TRANSFER_|LOAN_PAYMENTS)/.test(o.category ?? "") ||
              /\b(transfer|xfer|payment|zelle)\b/i.test(o.name)
                ? 0
                : 100),
          }))
          .sort((a, b) => a.score - b.score || a.o.id - b.o.id);
        if (fits[0]) {
          used.add(fits[0].o.id);
          plainPayments.push([fits[0].o.id, pay.id]);
        }
      }
      expect(matchCardPayments(payments, funding), `card payments, seed ${seed}`).toEqual(
        plainPayments,
      );

      const paypal = rows.filter((x) => x.accountId === 4);
      const others = rows.filter((x) => x.accountId !== 4);
      expect(matchMirrors(paypal, [...others].reverse()), `copies, seed ${seed}`).toEqual(
        matchMirrors(paypal, others),
      );

      const refunds = rows.filter((x) => x.amount < 0).map((x) => ({ ...x, amount: -x.amount }));
      const charges = rows.filter((x) => x.amount > 0).map((x) => ({ ...x, refunded: false }));
      expect(matchRefunds(refunds, [...charges].reverse()), `refunds, seed ${seed}`).toEqual(
        matchRefunds(refunds, charges),
      );
    }
  });
});
