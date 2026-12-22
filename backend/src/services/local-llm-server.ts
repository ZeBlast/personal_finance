/**
 * Getting LM Studio ready before a chat: the model loaded with room for the assistant's
 * instructions, tools and conversation, and kept loaded between questions.
 *
 * LM Studio sets a model's context length when it loads the model, not per request, and often
 * loads at 4,096 tokens. The assistant's tools alone can take about that much, and a context that
 * overflows loses the instructions first. So before chatting, the app asks LM Studio's own API how
 * the chosen model is loaded and, when its context is too small, loads it again with a bigger one.
 * Ollama and other servers don't have this API; for them nothing here does anything.
 */

type FetchLike = typeof fetch;

/** The context the assistant asks for: room for instructions, tools, tool results and history. */
export const WANTED_CONTEXT = 16_384;
/** The least that still works; a model whose maximum is lower is left as it is. */
export const MIN_CONTEXT = 8_192;
/** How long LM Studio keeps a model it loaded on demand after the last question (seconds). */
export const KEEP_LOADED_SECONDS = 3_600;

const LIST_TIMEOUT_MS = 4_000;
/** Loading a 13 GB model from disk can take a while. */
const LOAD_TIMEOUT_MS = 180_000;
/** After a failed load (often not enough memory), don't try again on every question. */
const RETRY_AFTER_MS = 10 * 60_000;

const LOCAL_ONLY: Pick<RequestInit, "redirect"> = { redirect: "error" };

interface LmStudioInstance {
  id?: string;
  config?: { context_length?: number };
}

interface LmStudioModel {
  key?: string;
  type?: string;
  max_context_length?: number | null;
  loaded_instances?: LmStudioInstance[];
  capabilities?: { trained_for_tool_use?: boolean };
}

export interface ModelReadiness {
  /** "lmstudio" when LM Studio's own API answered; "other" for Ollama and anything else. */
  server: "lmstudio" | "other";
  /** The context the model is loaded with now, when known. */
  contextLength: number | null;
  /** Whether the app loaded (or reloaded) the model just now. */
  loaded: boolean;
  /** Why the model could not be set up as wanted, for the logs. */
  problem?: string;
}

const failedLoads = new Map<string, number>();
const inFlight = new Map<string, Promise<ModelReadiness>>();

/** For tests: forget earlier failed loads. */
export function resetModelReadinessForTests(): void {
  failedLoads.clear();
  inFlight.clear();
}

