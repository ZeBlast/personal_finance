/**
 * Which tools go to the model with a question. All 17 together take about 4,000 tokens, which a
 * local model reads before every answer, and small models pick the right tool less often from a
 * long list. So the question is matched against plain word lists here and only the tools that
 * could answer it are sent. When nothing matches, every tool goes, as before: an unclear question
 * costs some speed, never an answer.
 */

export interface ToolChoiceTurn {
  role: "user" | "assistant";
  content: string;
}

/** Sent with every question: the everyday lookups and exact arithmetic. */
const ALWAYS = ["get_spending_summary", "search_transactions", "calculate"] as const;

const GROUPS: ReadonlyArray<{ words: RegExp; tools: readonly string[] }> = [
  {
    // Plain spending and income questions: the lookups sent with every question cover them.
    words:
      /\b(spen[dt]\w*|income|earn\w*|paid|pay|cost\w*|how much|totals?|categor(y|ies)|bought|buy)\b/i,
    tools: [],
  },
  {
    words:
      /\b(compar\w*|vs\.?|versus|more than|less than|than (last|this|in)|went (up|down)|increase\w*|decrease\w*|differen\w*|change\w* (from|since|between))\b/i,
    tools: ["compare_spending"],
  },
  {
    words: /\b(chart\w*|graph\w*|plot\w*|visuali[sz]\w*|trend\w*|over time|draw)\b/i,
    tools: ["show_chart"],
  },
  {
    words: /\b(budget\w*|caps?|limits?|left to spend|remaining|overspen\w*|over budget)\b/i,
    tools: ["get_budgets"],
  },
  {
    words: /\b(goals?|saving for|save for|save up|targets?|reach)\b/i,
    tools: ["get_goals", "project_goal"],
  },
  {
    words:
      /\b(afford|what if|what-if|forecast\w*|cash flow|run out|lowest|next (week|month|paycheck)|upcoming|coming up|bills?|due)\b/i,
    tools: ["get_cash_forecast", "preview_what_if", "get_recurring"],
  },
  {
    words:
      /\b(subscriptions?|recurring|paychecks?|salary|pay ?day|price (rise|increase)\w*|cancel\w*)\b/i,
    tools: ["get_recurring", "preview_what_if"],
  },
  {
    words:
      /\b(debts?|loans?|credit cards?|cards?|apr|interest|pay ?off|payoff|minimums?|snowball|avalanche|owe)\b/i,
    tools: ["get_debts"],
  },
  {
    words: /\b(emergency|safety net|cushion|rainy day|how long could|months of)\b/i,
    tools: ["get_safety_net"],
  },
  {
    words:
      /\b(net worth|balances?|accounts?|how much (do i|i) have|assets?|liabilit\w*|savings|checking)\b/i,
    tools: ["get_accounts_and_net_worth"],
  },
  {
    words: /\b(show|list|see|bring up|display|transactions?|purchases?|charges?|merchants?)\b/i,
    tools: ["show_transactions", "list_merchants"],
  },
  {
    words:
      /\b(re-?categori[sz]\w*|categori[sz]\w*|rename\w*|move|put|file|assign|label|tag|split|delete|remove|add|enter|record|edit|change|mark|set|fix|undo|transfers?|notes?|new category)\b/i,
    tools: ["propose_change", "list_merchants"],
  },
];

/** Shown after an answer that suggested a change; a follow-up may refine that change. */
const CHANGE_NOTE = "[The change you suggested";

/**
 * The tool names to send for this conversation, or null to send them all. Looks at the newest
 * question and the one before it, since a follow-up such as "and last year?" leans on it.
 */
export function chooseTools(turns: readonly ToolChoiceTurn[]): string[] | null {
  const questions = turns.filter((t) => t.role === "user").slice(-2);
  const newest = questions.at(-1)?.content ?? "";
  const lastAnswer = [...turns].reverse().find((t) => t.role === "assistant")?.content ?? "";

  const chosen = new Set<string>(ALWAYS);
  let matchedNewest = false;
  for (const group of GROUPS) {
    if (group.words.test(newest)) {
      matchedNewest = true;
      for (const tool of group.tools) chosen.add(tool);
    }
  }
  // A question that names nothing we know of gets every tool rather than a guess, unless it
  // leans on the one before it, or refines a change that was just suggested.
  const refinesChange = lastAnswer.includes(CHANGE_NOTE);
  if (!matchedNewest && !refinesChange && !looksLikeFollowUp(newest)) return null;

  for (const q of questions.slice(0, -1)) {
    for (const group of GROUPS) {
      if (group.words.test(q.content)) for (const tool of group.tools) chosen.add(tool);
    }
  }
  if (refinesChange) {
    chosen.add("propose_change");
    chosen.add("list_merchants");
  }
  return [...chosen];
}

/** "And last month?", "what about food" and the like: short, and leaning on the earlier question. */
function looksLikeFollowUp(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return (
    words.length > 0 &&
    words.length <= 6 &&
    /^(and|what about|how about|also|same|now)\b/i.test(text.trim())
  );
}
