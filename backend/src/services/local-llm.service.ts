import type { AppDb } from "../db/client.js";
import { AppError } from "../utils/errors.js";
import { localToday } from "../utils/dates.js";
import { listAccounts } from "./account.service.js";
import { evaluate } from "./assistant-calc.js";
import { buildChart, CHART_KINDS } from "./assistant-charts.js";
import { fmtMoney, PERIOD_HELP, rangeOf, resolvePeriod } from "./assistant-periods.js";
import { proposeChange } from "./assistant-changes.js";
import {
  FILTER_SCHEMA,
  listMerchantsTool,
  rowForModel,
  showTransactionsTool,
} from "./assistant-select.js";
import {
  emptyContext,
  type AssistantChart,
  type AssistantProposal,
  type AssistantTable,
  type ResolvedPeriod,
  type ToolContext,
} from "./assistant-types.js";
import { overview, summarize } from "./analytics.service.js";
import {
  debtsTool,
  forecastTool,
  goalTool,
  recurringTool,
  safetyNetTool,
  whatIfTool,
} from "./assistant-planning.js";
import { budgetMonth } from "./budget.service.js";
import { listGoals } from "./goal.service.js";
import { chooseTools } from "./assistant-tool-choice.js";
import { readEventStream, StreamAssembler, visibleText } from "./local-llm-stream.js";
import { getSettings, isLoopbackHttpUrl } from "./settings.service.js";
import { listTransactions } from "./transaction.service.js";

export type FetchLike = typeof fetch;
export { resolvePeriod };
export type { AssistantChart, ResolvedPeriod, ToolContext };

export interface LocalModelDiscovery {
  reachable: boolean;
  models: string[];
  serverKind: "openai" | "ollama" | "unknown";
  error?: string;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatResult {
  reply: string;
  model: string;
  toolsUsed: string[];
  /** The date ranges the answer's lookups used, so the chat can show which period it covers. */
  periods: ResolvedPeriod[];
  /** Charts the answer asked for, drawn by the page; never sent to the model. */
  charts: AssistantChart[];
  /** Transaction tables the answer asked for, drawn by the page. */
  tables: AssistantTable[];
  /** A change the answer suggests; nothing is written until the user confirms it on the page. */
  proposal: AssistantProposal | null;
}

/** Progress while an answer is worked out, for a chat that shows it as it goes. */
export type ChatEvent = { type: "text"; text: string } | { type: "step"; text: string };

export interface ChatOptions {
  /** When given, the answer is streamed: the words so far and each lookup are reported here. */
  onEvent?: (event: ChatEvent) => void;
  /** Ask the server to keep the model loaded this long after the answer (LM Studio's `ttl`). */
  keepLoadedSeconds?: number;
  /** Stops the request, for a chat that was closed while waiting. */
  signal?: AbortSignal;
}

interface OpenAiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface OpenAiMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  name?: string;
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: OpenAiToolCall[];
    };
  }>;
  error?: { message?: string };
}

const MAX_TOOL_ROUNDS = 8;
/** Charts one answer may carry. */
const MAX_CHARTS = 3;
const DISCOVERY_TIMEOUT_MS = 4000;
const CHAT_TIMEOUT_MS = 120_000;
/**
 * How much of the conversation (in characters, about four to a token) goes to the model. Local
 * servers often run a context of a few thousand tokens and, when it overflows, cut from the start:
 * the instructions and the financial overview go first. Keeping the history short leaves room for
 * them and for tool results; older turns are dropped, never the question being asked.
 */
const MAX_HISTORY_CHARS = 12_000;

/**
 * Every request to the local server: a redirect is refused, so nothing it answers can send the
 * conversation (and the figures in it) anywhere but this computer.
 */
const LOCAL_ONLY: Pick<RequestInit, "redirect"> = { redirect: "error" };

/** The newest turns that fit in MAX_HISTORY_CHARS, always the last one, starting with a question. */
export function fitHistory(turns: ChatTurn[]): ChatTurn[] {
  const kept: ChatTurn[] = [];
  let chars = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    if (kept.length > 0 && chars + turn.content.length > MAX_HISTORY_CHARS) break;
    kept.unshift(turn);
    chars += turn.content.length;
  }
  // A conversation that opens with an answer reads oddly to most chat templates.
  while (kept.length > 1 && kept[0]!.role === "assistant") kept.shift();
  return kept;
}

