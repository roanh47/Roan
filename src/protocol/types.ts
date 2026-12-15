/**
 * The frozen wire contract for the Roan chain.
 *
 * An event is one entry in the append-only chain. A transport frame is what
 * nodes exchange on the wire. Both are plain JSON; `codec.ts` is the only
 * place that turns them into text and back.
 *
 * Versioning: `Event.v` and `HelloFrame.v` are the only versioned surfaces on
 * the wire. Frames that carry events inherit the event version; `tool_req`
 * and `tool_res` are deliberately unversioned and only live for one turn.
 */

export const PROTOCOL_VERSION = 1 as const;

export type ProtocolVersion = typeof PROTOCOL_VERSION;

/** Every kind of entry the chain can hold. */
export type EventType =
  | "message"
  | "assistant"
  | "tool_call"
  | "tool_result"
  | "error"
  | "turn_start"
  | "turn_end"
  | "env"
  /** A conversation starts or changes; the events after it belong to it. */
  | "session"
  /** A conversation gets a name it did not start with; append-only rename. */
  | "session_title"
  /** A named point you can rewind to without deleting anything after it. */
  | "checkpoint"
  /** One file in the shared workspace, as content rather than as a reference. */
  | "workspace"
  /** A machine in this chain: its id, its name and the address peers dial. */
  | "node"
  /** A machine is no longer part of this chain: { node, by }. */
  | "node_remove"
  | "node_revoke"
  | "invite_create"
  | "invite_revoke"
  | "invite_redeem"
  | "device_credential"
  /** An MCP server this chain knows: its shape and whether it is on. */
  | "mcp_server"
  /** Per-tool policy: whether a tool exists and whether it must ask first. */
  | "tool_rule"
  /** A permission decision: allow (learned), deny, or reset (forget). */
  | "tool_approval"
  /** The agent asking the owner to let one tool call through. */
  | "approval_request"
  /** One base64 chunk of a file too big for a single event, under its hash. */
  | "blob"
  /** A standing order with a status; progress arrives as goal_update. */
  | "goal"
  | "goal_update"
  /** One durable fact distilled from a finished session. */
  | "memory"
  /** A conversation is in read-only plan mode until the plan is approved. */
  | "plan_mode"
  /** One conversation answers with a different model; newest event wins. */
  | "session_model"
  /** The agent's task list: one conversation's tasks, append-only. */
  | "todo"
  /** A scheduled task: schedule, prompt, enabled. */
  | "cron_job"
  /** A user-defined slash command: name, prompt, tombstone. */
  | "command"
  /** What the model thought during one turn: shown folded, never replayed. */
  | "reasoning"
  /** One node may ask another for allowlisted commands: { node, enabled }. */
  | "device_grant"
  /** The outcome of one device request: { node, command, accepted, ... }. */
  | "device_result"
  /** A sync self-test: { id, at, by }. Answers come from peer hello heads, not acks. */
  | "probe"
  /**
   * A manual compaction: { session, summary, covers, tokensBefore,
   * tokensAfter }. The summary replaces the first `covers` messages of the
   * conversation in later requests; the messages themselves stay.
   */
  | "compaction"
  /** A signed inbound webhook: { source, event, receivedAt, session, payload }. */
  | "webhook";

/**
 * One entry in the append-only chain.
 *
 * `seq` is assigned by the single writer of the current turn and is
 * monotonically increasing within a chain. `data` is opaque to the transport:
 * its shape is decided by `type` and by the reducer, never by this layer.
 */
export interface Event {
  readonly v: ProtocolVersion;
  /** Fields a newer build wrote that this build preserves but never reads. */
  readonly [key: string]: unknown;
  readonly chain: string;
  readonly seq: number;
  readonly id: string;
  readonly node: string;
  readonly ts: number;
  readonly type: EventType;
  readonly data: unknown;
}

/** A request from one node for another node to run one tool. */
export interface ToolRequest {
  /** Correlation id; the matching `ToolResult.call` must carry the same value. */
  readonly call: string;
  /** Node that should run the tool. */
  readonly node: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/** The outcome of one tool request, sent back to the requesting node. */
export interface ToolResult {
  readonly call: string;
  readonly ok: boolean;
  readonly output: string;
}

/** Opening frame: who is here and how far its chain reaches. */
export interface HelloFrame {
  readonly t: "hello";
  readonly v: ProtocolVersion;
  readonly chain: string;
  readonly node: string;
  /** Highest sequence number this node already has; `0` means nothing yet. */
  readonly haveSeq: number;
}

/** A batch of chain events, used for catch-up and live fan-out. */
export interface EventsFrame {
  readonly t: "events";
  readonly events: readonly Event[];
}

/** One newly appended event. */
export interface AppendFrame {
  readonly t: "append";
  readonly event: Event;
}

export interface ToolRequestFrame extends ToolRequest {
  readonly t: "tool_req";
}

export interface ToolResultFrame extends ToolResult {
  readonly t: "tool_res";
}

/** One node asking another to run one allowlisted command. */
export interface DeviceRequestFrame {
  readonly t: "device_req";
  readonly chain: string;
  readonly node: string;
  readonly command: string;
}

/**
 * Everything that can cross the wire between nodes.
 *
 * Adding a member here is intentionally a compile error in every exhaustive
 * switch that handles frames (see `validate.ts` and `codec.ts`).
 */
export type TransportFrame =
  | HelloFrame
  | EventsFrame
  | AppendFrame
  | ToolRequestFrame
  | ToolResultFrame
  | DeviceRequestFrame;

export type FrameType = TransportFrame["t"];
