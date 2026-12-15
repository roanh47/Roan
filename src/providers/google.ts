/**
 * Google Gemini adapter: `POST {baseUrl}/models/{model}:streamGenerateContent?alt=sse`.
 *
 * Gemini's wire format differs from OpenAI's in three places this file bridges:
 * roles (`assistant` -> `model`), tool traffic (function declarations instead of
 * `tools`/`tool_calls`, function responses riding on a `user` turn) and the
 * system prompt (a top-level `systemInstruction` instead of a message).
 *
 * The key travels in `x-goog-api-key` and is never echoed into an error, a log
 * or a returned message.
 */
import type {
  AdapterConfig,
  ChatAdapter,
  ChatOptions,
  ChatResponse,
  Usage,
} from "./adapter.js";
import { ProviderError } from "./adapter.js";
import type { ChatMessage, ContentPart, ToolCall } from "../types.js";
import { effortParams } from "./effort.js";
import { parseImageUrl } from "./image-part.js";
import { findModel } from "./lookup.js";
import { isAbortError, providerFailure, providerUnreachable } from "./retry.js";
import {
  MAX_TOOL_CALLS,
  asTokenCount,
  assertStreamText,
  assertToolArguments,
  readSseLines,
  truncatedStream,
} from "./stream.js";
import { judgeStreamEof, parseStreamTerminatorMode } from "./stream-terminator.js";

/* ------------------------------------------------------------------ */
/* Wire shapes: only the fields this adapter reads or writes.          */
/* ------------------------------------------------------------------ */

interface GeminiPart {
  text?: string;
  /** True when this text part is a thought summary, not answer text. */
  thought?: boolean;
  inlineData?: { mimeType: string; data: string };
  fileData?: { fileUri: string };
  functionCall?: { name?: string; args?: unknown };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

interface GeminiCandidate {
  content?: { role?: string; parts?: GeminiPart[] };
  finishReason?: string;
}

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
}

