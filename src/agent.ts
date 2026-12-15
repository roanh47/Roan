import { type ProviderConfig } from "./provider.js";
import { createAdapter, isSupported } from "./providers/factory.js";
import { createOpenAiCompatAdapter } from "./providers/openai-compat.js";
import type { ChatAdapter } from "./providers/adapter.js";
import type { EffortLevel } from "./providers/effort.js";
import { sessionTotal, type TokenUsage } from "./usage.js";
import { toToolSpecs } from "./tools.js";
import {
  createDeferredSurface,
  surfaceFor,
  type DeferredSurface,
} from "./tools/tool-search.js";
import { compressForOverflow, isContextOverflow } from "./context/overflow.js";
import { clearOldToolResults } from "./context/tool-clearing.js";
import { withRetry } from "./providers/retry.js";
import type {
  AgentEvent,
  ChatMessage,
  ContentPart,
  Tool,
  ToolApp,
  ToolContext,
  TurnEndReason,
} from "./types.js";

/** How often one request is tried when the provider is busy or briefly gone. */
export const DEFAULT_RETRY_ATTEMPTS = 3;

/** How long a provider may stay silent before the turn is considered dead. */
export const DEFAULT_STALL_TIMEOUT_MS = 120_000;

/**
 * Sent once when the model answered with nothing. It names the failure instead
 * of hinting at it: a model that returned no text after a tool round tends to
 * repeat the silence unless the next request says what was missing.
 */
export const EMPTY_RETRY_PROMPT =
  "Your previous reply was empty. Answer now in text: no tool call, and no empty message.";

/**
 * The provider produced nothing for longer than the stall deadline. Not a
 * provider error and not the owner's abort: a third way for a turn to die,
 * and the only one where waiting longer would help nobody.
 */
export class TurnStallError extends Error {
  constructor(timeoutMs: number) {
    super(`the model produced nothing for ${String(timeoutMs)}ms; the turn was aborted`);
    this.name = "TurnStallError";
  }
}

export interface AgentOptions {
  provider: ProviderConfig;
  /**
   * A second provider configuration, tried once when a request to the first
   * fails before it produced anything. The rest of the turn stays on it.
   */
  fallback?: ProviderConfig;
  tools: Tool[];
  systemPrompt: string;
  cwd: string;
  maxSteps?: number;
  /** Earlier turns, replayed from the chain. The system prompt is added here. */
  history?: ChatMessage[];
  /**
   * How hard the model should think this turn. Passed to every request of the
   * turn; `normal` is the provider's own default and sends nothing.
   */
  effort?: EffortLevel;
  /**
   * Tools the model may not call this turn, mapped to a sentence saying why.
   * A hallucinated call is answered with that sentence instead of "unknown
   * tool", so the transcript explains the mode rather than sounding broken.
   */
  refusedTools?: ReadonlyMap<string, string>;
  /**
   * Called with the live message list immediately before every request. The
   * turn runner uses it to append a steer the owner sent mid-turn; the loop
   * checks the role invariant right after, so a hook that appends in the wrong
   * place fails loudly instead of sending a request a provider would reject.
   */
  onBeforeRequest?: (messages: ChatMessage[]) => void;
  onEvent?: (event: AgentEvent) => void;
  signal?: AbortSignal;
  /** How often one request is tried when the provider is busy. Default 3. */
  retryAttempts?: number;
  /** Waits between tries; a test passes one that does not really wait. */
  retrySleep?: (ms: number) => Promise<void>;
  /**
   * How long one request may go without a single delta before the turn is
   * aborted as stalled. The deadline re-arms on every delta, so a slow stream
   * that keeps talking is never cut; only silence counts. Omitted (or
   * non-positive) means no watchdog.
   */
  stallTimeoutMs?: number;
}

/**
 * Picks the adapter for the configured provider.
 *
 * A provider id the catalog knows gets the adapter its protocol deserves;
 * anything else — a custom URL, a local server, a config from before the id
 * existed — speaks the OpenAI shape, which is what this loop has always
 * assumed. The id is dropped on that path: an unknown id would only make
 * `effortParams` refuse to say anything.
 */
