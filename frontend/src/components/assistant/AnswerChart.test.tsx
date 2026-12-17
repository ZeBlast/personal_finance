// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AssistantChart } from "../../types/api";
import { AnswerChart } from "./AnswerChart";

const lastMonth = { from: "2026-11-01", to: "2026-11-30", label: "last month" };

afterEach(cleanup);

describe("AnswerChart", () => {
  it("draws a bar for each category", () => {
    const chart: AssistantChart = {
      kind: "bars",
      title: "Spending by category · last month",
      period: lastMonth,
      currency: "USD",
      rows: [
        { label: "Groceries", valueMinor: 42_000, color: "#ff0000" },
        { label: "Other", valueMinor: 5_000, color: null },
      ],
    };
    render(<AnswerChart chart={chart} />);
    expect(screen.getByText("Spending by category · last month")).toBeTruthy();
    expect(screen.getByText("Groceries")).toBeTruthy();
    expect(screen.getByText("Other")).toBeTruthy();
    expect(screen.getByText("$420.00")).toBeTruthy();
  });

  it("says when there is nothing to chart", () => {
    render(
      <AnswerChart
        chart={{ kind: "bars", title: "Spending", period: lastMonth, currency: "USD", rows: [] }}
      />,
    );
    expect(screen.getByText("Nothing to chart for last month.")).toBeTruthy();
  });

  it("draws columns and lines without failing", () => {
    render(
      <AnswerChart
        chart={{
          kind: "columns",
          title: "Income and spending",
          period: lastMonth,
          currency: "USD",
          series: [
            { key: "income", label: "Income" },
            { key: "spending", label: "Spending" },
          ],
          groups: [{ label: "Nov 2026", values: [300_000, 200_000] }],
        }}
      />,
    );
    render(
      <AnswerChart
        chart={{
          kind: "line",
          title: "Net worth",
          period: lastMonth,
          currency: "USD",
          points: [
            { date: "2026-10-31", valueMinor: 100_000 },
            { date: "2026-11-30", valueMinor: 120_000 },
          ],
        }}
      />,
    );
    expect(screen.getByText("Income and spending")).toBeTruthy();
    expect(screen.getByText("Net worth")).toBeTruthy();
  });
});
