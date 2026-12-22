import type { CapStatus } from "./analytics";

import type { Transaction } from "./api";

/** Shapes returned by backend/src/routes/planning.routes.ts. */

export interface ForecastEvent {
  label: string;
  amountMinor: number;
  source:
    | "expected"
    | "recurring"
    | "card_bill"
    | "pending"
    | "debt_plan"
    | "interest"
    | "goal"
    | "cap_holdback"
    | "instalment"
    | "scenario";
  /** A charge paid with a card bill: the card's name, and the day it is charged to the card. */
  card?: string;
  chargedOn?: string;
  /** Due on this day (today or before) and still owed, so it is counted on the first day ahead. */
  dueOn?: string;
  /** A card bill paid by the card's plan rather than in full: which plan. */
  paymentPlan?: "minimum" | "fixed";
}

/** How a credit card is paid each month: the cash forecast and the debt payoff plan both follow it. */
export interface PaymentPlan {
  kind: "full" | "minimum" | "fixed";
  /** For `fixed`: the amount paid each month. */
  fixedMinor: number | null;
}

export interface ForecastDay {
  date: string;
  balanceMinor: number;
  changeMinor: number;
  events: ForecastEvent[];
}

export interface Forecast {
  currency: string;
  today: string;
  startBalanceMinor: number;
  accountsCounted: number;
  days: ForecastDay[];
  lowest: { date: string; balanceMinor: number };
  endBalanceMinor: number;
  capHoldBack: {
    included: boolean;
    totalMinor: number;
    caps: Array<{ categoryName: string; heldMinor: number; alreadyForecastMinor: number }>;
  };
}

export type BillStatus = "paid" | "partial" | "due" | "overdue" | "nothing_due";

export interface CardBill {
  accountId: number;
  name: string;
  institutionName: string | null;
  color: string | null;
  currency: string;
  currentBalanceMinor: number | null;
  settings: {
    closingDay: number;
    dueDay: number;
    minimumMinor: number | null;
    autopay: boolean;
  } | null;
  /** How the card is paid each month, and the monthly minimum that uses (entered or estimated). */
  paymentPlan: PaymentPlan;
  minimumMinor: number;
  minimumEstimated: boolean;
  /** For a card whose bill is not counted yet: the days already set for its statements. */
  statementDays: { closingDay: number; dueDay: number | null } | null;
  statement: {
    closedOn: string;
    dueOn: string;
    balanceMinor: number;
    paidMinor: number;
    remainingMinor: number;
    minimumMinor: number | null;
    status: BillStatus;
    daysUntilDue: number;
  } | null;
  next: { closesOn: string; dueOn: string; balanceSoFarMinor: number } | null;
}

export type SubscriptionStatus = "keep" | "cancel" | "cancelled";

export interface Subscription {
  key: string;
  merchant: string;
  cadence: string;
  typicalAmountMinor: number;
  lastAmountMinor: number;
  amountVaries: boolean;
  occurrences: number;
  firstDate: string;
  lastDate: string;
  nextExpected: string;
  status: "active" | "lapsed";
  perMonthMinor: number;
  yearlyMinor: number;
  accountNames: string[];
  priceChange: { fromMinor: number; toMinor: number; date: string } | null;
  review: { status: SubscriptionStatus; note: string | null } | null;
  chargedAfterCancel: boolean;
}

/** Something about a recurring charge worth a look. */
export interface RecurringChange {
  key: string;
  merchant: string;
  kind: "price_up" | "price_down" | "new" | "charged_after_cancel";
  date: string;
  fromMinor: number | null;
  toMinor: number;
  yearlyDeltaMinor: number;
}

/** Regular pay found in the income. */
export interface Paycheck {
  key: string;
  source: string;
  cadence: "weekly" | "biweekly" | "semimonthly" | "monthly";
  typicalMinor: number;
  lastDate: string;
  lastAmountMinor: number;
  nextExpected: string;
  occurrences: number;
  accountName: string;
  receivedThisYearMinor: number;
  paydaysLeft: number;
  projectedYearMinor: number;
  active: boolean;
}

