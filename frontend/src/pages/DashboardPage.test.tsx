// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { monthOf, today } from "../lib/period";
import { fakeBackend } from "../test/fakeBackend";
import { DashboardPage, openingView } from "./DashboardPage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

function backend() {
  const day = today();
  return fakeBackend({
    "/dashboards": {
      active: 1,
      dashboards: [
        { id: 1, name: "Everyday", widgetCount: 0 },
        { id: 2, name: "Spending caps", widgetCount: 0 },
      ],
    },
    "/settings": { welcomeDismissed: true, dashboardViewsAdded: true },
    "/accounts": [{ id: 1 }],
    "/nav/badges": {},
    "/brief?bufferMinor=0": { accountsCounted: 0 },
    "/forecast?days=14": { accountsCounted: 0, days: [] },
    [`/budgets?month=${monthOf(day)}&today=${day}`]: {
      month: monthOf(day),
      budgets: [],
      totals: { budgetedMinor: 0, spentMinor: 0, remainingMinor: 0 },
      unbudgetedSpendingMinor: 0,
    },
    "/dashboard/widgets?dashboardId=1": { dashboardId: 1, initialized: true, widgets: [] },
    "POST /dashboards/2/activate": {},
  });
}

const show = () =>
  render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );

describe("the dashboard page", () => {
  it("opens on Today, with the saved dashboards in the tabs beside it", async () => {
    backend();
    show();
    const tab = await screen.findByRole("tab", { name: "Today" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Today",
      "Everyday",
      "Spending caps",
    ]);
    await screen.findByRole("region", { name: "The next two weeks" });
    // Today has nothing to arrange.
    expect(screen.queryByRole("button", { name: "Edit dashboard" })).toBeNull();
  });

  it("shows the active dashboard on its tab without switching on the server", async () => {
    const calls = backend();
    show();
    await userEvent.click(await screen.findByRole("tab", { name: "Everyday" }));
    await screen.findByRole("button", { name: "Edit dashboard" });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    expect(openingView()).toBe("board");
  });

  it("keeps a chosen dashboard when the page is opened again, and goes back to Today on its tab", async () => {
    backend();
    show();
    await userEvent.click(await screen.findByRole("tab", { name: "Everyday" }));
    await screen.findByRole("button", { name: "Edit dashboard" });
    cleanup();

    show();
    await screen.findByRole("button", { name: "Edit dashboard" });
    await userEvent.click(screen.getByRole("tab", { name: "Today" }));
    await screen.findByRole("region", { name: "The next two weeks" });
    expect(openingView()).toBe("today");
  });
});