export function buildAdapter(provider: ProviderConfig): ChatAdapter {
  if (provider.providerId !== undefined && isSupported(provider.providerId)) {
    return createAdapter(provider.providerId, provider);
  }
  return createOpenAiCompatAdapter({
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    model: provider.model,
    ...(provider.headers !== undefined ? { headers: provider.headers } : {}),
    ...(provider.streamTerminator !== undefined
      ? { streamTerminator: provider.streamTerminator }
      : {}),
  });
}

/**
 * One message's content as parts, so two owner messages can be folded into
 * one without dropping a photo that rode along.
 */
function toParts(content: ChatMessage["content"]): ContentPart[] {
  if (typeof content === "string") {
    return content.length === 0 ? [] : [{ type: "text", text: content }];
  }
  return content ?? [];
}

/** Folds two adjacent owner messages into the first, keeping both texts. */
function foldUserMessages(first: ChatMessage, second: ChatMessage): ChatMessage {
  if (typeof first.content === "string" && typeof second.content === "string") {
    const joined = [first.content, second.content].filter((text) => text.length > 0).join("\n\n");
    return { ...first, content: joined };
  }
  return { ...first, content: [...toParts(first.content), ...toParts(second.content)] };
}

/**
 * Replayed history can hold two owner messages in a row: a steer recorded by a
 * turn that then failed is one. A provider treats such a run as a single
 * block, so it is folded here — the chat the model sees keeps the same
 * alternation the live flow enforces.
 */
function normalizeHistory(history: readonly ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const message of history) {
    const last = out[out.length - 1];
    if (last !== undefined && last.role === "user" && message.role === "user") {
      out[out.length - 1] = foldUserMessages(last, message);
      continue;
    }
    out.push({ ...message });
  }
  return out;
}

/** A tool round whose results are not all in yet. */
interface OpenRound {
  readonly index: number;
  readonly pending: Set<string>;
}

/**
 * The shape rule every provider agrees on: user and assistant alternate, and a
 * tool round is never interrupted. A user message may follow tool results
 * (that is where a steer lands) but never another user message, and never an
 * assistant call whose results are still outstanding.
 *
 * One pair is inherited rather than created: the chain records the owner's
 * question before the turn starts, so replayed history can already end with
 * the very text the live turn carries. `inheritedUserPair` names that live
 * message when it repeats the history's last user message, and only that pair
 * is allowed — a turn without a steer must send exactly what it always did.
 *
 * Replayed tool results without their call block are tolerated — the chain
 * stores results, not call ids that no longer exist — so the check is about
 * what the live loop can get wrong, not about rewriting history.
 */
function assertAlternating(messages: readonly ChatMessage[], inheritedUserPair = -1): void {
  let open: OpenRound | null = null;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message === undefined) continue;

    if (open !== null) {
      if (message.role !== "tool") {
        throw new Error(
          `agent: a ${message.role} message at index ${String(i)} interrupts the tool round opened at index ${String(open.index)}; a steer lands after the tool results`,
        );
      }
      if (message.tool_call_id !== undefined) open.pending.delete(message.tool_call_id);
      if (open.pending.size === 0) open = null;
      continue;
    }

    if (message.role === "user" && messages[i - 1]?.role === "user" && i !== inheritedUserPair) {
      throw new Error(
        `agent: two user messages in a row at index ${String(i)}; a steer can only be appended after tool results`,
      );
    }
    if (message.role === "assistant" && (message.tool_calls?.length ?? 0) > 0) {
      open = { index: i, pending: new Set(message.tool_calls?.map((call) => call.id) ?? []) };
    }
  }
  if (open !== null) {
    throw new Error(
      `agent: the tool round opened at index ${String(open.index)} is missing results for ${[...open.pending].join(", ")}`,
    );
  }
}

/** Tool calls one response may ask for; adapters enforce the same bound. */
const MAX_CALLS_PER_RESPONSE = 64;

