import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";
import {
  chatWithLocalLlm,
  listLocalModels,
  resolvePeriod,
  type FetchLike,
} from "./services/local-llm.service.js";
import { isLoopbackHttpUrl, updateSettings } from "./services/settings.service.js";
import { makeTestApp } from "./test-helpers.js";

describe("local LLM integration", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  it("allows only loopback http URLs", () => {
    assert.equal(isLoopbackHttpUrl("http://127.0.0.1:11434"), true);
    assert.equal(isLoopbackHttpUrl("http://localhost:1234"), true);
    assert.equal(isLoopbackHttpUrl("http://[::1]:8080"), true);
    assert.equal(isLoopbackHttpUrl("https://api.openai.com/v1"), false);
    assert.equal(isLoopbackHttpUrl("http://192.168.1.50:11434"), false);
    assert.equal(isLoopbackHttpUrl("http://user:pass@127.0.0.1:11434"), false);
  });

  it("rejects non-loopback URLs in settings", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    const res = await t.call("patch", "/api/settings").send({
      localLlmUrl: "https://api.openai.com",
    });
    assert.equal(res.status, 400);
  });

  it("discovers models from OpenAI-compatible and Ollama endpoints", async () => {
    const openAiFetch: FetchLike = async (input) => {
      assert.equal(String(input), "http://127.0.0.1:1234/v1/models");
      return new Response(JSON.stringify({ data: [{ id: "qwen2.5-7b-instruct" }] }), {
        status: 200,
      });
    };
    const openAiResult = await listLocalModels("http://127.0.0.1:1234", openAiFetch);
    assert.deepEqual(openAiResult, {
      reachable: true,
      models: ["qwen2.5-7b-instruct"],
      serverKind: "openai",
    });

    const ollamaFetch: FetchLike = async (input) => {
      if (String(input).endsWith("/v1/models")) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify({ models: [{ name: "llama3.2:latest" }] }), {
        status: 200,
      });
    };
    const ollamaResult = await listLocalModels("http://127.0.0.1:11434", ollamaFetch);
    assert.deepEqual(ollamaResult, {
      reachable: true,
      models: ["llama3.2:latest"],
      serverKind: "ollama",
    });
  });

  it("blocks chat when local AI is disabled or model is missing", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);

    await assert.rejects(
      () => chatWithLocalLlm(t.db, [{ role: "user", content: "Hi" }]),
      (err: { status?: number; code?: string }) =>
        err.status === 403 && err.code === "local_llm_disabled",
    );

    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "" });
    await assert.rejects(
      () => chatWithLocalLlm(t.db, [{ role: "user", content: "Hi" }]),
      (err: { status?: number; code?: string }) =>
        err.status === 400 && err.code === "local_llm_model_required",
    );
  });

  it("runs read-only financial tool calls and returns the local model reply", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    updateSettings(t.db, {
      localLlmEnabled: true,
      localLlmUrl: "http://127.0.0.1:11434",
      localLlmModel: "llama3.2",
    });

    let callCount = 0;
    const mockFetch: FetchLike = async (input, init) => {
      assert.equal(String(input), "http://127.0.0.1:11434/v1/chat/completions");
      callCount += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string | null }>;
      };

      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: { name: "get_accounts_and_net_worth", arguments: "{}" },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      const toolMsg = body.messages.find((m) => m.role === "tool");
      assert.ok(toolMsg?.content?.includes("Net worth:"));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "Your net worth is currently $0.00 USD with no accounts connected yet.",
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const result = await chatWithLocalLlm(
      t.db,
      [{ role: "user", content: "What is my net worth?" }],
      mockFetch,
    );
    assert.equal(result.model, "llama3.2");
    assert.deepEqual(result.toolsUsed, ["get_accounts_and_net_worth"]);
    assert.match(result.reply, /net worth/i);
  });

  it("hands a failed tool call back to the model instead of failing the chat", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "llama3.2" });

    let toolContent = "";
    let callCount = 0;
    const mockFetch: FetchLike = async (_input, init) => {
      callCount += 1;
      if (callCount === 1) {
        // Small models often pass words where a date belongs.
        return reply({
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "get_spending_summary",
                arguments: JSON.stringify({ from: "last month", to: "today", groupBy: "category" }),
              },
            },
          ],
        });
      }
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      toolContent = body.messages.find((m) => m.role === "tool")?.content ?? "";
      return reply({ content: "I could not read that date range." });
    };

    const result = await chatWithLocalLlm(
      t.db,
      [{ role: "user", content: "What did I spend last month?" }],
      mockFetch,
    );
    assert.equal(callCount, 2);
    assert.match(toolContent, /"error"/);
    assert.match(result.reply, /date range/);
  });

  it("never follows a redirect away from the local server", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "llama3.2" });

    const redirectModes: Array<RequestInit["redirect"]> = [];
    const mockFetch: FetchLike = async (input, init) => {
      redirectModes.push(init?.redirect);
      if (String(input).endsWith("/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "m" }] }), { status: 200 });
      }
      return reply({ content: "Hi." });
    };

    await listLocalModels("http://127.0.0.1:11434", mockFetch);
    await chatWithLocalLlm(t.db, [{ role: "user", content: "Hi" }], mockFetch);
    assert.ok(redirectModes.length >= 2);
    assert.ok(redirectModes.every((mode) => mode === "error"));
  });

  it("drops the oldest turns so a long chat keeps the instructions and the question", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "llama3.2" });

    // 40 turns of 8000 characters: far beyond a local model's usual context.
    const turns = Array.from({ length: 40 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `${i % 2 === 0 ? "question" : "answer"} ${i} `.padEnd(8000, "x"),
    }));
    turns[39] = { role: "user", content: "And what about this month?" };
    turns[38] = { role: "assistant", content: "answer 38".padEnd(8000, "x") };

    let sent: Array<{ role: string; content: string }> = [];
    const mockFetch: FetchLike = async (_input, init) => {
      sent = (JSON.parse(String(init?.body)) as { messages: typeof sent }).messages;
      return reply({ content: "Fine." });
    };

    await chatWithLocalLlm(t.db, turns, mockFetch);
    const history = sent.slice(1);
    assert.equal(sent[0]!.role, "system");
    assert.ok(sent[0]!.content.includes("Never invent numbers"));
    assert.equal(history.at(-1)!.content, "And what about this month?");
    assert.equal(history[0]!.role, "user");
    assert.ok(history.length < turns.length);
    const chars = history.reduce((n, m) => n + m.content.length, 0);
    assert.ok(chars <= 24_000, `history was ${chars} characters`);
  });

  it("turns named periods into exact dates, so the model never works out a calendar", () => {
    const today = "2026-12-16";
    assert.deepEqual(resolvePeriod("this_month", today), {
      from: "2026-12-01",
      to: "2026-12-16",
      label: "this month so far",
    });
    assert.deepEqual(resolvePeriod("last_month", today), {
      from: "2026-11-01",
      to: "2026-11-30",
      label: "last month",
    });
    assert.deepEqual(resolvePeriod("last_30_days", today), {
      from: "2026-11-17",
      to: "2026-12-16",
      label: "the last 30 days",
    });
    assert.deepEqual(resolvePeriod("last_90_days", today), {
      from: "2026-09-18",
      to: "2026-12-16",
      label: "the last 90 days",
    });
    assert.deepEqual(resolvePeriod("this_year", today), {
      from: "2026-01-01",
      to: "2026-12-16",
      label: "this year so far",
    });
    assert.deepEqual(resolvePeriod("last_year", today), {
      from: "2025-01-01",
      to: "2025-12-31",
      label: "last year",
    });
    // Across a year boundary.
    assert.deepEqual(resolvePeriod("last_month", "2027-01-05"), {
      from: "2026-12-01",
      to: "2026-12-31",
      label: "last month",
    });
    assert.equal(resolvePeriod("next_week", today), null);
  });

  it("a plain reply has no charts", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "gpt-oss-20b" });
    const result = await chatWithLocalLlm(t.db, [{ role: "user", content: "Hi" }], async () =>
      reply({ content: "Hello." }),
    );
    assert.deepEqual(result.charts, []);
  });

  it("allows up to 8 tool rounds", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "gpt-oss-20b" });
    const goalsCall = () =>
      reply({
        tool_calls: [
          { id: "g", type: "function", function: { name: "get_goals", arguments: "{}" } },
        ],
      });

    // Seven lookups, then an answer: within the limit.
    let calls = 0;
    const answersAfterSeven = await chatWithLocalLlm(
      t.db,
      [{ role: "user", content: "Goals?" }],
      async () => (++calls <= 7 ? goalsCall() : reply({ content: "Here are your goals." })),
    );
    assert.equal(answersAfterSeven.reply, "Here are your goals.");

    // A model that never stops looking things up is cut off after eight requests.
    let endless = 0;
    const cutOff = await chatWithLocalLlm(t.db, [{ role: "user", content: "Goals?" }], async () => {
      endless += 1;
      return goalsCall();
    });
    assert.equal(endless, 8);
    assert.match(cutOff.reply, /too many data lookups/);
  });

  describe("on a fixed day, with spending in two months", () => {
    // Local noon, so the local date is the 16th wherever the tests run.
    const now = new Date(2026, 11, 16, 12, 0, 0);

    async function twoMonths() {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      cleanups.push(() => vi.useRealTimers());
      const t = makeTestApp();
      cleanups.push(t.cleanup);
      const checking = (
        await t.call("post", "/api/accounts/manual").send({ name: "Checking", kind: "checking" })
      ).body.id as number;
      const food = (await t.call("post", "/api/categories").send({ name: "Food" }).expect(201)).body
        .id as number;
      const spend = (date: string, merchant: string, amountMinor: number) =>
        t
          .call("post", "/api/transactions")
          .send({
            accountId: checking,
            date,
            merchant,
            amountMinor,
            direction: "out",
            categoryId: food,
          })
          .expect(201);
      await spend("2026-11-10", "Market", 10_000);
      await spend("2026-12-05", "Market", 4_000);
      updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "gpt-oss-20b" });
      return t;
    }

    /** A model that makes one tool call, then answers; returns what the tool said. */
    function oneToolCall(name: string, args: Record<string, unknown>) {
      const seen = { toolContent: "" };
      let calls = 0;
      const fetchImpl: FetchLike = async (_input, init) => {
        calls += 1;
        if (calls === 1) {
          return reply({
            tool_calls: [
              { id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } },
            ],
          });
        }
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ role: string; content: string }>;
        };
        seen.toolContent = body.messages.find((m) => m.role === "tool")?.content ?? "";
        return reply({ content: "Done." });
      };
      return { fetchImpl, seen };
    }

    it("summarizes a named period and reports the dates it used", async () => {
      const t = await twoMonths();
      const { fetchImpl, seen } = oneToolCall("get_spending_summary", {
        period: "last_month",
        groupBy: "category",
      });
      const result = await chatWithLocalLlm(
        t.db,
        [{ role: "user", content: "What did I spend last month?" }],
        fetchImpl,
      );
      const tool = JSON.parse(seen.toolContent) as {
        from: string;
        to: string;
        totals: { spending: string };
      };
      assert.equal(tool.from, "2026-11-01");
      assert.equal(tool.to, "2026-11-30");
      assert.equal(tool.totals.spending, "100.00 USD");
      assert.deepEqual(result.periods, [
        { from: "2026-11-01", to: "2026-11-30", label: "last month" },
      ]);
    });

    it("compares two periods with the difference worked out by the app", async () => {
      const t = await twoMonths();
      const { fetchImpl, seen } = oneToolCall("compare_spending", {
        current: "this_month",
        previous: "last_month",
      });
      const result = await chatWithLocalLlm(
        t.db,
        [{ role: "user", content: "Am I spending less than last month?" }],
        fetchImpl,
      );
      const tool = JSON.parse(seen.toolContent) as {
        current: { from: string; to: string; spending: string };
        previous: { from: string; to: string; spending: string };
        spendingChange: string;
        note?: string;
        rows: Array<{ label: string; current: string; previous: string; change: string }>;
      };
      assert.deepEqual(
        [tool.current.from, tool.current.to, tool.current.spending],
        ["2026-12-01", "2026-12-16", "40.00 USD"],
      );
      assert.deepEqual(
        [tool.previous.from, tool.previous.to, tool.previous.spending],
        ["2026-11-01", "2026-11-30", "100.00 USD"],
      );
      assert.equal(tool.spendingChange, "-60.00 USD");
      assert.match(tool.note ?? "", /not over/);
      assert.deepEqual(tool.rows[0], {
        label: "Food",
        current: "40.00 USD",
        previous: "100.00 USD",
        change: "-60.00 USD",
      });
      assert.deepEqual(
        result.periods.map((p) => p.label),
        ["this month so far", "last month"],
      );
    });

    it("returns charts a tool added, without sending them to the model", async () => {
      const t = await twoMonths();
      let calls = 0;
      let secondBody = "";
      const chartCall = (id: string, kind: string) => ({
        id,
        type: "function",
        function: { name: "show_chart", arguments: JSON.stringify({ kind, period: "last_month" }) },
      });
      const result = await chatWithLocalLlm(
        t.db,
        [{ role: "user", content: "Chart my spending." }],
        async (_input, init) => {
          calls += 1;
          if (calls === 1) {
            return reply({
              tool_calls: [
                chartCall("a", "spending_by_category"),
                chartCall("b", "spending_by_merchant"),
              ],
            });
          }
          secondBody = String(init?.body);
          return reply({ content: "Here they are." });
        },
      );
      assert.equal(result.charts.length, 2);
      assert.equal(result.charts[0]!.title, "Spending by category · last month");
      assert.ok(!secondBody.includes("valueMinor"));
      assert.match(secondBody, /Food: 100\.00 USD/);
    });

    it("returns a transaction table a tool added", async () => {
      const t = await twoMonths();
      let calls = 0;
      const result = await chatWithLocalLlm(
        t.db,
        [{ role: "user", content: "Show last month's transactions." }],
        async () => {
          calls += 1;
          if (calls === 1) {
            return reply({
              tool_calls: [
                {
                  id: "a",
                  type: "function",
                  function: {
                    name: "show_transactions",
                    arguments: JSON.stringify({
                      filter: { period: "last_month" },
                      title: "Last month",
                    }),
                  },
                },
              ],
            });
          }
          return reply({ content: "Here they are." });
        },
      );
      assert.equal(result.tables.length, 1);
      assert.equal(result.tables[0]!.title, "Last month");
      assert.ok(result.tables[0]!.total > 0);
    });
  });
});

/** A chat completion from the mock server. */
function reply(message: { content?: string; tool_calls?: unknown[] }): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: "assistant", content: message.content ?? null, ...message } }],
    }),
    { status: 200 },
  );
}
