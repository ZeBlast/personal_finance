import { useEffect, useRef, useState, type FormEvent } from "react";
import { Bot, Lock, Send, Trash2, X } from "lucide-react";
import { Link } from "react-router-dom";
import { api, errorMessage } from "../../api/client";
import { formatDay } from "../../lib/time";
import type { LocalLlmChatResponse, LocalLlmPeriod } from "../../types/api";
import { buttonClass, primaryClass } from "../common/styles";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  toolsUsed?: string[];
  periods?: LocalLlmPeriod[];
}

const STARTER_PROMPTS = [
  "What is my current net worth and cash balance?",
  "How much did I spend this month by category?",
  "Am I over budget in any category?",
  "What are my savings goals right now?",
];

export function LocalAiDrawer({
  open,
  model,
  onClose,
}: {
  open: boolean;
  model: string;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [messages, sending]);

  if (!open) return null;

  async function sendPrompt(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    const nextMessages: ChatMessage[] = [...messages, { role: "user", content: trimmed }];
    setMessages(nextMessages);
    setDraft("");
    setError(null);
    setSending(true);

    try {
      const res = await api<LocalLlmChatResponse>("/local-llm/chat", {
        method: "POST",
        body: JSON.stringify({
          messages: nextMessages.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      setMessages([
        ...nextMessages,
        { role: "assistant", content: res.reply, toolsUsed: res.toolsUsed, periods: res.periods },
      ]);
    } catch (e) {
      setError(errorMessage(e, "Could not get a response from the local model."));
    } finally {
      setSending(false);
    }
  }

  function onSubmit(e: FormEvent): void {
    e.preventDefault();
    void sendPrompt(draft);
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Local AI Assistant"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-brand-600" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold">Local AI Assistant</h2>
              <p className="flex items-center gap-1 text-[11px] text-slate-500">
                <Lock className="h-3 w-3" aria-hidden="true" />
                {model ? `Local only · ${model}` : "No model selected"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setMessages([]);
                  setError(null);
                }}
                title="Clear conversation"
                aria-label="Clear conversation"
                className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close assistant"
              className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-sm">
          {!model && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
              Choose a local model in{" "}
              <Link to="/settings#local-ai" onClick={onClose} className="underline">
                Settings &gt; Local AI Assistant
              </Link>{" "}
              before chatting.
            </div>
          )}

          {messages.length === 0 && (
            <div className="space-y-3 pt-2">
              <p className="text-xs text-slate-500">
                Ask questions about your accounts, spending, budgets, or goals. Everything stays on
                this computer.
              </p>
              <div className="space-y-1.5">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={!model || sending}
                    onClick={() => void sendPrompt(prompt)}
                    className={`${buttonClass} block w-full text-left text-xs`}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, idx) => (
            <div
              key={idx}
              className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}
            >
              <div
                className={`max-w-[85%] rounded-lg px-3 py-2 whitespace-pre-wrap ${
                  m.role === "user"
                    ? "bg-brand-600 text-white"
                    : "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                }`}
              >
                {m.content}
              </div>
              {/* The exact dates behind the answer: a wrong range is the likeliest mistake. */}
              {m.periods?.map((p) => (
                <span
                  key={`${p.from}|${p.to}`}
                  className="mt-1 text-xs text-slate-600 dark:text-slate-300"
                >
                  Covers {p.label}: {formatDay(p.from)} – {formatDay(p.to)}
                </span>
              ))}
              {m.toolsUsed && m.toolsUsed.length > 0 && (
                <span className="mt-1 text-[10px] text-slate-400">
                  Checked: {m.toolsUsed.join(", ")}
                </span>
              )}
            </div>
          ))}

          {sending && <div className="text-xs text-slate-500 italic">Thinking locally...</div>}

          {error && (
            <p
              role="alert"
              className="rounded bg-red-50 p-2 text-xs text-red-600 dark:bg-red-950/40"
            >
              {error}
            </p>
          )}
          <div ref={endRef} />
        </div>

        <form
          onSubmit={onSubmit}
          className="flex items-center gap-2 border-t border-slate-200 p-3 dark:border-slate-700"
        >
          <input
            ref={inputRef}
            type="text"
            value={draft}
            disabled={!model || sending}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Your question"
            placeholder={model ? "Ask about your finances..." : "Select a model in Settings"}
            className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
          />
          <button
            type="submit"
            disabled={!model || sending || !draft.trim()}
            aria-label="Send message"
            className={primaryClass}
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </aside>
    </div>
  );
}
