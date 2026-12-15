/**
 * Wire protocol for the Roan chain transport.
 *
 * Every frame is JSON. `Event` is the unit that travels between nodes; the
 * `Frame` union is how it travels. The version is part of every hello so a
 * peer speaking a different protocol is refused instead of guessed at.
 *
 * Parsing lives in `parse.ts`; this file is types and constants only.
 */

export const PROTOCOL_VERSION = 1 as const;

/** Close codes in the private-use range. They are part of the contract. */
export const CLOSE_CODES = {
  /** Frame was not valid JSON or did not match the protocol shape. */
  badFrame: 4400,
  /** Missing or wrong chain token. */
  unauthorized: 4401,
  /** Invite expired, revoked, already used, or device revoked. Reason says which. */
  inviteRefused: 4402,
  /** Peer speaks a different chain. */
  chainMismatch: 4403,
  /** Peer did not say hello in time. */
  handshakeTimeout: 4408,
  /** Peer speaks a different protocol version. */
  versionMismatch: 4426,
  /** Receiver is not draining its queue fast enough. */
  tooSlow: 4429,
  /**
   * This node already has a live link to the peer. Not terminal: the refused
   * side waits and retries, so it can take over if the live link dies.
   */
  duplicate: 4430,
} as const;

export interface Event {
  v: 1;
  /** Fields a newer build wrote that this build preserves but never reads. */
  [key: string]: unknown;
  chain: string;
  seq: number;
  id: string;
  node: string;
  ts: number;
  type: string;
  data: unknown;
}

export interface HelloFrame {
  t: "hello";
  v: 1;
  chain: string;
  node: string;
  haveSeq: number;
  /**
   * A one-time invite being redeemed by a joining device. Present only
   * until the chain registers this node's own credential; the secret is
   * checked against its hash in the chain and never logged or stored.
   */
  inviteId?: string;
  inviteSecret?: string;
}

export interface EventsFrame {
  t: "events";
  events: Event[];
}

export interface AppendFrame {
  t: "append";
  event: Event;
}

export interface ToolReqFrame {
  t: "tool_req";
  call: string;
  node: string;
  tool: string;
  args: unknown;
}

export interface ToolResFrame {
  t: "tool_res";
  call: string;
  ok: boolean;
  output: string;
}

/**
 * One node asking another to run one allowlisted command.
 *
 * The frame never carries an argv: the receiver resolves the command through
 * `ALLOWLIST` in `../sync/device-control.js`. Whether the command actually
 * runs is decided by the chain, not by this frame.
 */
export interface DeviceReqFrame {
  t: "device_req";
  chain: string;
  node: string;
  command: string;
}

export type Frame =
  | HelloFrame
  | EventsFrame
  | AppendFrame
  | ToolReqFrame
  | ToolResFrame
  | DeviceReqFrame;

export type ParseResult =
  | { ok: true; frame: Frame }
  | { ok: false; reason: string };

export interface ParseOptions {
  /** Upper bound on the number of events accepted in one `events` frame. */
  maxEvents?: number;
}

/** Serialise a frame. The only place frames become bytes. */
export function encodeFrame(frame: Frame): string {
  return JSON.stringify(frame);
}
