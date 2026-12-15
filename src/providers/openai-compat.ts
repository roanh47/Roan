/**
 * The OpenAI-compatible streaming adapter: `POST {baseUrl}/chat/completions`
 * with `stream: true`, reassembling SSE deltas into one assistant message.
 * Works with OpenAI, LM Studio, opencode-go and anything with the same shape.
 *
 * This is what `src/provider.ts` used to do inline; that file is now a thin
 * delegation shim so existing callers keep working.
 */
import { randomUUID } from "node:crypto";
import type { ChatMessage, ToolCall } from "../types.js";
import {
  ProviderError,
  type AdapterConfig,
  type ChatAdapter,
  type ChatOptions,
  type ChatResponse,
  type ProviderConfig,
  type Usage,
} from "./adapter.js";
import { effortParams } from "./effort.js";
import { isAbortError, providerFailure, providerUnreachable } from "./retry.js";
import { redact } from "../protocol/redact.js";
import {
  MAX_TOOL_CALLS,
  asString,
  asTokenCount,
  assertStreamText,
  assertToolArguments,
  isRecord,
  readSseLines,
  truncatedStream,
} from "./stream.js";
import {
  judgeStreamEof,
  parseStreamTerminatorMode,
  toolArgumentsComplete,
} from "./stream-terminator.js";

/** `id` of this adapter; names the wire protocol, not the vendor. */
const ADAPTER_ID = "openai-compat";

/** Fallback error text budget, matching the pre-adapter behaviour. */
const BODY_PREVIEW = 400;

/**
 * One session id per process, sent to opencode's gateway. Without it the request
 * is refused with `MissingSessionID` — the id is what lets their router keep a
 * conversation together, and it never leaves this machine otherwise.
 */
const openCodeSession = randomUUID();


/** What a caller wants to hear while the answer streams. */
interface StreamListeners {
  readonly onDelta: ((text: string) => void) | undefined;
  readonly onReasoning: ((text: string) => void) | undefined;
}


/** Mutable accumulator for one streamed answer. */
export interface Stream {
  content: string;
  /** Keyed by `index` so fragments that arrive out of order still merge. */
  calls: Map<number, ToolCall>;
  usage: Usage | null;
  /** The stream said it was done: `[DONE]` or a finish_reason. */
  finished?: boolean;
  /** A well-formed chunk with a `choices` array arrived. */
  sawChunk?: boolean;
  /** A malformed payload carrying content or tool calls was dropped. */
  lostPayload?: boolean;
  /** Reasoning characters seen, for the stream bound. */
  reasoningChars?: number;
}

/** Joins a base URL and the completions path without doubling slashes. */
function endpoint(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "") + "/chat/completions";
}

/** Withdraws the `usage` object of one chunk into the accumulator, if present. */
function applyUsage(state: Stream, usage: unknown): void {
  if (!isRecord(usage)) return;
  const input = asTokenCount(usage["prompt_tokens"]) ?? state.usage?.inputTokens;
  const output = asTokenCount(usage["completion_tokens"]) ?? state.usage?.outputTokens;
  if (input === undefined && output === undefined) return;
  state.usage = { inputTokens: input ?? 0, outputTokens: output ?? 0 };
}

/**
 * Folds one `data:` payload into the accumulator.
 *
 * Every field is shape-checked: a malformed chunk is ignored, never a
 * TypeError escaping the stream reader (`null`, `tool_calls: {}` and
 * `tool_calls: [null]` all used to throw). An `error` chunk and a stream
 * past its bounds are `ProviderError`s — the turn fails by name instead
 * of storing a partial answer or running a half-written tool call.
 */
