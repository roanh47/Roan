import { WebSocket } from "ws";
import { CLOSE_CODES, PROTOCOL_VERSION, encodeFrame, type Frame, type HelloFrame } from "./protocol.js";
import { decodeFrameData, detectVersionMismatch, parseFrame } from "./parse.js";
import { TransportError } from "./errors.js";
import type { Logger } from "./logger.js";
import { receiveDeviceRequest, type DeviceControlOptions } from "./server.js";

/** One socket, one handshake, no reconnect. `PeerClient` owns the retries. */
export interface PeerSessionOptions {
  endpoint: string;
  token: string;
  chain: string;
  node: string;
  haveSeq: () => number;
  logger: Logger;
  connectTimeoutMs: number;
  handshakeTimeoutMs: number;
  maxPayloadBytes: number;
  maxBufferedBytes: number;
  maxEventsPerFrame: number;
  /** Called for every validated frame after hello. */
  onFrame: (frame: Frame) => void;
  /**
   * Answer `device_req` frames from the peer this session dialled. Absent means
   * device control is off: such a frame is logged and ignored, never executed.
   */
  device?: DeviceControlOptions;
  /** One-time invite proof for a joining device; sent in hello until registered. */
  invite?: { readonly id: string; readonly secret: string };
}

function closeErrorMessage(code: number, reason: string, endpoint: string): string {
  const suffix = reason === "" ? "" : ` (${reason})`;
  switch (code) {
    case CLOSE_CODES.unauthorized:
      return `authentication rejected by ${endpoint}: wrong or missing chain token${suffix}`;
    case CLOSE_CODES.inviteRefused:
      return `invite refused by ${endpoint}${suffix}`;
    case CLOSE_CODES.chainMismatch:
      return `chain mismatch reported by ${endpoint}${suffix}`;
    case CLOSE_CODES.versionMismatch:
      return `version mismatch reported by ${endpoint}${suffix}`;
    case CLOSE_CODES.badFrame:
      return `peer ${endpoint} rejected a frame${suffix}`;
    case CLOSE_CODES.duplicate:
      return `peer ${endpoint} already has a live link to this node; standing by${suffix}`;
    default:
      return `peer closed connection to ${endpoint}: ${code}${suffix}`;
  }
}

function isTerminalClose(code: number): boolean {
  return (
    code === CLOSE_CODES.unauthorized ||
    code === CLOSE_CODES.inviteRefused ||
    code === CLOSE_CODES.chainMismatch ||
    code === CLOSE_CODES.versionMismatch ||
    code === CLOSE_CODES.badFrame
  );
}

export class PeerSession {
  /** Set when the socket carried a protocol violation after the handshake. */
  protocolError: TransportError | null = null;
  /** The close code, when the socket closed after the handshake. */
  closeCode: number | null = null;
  /** Resolves when the socket is fully closed. */
  readonly closed: Promise<void>;
  private constructor(
    private readonly socket: WebSocket,
    readonly peerNode: string,
    /** The head the peer reported in its hello. */
    readonly peerHead: number,
    closed: Promise<void>,
    private readonly logger: Logger,
    private readonly endpoint: string,
    private readonly maxBufferedBytes: number,
  ) {
    this.closed = closed;
  }