async function postJson(
  fetchImpl: FetchLike,
  url: string,
  body: unknown,
  timeoutMs: number,
): Promise<Response> {
  return fetchImpl(url, {
    ...LOCAL_ONLY,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/** The context this model should run with: the wanted size, or its own maximum if smaller. */
export function targetContext(maxContext: number | null | undefined): number {
  return typeof maxContext === "number" && maxContext > 0
    ? Math.min(WANTED_CONTEXT, maxContext)
    : WANTED_CONTEXT;
}

/**
 * Makes sure LM Studio has `model` loaded with enough context, loading it again if not. Never
 * throws: if anything goes wrong the chat goes ahead as before, and LM Studio loads the model the
 * way it would have anyway.
 */
export function prepareLocalModel(
  baseUrl: string,
  model: string,
  fetchImpl: FetchLike = fetch,
  now: number = Date.now(),
): Promise<ModelReadiness> {
  // Two questions sent close together share one check, so the model is never loaded twice.
  const key = `${baseUrl}|${model}`;
  const running = inFlight.get(key);
  if (running) return running;
  const check = prepare(baseUrl, model, fetchImpl, now).finally(() => inFlight.delete(key));
  inFlight.set(key, check);
  return check;
}

async function prepare(
  baseUrl: string,
  model: string,
  fetchImpl: FetchLike,
  now: number,
): Promise<ModelReadiness> {
  let models: LmStudioModel[];
  try {
    const res = await fetchImpl(`${baseUrl}/api/v1/models`, {
      ...LOCAL_ONLY,
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
    if (!res.ok) return { server: "other", contextLength: null, loaded: false };
    const body = (await res.json()) as { models?: unknown };
    if (!Array.isArray(body.models)) return { server: "other", contextLength: null, loaded: false };
    models = body.models as LmStudioModel[];
  } catch {
    return { server: "other", contextLength: null, loaded: false };
  }

  const entry = models.find(
    (m) => m.key === model || (m.loaded_instances ?? []).some((i) => i.id === model),
  );
  if (!entry?.key) {
    return {
      server: "lmstudio",
      contextLength: null,
      loaded: false,
      problem: `LM Studio does not list a model called ${model}.`,
    };
  }

  const target = targetContext(entry.max_context_length);
  const instances = entry.loaded_instances ?? [];
  const loadedContext = Math.max(0, ...instances.map((i) => i.config?.context_length ?? 0));
  if (instances.length > 0 && (loadedContext >= target || target < MIN_CONTEXT)) {
    return { server: "lmstudio", contextLength: loadedContext || null, loaded: false };
  }

  const key = `${baseUrl}|${entry.key}`;
  const failedAt = failedLoads.get(key);
  if (failedAt !== undefined && now - failedAt < RETRY_AFTER_MS) {
    return {
      server: "lmstudio",
      contextLength: loadedContext || null,
      loaded: false,
      problem: "An earlier load with a bigger context failed; trying again later.",
    };
  }

  try {
    // A second copy would need memory for both, which a 16 GB card rarely has: unload first.
    for (const instance of instances) {
      if (!instance.id) continue;
      await postJson(
        fetchImpl,
        `${baseUrl}/api/v1/models/unload`,
        { instance_id: instance.id },
        LIST_TIMEOUT_MS,
      );
    }
    const res = await postJson(
      fetchImpl,
      `${baseUrl}/api/v1/models/load`,
      { model: entry.key, context_length: target, flash_attention: true, echo_load_config: true },
      LOAD_TIMEOUT_MS,
    );
    if (!res.ok) {
      failedLoads.set(key, now);
      let detail = `HTTP ${res.status}`;
      try {
        const err = (await res.json()) as { error?: { message?: string } | string };
        detail = typeof err.error === "string" ? err.error : (err.error?.message ?? detail);
      } catch {
        // Keep the status.
      }
      return {
        server: "lmstudio",
        contextLength: await restore(fetchImpl, baseUrl, entry.key, instances, loadedContext),
        loaded: false,
        problem: `LM Studio could not load ${entry.key} with ${target} tokens: ${detail}`,
      };
    }
    const loadedBody = (await res.json().catch(() => ({}))) as {
      load_config?: { context_length?: number };
    };
    failedLoads.delete(key);
    return {
      server: "lmstudio",
      contextLength: loadedBody.load_config?.context_length ?? target,
      loaded: true,
    };
  } catch (err) {
    failedLoads.set(key, now);
    return {
      server: "lmstudio",
      contextLength: await restore(fetchImpl, baseUrl, entry.key, instances, loadedContext),
      loaded: false,
      problem: err instanceof Error ? err.message : "Loading the model failed.",
    };
  }
}

/**
 * After a bigger load failed, loads the model again the way it was, so the next question finds it
 * ready instead of waiting for LM Studio to load it on demand. Returns the context it is loaded
 * with, or null when it was not loaded before or could not be put back.
 */
async function restore(
  fetchImpl: FetchLike,
  baseUrl: string,
  model: string,
  instances: LmStudioInstance[],
  context: number,
): Promise<number | null> {
  if (instances.length === 0 || context <= 0) return null;
  try {
    const res = await postJson(
      fetchImpl,
      `${baseUrl}/api/v1/models/load`,
      { model, context_length: context },
      LOAD_TIMEOUT_MS,
    );
    return res.ok ? context : null;
  } catch {
    return null;
  }
}
