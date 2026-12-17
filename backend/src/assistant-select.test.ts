import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";
import { emptyContext } from "./services/assistant-types.js";
import {
  listMerchantsTool,
  resolveSelection,
  showTransactionsTool,
} from "./services/assistant-select.js";
import { createManualTransaction } from "./services/manual-transaction.service.js";
import { makeTestApp } from "./test-helpers.js";

const NOW = "2026-12-16T12:00:00.000Z";

describe("assistant transaction selection", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  /** On 2026-12-16: Checking and Wallet, Dining and Groceries, five purchases in November. */
  async function seeded() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 16, 12, 0, 0));
    cleanups.push(() => vi.useRealTimers());
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    const account = async (name: string, kind: string) =>
      (await t.call("post", "/api/accounts/manual").send({ name, kind }).expect(201)).body
        .id as number;
    const checking = await account("Checking", "checking");
    const wallet = await account("Wallet", "cash");
    const category = async (name: string) =>
      (await t.call("post", "/api/categories").send({ name }).expect(201)).body.id as number;
    const dining = await category("Dining");
    await category("Groceries");
    const add = (
      accountId: number,
      date: string,
      merchant: string,
      cents: number,
      categoryId?: number,
    ) =>
      createManualTransaction(
        t.db,
        {
          accountId,
          date,
          merchant,
          amountMinor: cents,
          direction: "out",
          categoryId: categoryId ?? null,
        },
        NOW,
      );
    add(checking, "2026-11-03", "Chipotle", 1_250, dining);
    add(wallet, "2026-11-05", "Olive Garden", 4_800);
    add(checking, "2026-11-09", "Safeway", 9_000);
    add(checking, "2026-11-12", "Chipotle", 2_200);
    add(checking, "2026-10-28", "Chipotle", 1_100);
    return { t, checking, wallet };
  }

  it("filters by merchants, accounts and amount", async () => {
    const { t } = await seeded();
    const merchants = (rows: Array<{ merchant: string }>) => rows.map((r) => r.merchant).sort();
    const nov = { period: "2026-11", merchants: ["chipotle", "OLIVE GARDEN"] };
    assert.deepEqual(merchants(resolveSelection(t.db, nov)), [
      "Chipotle",
      "Chipotle",
      "Olive Garden",
    ]);
    assert.deepEqual(merchants(resolveSelection(t.db, { ...nov, accounts: ["wallet"] })), [
      "Olive Garden",
    ]);
    assert.deepEqual(merchants(resolveSelection(t.db, { ...nov, min_amount: 20 })), [
      "Chipotle",
      "Olive Garden",
    ]);
    assert.deepEqual(
      merchants(resolveSelection(t.db, { period: "2026-11", categories: ["Uncategorized"] })),
      ["Chipotle", "Olive Garden", "Safeway"],
    );
    const ctx = emptyContext();
    resolveSelection(t.db, nov, ctx);
    assert.equal(ctx.periods[0]?.from, "2026-11-01");
  });

  it("unknown names are errors", async () => {
    const { t } = await seeded();
    assert.throws(
      () => resolveSelection(t.db, { accounts: ["Nope"] }),
      /Checking.*Wallet|Wallet.*Checking/,
    );
    assert.throws(() => resolveSelection(t.db, { categories: ["Nope"] }), /Dining/);
  });

  it("more than 500 is an error", async () => {
    const { t, checking } = await seeded();
    for (let i = 0; i < 500; i++) {
      createManualTransaction(
        t.db,
        {
          accountId: checking,
          date: "2026-12-01",
          merchant: "Bulk",
          amountMinor: 100,
          direction: "out",
        },
        NOW,
      );
    }
    assert.throws(() => resolveSelection(t.db, {}), /narrow/);
    assert.equal(resolveSelection(t.db, { merchants: ["Bulk"] }).length, 500);
  });

  it("list_merchants groups by merchant", async () => {
    const { t } = await seeded();
    const out = JSON.parse(
      listMerchantsTool(t.db, { filter: { period: "2026-11" } }, emptyContext()),
    ) as {
      merchants: Array<{ merchant: string; count: number; total: string; categories: string[] }>;
    };
    assert.deepEqual(out.merchants[0], {
      merchant: "Chipotle",
      count: 2,
      total: "-34.50 USD",
      categories: ["Dining", "Uncategorized"],
    });
    assert.equal(out.merchants.length, 3);
  });

  it("show_transactions adds a table and caps rows", async () => {
    const { t, checking } = await seeded();
    for (let i = 0; i < 205; i++) {
      createManualTransaction(
        t.db,
        {
          accountId: checking,
          date: "2026-12-02",
          merchant: "Coffee",
          amountMinor: 450,
          direction: "out",
        },
        NOW,
      );
    }
    const ctx = emptyContext();
    const out = JSON.parse(
      showTransactionsTool(t.db, { filter: { merchants: ["coffee"] }, title: "Coffee runs" }, ctx),
    ) as { total: number; rows: unknown[] };
    assert.equal(out.total, 205);
    assert.equal(out.rows.length, 20);
    assert.equal(ctx.tables.length, 1);
    assert.equal(ctx.tables[0]!.title, "Coffee runs");
    assert.equal(ctx.tables[0]!.total, 205);
    assert.equal(ctx.tables[0]!.rows.length, 200);
    assert.deepEqual(
      { ...ctx.tables[0]!.rows[0], id: 0 },
      {
        id: 0,
        date: "2026-12-02",
        merchant: "Coffee",
        account: "Checking",
        category: null,
        amountMinor: -450,
        currency: "USD",
        notes: null,
        transfer: false,
      },
    );
  });
});
