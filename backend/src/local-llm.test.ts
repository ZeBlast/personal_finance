import assert from "node:assert/strict";
import { afterEach, describe, it } from "vitest";
import { chatWithLocalLlm, listLocalModels, type FetchLike } from "./services/local-llm.service.js";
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
