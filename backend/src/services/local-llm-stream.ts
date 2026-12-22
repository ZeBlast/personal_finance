/**
 * Reading a streamed answer from a local OpenAI-compatible server (LM Studio, Ollama), so the chat
 * can show the words as they are written instead of after the whole answer is done.
 */

export interface StreamedToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface StreamedMessage {
  content: string;
  toolCalls: StreamedToolCall[];
}

interface ToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface ChunkDelta {
  content?: string | null;
  tool_calls?: ToolCallDelta[];
}

interface Chunk {
  choices?: Array<{ delta?: ChunkDelta; message?: ChunkDelta }>;
  error?: { message?: string };
}

/**
 * Puts the pieces of one streamed answer back together. Text arrives a few characters at a time;
 * a tool call arrives as its name and then its arguments in fragments, keyed by index.
 */
export class StreamAssembler {
  private content = "";
  private readonly calls = new Map<number, StreamedToolCall>();
  error: string | null = null;

  /** Adds one `data:` payload. Returns the text added, if any. */
  add(payload: string): string {
    if (payload === "[DONE]") return "";
    let chunk: Chunk;
    try {
      chunk = JSON.parse(payload) as Chunk;
    } catch {
      return "";
    }
    if (chunk.error?.message) this.error = chunk.error.message;
    const delta = chunk.choices?.[0]?.delta ?? chunk.choices?.[0]?.message;
    if (!delta) return "";
    for (const part of delta.tool_calls ?? []) {
      const index = part.index ?? this.calls.size;
      const call = this.calls.get(index) ?? {
        id: "",
        type: "function" as const,
        function: { name: "", arguments: "" },
      };
      if (part.id) call.id = part.id;
      if (part.function?.name) call.function.name += part.function.name;
      if (part.function?.arguments) call.function.arguments += part.function.arguments;
      this.calls.set(index, call);
    }
    const text = typeof delta.content === "string" ? delta.content : "";
    this.content += text;
    return text;
  }

  result(): StreamedMessage {
    const toolCalls = [...this.calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => ({ ...call, id: call.id || `call_${index}` }))
      .filter((call) => call.function.name !== "");
    return { content: this.content, toolCalls };
  }
}

/**
 * Reads a server-sent-events body, handing each `data:` payload to `onData` as it arrives.
 * Lines may be split across network chunks, so the unfinished tail waits for the next chunk.
 */
export async function readEventStream(
  body: ReadableStream<Uint8Array>,
  onData: (payload: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const flushLine = (line: string) => {
    const trimmed = line.replace(/\r$/, "");
    if (trimmed.startsWith("data:")) onData(trimmed.slice(5).trimStart());
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      flushLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer) flushLine(buffer);
}

/**
 * The answer without the model's private reasoning. Some models (Qwen, DeepSeek and others) write
 * it into the answer between <think> tags; an unclosed tag means the reasoning is still going, so
 * nothing after it is shown yet.
 */
export function visibleText(raw: string): string {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/g, "");
  const open = text.indexOf("<think>");
  if (open !== -1) text = text.slice(0, open);
  // A model that starts mid-reasoning sends only the closing tag.
  const close = text.lastIndexOf("</think>");
  if (close !== -1) text = text.slice(close + "</think>".length);
  return text.replace(/^\s+/, "");
}
