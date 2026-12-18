import assert from "node:assert/strict";
import { afterEach, describe, it } from "vitest";
import {
  applyProposal,
  cancelProposal,
  proposeChange,
  resetProposalsForTests,
  undoProposal,
} from "./services/assistant-changes.js";
import { listCategories } from "./services/category.service.js";
import { getTransaction } from "./services/transaction.service.js";
import { linkDemoBank, makeSyncHarness, makeTestApp } from "./test-helpers.js";

type App = ReturnType<typeof makeTestApp>;

describe("assistant change proposals", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    resetProposalsForTests();
    while (cleanups.length > 0) cleanups.pop()!();
  });

  async function seed(t: App) {
    const account = async (name: string, kind: string) =>
      (await t.call("post", "/api/accounts/manual").send({ name, kind }).expect(201)).body
        .id as number;
    const checking = await account("Checking", "checking");
    const cash = await account("Cash", "cash");
    const dining = (await t.call("post", "/api/categories").send({ name: "Dining" }).expect(201))
      .body.id as number;
    const add = async (merchant: string, cents: number, categoryId: number | null = null) =>
      (
        await t
          .call("post", "/api/transactions")
          .send({
            accountId: checking,
            date: "2026-11-10",
            merchant,
            amountMinor: cents,
            direction: "out",
            categoryId,
          })
          .expect(201)
      ).body.id as number;
    const chipotle = await add("Chipotle", 1_250, dining);
    const olive = await add("Olive Garden", 4_800);
    const safeway = await add("Safeway", 9_000);
    return { checking, cash, dining, chipotle, olive, safeway };
  }

  async function app() {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    return { t, ...(await seed(t)) };
  }

  const toFood = {
    action: "update",
    filter: { merchants: ["Chipotle", "Olive Garden"] },
    set: { category: "Food" },
  };

  it("recategorizes to a new category, created only on apply", async () => {
    const { t, chipotle, olive, safeway } = await app();
    const p = proposeChange(t.db, toFood);
    assert.equal(p.newCategory, "Food");
    assert.equal(p.rows.length, 2);
    const row = p.rows.find((r) => r.key === String(chipotle))!;
    assert.equal(row.before?.category, "Dining");
    assert.equal(row.after?.category, "Food");
    assert.deepEqual(row.changed, ["category"]);
    assert.ok(!listCategories(t.db, true).some((c) => c.name === "Food"), "not created yet");
    assert.equal(getTransaction(t.db, chipotle).category?.name, "Dining", "nothing changed yet");

    assert.deepEqual(applyProposal(t.db, p.id, []), { changed: 2 });
    assert.equal(getTransaction(t.db, chipotle).category?.name, "Food");
    assert.equal(getTransaction(t.db, olive).category?.name, "Food");
    assert.equal(getTransaction(t.db, safeway).category, null);
    assert.throws(() => applyProposal(t.db, p.id, []), /already/);
  });

  it("keeps the request it was made from, so a refinement can start from it", async () => {
    const { t } = await app();
    const p = proposeChange(t.db, toFood);
    assert.deepEqual(JSON.parse(p.request), toFood);
  });

  it("rows can be left out", async () => {
    const { t, chipotle, olive } = await app();
    const p = proposeChange(t.db, toFood);
    assert.deepEqual(applyProposal(t.db, p.id, [String(olive)]), { changed: 1 });
    assert.equal(getTransaction(t.db, chipotle).category?.name, "Food");
    assert.equal(getTransaction(t.db, olive).category, null);
    const q = proposeChange(t.db, { ...toFood, set: { category: "Dining" } });
    assert.throws(
      () =>
        applyProposal(
          t.db,
          q.id,
          q.rows.map((r) => r.key),
        ),
      /at least one/,
    );
  });

  it("apply is all or nothing", async () => {
    const { t, chipotle, olive } = await app();
    const p = proposeChange(t.db, toFood);
    await t.call("delete", `/api/transactions/${olive}`).expect(204);
    assert.throws(() => applyProposal(t.db, p.id, []), /Nothing was changed/);
    assert.equal(getTransaction(t.db, chipotle).category?.name, "Dining");
    assert.ok(!listCategories(t.db, true).some((c) => c.name === "Food"));
    cancelProposal(p.id);
    assert.throws(() => applyProposal(t.db, p.id, []), /cancelled/);
  });

  it("a replaced proposal cannot be applied", async () => {
    const { t, chipotle } = await app();
    const first = proposeChange(t.db, toFood);
    proposeChange(t.db, { ...toFood, set: { category: "Eating out" } });
    assert.throws(() => applyProposal(t.db, first.id, []), /newer suggestion/);
    assert.equal(getTransaction(t.db, chipotle).category?.name, "Dining");
  });

  it("undo restores categories and removes the new one", async () => {
    const { t, chipotle, olive } = await app();
    const p = proposeChange(t.db, toFood);
    applyProposal(t.db, p.id, []);
    assert.deepEqual(undoProposal(t.db, p.id), { changed: 2 });
    assert.equal(getTransaction(t.db, chipotle).category?.name, "Dining");
    assert.equal(getTransaction(t.db, olive).category, null);
    assert.ok(!listCategories(t.db, true).some((c) => c.name === "Food"));
    assert.throws(() => undoProposal(t.db, p.id), /already/);
  });

  it("moves hand-entered transactions to another account, and back on undo", async () => {
    const { t, cash, olive } = await app();
    const p = proposeChange(t.db, {
      action: "update",
      filter: { merchants: ["Olive Garden"] },
      set: { account: "cash" },
    });
    assert.deepEqual(p.rows[0]!.changed, ["account"]);
    applyProposal(t.db, p.id, []);
    assert.equal(getTransaction(t.db, olive).accountId, cash);
    undoProposal(t.db, p.id);
    assert.equal(getTransaction(t.db, olive).accountName, "Checking");
  });

  it("delete and undo re-enters the transaction", async () => {
    const { t, olive } = await app();
    const p = proposeChange(t.db, { action: "delete", filter: { merchants: ["Olive Garden"] } });
    assert.equal(p.rows[0]!.after, null);
    applyProposal(t.db, p.id, []);
    assert.throws(() => getTransaction(t.db, olive));
    undoProposal(t.db, p.id);
    const back = (await t.call("get", "/api/transactions?q=Olive").expect(200)).body.items;
    assert.equal(back.length, 1);
    assert.equal(back[0].amountMinor, 4_800);
    assert.equal(back[0].date, "2026-11-10");
  });

  it("add creates transactions and undo removes them", async () => {
    const { t } = await app();
    const p = proposeChange(t.db, {
      action: "add",
      transactions: [
        { date: "2026-12-01", merchant: "Barber", amount: 40, direction: "out", account: "Cash" },
      ],
    });
    assert.equal(p.rows.length, 1);
    assert.equal(p.rows[0]!.before, null);
    assert.equal(p.rows[0]!.after?.amountMinor, -4_000);
    const count = async () =>
      (await t.call("get", "/api/transactions?q=Barber").expect(200)).body.items.length as number;
    assert.equal(await count(), 0);
    applyProposal(t.db, p.id, []);
    assert.equal(await count(), 1);
    undoProposal(t.db, p.id);
    assert.equal(await count(), 0);
  });

  it("deleting a split transaction is blocked", async () => {
    const { t, safeway, dining } = await app();
    await t
      .call("put", `/api/transactions/${safeway}/splits`)
      .send({
        parts: [
          { categoryId: dining, amountMinor: 4_000 },
          { categoryId: null, amountMinor: 5_000 },
        ],
      })
      .expect(200);
    const p = proposeChange(t.db, { action: "delete", filter: { merchants: ["Safeway"] } });
    assert.equal(p.rows.length, 0);
    assert.match(p.blocked[0]!.reason, /Activity/);
  });

  it("bank transactions cannot move or be deleted", async () => {
    const h = makeSyncHarness();
    cleanups.push(h.cleanup);
    const bank = await linkDemoBank(h.call);
    await h.sync.syncItem(bank.item.id, "manual");
    await h.call("post", "/api/accounts/manual").send({ name: "Cash", kind: "cash" }).expect(201);
    const first = (await h.call("get", "/api/transactions?pageSize=1").expect(200)).body.items[0];
    const del = proposeChange(h.db, { action: "delete", filter: { ids: [first.id] } });
    assert.equal(del.rows.length, 0);
    assert.match(del.blocked[0]!.reason, /bank/i);
    const move = proposeChange(h.db, {
      action: "update",
      filter: { ids: [first.id] },
      set: { account: "Cash" },
    });
    assert.match(move.blocked[0]!.reason, /bank/i);
    const notes = proposeChange(h.db, {
      action: "update",
      filter: { ids: [first.id] },
      set: { notes: "checked" },
    });
    assert.equal(notes.rows.length, 1);
  });

  it("a change with nothing to change is an error", async () => {
    const { t } = await app();
    assert.throws(() => proposeChange(t.db, { action: "update", filter: {}, set: {} }), /set/);
    assert.throws(() => proposeChange(t.db, { action: "rename" }), /update, delete or add/);
  });
});