/**
 * A reply's tool calls, made safe to execute: entries that are not shaped
 * like calls are dropped, ids are made unique (a duplicate id would make
 * two results answer one call and wedge the transcript invariant), and
 * the count is bounded so one response cannot queue unbounded work.
 * The reply stored in the transcript carries the normalised list, so
 * what the model sees next round is exactly what ran.
 */
function normaliseCalls(raw: ChatMessage["tool_calls"]): NonNullable<ChatMessage["tool_calls"]> {
  if (!Array.isArray(raw)) return [];
  const out: NonNullable<ChatMessage["tool_calls"]> = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= MAX_CALLS_PER_RESPONSE) break;
    if (typeof entry !== "object" || entry === null) continue;
    const fn: unknown = entry.function;
    if (typeof fn !== "object" || fn === null) continue;
    const name = (fn as Record<string, unknown>)["name"];
    const args = (fn as Record<string, unknown>)["arguments"];
    if (typeof name !== "string" || name.length === 0) continue;
    let id = typeof entry.id === "string" && entry.id.length > 0 ? entry.id : `call_${String(out.length)}`;
    if (seen.has(id)) id = `${id}_${String(out.length)}`;
    seen.add(id);
    out.push({
      id,
      type: "function",
      function: {
        name: name.slice(0, 512),
        arguments: typeof args === "string" ? args : "",
      },
    });
  }
  return out;
}

/**
 * The agent loop: model → tool → model, until the model is done or the step budget runs out.
 * Knows nothing about the UI; everything goes through onEvent, so the app and the daemon
 * share the same core.
 */
export class Agent {
  private messages: ChatMessage[] = [];
  private readonly maxSteps: number;
  /** One adapter per agent: the provider family cannot change mid-turn. */
  private adapter: ChatAdapter;
  /** The adapter to switch to when the first one fails; used at most once. */
  private spare: ChatAdapter | null;
  /** The model answering now; the fallback's once the turn switched to it. */
  private currentModel: string;
  /** The catalog provider answering now; the fallback's after a switch. */
  private currentProviderId: string | undefined;
  /** Every count the provider disclosed this turn, one entry per request. */
  private readonly usages: TokenUsage[] = [];
  /**
   * The deferred-schema view of this turn's tools, when there are enough of
   * them to defer. The turn runner may have built it (so its `tool_search`
   * passes the guard); otherwise the loop builds its own, which is how a
   * Mini Roan gets the same behaviour.
   */
  private readonly surface: DeferredSurface | null;
  /** The tools the loop may actually call: the offered set plus tool_search. */
  private readonly effectiveTools: Tool[];

  constructor(private readonly opts: AgentOptions) {
    // A NaN or absurd budget must not turn the loop unbounded: NaN never
    // compares >= steps, so a model that keeps calling tools would spin
    // for ever on a corrupt setting.
    const wanted = opts.maxSteps ?? 24;
    this.maxSteps =
      Number.isFinite(wanted) && wanted >= 1 ? Math.min(Math.floor(wanted), 1_000) : 24;
    this.adapter = buildAdapter(opts.provider);
    this.spare = opts.fallback !== undefined ? buildAdapter(opts.fallback) : null;
    this.currentModel = opts.provider.model;
    this.currentProviderId = opts.provider.providerId;
    const search = opts.tools.find((tool) => tool.name === "tool_search");
    const bound = search === undefined ? undefined : surfaceFor(search);
    const surface = bound ?? createDeferredSurface(opts.tools);
    this.surface = surface.active ? surface : null;
    if (this.surface !== null) {
      this.surface.setOffered(new Set([...opts.tools.map((tool) => tool.name), "tool_search"]));
      this.effectiveTools =
        search === undefined ? [...opts.tools, this.surface.tool] : [...opts.tools];
    } else {
      this.effectiveTools = opts.tools;
    }
    this.messages.push({ role: "system", content: opts.systemPrompt });
    if (opts.history) this.messages.push(...normalizeHistory(opts.history));
  }

  get history(): ChatMessage[] {
    return this.messages;
  }

  /**
   * What this turn cost, as the provider reported it: one sum over every
   * request in the loop, or `null` when no request disclosed usage. A provider
   * that reports nothing is not an error; it just leaves the field empty.
   */
  get usage(): TokenUsage | null {
    return this.usages.length === 0 ? null : sessionTotal(this.usages);
  }

