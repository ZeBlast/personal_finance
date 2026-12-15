import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../api/client";
import { dataGeneration, useSyncFinishedCount } from "../lib/syncEvents";

export interface ApiState<T> {
  data: T | null;
  /** A message safe to show, or null. */
  error: string | null;
  /** True while there is no data yet (the first load), not on later refreshes. */
  loading: boolean;
  /** True while it loads again with earlier data still on screen. */
  refreshing: boolean;
  reload: () => void;
}

/**
 * What is known about one path, shared by every part of the UI that shows it:
 * - the last answer, so a page opened again shows it at once while a fresh one loads;
 * - the request under way, so several components asking at the same moment make one request;
 * - who is showing it, so a fresh answer reaches all of them.
 */
interface Entry {
  data: unknown;
  hasData: boolean;
  inFlight: { promise: Promise<unknown>; generation: number } | null;
  listeners: Set<(data: unknown) => void>;
}

const entries = new Map<string, Entry>();
/** Answers kept for paths nothing is showing right now; the oldest go first beyond this. */
const MAX_IDLE_ENTRIES = 200;

function entryFor(path: string): Entry {
  let entry = entries.get(path);
  if (!entry) {
    entry = { data: null, hasData: false, inFlight: null, listeners: new Set() };
    entries.set(path, entry);
    if (entries.size > MAX_IDLE_ENTRIES) {
      for (const [key, old] of entries) {
        if (entries.size <= MAX_IDLE_ENTRIES) break;
        if (old !== entry && old.listeners.size === 0 && !old.inFlight) entries.delete(key);
      }
    }
  }
  return entry;
}

/**
 * Loads `path`, sharing a request already under way for it. A request that started before the
 * data last changed (`dataGeneration`) may hold the old data, so it is not shared; `fresh` never
 * shares (the caller has just changed something itself).
 */
export function fetchShared<T>(path: string, fresh = false): Promise<T> {
  const entry = entryFor(path);
  const generation = dataGeneration();
  if (!fresh && entry.inFlight && entry.inFlight.generation === generation) {
    return entry.inFlight.promise as Promise<T>;
  }
  const promise: Promise<unknown> = api<T>(path).then(
    (result) => {
      // A newer request for the same path has taken over: its answer is the one to show.
      if (entry.inFlight?.promise === promise) {
        entry.inFlight = null;
        entry.data = result;
        entry.hasData = true;
        for (const listener of entry.listeners) listener(result);
      }
      return result;
    },
    (error: unknown) => {
      if (entry.inFlight?.promise === promise) entry.inFlight = null;
      throw error;
    },
  );
  entry.inFlight = { promise, generation };
  return promise as Promise<T>;
}

/** Forgets every answer (the automated tests start each test from nothing). */
export function clearApiCache(): void {
  entries.clear();
}

const cached = <T>(path: string | null): T | null => {
  const entry = path === null ? undefined : entries.get(path);
  return entry?.hasData ? (entry.data as T) : null;
};

/**
 * Loads `path` from the backend and keeps it fresh: it loads again when the path changes, after any
 * sync finishes, and on `reload()`. Pass `null` to wait (for example until a setting is known).
 * Earlier data stays on screen while a refresh is under way, so widgets do not flicker; that
 * includes the answer from the last time this path was shown anywhere, and components showing
 * the same path share one request and all get its answer.
 */
export function useApi<T>(path: string | null): ApiState<T> {
  const [shown, setShown] = useState<{ path: string | null; data: T | null }>(() => ({
    path,
    data: cached<T>(path),
  }));
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [fetching, setFetching] = useState(false);
  const synced = useSyncFinishedCount();
  const loadedVersion = useRef(0);

  // A different path means different data: show what is known for the new path (or nothing), never
  // the old path's data. Done while rendering, so not even one frame shows the wrong data.
  let data = shown.data;
  if (shown.path !== path) {
    data = cached<T>(path);
    setShown({ path, data });
    if (error !== null) setError(null);
  }

  // Take the answer whoever asked for it.
  useEffect(() => {
    if (path === null) return;
    const entry = entryFor(path);
    const listener = (result: unknown): void => {
      setShown({ path, data: result as T });
      setError(null);
    };
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }, [path]);

  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    setFetching(true);
    // `reload()` is called after the caller changed something, so it never shares an older request.
    const fresh = version !== loadedVersion.current;
    loadedVersion.current = version;
    fetchShared<T>(path, fresh)
      .then((result) => {
        if (cancelled) return;
        setShown({ path, data: result });
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e, "Could not load this."));
      })
      .finally(() => {
        if (!cancelled) setFetching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, synced, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return {
    data,
    error,
    loading: data === null && error === null && path !== null,
    refreshing: fetching && data !== null,
    reload,
  };
}
