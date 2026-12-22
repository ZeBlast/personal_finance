import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "vitest";
import { chooseTools } from "./services/assistant-tool-choice.js";
import {
  prepareLocalModel,
  resetModelReadinessForTests,
  targetContext,
} from "./services/local-llm-server.js";
import { StreamAssembler, visibleText } from "./services/local-llm-stream.js";
import {
  chatWithLocalLlm,
  toolDefinitionsFor,
  type ChatEvent,
  type FetchLike,
} from "./services/local-llm.service.js";
import { updateSettings } from "./services/settings.service.js";
import { makeTestApp } from "./test-helpers.js";

const ask = (content: string) => [{ role: "user" as const, content }];

/** A server-sent-events body made of these chunks, as a local server streams them. */
function sse(chunks: unknown[]): Response {
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  const bytes = new TextEncoder().encode(text);
  // Split mid-line, the way the network can, to check the reader keeps partial lines.
  const cut = Math.floor(bytes.length / 2);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, cut));
      controller.enqueue(bytes.slice(cut));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const textChunk = (content: string) => ({ choices: [{ delta: { content } }] });
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("choosing tools for a question", () => {
  it("sends only the everyday lookups for a plain spending question", () => {
    assert.deepEqual(chooseTools(ask("How much did I spend this month by category?")), [
      "get_spending_summary",
      "search_transactions",
      "calculate",
    ]);
  });

  it("adds the tools a question names", () => {
    assert.ok(chooseTools(ask("Compare this month with last month"))!.includes("compare_spending"));
    assert.ok(chooseTools(ask("Show it as a chart"))!.includes("show_chart"));
    assert.ok(chooseTools(ask("Can I afford a $1,500 TV?"))!.includes("get_cash_forecast"));
    assert.ok(chooseTools(ask("Pay off my cards faster?"))!.includes("get_debts"));
    const change = chooseTools(ask("Put last month's restaurants under a new Food category."))!;
    assert.ok(change.includes("propose_change") && change.includes("list_merchants"));
  });

  it("sends every tool when the question names nothing it knows", () => {
    assert.equal(chooseTools(ask("Hi")), null);
    assert.equal(chooseTools(ask("Anything I should know about?")), null);
  });

  it("keeps the earlier question's tools for a short follow-up", () => {
    const tools = chooseTools([
      { role: "user", content: "How much interest am I paying on my cards?" },
      { role: "assistant", content: "About $40 a month." },
      { role: "user", content: "and with $100 extra?" },
    ])!;
    assert.ok(tools.includes("get_debts"));
  });

  it("keeps the change tools while a suggested change is being refined", () => {
    const tools = chooseTools([
      { role: "user", content: "Put my coffee shops under Coffee" },
      { role: "assistant", content: "Here it is.\n[The change you suggested: …]" },
      { role: "user", content: "Leave out Starbucks" },
    ])!;
    assert.ok(tools.includes("propose_change"));
  });

  it("keeps the usual order of definitions", () => {
    const names = toolDefinitionsFor(["calculate", "get_spending_summary"]).map(
      (d) => d.function.name,
    );
    assert.deepEqual(names, ["get_spending_summary", "calculate"]);
    assert.equal(toolDefinitionsFor(null).length, 17);
  });
});

