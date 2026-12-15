import { isFontSizeSetting, migrateAccent, migrateFlavor } from "./appearance.js";
import type { AccentSetting, FontSizeSetting, ThemeSetting } from "./appearance.js";
import { parseKeybindings, type KeybindingOverrides } from "../../src/keybindings.js";

export type { KeybindingOverrides };

export type { AccentSetting, FontSizeSetting, ThemeSetting };

/** How hard the model is asked to think before answering; saved in the config. */
export type EffortLevel = "low" | "normal" | "high";

/**
 * The chain: one append-only list of events shared by every node.
 *
 * This file owns the wire format and the list. It knows nothing about React and
 * nothing about the host shell, so it can be exercised against a fake socket.
 *
 * Frames (JSON, one per WebSocket message):
 *   client → daemon  { t: "hello", v: 1, chain, node, haveSeq }
 *                    { t: "append", event }
 *   daemon → client  { t: "hello", v: 1, chain, node, haveSeq }
 *                    { t: "events", events }
 *                    { t: "append", event }
 *
 * `haveSeq` means "this is the last sequence number I hold". A client sends it
 * on every (re)connect; the daemon answers with hello (identity) and then the
 * events the client is missing, followed by live appends. Sequence numbers are
 * assigned by the daemon that runs the turn, never by this client: the event we
 * append carries `seq: 0` and is replaced by the daemon's copy, matched on `id`.
 */

export const KNOWN_EVENT_TYPES = [
  "message",
  "assistant",
  "tool_call",
  "tool_result",
  "error",
  "turn_start",
  "turn_end",
  "env",
] as const;

export type KnownEventType = (typeof KNOWN_EVENT_TYPES)[number];

/** Known types get completion; unknown ones are kept so an old client survives a new event. */
export type EventType = KnownEventType | (string & {});

export interface ChainEvent {
  v: 1;
  chain: string;
  seq: number;
  id: string;
  node: string;
  ts: number;
  type: EventType;
  data: unknown;
}

export interface HelloFrame {
  t: "hello";
  v: 1;
  chain: string;
  node: string;
  haveSeq: number;
}

export interface EventsFrame {
  t: "events";
  events: ChainEvent[];
}

export interface AppendFrame {
  t: "append";
  event: ChainEvent;
}

/** The daemon's answer to "make me a chain", with the code for the next device. */
export interface ChainCreatedFrame {
  t: "chain";
  chain: string;
  node: string;
  invite?: string;
  inviteExpiresAt?: number;
}

export interface InviteSummary {
  readonly id: string;
  readonly expiresAt: number;
  readonly status: "pending" | "redeemed" | "revoked" | "expired";
  readonly createdBy: string;
  readonly redeemedBy: string | null;
}

/** The daemon's own view of where it is; carries the invite code. */
export interface DaemonStateFrame {
  t: "state";
  data: {
    chain: string | null;
    node: string | null;
    invite?: string | null;
    inviteExpiresAt?: number | null;
    invites?: InviteSummary[];
    revokedNodes?: { node: string; name: string }[];
    selfRevoked?: boolean;
    model?: string;
    provider?: string;
    modelConfigured?: boolean;
    setupGuideDismissed?: boolean;
    theme?: ThemeSetting;
    fontSize?: FontSizeSetting;
    accent?: AccentSetting;
    permissionMode?: "ask" | "accept-edits" | "open";
    keybindings?: KeybindingOverrides;
    peers?: string[];
    nodes?: { node: string; name: string; host: string; port: number; live?: boolean; lastSeen?: number | null }[];
    sessions?: { id: string; title: string; messages: number; ephemeral?: boolean; pinned?: boolean; branchOf?: { session: string; seq: number } }[];
    archivedSessions?: { id: string; title: string; messages: number }[];
    activeSession?: string | null;
    sync?: {
      targetHead: number | null;
      upToDate: boolean;
      grants?: readonly { node: string; enabled: boolean }[];
      test?: {
        probe: { id: string; seq: number; at: number; by: string };
        nodes: readonly {
          node: string;
          head: number | null;
          confirmed: boolean;
          lastSeen: number | null;
          connected: boolean;
        }[];
        pending: readonly string[];
        ok: boolean;
      };
      peers?: readonly {
        node: string;
        endpoint: string;
        direction: "inbound" | "outbound";
        connected: boolean;
        head: number | null;
        lastSeen: number | null;
        status: string;
      }[];
    };
  };
}

/** The daemon opened a conversation and says which one it is. */
export interface NewSessionFrame {
  t: "new_session";
  session?: string;
}

/** The daemon refused: bad code, wrong chain, already onboarding. */
export interface ControlErrorFrame {
  t: "control_error";
  message: string;
}

/** The daemon's answer to a request; carries the same id back. */
export interface ReplyFrame {
  t: "reply";
  id: string;
  data: unknown;
}

/** The daemon says something ended or is waiting; the app may notify. */
export interface NotifyFrame {
  t: "notify";
  kind: "turn_done" | "job_done" | "approval" | "question";
  title: string;
  body: string;
  session?: string;
}

/**
 * A second copy of the app forwarded its deep link (or a plain
 * relaunch, link null) through the daemon instead of opening a
 * duplicate window.
 */
export interface DeepLinkFrame {
  t: "deep_link";
  link: string | null;
}

export type ServerFrame =
  | DeepLinkFrame
  | HelloFrame
  | EventsFrame
  | AppendFrame
  | ChainCreatedFrame
  | DaemonStateFrame
  | ControlErrorFrame
  | NewSessionFrame
  | StreamFrame
  | QueueFrame
  | AskUserFrame
  | JobsFinishedFrame
  | NotifyFrame
  | ReplyFrame;

/** A question the agent is waiting on; the owner answers it in the app. */
export interface AskUserFrame {
  t: "ask_user";
  id: string;
  question: string;
  options: readonly string[];
}

/** Background jobs that ended since the last turn, pushed with the turn's note. */
export interface JobsFinishedFrame {
  t: "jobs_finished";
  jobs: readonly { id: number; command: string; status: string }[];
}

/** Messages waiting for the running turn to end, pushed when the queue changes. */
export interface QueueFrame {
  t: "queue";
  session: string;
  items: readonly string[];
}

/** A fragment of the answer or the reasoning, pushed while a turn runs. */
export interface StreamFrame {
  t: "stream";
  session: string | null;
  kind: "assistant" | "reasoning";
  text: string;
}

export interface ClientHelloFrame {
  t: "hello";
  v: 1;
  chain: string;
  node: string;
  haveSeq: number;
}

/** Control requests: creating, joining, sessions, checkpoints. */
export interface ControlRequestFrame {
  /** Known chain actions plus any request the daemon answers. */
  t: string;
  /** Correlation id for request/reply; `id` stays free for request data. */
  req?: string;
  id?: string;
  code?: string;
  title?: string;
  session?: string;
  node?: string;
  name?: string;
  label?: string;
  seq?: number;
  path?: string;
  content?: string;
  query?: string;
  provider?: string;
  model?: string;
  jobs?: unknown[];
}

export type ClientFrame = ClientHelloFrame | AppendFrame | ControlRequestFrame;

export type ConnectionStatus =
  | "idle"
  | "connecting"
  | "open"
  | "reconnecting"
  | "closed";

