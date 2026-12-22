import { lazy, Suspense, type ComponentType } from "react";
import { Loading } from "../components/common/Loading";
import { DashboardPage } from "../pages/DashboardPage";

/**
 * A page loaded the first time it is opened, not when the app starts, so the app starts with
 * only the dashboard's code. While its code arrives (a moment, from the computer itself), the
 * page area shows the loading placeholder.
 */
function lazyPage(load: () => Promise<ComponentType>): ComponentType {
  const Lazy = lazy(async () => ({ default: await load() }));
  return function LazyPage() {
    return (
      <Suspense fallback={<Loading lines={6} />}>
        <Lazy />
      </Suspense>
    );
  };
}

const AccountsPage = lazyPage(() => import("../pages/AccountsPage").then((m) => m.AccountsPage));
const AnalyticsPage = lazyPage(() => import("../pages/AnalyticsPage").then((m) => m.AnalyticsPage));
const BudgetsPage = lazyPage(() => import("../pages/BudgetsPage").then((m) => m.BudgetsPage));
const CalendarPage = lazyPage(() => import("../pages/CalendarPage").then((m) => m.CalendarPage));
const CardStatementsPage = lazyPage(() =>
  import("../pages/CardStatementsPage").then((m) => m.CardStatementsPage),
);
const CashFlowPage = lazyPage(() => import("../pages/CashFlowPage").then((m) => m.CashFlowPage));
const PatternsPage = lazyPage(() => import("../pages/PatternsPage").then((m) => m.PatternsPage));
const YearPage = lazyPage(() => import("../pages/YearPage").then((m) => m.YearPage));
const CategoriesPage = lazyPage(() =>
  import("../pages/CategoriesPage").then((m) => m.CategoriesPage),
);
const DataPage = lazyPage(() => import("../pages/DataPage").then((m) => m.DataPage));
const InsightsPage = lazyPage(() => import("../pages/InsightsPage").then((m) => m.InsightsPage));
const InvestmentsPage = lazyPage(() =>
  import("../pages/InvestmentsPage").then((m) => m.InvestmentsPage),
);
const NetworkPage = lazyPage(() => import("../pages/NetworkPage").then((m) => m.NetworkPage));
const PlanningPage = lazyPage(() => import("../pages/PlanningPage").then((m) => m.PlanningPage));
const CardBillsPage = lazyPage(() => import("../pages/PlanningPage").then((m) => m.CardBillsPage));
const MonthPlanPage = lazyPage(() => import("../pages/MonthPlanPage").then((m) => m.MonthPlanPage));
const YearAheadPage = lazyPage(() => import("../pages/YearAheadPage").then((m) => m.YearAheadPage));
const OutlookPage = lazyPage(() => import("../pages/OutlookPage").then((m) => m.OutlookPage));
const WhatIfPage = lazyPage(() => import("../pages/WhatIfPage").then((m) => m.WhatIfPage));
const PlacesPage = lazyPage(() => import("../pages/PlacesPage").then((m) => m.PlacesPage));
const PaychecksPage = lazyPage(() => import("../pages/PlanningPage").then((m) => m.PaychecksPage));
const DebtPage = lazyPage(() => import("../pages/DebtPage").then((m) => m.DebtPage));
const GoalsPage = lazyPage(() => import("../pages/GoalsPage").then((m) => m.GoalsPage));
const ReportsPage = lazyPage(() => import("../pages/ReportsPage").then((m) => m.ReportsPage));
const ReviewPage = lazyPage(() => import("../pages/ReviewPage").then((m) => m.ReviewPage));
const SandboxPage = lazyPage(() => import("../pages/SandboxPage").then((m) => m.SandboxPage));
const SettingsPage = lazyPage(() => import("../pages/SettingsPage").then((m) => m.SettingsPage));
const SubscriptionsPage = lazyPage(() =>
  import("../pages/SubscriptionsPage").then((m) => m.SubscriptionsPage),
);
const TaxesPage = lazyPage(() => import("../pages/TaxesPage").then((m) => m.TaxesPage));
const AssistantPage = lazyPage(() => import("../pages/AssistantPage").then((m) => m.AssistantPage));
const TransactionsPage = lazyPage(() =>
  import("../pages/TransactionsPage").then((m) => m.TransactionsPage),
);

export interface AppRoute {
  path: string;
  label: string;
  Page: ComponentType;
  /**
   * In an area with many sections, the name of the group this one belongs to. Sections of one
   * group sit together in the tabs under that name, so the row reads as a few groups, not ten tabs.
   */
  group?: string;
}

/**
 * One of the main areas in the sidebar. An area with several sections shows them as tabs; the
 * first section lives at the area's own path, the others below it.
 */
export interface AppArea {
  path: string;
  label: string;
  sections: AppRoute[];
}

