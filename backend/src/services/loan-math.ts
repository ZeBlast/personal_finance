import { addMonths, lastOfMonth } from "../utils/dates.js";

/**
 * The arithmetic of an ordinary loan: a fixed payment each month that covers that month's interest
 * and pays down the rest, so it is paid off after the term. All of it is pure.
 */

export interface LoanTerms {
  /** What is borrowed, in minor units (cents). Above zero. */
  amountMinor: number;
  /** Yearly interest rate in basis points (6.5% is 650). 0 is an interest-free loan. */
  aprBps: number;
  /** How many monthly payments. */
  termMonths: number;
  /** The day of the first payment; the rest fall on the same day of each later month. */
  firstPaymentDate: string;
}

export interface LoanPayment {
  date: string;
  paymentMinor: number;
  interestMinor: number;
  /** What is still owed after this payment. */
  owedAfterMinor: number;
}

/** The fixed monthly payment, rounded up to the cent so the term is never overrun. */
export function loanPayment(amountMinor: number, aprBps: number, termMonths: number): number {
  if (amountMinor <= 0 || termMonths <= 0) return 0;
  const r = aprBps / 10_000 / 12;
  if (r === 0) return Math.ceil(amountMinor / termMonths);
  return Math.ceil((amountMinor * r) / (1 - (1 + r) ** -termMonths));
}

/** The day `months` months after `date`, on the same day of the month, or that month's last day. */
export function sameDayMonthsLater(date: string, months: number): string {
  const month = addMonths(date.slice(0, 7), months);
  const last = lastOfMonth(month);
  const day = Math.min(Number(date.slice(8, 10)), Number(last.slice(8, 10)));
  return `${month}-${String(day).padStart(2, "0")}`;
}

/** The day the money is borrowed: a month before the first payment. */
export function loanStartDate(firstPaymentDate: string): string {
  return sameDayMonthsLater(firstPaymentDate, -1);
}

/**
 * Every payment of the loan: each month's interest on what is owed, the fixed payment, and the
 * last one only what is left (so the loan ends at exactly zero).
 */
export function loanSchedule(t: LoanTerms): LoanPayment[] {
  const payment = loanPayment(t.amountMinor, t.aprBps, t.termMonths);
  const r = t.aprBps / 10_000 / 12;
  const out: LoanPayment[] = [];
  let owed = t.amountMinor;
  for (let k = 0; k < t.termMonths && owed > 0; k += 1) {
    const interest = Math.round(owed * r);
    const last = k === t.termMonths - 1 || owed + interest <= payment;
    const paid = last ? owed + interest : payment;
    owed = owed + interest - paid;
    out.push({
      date: sameDayMonthsLater(t.firstPaymentDate, k),
      paymentMinor: paid,
      interestMinor: interest,
      owedAfterMinor: owed,
    });
  }
  return out;
}

/** What is owed at the end of a day: the full amount from the day it is borrowed until payments start. */
export function owedOn(t: LoanTerms, schedule: LoanPayment[], day: string): number {
  if (day < loanStartDate(t.firstPaymentDate)) return 0;
  let owed = t.amountMinor;
  for (const p of schedule) {
    if (p.date > day) break;
    owed = p.owedAfterMinor;
  }
  return owed;
}

/** The total interest over the life of the loan. */
export function totalInterest(schedule: LoanPayment[]): number {
  return schedule.reduce((n, p) => n + p.interestMinor, 0);
}