export interface PendingMessage {
  id: string;
  text: string;
  ts: number;
  /** True while the daemon has not been reached yet; it sends on reconnect. */
  queued?: boolean;
}

export interface ChainSnapshot {
  status: ConnectionStatus;
  /** Chain id from the daemon's hello; null until the first successful hello. */
  chain: string | null;
  /** This device's name, as sent in every event. */
  node: string;
  /** The daemon that answered, for display and debugging. */
  peer: string | null;
  events: readonly ChainEvent[];
  /** Messages appended locally and not yet echoed by the daemon. */
  pending: readonly PendingMessage[];
  lastSeq: number;
  error: string | null;
  /**
   * "auth" when the connection keeps being refused before it ever opens
   * (missing or stale control credential), so the banner can say that
   * instead of "daemon not answering". Null for an ordinary disconnect.
   */
  connectionIssue: "auth" | null;
  /** Catppuccin flavour; Mocha is the default. */
  theme: ThemeSetting;
  /** Text size and accent colour, synced like the theme. */
  fontSize: FontSizeSetting;
  accent: AccentSetting;
  /** Permission preset over the tool rules; open is the default. */
  permissionMode: "ask" | "accept-edits" | "open";
  /** Keybinding overrides from synced settings; defaults fill the rest. */
  keybindings: KeybindingOverrides;
  /** The model this device answers with. */
  model?: string;
  /** The provider that model belongs to, as the daemon configured it. */
  provider?: string;
  /** A model was chosen, not the untouched first-run default. Undefined until state arrives. */
  modelConfigured?: boolean;
  /** The synced first-run setup guide dismissal. */
  setupGuideDismissed: boolean;
  /** The outstanding one-time invite code, or null when none is minted. */
  invite: string | null;
  /** When that invite stops working, epoch ms. */
  inviteExpiresAt: number | null;
  /** Every invite the chain knows, oldest first. */
  invites: readonly InviteSummary[];
  /** Devices revoked for good; they cannot sync or rejoin as themselves. */
  revokedNodes: readonly { node: string; name: string }[];
  /** This device itself was revoked by another member. */
  selfRevoked: boolean;
  /** Conversations in this chain, oldest first. */
  sessions: readonly SessionSummary[];
  /** Conversations the owner archived: still in the chain, out of the drawer. */
  archivedSessions: readonly SessionSummary[];
  /** The conversation this device is looking at. */
  activeSession: string | null;
  /** Nodes currently connected to this daemon. */
  peers: readonly string[];
  /** Every node that announced itself in this chain, newest fact per node. */
  nodes: readonly NodeSummary[];
  /** How this device stands against the chain it joined: target head and whether it got there. */
  sync?: {
    targetHead: number | null;
    upToDate: boolean;
    grants?: readonly { node: string; enabled: boolean }[];
    test?: SyncTestReport;
    peers?: readonly SyncPeerLink[];
  };
  /** A question the agent is waiting on, shown above the composer. */
  ask: {
    id: string;
    question: string;
    options: readonly string[];
  } | null;
  /** Background jobs that ended since the last turn, for the owner's notice. */
  jobsFinished: {
    jobs: readonly { id: number; command: string; status: string }[];
    at: number;
  } | null;
  /** The newest desktop-notification frame from the daemon, with its stamp. */
  notify: { frame: NotifyFrame; at: number } | null;
  /** Messages queued while a turn runs, for the strip above the composer. */
  queued: {
    session: string;
    items: readonly string[];
  } | null;
  /** Text a turn is streaming right now; null between turns. */
  stream: {
    session: string | null;
    kind: "assistant" | "reasoning";
    text: string;
  } | null;
}

export interface NodeSummary {
  readonly node: string;
  readonly name: string;
  readonly host: string;
  readonly port: number;
  /** The daemon says this node is alive (self, or a peer with a fresh sign of life). */
  readonly live?: boolean;
  readonly lastSeen?: number | null;
}

/** The newest sync self-test, as the daemon reports it. */
export interface SyncTestReport {
  probe: { id: string; seq: number; at: number; by: string };
  nodes: readonly {
    node: string;
    head: number | null;
    confirmed: boolean;
    lastSeen: number | null;
    connected: boolean;
  }[];
  pending: readonly string[];
  ok: boolean;
}

/** One peer link as the daemon reports it, for the Sync screen. */
export interface SyncPeerLink {
  node: string;
  endpoint: string;
  direction: "inbound" | "outbound";
  connected: boolean;
  head: number | null;
  lastSeen: number | null;
  status: string;
}

export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  readonly messages: number;
  readonly ephemeral?: boolean;
  /** Pinned by the owner: listed before unpinned conversations. */
  readonly pinned?: boolean;
  /** Set when this conversation branched from an earlier point in another. */
  readonly branchOf?: { readonly session: string; readonly seq: number };
}

/** An open turn: a turn_start with no matching turn_end. */
export interface OpenTurn {
  owner: string;
  startId: string;
  since: number;
}

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export interface ChainClientOptions {
  url: string;
  node: string;
  /**
   * This device's control credential, presented as a WebSocket
   * subprotocol. Without it the daemon refuses the socket; the shell or
   * the loopback page hands it over (see host.ts).
   */
  controlToken?: string | null;
  /** Known chain id, if the shell has one from a previous run. */
  chain?: string | null;
  /** Injection point for tests. Defaults to the global WebSocket. */
  socketFactory?: (url: string, protocols?: string[]) => SocketLike;
  /** Injection point for tests. */
  now?: () => number;
  /** Injection point for tests. */
  newId?: () => string;
  /** Reconnect backoff. `false` disables reconnecting (tests). */
  reconnect?: { minMs?: number; maxMs?: number } | false;
}