export function applyPayload(state: Stream, payload: string, listeners: StreamListeners): void {
  let chunk: unknown;
  try {
    chunk = JSON.parse(payload);
  } catch {
    // A truncated finish chunk is the malformation lenient mode exists
    // for; a truncated chunk that was carrying the answer is lost text
    // and stays a failure in both modes (see stream-terminator.ts).
    if (
      payload.includes('"content"') ||
      payload.includes('"tool_calls"') ||
      payload.includes('"reasoning')
    ) {
      state.lostPayload = true;
    }
    return;
  }
  if (!isRecord(chunk)) return;

  if (isRecord(chunk["error"])) {
    const detail = asString(chunk["error"]["message"]) ?? "unknown stream error";
    throw new ProviderError(ADAPTER_ID, `stream error: ${detail.slice(0, 400)}`, null);
  }

  applyUsage(state, chunk["usage"]);

  const choices = chunk["choices"];
  if (!Array.isArray(choices)) return;
  state.sawChunk = true;
  const first: unknown = choices[0];
  if (!isRecord(first)) return;
  if (typeof first["finish_reason"] === "string" && first["finish_reason"] !== "") {
    state.finished = true;
  }
  const delta = first["delta"];
  if (!isRecord(delta)) return;

  // Reasoning is handed on and deliberately not kept in the message: it is
  // for the owner to read, and is never sent back as part of the answer.
  const reasoning = asString(delta["reasoning_content"]) ?? asString(delta["reasoning"]);
  if (reasoning !== undefined && reasoning.length > 0) {
    state.reasoningChars = (state.reasoningChars ?? 0) + reasoning.length;
    assertStreamText(ADAPTER_ID, state.reasoningChars);
    listeners.onReasoning?.(reasoning);
  }

  const content = asString(delta["content"]);
  if (content !== undefined && content.length > 0) {
    state.content += content;
    assertStreamText(ADAPTER_ID, state.content.length);
    listeners.onDelta?.(content);
  }

  const toolCalls = delta["tool_calls"];
  if (!Array.isArray(toolCalls)) return;
  for (const rawCall of toolCalls) {
    if (!isRecord(rawCall)) continue;
    const index = rawCall["index"];
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || index > 1024) {
      continue;
    }
    let slot = state.calls.get(index);
    if (!slot) {
      if (state.calls.size >= MAX_TOOL_CALLS) {
        throw new ProviderError(
          ADAPTER_ID,
          `provider asked for more than ${String(MAX_TOOL_CALLS)} tool calls in one response; none were run`,
          null,
        );
      }
      slot = { id: "", type: "function", function: { name: "", arguments: "" } };
      state.calls.set(index, slot);
    }
    const id = asString(rawCall["id"]);
    if (id !== undefined && id.length > 0 && id.length <= 512) slot.id = id;
    const fn = rawCall["function"];
    if (!isRecord(fn)) continue;
    const name = asString(fn["name"]);
    if (name !== undefined) {
      slot.function.name += name;
      if (slot.function.name.length > 512) {
        throw new ProviderError(ADAPTER_ID, "provider tool call name is implausibly long", null);
      }
    }
    const args = asString(fn["arguments"]);
    if (args !== undefined) {
      slot.function.arguments += args;
      assertToolArguments(ADAPTER_ID, slot.function.arguments.length);
    }
  }
}

/** Consumes one SSE line; non-`data:` lines and `[DONE]` are skipped. */
function applyLine(
  state: Stream,
  line: string,
  listeners: StreamListeners,
  lenient: boolean,
): void {
  if (!line.startsWith("data:")) return;
  const payload = line.slice(5).trim();
  if (payload === "") return;
  // Strict wants the terminator spelled as the protocol spells it;
  // lenient also accepts a server that lower-cases it.
  if (payload === "[DONE]" || (lenient && payload.toLowerCase() === "[done]")) {
    state.finished = true;
    return;
  }
  applyPayload(state, payload, listeners);
}

/** Turns the accumulated state into the single assistant message. */
function toMessage(state: Stream): ChatMessage {
  const message: ChatMessage = {
    role: "assistant",
    content: state.content === "" ? null : state.content,
  };
  if (state.calls.size > 0) {
    message.tool_calls = [...state.calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call], i) => ({ ...call, id: call.id || `call_${i}_${Date.now()}` }));
  }
  return message;
}

