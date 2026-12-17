import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";
import { forecastTool, recurringTool, whatIfTool } from "./services/assistant-planning.js";
import type { ToolContext } from "./services/assistant-types.js";
import { makeTestApp } from "./test-helpers.js";

const ctx = (): ToolContext => ({ periods: [], charts: [] });

describe("assistant planning tools", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  /**
   * On 2026-12-16: a checking account, a 50.00 gym charge on the 3rd and 1,500.00 pay on the 15th of
   * each month since August, so both are found as recurring.
   */
  async function household() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 16, 12, 0, 0));
    cleanups.push(() => vi.useRealTimers());
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    const checking = (
      await t
        .call("post", "/api/accounts/manual")
        .send({ name: "Checking", kind: "checking", openingBalanceMinor: 200_000 })
    ).body.id as number;
    const income = (await t.call("post", "/api/categories").send({ name: "Income" }).expect(201))
      .body.id as number;
    for (const month of ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]) {
      await t
        .call("post", "/api/transactions")
        .send({
          accountId: checking,
          date: `${month}-03`,
          merchant: "Gym",
          amountMinor: 5_000,
          direction: "out",
        })
        .expect(201);
      await t
        .call("post", "/api/transactions")
        .send({
          accountId: checking,
          date: `${month}-15`,
          merchant: "ACME PAYROLL",
          amountMinor: 150_000,
          direction: "in",
          categoryId: income,
        })
        .expect(201);
    }
    return t;
  }

  it("forecast lists the next events and the period it covers", async () => {
    const t = await household();
    const c = ctx();
    const out = JSON.parse(forecastTool(t.db, { days: 45 }, c)) as {
      lowest: { date: string; balance: string };
      events: Array<{ date: string; label: string; amount: string }>;
    };
    assert.ok(out.events.some((e) => e.date === "2027-01-03" && /gym/i.test(e.label)));
    assert.ok(out.events.some((e) => e.date === "2027-01-15" && e.amount === "1500.00 USD"));
    assert.deepEqual(c.periods, [
      { from: "2026-12-16", to: "2027-01-30", label: "the next 45 days" },
    ]);
  });

  it("forecast days are kept between 7 and 90", async () => {
    const t = await household();
    const c = ctx();
    forecastTool(t.db, { days: 400 }, c);
    assert.equal(c.periods[0]!.label, "the next 90 days");
  });

  it("what-if: a one-off purchase lowers the lowest point by its amount", async () => {
    const t = await household();
    const out = JSON.parse(
      whatIfTool(
        t.db,
        {
          changes: [
            {
              type: "one_off",
              label: "New laptop",
              date: "2026-12-20",
              amount: "$500",
              direction: "out",
            },
          ],
        },
        ctx(),
      ),
    ) as { lowestChange: string; unmatched: string[] };
    assert.equal(out.lowestChange, "-500.00 USD");
    assert.deepEqual(out.unmatched, []);
  });

  it("what-if: stopping a recurring charge adds back each charge in the window", async () => {
    const t = await household();
    const recurring = JSON.parse(recurringTool(t.db)) as {
      recurring: Array<{ key: string; merchant: string }>;
    };
    const gym = recurring.recurring.find((r) => /gym/i.test(r.merchant));
    assert.ok(gym, "the gym is found as recurring");
    const out = JSON.parse(
      whatIfTool(
        t.db,
        { days: 60, changes: [{ type: "change_recurring", key: gym.key, stop: true }] },
        ctx(),
      ),
    ) as { endChange: string };
    // Gym falls on 2027-01-03 and 2027-02-03 within 60 days of 2026-12-16.
    assert.equal(endChangeOf(out), "100.00 USD");
  });

  it("reports unmatched changes", async () => {
    const t = await household();
    const out = JSON.parse(
      whatIfTool(
        t.db,
        { changes: [{ type: "change_recurring", key: "no-such-key", stop: true }] },
        ctx(),
      ),
    ) as { unmatched: string[] };
    assert.deepEqual(out.unmatched, ["no-such-key"]);
  });

  it("what-if refuses a change it cannot read, saying what it accepts", async () => {
    const t = await household();
    assert.throws(
      () => whatIfTool(t.db, { changes: [{ type: "lottery_win" }] }, ctx()),
      /one_off, recurring, change_recurring, goal_contribution/,
    );
    assert.throws(
      () =>
        whatIfTool(
          t.db,
          { changes: [{ type: "one_off", date: "2026-12-20", amount: "lots", direction: "out" }] },
          ctx(),
        ),
      /amount/,
    );
  });

  it("recurring lists keys, yearly costs and paychecks", async () => {
    const t = await household();
    const out = JSON.parse(recurringTool(t.db)) as {
      recurring: Array<{ key: string; merchant: string; yearly: string }>;
      paychecks: Array<{ source: string; typical: string; next: string }>;
    };
    const gym = out.recurring.find((r) => /gym/i.test(r.merchant));
    assert.equal(gym?.yearly, "600.00 USD");
    assert.equal(out.paychecks[0]?.typical, "1500.00 USD");
    assert.equal(out.paychecks[0]?.next, "2027-01-15");
  });
});

/** The end-of-window change, whichever sign it is written with. */
function endChangeOf(out: { endChange: string }): string {
  return out.endChange.replace(/^\+/, "");
}
