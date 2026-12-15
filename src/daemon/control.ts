import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { Event as ChainEvent, EventStore } from "../chain/store.js";
import { encodeFrame, PROTOCOL_VERSION, type TransportFrame } from "../protocol/index.js";
import type { ChainResponse, ControlRequest, DaemonState } from "./control-protocol.js";
import type { NotifyFrame } from "./notify.js";
import {
  normalizeImages,
  normalizeTextAttachments,
  type AttachedImage,
  type TextAttachment,
} from "../chain/attachments.js";
import {
  createWebHandler,
  defaultWebDist,
  isAllowedControlHost,
  isAllowedControlOrigin,
  isLoopbackAddress,
  isTailnetAddress,
} from "./control-http.js";
import { CONTROL_SUBPROTOCOL, controlTokenMatches, presentedControlToken } from "./control-credential.js";
import type { ControlPairing } from "./control-pairing.js";

/** One WebSocket protocol on the shared port. Same shape `ws` hands to `upgrade`. */
export type UpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

/** What the control socket needs to know about a removal: done, or why not. */
export type RemoveOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

export interface ControlServerOptions {
  readonly port: number;
  readonly host?: string;
  /**
   * The per-device control credential every /ws client must present (see
   * control-credential.ts). Required, with no unauthenticated mode: a
   * server that can be started without it will be, somewhere.
   */
  readonly controlToken: string;
  /**
   * One-time pairing codes (control-pairing.ts). When present,
   * `POST /pair` redeems a code for the control token, once. The
   * code is minted only through an authenticated control frame.
   */
  readonly pairing?: ControlPairing;
  /**
   * Where the built UI lives. Defaults to `ROAN_WEB_DIST`, then `web/dist`
   * next to the package root. A missing directory is not an error: the socket
   * still works and the page says the UI was not built.
   */
  readonly webDist?: string;
  /** The daemon's own output, served as text/plain at `/log` on this port. */
  readonly logText?: () => string;
  /**
   * Whether this address may open the control socket. Loopback by default:
   * the app runs on the same machine as the daemon it talks to. A wider bind
   * (`ROAN_HOST`) makes the UI reachable; the socket stays closed unless the
   * caller is local or the operator set `ROAN_ALLOW_REMOTE_CONTROL=1`.
   */
  readonly isLocal?: (address: string | undefined) => boolean;
  /**
   * Whether this address may load the UI and the log over HTTP. Everyone by
   * default. `/healthz` is never gated: peers use it to find each other.
   */
  readonly allowWeb?: (address: string | undefined) => boolean;
  /**
   * A page the daemon answers itself before the UI is looked at: where a
   * browser comes back to after a sign-in. Returns true when it answered.
   */
  readonly onPage?: (req: IncomingMessage, res: ServerResponse) => boolean;
  /**
   * Inbound webhooks (`POST /webhook`): the HMAC signature is the credential,
   * so this route is answered before the UI address gate. Off until the owner
   * sets a secret; the handler itself says so. Returns true when it answered.
   */
  readonly onWebhook?: (req: IncomingMessage, res: ServerResponse) => boolean;
  /** null until a chain exists on this machine. */
  readonly store: () => EventStore | null;
  readonly state: () => DaemonState;
  onMessage: (
    text: string,
    session?: string,
    echoId?: string,
    images?: readonly AttachedImage[],
    attachments?: readonly TextAttachment[],
  ) => void;
  /** Starts a new conversation without touching the old one. */
  readonly onNewSession?: (title?: string, ephemeral?: boolean) => string | null;
  /** Names a conversation differently; appended, never rewriting history. */
  readonly onRenameSession?: (session: string, title: string) => void;
  /**
   * Leaves the chain this node is in. The daemon archives the identity and the
   * chain and comes back up in onboarding; the connection the frame came in
   * on will drop on the way out.
   */
  readonly onLeaveChain?: () => void;
  /** Names a node differently; a fresh announcement, so it rides the chain. */
  readonly onRenameNode?: (node: string, name: string) => void;
  /**
   * Takes another device out of the chain: one `node_remove` event that every
   * device folds. The device itself is never removable from here — a machine
   * that is running is not a ghost, and its own announcement would put it back
   * on the next fold. A refusal is returned rather than thrown, because the app
   * shows the reason.
   */
  readonly onRemoveNode?: (node: string) => RemoveOutcome;
  /** Marks a point in the current conversation you can come back to. */
  readonly onCheckpoint?: (label?: string) => void;
  /** Starts a new conversation from an earlier point; nothing is deleted. */
  readonly onRewind?: (seq: number) => void;
  /**
   * Everything the app can ask that is not a chain action: list files, save a
   * schedule, change the model. The handler answers with one value, which goes
   * back as a reply frame with the same id.
   */
  readonly onRequest?: (
    kind: string,
    data: Record<string, unknown>,
    reply: (value: unknown) => void,
  ) => void;
  readonly onCreate: () => Promise<ChainResponse>;
  readonly onJoin: (code: string) => Promise<ChainResponse>;
  readonly log?: (message: string) => void;
}

