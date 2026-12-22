import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Bot, Lock, Plus, Send } from "lucide-react";
import { Link } from "react-router-dom";
import { AnswerChart } from "../components/assistant/AnswerChart";
import { AnswerMarkdown } from "../components/assistant/AnswerMarkdown";
import { ProposalCard } from "../components/assistant/ProposalCard";
import { TransactionTable } from "../components/assistant/TransactionTable";
import { buttonClass, primaryClass } from "../components/common/styles";
import { useApi } from "../hooks/useApi";
import {
  cancelProposal,
  confirmProposal,
  newChat,
  sendMessage,
  toggleProposalRow,
  undoProposal,
  useAssistant,
  type AssistantMessage,
  type AssistantState,
} from "../lib/assistantStore";
import { formatDay } from "../lib/time";
import type { Settings } from "../types/api";

const STARTER_PROMPTS = [
  "How much did I spend this month by category?",
  "Show my spending by category this year as a chart.",
  "Can I afford a $1,500 purchase next week?",
  "How does this month's spending compare with last month?",
  "When will I reach my savings goals?",
  "How long would it take to pay off my cards with $200 extra a month?",
  "Show my restaurant spending last month.",
  "Put last month's restaurants under a new Food category.",
];

/** Seconds since the reply was asked for, ticking while it is awaited. */
function useSecondsSince(startedAt: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000));
}

function Message({
  message,
  proposals,
}: {
  message: AssistantMessage;
  proposals: AssistantState["proposals"];
}) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl bg-brand-600 px-4 py-2 whitespace-pre-wrap text-white">
          {message.content}
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-3">
      <Bot aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 text-brand-600" />
      <div className="min-w-0 flex-1">
        <AnswerMarkdown text={message.content} />
        {message.charts?.map((chart, i) => (
          <AnswerChart key={i} chart={chart} />
        ))}
        {message.tables?.map((table, i) => (
          <TransactionTable key={i} table={table} />
        ))}
        {message.proposal && proposals[message.proposal.id] && (
          <ProposalCard
            proposal={message.proposal}
            state={proposals[message.proposal.id]!}
            onToggle={(key) => toggleProposalRow(message.proposal!.id, key)}
            onConfirm={() => void confirmProposal(message.proposal!.id)}
            onCancel={() => void cancelProposal(message.proposal!.id)}
            onUndo={() => void undoProposal(message.proposal!.id)}
          />
        )}
        {/* The exact dates behind the answer: a wrong range is the likeliest mistake. */}
        {message.periods?.map((p) => (
          <p key={`${p.from}|${p.to}`} className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Covers {p.label}: {formatDay(p.from)} – {formatDay(p.to)}
          </p>
        ))}
      </div>
    </div>
  );
}

/** A conversation with the local model, kept while the app is open. */
export function AssistantPage() {
  const settings = useApi<Settings>("/settings");
  const { messages, sending, startedAt, liveText, step, error, proposals } = useAssistant();
  const [draft, setDraft] = useState("");
  const seconds = useSecondsSince(startedAt);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [messages, sending, liveText]);

  if (!settings.data) return null;
  if (!settings.data.localLlmEnabled) {
    return (
      <div className="mx-auto max-w-3xl space-y-2">
        <h1 className="text-2xl font-semibold">Assistant</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          The assistant answers questions about your money with a model running on this computer.
          Turn it on in{" "}
          <Link to="/settings#local-ai" className="text-brand-700 underline dark:text-brand-300">
            Settings &gt; Local AI Assistant
          </Link>
          .
        </p>
      </div>
    );
  }
  const model = settings.data.localLlmModel.trim();

  function send(text: string): void {
    if (!text.trim() || sending) return;
    setDraft("");
    void sendMessage(text);
    inputRef.current?.focus();
  }

  function onSubmit(e: FormEvent): void {
    e.preventDefault();
    send(draft);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(draft);
    }
  }

  return (
    <div className="-m-6 flex h-[calc(100%+3rem)] min-h-0 flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 px-6 py-3 dark:border-slate-700">
        <div>
          <h1 className="text-lg font-semibold">Assistant</h1>
          <p className="flex items-center gap-1 text-xs text-slate-500">
            <Lock aria-hidden="true" className="h-3 w-3" />
            {model ? `Runs on this computer · ${model}` : "No model chosen"}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            newChat();
            setDraft("");
          }}
          className={`${buttonClass} flex items-center gap-1.5`}
        >
          <Plus aria-hidden="true" className="h-4 w-4" />
          New chat
        </button>
      </header>

      <div data-testid="conversation" className="relative min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-6xl space-y-6 text-base">
          {!model && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
              Choose a local model in{" "}
              <Link to="/settings#local-ai" className="underline">
                Settings &gt; Local AI Assistant
              </Link>{" "}
              before chatting.
            </p>
          )}

          {messages.length === 0 && (
            <div className="space-y-4 pt-6">
              <p className="text-center text-slate-500">
                Ask about your accounts, spending, bills, goals or debts, or try a what-if. Nothing
                leaves this computer, and the conversation is forgotten when the app closes.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={!model || sending}
                    onClick={() => send(prompt)}
                    className={`${buttonClass} text-left`}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, i) => (
            <Message key={i} message={m} proposals={proposals} />
          ))}

          {sending && liveText && (
            <div className="flex gap-3" data-testid="live-answer">
              <Bot aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 text-brand-600" />
              <div className="min-w-0 flex-1">
                <AnswerMarkdown text={liveText} />
              </div>
            </div>
          )}
          {sending && !liveText && (
            <p className="text-slate-500 italic" aria-live="polite">
              {step ?? "Working on it"}… {seconds}s
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded bg-red-50 p-3 text-red-700 dark:bg-red-950/40 dark:text-red-300"
            >
              {error}
            </p>
          )}
          <div ref={endRef} />
        </div>
      </div>

      <form
        onSubmit={onSubmit}
        className="border-t border-slate-200 px-6 py-3 dark:border-slate-700"
      >
        <div className="mx-auto flex max-w-6xl items-end gap-2">
          <textarea
            ref={inputRef}
            aria-label="Your question"
            rows={2}
            value={draft}
            disabled={!model}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask about your money… (Enter sends, Shift+Enter for a new line)"
            className="max-h-48 min-h-[2.75rem] flex-1 resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-base focus:border-brand-500 focus:outline-none dark:border-slate-600 dark:bg-slate-900"
          />
          <button
            type="submit"
            disabled={!model || sending || !draft.trim()}
            aria-label="Send"
            className={`${primaryClass} flex items-center gap-1.5`}
          >
            <Send aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
      </form>
    </div>
  );
}