const OPEN = 1;
const DEFAULT_BACKOFF: { minMs: number; maxMs: number } = { minMs: 400, maxMs: 8_000 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Bounds for daemon payloads (round 9 fuzz/chaos). The daemon is this
 * device's own, but a frame is still untrusted input to the renderer:
 * a wrong-typed nested field used to reach React as a child and crash
 * the whole app (an invite `status` object, a session `title` object,
 * a null sync-test probe), and unbounded strings/arrays could grow the
 * snapshot without limit. Identity fields are rejected when oversized
 * (clipping an id would corrupt it); display strings are clipped;
 * counts must be finite non-negative integers. Caps are generous —
 * far above anything the daemon legitimately sends.
 */
const MAX_ID_CHARS = 512;
const MAX_TITLE_CHARS = 500;
const MAX_NAME_CHARS = 200;
const MAX_DISPLAY_CHARS = 2_000;
const MAX_QUESTION_CHARS = 4_000;
const MAX_OPTION_CHARS = 500;
const MAX_OPTIONS = 20;
const MAX_QUEUE_ITEMS = 100;
const MAX_LIST_ENTRIES = 10_000;
const MAX_STREAM_FRAME_CHARS = 65_536;
/** The live stream copy never grows past this; the durable event replaces it. */
export const MAX_STREAM_CHARS = 1_000_000;

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_CHARS;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isStamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/** A display string: the value clipped, or the fallback when not a string. */
function display(value: unknown, max: number, fallback = ""): string {
  return typeof value === "string" ? clip(value, max) : fallback;
}

/** First occurrence wins; later duplicates of an id are dropped. */
function dedupeBy<T>(entries: readonly T[], key: (entry: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const entry of entries) {
    const id = key(entry);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(entry);
  }
  return out;
}

function isChainEvent(value: unknown): value is ChainEvent {
  if (!isRecord(value)) return false;
  return (
    value.v === 1 &&
    isId(value.chain) &&
    isCount(value.seq) &&
    isId(value.id) &&
    isId(value.node) &&
    isStamp(value.ts) &&
    typeof value.type === "string" &&
    value.type.length > 0 &&
    value.type.length <= 128
  );
}

function parseSessionSummary(value: unknown): SessionSummary | null {
  if (!isRecord(value) || !isId(value.id)) return null;
  const title = display(value.title, MAX_TITLE_CHARS).trim();
  const branchOf =
    isRecord(value.branchOf) && isId(value.branchOf.session) && isCount(value.branchOf.seq)
      ? { session: value.branchOf.session, seq: value.branchOf.seq }
      : undefined;
  return {
    id: value.id,
    // An empty title would leave the rail row with no accessible name.
    title: title.length > 0 ? title : "Untitled chat",
    messages: isCount(value.messages) ? value.messages : 0,
    ...(value.ephemeral === true ? { ephemeral: true } : {}),
    ...(value.pinned === true ? { pinned: true } : {}),
    ...(branchOf === undefined ? {} : { branchOf }),
  };
}

function parseSessionList(value: unknown): SessionSummary[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const parsed: SessionSummary[] = [];
  for (const entry of value.slice(0, MAX_LIST_ENTRIES)) {
    const session = parseSessionSummary(entry);
    if (session !== null) parsed.push(session);
  }
  return dedupeBy(parsed, (session) => session.id);
}

const INVITE_STATUSES = ["pending", "redeemed", "revoked", "expired"] as const;

function parseSyncTest(value: unknown): SyncTestReport | undefined {
  if (!isRecord(value) || !isRecord(value.probe)) return undefined;
  const probe = value.probe;
  if (!isId(probe.id) || !isCount(probe.seq) || !isStamp(probe.at) || !isId(probe.by)) {
    return undefined;
  }
  const nodes: SyncTestReport["nodes"][number][] = [];
  if (Array.isArray(value.nodes)) {
    for (const entry of value.nodes.slice(0, MAX_LIST_ENTRIES)) {
      if (!isRecord(entry) || !isId(entry.node)) continue;
      nodes.push({
        node: entry.node,
        head: isCount(entry.head) ? entry.head : null,
        confirmed: entry.confirmed === true,
        lastSeen: isStamp(entry.lastSeen) ? entry.lastSeen : null,
        connected: entry.connected === true,
      });
    }
  }
  const pending = Array.isArray(value.pending)
    ? dedupeBy(
        value.pending.filter(isId).slice(0, MAX_LIST_ENTRIES),
        (entry) => entry,
      )
    : [];
  return {
    probe: { id: probe.id, seq: probe.seq, at: probe.at, by: probe.by },
    nodes: dedupeBy(nodes, (entry) => entry.node),
    pending,
    ok: value.ok === true,
  };
}

/** Parses one raw message into a frame, or null when it is not one we speak. */
export function parseFrame(raw: unknown): ServerFrame | null {
  if (typeof raw !== "string") return null;

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.t !== "string") return null;

  if (value.t === "hello") {
    if (value.v !== 1 || !isId(value.chain) || !isId(value.node) || !isCount(value.haveSeq)) {
      return null;
    }
    return { t: "hello", v: 1, chain: value.chain, node: value.node, haveSeq: value.haveSeq };
  }

  if (value.t === "events") {
    if (!Array.isArray(value.events)) return null;
    return { t: "events", events: value.events.filter(isChainEvent) };
  }

  if (value.t === "append") {
    if (!isChainEvent(value.event)) return null;
    return { t: "append", event: value.event };
  }

  if (value.t === "ask_user") {
    if (!isId(value.id)) return null;
    if (typeof value.question !== "string" || value.question.trim() === "") return null;
    const rawOptions = Array.isArray(value.options) ? value.options : [];
    const options = dedupeBy(
      rawOptions
        .filter((option): option is string => typeof option === "string" && option.trim().length > 0)
        .map((option) => clip(option, MAX_OPTION_CHARS)),
      (option) => option,
    ).slice(0, MAX_OPTIONS);
    return {
      t: "ask_user",
      id: value.id,
      question: clip(value.question, MAX_QUESTION_CHARS),
      options,
    };
  }

  if (value.t === "jobs_finished") {
    if (!Array.isArray(value.jobs)) return null;
    const jobs: { id: number; command: string; status: string }[] = [];
    for (const job of value.jobs.slice(0, MAX_LIST_ENTRIES)) {
      if (!isRecord(job) || !isCount(job.id)) continue;
      if (typeof job.command !== "string" || typeof job.status !== "string") continue;
      jobs.push({
        id: job.id,
        command: clip(job.command, MAX_TITLE_CHARS),
        status: clip(job.status, MAX_NAME_CHARS),
      });
      if (jobs.length >= MAX_QUEUE_ITEMS) break;
    }
    // A push with nothing valid to say is a broken frame, not an empty notice.
    if (jobs.length === 0) return null;
    return { t: "jobs_finished", jobs };
  }

  if (value.t === "notify") {
    const kinds = ["turn_done", "job_done", "approval", "question"] as const;
    if (!kinds.includes(value.kind as (typeof kinds)[number])) return null;
    if (typeof value.title !== "string" || value.title.trim() === "") return null;
    if (typeof value.body !== "string") return null;
    return {
      t: "notify",
      kind: value.kind as NotifyFrame["kind"],
      title: clip(value.title, MAX_NAME_CHARS),
      body: clip(value.body, MAX_DISPLAY_CHARS),
      ...(isId(value.session) ? { session: value.session } : {}),
    };
  }

  if (value.t === "deep_link") {
    if (value.link !== null && typeof value.link !== "string") return null;
    const link =
      typeof value.link === "string" && value.link.length <= 8_192 ? value.link : null;
    return { t: "deep_link", link };
  }

  if (value.t === "queue") {
    if (!isId(value.session)) return null;
    if (!Array.isArray(value.items) || value.items.some((item) => typeof item !== "string")) {
      return null;
    }
    return {
      t: "queue",
      session: value.session,
      items: (value.items as string[])
        .slice(0, MAX_QUEUE_ITEMS)
        .map((item) => clip(item, MAX_DISPLAY_CHARS)),
    };
  }

  if (value.t === "stream") {
    if (value.kind !== "assistant" && value.kind !== "reasoning") return null;
    if (typeof value.text !== "string" || value.text.length === 0) return null;
    return {
      t: "stream",
      session: isId(value.session) ? value.session : null,
      kind: value.kind,
      text: clip(value.text, MAX_STREAM_FRAME_CHARS),
    };
  }

  if (value.t === "reply") {
    if (!isId(value.id)) return null;
    return { t: "reply", id: value.id, data: value.data };
  }

  if (value.t === "chain") {
    if (!isId(value.chain) || !isId(value.node)) return null;
    return {
      t: "chain",
      chain: value.chain,
      node: value.node,
      ...(typeof value.invite === "string" && value.invite.length <= 4_096
        ? { invite: value.invite }
        : {}),
      ...(isStamp(value.inviteExpiresAt) ? { inviteExpiresAt: value.inviteExpiresAt } : {}),
    };
  }

  if (value.t === "state") {
    const data = value.data;
    if (!isRecord(data)) return null;
    const chain = isId(data.chain) ? data.chain : null;
    const node = isId(data.node) ? data.node : null;
    const invite =
      typeof data.invite === "string" && data.invite.length > 0 && data.invite.length <= 4_096
        ? data.invite
        : null;
    const inviteExpiresAt = isStamp(data.inviteExpiresAt) ? data.inviteExpiresAt : null;
    let invites: InviteSummary[] | undefined;
    if (Array.isArray(data.invites)) {
      const parsed: InviteSummary[] = [];
      for (const entry of data.invites.slice(0, MAX_LIST_ENTRIES)) {
        if (!isRecord(entry) || !isId(entry.id) || !isStamp(entry.expiresAt)) continue;
        parsed.push({
          id: entry.id,
          expiresAt: entry.expiresAt,
          status: INVITE_STATUSES.includes(entry.status as (typeof INVITE_STATUSES)[number])
            ? (entry.status as InviteSummary["status"])
            : "expired",
          createdBy: display(entry.createdBy, MAX_NAME_CHARS),
          redeemedBy: isId(entry.redeemedBy) ? entry.redeemedBy : null,
        });
      }
      invites = dedupeBy(parsed, (entry) => entry.id);
    }
    let revokedNodes: { node: string; name: string }[] | undefined;
    if (Array.isArray(data.revokedNodes)) {
      const parsed: { node: string; name: string }[] = [];
      for (const entry of data.revokedNodes.slice(0, MAX_LIST_ENTRIES)) {
        if (!isRecord(entry) || !isId(entry.node)) continue;
        parsed.push({ node: entry.node, name: display(entry.name, MAX_NAME_CHARS, entry.node) });
      }
      revokedNodes = dedupeBy(parsed, (entry) => entry.node);
    }
    const selfRevoked = data.selfRevoked === true;
    const peers = Array.isArray(data.peers)
      ? dedupeBy(data.peers.filter(isId).slice(0, MAX_LIST_ENTRIES), (entry) => entry)
      : undefined;
    let nodes: NodeSummary[] | undefined;
    if (Array.isArray(data.nodes)) {
      const parsed: NodeSummary[] = [];
      for (const entry of data.nodes.slice(0, MAX_LIST_ENTRIES)) {
        if (!isRecord(entry) || !isId(entry.node) || typeof entry.name !== "string") continue;
        parsed.push({
          node: entry.node,
          name: clip(entry.name, MAX_NAME_CHARS),
          host: display(entry.host, 255),
          port:
            isCount(entry.port) && entry.port <= 65_535 ? entry.port : 0,
          ...(typeof entry.live === "boolean" ? { live: entry.live } : {}),
          ...(isStamp(entry.lastSeen) ? { lastSeen: entry.lastSeen } : {}),
        });
      }
      nodes = dedupeBy(parsed, (entry) => entry.node);
    }
    const sessions = parseSessionList(data.sessions);
    const archivedSessions = parseSessionList(data.archivedSessions);
    const activeSession = isId(data.activeSession) ? data.activeSession : null;
    const model =
      typeof data.model === "string" && data.model.length > 0
        ? clip(data.model, 256)
        : undefined;
    const provider =
      typeof data.provider === "string" && data.provider.length > 0
        ? clip(data.provider, 256)
        : undefined;
    const modelConfigured = typeof data.modelConfigured === "boolean" ? data.modelConfigured : undefined;
    const setupGuideDismissed =
      typeof data.setupGuideDismissed === "boolean" ? data.setupGuideDismissed : undefined;
    // Old daemons may still send dark/light/system and the five old
    // accents; migrate them into Catppuccin instead of dropping them.
    const theme = data.theme === undefined ? undefined : migrateFlavor(data.theme);
    const fontSize = isFontSizeSetting(data.fontSize) ? data.fontSize : undefined;
    const accent = data.accent === undefined ? undefined : migrateAccent(data.accent);
    const permissionMode =
      data.permissionMode === "ask" || data.permissionMode === "accept-edits" || data.permissionMode === "open"
        ? data.permissionMode
        : undefined;
    const keybindings = isRecord(data.keybindings) ? parseKeybindings(data.keybindings) : undefined;
    const rawSync = isRecord(data.sync) ? data.sync : null;
    let syncPeers: SyncPeerLink[] | undefined;
    if (rawSync !== null && Array.isArray(rawSync.peers)) {
      const parsed: SyncPeerLink[] = [];
      for (const entry of rawSync.peers.slice(0, MAX_LIST_ENTRIES)) {
        if (!isRecord(entry) || !isId(entry.node)) continue;
        parsed.push({
          node: entry.node,
          endpoint: display(entry.endpoint, MAX_TITLE_CHARS),
          direction: entry.direction === "inbound" ? "inbound" : "outbound",
          connected: entry.connected === true,
          head: isCount(entry.head) ? entry.head : null,
          lastSeen: isStamp(entry.lastSeen) ? entry.lastSeen : null,
          status: display(entry.status, MAX_NAME_CHARS, "unknown") || "unknown",
        });
      }
      syncPeers = parsed;
    }
    let grants: { node: string; enabled: boolean }[] | undefined;
    if (rawSync !== null && Array.isArray(rawSync.grants)) {
      const parsed: { node: string; enabled: boolean }[] = [];
      for (const entry of rawSync.grants.slice(0, MAX_LIST_ENTRIES)) {
        if (!isRecord(entry) || !isId(entry.node) || typeof entry.enabled !== "boolean") continue;
        parsed.push({ node: entry.node, enabled: entry.enabled });
      }
      grants = dedupeBy(parsed, (entry) => entry.node);
    }
    const test = rawSync === null ? undefined : parseSyncTest(rawSync.test);
    const sync =
      rawSync === null
        ? undefined
        : {
            targetHead: isCount(rawSync.targetHead) ? rawSync.targetHead : null,
            upToDate: rawSync.upToDate === true,
            ...(grants === undefined ? {} : { grants }),
            ...(test === undefined ? {} : { test }),
            ...(syncPeers === undefined ? {} : { peers: syncPeers }),
          };
    return {
      t: "state",
      data: {
        chain,
        node,
        invite,
        inviteExpiresAt,
        ...(invites !== undefined ? { invites } : {}),
        ...(revokedNodes !== undefined ? { revokedNodes } : {}),
        selfRevoked,
        ...(peers !== undefined ? { peers } : {}),
        ...(nodes !== undefined ? { nodes } : {}),
        ...(sessions !== undefined ? { sessions } : {}),
        ...(archivedSessions !== undefined ? { archivedSessions } : {}),
        ...(sync !== undefined ? { sync } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(provider !== undefined ? { provider } : {}),
        ...(modelConfigured !== undefined ? { modelConfigured } : {}),
        ...(setupGuideDismissed !== undefined ? { setupGuideDismissed } : {}),
        ...(theme !== undefined ? { theme } : {}),
        ...(fontSize !== undefined ? { fontSize } : {}),
        ...(accent !== undefined ? { accent } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(keybindings !== undefined ? { keybindings } : {}),
        activeSession,
      },
    };
  }

  if (value.t === "new_session") {
    return {
      t: "new_session",
      ...(isId(value.session) ? { session: value.session } : {}),
    };
  }

  if (value.t === "control_error") {
    if (typeof value.message !== "string") return null;
    return { t: "control_error", message: clip(value.message, MAX_DISPLAY_CHARS) };
  }

  return null;
}

/**
 * The turn currently open, if any. The first turn_start wins until that same
 * node sends turn_end; a turn_end from another node is not allowed to steal it.
 * This is the whole of the composer lock, so it lives beside the event type.
 */
export function openTurn(events: readonly ChainEvent[]): OpenTurn | null {
  let open: OpenTurn | null = null;
  for (const event of events) {
    if (event.type === "turn_start") {
      if (open === null) {
        open = { owner: event.node, startId: event.id, since: event.ts };
      }
    } else if (event.type === "turn_end" && open !== null && event.node === open.owner) {
      open = null;
    }
  }
  return open;
}

/**
 * What a running turn is doing right now, in one honest word for the status
 * line: thinking, writing, or running a named tool. Only the events after the
 * turn's own start count — the chain's history is not the turn's business.
 */
export function turnPhase(events: readonly ChainEvent[], turn: OpenTurn | null): string {
  if (turn === null) return "";
  const start = events.findIndex((event) => event.id === turn.startId);
  const within = start >= 0 ? events.slice(start) : events;
  for (let i = within.length - 1; i >= 0; i--) {
    const event = within[i];
    if (event === undefined) continue;
    if (event.type === "tool_call") {
      const data = event.data as { name?: unknown } | null;
      const name =
        data !== null && typeof data.name === "string" && data.name.length > 0 ? data.name : "a tool";
      return `running ${name}`;
    }
    if (event.type === "assistant") return "writing";
  }
  return "thinking";
}

/**
 * How long a running turn has been silent, in ms. The last event within the
 * turn counts — turn_start itself when nothing has happened yet — so a turn
 * that is going nowhere can be surfaced instead of spinning forever. A silent
 * stretch is not a verdict: a reasoning model can legitimately think for
 * minutes, so the app reports the number and leaves the call to the person.
 */
export function turnQuietMs(
  events: readonly ChainEvent[],
  turn: OpenTurn | null,
  now: number,
): number {
  if (turn === null) return 0;
  const start = events.findIndex((event) => event.id === turn.startId);
  const within = start >= 0 ? events.slice(start) : events;
  const last = within[within.length - 1];
  const lastTs = last !== undefined ? last.ts : turn.since;
  return Math.max(0, now - lastTs);
}

/** Inserts by seq, keeping equal seq values ordered by id so every node agrees. */
function insertSorted(events: readonly ChainEvent[], event: ChainEvent): ChainEvent[] {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const current = events[mid];
    if (current === undefined) break;
    const before =
      current.seq < event.seq || (current.seq === event.seq && current.id < event.id);
    if (before) low = mid + 1;
    else high = mid;
  }
  return [...events.slice(0, low), event, ...events.slice(low)];
}

function defaultId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  // WebViews without a secure context still need ids. Not cryptographic.
  const random = Math.random().toString(36).slice(2, 10);
  return `local-${Date.now().toString(36)}-${random}`;
}

