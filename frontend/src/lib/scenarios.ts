import type { ScenarioAdjustment, ScenarioComparison } from "../types/planning";
import { CADENCE_LABEL } from "./insights";
import { loanPayment, termText } from "./loan";
import { formatMinor } from "./money";
import { formatDay } from "./time";

/** A change in money with its sign shown ("+$50.00", "−$50.00"); zero stays plain. Pure. */
export function signedMoney(minor: number, currency: string): string {
  if (minor === 0) return formatMinor(0, currency);
  return `${minor < 0 ? "−" : "+"}${formatMinor(Math.abs(minor), currency)}`;
}

/**
 * The detected payments the forecast actually carries, so a change to one can show up: those with
 * no expected transaction of the same merchant (that one is counted instead), paid from a bank
 * account or a card whose bill dates are set. Pure.
 */
export function forecastedSeries<S extends { merchant: string; accountNames: string[] }>(
  series: S[],
  plannedMerchants: string[],
  accounts: Array<{ name: string; type: string }>,
  bills: Array<{ name: string; statement: unknown }>,
): S[] {
  const norm = (s: string) => s.trim().toLowerCase();
  const planned = new Set(plannedMerchants.map(norm));
  const banks = new Set(accounts.filter((a) => a.type === "depository").map((a) => a.name));
  const billed = new Set(bills.filter((b) => b.statement !== null).map((b) => b.name));
  return series.filter(
    (s) =>
      !planned.has(norm(s.merchant)) &&
      s.accountNames.some((name) => banks.has(name) || billed.has(name)),
  );
}

/** What a scenario change does, in one plain line. Pure. */
export function describeAdjustment(
  a: ScenarioAdjustment,
  currency: string,
  names: {
    series: Map<string, string>;
    planned: Map<number, string>;
    goals: Map<number, string>;
  },
): string {
  switch (a.kind) {
    case "one_off":
      return `${a.label}: ${signedMoney(a.amountMinor, currency)} on ${formatDay(a.date)}`;
    case "recurring": {
      const until = a.endDate ? `, until ${formatDay(a.endDate)}` : "";
      return `${a.label}: ${signedMoney(a.amountMinor, currency)} ${CADENCE_LABEL[a.cadence].toLowerCase()} from ${formatDay(a.startDate)}${until}`;
    }
    case "change_series": {
      const name =
        ("seriesKey" in a.target
          ? names.series.get(a.target.seriesKey)
          : names.planned.get(a.target.plannedId)) ?? "a regular payment";
      return a.amountMinor === null
        ? `Stop ${name} from ${formatDay(a.fromDate)}`
        : `Change ${name} to ${formatMinor(a.amountMinor, currency)} from ${formatDay(a.fromDate)}`;
    }
    case "goal": {
      const name = names.goals.get(a.goalId) ?? "a goal";
      return a.forecast === null
        ? `${name}: stop counting its monthly contribution`
        : `${name}: set aside ${formatMinor(a.forecast.monthlyMinor, currency)} a month, on day ${a.forecast.day}`;
    }
    case "loan": {
      const payment = loanPayment(a.amountMinor, a.aprBps, a.termMonths);
      const where = a.intoCash ? ", paid into your bank" : "";
      return `${a.label}: borrow ${formatMinor(a.amountMinor, currency)} at ${a.aprBps / 100}% over ${termText(a.termMonths)}${where}, ${formatMinor(payment, currency)} a month from ${formatDay(a.firstPaymentDate)}`;
    }
  }
}

/** The most what-ifs a draft holds before it must be saved or trimmed. */
export const MAX_WHAT_IFS = 20;

/** The backend takes at most this many changes in one preview (or saved scenario). */
const MAX_CHANGES = 50;

/** How many what-ifs fit on top of a scenario's own changes. Pure. */
export function draftLimit(scenarioChanges: number): number {
  return Math.max(0, Math.min(MAX_WHAT_IFS, MAX_CHANGES - scenarioChanges));
}

/** What the dashed line is called when it includes unsaved what-ifs. Pure. */
export function draftName(scenarioName: string | null, count: number): string {
  if (scenarioName === null) return "your what-ifs";
  return `${scenarioName} + ${count} what-if${count === 1 ? "" : "s"}`;
}

/** How far a scenario's figure is from the plan's: "$10.00 lower", "$10.00 higher" or "the same". Pure. */
export function differenceText(minor: number, currency: string): string {
  if (minor === 0) return "the same";
  return `${formatMinor(Math.abs(minor), currency)} ${minor < 0 ? "lower" : "higher"}`;
}

/**
 * What sits under a tile: "$10.00 lower with the scenario". Given the comparison's own figure, it
 * leads with that, so nobody has to subtract: "−$593.65 with your what-ifs ($406.65 lower)". Pure.
 */
export function tileChangeText(
  minor: number,
  currency: string,
  what = "the scenario",
  altMinor?: number,
): string {
  if (minor === 0) return `Same with ${what}`;
  if (altMinor === undefined) return `${differenceText(minor, currency)} with ${what}`;
  return `${formatMinor(altMinor, currency)} with ${what} (${differenceText(minor, currency)})`;
}

/** The Compare with option that stands for unsaved what-ifs: "Your what-ifs (not saved)". Pure. */
export function draftOptionLabel(scenarioName: string | null, count: number): string {
  const name = draftName(scenarioName, count);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} (not saved)`;
}

/** How a scenario moves the lowest and last days against the plan. Pure. */
export function comparisonSentence(
  c: ScenarioComparison,
  currency: string,
  /** True for a saved scenario's name (quoted); false for unsaved what-ifs. */
  quoted = true,
): string {
  const { lowestChangeMinor: low, endChangeMinor: end } = c;
  const name = quoted ? `“${c.scenario.name}”` : c.scenario.name;
  if (low === 0 && end === 0) {
    return `With ${name}: the lowest and the end balance are the same as your plan.`;
  }
  const figures = `lowest ${differenceText(low, currency)}, end ${differenceText(end, currency)}`;
  return `With ${name}: ${figures}${low !== 0 && end !== 0 ? " than" : " compared with"} your plan.`;
}

/** The day of a loan's last payment: the first payment day, term − 1 months on (an estimate a day either way at a month's end). Pure. */
function loanLastPayment(a: Extract<ScenarioAdjustment, { kind: "loan" }>): string {
  const [y, m] = a.firstPaymentDate.split("-").map(Number) as [number, number];
  const total = y * 12 + (m - 1) + a.termMonths - 1;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}-${a.firstPaymentDate.slice(8)}`;
}

/** The note for a change that did nothing in the forecast: ended before today, or matched nothing. Pure. */
export function unmatchedNote(a: ScenarioAdjustment, today: string, days: number): string {
  const before =
    (a.kind === "one_off" && a.date <= today) ||
    (a.kind === "recurring" && a.endDate !== null && a.endDate <= today) ||
    (a.kind === "loan" && a.firstPaymentDate <= today && loanLastPayment(a) <= today);
  return before
    ? "This change is before today, so it doesn't affect the forecast."
    : `This change doesn't match anything in the next ${days} days.`;
}