export interface ControlServer {
  readonly port: number;
  /** `http://host:port`, the address to open in a browser. */
  readonly url: string;
  /**
   * Routes another WebSocket protocol on this same HTTP server — peer sync
   * lives on `/peer` that way, so a machine exposes one port and not three.
   * Returns the unmount, which removes the route if it is still the one there.
   */
  mountUpgrade(path: string, handler: UpgradeHandler): () => void;
  /** Push a chain event or a local frame to every connected app window. */
  broadcast(frame: ControlPush): void;
  /** Push a whole-state reply (used after create/join). */
  sendState(): void;
  close(): Promise<void>;
}

/**
 * A frame the daemon pushes to app windows. Chain frames go to peers too; a
 * stream fragment is local by design: the durable answer is the `assistant`
 * event, and only this device's screens need the text arriving early.
 */
export type ControlPush =
  | TransportFrame
  | NotifyFrame
  | {
      /**
       * A second copy of the app was started (a deep link click): it
       * forwarded its link here instead of opening a duplicate window.
       * `link` is null for a plain relaunch, which only asks for focus.
       */
      readonly t: "deep_link";
      readonly link: string | null;
    }
  | { readonly t: "stream"; readonly session: string | null; readonly kind: "assistant" | "reasoning"; readonly text: string }
  | { readonly t: "queue"; readonly session: string; readonly items: readonly string[] }
  | {
      readonly t: "ask_user";
      readonly id: string;
      readonly question: string;
      readonly options: readonly string[];
    }
  | {
      /** Background jobs that ended since the last turn; the owner sees a notice. */
      readonly t: "jobs_finished";
      readonly jobs: readonly { id: number; command: string; status: string }[];
    };

/** Events per backlog read when a client connects. */
const GREET_PAGE = 200;
/** A backlog frame stays near this size however large its events are. */
const GREET_FRAME_BYTES = 1024 * 1024;
/**
 * A client that stops draining may not buffer the daemon to death. Past
 * this the socket is closed, not silently dropped frames: a client that
 * missed an append would show a history that is not the chain, while a
 * reconnect re-greets it with the whole backlog.
 */
const MAX_BUFFERED_BYTES = 32 * 1024 * 1024;
/** One owner message, words only; attachments have their own caps. */
const MAX_MESSAGE_CHARS = 1_000_000;

/** A polite refusal on a socket that was about to become a WebSocket. */
function refuseUpgrade(socket: Duplex, status: number, reason: string, body: string): void {
  if (socket.destroyed) return;
  socket.write(
    "HTTP/1.1 " +
      String(status) +
      " " +
      reason +
      "\r\nconnection: close\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: " +
      String(Buffer.byteLength(body)) +
      "\r\n\r\n" +
      body,
  );
  socket.destroy();
}

/** `/healthz`, with or without a query string. */
function isHealthCheck(url: string | undefined): boolean {
  return (url ?? "").split("?")[0] === "/healthz";
}

/**
 * A peer authenticates with the chain token in a token query parameter. The
 * control socket's own credential travels differently (subprotocol, bearer
 * header, control query), so a request carrying the peer parameter is a
 * peer that dialed the wrong path.
 */
function presentsChainToken(req: IncomingMessage): boolean {
  try {
    return new URL(req.url ?? "/", "http://localhost").searchParams.has("token");
  } catch {
    return false;
  }
}