export interface SubscriptionReview {
  currency: string;
  subscriptions: Subscription[];
  changes: RecurringChange[];
  totals: { monthlyMinor: number; yearlyMinor: number; toCancelYearlyMinor: number };
}

export interface MonthReport {
  month: string;
  currency: string;
  incomeMinor: number;
  spendingMinor: number;
  savedMinor: number;
  savingsRatePercent: number | null;
  previous: { incomeMinor: number; spendingMinor: number; savedMinor: number };
  categories: Array<{
    label: string;
    color: string | null;
    spendingMinor: number;
    previousMinor: number;
    changeMinor: number;
  }>;
  largest: Array<{
    id: number;
    date: string;
    merchant: string;
    amountMinor: number;
    accountName: string;
  }>;
  budgets: {
    count: number;
    overspent: number;
    budgetedMinor: number;
    spentMinor: number;
    /** Each cap that month, the fullest first. */
    items: Array<{
      categoryId: number;
      label: string;
      color: string | null;
      capMinor: number;
      spentMinor: number;
      remainingMinor: number;
      percentUsed: number;
      status: CapStatus;
      history: Array<{ month: string; spentMinor: number; capMinor: number | null }>;
    }>;
  };
  debtPaidMinor: number;
  cashbackMinor: number;
  netWorth: { startMinor: number | null; endMinor: number | null; changeMinor: number | null };
  transactionCount: number;
}

export type RefundConfidence = "high" | "medium" | "low";

export interface RefundSuggestion {
  transaction: Transaction;
  confidence: RefundConfidence;
  /** The refund is less than what is left of the charge. */
  partial: boolean;
  generic: boolean;
  namesAgree: boolean;
  /** The refund is exactly the charge, or exactly what is left of it. */
  exactAmount: boolean;
  /** Days from the charge to the refund. */
  daysBefore: number;
  /** For a suggested charge: what is left of it to give back. */
  leftMinor: number | null;
}

/** A recent bank credit and the purchase it most likely gives back. */
export interface RefundReviewItem {
  credit: Transaction;
  suggestion: RefundSuggestion;
  needsCheck: boolean;
}

export interface Attachment {
  id: number;
  transactionId: number;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
}

export type ReviewReason =
  | "uncategorized"
  | "new_merchant"
  | "unusual_amount"
  | "large"
  | "duplicate";

export interface ReviewQueue {
  items: Array<{ transaction: Transaction; reasons: ReviewReason[] }>;
  counts: Record<ReviewReason, number>;
  windowDays: number;
}

export interface DuplicatePair {
  key: string;
  transactions: [Transaction, Transaction];
}

export type SubscriptionBilling = "recurring" | "installments" | "prepaid";
export type SubscriptionFrequency = "weekly" | "monthly" | "yearly";

/** A subscription the user keeps track of (see the backend's tracked-subscriptions service). */
export interface TrackedSubscription {
  id: number;
  name: string;
  /** What each charge costs, in cents. */
  amountMinor: number;
  billing: SubscriptionBilling;
  frequency: SubscriptionFrequency | null;
  repeatEvery: number;
  startDate: string;
  termMonths: number | null;
  accountId: number | null;
  accountName: string | null;
  categoryId: number | null;
  categoryName: string | null;
  email: string | null;
  username: string | null;
  website: string | null;
  notes: string | null;
  status: "active" | "cancelled";
  cancelledOn: string | null;
  recurringKey: string | null;
  /** When a free trial ends. */
  trialEndsOn: string | null;
  /** What its payments' merchant contains; null uses the found series or the name. */
  paymentMatch: string | null;
  onCalendar: boolean;
  nextCharge: string | null;
  endDate: string | null;
  chargesLeft: number | null;
  monthlyMinor: number;
  ended: boolean;
}

