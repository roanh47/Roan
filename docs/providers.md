# Providers

The catalogue is fetched live from `https://models.dev/api.json` by
`src/providers/live.ts` and cached for five minutes; the generated snapshot in
`src/providers/catalog.ts` is only the offline fallback. That is deliberate: a
provider missing from the catalogue cannot be picked in the app, so a stale copy
is the same as a missing feature (235 providers in the bundled snapshot; the
live count moves with models.dev and is not pinned here). The fetch sends a browser user agent because models.dev answers
403 to a default one, and it fails over to the snapshot rather than to an empty
list. `models_search` reports where the list it just answered with came from.

Two layers, and nothing above them knows a wire format: the **catalog** says who
a provider is, the **adapter** says how to talk to it. `src/providers/README.md`
is the working guide; this page describes what `src/providers/` does today and
where it is not yet connected.

## The adapter contract

`src/providers/adapter.ts` is the only shared surface between adapters.

```ts
interface ChatAdapter {
  readonly id: string;                    // the protocol, not the vendor
  send(messages: ChatMessage[], opts?: ChatOptions): Promise<ChatResponse>;
}

interface ChatResponse {
  readonly message: ChatMessage;          // role "assistant", content and/or tool_calls
  readonly usage: Usage | null;           // null when the provider reported nothing
}

interface Usage { readonly inputTokens: number; readonly outputTokens: number; }
```

`ChatOptions` carries `tools` (OpenAI function-tool shape, passed through
opaquely), `onDelta(text)`, `onReasoning(text)`, `signal`, `effort`, and the
optional `maxTokens` and `temperature`. `ProviderConfig`/`AdapterConfig` is
`{ baseUrl, apiKey, model, headers?, providerId? }`; an empty `apiKey` is legal
and means "local server, no key".

Errors are `ProviderError` (`provider`, `status`, message). The factory fills
`provider` with the catalog id, an adapter with its protocol id — `"google"`,
`"anthropic"`, `"openai-compat"`.

## What a streaming reply looks like

`send()` is one promise, not a stream. The adapter opens the HTTP request, reads
the SSE body itself, appends each fragment to a local accumulator **and** calls
`opts.onDelta(fragment)` as it arrives. When the body ends it resolves once with
the assembled assistant message and whatever usage it saw.

The caller therefore sees zero or more `onDelta(text)` calls in order, then one
resolution with `{ message, usage }`: `message.content` is the concatenation of
everything passed to `onDelta` (`null` when empty) and `message.tool_calls` holds
the complete tool calls.

Each adapter reads a different event shape:

| file | endpoint | what it parses |
| --- | --- | --- |
| `src/providers/openai-compat.ts` | `POST {baseUrl}/chat/completions`, `stream: true` | `data:` chunks, `choices[0].delta.content`, `delta.tool_calls` merged by `index` |
| `src/providers/anthropic.ts` | `POST {baseUrl}/messages` | `message_start` (input tokens), `content_block_start`/`content_block_delta` (`text_delta`, `input_json_delta`), `message_delta` (output tokens), `error` |
| `src/providers/google.ts` | `POST {baseUrl}/models/{model}:streamGenerateContent?alt=sse` | `candidates[].content.parts[].text` (thought parts to `onReasoning`) and `.functionCall`, `usageMetadata`, `promptFeedback.blockReason` |

- Usage is whatever the provider sends. `openai-compat.ts` omits
  `stream_options.include_usage`, so OpenAI itself usually yields `usage: null`;
  a provider that attaches counts to the final chunk does not.
- Anthropic supplies `max_tokens: 4096` when the caller sets none, because that
  API rejects a request without a cap. Google appends a `[google: …]` note
  instead of throwing when a safety block or non-STOP finish ends the stream.
- Image parts are mapped on all three adapters (Anthropic `image` blocks,
  Google `inlineData`/`fileData`, OpenAI `image_url`), so an attached photo
  reaches the model on any of them.

There is no incremental tool-call callback and no partial-message stream on the
contract: tool calls only appear complete in the resolved `ChatResponse`.

## How `factory.ts` resolves a provider id

`createAdapter(providerId, cfg)` looks at three signals, most explicit first:

1. **An id override** — `anthropic`, `google`, `google-vertex`, `openai`, `xai`
   are pinned so a catalog change (`npm` or `api` moving) cannot reroute them.
2. **The catalog `npm` package** — `@ai-sdk/anthropic` → `anthropic`;
   `@ai-sdk/google` and `@ai-sdk/google-vertex` → `google`;
   `@ai-sdk/openai`, `@ai-sdk/openai-compatible`, `@aihubmix/ai-sdk-provider`,
   `@ai-sdk/xai` → `openai-compat`; anything else falls through.
3. **The catalog `api` host** — `api.anthropic.com` → `anthropic`,
   `generativelanguage.googleapis.com` → `google`, any other host → `openai-compat`.
   An unparseable URL also lands on `openai-compat`.