/** Single source of truth for navigation and routing: nine areas, each with its sections. */
export const areas: AppArea[] = [
  {
    path: "/",
    label: "Dashboard",
    sections: [{ path: "/", label: "Dashboard", Page: DashboardPage }],
  },
  {
    path: "/transactions",
    label: "Transactions",
    sections: [
      { path: "/transactions", label: "Activity", Page: TransactionsPage },
      { path: "/transactions/review", label: "Review", Page: ReviewPage },
      { path: "/transactions/categories", label: "Categories & rules", Page: CategoriesPage },
    ],
  },
  {
    path: "/calendar",
    label: "Calendar",
    sections: [{ path: "/calendar", label: "Calendar", Page: CalendarPage }],
  },
  {
    path: "/planning",
    label: "Planning",
    sections: [
      // What this month looks like and the limits set for it.
      { path: "/planning", label: "Cash forecast", Page: PlanningPage, group: "This month" },
      { path: "/planning/month", label: "Month plan", Page: MonthPlanPage, group: "This month" },
      { path: "/planning/budgets", label: "Spending caps", Page: BudgetsPage, group: "This month" },
      // Money that comes and goes on a schedule.
      { path: "/planning/paychecks", label: "Paychecks", Page: PaychecksPage, group: "Regular" },
      { path: "/planning/bills", label: "Card bills", Page: CardBillsPage, group: "Regular" },
      {
        path: "/planning/subscriptions",
        label: "Subscriptions",
        Page: SubscriptionsPage,
        group: "Regular",
      },
      // Further out: saving up, paying down, and the years ahead.
      { path: "/planning/goals", label: "Goals", Page: GoalsPage, group: "Long term" },
      { path: "/planning/debt", label: "Debt payoff", Page: DebtPage, group: "Long term" },
      { path: "/planning/year", label: "Year ahead", Page: YearAheadPage, group: "Long term" },
      { path: "/planning/outlook", label: "Long-range", Page: OutlookPage, group: "Long term" },
      { path: "/planning/what-if", label: "What if", Page: WhatIfPage, group: "Long term" },
    ],
  },
  {
    path: "/accounts",
    label: "Accounts",
    sections: [
      { path: "/accounts", label: "Accounts", Page: AccountsPage },
      { path: "/accounts/investments", label: "Investments", Page: InvestmentsPage },
    ],
  },
  {
    path: "/reports",
    label: "Reports",
    sections: [
      // A period summed up.
      { path: "/reports", label: "Monthly summary", Page: ReportsPage, group: "Summaries" },
      { path: "/reports/year", label: "Year in review", Page: YearPage, group: "Summaries" },
      {
        path: "/reports/statements",
        label: "Card statements",
        Page: CardStatementsPage,
        group: "Summaries",
      },
      // Where the spending goes, and when and where it happens.
      { path: "/reports/spending", label: "Spending", Page: InsightsPage, group: "Spending" },
      { path: "/reports/patterns", label: "Patterns", Page: PatternsPage, group: "Spending" },
      { path: "/reports/places", label: "Places & rhythm", Page: PlacesPage, group: "Spending" },
      // How money moves between income, accounts and what is owned.
      { path: "/reports/cash-flow", label: "Cash flow", Page: CashFlowPage, group: "Money" },
      { path: "/reports/net-worth", label: "Net worth", Page: AnalyticsPage, group: "Money" },
      { path: "/reports/network", label: "Network", Page: NetworkPage, group: "Money" },
    ],
  },
  {
    path: "/taxes",
    label: "Taxes",
    sections: [{ path: "/taxes", label: "Taxes", Page: TaxesPage }],
  },
  {
    // Shown only while Local AI is on (the sidebar leaves it out otherwise).
    path: "/assistant",
    label: "Assistant",
    sections: [{ path: "/assistant", label: "Assistant", Page: AssistantPage }],
  },
  {
    path: "/sandbox",
    // "What-if" means a change tried on the Cash forecast; this page is a pay and tax calculator.
    label: "Calculator",
    sections: [{ path: "/sandbox", label: "Pay & tax calculator", Page: SandboxPage }],
  },
  {
    path: "/settings",
    label: "Settings",
    sections: [
      { path: "/settings", label: "General", Page: SettingsPage },
      { path: "/settings/data", label: "Data & backups", Page: DataPage },
    ],
  },
];

/** Every page, for routing and search. */
export const routes: AppRoute[] = areas.flatMap((a) => a.sections);

/**
 * Pages that moved into an area, at their old address. Old links, widgets and saved orders keep
 * working: the old address opens the new one (with the same filters).
 */
export const LEGACY_PATHS: Record<string, string> = {
  "/review": "/transactions/review",
  "/categories": "/transactions/categories",
  "/subscriptions": "/planning/subscriptions",
  "/budgets": "/planning/budgets",
  "/goals": "/planning/goals",
  "/investments": "/accounts/investments",
  "/insights": "/reports/spending",
  "/reports/insights": "/reports/spending",
  "/analytics": "/reports/net-worth",
  "/network": "/reports/network",
  "/data": "/settings/data",
};

/**
 * The area a page belongs to (the area of `/reports/network` is `/reports`), or null for an
 * address the app no longer has. Pure.
 */
export function areaOf(path: string): string | null {
  const moved = LEGACY_PATHS[path] ?? path;
  if (moved === "/") return "/";
  const area = areas.find(
    (a) => a.path !== "/" && (moved === a.path || moved.startsWith(`${a.path}/`)),
  );
  return area ? area.path : null;
}

/**
 * A saved sidebar order from before the areas: each page becomes its area, in the order the user
 * first placed one of its pages; repeats drop out. Pure.
 */
export function migrateNavOrder(order: string[]): string[] {
  const out: string[] = [];
  for (const path of order) {
    const area = areaOf(path);
    if (area !== null && !out.includes(area)) out.push(area);
  }
  return out;
}
