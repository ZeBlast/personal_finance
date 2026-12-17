// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TxRow } from "../../types/api";
import { TransactionTable } from "./TransactionTable";

afterEach(cleanup);

const row = (id: number, merchant: string): TxRow => ({
  id,
  date: "2026-11-10",
  merchant,
  account: "Checking",
  category: null,
  amountMinor: -1_250,
  currency: "USD",
  notes: null,
  transfer: false,
});

describe("TransactionTable", () => {
  it("lists rows and says how many more", () => {
    render(
      <TransactionTable
        table={{
          title: "Coffee runs",
          total: 205,
          rows: [row(1, "Blue Bottle"), row(2, "Peet's")],
        }}
      />,
    );
    expect(screen.getByText("Coffee runs")).toBeTruthy();
    expect(screen.getByText("Blue Bottle")).toBeTruthy();
    expect(screen.getAllByText("-$12.50")).toHaveLength(2);
    expect(screen.getAllByText("Uncategorized")).toHaveLength(2);
    expect(screen.getByText("Showing 2 of 205.")).toBeTruthy();
  });

  it("says when nothing matches", () => {
    render(<TransactionTable table={{ title: "Nothing", total: 0, rows: [] }} />);
    expect(screen.getByText("No transactions match.")).toBeTruthy();
  });
});
