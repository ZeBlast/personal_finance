// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { formatDay } from "../../lib/time";
import { fakeBackend } from "../../test/fakeBackend";
import { LocalAiDrawer } from "./LocalAiDrawer";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows which period an answer covers, so a wrong range is easy to spot", async () => {
  const calls = fakeBackend({
    "POST /local-llm/chat": {
      reply: "You spent $100.00 last month.",
      model: "gpt-oss-20b",
      toolsUsed: ["get_spending_summary"],
      periods: [{ from: "2026-11-01", to: "2026-11-30", label: "last month" }],
    },
  });
  render(
    <MemoryRouter>
      <LocalAiDrawer open model="gpt-oss-20b" onClose={() => {}} />
    </MemoryRouter>,
  );

  fireEvent.change(screen.getByRole("textbox", { name: "Your question" }), {
    target: { value: "What did I spend last month?" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  expect(await screen.findByText("You spent $100.00 last month.")).toBeTruthy();
  expect(
    screen.getByText(`Covers last month: ${formatDay("2026-11-01")} – ${formatDay("2026-11-30")}`),
  ).toBeTruthy();
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    messages: [{ role: "user", content: "What did I spend last month?" }],
  });
});
