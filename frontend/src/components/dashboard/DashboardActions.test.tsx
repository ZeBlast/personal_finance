// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBackend } from "../../test/fakeBackend";
import type { DashboardList } from "../../types/analytics";
import { DashboardActions } from "./DashboardActions";
import { DashboardSwitcher } from "./DashboardSwitcher";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const summary = (id: number, name: string) => ({ id, name, widgetCount: 3 });
const list = (count: number): DashboardList =>
  ({
    active: 1,
    dashboards: [summary(1, "Everyday"), summary(2, "Budget")].slice(0, count),
  }) as DashboardList;

describe("dashboard tabs", () => {
  const tabs = (props: { today?: boolean; onToday?: () => void; onBoard?: () => void } = {}) => {
    const onChanged = vi.fn();
    render(
      <DashboardSwitcher
        list={list(2)}
        disabled={false}
        today={props.today ?? false}
        onToday={props.onToday ?? vi.fn()}
        onBoard={props.onBoard ?? vi.fn()}
        onChanged={onChanged}
        onError={vi.fn()}
      />,
    );
    return { onChanged };
  };
  const selected = (name: string) =>
    screen.getByRole("tab", { name }).getAttribute("aria-selected");

  it("marks the dashboard on show and switches on a click", async () => {
    const calls = fakeBackend({ "POST /dashboards/2/activate": {} });
    const onBoard = vi.fn();
    const { onChanged } = tabs({ onBoard });
    expect(selected("Everyday")).toBe("true");
    expect(selected("Today")).toBe("false");
    await userEvent.click(screen.getByRole("tab", { name: "Budget" }));
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /dashboards/2/activate"]);
    expect(onChanged).toHaveBeenCalled();
    expect(onBoard).toHaveBeenCalled();
  });

  it("puts Today first, and marks it alone while it shows", () => {
    tabs({ today: true });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Today",
      "Everyday",
      "Budget",
    ]);
    expect(selected("Today")).toBe("true");
    expect(selected("Everyday")).toBe("false");
  });

  it("goes back to the active dashboard from Today without asking the server", async () => {
    const calls = fakeBackend({});
    const onBoard = vi.fn();
    const { onChanged } = tabs({ today: true, onBoard });
    await userEvent.click(screen.getByRole("tab", { name: "Everyday" }));
    expect(onBoard).toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("shows Today on a click", async () => {
    const onToday = vi.fn();
    tabs({ onToday });
    await userEvent.click(screen.getByRole("tab", { name: "Today" }));
    expect(onToday).toHaveBeenCalled();
  });
});

describe("dashboard actions menu", () => {
  const show = (count = 2) =>
    render(<DashboardActions list={list(count)} onChanged={vi.fn()} onError={vi.fn()} />);

  it("holds New dashboard, Rename and Delete behind one button", async () => {
    show();
    expect(screen.queryByRole("menuitem")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Dashboard actions" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "New dashboard",
      "Rename",
      "Delete",
    ]);
  });

  it("leaves out Delete when it is the only dashboard", async () => {
    show(1);
    await userEvent.click(screen.getByRole("button", { name: "Dashboard actions" }));
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  it("works from the keyboard: opens on Down, moves with the arrows, closes on Escape", async () => {
    show();
    const button = screen.getByRole("button", { name: "Dashboard actions" });
    button.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "New dashboard" }));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Rename" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("asks before deleting", async () => {
    const calls = fakeBackend({ "DELETE /dashboards/1": {} });
    show();
    await userEvent.click(screen.getByRole("button", { name: "Dashboard actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(calls).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Delete dashboard" }));
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["DELETE /dashboards/1"]);
  });
});