interface GeminiChunk {
  candidates?: GeminiCandidate[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: GeminiUsageMetadata;
}

interface FunctionDeclaration {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Narrowing helpers (no `any`, no blind casts).                       */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Tool arguments arrive as a JSON string; Gemini wants an object. */
function parseToolArguments(raw: string): Record<string, unknown> {
  if (raw.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : { value: parsed };
  } catch {
    return {};
  }
}

/** OpenAI function-tool definitions -> Gemini function declarations. */
function toFunctionDeclarations(tools: unknown[] | undefined): FunctionDeclaration[] {
  const out: FunctionDeclaration[] = [];
  for (const tool of tools ?? []) {
    if (!isRecord(tool)) continue;
    const fn = tool["function"];
    if (!isRecord(fn)) continue;
    const name = asString(fn["name"]);
    if (name === undefined || name === "") continue;
    const decl: FunctionDeclaration = { name };
    const description = asString(fn["description"]);
    if (description !== undefined) decl.description = description;
    const parameters = fn["parameters"];
    if (isRecord(parameters)) decl.parameters = parameters;
    out.push(decl);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Message mapping (OpenAI-style history -> Gemini contents).           */
/* ------------------------------------------------------------------ */

interface MappedHistory {
  contents: GeminiContent[];
  systemInstruction?: { parts: { text: string }[] };
}

/** Text only, for the system prompt and tool results, which carry no pictures. */
function flattenContent(content: string | ContentPart[] | null): string {
  if (typeof content === "string" || content === null) return content ?? "";
  return content
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
}

/**
 * One message as Gemini parts: text stays text, an attached photo becomes
 * `inlineData` (base64) or `fileData` (a remote URL), so the model sees the
 * photo instead of a placeholder word. A part neither form can carry is
 * dropped.
 */
function contentParts(content: string | ContentPart[] | null): GeminiPart[] {
  if (typeof content === "string" || content === null) {
    return content === null || content === "" ? [] : [{ text: content }];
  }
  const parts: GeminiPart[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text !== "") parts.push({ text: part.text });
      continue;
    }
    const image = parseImageUrl(part.image_url.url);
    if (image === null) continue;
    parts.push(
      image.kind === "base64"
        ? { inlineData: { mimeType: image.mediaType, data: image.data } }
        : { fileData: { fileUri: image.url } },
    );
  }
  return parts;
}

function toContents(messages: ChatMessage[]): MappedHistory {
  const systemTexts: string[] = [];
  const contents: GeminiContent[] = [];
  // Consecutive `tool` messages belong to one user turn: Gemini expects every
  // functionResponse of a round trip to sit in the same content block.
  let lastWasToolResult = false;

  for (const msg of messages) {
    if (msg.role === "system") {
      const flat = flattenContent(msg.content);
      if (flat !== "") systemTexts.push(flat);
      lastWasToolResult = false;
      continue;
    }

    if (msg.role === "tool") {
      const part: GeminiPart = {
        functionResponse: {
          name: msg.name ?? "tool",
          response: { result: msg.content ?? "" },
        },
      };
      if (lastWasToolResult) {
        const last = contents[contents.length - 1];
        if (last !== undefined && last.role === "user") last.parts.push(part);
      } else {
        contents.push({ role: "user", parts: [part] });
        lastWasToolResult = true;
      }
      continue;
    }

    lastWasToolResult = false;

    if (msg.role === "user") {
      const parts = contentParts(msg.content);
      contents.push({ role: "user", parts: parts.length > 0 ? parts : [{ text: "" }] });
      continue;
    }

    // assistant
    const parts: GeminiPart[] = contentParts(msg.content);
    for (const call of msg.tool_calls ?? []) {
      parts.push({
        functionCall: {
          name: call.function.name,
          args: parseToolArguments(call.function.arguments),
        },
      });
    }
    // A model turn with neither text nor calls carries nothing Gemini accepts.
    if (parts.length === 0) continue;
    contents.push({ role: "model", parts });
  }

  const mapped: MappedHistory = { contents };
  if (systemTexts.length > 0) {
    mapped.systemInstruction = { parts: [{ text: systemTexts.join("\n\n") }] };
  }
  return mapped;
}

/* ------------------------------------------------------------------ */
/* Streaming state                                                     */
/* ------------------------------------------------------------------ */

interface StreamState {
  text: string;
  calls: ToolCall[];
  usage: Usage | null;
  blockReason: string | null;
  finishReason: string | null;
  /** A candidate said it finished (any finishReason, STOP included). */
  sawFinish: boolean;
  /** A well-formed chunk with a `candidates` array arrived. */
  sawChunk: boolean;
  /** A malformed payload carrying text or a function call was dropped. */
  lostPayload: boolean;
  reasoningChars: number;
}

interface StreamListeners {
  readonly onDelta?: ((text: string) => void) | undefined;
  readonly onReasoning?: ((text: string) => void) | undefined;
}

function handleChunk(chunk: GeminiChunk, state: StreamState, listeners: StreamListeners): void {
  // The chunk is typed, but the wire is not: every container is checked
  // before it is walked, so a malformed chunk is ignored or named, never
  // a TypeError out of the stream reader.
  const raw = chunk as unknown;
  if (!isRecord(raw)) return;
  const feedback = isRecord(raw["promptFeedback"]) ? raw["promptFeedback"] : null;
  const block = feedback === null ? undefined : asString(feedback["blockReason"]);
  if (block !== undefined && block !== "" && block !== "BLOCK_REASON_UNSPECIFIED") {
    state.blockReason = block.slice(0, 256);
  }

  const usage = isRecord(raw["usageMetadata"]) ? raw["usageMetadata"] : null;
  if (usage !== null) {
    const input = asTokenCount(usage["promptTokenCount"]);
    const output = asTokenCount(usage["candidatesTokenCount"]);
    if (input !== undefined || output !== undefined) {
      // Gemini repeats (and grows) the counters on every chunk; the last
      // non-decreasing value is the total for the call.
      state.usage = {
        inputTokens: Math.max(state.usage?.inputTokens ?? 0, input ?? 0),
        outputTokens: Math.max(state.usage?.outputTokens ?? 0, output ?? 0),
      };
    }
  }

  const candidates = raw["candidates"];
  if (!Array.isArray(candidates)) return;
  state.sawChunk = true;
  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    const finish = asString(candidate["finishReason"]);
    if (finish !== undefined && finish !== "" && finish !== "FINISH_REASON_UNSPECIFIED") {
      state.sawFinish = true;
      if (finish !== "STOP") state.finishReason = finish.slice(0, 256);
    }
    const content = isRecord(candidate["content"]) ? candidate["content"] : null;
    const parts = content?.["parts"];
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (!isRecord(part)) continue;
      const text = asString(part["text"]);
      if (text !== undefined && text !== "") {
        if (part["thought"] === true) {
          // A thought summary: shown to the owner as reasoning, never kept
          // in the answer and never sent back to the model.
          state.reasoningChars += text.length;
          assertStreamText("google", state.reasoningChars);
          listeners.onReasoning?.(text);
        } else {
          state.text += text;
          assertStreamText("google", state.text.length);
          listeners.onDelta?.(text);
        }
      }
      const call = part["functionCall"];
      if (call === undefined) continue;
      if (!isRecord(call)) continue;
      const name = asString(call["name"]);
      if (name === undefined || name === "" || name.length > 512) continue;
      if (state.calls.length >= MAX_TOOL_CALLS) {
        throw new ProviderError(
          "google",
          `google asked for more than ${String(MAX_TOOL_CALLS)} tool calls in one response; none were run`,
          null,
        );
      }
      const args = call["args"];
      if (args !== undefined && !isRecord(args)) {
        throw new ProviderError(
          "google",
          "google tool call arguments were not a JSON object; the call was not run",
          null,
        );
      }
      const serialised = JSON.stringify(args ?? {});
      assertToolArguments("google", serialised.length);
      // Arguments are already an object here, but the agent loop speaks the
      // OpenAI convention: a JSON string plus a stable call id.
      state.calls.push({
        id: `call_${String(state.calls.length)}`,
        type: "function",
        function: { name, arguments: serialised },
      });
    }
  }
}