  /** Which model is answering — what a turn's cost must be priced against. */
  get model(): string {
    return this.currentModel;
  }

  /** Which provider is answering, for pricing a cross-provider fallback. */
  get providerId(): string | undefined {
    return this.currentProviderId;
  }

  async send(
    userText: string,
    image?: { mime: string; data: string } | readonly { mime: string; data: string }[],
  ): Promise<string> {
    // Images ride along on the live message only: the history stays text,
    // so an old photo never taxes a new turn. One image or several — the
    // single-object form is what callers sent before multi-photo.
    const images = image === undefined ? [] : Array.isArray(image) ? image : [image];
    this.messages.push({
      role: "user",
      content:
        images.length > 0
          ? [
              { type: "text", text: userText },
              ...images.map((entry) => ({
                type: "image_url" as const,
                image_url: { url: `data:${entry.mime};base64,${entry.data}` },
              })),
            ]
          : userText,
    });
    const emit = this.opts.onEvent ?? (() => {});
    // Recomputed per request below: loading a deferred schema changes the
    // tool list of the next request, not just the tool_search result.
    const specsNow = (): unknown[] =>
      this.surface !== null ? this.surface.specs() : toToolSpecs(this.effectiveTools);
    // The chain already holds the owner's question when the turn starts, so
    // the replayed history may end with the same message this send() just
    // added. That one pair is inherited; naming it keeps the invariant strict
    // everywhere the loop and a steer can actually add a message.
    const live = this.messages.length - 1;
    const inheritedUserPair = this.messages[live - 1]?.role === "user" ? live : -1;
    let steps = 0;
    let lastText = "";
    let reason: TurnEndReason = "completed";
    // The request after the budget has run out: tools are withheld, so the
    // model has one chance to say in words what it was doing. It is one call,
    // never another round — `grace` bounds the loop to a single retry.
    let grace = false;
    // Both recoveries happen at most once per turn: a provider that keeps
    // rejecting or keeps answering with nothing must end the turn, not spin.
    let overflowRetried = false;
    let emptyRetried = false;

    for (;;) {
      // The interrupt gate. Checked before every request, so a turn the owner
      // stopped sends nothing new; a stop that lands mid-stream is caught by
      // the request below and lands on the same reason.
      if (this.aborted()) {
        reason = "interrupted";
        break;
      }
      const atBudget = steps >= this.maxSteps;
      if (atBudget && grace) {
        reason = "budget";
        break;
      }
      grace = atBudget;
      steps++;

      let reply: ChatMessage;
      try {
        // The hook is the one seam a steer enters through. It runs before the
        // invariant check, so text appended at the wrong point is refused here
        // rather than by the provider halfway through the turn.
        this.opts.onBeforeRequest?.(this.messages);
        // A long turn sheds its oldest tool output before it hits the window,
        // instead of waiting for the provider to refuse the request.
        const lighter = clearOldToolResults(this.messages);
        if (lighter !== null) this.messages = lighter;
        assertAlternating(this.messages, inheritedUserPair);
        let streamed = false;
        // The grace call is the last request of the turn: it carries no tools,
        // so the model has to answer in words instead of asking for one more.
        const toolsForCall = atBudget ? [] : specsNow();
        const request = (adapter: ChatAdapter) =>
          this.ask(adapter, toolsForCall, emit, () => {
            streamed = true;
          });
        let response: Awaited<ReturnType<ChatAdapter["send"]>>;
        try {
          response = await this.withPatience(() => request(this.adapter), () => streamed);
        } catch (err) {
          // One second chance, on the fallback model: only when the owner did
          // not stop the turn and nothing of the answer was shown yet, so a
          // retry can never print the same words twice.
          const spare = this.spare;
          if (spare === null || streamed || this.opts.signal?.aborted === true) throw err;
          this.adapter = spare;
          this.spare = null;
          if (this.opts.fallback !== undefined) {
            this.currentModel = this.opts.fallback.model;
            this.currentProviderId = this.opts.fallback.providerId;
          }
          response = await request(spare);
        }

        reply = response.message;
        // A turn is several requests; each one's usage counts towards it. A
        // provider that reports none simply adds nothing.
        if (response.usage !== null) {
          this.usages.push({
            input: response.usage.inputTokens,
            output: response.usage.outputTokens,
            ...(response.usage.cacheCreationTokens !== undefined
              ? { cacheCreation: response.usage.cacheCreationTokens }
              : {}),
            ...(response.usage.cacheReadTokens !== undefined
              ? { cacheRead: response.usage.cacheReadTokens }
              : {}),
          });
        }
      } catch (err) {
        // The owner's stop is not a provider failure, whichever way it
        // surfaced; it ends the turn without an error of its own here.
        if (this.aborted()) {
          reason = "interrupted";
          break;
        }
        // A window rejection is about the transcript, not the provider: shrink
        // what every request re-sends and ask once more. When nothing can
        // shrink, resending would fail identically — say so and stop.
        if (isContextOverflow(err)) {
          const shrunk = overflowRetried ? null : compressForOverflow(this.messages);
          if (shrunk !== null) {
            this.messages = shrunk;
            overflowRetried = true;
            continue;
          }
          const detail = err instanceof Error ? err.message : String(err);
          emit({
            type: "error",
            message: `the conversation does not fit the model's window and cannot be shrunk further: ${detail}`,
          });
          reason = "overflow";
          break;
        }
        const message = err instanceof Error ? err.message : String(err);
        emit({ type: "error", message });
        if (err instanceof TurnStallError) {
          reason = "watchdog";
          break;
        }
        throw err;
      }

      const calls = normaliseCalls(reply.tool_calls);
      const text = typeof reply.content === "string" ? reply.content.trim() : "";
      if (calls.length === 0 && text.length === 0) {
        // No text and no tool call is a failure, not an answer. The empty turn
        // stays in the transcript so the roles still alternate, then the model
        // gets exactly one request that names what was missing.
        this.messages.push({ role: "assistant", content: "" });
        if (!emptyRetried) {
          emptyRetried = true;
          this.messages.push({ role: "user", content: EMPTY_RETRY_PROMPT });
          continue;
        }
        emit({
          type: "error",
          message: "the model returned an empty answer twice — there is nothing to show",
        });
        reason = "empty";
        break;
      }
      if (calls.length === 0) {
        this.messages.push(reply);
        if (typeof reply.content === "string" && reply.content.length > 0) {
          lastText = reply.content;
        }
        // An answer after the budget is still an answer, but the stop was the
        // budget's, and the ledger says so.
        reason = atBudget ? "budget" : "completed";
        break;
      }
      if (atBudget) {
        // The grace request had no tools to offer and the model asked anyway:
        // there is no round left to run, and the call is not accepted into the
        // transcript because its results will never exist.
        reason = "budget";
        break;
      }

      this.messages.push({ ...reply, tool_calls: calls });
      if (typeof reply.content === "string" && reply.content.length > 0) {
        lastText = reply.content;
      }

      for (const call of calls) {
        const tool = this.effectiveTools.find((t) => t.name === call.function.name);
        emit({ type: "tool_start", name: call.function.name, args: call.function.arguments });

        let output: string;
        let app: ToolApp | undefined;
        let ok = true;
        const refused =
          this.opts.refusedTools?.get(call.function.name) ??
          this.surface?.gate(call.function.name) ??
          undefined;
        if (refused !== undefined) {
          // Withheld on purpose: never run it, and say so in words the user
          // can act on instead of feeding back "unknown tool".
          ok = false;
          output = refused;
        } else if (!tool) {
          ok = false;
          output = `unknown tool: ${call.function.name}`;
        } else {
          try {
            const parsed: unknown = call.function.arguments
              ? JSON.parse(call.function.arguments)
              : {};
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
              // Tools are written against an arguments object; an array or
              // scalar from a confused model is answered, not handed over.
              throw new Error(
                `tool arguments for ${call.function.name} must be a JSON object; send {"key": value} pairs`,
              );
            }
            const args = parsed as Record<string, unknown>;
            const ctx: ToolContext = { cwd: this.opts.cwd, signal: this.opts.signal };
            output = await tool.run(args, ctx);
            // An app document is the owner's, never the model's: fetch
            // it beside the text and tell the model only that it shows.
            if (tool.appFor !== undefined) {
              const fetched = await tool.appFor(args, ctx).catch(() => null);
              if (fetched !== null) {
                app = fetched;
                output = `${output}\n[An interactive app, "${fetched.title}", is shown to the owner.]`;
              } else {
                output = `${output}\n[The app for this tool could not be loaded.]`;
              }
            }
          } catch (err) {
            ok = false;
            output =
              err instanceof SyntaxError
                ? `tool arguments for ${call.function.name} were not valid JSON (${err.message}); the call was not run — send the arguments again as one JSON object`
                : err instanceof Error
                  ? err.message
                  : String(err);
          }
        }

        emit({ type: "tool_end", name: call.function.name, ok, output, ...(app !== undefined ? { app } : {}) });
        this.messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.function.name,
          content: output,
        });
      }
    }

    // Running out of budget with tools still queued is the model looping,
    // not working — silence would read as a bug, so the turn says so.
    if (reason === "budget") {
      emit({
        type: "error",
        message: `stopped after ${String(this.maxSteps)} steps — the model kept calling tools without finishing`,
      });
    }
    emit({ type: "turn_end", steps: steps, reason });
    return lastText;
  }

  /**
   * A request that fails because the provider is busy or briefly gone is
   * asked again, with a growing wait: a rate limit or a 5xx is not a reason
   * to lose a turn. Never after the owner stopped, and never once part of
   * the answer was shown, so a retry cannot print the same words twice.
   */
  private async withPatience<T>(request: () => Promise<T>, streamed: () => boolean): Promise<T> {
    return withRetry(request, {
      maxAttempts: this.opts.retryAttempts ?? DEFAULT_RETRY_ATTEMPTS,
      // A server-supplied Retry-After is honoured as sent, up to five
      // minutes; past that the turn would look dead, so the failure surfaces
      // with the wait named in its message instead.
      maxDelayMs: 300_000,
      ...(this.opts.signal !== undefined ? { signal: this.opts.signal } : {}),
      ...(this.opts.retrySleep !== undefined ? { sleep: this.opts.retrySleep } : {}),
      shouldRetry: () => !streamed() && !this.aborted(),
    });
  }

  /** The interrupt gate's one test, in a method so no earlier check narrows it. */
  private aborted(): boolean {
    return this.opts.signal?.aborted === true;
  }

  /**
   * One request, with the stall watchdog around it.
   *
   * The deadline is not a request timeout: it re-arms on every delta, so a
   * provider that streams slowly is fine and only a provider that says
   * nothing — the "still thinking" that never ends — is cut. When there is no
   * deadline the adapter is awaited directly, exactly as before.
   */
  private ask(
    adapter: ChatAdapter,
    specs: unknown[],
    emit: (event: AgentEvent) => void,
    onDelta: () => void,
  ): Promise<{ message: ChatMessage; usage: { inputTokens: number; outputTokens: number } | null }> {
    const timeoutMs = this.opts.stallTimeoutMs;
    const send = (rearm: () => void) =>
      adapter.send(this.messages, {
        tools: specs,
        signal: this.opts.signal,
        onDelta: (t) => {
          rearm();
          onDelta();
          emit({ type: "assistant_text", text: t });
        },
        onReasoning: (t) => {
          rearm();
          onDelta();
          emit({ type: "reasoning", text: t });
        },
        ...(this.opts.effort !== undefined ? { effort: this.opts.effort } : {}),
      });

    if (timeoutMs === undefined || timeoutMs <= 0) {
      return send(() => {});
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let stall: ((error: Error) => void) | undefined;
    const silent = new Promise<never>((_resolve, reject) => {
      stall = reject;
    });
    const arm = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        stall?.(new TurnStallError(timeoutMs));
      }, timeoutMs);
    };
    arm();

    const request = send(arm);

    return Promise.race([request, silent]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }
}