function normalizeBaseUrl(rawUrl: string): string {
  if (!isLoopbackHttpUrl(rawUrl)) {
    throw new AppError(
      400,
      "invalid_local_llm_url",
      "Local AI must use a local http://127.0.0.1 or http://localhost address.",
    );
  }
  return rawUrl.replace(/\/+$/, "");
}

function currentMonth(): string {
  return localToday().slice(0, 7);
}

/** Discovers available models from a local OpenAI-compatible or Ollama server on loopback. */
export async function listLocalModels(
  rawUrl: string,
  fetchImpl: FetchLike = fetch,
): Promise<LocalModelDiscovery> {
  const baseUrl = normalizeBaseUrl(rawUrl);

  try {
    const res = await fetchImpl(`${baseUrl}/v1/models`, {
      ...LOCAL_ONLY,
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    if (res.ok) {
      const body = (await res.json()) as { data?: Array<{ id?: string }> };
      const models = (body.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
      if (models.length > 0) {
        return { reachable: true, models, serverKind: "openai" };
      }
    }
  } catch {
    // Fall through to Ollama's native /api/tags endpoint.
  }

  try {
    const res = await fetchImpl(`${baseUrl}/api/tags`, {
      ...LOCAL_ONLY,
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    if (res.ok) {
      const body = (await res.json()) as { models?: Array<{ name?: string }> };
      const models = (body.models ?? [])
        .map((m) => m.name)
        .filter((name): name is string => typeof name === "string" && name.length > 0);
      return { reachable: true, models, serverKind: "ollama" };
    }
    return {
      reachable: false,
      models: [],
      serverKind: "unknown",
      error: `Local server returned HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      reachable: false,
      models: [],
      serverKind: "unknown",
      error: err instanceof Error ? err.message : "Could not reach local model server.",
    };
  }
}

/** Compact read-only snapshot of balances and net worth for the system prompt. */
export function buildFinancialSnapshot(db: AppDb): string {
  const settings = getSettings(db);
  const net = overview(db);
  const visible = listAccounts(db).filter(
    (a) =>
      !a.hidden && (a.itemId === null || a.connectionEnvironment === settings.plaidEnvironment),
  );

  const accountLines = visible.slice(0, 30).map((a) => {
    const label = a.institutionName ? `${a.name} (${a.institutionName})` : a.name;
    return `- ${label} [${a.type}${a.subtype ? `/${a.subtype}` : ""}]: ${fmtMoney(a.currentBalanceMinor, a.currency)}`;
  });

  return [
    `Net worth: ${fmtMoney(net.netWorthMinor, net.currency)} (Assets: ${fmtMoney(net.assetsMinor, net.currency)}, Liabilities: ${fmtMoney(net.liabilitiesMinor, net.currency)})`,
    `Breakdown: Cash ${fmtMoney(net.cashMinor, net.currency)}, Investments ${fmtMoney(net.investmentsMinor, net.currency)}, Credit debt ${fmtMoney(net.creditDebtMinor, net.currency)}, Loans ${fmtMoney(net.loanDebtMinor, net.currency)}`,
    accountLines.length > 0 ? `Accounts:\n${accountLines.join("\n")}` : "Accounts: none",
  ].join("\n");
}

const TOOL_DEFINITIONS = [
  {
    type: "function" as const,
    function: {
      name: "get_accounts_and_net_worth",
      description: "Get current account balances, account types, and net worth breakdown.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_spending_summary",
      description:
        "Get spending and income totals for one period, grouped by category, merchant, month, or account. Prefer `period`; use from/to only for dates no period covers.",
      parameters: {
        type: "object",
        properties: {
          period: { type: "string", description: PERIOD_HELP },
          from: { type: "string", description: "Start date YYYY-MM-DD (only without period)" },
          to: { type: "string", description: "End date YYYY-MM-DD (only without period)" },
          groupBy: {
            type: "string",
            enum: ["category", "merchant", "month", "account"],
            description: "How to group results",
          },
        },
        required: ["groupBy"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "compare_spending",
      description:
        "Compare spending and income between two periods (for example this month against last month), with the differences already worked out. Use this for any 'more or less than' question instead of subtracting yourself.",
      parameters: {
        type: "object",
        properties: {
          current: { type: "string", description: `The later period. ${PERIOD_HELP}` },
          previous: { type: "string", description: `The earlier period. ${PERIOD_HELP}` },
          groupBy: {
            type: "string",
            enum: ["category", "merchant", "account"],
            description: "How to break the difference down (default category)",
          },
        },
        required: ["current", "previous"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "calculate",
      description:
        "Work out arithmetic exactly: numbers, + - * /, parentheses and % (20% is 0.2). Use it for any sum, difference, product or share not already worked out by another tool. No commas in numbers.",
      parameters: {
        type: "object",
        properties: {
          expression: { type: "string", description: "For example (2500 - 1800) * 12" },
        },
        required: ["expression"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "show_chart",
      description:
        "Show a chart under the answer, drawn by the app from the database. Use when the user asks to see, plot, chart or visualise something, or a breakdown over time would read better as a chart. Returns a short text version of what it shows.",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: [...CHART_KINDS], description: "Which chart" },
          period: {
            type: "string",
            description: `${PERIOD_HELP} Optional: charts have sensible defaults.`,
          },
        },
        required: ["kind"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search_transactions",
      description:
        "Search individual transactions by keyword or merchant, optionally in one period.",
      parameters: {
        type: "object",
        properties: {
          q: { type: "string", description: "Search text (merchant, description, or amount)" },
          period: { type: "string", description: PERIOD_HELP },
          from: { type: "string", description: "Start date YYYY-MM-DD (only without period)" },
          to: { type: "string", description: "End date YYYY-MM-DD (only without period)" },
          limit: { type: "number", description: "Max rows to return (1-30, default 15)" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_budgets",
      description: "Get monthly spending caps/budgets, spent amounts, and remaining amounts.",
      parameters: {
        type: "object",
        properties: {
          month: { type: "string", description: "Month YYYY-MM (defaults to current month)" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_goals",
      description: "Get savings goals, targets, saved amounts, and target dates.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_cash_forecast",
      description:
        "Forecast the cash balance over the coming days from known recurring bills, pay and planned items: start, lowest point, end, and the next dated events.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "number", description: "Days ahead, 7 to 90 (default 30)" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "preview_what_if",
      description:
        "Preview how hypothetical changes would move the cash forecast, compared with now. Nothing is saved. Amounts are in dollars.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "number", description: "Days ahead, 7 to 90 (default 60)" },
          changes: {
            type: "array",
            description: "The hypothetical changes.",
            items: {
              type: "object",
              properties: {
                type: {
                  type: "string",
                  enum: ["one_off", "recurring", "change_recurring", "goal_contribution"],
                },
                label: { type: "string", description: "Name for a one_off or recurring change" },
                amount: { type: "number", description: "Dollars, always positive" },
                direction: { type: "string", enum: ["in", "out"] },
                date: { type: "string", description: "one_off: date YYYY-MM-DD" },
                cadence: {
                  type: "string",
                  enum: ["weekly", "biweekly", "semimonthly", "monthly", "quarterly", "yearly"],
                },
                start: { type: "string", description: "recurring: first date (default today)" },
                end: { type: "string", description: "recurring: last date, optional" },
                key: { type: "string", description: "change_recurring: key from get_recurring" },
                from: {
                  type: "string",
                  description: "change_recurring: from date (default today)",
                },
                stop: { type: "boolean", description: "Stop the charge or goal contribution" },
                goal: { type: "string", description: "goal_contribution: goal name" },
                monthly: { type: "number", description: "goal_contribution: dollars a month" },
              },
              required: ["type"],
            },
          },
        },
        required: ["changes"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_recurring",
      description:
        "List recurring charges and subscriptions (with keys for preview_what_if), what they cost a year, recent price rises, and regular paychecks.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "propose_change",
      description:
        "Suggest a change to transactions: update fields, delete, or add. Nothing is written: the user sees a preview with Confirm and Cancel. Use it for every request to recategorize, rename, move, edit, delete or add transactions. If the user refines the request (for example adds a month, or drops a merchant), call it again starting from the earlier request shown as [The change you suggested: …], changing only what the user asked: keep its merchants, categories and other filters. To widen the dates, set from and to to cover the whole range; if the merchants were picked by kind (such as restaurants), call list_merchants for the added dates and add the ones of that kind.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["update", "delete", "add"] },
          filter: { ...FILTER_SCHEMA, description: "update and delete: which transactions" },
          set: {
            type: "object",
            description: "update: the new values (leave out what stays the same)",
            properties: {
              category: {
                type: "string",
                description: 'Category name; a new name creates it; "Uncategorized" clears it',
              },
              merchant: { type: "string", description: "Merchant name to show" },
              notes: { type: "string" },
              is_transfer: { type: "boolean", description: "Between the user's own accounts" },
              date: { type: "string", description: "YYYY-MM-DD (hand-entered only)" },
              amount: { type: "number", description: "Dollars, positive (hand-entered only)" },
              direction: {
                type: "string",
                enum: ["in", "out"],
                description: "(hand-entered only)",
              },
              account: {
                type: "string",
                description: "Account name to move to (hand-entered only)",
              },
            },
          },
          transactions: {
            type: "array",
            description: "add: the transactions to enter (at most 50)",
            items: {
              type: "object",
              properties: {
                date: { type: "string", description: "YYYY-MM-DD" },
                merchant: { type: "string" },
                amount: { type: "number", description: "Dollars, positive" },
                direction: { type: "string", enum: ["in", "out"] },
                account: { type: "string", description: "Account name" },
                category: { type: "string" },
                notes: { type: "string" },
              },
              required: ["date", "merchant", "amount", "direction", "account"],
            },
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_merchants",
      description:
        "List the merchants in a set of transactions with how many, the total and their categories. Use it to decide which merchants fit a description (such as restaurants) before showing or changing their transactions.",
      parameters: {
        type: "object",
        properties: { filter: FILTER_SCHEMA },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "show_transactions",
      description:
        "Show matching transactions to the user as a table under the answer. Use it whenever the user asks to see, show, list or bring up transactions.",
      parameters: {
        type: "object",
        properties: {
          filter: FILTER_SCHEMA,
          title: { type: "string", description: "A short title for the table" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_debts",
      description:
        "List cards and loans with balance, APR and minimum, and how long payoff takes and the interest paid with only minimums and with an extra monthly payment.",
      parameters: {
        type: "object",
        properties: {
          extra_per_month: { type: "number", description: "Extra dollars paid each month" },
          strategy: {
            type: "string",
            enum: ["avalanche", "snowball"],
            description:
              "avalanche: highest rate first (default); snowball: smallest balance first",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "get_safety_net",
      description:
        "How many months of usual spending the free cash (cash not held for goals) would cover.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "project_goal",
      description:
        "When a savings goal would be reached by saving a monthly amount, and at the amount set aside for it now.",
      parameters: {
        type: "object",
        properties: {
          goal: { type: "string", description: "Goal name" },
          monthly: { type: "number", description: "Dollars saved each month" },
        },
        required: ["goal", "monthly"],
        additionalProperties: false,
      },
    },
  },
];

/** What the chat shows while a lookup runs. */
const TOOL_STEPS: Record<string, string> = {
  get_accounts_and_net_worth: "Checking your accounts",
  get_spending_summary: "Adding up spending",
  compare_spending: "Comparing periods",
  calculate: "Doing the arithmetic",
  show_chart: "Drawing a chart",
  search_transactions: "Searching transactions",
  get_budgets: "Checking budgets",
  get_goals: "Checking goals",
  get_cash_forecast: "Forecasting your cash",
  preview_what_if: "Trying the what-if",
  get_recurring: "Checking recurring charges",
  propose_change: "Preparing the change",
  list_merchants: "Listing merchants",
  show_transactions: "Finding transactions",
  get_debts: "Checking debts",
  get_safety_net: "Checking your safety net",
  project_goal: "Projecting the goal",
};

type ToolDefinition = (typeof TOOL_DEFINITIONS)[number];

/** The definitions to send: those named, in their usual order, or all of them. */
export function toolDefinitionsFor(names: readonly string[] | null): ToolDefinition[] {
  return names ? TOOL_DEFINITIONS.filter((d) => names.includes(d.function.name)) : TOOL_DEFINITIONS;
}

/**
 * Executes one read-only financial tool call against the local database. The date ranges it looks
 * at, and any chart it draws, are added to `ctx`, for the chat to show.
 */
export function executeReadOnlyTool(
  db: AppDb,
  name: string,
  rawArgs: Record<string, unknown>,
  ctx: ToolContext = emptyContext(),
): string {
  const settings = getSettings(db);
  const currency = settings.currency;
  const env = settings.plaidEnvironment;
  const totalsFor = (
    range: ResolvedPeriod,
    groupBy: "category" | "merchant" | "month" | "account",
  ) =>
    summarize(db, {
      from: range.from,
      to: range.to,
      groupBy,
      includeTransfers: false,
      includePending: true,
      fill: false,
      environment: env,
    });

  switch (name) {
    case "get_accounts_and_net_worth":
      return buildFinancialSnapshot(db);

    case "get_spending_summary": {
      const range = rangeOf(rawArgs, resolvePeriod("this_month"))!;
      const { from, to } = range;
      const groupBy =
        rawArgs.groupBy === "merchant" ||
        rawArgs.groupBy === "month" ||
        rawArgs.groupBy === "account"
          ? rawArgs.groupBy
          : "category";
      const result = totalsFor(range, groupBy);
      ctx.periods.push(range);
      // The biggest movements first, money in or out, so an income question finds its rows too.
      const rows = [...result.rows]
        .sort((a, b) => b.spendingMinor + b.incomeMinor - (a.spendingMinor + a.incomeMinor))
        .slice(0, 25)
        .map((r) => ({
          label: r.label,
          spending: fmtMoney(r.spendingMinor, currency),
          income: fmtMoney(r.incomeMinor, currency),
          count: r.count,
        }));
      return JSON.stringify({
        from,
        to,
        period: range.label,
        groupBy,
        totals: {
          spending: fmtMoney(result.totals.spendingMinor, currency),
          income: fmtMoney(result.totals.incomeMinor, currency),
          net: fmtMoney(result.totals.netMinor, currency),
        },
        rows,
      });
    }

    case "compare_spending": {
      const current = resolvePeriod(rawArgs.current);
      const previous = resolvePeriod(rawArgs.previous);
      if (!current || !previous) {
        throw new Error(`Both current and previous must be periods. ${PERIOD_HELP}`);
      }
      const groupBy =
        rawArgs.groupBy === "merchant" || rawArgs.groupBy === "account"
          ? rawArgs.groupBy
          : "category";
      const now = totalsFor(current, groupBy);
      const then = totalsFor(previous, groupBy);
      ctx.periods.push(current, previous);

      const byLabel = new Map<string, { current: number; previous: number }>();
      for (const r of now.rows) byLabel.set(r.label, { current: r.spendingMinor, previous: 0 });
      for (const r of then.rows) {
        const row = byLabel.get(r.label) ?? { current: 0, previous: 0 };
        row.previous = r.spendingMinor;
        byLabel.set(r.label, row);
      }
      // The biggest changes first, up or down.
      const rows = [...byLabel]
        .map(([label, v]) => ({ label, ...v, change: v.current - v.previous }))
        .filter((r) => r.current !== 0 || r.previous !== 0)
        .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
        .slice(0, 20)
        .map((r) => ({
          label: r.label,
          current: fmtMoney(r.current, currency),
          previous: fmtMoney(r.previous, currency),
          change: fmtMoney(r.change, currency),
        }));

      const days = (p: ResolvedPeriod) =>
        Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86_400_000) + 1;
      // "Less than last month" halfway through the month usually just means "not over yet".
      const unfinished = current.label.endsWith("so far");
      return JSON.stringify({
        current: {
          period: current.label,
          from: current.from,
          to: current.to,
          days: days(current),
          spending: fmtMoney(now.totals.spendingMinor, currency),
          income: fmtMoney(now.totals.incomeMinor, currency),
        },
        previous: {
          period: previous.label,
          from: previous.from,
          to: previous.to,
          days: days(previous),
          spending: fmtMoney(then.totals.spendingMinor, currency),
          income: fmtMoney(then.totals.incomeMinor, currency),
        },
        spendingChange: fmtMoney(now.totals.spendingMinor - then.totals.spendingMinor, currency),
        incomeChange: fmtMoney(now.totals.incomeMinor - then.totals.incomeMinor, currency),
        ...(unfinished
          ? {
              note: `${current.label} is not over yet (${days(current)} days against ${days(previous)}), so its totals will still grow. Say so when comparing.`,
            }
          : {}),
        rows,
      });
    }

    case "calculate": {
      const expression = String(rawArgs.expression ?? "");
      const result = Math.round(evaluate(expression) * 100) / 100;
      return JSON.stringify({ expression, result });
    }

    case "show_chart": {
      const { chart, summary } = buildChart(db, String(rawArgs.kind ?? ""), rawArgs.period);
      if (ctx.charts.length >= MAX_CHARTS) {
        return JSON.stringify({
          note: `Chart limit reached: at most ${MAX_CHARTS} charts per answer. Not shown.`,
          summary,
        });
      }
      ctx.charts.push(chart);
      ctx.periods.push(chart.period);
      return summary;
    }

    case "search_transactions": {
      const limit =
        typeof rawArgs.limit === "number" && Number.isFinite(rawArgs.limit)
          ? Math.max(1, Math.min(30, Math.floor(rawArgs.limit)))
          : 15;
      const range = rangeOf(rawArgs, null);
      if (range) ctx.periods.push(range);
      const result = listTransactions(db, {
        environment: env,
        q: typeof rawArgs.q === "string" ? rawArgs.q : undefined,
        from: range?.from,
        to: range?.to,
        page: 1,
        pageSize: limit,
        sort: "date_desc",
      });
      return JSON.stringify({
        ...(range ? { from: range.from, to: range.to, period: range.label } : {}),
        totalMatching: result.total,
        showing: result.items.length,
        transactions: result.items.map((t) => ({
          date: t.date,
          merchant: t.merchant,
          name: t.name,
          amount: fmtMoney(t.amountMinor, t.currency),
          category: t.category?.name ?? "Uncategorized",
          account: t.accountName,
          pending: t.pending,
        })),
      });
    }

    case "get_budgets": {
      const month =
        typeof rawArgs.month === "string" && /^\d{4}-\d{2}$/.test(rawArgs.month)
          ? rawArgs.month
          : currentMonth();
      const data = budgetMonth(db, month, env);
      return JSON.stringify({
        month: data.month,
        totals: {
          budgeted: fmtMoney(data.totals.budgetedMinor, currency),
          spent: fmtMoney(data.totals.spentMinor, currency),
          remaining: fmtMoney(data.totals.remainingMinor, currency),
          unbudgetedSpending: fmtMoney(data.unbudgetedSpendingMinor, currency),
        },
        budgets: data.budgets.map((b) => ({
          category: b.categoryName,
          cap: fmtMoney(b.amountMinor, currency),
          spent: fmtMoney(b.spentMinor, currency),
          remaining: fmtMoney(b.remainingMinor, currency),
        })),
      });
    }

    case "get_goals": {
      const goals = listGoals(db);
      return JSON.stringify({
        goals: goals.map((g) => ({
          name: g.name,
          saved: fmtMoney(g.savedMinor, currency),
          target: fmtMoney(g.targetMinor, currency),
          targetDate: g.targetDate,
        })),
      });
    }

    case "get_cash_forecast":
      return forecastTool(db, rawArgs, ctx);

    case "preview_what_if":
      return whatIfTool(db, rawArgs, ctx);

    case "get_recurring":
      return recurringTool(db);

    case "propose_change": {
      const p = proposeChange(db, rawArgs);
      ctx.proposal = p;
      return JSON.stringify({
        status:
          p.rows.length === 0
            ? "Nothing can be changed as asked; explain why from the reasons. Nothing has changed."
            : "Nothing has changed yet: the page shows this change to the user, who will press Confirm or Cancel. Do not say it is done.",
        title: p.title,
        newCategory: p.newCategory,
        willChange: p.rows.length,
        alreadyAsAsked: p.unchanged,
        cannotChange: p.blocked.length,
        reasons: [...new Set(p.blocked.map((b) => b.reason))].slice(0, 5),
        firstRows: p.rows.slice(0, 10).map((r) => ({
          before: r.before && rowForModel(r.before),
          after: r.after && rowForModel(r.after),
          changes: r.changed,
        })),
      });
    }

    case "list_merchants":
      return listMerchantsTool(db, rawArgs, ctx);

    case "show_transactions":
      return showTransactionsTool(db, rawArgs, ctx);

    case "get_debts":
      return debtsTool(db, rawArgs);

    case "get_safety_net":
      return safetyNetTool(db);

    case "project_goal":
      return goalTool(db, rawArgs);

    default:
      return JSON.stringify({ error: `Unknown tool: ${name}` });
  }
}

async function callCompletions(
  baseUrl: string,
  model: string,
  messages: OpenAiMessage[],
  tools: ToolDefinition[] | null,
  fetchImpl: FetchLike,
  options: ChatOptions,
): Promise<{ ok: boolean; status: number; body: OpenAiChatResponse }> {
  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature: 0.2,
  };
  if (tools) {
    payload.tools = tools;
    payload.tool_choice = "auto";
  }
  if (options.keepLoadedSeconds) payload.ttl = options.keepLoadedSeconds;
  const streaming = options.onEvent !== undefined;
  if (streaming) payload.stream = true;

  const timeout = AbortSignal.timeout(CHAT_TIMEOUT_MS);
  const res = await fetchImpl(`${baseUrl}/v1/chat/completions`, {
    ...LOCAL_ONLY,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
  });

  const isEventStream = (res.headers.get("content-type") ?? "").includes("text/event-stream");
  if (streaming && res.ok && res.body && isEventStream) {
    const assembler = new StreamAssembler();
    let shown = "";
    await readEventStream(res.body, (data) => {
      if (!assembler.add(data)) return;
      const visible = visibleText(assembler.result().content);
      if (visible !== shown) {
        shown = visible;
        options.onEvent!({ type: "text", text: visible });
      }
    });
    if (assembler.error) {
      return { ok: false, status: 500, body: { error: { message: assembler.error } } };
    }
    const { content, toolCalls } = assembler.result();
    return {
      ok: true,
      status: res.status,
      body: {
        choices: [
          {
            message: {
              role: "assistant",
              content,
              ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            },
          },
        ],
      },
    };
  }

  // Not streamed (or a server that answered in one piece anyway).
  let body: OpenAiChatResponse = {};
  try {
    body = (await res.json()) as OpenAiChatResponse;
  } catch {
    // Non-JSON error body handled below.
  }
  return { ok: res.ok, status: res.status, body };
}

/** Sends a conversation to the configured local LLM with read-only financial tools. */
export async function chatWithLocalLlm(
  db: AppDb,
  turns: ChatTurn[],
  fetchImpl: FetchLike = fetch,
  options: ChatOptions = {},
): Promise<ChatResult> {
  const settings = getSettings(db);
  if (!settings.localLlmEnabled) {
    throw new AppError(403, "local_llm_disabled", "Local AI is turned off in Settings.");
  }
  const model = settings.localLlmModel.trim();
  if (!model) {
    throw new AppError(
      400,
      "local_llm_model_required",
      "Choose a local model in Settings > Local AI first.",
    );
  }
  const baseUrl = normalizeBaseUrl(settings.localLlmUrl);

  const systemParts = [
    `You are a private, local personal-finance assistant running on the user's own computer.`,
    `Today is ${localToday()}. Primary currency is ${settings.currency}.`,
    `Answer clearly and concisely using only verified figures from the context or read-only tools. Never invent numbers or transactions.`,
    `For dates, pass a period such as last_month or this_year (or a month as YYYY-MM) instead of working out dates yourself. To compare two periods, call compare_spending and quote its differences instead of subtracting. Say which period each figure covers.`,
    `When the user asks to see, plot, chart or visualise something, or a breakdown over time would read better as a chart, call show_chart. Never write chart data or text charts yourself. Use calculate for any arithmetic not already done by a tool. Format answers with markdown: short paragraphs, bold for key figures, tables for lists of figures.`,
    `When the user asks to see, show, list or bring up transactions, call show_transactions instead of listing them yourself. To pick merchants that fit a description (such as restaurants), call list_merchants first and pass the exact names you chose.`,
    `To change, move, delete or add transactions, call propose_change. It never writes anything: the user confirms or cancels on the page. Never say a change was made. Bank transactions can only have their category, merchant name, notes and transfer flag changed. After an earlier answer, [The change you suggested: …] is the exact request you made, and a note such as [The user confirmed: …] tells you what happened to it.`,
    `For 'can I afford', 'what if' and 'when will I' questions, use the forecast, what-if, debt, safety-net and goal tools, and say which assumptions a projection makes.`,
  ];
  if (settings.localLlmIncludeSummary) {
    systemParts.push(`Current financial overview:\n${buildFinancialSnapshot(db)}`);
  }

  const history = fitHistory(turns);
  const messages: OpenAiMessage[] = [
    { role: "system", content: systemParts.join("\n\n") },
    ...history.map((t) => ({ role: t.role, content: t.content })),
  ];

  // Only the tools this question could need; the same set every round, so the server can reuse
  // what it already read of the prompt.
  const tools = toolDefinitionsFor(chooseTools(history));
  const toolsUsed: string[] = [];
  const ctx: ToolContext = emptyContext();
  let useTools = true;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let response: { ok: boolean; status: number; body: OpenAiChatResponse };
    try {
      response = await callCompletions(
        baseUrl,
        model,
        messages,
        useTools ? tools : null,
        fetchImpl,
        options,
      );
    } catch (err) {
      throw new AppError(
        502,
        "local_llm_unreachable",
        `Could not reach the local model server at ${baseUrl}: ${
          err instanceof Error ? err.message : "connection failed"
        }`,
      );
    }

    // Some small local models reject `tools` with 400; retry once without tools.
    if (!response.ok && useTools && response.status === 400 && round === 0) {
      useTools = false;
      response = await callCompletions(baseUrl, model, messages, null, fetchImpl, options);
    }

    if (!response.ok) {
      const detail = response.body.error?.message ?? `HTTP ${response.status}`;
      throw new AppError(502, "local_llm_error", `Local model server error: ${detail}`);
    }

    const msg = response.body.choices?.[0]?.message;
    const toolCalls = msg?.tool_calls ?? [];

    if (toolCalls.length === 0) {
      return {
        reply: visibleText(msg?.content ?? "").trim() || "(No response from local model.)",
        model,
        toolsUsed: [...new Set(toolsUsed)],
        periods: distinctPeriods(ctx.periods),
        charts: ctx.charts,
        tables: ctx.tables,
        proposal: ctx.proposal,
      };
    }

    messages.push({
      role: "assistant",
      content: msg?.content ?? null,
      tool_calls: toolCalls,
    });

    for (const call of toolCalls) {
      const name = call.function?.name ?? "";
      let parsedArgs: Record<string, unknown> = {};
      try {
        const raw = JSON.parse(call.function?.arguments || "{}");
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          parsedArgs = raw as Record<string, unknown>;
        }
      } catch {
        parsedArgs = {};
      }
      toolsUsed.push(name);
      options.onEvent?.({ type: "step", text: TOOL_STEPS[name] ?? "Looking it up" });
      let result: string;
      try {
        result = executeReadOnlyTool(db, name, parsedArgs, ctx);
      } catch (err) {
        // A bad argument (often a date in words) goes back to the model to correct, rather than
        // ending the conversation with a server error.
        result = JSON.stringify({
          error: err instanceof Error ? err.message : "That lookup failed.",
          hint: "Dates are written YYYY-MM-DD and months YYYY-MM. Correct the arguments and try again.",
        });
      }
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        name,
        content: result,
      });
    }
  }

  return {
    reply:
      "I needed too many data lookups to finish that question. Try asking something more specific.",
    model,
    toolsUsed: [...new Set(toolsUsed)],
    periods: distinctPeriods(ctx.periods),
    charts: ctx.charts,
    tables: ctx.tables,
    proposal: ctx.proposal,
  };
}

/** Each range once, in the order first used. */
function distinctPeriods(periods: ResolvedPeriod[]): ResolvedPeriod[] {
  const seen = new Set<string>();
  return periods.filter((p) => {
    const key = `${p.from}|${p.to}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