/**
 * The one port the app talks to: the built UI over HTTP, the chain frames on
 * `/ws`, and whatever else a sibling mounts (`/peer` for sync). Chain frames
 * for viewing and sending; control requests for onboarding. It never
 * replicates.
 */
export function startControlServer(options: ControlServerOptions): Promise<ControlServer> {
  const host = options.host ?? "127.0.0.1";
  const isLocal = options.isLocal ?? ((address: string | undefined) => isLoopbackAddress(address) || isTailnetAddress(address));
  const mounts = new Map<string, UpgradeHandler>();
  const clients = new Set<WebSocket>();

  const dist = options.webDist ?? process.env["ROAN_WEB_DIST"] ?? defaultWebDist();
  const web = createWebHandler({
    dist,
    ...(options.logText === undefined ? {} : { log: options.logText }),
    // The page carries the credential only to this device's own browser.
    // A tailnet browser loads the UI without it and presents the token it
    // was given; the shell hands its webview the value directly.
    // Loopback address alone is not enough: a DNS-rebound foreign page
    // also arrives from loopback, so the Host must name this device too.
    injectControlToken: (req) =>
      isLoopbackAddress(req.socket.remoteAddress) && isAllowedControlHost(req.headers["host"])
        ? options.controlToken
        : null,
    logAllowed: (req) =>
      (isLoopbackAddress(req.socket.remoteAddress) && isAllowedControlHost(req.headers["host"])) ||
      controlTokenMatches(presentedControlToken(req), options.controlToken),
  });
  const server = createServer((req, res) => {
    if (options.onWebhook?.(req, res) === true) return;
    const allowWeb = options.allowWeb;
    if (allowWeb !== undefined && !isHealthCheck(req.url) && !allowWeb(req.socket.remoteAddress)) {
      const body = "the Roan UI on this device is only open to the device itself\n";
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8", "content-length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (isInstanceLink(req)) {
      handleInstanceLink(req, res);
      return;
    }
    if (isPairRedeem(req)) {
      handlePairRedeem(req, res);
      return;
    }
    if (options.onPage?.(req, res) === true) return;
    web(req, res);
  });
  const wss = new WebSocketServer({
    noServer: true,
    // Attachments cap at ~6.4M chars of image data plus text; 16 MiB is
    // generous headroom and stops one frame from buffering unboundedly
    // (the ws default is 100 MiB).
    maxPayload: 16 * 1024 * 1024,
    // The app offers ["roan-control", <token>]; selecting the named
    // protocol is what lets a browser complete the handshake at all.
    handleProtocols: (protocols) => (protocols.has(CONTROL_SUBPROTOCOL) ? CONTROL_SUBPROTOCOL : false),
  });

  const log = (message: string): void => options.log?.(message);

  /**
   * Single-instance forwarding: a second copy of the desktop app
   * POSTs its deep link here (loopback + control credential, like
   * every control surface) instead of opening a duplicate window.
   * The link is broadcast to connected app windows and the answer
   * says how many windows heard it; zero means the second copy
   * should open its own window after all. The link itself is never
   * logged — join links carry a secret.
   */
  function isInstanceLink(req: IncomingMessage): boolean {
    try {
      return new URL(req.url ?? "/", "http://localhost").pathname === "/instance/link";
    } catch {
      return false;
    }
  }

  function isPairRedeem(req: IncomingMessage): boolean {
    try {
      return new URL(req.url ?? "/", "http://localhost").pathname === "/pair";
    } catch {
      return false;
    }
  }

  /**
   * Redeem a pairing code for the control token, exactly once. The
   * code is the credential here, so this route is unauthenticated by
   * design — and therefore origin-checked (a website may not guess
   * codes through the owner's browser), body-capped, rate-limited by
   * the pairing store, and answered no-store. Neither code nor token
   * is ever logged.
   */
  function handlePairRedeem(req: IncomingMessage, res: ServerResponse): void {
    const answer = (status: number, body: Record<string, unknown>): void => {
      const text = JSON.stringify(body) + "\n";
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(text),
        "cache-control": "no-store",
      });
      res.end(text);
    };
    if (options.pairing === undefined) {
      answer(404, { ok: false, error: "pairing is not available on this daemon" });
      return;
    }
    if (req.method !== "POST") {
      answer(405, { ok: false, error: "POST only" });
      return;
    }
    if (!isAllowedControlOrigin(req.headers["origin"])) {
      log("control: refused a pairing attempt from a foreign origin");
      answer(403, { ok: false, error: "this origin may not pair" });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let refused = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= 4096) chunks.push(chunk);
      else if (!refused) {
        // Answer and cut the upload off now; waiting for "end" lets a
        // sender stream forever into a route that already said no.
        refused = true;
        answer(413, { ok: false, error: "code too large" });
        req.destroy();
      }
    });
    req.on("end", () => {
      if (refused) return;
      if (size > 4096) {
        answer(413, { ok: false, error: "code too large" });
        return;
      }
      let code = "";
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        if (typeof parsed["code"] === "string") code = parsed["code"];
      } catch {
        answer(400, { ok: false, error: "body must be JSON with a code" });
        return;
      }
      const source = req.socket.remoteAddress ?? "unknown";
      const result = options.pairing?.redeem(code, source) ?? { ok: false as const, reason: "none" as const };
      if (!result.ok) {
        log(`control: pairing refused (${result.reason})`);
        answer(result.reason === "rate-limited" ? 429 : 401, {
          ok: false,
          reason: result.reason,
          error:
            result.reason === "rate-limited"
              ? "too many pairing attempts; wait five minutes, then ask for a new code in Settings \u2192 Sync on the other device"
              : result.reason === "expired"
                ? "that pairing code has expired; make a new one in Settings \u2192 Sync \u2192 Pair another browser on the other device and enter it within five minutes"
                : "that pairing code is not valid; check the typing, or make a new code in Settings \u2192 Sync on the other device (a new code replaces the old one)",
        });
        return;
      }
      log("control: a browser paired with a one-time code");
      answer(200, { ok: true, controlToken: options.controlToken });
    });
  }

  function handleInstanceLink(req: IncomingMessage, res: ServerResponse): void {
    const answer = (status: number, body: Record<string, unknown>): void => {
      const text = JSON.stringify(body) + "\n";
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(text),
        "cache-control": "no-store",
      });
      res.end(text);
    };
    if (req.method !== "POST") {
      answer(405, { ok: false, error: "POST only" });
      return;
    }
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      answer(403, { ok: false, error: "instance forwarding is loopback only" });
      return;
    }
    if (!controlTokenMatches(presentedControlToken(req), options.controlToken)) {
      log("control: refused an unauthenticated instance forward");
      answer(401, { ok: false, error: "the control credential is required" });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let refused = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= 8192) chunks.push(chunk);
      else if (!refused) {
        // Answer and cut the upload off now; waiting for "end" lets a
        // sender stream forever into a route that already said no.
        refused = true;
        answer(413, { ok: false, error: "link too large" });
        req.destroy();
      }
    });
    req.on("end", () => {
      if (refused) return;
      if (size > 8192) {
        answer(413, { ok: false, error: "link too large" });
        return;
      }
      let link: string | null = null;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        if (typeof parsed["link"] === "string" && parsed["link"].startsWith("roan://")) {
          link = parsed["link"];
        } else if (parsed["link"] !== undefined && parsed["link"] !== null) {
          answer(400, { ok: false, error: "link must be a roan:// link or null" });
          return;
        }
      } catch {
        answer(400, { ok: false, error: "body must be JSON" });
        return;
      }
      const frame = JSON.stringify({ t: "deep_link", link });
      let delivered = 0;
      for (const client of clients) {
        if (client.readyState === client.OPEN) {
          client.send(frame);
          delivered += 1;
        }
      }
      log(`control: forwarded a ${link === null ? "relaunch" : "deep link"} to ${String(delivered)} window(s)`);
      answer(200, { ok: true, clients: delivered });
    });
  }

  server.on("upgrade", (req, socket, head) => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      refuseUpgrade(socket, 400, "Bad Request", "bad request\n");
      return;
    }

    const mounted = mounts.get(pathname);
    if (mounted !== undefined) {
      mounted(req, socket, head);
      return;
    }

    // `/` is the legacy path the app connected to before `/ws` existed; both
    // speak the same frames.
    if (pathname !== "/ws" && pathname !== "/") {
      refuseUpgrade(socket, 404, "Not Found", "no websocket on " + pathname + "\n");
      return;
    }
    if (presentsChainToken(req)) {
      log("control: refused a peer token on " + pathname + " (peers live on /peer)");
      refuseUpgrade(socket, 403, "Forbidden", "the control socket takes no chain token; peers connect on /peer\n");
      return;
    }
    if (!isLocal(req.socket.remoteAddress)) {
      log(
        "control: refused " +
          (req.socket.remoteAddress ?? "unknown") +
          " on " +
          pathname +
          " (loopback only; set ROAN_ALLOW_REMOTE_CONTROL=1 to allow it)",
      );
      refuseUpgrade(
        socket,
        403,
        "Forbidden",
        "the control socket is loopback only; set ROAN_ALLOW_REMOTE_CONTROL=1 on the daemon to allow remote control\n",
      );
      return;
    }

    if (!isAllowedControlOrigin(req.headers["origin"])) {
      log("control: refused a browser origin that is not the app on " + pathname);
      refuseUpgrade(socket, 403, "Forbidden", "this origin may not open the Roan control socket\n");
      return;
    }
    if (!controlTokenMatches(presentedControlToken(req), options.controlToken)) {
      // No value in the log, ever: the refusal is the whole story.
      log("control: refused an unauthenticated client on " + pathname);
      refuseUpgrade(
        socket,
        401,
        "Unauthorized",
        "the control socket needs this device's credential (secrets/control-token)\n",
      );
      return;
    }

    wss.handleUpgrade(req, socket, head, (client) => wss.emit("connection", client, req));
  });

  const send = (socket: WebSocket, payload: unknown): void => {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      log("control: closing an app window that is not draining its socket");
      clients.delete(socket);
      try {
        socket.close(1013, "not draining");
      } catch {
        socket.terminate();
      }
      return;
    }
    try {
      socket.send(typeof payload === "string" ? payload : JSON.stringify(payload));
    } catch (error) {
      // One dead window must not take the broadcast, or the daemon, with it.
      log(`control: send to an app window failed: ${error instanceof Error ? error.message : String(error)}`);
      clients.delete(socket);
    }
  };

  const greet = (socket: WebSocket): void => {
    const store = options.store();
    if (!store) {
      send(socket, { t: "state", data: options.state() });
      return;
    }
    const st = options.state();
    send(socket, encodeFrame({ t: "hello", v: PROTOCOL_VERSION, chain: st.chain ?? "", node: st.node ?? "", haveSeq: st.head }));
    send(socket, { t: "state", data: st });
    // The whole backlog, in frames the client can absorb one at a time.
    // This used to stop at 10_000 events: a longer chain greeted the app
    // with a silently truncated history and no way to ask for the rest.
    const chain = st.chain ?? "";
    let cursor = 1;
    for (;;) {
      const page = store.read(chain, cursor, GREET_PAGE);
      if (page.length === 0) break;
      // Split by bytes, not only by count: 200 photo events are one frame
      // no client should have to swallow whole, and a single event larger
      // than the budget still travels alone rather than never.
      let batch: ChainEvent[] = [];
      let batchBytes = 0;
      const flush = (): void => {
        if (batch.length > 0) send(socket, encodeFrame({ t: "events", events: batch }));
        batch = [];
        batchBytes = 0;
      };
      for (const event of page) {
        const size = JSON.stringify(event).length;
        if (batch.length > 0 && batchBytes + size > GREET_FRAME_BYTES) flush();
        batch.push(event);
        batchBytes += size;
      }
      flush();
      if (page.length < GREET_PAGE) break;
      cursor = (page[page.length - 1]?.seq ?? cursor) + 1;
      if (socket.readyState !== socket.OPEN) break;
    }
  };

  const broadcast = (frame: ControlPush): void => {
    let text: string;
    try {
      text = JSON.stringify(frame);
    } catch (error) {
      log(`control: broadcast frame is not serialisable: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    for (const client of [...clients]) send(client, text);
  };

  const sendState = (): void => {
    const payload = { t: "state", data: options.state() };
    for (const client of clients) send(client, payload);
  };

  wss.on("connection", (socket) => {
    clients.add(socket);
    try {
      greet(socket);
    } catch (error) {
      // A corrupt row or a failing state read greets one window with an
      // error; it never takes the daemon down for every other window.
      log(`control: greeting an app window failed: ${error instanceof Error ? error.message : String(error)}`);
      send(socket, {
        t: "control_error",
        message: "the daemon could not read the chain to greet this window; check the log",
      });
    }

    socket.on("message", (raw) => {
      try {
        handleMessage(socket, raw);
      } catch (error) {
        // Hostile or merely broken input ends here. Nothing a frame can
        // contain — null, an array, a handler that throws on it — may
        // escape the socket handler and kill the daemon.
        log(`control: frame handling failed: ${error instanceof Error ? error.message : String(error)}`);
        send(socket, {
          t: "control_error",
          message: "that frame could not be handled; the daemon is still running",
        });
      }
    });
  });

  const handleMessage = (socket: WebSocket, raw: unknown): void => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
      const frame = parsed as Record<string, unknown>;

      const type = frame["t"];
      if (type === "hello") {
        // Two different handshakes reach this branch, and only one of them is
        // a peer: a peer hello carries the chain token and belongs on `/peer`.
        // The app's own client sends a tokenless hello on `/ws` — answering it
        // with 1008 is what made every client look disconnected while the
        // daemon was running perfectly well.
        if (typeof frame["token"] === "string") {
          log("control: refused a peer hello on /ws (peers connect on /peer)");
          socket.close(1008, "peer protocol lives on /peer");
          clients.delete(socket);
          return;
        }
        const current = options.state();
        send(socket, {
          t: "hello",
          v: 1,
          chain: current.chain,
          node: current.node,
          haveSeq: current.head,
        });
        send(socket, { t: "state", data: current });
        return;
      }
      if (type === "state") {
        send(socket, { t: "state", data: options.state() });
        return;
      }
      if (type === "create_chain" || type === "join_chain") {
        const code = typeof frame["code"] === "string" ? frame["code"] : "";
        const run = async (): Promise<void> => {
          try {
            const response = type === "create_chain" ? await options.onCreate() : await options.onJoin(code);
            send(socket, response);
            greet(socket);
          } catch (err) {
            send(socket, { t: "control_error", message: err instanceof Error ? err.message : String(err) });
          }
        };
        void run();
        return;
      }
      if (type === "append") {
        const event = frame["event"] as { id?: unknown; data?: unknown } | undefined;
        const data = event?.data as
          | { text?: unknown; session?: unknown; image?: unknown; images?: unknown; attachments?: unknown }
          | null
          | undefined;
        const text = data && typeof data.text === "string" ? data.text : "";
        if (!text.trim()) return;
        if (text.length > MAX_MESSAGE_CHARS) {
          send(socket, {
            t: "control_error",
            message: `that message is too large (${String(text.length)} characters; the limit is ${String(MAX_MESSAGE_CHARS)}) — attach the long part as a text file instead`,
          });
          return;
        }
        // The daemon writes the message, because only it can decide which
        // session it belongs to and keep that decision in the same order. The
        // client's event id travels along: the app drops its pending bubble
        // when the echo with the same id arrives, so the sent message never
        // shows up twice.
        const session =
          data && typeof data.session === "string" && data.session.length <= 512
            ? data.session
            : undefined;
        // Photos: `images` for several, the older single `image` still read.
        // Text files ride inline as `attachments` (name + content), capped
        // in chain/attachments.ts; anything malformed is dropped, never
        // allowed to fail the words it came with.
        const images = normalizeImages(data?.image, data?.images);
        const attachments = normalizeTextAttachments(data?.attachments);
        const echoId =
          event !== undefined &&
          typeof event.id === "string" &&
          event.id.length > 0 &&
          event.id.length <= 512
            ? event.id
            : undefined;
        options.onMessage(
          text,
          session,
          echoId,
          images.length > 0 ? images : undefined,
          attachments.length > 0 ? attachments : undefined,
        );
      }
      if (type === "checkpoint") {
        options.onCheckpoint?.(typeof frame["label"] === "string" ? frame["label"] : undefined);
      }
      if (type === "rewind") {
        const seq = frame["seq"];
        if (typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 1) {
          options.onRewind?.(seq);
        }
      }
      // Anything the app asks that is not a chain action: files, schedules,
      // models. One request, one reply carrying the same id.
      if (
        options.onRequest !== undefined &&
        typeof type === "string" &&
        type !== "state" &&
        type !== "append" &&
        type !== "new_session" &&
        type !== "rename_session" &&
        type !== "leave_chain" &&
        type !== "rename_node" &&
        type !== "node_remove" &&
        type !== "checkpoint" &&
        type !== "rewind"
      ) {
        // Correlation rides on `req`: `id` belongs to the request data (a
        // provider account id, for instance) and must not double as the reply
        // address.
        const id = typeof frame["req"] === "string" ? frame["req"] : null;
        let answered = false;
        const reply = (value: unknown): void => {
          if (answered || id === null) return;
          answered = true;
          send(socket, { t: "reply", id, data: value });
        };
        // Sent straight back to the socket that asked: a reply is not part of
        // the chain protocol, so it must not go through the peer encoder. A
        // handler that throws or rejects answers with an error reply; an
        // unhandled rejection would kill the daemon over one bad request.
        void Promise.resolve()
          .then(() => options.onRequest?.(type, frame as Record<string, unknown>, reply))
          .catch((error: unknown) => {
            log(`control: request ${type.slice(0, 64)} failed: ${error instanceof Error ? error.message : String(error)}`);
            reply({ error: error instanceof Error ? error.message : String(error) });
          });
        return;
      }
      if (type === "new_session") {
        const title =
          typeof frame["title"] === "string" ? frame["title"].slice(0, 512) : undefined;
        const ephemeral = frame["ephemeral"] === true;
        // Tell the caller which conversation it just opened: without the id the
        // client keeps showing whatever it guessed was the newest one.
        const session = options.onNewSession?.(title, ephemeral) ?? null;
        send(socket, { t: "new_session", ...(session !== null ? { session } : {}) });
      }
      if (type === "rename_session") {
        const session = typeof frame["session"] === "string" ? frame["session"] : "";
        const title = typeof frame["title"] === "string" ? frame["title"].trim() : "";
        if (session.length > 0 && title.length > 0) options.onRenameSession?.(session, title);
      }
      if (type === "leave_chain") {
        options.onLeaveChain?.();
      }
      if (type === "rename_node") {
        const node = typeof frame["node"] === "string" ? frame["node"] : "";
        const name = typeof frame["name"] === "string" ? frame["name"].trim() : "";
        if (node.length > 0 && name.length > 0) options.onRenameNode?.(node, name);
      }
      if (type === "node_remove") {
        const wanted = typeof frame["node"] === "string" ? frame["node"].trim() : "";
        if (wanted.length === 0) {
          send(socket, {
            t: "control_error",
            message: "node_remove needs the id of the device to remove",
          });
          return;
        }
        const result = options.onRemoveNode?.(wanted) ?? {
          ok: false,
          message: "this daemon cannot remove devices",
        };
        // Only a refusal says anything: on success the chain itself is the
        // answer, and the app sees it as the usual append plus state push.
        if (!result.ok) send(socket, { t: "control_error", message: result.message });
      }
  };

  wss.on("connection", (socket) => {
    socket.on("close", () => clients.delete(socket));
    socket.on("error", () => clients.delete(socket));
  });

  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(options.port, host, () => {
      server.off("error", onError);
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : options.port;
      resolve({
        port,
        url: "http://" + host + ":" + String(port),
        mountUpgrade(path: string, handler: UpgradeHandler): () => void {
          mounts.set(path, handler);
          return () => {
            if (mounts.get(path) === handler) mounts.delete(path);
          };
        },
        broadcast,
        sendState,
        close: () =>
          new Promise<void>((done) => {
            for (const client of clients) client.close();
            wss.close();
            // Keep-alive HTTP sockets (the page and its assets) would otherwise
            // hold the close open until they time out.
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
