/**
 * Anthropic Messages API adapter.
 *
 * Speaks the `/messages` wire format (streaming SSE) and translates both ways
 * between that format and the agent loop's OpenAI-shaped messages/tools, so
 * nothing above this file has to know about `tool_use` blocks or top-level
 * `system` prompts.
 *
 * Prompt caching: the request carries `cache_control` breakpoints on the
 * last tool definition, on the system prompt, and on the last message
 * block. The conversation prefix is append-only in the normal case — a
 * conversation's system prompt is held still, tools only grow when a
 * deferred schema loads — so each request reads the prefix the previous
 * one wrote and writes only its own tail. A prefix below the provider's
 * minimum cacheable size simply is not cached; it is never an error.
 * Cache usage (`cache_creation_input_tokens`, `cache_read_input_tokens`)
 * is parsed and surfaced separately from the uncached input count.
 */
import { ProviderError } from "./adapter.js";
import type { AdapterConfig, ChatAdapter, ChatOptions, ChatResponse, Usage } from "./adapter.js";
import type { ChatMessage, ContentPart, ToolCall } from "../types.js";
import { parseImageUrl } from "./image-part.js";
import { isAbortError, providerFailure, providerUnreachable } from "./retry.js";
import { effortParams } from "./effort.js";
import {
  MAX_TOOL_CALLS,
  asTokenCount,
  assertStreamText,
  assertToolArguments,
  readSseLines,
  truncatedStream,
} from "./stream.js";
import {
  judgeStreamEof,
  parseStreamTerminatorMode,
  toolArgumentsComplete,
} from "./stream-terminator.js";

/** Header value the Messages API requires. */
const ANTHROPIC_VERSION = "2023-06-01";

/** The Messages API refuses requests without an output cap. */
const DEFAULT_MAX_TOKENS = 4096;

/** An ephemeral prompt-cache breakpoint, as the Messages API spells it. */
interface CacheControl {
  type: "ephemeral";
}
const CACHE: CacheControl = { type: "ephemeral" };

/** Tool result / tool use content blocks we produce for the wire. */
interface TextBlock {
  type: "text";
  text: string;
  cache_control?: CacheControl;
}
interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
  cache_control?: CacheControl;
}
interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  cache_control?: CacheControl;
}
interface ImageBlock {
  type: "image";
  source:
    | { type: "base64"; media_type: string; data: string }
    | { type: "url"; url: string };
  cache_control?: CacheControl;
}
type OutgoingBlock = TextBlock | ToolUseBlock | ToolResultBlock | ImageBlock;

interface OutgoingMessage {
  role: "user" | "assistant";
  content: string | OutgoingBlock[];
}

/** One streamed tool_use block being accumulated. */
interface PendingToolBlock {
  id: string;
  name: string;
  json: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Tool-call arguments arrive as a JSON string. Empty means no arguments;
 * non-empty that does not parse as an object is a truncated stream, and
 * running the tool with invented `{}` arguments is worse than failing.
 */
function parseArguments(raw: string): Record<string, unknown> {
  if (raw.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProviderError(
      "anthropic",
      "anthropic tool call arguments were truncated mid-stream; the call was not run",
      null,
    );
  }
  const record = asRecord(parsed);
  if (record === null) {
    throw new ProviderError(
      "anthropic",
      "anthropic tool call arguments were not a JSON object; the call was not run",
      null,
    );
  }
  return record;
}

/** Map OpenAI function-tool definitions onto Anthropic `tools`. */
function mapTools(tools: unknown[] | undefined): Array<{
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  cache_control?: CacheControl;
}> | null {
  if (!tools || tools.length === 0) return null;
  const out: Array<{
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
    cache_control?: CacheControl;
  }> = [];
  for (const tool of tools) {
    const record = asRecord(tool);
    if (!record) continue;
    // OpenAI shape nests under `function`; accept a flat shape too.
    const fn = asRecord(record["function"]) ?? record;
    const name = asString(fn["name"]);
    if (!name) continue;
    out.push({
      name,
      description: asString(fn["description"]) ?? "",
      input_schema: asRecord(fn["parameters"]) ?? { type: "object", properties: {} },
    });
  }
  if (out.length === 0) return null;
  // The breakpoint on the last tool caches the whole tool list, which is
  // the first thing in the request and the part that changes least.
  const last = out[out.length - 1];
  if (last !== undefined) last.cache_control = CACHE;
  return out;
}

/**
 * Marks the last message's last block as a cache breakpoint, so the next
 * request reads this whole conversation prefix from cache and writes only
 * what it appends. A plain string message becomes a one-block message;
 * an empty one is left alone — there is nothing worth caching in it.
 */
function markLastMessage(messages: OutgoingMessage[]): void {
  const last = messages[messages.length - 1];
  if (last === undefined) return;
  if (typeof last.content === "string") {
    if (last.content === "") return;
    last.content = [{ type: "text", text: last.content, cache_control: CACHE }];
    return;
  }
  const block = last.content[last.content.length - 1];
  if (block !== undefined) block.cache_control = CACHE;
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
 * One message as Anthropic blocks: text stays text, an attached photo
 * becomes an `image` block (base64 or URL source), so the model sees the
 * photo instead of a placeholder word. A part neither form can carry is
 * dropped.
 */
function contentBlocks(content: string | ContentPart[] | null): OutgoingBlock[] {
  if (typeof content === "string" || content === null) {
    return content === null || content === "" ? [] : [{ type: "text", text: content }];
  }
  const blocks: OutgoingBlock[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text !== "") blocks.push({ type: "text", text: part.text });
      continue;
    }
    const image = parseImageUrl(part.image_url.url);
    if (image === null) continue;
    blocks.push({
      type: "image",
      source:
        image.kind === "base64"
          ? { type: "base64", media_type: image.mediaType, data: image.data }
          : { type: "url", url: image.url },
    });
  }
  return blocks;
}