/** Turns a safety stop into a readable note instead of an exception. */
function stopNote(state: StreamState): string {
  if (state.blockReason !== null) {
    return `[google: the prompt was blocked (blockReason=${state.blockReason})]`;
  }
  if (state.finishReason !== null) {
    return `[google: the response was stopped early (finishReason=${state.finishReason})]`;
  }
  return "";
}

/* ------------------------------------------------------------------ */
/* SSE plumbing                                                        */
/* ------------------------------------------------------------------ */

function parseEvent(payload: string, state: StreamState, listeners: StreamListeners): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    if (payload.includes('"text"') || payload.includes("functionCall")) {
      state.lostPayload = true;
    }
    return;
  }
  if (!isRecord(parsed)) return;
  handleChunk(parsed as GeminiChunk, state, listeners);
}

/** Keeps a key out of anything we surface, whatever the server echoed. */
function scrub(text: string, apiKey: string): string {
  if (apiKey === "") return text;
  return text.split(apiKey).join("[redacted]");
}

/**
 * Folds effort's `generationConfig` into the one we build.
 *
 * Effort is a nested object (`generationConfig.thinkingConfig.thinkingBudget`),
 * so assigning the top level would drop `maxOutputTokens` and `temperature`
 * that this turn already asked for. One level of nesting is merged; that is
 * exactly the depth Gemini's config has.
 */
function mergeGenerationConfig(
  generationConfig: Record<string, unknown>,
  params: Record<string, unknown>,
): void {
  const extra = params["generationConfig"];
  if (!isRecord(extra)) return;
  for (const [key, value] of Object.entries(extra)) {
    const current = generationConfig[key];
    generationConfig[key] = isRecord(current) && isRecord(value) ? { ...current, ...value } : value;
  }
}

/* ------------------------------------------------------------------ */
/* Adapter                                                             */
/* ------------------------------------------------------------------ */

