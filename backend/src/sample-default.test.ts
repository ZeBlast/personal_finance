import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accounts, plaidItems } from "../../drizzle/schema.js";
import { createDb, runMigrations, type AppDb } from "./db/client.js";
import { seedDefaults } from "./services/category.service.js";
import {
  getSettings,
  keepSampleBanksForEarlierInstalls,
  updateSettings,
} from "./services/settings.service.js";
import { MIGRATIONS, TEST_DB_KEY } from "./test-helpers.js";

let dir: string;
let db: AppDb;
let close: () => void;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pf-sample-"));
  const opened = createDb({ dataDir: dir, key: TEST_DB_KEY });
  db = opened.db;
  close = () => opened.sqlite.close();
  runMigrations(db, MIGRATIONS);
});

afterEach(() => {
  close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What the app does at each launch, in order: this check, then the starting categories. */
function launch(): boolean {
  const kept = keepSampleBanksForEarlierInstalls(db);
  seedDefaults(db);
  return kept;
}

describe("where bank data comes from on a new install", () => {
  it("starts a brand-new install on real banks, and keeps it there on later launches", () => {
    expect(launch()).toBe(false);
    expect(getSettings(db).plaidEnvironment).toBe("production");
    updateSettings(db, { welcomeDismissed: true });
    expect(launch()).toBe(false);
    expect(getSettings(db).plaidEnvironment).toBe("production");
  });

  it("keeps the sample banks for an earlier install that never chose", () => {
    // An install from before: launched (starting categories made) and a sample bank connected.
    seedDefaults(db);
    const now = "2026-10-01T00:00:00Z";
    db.insert(plaidItems)
      .values({
        plaidItemId: "item-1",
        environment: "fake",
        institutionName: "First Platypus Bank",
        accessTokenEncrypted: "x",
        daysRequested: 730,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    expect(launch()).toBe(true);
    expect(getSettings(db).plaidEnvironment).toBe("fake");
    // Choosing real banks later is not undone by the next launch.
    updateSettings(db, { plaidEnvironment: "production" });
    expect(launch()).toBe(false);
    expect(getSettings(db).plaidEnvironment).toBe("production");
  });

  it("keeps the sample banks for an earlier install with only an account typed in", () => {
    db.insert(accounts)
      .values({
        name: "Cash",
        type: "depository",
        subtype: "checking",
        currency: "USD",
        currentBalanceMinor: 0,
        isManual: true,
        source: "manual",
        createdAt: "x",
        updatedAt: "x",
      })
      .run();
    expect(launch()).toBe(true);
    expect(getSettings(db).plaidEnvironment).toBe("fake");
  });

  it("leaves a source that was already chosen alone", () => {
    seedDefaults(db);
    updateSettings(db, { plaidEnvironment: "sandbox" });
    expect(launch()).toBe(false);
    expect(getSettings(db).plaidEnvironment).toBe("sandbox");
  });
});
