import { describe, expect, it } from "vitest";
import type { Budget } from "../types/analytics";
import type { Forecast, ForecastDay, ForecastEvent } from "../types/planning";
import {
  dayReading,
  firstDayOfNote,
  greeting,
  lateness,
  nextTwoWeeks,
  todayBuckets,
  windowTotals,
} from "./today";

const money = (n: number) => `${n < 0 ? "-" : ""}$${(Math.abs(n) / 100).toFixed(2)}`;

const event = (over: Partial<ForecastEvent>): ForecastEvent => ({
  label: "Thing",
  amountMinor: -1000,
  source: "recurring",
  ...over,
});

/** A forecast from 2026-12-14 for `count` days, balances from `balances` (or a flat 1000.00). */
function forecast(
  count: number,
  events: Record<number, ForecastEvent[]> = {},
  balances: number[] = [],
): Pick<Forecast, "today" | "days"> {
  const days: ForecastDay[] = Array.from({ length: count }, (_, i) => {
    const date = new Date(2026, 11, 14 + i);
    const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return {
      date: iso,
      balanceMinor: balances[i] ?? 100_000,
      changeMinor: 0,
      events: events[i] ?? [],
    };
  });
  return { today: "2026-12-14", days };
}

describe("the next two weeks", () => {
  it("are fourteen days from today, even when the forecast runs longer", () => {
    const days = nextTwoWeeks(forecast(30));
    expect(days).toHaveLength(14);
    expect(days[0]!.date).toBe("2026-12-14");
    expect(days[0]!.isToday).toBe(true);
    expect(days[13]!.date).toBe("2026-12-27");
    expect(days.filter((d) => d.isToday)).toHaveLength(1);
  });

  it("list bills and pay, the biggest first, without scenarios or the cap hold-back", () => {
    const [, day] = nextTwoWeeks(
      forecast(14, {
        1: [
          event({ label: "Phone", amountMinor: -4500 }),
          event({ label: "Rent", amountMinor: -150_000 }),
          event({ label: "What if", amountMinor: -9999, source: "scenario" }),
          event({ label: "Caps", amountMinor: -2500, source: "cap_holdback" }),
          event({ label: "Caps", amountMinor: -500, source: "cap_holdback" }),
        ],
      }),
    );
    expect(day!.items.map((i) => i.label)).toEqual(["Rent", "Phone"]);
    expect(day!.heldBackMinor).toBe(3000);
    expect(day!.isPayday).toBe(false);
  });

  it("mark pay days", () => {
    const days = nextTwoWeeks(
      forecast(14, { 4: [event({ label: "Payroll", amountMinor: 200_000, source: "expected" })] }),
    );
    expect(days.filter((d) => d.isPayday).map((d) => d.date)).toEqual(["2026-12-18"]);
  });

  it("mark the lowest day, the earliest of a tie, and days below zero", () => {
    const balances = [50_000, 20_000, -500, 30_000, -500, 80_000];
    const days = nextTwoWeeks(forecast(6, {}, balances));
    expect(days.filter((d) => d.isLowest).map((d) => d.date)).toEqual(["2026-12-16"]);
    expect(days.filter((d) => d.belowZero).map((d) => d.date)).toEqual([
      "2026-12-16",
      "2026-12-18",
    ]);
  });

  it("mark no low point when cash never dips below today's", () => {
    expect(nextTwoWeeks(forecast(5)).some((d) => d.isLowest)).toBe(false);
    expect(nextTwoWeeks(forecast(3, {}, [10, 20, 30])).some((d) => d.isLowest)).toBe(false);
  });

  it("fill each day's gauge against the best day, empty below zero", () => {
    const days = nextTwoWeeks(forecast(3, {}, [100_000, 25_000, -10_000]));
    expect(days.map((d) => d.level)).toEqual([1, 0.25, 0]);
    expect(nextTwoWeeks(forecast(2, {}, [-5, -10])).map((d) => d.level)).toEqual([0, 0]);
  });

  it("leave out days before today", () => {
    const f = forecast(5);
    const days = nextTwoWeeks({ ...f, today: "2026-12-16" });
    expect(days[0]!.date).toBe("2026-12-16");
    expect(days).toHaveLength(3);
  });

  it("say when a bill is late or due today", () => {
    expect(lateness(event({ dueOn: "2026-12-10" }), "2026-12-14")).toBe("overdue");
    expect(lateness(event({ dueOn: "2026-12-14" }), "2026-12-14")).toBe("due today");
    expect(lateness(event({}), "2026-12-14")).toBeNull();
  });
});

describe("the day the strip opens on", () => {
  it("is the first day ahead with a bill, pay or the low point", () => {
    const days = nextTwoWeeks(
      forecast(14, { 0: [event({})], 3: [event({ label: "Gym" })], 5: [event({})] }),
    );
    expect(firstDayOfNote(days)).toBe("2026-12-17");
  });

  it("is today when the two weeks are quiet and the low point is today", () => {
    const days = nextTwoWeeks(forecast(14, {}, [10]));
    expect(firstDayOfNote(days)).toBe("2026-12-14");
    expect(firstDayOfNote([])).toBeNull();
  });
});

describe("the two weeks in sum", () => {
  it("count what goes out and comes in, the bills and what is already due", () => {
    const days = nextTwoWeeks(
      forecast(14, {
        1: [event({ amountMinor: -2000, dueOn: "2026-12-12" }), event({ amountMinor: -500 })],
        6: [event({ amountMinor: 300_000, source: "expected" })],
        9: [event({ amountMinor: -1000, source: "cap_holdback" })],
      }),
    );
    expect(windowTotals(days)).toEqual({ outMinor: 2500, inMinor: 300_000, bills: 2, late: 1 });
  });
});

describe("a day in words", () => {
  it("names the day, its closing cash and what happens", () => {
    const [today, next] = nextTwoWeeks(
      forecast(2, { 1: [event({ label: "Rent", amountMinor: -90_000 })] }, [100_000, 10_000]),
    );
    const name = (d: string) => `day ${d}`;
    expect(dayReading(today!, money, name)).toBe("Today: ends at $1000.00, nothing planned.");
    expect(dayReading(next!, money, name)).toBe(
      "day 2026-12-15: ends at $100.00, the lowest point of the two weeks, Rent -$900.00.",
    );
  });
});

describe("the buckets on Today", () => {
  const cap = (categoryId: number, status: Budget["status"], percentUsed: number) =>
    ({ categoryId, parentId: null, status, percentUsed }) as Budget;

  it("show the caps that need attention first, then the fullest, up to six", () => {
    const caps = [
      cap(1, "ok", 10),
      cap(2, "ok", 80),
      cap(3, "over", 120),
      cap(4, "risk", 60),
      cap(5, "ok", 5),
      cap(6, "ok", 50),
      cap(7, "full", 100),
      cap(8, "ok", 1),
    ];
    const { shown, more } = todayBuckets(caps);
    expect(shown.map((c) => c.categoryId)).toEqual([3, 4, 7, 2, 6, 1]);
    expect(more).toBe(2);
  });

  it("show every cap when there are few", () => {
    expect(todayBuckets([cap(1, "ok", 1)])).toEqual({ shown: [cap(1, "ok", 1)], more: 0 });
    expect(todayBuckets([])).toEqual({ shown: [], more: 0 });
  });
});

describe("the greeting", () => {
  it("follows the hour", () => {
    expect(greeting(2)).toBe("Up late");
    expect(greeting(8)).toBe("Good morning");
    expect(greeting(13)).toBe("Good afternoon");
    expect(greeting(21)).toBe("Good evening");
  });
});