export function createGoogleAdapter(cfg: AdapterConfig): ChatAdapter {
  const root = cfg.baseUrl.replace(/\/+$/, "");
  // Catalog ids may arrive pre-qualified as `models/<id>`; the path adds it.
  const model = cfg.model.replace(/^models\//, "");

  return {
    id: "google",

    async send(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResponse> {
      const history = toContents(messages);
      const declarations = toFunctionDeclarations(opts.tools);

      const generationConfig: Record<string, unknown> = {};
      if (opts.maxTokens !== undefined) generationConfig["maxOutputTokens"] = opts.maxTokens;
      if (opts.temperature !== undefined) generationConfig["temperature"] = opts.temperature;
      // Effort lands inside generationConfig, so it is merged rather than
      // spread over the body: the caps above must survive it.
      mergeGenerationConfig(
        generationConfig,
        effortParams(cfg.providerId ?? "google", cfg.model, opts.effort ?? "normal"),
      );
      // Thought summaries only stream when asked for. A caller listening for
      // reasoning is asking; a model the catalog marks non-reasoning would
      // reject the knob, so it is left alone.
      if (
        opts.onReasoning !== undefined &&
        findModel(cfg.providerId ?? "google", cfg.model)?.reasoning !== false
      ) {
        mergeGenerationConfig(generationConfig, {
          generationConfig: { thinkingConfig: { includeThoughts: true } },
        });
      }

      const body: Record<string, unknown> = { contents: history.contents };
      if (history.systemInstruction !== undefined) {
        body["systemInstruction"] = history.systemInstruction;
      }
      if (declarations.length > 0) {
        body["tools"] = [{ functionDeclarations: declarations }];
      }
      if (Object.keys(generationConfig).length > 0) {
        body["generationConfig"] = generationConfig;
      }

      const url = `${root}/models/${model}:streamGenerateContent?alt=sse`;
      let res: Response;
      try {
        res = await fetch(url, {
        method: "POST",
        signal: opts.signal,
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          ...(cfg.apiKey !== "" ? { "x-goog-api-key": cfg.apiKey } : {}),
        },
          body: JSON.stringify(body),
        });
      } catch (err: unknown) {
        if (isAbortError(err)) throw err;
        const reason = err instanceof Error ? err.message : "request failed";
        throw providerUnreachable("google", scrub(reason, cfg.apiKey));
      }

      if (!res.ok) {
        const raw = await res.text().catch(() => "");
        const detail = scrub(raw, cfg.apiKey).slice(0, 400) || res.statusText;
        throw providerFailure("google", res.status, detail, res.headers);
      }
      if (res.body === null) {
        throw new ProviderError("google", "google returned an empty body", res.status);
      }

      const state: StreamState = {
        text: "",
        calls: [],
        usage: null,
        blockReason: null,
        finishReason: null,
        sawFinish: false,
        sawChunk: false,
        lostPayload: false,
        reasoningChars: 0,
      };

      await readSseLines("google", res.body, (rawLine) => {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) return;
        const payload = line.slice(5).trim();
        if (payload === "" || payload === "[DONE]") return;
        parseEvent(payload, state, opts);
      });
      // A prompt block is a complete answer of its own kind; otherwise
      // the same terminator setting as the other adapters decides.
      if (state.blockReason === null) {
        const verdict = judgeStreamEof(
          parseStreamTerminatorMode(cfg.streamTerminator),
          {
            finished: state.sawFinish,
            sawChunk: state.sawChunk,
            // Function-call arguments arrive as whole objects here, so a
            // half-written call cannot exist to refuse.
            incompleteToolCall: false,
            lostPayload: state.lostPayload,
          },
          "finishReason",
        );
        if (!verdict.ok) throw truncatedStream("google", verdict.detail);
      }

      const note = stopNote(state);
      let content: string | null = state.text === "" ? null : state.text;
      if (note !== "") {
        content = content === null ? note : `${content}\n\n${note}`;
      }

      const message: ChatMessage = { role: "assistant", content };
      if (state.calls.length > 0) message.tool_calls = state.calls;

      return { message, usage: state.usage };
    },
  };
}