/** Build the outbound `messages` array plus the lifted-out system prompt. */
function mapMessages(messages: ChatMessage[]): {
  system: string | null;
  messages: OutgoingMessage[];
} {
  const systemParts: string[] = [];
  const out: OutgoingMessage[] = [];

  for (const msg of messages) {
    const text = flattenContent(msg.content);

    if (msg.role === "system") {
      if (text !== "") systemParts.push(text);
      continue;
    }

    if (msg.role === "tool") {
      const block: ToolResultBlock = {
        type: "tool_result",
        tool_use_id: msg.tool_call_id ?? "",
        content: text,
      };
      // Parallel tool calls produce consecutive tool messages; Anthropic wants
      // them as several blocks inside one user turn.
      const last = out[out.length - 1];
      if (last && last.role === "user" && Array.isArray(last.content)) {
        const blocks = last.content;
        if (blocks.every((b) => b.type === "tool_result")) {
          blocks.push(block);
          continue;
        }
      }
      out.push({ role: "user", content: [block] });
      continue;
    }

    if (msg.role === "assistant") {
      const callBlocks: ToolUseBlock[] = [];
      for (const call of msg.tool_calls ?? []) {
        callBlocks.push({
          type: "tool_use",
          id: call.id,
          name: call.function.name,
          input: parseArguments(call.function.arguments),
        });
      }
      if (callBlocks.length === 0) {
        const blocks = contentBlocks(msg.content);
        const hasImage = blocks.some((block) => block.type === "image");
        out.push({ role: "assistant", content: hasImage ? blocks : text });
      } else {
        const blocks: OutgoingBlock[] = [...contentBlocks(msg.content), ...callBlocks];
        out.push({ role: "assistant", content: blocks });
      }
      continue;
    }

    // A photo rides as an image block next to its text; a plain string
    // message keeps the plain string shape it always had.
    const blocks = contentBlocks(msg.content);
    const hasImage = blocks.some((block) => block.type === "image");
    out.push({ role: "user", content: hasImage ? blocks : text });
  }

  return {
    system: systemParts.length > 0 ? systemParts.join("\n\n") : null,
    messages: out,
  };
}

/** Strip any trace of the key before an error message leaves this module. */
function redact(text: string, apiKey: string): string {
  if (apiKey === "") return text;
  return text.split(apiKey).join("[redacted]");
}

/**
 * Build an adapter for a single Anthropic configuration.
 *
 * The returned adapter streams text through `opts.onDelta` and returns the
 * assembled assistant message with any `tool_use` blocks converted back to
 * OpenAI-style tool calls.
 */