function normalizeBackoff(
  value: ChainClientOptions["reconnect"],
): { minMs: number; maxMs: number } | false {
  if (value === false) return false;
  const minMs = value?.minMs ?? DEFAULT_BACKOFF.minMs;
  const maxMs = value?.maxMs ?? DEFAULT_BACKOFF.maxMs;
  return { minMs, maxMs: Math.max(minMs, maxMs) };
}

function defaultSocketFactory(url: string, protocols?: string[]): SocketLike {
  const Socket = globalThis.WebSocket;
  if (typeof Socket !== "function") {
    throw new Error("no WebSocket implementation in this host");
  }
  return new Socket(url, protocols) as unknown as SocketLike;
}

/**
 * Every panel renders a reply's `error` as text, trusting the cast.
 * A malformed reply carrying an object there crashed React ("objects
 * are not valid as a child") wherever it landed, so the one place all
 * replies pass through normalises it: a string, clipped, or a plain
 * fallback. Other fields stay the caller's to validate.
 */
function sanitizeReply(data: unknown): unknown {
  if (!isRecord(data) || !("error" in data)) return data;
  const error = data["error"];
  if (typeof error === "string") {
    return error.length > MAX_DISPLAY_CHARS ? { ...data, error: clip(error, MAX_DISPLAY_CHARS) } : data;
  }
  if (error === null || error === undefined) return data;
  return { ...data, error: "the daemon refused" };
}

