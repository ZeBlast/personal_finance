// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProposalState } from "../../lib/assistantStore";
import type { AssistantProposal, TxRow } from "../../types/api";
import { ProposalCard } from "./ProposalCard";

afterEach(cleanup);

const row = (id: number, merchant: string, category: string | null): TxRow => ({
  id,
  date: "2026-11-10",
  merchant,
  account: "Checking",
  category,
  amountMinor: -1_250,
  currency: "USD",
  notes: null,
  transfer: false,
});

const proposal: AssistantProposal = {
  id: "p1",
  action: "update",
  title: "Change 2 transactions",
  newCategory: "Food",
  rows: [
    {
      key: "1",
      before: row(1, "Chipotle", "Dining"),
      after: row(1, "Chipotle", "Food"),
      changed: ["category"],
    },
    {
      key: "2",
      before: row(2, "Olive Garden", null),
      after: row(2, "Olive Garden", "Food"),
      changed: ["category"],
    },
  ],
  blocked: [
    { key: "3", row: row(3, "Bank Cafe", null), reason: "A bank transaction cannot be deleted." },
  ],
  unchanged: 1,
  request: "{}",
};

function show(state: Partial<ProposalState> = {}) {
  const handlers = {
    onToggle: vi.fn(),
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    onUndo: vi.fn(),
  };
  const view = render(
    <ProposalCard
      proposal={proposal}
      state={{ status: "pending", excluded: [], error: null, ...state }}
      {...handlers}
    />,
  );
  return { ...handlers, ...view };
}

describe("ProposalCard", () => {
  it("shows before → after, the new category and blocked reasons", () => {
    const { container } = show();
    expect(screen.getByText("Change 2 transactions")).toBeTruthy();
    expect(container.textContent).toContain('Creates the category "Food"');
    expect(container.textContent).toContain("Dining → Food");
    expect(container.textContent).toContain("Uncategorized → Food");
    expect(screen.getByText("1 can't be changed")).toBeTruthy();
    expect(container.textContent).toContain("A bank transaction cannot be deleted.");
    expect(container.textContent).toContain("1 already as asked");
  });

  it("unticking a row reports it, and confirm counts what is left", () => {
    const { onToggle, onConfirm } = show({ excluded: ["2"] });
    fireEvent.click(screen.getByRole("checkbox", { name: "Include Chipotle" }));
    expect(onToggle).toHaveBeenCalledWith("1");
    expect(
      (screen.getByRole("checkbox", { name: "Include Olive Garden" }) as HTMLInputElement).checked,
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Confirm (1)" }));
    expect(onConfirm).toHaveBeenCalled();
  });

  it("confirm needs a row", () => {
    show({ excluded: ["1", "2"] });
    expect(
      (screen.getByRole("button", { name: "Confirm (0)" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("shows the error and keeps the buttons", () => {
    show({ error: "Nothing was changed: gone." });
    expect(screen.getByRole("alert").textContent).toContain("Nothing was changed: gone.");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("after confirming, offers undo", () => {
    const { onUndo } = show({ status: "applied", changed: 2 });
    expect(screen.getByText("Done · 2 changed")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalled();
  });

  it("a replaced card has no buttons", () => {
    show({ status: "replaced" });
    expect(screen.getByText("Replaced by a newer suggestion")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