export interface TrackedSubscriptionList {
  subscriptions: TrackedSubscription[];
  totals: { monthlyMinor: number; yearlyMinor: number; active: number };
}

/** A tracked subscription's payments over time, newest first. */
export interface PaymentHistory {
  subscriptionId: number;
  /** What the merchant was matched against, and where that came from. */
  match: string;
  matchSource: "set" | "found" | "name";
  payments: Array<{
    id: number;
    date: string;
    merchant: string;
    accountName: string;
    amountMinor: number;
    /** The user said this one is not a payment of the subscription. */
    excluded: boolean;
    /** The amount differs from the payment before. */
    changeMinor: number | null;
  }>;
  totalMinor: number;
}

/** Something coming up: a trial ending, a yearly renewal, a plan ending, or a price rise. */
export interface RenewalItem {
  key: string;
  kind: "trial" | "renewal" | "ending" | "price" | "yearly_charge";
  title: string;
  detail: string;
  date: string;
  amountMinor: number | null;
  changeMinor?: number;
  subscriptionId: number | null;
}

/** Cadences the backend's scenario adjustments accept. */
export type ScenarioCadence =
  | "weekly"
  | "biweekly"
  | "semimonthly"
  | "monthly"
  | "quarterly"
  | "yearly";

/** One change a what-if scenario lays over the forecast (see backend/src/services/scenario.service.ts). */
export type ScenarioAdjustment =
  | { kind: "one_off"; label: string; date: string; amountMinor: number }
  | {
      kind: "recurring";
      label: string;
      amountMinor: number;
      cadence: ScenarioCadence;
      startDate: string;
      endDate: string | null;
    }
  | {
      kind: "change_series";
      target: { seriesKey: string } | { plannedId: number };
      fromDate: string;
      amountMinor: number | null;
    }
  | { kind: "goal"; goalId: number; forecast: { monthlyMinor: number; day: number } | null }
  | {
      kind: "loan";
      label: string;
      /** What is borrowed. */
      amountMinor: number;
      /** Yearly rate in basis points (6.5% is 650). */
      aprBps: number;
      termMonths: number;
      firstPaymentDate: string;
      /** The money borrowed comes into the bank accounts (a personal loan), not to a seller. */
      intoCash: boolean;
    };

export interface Scenario {
  id: number;
  name: string;
  adjustments: ScenarioAdjustment[];
  /** Saved changes that could not be read and were left out. */
  skipped: number;
  createdAt: string;
  updatedAt: string;
}

export interface ScenarioComparison {
  scenario: Scenario;
  base: Forecast;
  alt: Forecast;
  /** Scenario minus now. */
  lowestChangeMinor: number;
  endChangeMinor: number;
  /** Indexes of changes that matched nothing in this forecast window. */
  unmatched: number[];
}

/** What a saved scenario changes month by month (see backend/src/services/what-if.service.ts). */
export interface ScenarioEffects {
  scenario: { id: number; name: string };
  currency: string;
  today: string;
  months: Array<{
    month: string;
    /** How much more comes in (less when below zero). */
    incomeMinor: number;
    /** How much more goes out (less when below zero). */
    spendingMinor: number;
    /** What the scenario's new loans have owing at the month's end. */
    loanOwedMinor: number;
    items: Array<{ date: string; label: string; amountMinor: number }>;
  }>;
  loans: Array<{
    label: string;
    amountMinor: number;
    aprBps: number;
    termMonths: number;
    paymentMinor: number;
    firstPaymentDate: string;
    lastPaymentDate: string;
    totalInterestMinor: number;
    intoCash: boolean;
  }>;
  /** Changes these longer views leave out: a goal's contribution, or a payment that isn't found. */
  notCounted: Array<{ index: number; reason: "goal" | "unmatched" }>;
}
