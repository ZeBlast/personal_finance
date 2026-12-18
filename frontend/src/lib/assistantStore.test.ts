// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBackend } from "../test/fakeBackend";
import {
  confirmProposal,
  newChat,
  resetAssistantForTests,
  sendMessage,
  toggleProposalRow,
  undoProposal,
  useAssistant,
} from "./assistantStore";

const reply = {
  reply: "You spent **$120**.",
  model: "gpt-oss-20b",
  toolsUsed: ["get_spending_summary"],
  periods: [{ from: "2026-12-01", to: "2026-12-17", label: "this month" }],
  charts: [],
};

describe("assistant conversation store", () => {
  afterEach(() => {
    resetAssistantForTests();
    vi.unstubAllGlobals();
  });

  it("keeps the conversation without any component mounted", async () => {
    const calls = fakeBackend({ "POST /local-llm/chat": reply });
    await sendMessage("  How much did I spend?  ");

    const { result } = renderHook(() => useAssistant());
    expect(result.current.messages).toEqual([
      { role: "user", content: "How much did I spend?" },
      {
        role: "assistant",
        content: reply.reply,
        periods: reply.periods,
        charts: [],
        tables: [],
        proposal: null,
      },
    ]);
    expect(result.current.sending).toBe(false);
    expect(calls[0]!.body).toEqual({
      messages: [{ role: "user", content: "How much did I spend?" }],
    });
  });

  it("sends the earlier turns with a follow-up", async () => {
    const calls = fakeBackend({ "POST /local-llm/chat": reply });
    await sendMessage("First");
    await sendMessage("Second");
    expect(calls[1]!.body).toEqual({
      messages: [
        { role: "user", content: "First" },
        { role: "assistant", content: reply.reply },
        { role: "user", content: "Second" },
      ],
    });
  });

  it("drops a reply for a cleared chat", async () => {
    let answer!: (value: unknown) => void;
    fakeBackend({
      "POST /local-llm/chat": () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const { result } = renderHook(() => useAssistant());
    let pending!: Promise<void>;
    act(() => {
      pending = sendMessage("Hello");
    });
    expect(result.current.sending).toBe(true);
    expect(result.current.startedAt).not.toBeNull();

    act(() => newChat());
    await act(async () => {
      await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
      answer(reply);
      await pending;
    });
    expect(result.current.messages).toEqual([]);
    expect(result.current.sending).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("keeps the error for the page to show", async () => {
    fakeBackend({});
    await sendMessage("Hello");
    const { result } = renderHook(() => useAssistant());
    expect(result.current.error).toMatch(/No fake for POST \/local-llm\/chat/);
    expect(result.current.sending).toBe(false);
    expect(result.current.messages).toEqual([{ role: "user", content: "Hello" }]);
  });

  it("ignores a blank message", async () => {
    const calls = fakeBackend({ "POST /local-llm/chat": reply });
    await sendMessage("   ");
    expect(calls).toEqual([]);
  });

  const proposal = (id: string) => ({
    id,
    action: "update",
    title: "Change 2 transactions",
    newCategory: "Food",
    rows: [
      { key: "1", before: null, after: null, changed: ["category"] },
      { key: "2", before: null, after: null, changed: ["category"] },
    ],
    blocked: [],
    unchanged: 0,
    request: '{"action":"update","filter":{"merchants":["Chipotle"]},"set":{"category":"Food"}}',
  });
  const withProposal = (id: string) => ({ ...reply, reply: "Here it is.", proposal: proposal(id) });
  const current = () => renderHook(() => useAssistant()).result.current;

  it("confirm sends the left-out rows and records the result", async () => {
    const calls = fakeBackend({
      "POST /local-llm/chat": withProposal("p1"),
      "POST /assistant/changes/p1/apply": { status: "applied", changed: 1 },
      "POST /assistant/changes/p1/undo": { status: "undone", changed: 1 },
    });
    await sendMessage("Recategorize");
    expect(current().proposals["p1"]).toEqual({ status: "pending", excluded: [], error: null });
    toggleProposalRow("p1", "2");
    await confirmProposal("p1");
    expect(calls.find((c) => c.path.endsWith("/apply"))?.body).toEqual({ exclude: ["2"] });
    expect(current().proposals["p1"]).toMatchObject({ status: "applied", changed: 1, error: null });
    await undoProposal("p1");
    expect(current().proposals["p1"]?.status).toBe("undone");
  });

  it("a newer proposal replaces the pending one", async () => {
    let n = 0;
    fakeBackend({ "POST /local-llm/chat": () => withProposal(`p${++n}`) });
    await sendMessage("First");
    await sendMessage("Actually, not Chipotle");
    expect(current().proposals["p1"]?.status).toBe("replaced");
    expect(current().proposals["p2"]?.status).toBe("pending");
  });

  it("the outcome is told to the model next turn", async () => {
    const calls = fakeBackend({
      "POST /local-llm/chat": withProposal("p1"),
      "POST /assistant/changes/p1/apply": { status: "applied", changed: 2 },
    });
    await sendMessage("Recategorize");
    await confirmProposal("p1");
    await sendMessage("Thanks");
    const last = calls.filter((c) => c.path === "/local-llm/chat").at(-1)!.body as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(last.messages[1]!.content).toBe(
      "Here it is.\n\n" +
        '[The change you suggested: {"action":"update","filter":{"merchants":["Chipotle"]},"set":{"category":"Food"}}]\n' +
        "[The user confirmed this change: 2 transactions changed.]",
    );
  });

  it("a pending change is sent back with its exact request, to refine from", async () => {
    const calls = fakeBackend({ "POST /local-llm/chat": withProposal("p1") });
    await sendMessage("Put restaurants under Food");
    await sendMessage("Include October too");
    const last = calls.filter((c) => c.path === "/local-llm/chat").at(-1)!.body as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(last.messages[1]!.content).toContain('"merchants":["Chipotle"]');
    expect(last.messages[1]!.content).toContain("has not confirmed or cancelled");
  });

  it("an apply error keeps it pending with the message", async () => {
    fakeBackend({ "POST /local-llm/chat": withProposal("p1") });
    await sendMessage("Recategorize");
    await confirmProposal("p1");
    expect(current().proposals["p1"]?.status).toBe("pending");
    expect(current().proposals["p1"]?.error).toMatch(/No fake/);
  });
});
