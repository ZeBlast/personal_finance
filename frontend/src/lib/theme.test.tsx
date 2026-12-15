// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTheme, isDark, startTheme, useDarkMode } from "./theme";

/** A stand-in for Windows' light or dark setting that the test can flip. */
function fakeSystem(startDark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: startDark,
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  };
  vi.stubGlobal("matchMedia", () => query);
  return {
    turn(dark: boolean) {
      query.matches = dark;
      listeners.forEach((l) => l());
    },
  };
}

const pageIsDark = () => document.documentElement.classList.contains("dark");

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Theme setting", () => {
  it("is dark for Dark, light for Light, and follows the system for Match system", () => {
    expect(isDark("dark", false)).toBe(true);
    expect(isDark("light", true)).toBe(false);
    expect(isDark("system", true)).toBe(true);
    expect(isDark("system", false)).toBe(false);
  });

  it("overrides the system either way", () => {
    fakeSystem(true);
    applyTheme("light");
    expect(pageIsDark()).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
    fakeSystem(false);
    applyTheme("dark");
    expect(pageIsDark()).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("follows the system as it changes only on Match system", () => {
    const system = fakeSystem(false);
    applyTheme("system");
    expect(pageIsDark()).toBe(false);
    system.turn(true);
    expect(pageIsDark()).toBe(true);
    applyTheme("light");
    system.turn(true);
    expect(pageIsDark()).toBe(false);
  });

  it("opens in the look chosen last time, before the settings load", () => {
    fakeSystem(false);
    applyTheme("dark");
    applyTheme("light");
    expect(pageIsDark()).toBe(false);
    localStorage.setItem("pf.theme", "dark");
    startTheme();
    expect(pageIsDark()).toBe(true);
    localStorage.clear();
    startTheme();
    expect(pageIsDark()).toBe(false);
  });

  it("tells code-drawn views when the look changes", () => {
    fakeSystem(false);
    applyTheme("light");
    function Probe() {
      return <p>{useDarkMode() ? "dark" : "light"}</p>;
    }
    render(<Probe />);
    expect(screen.getByText("light")).toBeTruthy();
    act(() => applyTheme("dark"));
    expect(screen.getByText("dark")).toBeTruthy();
  });
});
