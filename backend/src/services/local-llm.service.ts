import type { AppDb } from "../db/client.js";
import { AppError } from "../utils/errors.js";
import { localToday } from "../utils/dates.js";
import { listAccounts } from "./account.service.js";
import { overview, summarize } from "./analytics.service.js";
import { budgetMonth } from "./budget.service.js";
import { listGoals } from "./goal.service.js";
import { getSettings, isLoopbackHttpUrl } from "./settings.service.js";
import { listTransactions } from "./transaction.service.js";

export type FetchLike = typeof fetch;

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

const MAX_TOOL_ROUNDS = 5;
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

function fmtMoney(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined) return "unknown";
  return `${(minor / 100).toFixed(2)} ${currency}`;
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
        "Get spending and income totals for a date range, grouped by category, merchant, month, or account.",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "Start date YYYY-MM-DD" },
          to: { type: "string", description: "End date YYYY-MM-DD" },
          groupBy: {
            type: "string",
            enum: ["category", "merchant", "month", "account"],
            description: "How to group results",
          },
        },
        required: ["from", "to", "groupBy"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search_transactions",
      description: "Search individual transactions by keyword, merchant, or date range.",
      parameters: {
        type: "object",
        properties: {
          q: { type: "string", description: "Search text (merchant, description, or amount)" },
          from: { type: "string", description: "Start date YYYY-MM-DD" },
          to: { type: "string", description: "End date YYYY-MM-DD" },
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
];

/** Executes one read-only financial tool call against the local database. */
export function executeReadOnlyTool(
  db: AppDb,
  name: string,
  rawArgs: Record<string, unknown>,
): string {
  const settings = getSettings(db);
  const currency = settings.currency;
  const env = settings.plaidEnvironment;

  switch (name) {
    case "get_accounts_and_net_worth":
      return buildFinancialSnapshot(db);

    case "get_spending_summary": {
      const today = localToday();
      const from = typeof rawArgs.from === "string" ? rawArgs.from : `${today.slice(0, 7)}-01`;
      const to = typeof rawArgs.to === "string" ? rawArgs.to : today;
      const groupBy =
        rawArgs.groupBy === "merchant" ||
        rawArgs.groupBy === "month" ||
        rawArgs.groupBy === "account"
          ? rawArgs.groupBy
          : "category";
      const result = summarize(db, {
        from,
        to,
        groupBy,
        includeTransfers: false,
        includePending: true,
        fill: false,
        environment: env,
      });
      const rows = [...result.rows]
        .sort((a, b) => b.spendingMinor - a.spendingMinor)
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
        groupBy,
        totals: {
          spending: fmtMoney(result.totals.spendingMinor, currency),
          income: fmtMoney(result.totals.incomeMinor, currency),
          net: fmtMoney(result.totals.netMinor, currency),
        },
        rows,
      });
    }

    case "search_transactions": {
      const limit =
        typeof rawArgs.limit === "number" && Number.isFinite(rawArgs.limit)
          ? Math.max(1, Math.min(30, Math.floor(rawArgs.limit)))
          : 15;
      const result = listTransactions(db, {
        environment: env,
        q: typeof rawArgs.q === "string" ? rawArgs.q : undefined,
        from: typeof rawArgs.from === "string" ? rawArgs.from : undefined,
        to: typeof rawArgs.to === "string" ? rawArgs.to : undefined,
        page: 1,
        pageSize: limit,
        sort: "date_desc",
      });
      return JSON.stringify({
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

    default:
      return JSON.stringify({ error: `Unknown tool: ${name}` });
  }
}

async function callCompletions(
  baseUrl: string,
  model: string,
  messages: OpenAiMessage[],
  withTools: boolean,
  fetchImpl: FetchLike,
): Promise<{ ok: boolean; status: number; body: OpenAiChatResponse }> {
  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature: 0.2,
  };
  if (withTools) {
    payload.tools = TOOL_DEFINITIONS;
    payload.tool_choice = "auto";
  }

  const res = await fetchImpl(`${baseUrl}/v1/chat/completions`, {
    ...LOCAL_ONLY,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
  });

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
  ];
  if (settings.localLlmIncludeSummary) {
    systemParts.push(`Current financial overview:\n${buildFinancialSnapshot(db)}`);
  }

  const messages: OpenAiMessage[] = [
    { role: "system", content: systemParts.join("\n\n") },
    ...fitHistory(turns).map((t) => ({ role: t.role, content: t.content })),
  ];

  const toolsUsed: string[] = [];
  let useTools = true;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let response: { ok: boolean; status: number; body: OpenAiChatResponse };
    try {
      response = await callCompletions(baseUrl, model, messages, useTools, fetchImpl);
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
      response = await callCompletions(baseUrl, model, messages, false, fetchImpl);
    }

    if (!response.ok) {
      const detail = response.body.error?.message ?? `HTTP ${response.status}`;
      throw new AppError(502, "local_llm_error", `Local model server error: ${detail}`);
    }

    const msg = response.body.choices?.[0]?.message;
    const toolCalls = msg?.tool_calls ?? [];

    if (toolCalls.length === 0) {
      return {
        reply: (msg?.content ?? "").trim() || "(No response from local model.)",
        model,
        toolsUsed: [...new Set(toolsUsed)],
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
      let result: string;
      try {
        result = executeReadOnlyTool(db, name, parsedArgs);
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
  };
}
