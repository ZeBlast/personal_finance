import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { categories } from "../../drizzle/schema.js";
import {
  ensureCategoryPack,
  ensureCategoryRecolor,
  ensureStarterAdditions,
  RECOLORED,
  seedDefaults,
} from "./services/category.service.js";
import { makeTestApp } from "./test-helpers.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

/** A database with every starting category, in its starting colour. */
function started() {
  const t = makeTestApp();
  cleanups.push(t.cleanup);
  seedDefaults(t.db);
  ensureStarterAdditions(t.db);
  ensureCategoryPack(t.db);
  const colorOf = (name: string): string | undefined =>
    t.db.select({ color: categories.color }).from(categories).where(eq(categories.name, name)).get()
      ?.color ?? undefined;
  return { ...t, colorOf };
}

describe("clearer colours for the starting categories", () => {
  it("recolours each one still in its starting colour, once", () => {
    const { db, colorOf } = started();
    // Every category on the list exists with the colour the list expects to replace.
    for (const [name, from] of RECOLORED) expect(colorOf(name), name).toBe(from);

    expect(ensureCategoryRecolor(db)).toBe(RECOLORED.length);
    for (const [name, , to] of RECOLORED) expect(colorOf(name), name).toBe(to);
    // The two that were the very same violet no longer match each other.
    expect(colorOf("Subscriptions")).not.toBe(colorOf("Loan Payments"));
    // A category not on the list is untouched.
    expect(colorOf("Groceries")).toBe("#16a34a");

    // Done once: a second run changes nothing, even if a colour is put back by hand.
    db.update(categories)
      .set({ color: "#7c3aed" })
      .where(eq(categories.name, "Subscriptions"))
      .run();
    expect(ensureCategoryRecolor(db)).toBeNull();
    expect(colorOf("Subscriptions")).toBe("#7c3aed");
  });

  it("leaves alone a colour the user chose, and a category they renamed", () => {
    const { db, colorOf } = started();
    db.update(categories).set({ color: "#123456" }).where(eq(categories.name, "Travel")).run();
    db.update(categories)
      .set({ name: "Charity" })
      .where(eq(categories.name, "Gifts & Donations"))
      .run();

    expect(ensureCategoryRecolor(db)).toBe(RECOLORED.length - 2);
    expect(colorOf("Travel")).toBe("#123456");
    expect(colorOf("Charity")).toBe("#e11d48");
  });
});
