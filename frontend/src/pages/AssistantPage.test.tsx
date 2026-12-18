// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetAssistantForTests } from "../lib/assistantStore";
import { fakeBackend } from "../test/fakeBackend";
import { AssistantPage } from "./AssistantPage";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

afterEach(() => {
  cleanup();
  resetAssistantForTests();
  vi.unstubAllGlobals();
});

const on = { localLlmEnabled: true, localLlmModel: "gpt-oss-20b" };
const reply = {
  reply: "You spent **$420.00** on groceries.",
  model: "gpt-oss-20b",
  toolsUsed: ["get_spending_summary", "show_chart"],
  periods: [{ from: "2026-11-01", to: "2026-11-30", label: "last month" }],
  charts: [
    {
      kind: "bars",
      title: "Spending by category · last month",
      period: { from: "2026-11-01", to: "2026-11-30", label: "last month" },
      currency: "USD",
      rows: [{ label: "Groceries", valueMinor: 42_000, color: null }],
    },
  ],
};

function showPage() {
  return render(
    <MemoryRouter initialEntries={["/assistant"]}>
      <Routes>
        <Route
          path="/assistant"
          element={
            <>
              <Link to="/elsewhere">Leave</Link>
              <AssistantPage />
            </>
          }
        />
        <Route path="/elsewhere" element={<Link to="/assistant">Back</Link>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function ask(text: string) {
  const user = userEvent.setup();
  const box = await screen.findByRole("textbox", { name: "Your question" });
  await user.type(box, `${text}{Enter}`);
  return user;
}

describe("the assistant page", () => {
  it("answers render formatted, with charts and periods, without tool names", async () => {
    fakeBackend({ "/settings": on, "POST /local-llm/chat": reply });
    const { container } = showPage();
    await ask("What did I spend on groceries?");

    await screen.findByText("Spending by category · last month");
    expect(container.querySelector("strong")?.textContent).toBe("$420.00");
    expect(screen.getByText(/Covers last month/)).toBeTruthy();
    expect(screen.queryByText(/get_spending_summary|show_chart|Checked/)).toBeNull();
  });

  it("keeps the chat after leaving the page", async () => {
    fakeBackend({ "/settings": on, "POST /local-llm/chat": reply });
    showPage();
    const user = await ask("What did I spend?");
    await screen.findByText("Spending by category · last month");

    await user.click(screen.getByRole("link", { name: "Leave" }));
    await user.click(await screen.findByRole("link", { name: "Back" }));
    expect(await screen.findByText("What did I spend?")).toBeTruthy();
    expect(screen.getByText("Spending by category · last month")).toBeTruthy();
  });

  it("the conversation anchors positioned content, so scrolling it never moves the window", async () => {
    // Hidden labels (sr-only) are positioned absolutely; without an anchor here they belong to the
    // app's frame, and scrolling to the newest message then pushes the whole window, sidebar too.
    fakeBackend({ "/settings": on });
    showPage();
    const conversation = await screen.findByTestId("conversation");
    expect(conversation.className.split(" ")).toContain("relative");
  });

  it("New chat clears the conversation", async () => {
    fakeBackend({ "/settings": on, "POST /local-llm/chat": reply });
    showPage();
    const user = await ask("What did I spend?");
    await screen.findByText("Spending by category · last month");

    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.queryByText("What did I spend?")).toBeNull();
    expect(screen.getByText("Can I afford a $1,500 purchase next week?")).toBeTruthy();
  });

  it("sends on Enter, and Shift+Enter starts a new line", async () => {
    const calls = fakeBackend({ "/settings": on, "POST /local-llm/chat": reply });
    showPage();
    const user = userEvent.setup();
    const box = (await screen.findByRole("textbox", {
      name: "Your question",
    })) as HTMLTextAreaElement;
    await user.type(box, "Line one{Shift>}{Enter}{/Shift}Line two");
    expect(box.value).toBe("Line one\nLine two");
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);

    await user.type(box, "{Enter}");
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")?.body).toEqual({
        messages: [{ role: "user", content: "Line one\nLine two" }],
      }),
    );
    expect(box.value).toBe("");
  });

  it("sends a starter prompt when it is clicked", async () => {
    const calls = fakeBackend({ "/settings": on, "POST /local-llm/chat": reply });
    showPage();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: "Show my spending by category this year as a chart.",
      }),
    );
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
  });

  it("shows the off state when Local AI is off", async () => {
    fakeBackend({ "/settings": { localLlmEnabled: false, localLlmModel: "" } });
    showPage();
    const link = await screen.findByRole("link", { name: /Settings/ });
    expect(link.getAttribute("href")).toBe("/settings#local-ai");
    expect(screen.queryByRole("textbox", { name: "Your question" })).toBeNull();
  });

  it("shows an error from the model", async () => {
    fakeBackend({ "/settings": on });
    showPage();
    await ask("Hello");
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("an answer with a proposal shows the card, and confirming makes the change", async () => {
    const row = {
      id: 7,
      date: "2026-11-10",
      merchant: "Chipotle",
      account: "Checking",
      category: null,
      amountMinor: -1_250,
      currency: "USD",
      notes: null,
      transfer: false,
    };
    const calls = fakeBackend({
      "/settings": on,
      "POST /local-llm/chat": {
        ...reply,
        reply: "Here is the change.",
        charts: [],
        periods: [],
        tables: [{ title: "Matching", total: 1, rows: [row] }],
        proposal: {
          id: "p1",
          action: "update",
          title: "Change 1 transaction",
          newCategory: "Food",
          rows: [
            { key: "7", before: row, after: { ...row, category: "Food" }, changed: ["category"] },
          ],
          blocked: [],
          unchanged: 0,
          request: "{}",
        },
      },
      "POST /assistant/changes/p1/apply": { status: "applied", changed: 1 },
    });
    showPage();
    const user = await ask("Put Chipotle under Food");
    expect(await screen.findByText("Matching")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Confirm (1)" }));
    expect(await screen.findByText("Done · 1 changed")).toBeTruthy();
    expect(calls.find((c) => c.path === "/assistant/changes/p1/apply")?.body).toEqual({
      exclude: [],
    });
  });
});