export function createAnthropicAdapter(cfg: AdapterConfig): ChatAdapter {
  const endpoint = cfg.baseUrl.replace(/\/+$/, "") + "/messages";

  return {
    id: "anthropic",

    async send(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResponse> {
      const { system, messages: wireMessages } = mapMessages(messages);
      const tools = mapTools(opts.tools);
      const effort = effortParams(cfg.providerId ?? "anthropic", cfg.model, opts.effort ?? "normal");

      // The Messages API refuses a thinking budget at or above `max_tokens`, so
      // the cap is lifted only as far as the budget requires. Without a budget
      // the caller's cap (or the adapter default) stands untouched.
      const thinking = effort["thinking"];
      const budget =
        typeof thinking === "object" && thinking !== null && !Array.isArray(thinking)
          ? asNumber((thinking as Record<string, unknown>)["budget_tokens"])
          : null;
      const requested = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
      const maxTokens = budget === null ? requested : Math.max(requested, budget + 1024);

      markLastMessage(wireMessages);
      const body: Record<string, unknown> = {
        model: cfg.model,
        max_tokens: maxTokens,
        stream: true,
        messages: wireMessages,
      };
      // The system prompt as a block, so it can carry a breakpoint: tools
      // plus system are the stable head of every request in a conversation.
      if (system !== null) {
        body["system"] = [{ type: "text", text: system, cache_control: CACHE }];
      }
      if (tools !== null) body["tools"] = tools;
      if (opts.temperature !== undefined) body["temperature"] = opts.temperature;
      // A thinking budget is Anthropic's spelling of effort; `normal` adds
      // nothing and leaves the model on its own default.
      Object.assign(body, effort);

      let res: Response;
      try {
        res = await fetch(endpoint, {
          method: "POST",
          signal: opts.signal,
          headers: {
            "content-type": "application/json",
            "anthropic-version": ANTHROPIC_VERSION,
            ...(cfg.apiKey !== "" ? { "x-api-key": cfg.apiKey } : {}),
          },
          body: JSON.stringify(body),
        });
      } catch (err: unknown) {
        if (isAbortError(err)) throw err;
        const reason = err instanceof Error ? err.message : "request failed";
        throw providerUnreachable("anthropic", redact(reason, cfg.apiKey));
      }

      if (!res.ok) {
        const raw = await res.text().catch(() => "");
        const detail = redact(raw.slice(0, 400), cfg.apiKey) || res.statusText;
        throw providerFailure("anthropic", res.status, detail, res.headers);
      }
      if (!res.body) {
        throw new ProviderError("anthropic", "anthropic returned an empty response body", null);
      }

      let content = "";
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;
      let cacheCreationTokens: number | null = null;
      let cacheReadTokens: number | null = null;
      /** Cache counts ride both message_start and message_delta usage. */
      const readCacheUsage = (usage: Record<string, unknown> | null): void => {
        if (usage === null) return;
        const creation = asTokenCount(usage["cache_creation_input_tokens"]) ?? null;
        if (creation !== null) cacheCreationTokens = creation;
        const read = asTokenCount(usage["cache_read_input_tokens"]) ?? null;
        if (read !== null) cacheReadTokens = read;
      };
      const toolBlocks = new Map<number, PendingToolBlock>();
      const toolOrder: number[] = [];
      let sawMessageStop = false;
      let sawChunk = false;
      let lostPayload = false;
      let reasoningChars = 0;

      const handleEvent = (payload: string): void => {
        if (payload === "" || payload === "[DONE]") return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(payload);
        } catch {
          // Same boundary as openai-compat: a malformed payload that was
          // carrying text or tool input is lost content in both modes.
          if (
            payload.includes('"text"') ||
            payload.includes("partial_json") ||
            payload.includes("tool_use")
          ) {
            lostPayload = true;
          }
          return;
        }
        const event = asRecord(parsed);
        if (!event) return;
        const type = asString(event["type"]);
        if (
          type === "message_start" ||
          type === "content_block_start" ||
          type === "content_block_delta" ||
          type === "message_delta"
        ) {
          sawChunk = true;
        }

        if (type === "message_start") {
          const message = asRecord(event["message"]);
          const usage = message ? asRecord(message["usage"]) : null;
          const input = usage ? (asTokenCount(usage["input_tokens"]) ?? null) : null;
          if (input !== null) inputTokens = input;
          readCacheUsage(usage);
          return;
        }

        if (type === "content_block_start") {
          const index = asNumber(event["index"]);
          const block = asRecord(event["content_block"]);
          if (index === null || !block) return;
          const blockType = asString(block["type"]);
          if (!Number.isSafeInteger(index) || index < 0 || index > 1024) return;
          if (blockType === "tool_use") {
            // A replayed start for the same block must not run the tool twice.
            if (toolBlocks.has(index)) return;
            if (toolBlocks.size >= MAX_TOOL_CALLS) {
              throw new ProviderError(
                "anthropic",
                `anthropic asked for more than ${String(MAX_TOOL_CALLS)} tool calls in one response; none were run`,
                null,
              );
            }
            const rawId = asString(block["id"]);
            const id =
              rawId !== null && rawId.length > 0 && rawId.length <= 512
                ? rawId
                : `call_${String(index)}`;
            const name = (asString(block["name"]) ?? "").slice(0, 512);
            const initial = asRecord(block["input"]);
            const json =
              initial && Object.keys(initial).length > 0 ? JSON.stringify(initial) : "";
            assertToolArguments("anthropic", json.length);
            toolBlocks.set(index, { id, name, json });
            toolOrder.push(index);
          } else if (blockType === "text") {
            const text = asString(block["text"]);
            if (text) {
              content += text;
              assertStreamText("anthropic", content.length);
              opts.onDelta?.(text);
            }
          }
          return;
        }

        if (type === "content_block_delta") {
          const index = asNumber(event["index"]);
          const delta = asRecord(event["delta"]);
          if (index === null || !delta) return;
          const deltaType = asString(delta["type"]);
          if (deltaType === "text_delta") {
            const text = asString(delta["text"]);
            if (text) {
              content += text;
              assertStreamText("anthropic", content.length);
              opts.onDelta?.(text);
            }
          } else if (deltaType === "thinking_delta") {
            // Shown to the owner, never kept in the message.
            const thinking = asString(delta["thinking"]);
            if (thinking) {
              reasoningChars += thinking.length;
              assertStreamText("anthropic", reasoningChars);
              opts.onReasoning?.(thinking);
            }
          } else if (deltaType === "input_json_delta") {
            const pending = toolBlocks.get(index);
            if (pending) {
              const partial = asString(delta["partial_json"]);
              if (partial) {
                pending.json += partial;
                assertToolArguments("anthropic", pending.json.length);
              }
            }
          }
          return;
        }

        if (type === "message_delta") {
          const usage = asRecord(event["usage"]);
          const output = usage ? (asTokenCount(usage["output_tokens"]) ?? null) : null;
          if (output !== null) outputTokens = output;
          readCacheUsage(usage);
          return;
        }

        if (type === "message_stop") {
          sawMessageStop = true;
          return;
        }

        if (type === "error") {
          const error = asRecord(event["error"]);
          const detail = error ? asString(error["message"]) : null;
          throw new ProviderError(
            "anthropic",
            redact(`stream error: ${detail ?? "unknown error"}`, cfg.apiKey),
            null,
          );
        }
      };

      await readSseLines("anthropic", res.body, (line) => {
        if (line.startsWith("data:")) handleEvent(line.slice(5).trim());
      });
      const verdict = judgeStreamEof(
        parseStreamTerminatorMode(cfg.streamTerminator),
        {
          finished: sawMessageStop,
          sawChunk,
          incompleteToolCall: [...toolBlocks.values()].some(
            (block) => block.name === "" || !toolArgumentsComplete(block.json),
          ),
          lostPayload,
        },
        "message_stop",
      );
      if (!verdict.ok) throw truncatedStream("anthropic", verdict.detail);

      const calls: ToolCall[] = [];
      for (const index of toolOrder) {
        const pending = toolBlocks.get(index);
        if (!pending) continue;
        calls.push({
          id: pending.id,
          type: "function",
          function: { name: pending.name, arguments: JSON.stringify(parseArguments(pending.json)) },
        });
      }

      const message: ChatMessage = {
        role: "assistant",
        content: content === "" ? null : content,
      };
      if (calls.length > 0) message.tool_calls = calls;

      const cacheFields = {
        ...(cacheCreationTokens !== null && cacheCreationTokens > 0
          ? { cacheCreationTokens }
          : {}),
        ...(cacheReadTokens !== null && cacheReadTokens > 0 ? { cacheReadTokens } : {}),
      };
      const usage: Usage | null =
        inputTokens !== null && outputTokens !== null
          ? { inputTokens, outputTokens, ...cacheFields }
          : inputTokens !== null
            ? { inputTokens, outputTokens: 0, ...cacheFields }
            : outputTokens !== null
              ? { inputTokens: 0, outputTokens, ...cacheFields }
              : null;

      return { message, usage };
    },
  };
}
