// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeBackend } from "../test/fakeBackend";
import { newChat, resetAssistantForTests, sendMessage, useAssistant } from "./assistantStore";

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
      { role: "assistant", content: reply.reply, periods: reply.periods, charts: [] },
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
});
