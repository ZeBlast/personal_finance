import { useSyncExternalStore } from "react";
import { api, errorMessage } from "../api/client";
import type { AssistantChart, LocalLlmChatResponse, LocalLlmPeriod } from "../types/api";

/**
 * The assistant conversation, kept in memory for as long as the app is open: leaving the page and
 * coming back finds it as it was, and closing the app forgets it. Nothing is saved.
 */

export interface AssistantMessage {
  role: "user" | "assistant";
  content: string;
  periods?: LocalLlmPeriod[];
  charts?: AssistantChart[];
}

export interface AssistantState {
  messages: AssistantMessage[];
  sending: boolean;
  /** When the reply being waited for was asked for (ms since epoch), for the waiting line. */
  startedAt: number | null;
  error: string | null;
}

const EMPTY: AssistantState = { messages: [], sending: false, startedAt: null, error: null };

let state: AssistantState = EMPTY;
/** Bumped by a new chat, so a reply to the chat that was cleared is dropped. */
let generation = 0;
const listeners = new Set<() => void>();

function update(next: Partial<AssistantState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = (): AssistantState => state;

export function useAssistant(): AssistantState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Asks the local model, with the conversation so far. Ignored while a reply is awaited. */
export async function sendMessage(text: string): Promise<void> {
  const content = text.trim();
  if (!content || state.sending) return;
  const mine = generation;
  const messages: AssistantMessage[] = [...state.messages, { role: "user", content }];
  update({ messages, sending: true, startedAt: Date.now(), error: null });
  try {
    const res = await api<LocalLlmChatResponse>("/local-llm/chat", {
      method: "POST",
      body: JSON.stringify({
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
      }),
    });
    if (mine !== generation) return;
    update({
      messages: [
        ...messages,
        {
          role: "assistant",
          content: res.reply,
          periods: res.periods ?? [],
          charts: res.charts ?? [],
        },
      ],
      sending: false,
      startedAt: null,
    });
  } catch (e) {
    if (mine !== generation) return;
    update({
      sending: false,
      startedAt: null,
      error: errorMessage(e, "Could not get a response from the local model."),
    });
  }
}

/** Starts over; a reply still on its way to the old chat is dropped. */
export function newChat(): void {
  generation += 1;
  update(EMPTY);
}

export function resetAssistantForTests(): void {
  newChat();
  listeners.clear();
}