Unsupported is an error, never a default:

- id not in the catalog → `ProviderError("unknown provider: <id> is not in the catalog")`;
- id in the catalog but no recognized `npm` and no `api` → `ProviderError("unsupported provider: …")`.

`protocolFor(id)` returns the protocol or `null` for exactly those two cases;
`isSupported(id)` is `protocolFor(id) !== null`; `supportedProviders()` filters
`listProviders()` through `protocolFor` and caches the sorted result.

## Where the catalog comes from

`src/providers/catalog.ts` is a generated snapshot of **models.dev**
(`https://models.dev/api.json`), written by `scripts/gen-catalog.mjs`; its header
says not to edit it by hand. The current snapshot records
`generatedAt: "2026-11-08T20:52:03.261Z"`. Shapes live in
`src/providers/types.ts`: a provider has `id`, `name`, `env`, optional `api` and
`doc`, required `npm`, and `models` keyed by model id (`context`, `output`,
`inputCost`, `outputCost`, `toolCall`, `attachment`, `reasoning`, `status`).

Read it through `src/providers/lookup.ts` — `listProviders()`, `modelsFor(id)`
(empty when unknown), `findModel(providerId, modelId)` (`undefined` when
unknown) — which returns frozen lists sorted by string comparison and caches
them. `factory.ts` takes `CATALOG` from `lookup.js`, never the generated file.

## How `retry.ts` decides what is retryable

`isRetryableStatus(n)` is true for `429` and `500–599` only. `400`, `401`, `403`,
`404`, `409` and `422` are permanent, and a non-finite status is never retryable.

`withRetry(fn, opts)` retries when:

- the value `fn` resolved has a numeric `status` that `isRetryableStatus` accepts
  (read structurally, so a plain object works and `Response` need not exist);
- the rejection is a `ProviderError` whose `status` is retryable;
- the rejection is a `TypeError` — the `fetch` failure shape, i.e. the wire never
  carried a reply.

Anything else — an abort, a non-retryable status, a bug — surfaces on the first
try, unwrapped. Defaults: 4 attempts, backoff from 500 ms, doubling, capped at
20 s, plus up to 25 % jitter. A `Retry-After` (delta-seconds or HTTP-date, via
`parseRetryAfter`) wins over the backoff but is still clamped to `maxDelayMs`; a
past date means `0`. When attempts run out, the last response is returned as-is
and the last error rethrown — nothing is wrapped or swallowed. `sleep`, `random`
and `signal` are injectable.

**Wired:** the agent loop wraps every request in `withRetry`, adapters set
`retryAfterMs` from the `Retry-After` header, and quota exhaustion is surfaced
as its own failure kind instead of being retried blindly. A fallback model,
when configured, is tried once after a failure that produced nothing.

## Prompt caching (Anthropic)

The Anthropic adapter marks three `cache_control` breakpoints on every
request: the last tool definition, the system prompt block, and the last
message block. A conversation's prefix is append-only in the normal case —
the system prompt is held still per conversation, tools only grow when a
deferred schema loads — so each request reads the prefix the previous one
wrote and writes only its tail. A prefix below the provider's minimum
cacheable size is simply not cached, never an error. Other adapters send
no breakpoints; providers that cache automatically need none.

## How usage and cost are kept

There is no in-memory ledger: usage accounting is the chain. Each turn's
`turn_end` carries the tokens the provider reported and, when the catalog
prices the model, the USD cost computed at that moment (`turnCostUsd` /
`catalogCostUsd` in `src/providers/usage.ts` — pure per-turn pricing, so a
later price change does not rewrite history; an unpriced turn carries no cost
field rather than a fake zero). Prompt-cache writes and reads are recorded
beside the uncached input count (`cacheCreation` / `cacheRead` on the turn's
usage) and priced at 1.25x / 0.1x the input rate, the Anthropic multipliers;
the catalog carries no separate cache prices. The Usage screen folds those
events across devices (cached reads shown per tile), and the transcript
shows the cost under the answer.

## What is on the live path

The loop routes through the factory: `buildAdapter` in `src/agent.ts` picks
`createAdapter(providerId, cfg)` when the catalog knows the provider id, and
falls back to the OpenAI-compatible adapter for a custom URL or local server.
Local presets ship for LM Studio, Ollama and vLLM (`src/daemon/providers.ts`).
Per-conversation model, a fallback provider+model pair, planner/executor/side
role pins and auxiliary slots (vision/background/mini) are settings the daemon
resolves before the turn. Role pins stay on the provider in use; the fallback
may name another saved provider account, resolved with that account's base URL
and key (`resolvePick` in `src/daemon/auxiliary.ts`), and the turn's cost is
priced against whichever provider actually answered. A fallback naming an
account the device does not hold resolves to no fallback and is logged, never
silently rerouted.
`src/provider.ts` still re-exports the OpenAI-compatible `chat` as the core's
single import surface. For adding a provider or protocol, follow
`src/providers/README.md`.