describe("streamed answers", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  it("hides the model's reasoning", () => {
    assert.equal(visibleText("<think>add it up</think>\n\nYou spent $5."), "You spent $5.");
    assert.equal(visibleText("<think>still adding"), "");
    assert.equal(visibleText("adding</think>You spent $5."), "You spent $5.");
    assert.equal(visibleText("You spent $5."), "You spent $5.");
  });

  it("puts a tool call streamed in pieces back together", () => {
    const a = new StreamAssembler();
    a.add(
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: "c1", function: { name: "get_goals", arguments: "" } }],
            },
          },
        ],
      }),
    );
    a.add(
      JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"a"' } }] } }],
      }),
    );
    a.add(
      JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }] } }],
      }),
    );
    a.add("[DONE]");
    assert.deepEqual(a.result().toolCalls, [
      { id: "c1", type: "function", function: { name: "get_goals", arguments: '{"a":1}' } },
    ]);
  });

  it("reports each lookup and the words as they come, and returns the whole answer", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "gemma-4" });

    const payloads: Array<Record<string, unknown>> = [];
    let calls = 0;
    const fetchImpl: FetchLike = async (_input, init) => {
      payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      calls += 1;
      if (calls === 1) {
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "g", function: { name: "get_goals", arguments: "{}" } },
                  ],
                },
              },
            ],
          },
        ]);
      }
      return sse([
        textChunk("<think>none set</think>"),
        textChunk("You have "),
        textChunk("no goals."),
      ]);
    };

    const events: ChatEvent[] = [];
    const result = await chatWithLocalLlm(t.db, ask("What are my goals?"), fetchImpl, {
      onEvent: (e) => events.push(e),
      keepLoadedSeconds: 3600,
    });

    assert.equal(result.reply, "You have no goals.");
    assert.deepEqual(result.toolsUsed, ["get_goals"]);
    assert.deepEqual(events, [
      { type: "step", text: "Checking goals" },
      { type: "text", text: "You have " },
      { type: "text", text: "You have no goals." },
    ]);
    assert.equal(payloads[0]!.stream, true);
    assert.equal(payloads[0]!.ttl, 3600);
    // Only the tools this question could use, and the same ones in the second round.
    const names = (p: Record<string, unknown>) =>
      (p.tools as Array<{ function: { name: string } }>).map((d) => d.function.name);
    assert.deepEqual(names(payloads[0]!), names(payloads[1]!));
    assert.ok(names(payloads[0]!).includes("get_goals"));
    assert.ok(names(payloads[0]!).length < 17);
  });

  it("still works when the server answers in one piece", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "gemma-4" });
    const events: ChatEvent[] = [];
    const result = await chatWithLocalLlm(
      t.db,
      ask("Hi"),
      async () => json({ choices: [{ message: { role: "assistant", content: "Hello." } }] }),
      { onEvent: (e) => events.push(e) },
    );
    assert.equal(result.reply, "Hello.");
    assert.deepEqual(events, []);
  });

  it("sends no stream flag or ttl unless asked", async () => {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "gemma-4" });
    let payload: Record<string, unknown> = {};
    await chatWithLocalLlm(t.db, ask("Hi"), async (_input, init) => {
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json({ choices: [{ message: { content: "Hello." } }] });
    });
    assert.equal(payload.stream, undefined);
    assert.equal(payload.ttl, undefined);
    assert.equal((payload.tools as unknown[]).length, 17);
  });
});

