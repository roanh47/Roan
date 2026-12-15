import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { WebSocket } from "ws";
import { encodeFrame, type Frame } from "./protocol.js";
import type { Logger } from "./logger.js";

export interface Peer {
  readonly id: string;
  /** Remote node name, known once hello has been validated. */
  readonly node: string;
  readonly haveSeq: number;
  readonly remoteAddress: string | undefined;
  /** False when the socket is closed or its send buffer is full. */
  send(frame: Frame): boolean;
  close(code?: number, reason?: string): void;
}

export function closeReason(reason: string): string {
  // ws refuses a close reason over 123 *bytes*; slicing by characters let
  // a long unicode reason throw RangeError out of the close path itself.
  const bytes = Buffer.from(reason, "utf8");
  if (bytes.length <= 120) return reason;
  return `${bytes.subarray(0, 117).toString("utf8").replace(/\uFFFD+$/, "")}...`;
}

/** Constant-time token comparison. Length mismatch is a mismatch. */
export function tokenMatches(presented: string | null, expected: string): boolean {
  if (presented === null) return false;
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Token from either the `Authorization: Bearer` header (native clients) or a
 * `?token=` query parameter (browsers, which cannot set upgrade headers).
 */
export function presentedToken(request: IncomingMessage): string | null {
  const header = request.headers["authorization"];
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    return header.slice("Bearer ".length).trim();
  }
  const raw = request.url ?? "/";
  try {
    const url = new URL(raw, "http://localhost");
    return url.searchParams.get("token");
  } catch {
    return null;
  }
}

/** A validated peer. Everything sent through here is bounded. */
export class PeerConnection implements Peer {
  node = "";
  haveSeq = 0;

  constructor(
    readonly id: string,
    readonly remoteAddress: string | undefined,
    private readonly socket: WebSocket,
    private readonly logger: Logger,
    private readonly maxBufferedBytes: number,
  ) {}

  send(frame: Frame): boolean {
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    if (this.socket.bufferedAmount > this.maxBufferedBytes) {
      this.logger.log(
        "warn",
        `peer ${this.id} (${this.node || "unknown"}) is not draining; dropped ${frame.t} frame`,
      );
      return false;
    }
    try {
      this.socket.send(encodeFrame(frame));
    } catch (error) {
      this.logger.log(
        "warn",
        `peer ${this.id} (${this.node || "unknown"}) frame not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
    return true;
  }

  close(code = 1000, reason = ""): void {
    if (this.socket.readyState === WebSocket.CLOSED) return;
    try {
      this.socket.close(code, closeReason(reason));
    } catch {
      this.socket.terminate();
    }
  }
}
