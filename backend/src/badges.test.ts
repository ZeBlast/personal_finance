import { afterEach, describe, expect, it } from "vitest";
import { navBadges } from "./services/badges.service.js";
import { makeTestApp } from "./test-helpers.js";
import { localToday } from "./utils/dates.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe("navigation badges", () => {
  it("count what is waiting, and leave out what is not", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    expect((await t.call("get", "/api/nav/badges").expect(200)).body).toEqual({});
    const id = (
      await t.call("post", "/api/accounts/manual").send({ name: "Cash", kind: "cash" }).expect(201)
    ).body.id as number;
    const today = localToday();
    // A new merchant, uncategorized: on the review list and among the uncategorized.
    await t
      .call("post", "/api/transactions")
      .send({
        accountId: id,
        date: today,
        merchant: "Odd Shop",
        amountMinor: 1_000,
        direction: "out",
      })
      .expect(201);
    const badges = navBadges(t.db);
    expect(badges["/transactions/review"]?.count).toBeGreaterThanOrEqual(1);
    expect(badges["/transactions/review"]?.label).toMatch(/uncategorized/);
    expect(badges["/accounts"]).toBeUndefined();
  });

  it("count the same as the pages they point to list", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    const id = (
      await t.call("post", "/api/accounts/manual").send({ name: "Cash", kind: "cash" }).expect(201)
    ).body.id as number;
    const today = new Date().toISOString().slice(0, 10);
    const add = (merchant: string, amountMinor: number) =>
      t
        .call("post", "/api/transactions")
        .send({ accountId: id, date: today, merchant, amountMinor, direction: "out" })
        .expect(201);
    await add("Odd Shop", 1_000);
    await add("Big Store", 80_000);
    await add("Corner Cafe", 450);

    const queue = (await t.call("get", "/api/review").expect(200)).body.items.length as number;
    const unfiled = (await t.call("get", "/api/review/uncategorized").expect(200)).body
      .total as number;
    const duplicates = (await t.call("get", "/api/duplicates").expect(200)).body.length as number;
    expect(queue).toBe(3);
    expect(unfiled).toBe(3);
    expect(navBadges(t.db)["/transactions/review"]?.count).toBe(queue + unfiled + duplicates);
  });

  it("the copy link has an index, so detection does not scan every row for every row", () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    const plan = t.sqlite
      .prepare(
        "explain query plan select 1 from transactions t where not exists (select 1 from transactions c where c.mirror_of_id = t.id)",
      )
      .all() as Array<{ detail: string }>;
    expect(plan.map((p) => p.detail).join(" ")).toMatch(/transactions_mirror_of_idx/);
  });
});