describe("getting LM Studio ready", () => {
  const base = "http://127.0.0.1:1234";
  beforeEach(() => resetModelReadinessForTests());

  /** A fake LM Studio with one model, recording what the app asked it to do. */
  function lmStudio(model: { loaded?: number; max?: number | null }, loadStatus = 200) {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, body });
      if (url.endsWith("/api/v1/models")) {
        return json({
          models: [
            {
              type: "llm",
              key: "google/gemma-4-26b-a4b",
              max_context_length: model.max === undefined ? 262_144 : model.max,
              loaded_instances:
                model.loaded === undefined
                  ? []
                  : [
                      {
                        id: "google/gemma-4-26b-a4b",
                        config: { context_length: model.loaded },
                      },
                    ],
            },
          ],
        });
      }
      if (url.endsWith("/api/v1/models/unload")) return json({ instance_id: "x" });
      if (url.endsWith("/api/v1/models/load")) {
        return loadStatus === 200
          ? json({
              type: "llm",
              instance_id: "google/gemma-4-26b-a4b",
              status: "loaded",
              load_config: { context_length: (body as { context_length: number }).context_length },
            })
          : json({ error: { message: "Not enough memory" } }, loadStatus);
      }
      return json({ error: "not found" }, 404);
    };
    return { fetchImpl, requests };
  }

  it("does nothing for a server without LM Studio's API", async () => {
    const ready = await prepareLocalModel(base, "llama3.2", async () => json({}, 404));
    assert.equal(ready.server, "other");
    assert.equal(ready.loaded, false);
  });

  it("reloads a model loaded with too small a context", async () => {
    const { fetchImpl, requests } = lmStudio({ loaded: 4096 });
    const ready = await prepareLocalModel(base, "google/gemma-4-26b-a4b", fetchImpl);
    assert.deepEqual(ready, { server: "lmstudio", contextLength: 16_384, loaded: true });
    assert.deepEqual(
      requests.map((r) => r.url.replace(base, "")),
      ["/api/v1/models", "/api/v1/models/unload", "/api/v1/models/load"],
    );
    assert.deepEqual(requests[2]!.body, {
      model: "google/gemma-4-26b-a4b",
      context_length: 16_384,
      flash_attention: true,
      echo_load_config: true,
    });
  });

  it("loads a model that is not loaded yet with enough context", async () => {
    const { fetchImpl, requests } = lmStudio({});
    const ready = await prepareLocalModel(base, "google/gemma-4-26b-a4b", fetchImpl);
    assert.equal(ready.loaded, true);
    assert.deepEqual(
      requests.map((r) => r.url.replace(base, "")),
      ["/api/v1/models", "/api/v1/models/load"],
    );
  });

  it("leaves a model that already has enough context", async () => {
    const { fetchImpl, requests } = lmStudio({ loaded: 32_768 });
    const ready = await prepareLocalModel(base, "google/gemma-4-26b-a4b", fetchImpl);
    assert.deepEqual(ready, { server: "lmstudio", contextLength: 32_768, loaded: false });
    assert.equal(requests.length, 1);
  });

  it("asks no more than the model's own maximum", () => {
    assert.equal(targetContext(8192), 8192);
    assert.equal(targetContext(262_144), 16_384);
    assert.equal(targetContext(null), 16_384);
  });

  it("doesn't try again on every question after a load fails", async () => {
    const { fetchImpl, requests } = lmStudio({ loaded: 4096 }, 500);
    const first = await prepareLocalModel(base, "google/gemma-4-26b-a4b", fetchImpl, 1_000);
    assert.match(first.problem ?? "", /Not enough memory/);
    const loadsBefore = requests.filter((r) => r.url.endsWith("/load")).length;
    const again = await prepareLocalModel(base, "google/gemma-4-26b-a4b", fetchImpl, 2_000);
    assert.equal(again.loaded, false);
    // The second check only listed models.
    assert.equal(requests.filter((r) => r.url.endsWith("/load")).length, loadsBefore);
  });

  it("puts the model back as it was when the bigger load fails", async () => {
    const { fetchImpl: inner, requests } = lmStudio({ loaded: 4096 });
    const fetchImpl: FetchLike = async (input, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as { context_length?: number }) : {};
      if (String(input).endsWith("/load") && body.context_length === 16_384) {
        requests.push({ url: String(input), body });
        return json({ error: { message: "Not enough memory" } }, 500);
      }
      return inner(input, init);
    };
    const ready = await prepareLocalModel(base, "google/gemma-4-26b-a4b", fetchImpl);
    const loads = requests.filter((r) => r.url.endsWith("/load"));
    assert.deepEqual(
      loads.map((r) => (r.body as { context_length: number }).context_length),
      [16_384, 4096],
    );
    assert.equal(ready.contextLength, 4096);
    assert.equal(ready.loaded, false);
    assert.match(ready.problem ?? "", /Not enough memory/);
  });

  it("reports a model LM Studio doesn't list, and changes nothing", async () => {
    const { fetchImpl, requests } = lmStudio({ loaded: 4096 });
    const ready = await prepareLocalModel(base, "some-other-model", fetchImpl);
    assert.equal(ready.server, "lmstudio");
    assert.match(ready.problem ?? "", /does not list/);
    assert.equal(requests.length, 1);
  });
});
