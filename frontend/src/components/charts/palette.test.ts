import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BRAND_COLOR, GAIN_COLOR, LOSS_COLOR, NEUTRAL_COLOR } from "./palette";

const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");

function token(name: string): string | undefined {
  return new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, "i").exec(css)?.[1]?.toLowerCase();
}

describe("chart colours", () => {
  it("match the theme tokens in index.css", () => {
    expect(BRAND_COLOR).toBe(token("brand-500"));
    expect(GAIN_COLOR).toBe(token("gain-500"));
    expect(LOSS_COLOR).toBe(token("loss-500"));
    expect(NEUTRAL_COLOR).toBe(token("ink-400"));
  });
});