export class ChainClient {
  private readonly url: string;
  private readonly node: string;
  private controlToken: string | null;
  private readonly socketFactory: (url: string, protocols?: string[]) => SocketLike;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly backoff: { minMs: number; maxMs: number } | false;

  private socket: SocketLike | null = null;
  private stopped = true;
  private retryDelay: number;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly seen = new Set<string>();
  private events: readonly ChainEvent[];
  /**
   * Frames that were asked for before the socket was open — pressing "create a
   * chain" the moment the screen appears must not be lost because the daemon was
   * still coming up. They are sent in order as soon as the socket opens.
   */
  private queued: ClientFrame[] = [];

  private requestCounter = 0;
  private pendingRequests = new Map<
    string,
    { resolve: (value: unknown) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private pending: readonly PendingMessage[];
  /**
   * Messages not yet echoed by the daemon, by id, in send order. A message
   * typed while the daemon is down waits here and goes out on reconnect;
   * one sent just before a drop is resent with the same id, which the
   * daemon treats as a no-op if it already landed.
   */
  private readonly outbox = new Map<string, AppendFrame>();
  /** Sockets that closed before opening, in a row; the auth-refusal signal. */
  private preOpenFailures = 0;
  private everOpened = false;
  private listeners = new Set<() => void>();
  private deepLinkListeners = new Set<(link: string | null) => void>();
  private snapshot: ChainSnapshot;

  constructor(options: ChainClientOptions) {
    this.url = options.url;
    this.node = options.node;
    this.controlToken = options.controlToken ?? null;
    this.socketFactory = options.socketFactory ?? defaultSocketFactory;
    this.now = options.now ?? (() => Date.now());
    this.newId = options.newId ?? defaultId;
    this.backoff = normalizeBackoff(options.reconnect);
    this.retryDelay = this.backoff ? this.backoff.minMs : 0;
    this.events = [];
    this.pending = [];
    this.snapshot = {
      status: "idle",
      chain: options.chain ?? null,
      node: this.node,
      peer: null,
      events: this.events,
      pending: this.pending,
      lastSeq: 0,
      error: null,
      connectionIssue: null,
      invite: null,
      inviteExpiresAt: null,
      invites: [],
      revokedNodes: [],
      selfRevoked: false,
      sessions: [],
      archivedSessions: [],
      peers: [],
      nodes: [],
      activeSession: null,
      ask: null,
      jobsFinished: null,
      notify: null,
      queued: null,
      stream: null,
      theme: "mocha",
      fontSize: "normal",
      accent: "pink",
      permissionMode: "open",
      keybindings: {},
      setupGuideDismissed: false,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ChainSnapshot => this.snapshot;

  /** Forwarded deep links from a second app copy; null means focus only. */
  onDeepLink = (listener: (link: string | null) => void): (() => void) => {
    this.deepLinkListeners.add(listener);
    return () => {
      this.deepLinkListeners.delete(listener);
    };
  };

  connect(): void {
    this.stopped = false;
    this.clearRetry();
    this.open();
  }

  /**
   * The shell handed the credential over late: keep it and reconnect with
   * it now, instead of sitting refused until a reload.
   */
  setControlToken(token: string): void {
    if (token.length === 0 || token === this.controlToken) return;
    this.controlToken = token;
    if (this.stopped) return;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      try {
        socket.close();
      } catch {
        /* already gone */
      }
    }
    this.clearRetry();
    this.open();
  }

  disconnect(): void {
    this.stopped = true;
    this.clearRetry();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      try {
        socket.close(1000, "client closing");
      } catch {
        // Already closed; nothing to do.
      }
    }
    this.update({ status: "closed", peer: null });
  }

  /** Re-announces what we hold. Safe to call when already open. */
  resync(): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) {
      this.connect();
      return;
    }
    this.send({ t: "hello", v: 1, chain: this.snapshot.chain ?? "", node: this.node, haveSeq: this.snapshot.lastSeq });
  }

  /**
   * Appends a user message. Throws rather than losing it: the composer is
   * disabled in these cases, so an exception here is a bug, not a flow.
   */
  /**
   * Starts a new chain on this device. The answer carries the code the next
   * device pastes in; it is kept in the snapshot so the UI can show it.
   */
  /** Asks the daemon to stop the turn that is running. */
  cancelTurn(): Promise<unknown> {
    return this.request("cancel_turn");
  }

  /**
   * Asks the daemon to answer again from the question before `seq`: a
   * checkpoint marks the seam, the same question is asked, and the new answer
   * lands below the old one. Nothing is deleted.
   */
  regenerate(seq: number, label?: "retry"): Promise<unknown> {
    return this.request("regenerate", { seq, ...(label !== undefined ? { label } : {}) });
  }

  /**
   * Edits a sent message by branching from just before it: the original
   * conversation is untouched, the branch inherits its past and opens with
   * the edited words. Answers with the branch session id.
   */
  editBranch(session: string, seq: number, text: string): Promise<{ ok?: boolean; session?: string; error?: string }> {
    return this.request("edit_branch", { session, seq, text });
  }

  createChain(): void {
    this.sendOrQueue({ t: "create_chain" } as unknown as ClientFrame);
  }

  /** Adopts an existing chain: its events become this device's history. */
  joinChain(code: string): void {
    const trimmed = code.trim();
    if (trimmed.length === 0) throw new Error("a join code is required");
    this.sendOrQueue({ t: "join_chain", code: trimmed } as unknown as ClientFrame);
  }

  /** Starts a conversation without touching the one you were in. */
  newSession(title?: string, ephemeral = false): void {
    this.send({ t: "new_session", ...(title !== undefined ? { title } : {}), ...(ephemeral ? { ephemeral: true } : {}) });
  }

  /** Ticks, reopens, removes or clears one task of a conversation. */
  todoSet(session: string | null, op: "doing" | "done" | "reopen" | "remove" | "clear", id?: number): Promise<unknown> {
    return this.request("todo_set", { session, op, ...(id === undefined ? {} : { id }) });
  }

  /** Picks the model one conversation answers with (not the whole chain). */
  setSessionModel(session: string, model: string): Promise<unknown> {
    return this.request("session_model_set", { session, model });
  }

  /** Allows or revokes another device asking this one for allowlisted commands. */
  grantDevice(node: string, enabled: boolean): Promise<unknown> {
    return this.request("device_grant", { node, enabled });
  }

  /** Answers the agent's pending question; an empty answer means skip. */
  answerUser(id: string, answer: string): Promise<unknown> {
    this.update({ ask: null });
    return this.request("user_answer", { id, answer });
  }

  /** Takes one waiting message back out of the queue by its position. */
  removeQueued(index: number): Promise<unknown> {
    return this.request("queue_remove", { index, session: this.snapshot.activeSession ?? undefined });
  }

  /** Runs the sync self-test: one probe on the chain and a reconnect of every link. */
  syncTest(): Promise<unknown> {
    return this.request("sync_test");
  }

  /** Hides a conversation from the drawer; the events stay in the chain. */
  archiveSession(id: string, archived = true): Promise<unknown> {
    return this.request("session_archive", { id, archived });
  }

  pinSession(id: string, pinned = true): Promise<unknown> {
    return this.request("session_pin", { id, pinned });
  }

  /** Tombstones a conversation; it is never shown again. */
  deleteSession(id: string): Promise<unknown> {
    return this.request("session_delete", { id });
  }

  /** Names a conversation differently; appended, never rewriting history. */
  renameSession(id: string, title: string): void {
    this.send({ t: "rename_session", session: id, title });
  }

  /**
   * Leaves the chain: the daemon archives identity and history and comes back
   * up in onboarding. The socket drops on the way out — that is expected.
   */
  leaveChain(): void {
    this.send({ t: "leave_chain" });
  }

  /** Names a node differently; a fresh announcement that rides the chain. */
  renameNode(node: string, name: string): void {
    this.send({ t: "rename_node", node, name });
    // The daemon owns the id, so ask again shortly: that answer also carries the
    // refreshed list, which is what puts the new conversation on screen.
    setTimeout(() => this.send({ t: "state" }), 250);
  }

  /** Marks a point to come back to later. */
  checkpoint(label?: string): void {
    this.send({ t: "checkpoint", ...(label !== undefined ? { label } : {}) });
  }

  /** Opens a new conversation from an earlier point; nothing is deleted. */
  steer(text: string): Promise<unknown> {
    return this.request("steer", { text });
  }

  rewind(seq: number): void {
    this.send({ t: "rewind", seq });
  }

  /**
   * Asks the daemon something that is not a message: files, schedules, models.
   * The answer arrives as a reply frame with the same id.
   */
  request<T = unknown>(kind: string, data: Record<string, unknown> = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.requestCounter += 1;
      const id = `req-${String(Date.now())}-${String(this.requestCounter)}-${String(Math.random()).slice(2, 8)}`;
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error("no answer from the daemon"));
      }, 15_000);
      this.pendingRequests.set(id, { resolve: (value) => resolve(value as T), timer });
      // `req`, not `id`: several requests carry an `id` in their data (the
      // provider account, the file path owner) and overwriting the correlation
      // id meant those replies never matched — the 15-second "no answer" the
      // provider screens showed.
      if (!this.send({ t: kind, req: id, ...data })) {
        clearTimeout(timer);
        this.pendingRequests.delete(id);
        reject(new Error("socket is not open"));
      }
    });
  }

  /** Chooses which conversation this device shows and writes into. */
  selectSession(id: string): void {
    this.update({ activeSession: id });
  }

  sendMessage(
    text: string,
    session?: string | null,
    attachments?: {
      images?: readonly { mime: string; data: string }[];
      texts?: readonly { name: string; content: string }[];
    },
  ): PendingMessage {
    const body = text.trim();
    if (body.length === 0) throw new Error("cannot send an empty message");
    if (this.stopped) {
      throw new Error("cannot send while disconnected");
    }
    const turn = openTurn(this.events);
    if (turn) throw new Error(`turn owned by ${turn.owner} is still open`);

    const id = this.newId();
    const ts = this.now();
    const event: ChainEvent = {
      v: 1,
      chain: this.snapshot.chain ?? "",
      seq: 0,
      id,
      node: this.node,
      ts,
      type: "message",
      data: {
        text: body,
        ...(session !== undefined && session !== null ? { session } : {}),
        // One photo keeps the legacy `image` field the daemon has always
        // read; several ride as `images`, text files inline as
        // `attachments` with their content (capped on both sides).
        ...(attachments?.images !== undefined && attachments.images.length === 1
          ? { image: attachments.images[0] }
          : attachments?.images !== undefined && attachments.images.length > 1
            ? { images: attachments.images }
            : {}),
        ...(attachments?.texts !== undefined && attachments.texts.length > 0
          ? { attachments: attachments.texts }
          : {}),
      },
    };
    // Offline is not an error: the message queues and flushes on reconnect.
    // It stays in the outbox until the daemon echoes it, so a drop between
    // send and echo resends the same id instead of losing the words.
    const frame: AppendFrame = { t: "append", event };
    this.outbox.set(id, frame);
    const sent = this.send(frame);
    if (sent) setTimeout(() => this.send({ t: "state" }), 400);
    const pending: PendingMessage = { id, text: body, ts, queued: !sent };
    this.pending = [...this.pending, pending];
    this.update({ pending: this.pending });
    return pending;
  }

  private open(): void {
    if (this.stopped) return;
    this.update({
      status: this.snapshot.chain === null && this.snapshot.events.length === 0 ? "connecting" : "reconnecting",
      error: null,
    });

    let socket: SocketLike;
    try {
      socket = this.socketFactory(
        this.url,
        this.controlToken !== null ? ["roan-control", this.controlToken] : undefined,
      );
    } catch (error) {
      this.fail(error);
      return;
    }
    this.socket = socket;

    let opened = false;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      opened = true;
      this.everOpened = true;
      this.preOpenFailures = 0;
      this.retryDelay = this.backoff ? this.backoff.minMs : 0;
      this.update({ status: "open", error: null, connectionIssue: null });
      this.send({ t: "state" } as unknown as ClientFrame);
      this.resync();
      this.flushQueue();
      this.flushOutbox();
    };

    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      const frame = parseFrame(event.data);
      if (frame) this.receive(frame);
    };

    socket.onerror = () => {
      if (this.socket !== socket) return;
      this.update({ error: "the daemon connection reported an error" });
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.stopped) return;
      if (!opened) this.preOpenFailures += 1;
      // A socket refused before it ever opens is not "the daemon is down":
      // with no credential it cannot open at all, and repeated refusals
      // with one mean the credential changed under us. The browser cannot
      // see the 401, so this is phrased as the likely cause, with the
      // recovery (reopening re-reads the credential) named.
      const authRefused =
        !opened && (this.controlToken === null || (this.preOpenFailures >= 3 && !this.everOpened));
      const issue = authRefused
        ? {
            connectionIssue: "auth" as const,
            error:
              this.controlToken === null
                ? "this device has not been given its control credential yet — reopening the app re-reads it"
                : "the daemon keeps refusing this connection — its credential may have changed; reopening the app re-reads it",
          }
        : {};
      if (!this.backoff) {
        this.update({ status: "closed", ...issue });
        return;
      }
      this.update({ status: "reconnecting", peer: null, ...issue });
      this.scheduleRetry();
    };
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer !== null || !this.backoff) return;
    const jitter = 0.8 + Math.random() * 0.4;
    const delay = Math.round(this.retryDelay * jitter);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
    this.retryDelay = Math.min(
      Math.max(this.retryDelay * 2, this.backoff.minMs),
      this.backoff.maxMs,
    );
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private receive(frame: ServerFrame): void {
    if (frame.t === "reply") {
      const waiter = this.pendingRequests.get(frame.id);
      if (waiter !== undefined) {
        clearTimeout(waiter.timer);
        this.pendingRequests.delete(frame.id);
        waiter.resolve(sanitizeReply(frame.data));
      }
      return;
    }

    if (frame.t === "state") {
      // The daemon is the only one who knows the code; a reload keeps it.
      this.update({
        error: null,
        connectionIssue: null,
        invite: frame.data.invite ?? null,
        inviteExpiresAt: frame.data.inviteExpiresAt ?? null,
        ...(frame.data.invites !== undefined ? { invites: frame.data.invites } : {}),
        ...(frame.data.revokedNodes !== undefined ? { revokedNodes: frame.data.revokedNodes } : {}),
        selfRevoked: frame.data.selfRevoked === true,
        ...(frame.data.sessions !== undefined ? { sessions: frame.data.sessions } : {}),
        ...(frame.data.archivedSessions !== undefined
          ? { archivedSessions: frame.data.archivedSessions }
          : {}),
        ...(frame.data.peers !== undefined ? { peers: frame.data.peers } : {}),
        ...(frame.data.nodes !== undefined ? { nodes: frame.data.nodes } : {}),
        ...(frame.data.sync !== undefined ? { sync: frame.data.sync } : {}),
        ...(frame.data.model !== undefined ? { model: frame.data.model } : {}),
        ...(frame.data.provider !== undefined ? { provider: frame.data.provider } : {}),
        ...(frame.data.modelConfigured !== undefined
          ? { modelConfigured: frame.data.modelConfigured }
          : {}),
        ...(frame.data.setupGuideDismissed !== undefined
          ? { setupGuideDismissed: frame.data.setupGuideDismissed }
          : {}),
        ...(frame.data.theme !== undefined ? { theme: frame.data.theme } : {}),
        ...(frame.data.fontSize !== undefined ? { fontSize: frame.data.fontSize } : {}),
        ...(frame.data.accent !== undefined ? { accent: frame.data.accent } : {}),
        ...(frame.data.permissionMode !== undefined ? { permissionMode: frame.data.permissionMode } : {}),
        ...(frame.data.keybindings !== undefined ? { keybindings: frame.data.keybindings } : {}),
        // Follow the daemon's newest session only when this device has not
        // chosen one itself.
        ...(this.snapshot.activeSession === null && frame.data.activeSession
          ? { activeSession: frame.data.activeSession }
          : {}),
      });
      return;
    }

    if (frame.t === "ask_user") {
      this.update({ ask: { id: frame.id, question: frame.question, options: frame.options } });
      return;
    }

    if (frame.t === "notify") {
      this.update({ notify: { frame, at: Date.now() } });
      return;
    }

    if (frame.t === "deep_link") {
      for (const listener of this.deepLinkListeners) {
        try {
          listener(frame.link);
        } catch {
          // One broken listener must not stop the others or the socket.
        }
      }
      return;
    }

    if (frame.t === "jobs_finished") {
      this.update({ jobsFinished: { jobs: frame.jobs, at: Date.now() } });
      return;
    }

    if (frame.t === "queue") {
      this.update({ queued: { session: frame.session, items: frame.items } });
      return;
    }

    if (frame.t === "stream") {
      const current = this.snapshot.stream;
      const same =
        current !== null && current.kind === frame.kind && (current.session === frame.session || frame.session === null);
      const joined = same ? current.text + frame.text : frame.text;
      this.update({
        stream: {
          session: same ? (frame.session ?? current.session) : frame.session,
          kind: frame.kind,
          text: joined.length > MAX_STREAM_CHARS ? joined.slice(-MAX_STREAM_CHARS) : joined,
        },
      });
      return;
    }

    if (frame.t === "new_session") {
      // The daemon owns the id; until it answers, nothing may guess.
      if (typeof frame.session === "string") this.update({ activeSession: frame.session });
      return;
    }
    if (frame.t === "control_error") {
      this.update({ error: frame.message });
      return;
    }

    if (frame.t === "chain") {
      // A chain was just created or joined on this device: start from zero and
      // let the daemon's next hello name the nodes.
      this.seen.clear();
      this.events = [];
      this.pending = [];
      this.outbox.clear();
      this.update({
        chain: frame.chain,
        events: [],
        pending: [],
        lastSeq: 0,
        error: null,
        invite: frame.invite ?? null,
        inviteExpiresAt: frame.inviteExpiresAt ?? null,
        // Nothing from the old chain may render under the new one: its
        // sessions, roster and in-flight strips belong to that chain.
        invites: [],
        revokedNodes: [],
        selfRevoked: false,
        sessions: [],
        archivedSessions: [],
        activeSession: null,
        peers: [],
        nodes: [],
        sync: undefined,
        ask: null,
        jobsFinished: null,
        notify: null,
        queued: null,
        stream: null,
      });
      this.resync();
      return;
    }

    if (frame.t === "hello") {
      // Joining adopts the chain: if the daemon reports another chain, the old
      // transcript belongs to a session this app is no longer in.
      const changed = this.snapshot.chain !== null && this.snapshot.chain !== frame.chain;
      if (changed) {
        this.seen.clear();
        this.events = [];
        this.pending = [];
        this.outbox.clear();
      }
      this.update({
        chain: frame.chain,
        peer: frame.node,
        error: null,
        ...(changed
          ? {
              events: this.events,
              pending: this.pending,
              lastSeq: 0,
              invite: null,
              inviteExpiresAt: null,
              invites: [],
              revokedNodes: [],
              selfRevoked: false,
              sessions: [],
              archivedSessions: [],
              activeSession: null,
              peers: [],
              nodes: [],
              sync: undefined,
              ask: null,
              jobsFinished: null,
              notify: null,
              queued: null,
              stream: null,
            }
          : {}),
      });
      return;
    }

    if (frame.t === "events") {
      if (frame.events.length === 0) return;
      this.commit(this.absorbMany(this.events, frame.events));
      return;
    }

    this.commit(this.absorb(this.events, frame.event));
  }

  private absorb(
    events: readonly ChainEvent[],
    event: ChainEvent,
  ): readonly ChainEvent[] {
    if (this.seen.has(event.id)) return events;
    if (this.snapshot.chain !== null && event.chain !== this.snapshot.chain) return events;

    this.seen.add(event.id);
    this.dropPending(new Set([event.id]));
    // The live case is an append at the tail; only a genuinely out-of-order
    // event pays for the binary-search insert.
    const last = events[events.length - 1];
    if (last === undefined || event.seq > last.seq || (event.seq === last.seq && event.id > last.id)) {
      return [...events, event];
    }
    return insertSorted(events, event);
  }

  /**
   * A whole batch at once: dedupe, sort the newcomers, merge once.
   * Absorbing a 10_000-event greeting one event at a time copied the
   * growing array per event (measured ~780 ms); the merge is linear.
   */
  private absorbMany(
    events: readonly ChainEvent[],
    incoming: readonly ChainEvent[],
  ): readonly ChainEvent[] {
    const fresh: ChainEvent[] = [];
    for (const event of incoming) {
      if (this.seen.has(event.id)) continue;
      if (this.snapshot.chain !== null && event.chain !== this.snapshot.chain) continue;
      this.seen.add(event.id);
      fresh.push(event);
    }
    if (fresh.length === 0) return events;
    this.dropPending(new Set(fresh.map((event) => event.id)));
    fresh.sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const last = events[events.length - 1];
    const first = fresh[0];
    if (last === undefined || first === undefined) return fresh;
    if (first.seq > last.seq || (first.seq === last.seq && first.id > last.id)) {
      return [...events, ...fresh];
    }
    const merged: ChainEvent[] = [];
    let i = 0;
    let j = 0;
    while (i < events.length && j < fresh.length) {
      const a = events[i];
      const b = fresh[j];
      if (a === undefined || b === undefined) break;
      if (a.seq < b.seq || (a.seq === b.seq && a.id < b.id)) {
        merged.push(a);
        i += 1;
      } else {
        merged.push(b);
        j += 1;
      }
    }
    return [...merged, ...events.slice(i), ...fresh.slice(j)];
  }

  private dropPending(ids: ReadonlySet<string>): void {
    for (const id of ids) this.outbox.delete(id);
    if (this.pending.length === 0) return;
    if (!this.pending.some((item) => ids.has(item.id))) return;
    this.pending = this.pending.filter((item) => !ids.has(item.id));
  }

  /** Sends every un-echoed message, oldest first; marks them un-queued. */
  private flushOutbox(): void {
    if (this.outbox.size === 0) return;
    let changed = false;
    for (const frame of this.outbox.values()) {
      if (!this.send(frame)) break;
      changed = true;
    }
    if (!changed) return;
    this.pending = this.pending.map((item) =>
      this.outbox.has(item.id) && item.queued ? { ...item, queued: false } : item,
    );
    this.update({ pending: this.pending });
    setTimeout(() => this.send({ t: "state" }), 400);
  }

  private commit(events: readonly ChainEvent[]): void {
    this.events = events;
    const last = events[events.length - 1];
    const settled =
      last !== undefined &&
      (last.type === "assistant" || last.type === "turn_end" || last.type === "turn_start");
    this.update({
      events,
      pending: this.pending,
      lastSeq: last ? Math.max(this.snapshot.lastSeq, last.seq) : this.snapshot.lastSeq,
      // The answer is durable now, so the live copy has nothing left to show.
      ...(settled ? { stream: null } : {}),
    });
  }

  /**
   * Sends now when the socket is open, and otherwise remembers the frame so it
   * goes out the moment the daemon answers. A button that looks ready must not
   * throw the tap away because the socket is half a second late.
   */
  private sendOrQueue(frame: ClientFrame): void {
    if (!this.send(frame)) this.queued.push(frame);
  }

  private flushQueue(): void {
    if (this.queued.length === 0) return;
    const pending = this.queued;
    this.queued = [];
    for (const frame of pending) this.send(frame);
  }

  private send(frame: ClientFrame): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch (error) {
      this.update({ error: error instanceof Error ? error.message : "send failed" });
      return false;
    }
  }

  private fail(error: unknown): void {
    this.update({
      status: this.stopped ? "closed" : "reconnecting",
      error: error instanceof Error ? error.message : "could not connect",
    });
    if (!this.stopped) this.scheduleRetry();
  }

  private update(patch: Partial<ChainSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.publish();
  }

  private publish(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // A throwing subscriber must not break frame handling for the rest.
      }
    }
  }
}
