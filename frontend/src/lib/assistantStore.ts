import { useSyncExternalStore } from "react";
import { api, apiStream, errorMessage } from "../api/client";
import { clearApiCache } from "../hooks/useApi";
import type {
  AssistantChart,
  AssistantProposal,
  AssistantTable,
  LocalLlmChatResponse,
  LocalLlmPeriod,
} from "../types/api";

/**
 * The assistant conversation, kept in memory for as long as the app is open: leaving the page and
 * coming back finds it as it was, and closing the app forgets it. Nothing is saved.
 */

export interface AssistantMessage {
  role: "user" | "assistant";
  content: string;
  periods?: LocalLlmPeriod[];
  charts?: AssistantChart[];
  tables?: AssistantTable[];
  proposal?: AssistantProposal | null;
}

export type ProposalStatus =
  "pending" | "applying" | "applied" | "cancelled" | "replaced" | "undoing" | "undone";

/** Where a suggested change stands, and which of its rows the user left out. */
export interface ProposalState {
  status: ProposalStatus;
  excluded: string[];
  changed?: number;
  error: string | null;
}

export interface AssistantState {
  messages: AssistantMessage[];
  sending: boolean;
  /** When the reply being waited for was asked for (ms since epoch), for the waiting line. */
  startedAt: number | null;
  /** The answer so far, while it is being written; null before the first words. */
  liveText: string | null;
  /** The lookup the assistant is doing now, such as "Adding up spending". */
  step: string | null;
  error: string | null;
  proposals: Record<string, ProposalState>;
}

const EMPTY: AssistantState = {
  messages: [],
  sending: false,
  startedAt: null,
  liveText: null,
  step: null,
  error: null,
  proposals: {},
};

let state: AssistantState = EMPTY;
/** Bumped by a new chat, so a reply to the chat that was cleared is dropped. */
let generation = 0;
/** Stops the answer being written, when New chat clears the conversation it belongs to. */
let answering: AbortController | null = null;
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

function setProposal(id: string, next: Partial<ProposalState>): void {
  const current = state.proposals[id];
  if (!current) return;
  update({ proposals: { ...state.proposals, [id]: { ...current, ...next } } });
}

/** What happened to an answer's suggested change, told to the model with the answer's text. */
function outcomeNote(message: AssistantMessage): string {
  const p = message.proposal && state.proposals[message.proposal.id];
  if (!p || !message.proposal) return "";
  const status = statusNote(p);
  if (!status) return "";
  // The exact request, so a follow-up such as "include October too" refines it instead of
  // rebuilding it from the reply's wording and losing the merchants it picked.
  return `\n\n[The change you suggested: ${message.proposal.request}]\n${status}`;
}

function statusNote(p: ProposalState): string {
  switch (p.status) {
    case "applied":
      return `[The user confirmed this change: ${p.changed ?? 0} transactions changed.]`;
    case "cancelled":
      return "[The user cancelled this change.]";
    case "undone":
      return "[The user confirmed this change, then undid it.]";
    case "pending":
      return "[The user has not confirmed or cancelled this change.]";
    default:
      return "";
  }
}

/** Asks the local model, with the conversation so far. Ignored while a reply is awaited. */
export async function sendMessage(text: string): Promise<void> {
  const content = text.trim();
  if (!content || state.sending) return;
  const mine = generation;
  const aborter = new AbortController();
  answering = aborter;
  const history = [...state.messages, { role: "user" as const, content }];
  const turns = history.map((m) => ({
    role: m.role,
    content: m.role === "assistant" ? m.content + outcomeNote(m) : m.content,
  }));
  update({
    messages: history,
    sending: true,
    startedAt: Date.now(),
    liveText: null,
    step: null,
    error: null,
  });
  try {
    const res = await apiStream<LocalLlmChatResponse>(
      "/local-llm/chat",
      { method: "POST", body: JSON.stringify({ messages: turns }), signal: aborter.signal },
      (event) => {
        if (mine !== generation) return;
        // Words written before a lookup were the model thinking aloud: the lookup replaces them.
        if (event.type === "text" && typeof event.text === "string") {
          update({ liveText: event.text });
        } else if (event.type === "step" && typeof event.text === "string") {
          update({ liveText: null, step: event.text });
        }
      },
    );
    if (mine !== generation) return;
    const proposal = res.proposal ?? null;
    const proposals = { ...state.proposals };
    if (proposal) {
      // Only one suggestion is live: the backend has replaced any older one still waiting.
      for (const [id, p] of Object.entries(proposals)) {
        if (p.status === "pending") proposals[id] = { ...p, status: "replaced", error: null };
      }
      proposals[proposal.id] = { status: "pending", excluded: [], error: null };
    }
    update({
      messages: [
        ...history,
        {
          role: "assistant",
          content: res.reply,
          periods: res.periods ?? [],
          charts: res.charts ?? [],
          tables: res.tables ?? [],
          proposal,
        },
      ],
      proposals,
      sending: false,
      startedAt: null,
      liveText: null,
      step: null,
    });
  } catch (e) {
    if (mine !== generation) return;
    update({
      sending: false,
      startedAt: null,
      liveText: null,
      step: null,
      error: errorMessage(e, "Could not get a response from the local model."),
    });
  }
}

/** Leaves a row of a suggested change out, or puts it back. */
export function toggleProposalRow(id: string, key: string): void {
  const p = state.proposals[id];
  if (!p || p.status !== "pending") return;
  const excluded = p.excluded.includes(key)
    ? p.excluded.filter((k) => k !== key)
    : [...p.excluded, key];
  setProposal(id, { excluded });
}

async function act(
  id: string,
  path: "apply" | "cancel" | "undo",
  from: ProposalStatus,
  during: ProposalStatus,
  to: ProposalStatus,
): Promise<void> {
  const p = state.proposals[id];
  if (!p || p.status !== from) return;
  const mine = generation;
  setProposal(id, { status: during, error: null });
  try {
    const res = await api<{ status: string; changed: number }>(`/assistant/changes/${id}/${path}`, {
      method: "POST",
      body: JSON.stringify(path === "apply" ? { exclude: p.excluded } : {}),
    });
    if (mine !== generation) return;
    if (path !== "cancel") clearApiCache();
    setProposal(id, { status: to, changed: path === "cancel" ? p.changed : res.changed });
  } catch (e) {
    if (mine !== generation) return;
    setProposal(id, { status: from, error: errorMessage(e, "That did not work.") });
  }
}

export const confirmProposal = (id: string) => act(id, "apply", "pending", "applying", "applied");
export const cancelProposal = (id: string) => act(id, "cancel", "pending", "applying", "cancelled");
export const undoProposal = (id: string) => act(id, "undo", "applied", "undoing", "undone");

/** Starts over; a reply still on its way to the old chat is dropped. */
export function newChat(): void {
  generation += 1;
  answering?.abort();
  answering = null;
  update(EMPTY);
}

export function resetAssistantForTests(): void {
  newChat();
  listeners.clear();
}
