/*
 * The app's colours as plain hex, for charts and anything drawn in SVG or canvas where a Tailwind
 * class can't reach. They are the 500 shades of the tokens in index.css (palette.test.ts keeps the
 * two in step), picked to read on both the light and the dark page.
 */
export const BRAND_COLOR = "#2a8f88";
export const GAIN_COLOR = "#3a944b";
export const LOSS_COLOR = "#d1543b";
export const NEUTRAL_COLOR = "#92a2a4";

/** Colors for chart series that have none of their own. Chosen to stay distinct in light and dark. */
export const CHART_COLORS = [
  BRAND_COLOR,
  "#c9832b",
  "#6d5bd0",
  GAIN_COLOR,
  "#c2527f",
  "#3f7fbf",
  "#b59a2e",
  "#637376",
  LOSS_COLOR,
  "#4aa6b8",
] as const;

export const colorAt = (index: number): string => CHART_COLORS[index % CHART_COLORS.length]!;

/** Spending, income, and "money in / money out" colors used consistently across widgets. */
export const SPENDING_COLOR = LOSS_COLOR;
export const INCOME_COLOR = GAIN_COLOR;
