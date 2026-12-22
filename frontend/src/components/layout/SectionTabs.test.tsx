// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { areas, type AppRoute } from "../../app/routes";
import { fakeBackend } from "../../test/fakeBackend";
import { runsOf, SectionTabs } from "./SectionTabs";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const page = () => null;
const s = (path: string, group?: string): AppRoute => ({
  path,
  label: path,
  Page: page,
  ...(group ? { group } : {}),
});

describe("section tab groups", () => {
  it("puts neighbouring sections of a group together, and an ungrouped one on its own", () => {
    const runs = runsOf([s("/a", "One"), s("/b", "One"), s("/c"), s("/d"), s("/e", "Two")]);
    expect(runs.map((r) => [r.group, r.sections.map((x) => x.path)])).toEqual([
      ["One", ["/a", "/b"]],
      [null, ["/c"]],
      [null, ["/d"]],
      ["Two", ["/e"]],
    ]);
  });

  it("every Planning and Reports section belongs to a group, and each group appears once", () => {
    for (const path of ["/planning", "/reports"]) {
      const area = areas.find((a) => a.path === path)!;
      expect(area.sections.every((x) => x.group)).toBe(true);
      const names = runsOf(area.sections).map((r) => r.group);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("shows each group as a named group of tabs", () => {
    fakeBackend({ "/nav/badges": {} });
    render(
      <MemoryRouter initialEntries={["/planning"]}>
        <SectionTabs area={areas.find((a) => a.path === "/planning")!} />
      </MemoryRouter>,
    );
    const groups = screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"));
    expect(groups).toEqual(["This month", "Regular", "Long term"]);
    expect(screen.getByRole("link", { name: "Cash forecast" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.getAllByRole("link")).toHaveLength(11);
  });
});
