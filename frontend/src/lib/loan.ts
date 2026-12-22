/**
 * A loan's fixed monthly payment: what covers each month's interest and pays it off over the term,
 * rounded up to the cent. The same sum as the backend's (backend/src/services/loan-math.ts), here
 * so a form can show the payment while it is typed. Pure.
 */
export function loanPayment(amountMinor: number, aprBps: number, termMonths: number): number {
  if (amountMinor <= 0 || termMonths <= 0) return 0;
  const r = aprBps / 10_000 / 12;
  if (r === 0) return Math.ceil(amountMinor / termMonths);
  return Math.ceil((amountMinor * r) / (1 - (1 + r) ** -termMonths));
}

/** A rate typed as a percent ("6.5", "6.5%") in basis points, or null when it isn't one from 0 to 100. Pure. */
export function parseRateToBps(text: string): number | null {
  const cleaned = text.replace(/[%\s]/g, "");
  if (cleaned === "" || !/^\d*\.?\d*$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 100);
}

/** A term in years and months as a short phrase: "5 years", "2 years 6 months", "18 months". Pure. */
export function termText(months: number): string {
  const y = Math.floor(months / 12);
  const m = months % 12;
  const part = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (y === 0) return part(m, "month");
  if (m === 0) return part(y, "year");
  return `${part(y, "year")} ${part(m, "month")}`;
}
