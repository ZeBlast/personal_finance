import assert from "node:assert/strict";
import { afterEach, describe, it } from "vitest";
import { proposeChange, resetProposalsForTests } from "./services/assistant-changes.js";
import { chatWithLocalLlm } from "./services/local-llm.service.js";
import { updateSettings } from "./services/settings.service.js";
import { getTransaction } from "./services/transaction.service.js";
import { makeTestApp } from "./test-helpers.js";

describe("assistant changes over chat and the API", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    resetProposalsForTests();
    while (cleanups.length > 0) cleanups.pop()!();
  });

  async function app() {
    const t = makeTestApp();
    cleanups.push(t.cleanup);
    const checking = (
      await t.call("post", "/api/accounts/manual").send({ name: "Checking", kind: "checking" })
    ).body.id as number;
    const add = async (merchant: string) =>
      (
        await t
          .call("post", "/api/transactions")
          .send({
            accountId: checking,
            date: "2026-11-10",
            merchant,
            amountMinor: 1_500,
            direction: "out",
          })
          .expect(201)
      ).body.id as number;
    return { t, chipotle: await add("Chipotle"), olive: await add("Olive Garden") };
  }

  it("chat returns a proposal without changing anything", async () => {
    const { t, chipotle } = await app();
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "test-model" });
    let calls = 0;
    let toolResult = "";
    const result = await chatWithLocalLlm(
      t.db,
      [{ role: "user", content: "Put Chipotle under a new Food category." }],
      async (_input, init) => {
        calls += 1;
        if (calls === 1) {
          return reply({
            tool_calls: [
              {
                id: "a",
                type: "function",
                function: {
                  name: "propose_change",
                  arguments: JSON.stringify({
                    action: "update",
                    filter: { merchants: ["Chipotle"] },
                    set: { category: "Food" },
                  }),
                },
              },
            ],
          });
        }
        toolResult = String(init?.body);
        return reply({ content: "Here is the change; confirm it below." });
      },
    );
    assert.equal(result.proposal?.rows.length, 1);
    assert.equal(result.proposal?.newCategory, "Food");
    assert.match(toolResult, /Nothing has changed yet/);
    assert.equal(getTransaction(t.db, chipotle).category, null);
  });

  it("a plain reply has no proposal", async () => {
    const { t } = await app();
    updateSettings(t.db, { localLlmEnabled: true, localLlmModel: "test-model" });
    const result = await chatWithLocalLlm(t.db, [{ role: "user", content: "Hi" }], async () =>
      reply({ content: "Hello." }),
    );
    assert.equal(result.proposal, null);
  });

  it("apply, then undo, over HTTP", async () => {
    const { t, chipotle, olive } = await app();
    const p = proposeChange(t.db, {
      action: "update",
      filter: { merchants: ["Chipotle", "Olive Garden"] },
      set: { notes: "eating out" },
    });
    const applied = await t
      .call("post", `/api/assistant/changes/${p.id}/apply`)
      .send({ exclude: [String(olive)] })
      .expect(200);
    assert.deepEqual(applied.body, { status: "applied", changed: 1 });
    assert.equal(getTransaction(t.db, chipotle).notes, "eating out");
    assert.equal(getTransaction(t.db, olive).notes, null);
    const undone = await t.call("post", `/api/assistant/changes/${p.id}/undo`).expect(200);
    assert.deepEqual(undone.body, { status: "undone", changed: 1 });
    assert.equal(getTransaction(t.db, chipotle).notes, null);
  });

  it("cancels, and refuses unknown or finished suggestions", async () => {
    const { t } = await app();
    const p = proposeChange(t.db, { action: "delete", filter: { merchants: ["Chipotle"] } });
    const cancelled = await t.call("post", `/api/assistant/changes/${p.id}/cancel`).expect(200);
    assert.deepEqual(cancelled.body, { status: "cancelled", changed: 0 });
    await t.call("post", `/api/assistant/changes/${p.id}/apply`).send({}).expect(409);
    await t.call("post", "/api/assistant/changes/nope/apply").send({}).expect(404);
  });
});

function reply(message: { content?: string; tool_calls?: unknown[] }): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: "assistant", content: message.content ?? null, ...message } }],
    }),
    { status: 200 },
  );
}