  /** Connect, exchange hello, validate version and chain. */
  static open(options: PeerSessionOptions): Promise<PeerSession> {
    return new Promise<PeerSession>((resolve, reject) => {
      const socket = new WebSocket(options.endpoint, {
        headers: { authorization: `Bearer ${options.token}` },
        handshakeTimeout: options.connectTimeoutMs,
        maxPayload: options.maxPayloadBytes,
        perMessageDeflate: false,
      });

      let settleClosed: () => void = () => undefined;
      const closed = new Promise<void>((done) => {
        settleClosed = done;
      });

      let settled = false;
      let handshakeTimer: NodeJS.Timeout | null = null;
      let session: PeerSession | null = null;

      const failHandshake = (error: TransportError): void => {
        if (settled) return;
        settled = true;
        if (handshakeTimer !== null) clearTimeout(handshakeTimer);
        reject(error);
      };

      const succeed = (hello: HelloFrame): void => {
        if (settled) return;
        settled = true;
        if (handshakeTimer !== null) clearTimeout(handshakeTimer);
        session = new PeerSession(
          socket,
          hello.node,
          hello.haveSeq,
          closed,
          options.logger,
          options.endpoint,
          options.maxBufferedBytes,
        );
        resolve(session);
      };

      const violation = (message: string, code: number): void => {
        const error = new TransportError(message, false);
        if (session !== null) session.protocolError = error;
        if (!settled) failHandshake(error);
        socket.close(code, message.slice(0, 120));
      };

      socket.on("open", () => {
        let seq = 0;
        try {
          seq = options.haveSeq();
        } catch (error) {
          options.logger.log("warn", `haveSeq threw: ${error instanceof Error ? error.message : String(error)}`);
        }
        socket.send(
          encodeHello({
            chain: options.chain, node: options.node, haveSeq: seq,
            ...(options.invite === undefined ? {} : { invite: options.invite }),
          }),
        );
        handshakeTimer = setTimeout(() => {
          failHandshake(
            new TransportError(
              `handshake with ${options.endpoint} timed out after ${options.handshakeTimeoutMs}ms`,
              true,
            ),
          );
          socket.close(CLOSE_CODES.handshakeTimeout, "handshake timeout");
        }, options.handshakeTimeoutMs);
      });

      socket.on("message", (data: unknown) => {
        const text = decodeFrameData(data);
        const parsed =
          text === null
            ? { ok: false as const, reason: "unsupported binary frame" }
            : parseFrame(text, { maxEvents: options.maxEventsPerFrame });

        if (!parsed.ok) {
          const version = text === null ? null : detectVersionMismatch(text);
          violation(
            version ?? `malformed frame from ${options.endpoint}: ${parsed.reason}`,
            version === null ? CLOSE_CODES.badFrame : CLOSE_CODES.versionMismatch,
          );
          return;
        }

        const frame = parsed.frame;
        if (!settled) {
          if (frame.t !== "hello") {
            violation(`peer sent ${frame.t} before hello`, CLOSE_CODES.badFrame);
            return;
          }
          if (frame.chain !== options.chain) {
            violation(
              `chain mismatch: client is on "${options.chain}", peer is on "${frame.chain}"`,
              CLOSE_CODES.chainMismatch,
            );
            return;
          }
          succeed(frame);
          return;
        }

        if (frame.t === "device_req") {
          const device = options.device;
          if (device === undefined) {
            options.logger.log(
              "warn",
              `ignored device_req from ${options.endpoint}: device control is not enabled on this node`,
            );
            return;
          }
          void receiveDeviceRequest(frame, {
            store: device.store,
            chain: options.chain,
            self: options.node,
            run: device.run,
            maxOutputChars: device.maxOutputChars,
            logger: options.logger,
          }).catch((error: unknown) => {
            options.logger.log(
              "error",
              `device_req from ${options.endpoint} failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
          return;
        }

        try {
          options.onFrame(frame);
        } catch (error) {
          // A throwing consumer ends this link, not the daemon.
          options.logger.log(
            "error",
            `frame handling failed for ${options.endpoint}: ${error instanceof Error ? error.message : String(error)}`,
          );
          violation("internal error handling frame", 1011);
        }
      });

      socket.on("close", (code: number, reason: Buffer) => {
        const open = settled;
        settled = true;
        if (handshakeTimer !== null) clearTimeout(handshakeTimer);
        settleClosed();
        const message = closeErrorMessage(code, reason.toString("utf8"), options.endpoint);
        options.logger.log("debug", message);
        if (open && session !== null) session.closeCode = code;
        if (!open) reject(new TransportError(message, !isTerminalClose(code), code));
      });

      socket.on("error", (error: Error) => {
        if (!settled) {
          failHandshake(new TransportError(`socket error for ${options.endpoint}: ${error.message}`, true));
        } else {
          options.logger.log("warn", `socket error for ${options.endpoint}: ${error.message}`);
        }
      });
    });
  }

  send(frame: Frame): boolean {
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    if (this.socket.bufferedAmount > this.maxBufferedBytes) {
      this.logger.log("warn", `send buffer to ${this.endpoint} is full; dropped ${frame.t} frame`);
      return false;
    }
    try {
      this.socket.send(encodeFrame(frame));
    } catch (error) {
      this.logger.log(
        "warn",
        `frame not sent to ${this.endpoint}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
    return true;
  }

  close(code = 1000, reason = ""): void {
    if (this.socket.readyState === WebSocket.CLOSED) return;
    // 123 bytes is the ws close-reason limit, not 120 characters.
    const bytes = Buffer.from(reason, "utf8");
    const safe =
      bytes.length <= 120
        ? reason
        : `${bytes.subarray(0, 117).toString("utf8").replace(/\uFFFD+$/, "")}...`;
    try {
      this.socket.close(code, safe);
    } catch {
      this.socket.terminate();
    }
  }
}

function encodeHello(parts: {
  chain: string;
  node: string;
  haveSeq: number;
  invite?: { readonly id: string; readonly secret: string };
}): string {
  const hello: HelloFrame = {
    t: "hello", v: PROTOCOL_VERSION, chain: parts.chain, node: parts.node, haveSeq: parts.haveSeq,
    ...(parts.invite === undefined
      ? {}
      : { inviteId: parts.invite.id, inviteSecret: parts.invite.secret }),
  };
  return JSON.stringify(hello);
}