/** Builds the request body, omitting knobs the caller did not set. */
function requestBody(
  cfg: AdapterConfig,
  messages: ChatMessage[],
  opts: ChatOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = { model: cfg.model, messages, stream: true };
  if (opts.tools && opts.tools.length > 0) {
    body.tools = opts.tools;
    body.tool_choice = "auto";
  }
  if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
  if (opts.temperature !== undefined) body.temperature = opts.temperature;
  // `normal` (the default) yields `{}` and changes nothing. The provider id
  // comes from `createAdapter`; without one the protocol name stands in.
  Object.assign(body, effortParams(cfg.providerId ?? ADAPTER_ID, cfg.model, opts.effort ?? "normal"));
  return body;
}

/**
 * Streams one completion and returns the assistant message plus usage.
 *
 * Usage is only reported when a chunk actually carries it, which most
 * providers do on the final chunk (OpenAI needs `stream_options.include_usage`,
 * so it usually reports `null` here).
 */
export function createOpenAiCompatAdapter(cfg: AdapterConfig): ChatAdapter {
  return {
    id: ADAPTER_ID,
    async send(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResponse> {
      let res: Response;
      try {
        res = await fetch(endpoint(cfg.baseUrl), {
        method: "POST",
        signal: opts.signal,
        headers: {
          "content-type": "application/json",
          ...(cfg.headers ?? {}),
          // opencode's gateway refuses a request without a session header, and
          // a stable id per process is enough for it to route the turn.
          ...(cfg.baseUrl.includes("opencode.ai") ? { "x-opencode-session": openCodeSession } : {}),
          ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
        },
          body: JSON.stringify(requestBody(cfg, messages, opts)),
        });
      } catch (err: unknown) {
        if (isAbortError(err)) throw err;
        const reason = err instanceof Error ? err.message : "request failed";
        throw providerUnreachable(cfg.providerId ?? ADAPTER_ID, reason);
      }

      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => "");
        // The provider's words can echo the key back; scrub the literal
        // key and the known credential shapes before this becomes an
        // error event in the chain (anthropic/google already did).
        const detail = text.slice(0, BODY_PREVIEW) || res.statusText;
        const scrubbed = redact(
          cfg.apiKey ? detail.split(cfg.apiKey).join("[redacted]") : detail,
          { home: "" },
        );
        throw providerFailure(ADAPTER_ID, res.status, scrubbed, res.headers);
      }

      const state: Stream = { content: "", calls: new Map(), usage: null };
      const listeners: StreamListeners = { onDelta: opts.onDelta, onReasoning: opts.onReasoning };
      const mode = parseStreamTerminatorMode(cfg.streamTerminator);
      await readSseLines(ADAPTER_ID, res.body, (line) =>
        applyLine(state, line, listeners, mode === "lenient"),
      );
      // The body ended cleanly (a transport failure throws inside the
      // reader, in both modes). Whether that counts as completion is
      // the per-provider terminator setting; strict is the default.
      const verdict = judgeStreamEof(
        mode,
        {
          finished: state.finished === true,
          sawChunk: state.sawChunk === true,
          incompleteToolCall: [...state.calls.values()].some(
            (call) =>
              call.function.name === "" || !toolArgumentsComplete(call.function.arguments),
          ),
          lostPayload: state.lostPayload === true,
        },
        "[DONE] and no finish_reason",
      );
      if (!verdict.ok) throw truncatedStream(ADAPTER_ID, verdict.detail);
      return { message: toMessage(state), usage: state.usage };
    },
  };
}

/**
 * Backwards-compatible wrapper: same call shape and return value as the old
 * `src/provider.ts#chat`, now backed by the adapter.
 */
export async function chat(
  cfg: ProviderConfig,
  messages: ChatMessage[],
  opts: ChatOptions = {},
): Promise<ChatMessage> {
  try {
    const response = await createOpenAiCompatAdapter(cfg).send(messages, opts);
    return response.message;
  } catch (err) {
    // Old callers expect a plain Error with the same text, not ProviderError.
    if (err instanceof ProviderError) throw new Error(err.message);
    throw err;
  }
}
