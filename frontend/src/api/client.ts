/**
 * How the UI finds and authenticates to the local backend.
 *
 * - Inside the Tauri window, the Rust shell injects `window.__PF__` with the backend's port and
 *   this launch's token (the page itself comes from tauri.localhost, a different origin).
 * - In a browser tab the page is served by the backend itself, so requests are same-origin and
 *   the token travels in an HttpOnly cookie set when the tab was opened.
 */
export interface PfBootstrap {
  apiBase: string;
  token: string;
  /** Set by the shell if the backend could not be started. */
  bootError?: string;
}

declare global {
  interface Window {
    __PF__?: PfBootstrap;
  }
}

// Guarded so the module can also be loaded outside a browser (the automated tests do that).
export const bootstrap: PfBootstrap | undefined =
  typeof window === "undefined" ? undefined : window.__PF__;
export const insideTauri = bootstrap !== undefined;

/** A failed API call. `message` is safe to show to the user. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function withAuth(headers: Headers, hasBody: boolean): Headers {
  if (bootstrap) headers.set("x-pf-token", bootstrap.token);
  if (hasBody) headers.set("content-type", "application/json");
  return headers;
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let code = "request_failed";
    let message = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      if (body.error) code = body.error;
      if (body.message) message = body.message;
    } catch {
      // The body was not JSON; keep the generic message.
    }
    throw new ApiError(response.status, code, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = withAuth(new Headers(init.headers), init.body !== undefined);
  const response = await fetch(`${bootstrap?.apiBase ?? ""}/api${path}`, { ...init, headers });
  return readJson<T>(response);
}

/** One step of a streamed answer, as the backend sends it. */
export interface StreamEvent {
  type: string;
  [key: string]: unknown;
}

/**
 * Like `api`, for an answer that arrives as server-sent events: each event goes to `onEvent`
 * until a `done` event carries the result (or an `error` event the reason it failed). A backend
 * that answers with plain JSON instead is read the same way as `api` would.
 */
export async function apiStream<T>(
  path: string,
  init: RequestInit,
  onEvent: (event: StreamEvent) => void,
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("accept", "text/event-stream");
  const response = await fetch(`${bootstrap?.apiBase ?? ""}/api${path}`, {
    ...init,
    headers: withAuth(headers, init.body !== undefined),
  });
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !type.includes("text/event-stream") || !response.body) {
    return readJson<T>(response);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const outcome: { done: boolean; value?: T } = { done: false };
  const handle = (line: string) => {
    if (!line.startsWith("data:")) return;
    let event: StreamEvent;
    try {
      event = JSON.parse(line.slice(5).trim()) as StreamEvent;
    } catch {
      return;
    }
    if (event.type === "done") {
      outcome.done = true;
      outcome.value = event.result as T;
    } else if (event.type === "error") {
      throw new ApiError(
        502,
        typeof event.code === "string" ? event.code : "request_failed",
        typeof event.message === "string" ? event.message : "Request failed",
      );
    } else {
      onEvent(event);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      handle(buffer.slice(0, newline).replace(/\r$/, ""));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer) handle(buffer.replace(/\r$/, ""));
  if (!outcome.done) {
    throw new ApiError(502, "stream_ended", "The answer stopped before it was finished.");
  }
  return outcome.value as T;
}

/** The message to show for any thrown value. */
export function errorMessage(error: unknown, fallback = "Something went wrong."): string {
  return error instanceof ApiError ? error.message : fallback;
}

/** URL that opens this same UI in the system browser, carrying the token once. */
export function browserTabUrl(): string | undefined {
  return bootstrap
    ? `${bootstrap.apiBase}/?token=${encodeURIComponent(bootstrap.token)}`
    : undefined;
}

/** Sends a file as the request body (for attachments); the answer is JSON. */
export async function apiUpload<T>(path: string, file: Blob, contentType: string): Promise<T> {
  const headers = new Headers({ "content-type": contentType });
  if (bootstrap) headers.set("x-pf-token", bootstrap.token);
  const response = await fetch(`${bootstrap?.apiBase ?? ""}/api${path}`, {
    method: "POST",
    headers,
    body: file,
  });
  if (!response.ok) {
    let message = `Upload failed (${response.status})`;
    let code = "request_failed";
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      if (body.error) code = body.error;
      if (body.message) message = body.message;
    } catch {
      // Not JSON.
    }
    throw new ApiError(response.status, code, message);
  }
  return (await response.json()) as T;
}

/** Fetches a file (an attachment) as a Blob, with the same authentication as other calls. */
export async function apiBlob(path: string): Promise<Blob> {
  const headers = new Headers();
  if (bootstrap) headers.set("x-pf-token", bootstrap.token);
  const response = await fetch(`${bootstrap?.apiBase ?? ""}/api${path}`, { headers });
  if (!response.ok)
    throw new ApiError(response.status, "request_failed", "Could not open the file.");
  return response.blob();
}
