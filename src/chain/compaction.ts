/**
 * Long conversations stay affordable: past a window, the older half leaves the
 * request as a one-line-per-message digest and only the recent messages ride
 * along whole. Pure on injected input, so the cut is pinned by tests.
 *
 * A manual compaction (/compact) is the same idea made durable: a
 * `compaction` event carries a summary and how many of the conversation's
 * messages it covers, so every device folds the same cut and the summary
 * survives restarts. The newest compaction for a conversation wins; the
 * messages it covers stay in the chain and in the transcript.
 */
export interface ChatMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface Compacted {
  /** One line per condensed message, or null when nothing was cut. */
  readonly digest: string | null;
  /** The messages that ride along whole, oldest first. */
  readonly recent: readonly ChatMessage[];
}

export function compactMessages(
  messages: readonly ChatMessage[],
  keep = 40,
  digestWidth = 80,
): Compacted {
  if (messages.length <= keep) return { digest: null, recent: messages };
  const cut = messages.length - keep;
  const digest = messages
    .slice(0, cut)
    .map((message) => {
      const flat = message.content.replace(/\s+/g, " ").trim();
      const line = flat.length > digestWidth ? `${flat.slice(0, digestWidth)}…` : flat;
      return `${message.role === "user" ? "owner" : "roan"}: ${line}`;
    })
    .join("\n");
  return { digest, recent: messages.slice(cut) };
}

/** A manual compaction as folded from the chain. */
export interface Compaction {
  readonly summary: string;
  /** How many of the conversation's messages the summary replaces. */
  readonly covers: number;
  readonly tokensBefore: number | null;
  readonly tokensAfter: number | null;
}

interface CompactionEventLike {
  readonly type: string;
  readonly data: unknown;
}

function asRecord(data: unknown): Record<string, unknown> | null {
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
}

function asCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** The newest manual compaction for one conversation, or null. */
export function latestCompaction(
  events: readonly CompactionEventLike[],
  session: string,
): Compaction | null {
  let found: Compaction | null = null;
  for (const event of events) {
    if (event.type !== "compaction") continue;
    const data = asRecord(event.data);
    if (data === null || data["session"] !== session) continue;
    const summary = typeof data["summary"] === "string" ? data["summary"].trim() : "";
    const covers = asCount(data["covers"]);
    if (summary.length === 0 || covers === null) continue;
    found = {
      summary,
      covers: Math.floor(covers),
      tokensBefore: asCount(data["tokensBefore"]),
      tokensAfter: asCount(data["tokensAfter"]),
    };
  }
  return found;
}
