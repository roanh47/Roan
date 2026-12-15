import type { ChainEvent } from "./chain.js";

/**
 * A session recap (ledger C06), derived from the chain itself.
 *
 * No model call, no new state: every device folds the same events and
 * shows the same recap, offline, for free — and nothing about the recap
 * needs syncing because its input already is. It answers "what happened
 * in this chat" from the record: what was asked, what tools ran, what
 * failed, and where it left off. A compaction summary, when one exists,
 * is the prose part and rides along.
 *
 * Tool and error events carry no session of their own; they belong to
 * the turn that produced them, so they are attributed to the session of
 * the most recent message before them — the same positional reading the
 * transcript fold uses.
 */

export interface SessionRecap {
  readonly userMessages: number;
  readonly assistantMessages: number;
  readonly firstAt: number | null;
  readonly lastAt: number | null;
  /** What was asked, oldest first, one clipped line each. */
  readonly topics: readonly string[];
  /** Tool name → times run, busiest first. */
  readonly tools: readonly { readonly name: string; readonly count: number }[];
  readonly failures: number;
  /** The newest compaction summary for this session, when there is one. */
  readonly summary: string | null;
  /** Where it left off: the last answer's opening, clipped. */
  readonly lastAnswer: string | null;
}

const TOPIC_LIMIT = 8;
const TOPIC_CHARS = 90;
const ANSWER_CHARS = 240;

function asRecord(data: unknown): Record<string, unknown> | null {
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
}

function clip(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

export function sessionRecap(
  events: readonly ChainEvent[],
  session: string | null,
): SessionRecap | null {
  if (session === null) return null;
  let userMessages = 0;
  let assistantMessages = 0;
  let firstAt: number | null = null;
  let lastAt: number | null = null;
  let failures = 0;
  let summary: string | null = null;
  let lastAnswer: string | null = null;
  const topics: string[] = [];
  const toolCounts = new Map<string, number>();
  // The session of the most recent message: unscoped turn events
  // (tool_call, tool_result, error) belong to that turn.
  let turnSession: string | null = null;

  for (const event of events) {
    const data = asRecord(event.data);
    if (event.type === "message") {
      const owner = typeof data?.["session"] === "string" ? data["session"] : null;
      turnSession = owner;
      if (owner !== session) continue;
      userMessages++;
      if (Number.isFinite(event.ts) && event.ts >= 0) {
        firstAt ??= event.ts;
        lastAt = event.ts;
      }
      const typed = typeof data?.["typed"] === "string" ? data["typed"] : null;
      const text = typed ?? (typeof data?.["text"] === "string" ? data["text"] : "");
      const topic = clip(text, TOPIC_CHARS);
      if (topic.length > 0 && topics.length < TOPIC_LIMIT && !topics.includes(topic)) {
        topics.push(topic);
      }
      continue;
    }
    if (event.type === "assistant") {
      const owner = typeof data?.["session"] === "string" ? data["session"] : turnSession;
      if (owner !== session) continue;
      assistantMessages++;
      if (Number.isFinite(event.ts) && event.ts >= 0) {
        firstAt ??= event.ts;
        lastAt = event.ts;
      }
      const text = typeof data?.["text"] === "string" ? data["text"] : "";
      if (text.trim().length > 0) lastAnswer = clip(text, ANSWER_CHARS);
      continue;
    }
    if (event.type === "compaction") {
      if (data?.["session"] === session && typeof data["summary"] === "string") {
        summary = clip(data["summary"], 4_000);
      }
      continue;
    }
    if (turnSession !== session) continue;
    if (event.type === "tool_call" && typeof data?.["name"] === "string") {
      const name = data["name"].slice(0, 200);
      toolCounts.set(name, (toolCounts.get(name) ?? 0) + 1);
    } else if (event.type === "error") {
      failures++;
    } else if (event.type === "tool_result" && data?.["ok"] === false) {
      failures++;
    }
  }

  if (userMessages === 0 && assistantMessages === 0) return null;
  const tools = [...toolCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return {
    userMessages,
    assistantMessages,
    firstAt,
    lastAt,
    topics,
    tools,
    failures,
    summary,
    lastAnswer,
  };
}
