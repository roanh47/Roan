/**
 * A walking harness: the real daemon pieces a turn passes through — control
 * socket, request frames, turn execution, tool guard, chain store — with only
 * the model replaced by the stub provider and the peer loops left out.
 * Frames go over a real WebSocket, exactly as the app sends them.
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

import { EventStore } from "../src/chain/store.js";
import type { ComputerDriver } from "../src/computer/actions.js";
import { unavailableDriver } from "../src/computer/tool.js";
import { loadOwnerPolicy } from "../src/daemon/owner-policy.js";
import { settingsGrantStore } from "../src/computer/synced-grants.js";
import { MemoryStore } from "../src/context/memory.js";
import { SkillLibrary } from "../src/context/skills.js";
import type { DaemonContext } from "../src/daemon/context.js";
import { startControlServer } from "../src/daemon/control.js";
import { McpRuntime } from "../src/daemon/mcp-runtime.js";
import { MiniRegistry } from "../src/daemon/mini-registry.js";
import { ensurePaths, resolvePaths, type RoanPaths } from "../src/daemon/paths.js";
import { createControlHandlers } from "../src/daemon/requests.js";
import { ControlPairing } from "../src/daemon/control-pairing.js";
import { createInboundWebhook } from "../src/daemon/webhook-inbound.js";
import { NO_AUXILIARY } from "../src/daemon/auxiliary.js";
import { createDaemonState } from "../src/daemon/state.js";
import { InviteService } from "../src/daemon/invites.js";
import { createTurns } from "../src/daemon/turns.js";
import { createAgentPrompt } from "../src/daemon/agent-prompt.js";
import { createCronRunner } from "../src/daemon/cron-runner.js";
import { auditFilePath, createPersistedAuditLog } from "../src/daemon/audit-store.js";
import { DEFAULT_VOICE_SETTINGS } from "../src/daemon/voice-settings.js";
import { DEFAULT_TOOL_RATE_LIMIT } from "../src/safety/rate-limit.js";
import { saveSettings } from "../src/daemon/settings-write.js";
import { createBackupRunner } from "../src/daemon/backup-runner.js";
import type { Event } from "../src/protocol/types.js";
import { createStubProvider, type ScriptedResponse, type StubProvider } from "../src/testing/stub-provider.js";
import { allTools } from "../src/tools.js";
import { contextTools } from "../src/tools/context-tools.js";
import { createProcessTool, ProcessRegistry } from "../src/tools/processes.js";

/** The control credential these tests present, like the app does. */
const CONTROL_TOKEN = "test-control-token";

export const CHAIN = "chain-walking";
export const NODE = "node-walking";

export interface WalkingDaemon {
  readonly stub: StubProvider;
  readonly paths: RoanPaths;
  readonly store: EventStore;
  readonly frames: readonly Record<string, unknown>[];
  /** Everything the daemon logged, for secret-absence assertions. */
  readonly logs: readonly string[];
  /** The control server's port, for the HTTP routes beside the socket. */
  readonly port: number;
  /** Every chain event, oldest first. */
  events(): Event[];
  /** Seeds one chain event directly, as an earlier turn or device left it. */
  seed(type: Event["type"], data: unknown): Event;
  /** Sends one app frame over the socket. */
  send(frame: Record<string, unknown>): void;
  /** Sends a request frame and waits for its reply. */
  request<T = Record<string, unknown>>(kind: string, data?: Record<string, unknown>): Promise<T>;
  /** Sends a message frame, as the composer does. */
  say(text: string, session?: string): void;
  /** Waits until a pushed frame matches; frames already seen count. */
  waitFrame(match: (frame: Record<string, unknown>) => boolean, what: string): Promise<Record<string, unknown>>;
  /** Waits until the chain holds an event matching. */
  waitEvent(match: (event: Event) => boolean, what: string): Promise<Event>;
  /** Waits until no turn is open on the chain and the daemon is idle. */
  waitIdle(what?: string): Promise<void>;
  /** One scheduler tick, as the thirty-second timer in main drives it. */
  tickCron(): Promise<void>;
  close(): Promise<void>;
}

async function until<T>(probe: () => T | null, what: string, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = probe();
    if (found !== null) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

export interface WalkingOptions {
  /** Written to `<home>/policy.json` before boot and loaded like main does. */
  readonly policyJson?: string;
  /** A fake computer driver; the default reports no display. */
  readonly computerDriver?: ComputerDriver;
  /**
   * Grants already in the synced settings, as if another device made them
   * and the config travelled here (A40).
   */
  readonly computerGrants?: Readonly<Record<string, number>>;
}

export async function startWalkingDaemon(
  script: readonly ScriptedResponse[] = [],
  options: WalkingOptions = {},
): Promise<WalkingDaemon> {
  const stub = await createStubProvider(script);
  const home = await mkdtemp(join(tmpdir(), "roan-walking-"));
  const paths = resolvePaths(home);
  await ensurePaths(paths);
  await mkdir(paths.syncedWorkspace, { recursive: true });
  const store = EventStore.open(":memory:");
  const logs: string[] = [];
  const ctx: DaemonContext = {
    paths,
    log: (message) => logs.push(message),
    settings: {
      baseUrl: stub.baseUrl,
      model: "stub-model",
      apiKey: "",
      provider: "lmstudio",
      effort: "normal",
      access: { fullDisk: false },
      fallbackModel: "",
      fallbackProvider: "",
      auxiliary: NO_AUXILIARY,
      deviceOnly: false,
      theme: "system",
      computerGrants: options.computerGrants ?? {},
      voice: DEFAULT_VOICE_SETTINGS,
      toolRateLimit: DEFAULT_TOOL_RATE_LIMIT,
      permissionMode: "open",
    keybindings: {},
      setupGuideDismissed: false,
    backup: { enabled: true, schedule: "daily 03:30", keep: 7 },
    },
    session: {
      identity: { nodeId: NODE, chainId: CHAIN, token: "walking-token", createdAt: new Date().toISOString() },
      store,
    },
    syncTargetHead: null,
    control: null,
    activeTurn: null,
    activeSteer: null,
  };
  // Main loads settings from the config file, so a settings frame that
  // saves and reloads sees the same values the turn uses. Persist the
  // harness settings the same way, or an auxiliary/provider frame would
  // reload defaults and lose the stub provider mid-test.
  ctx.settings = await saveSettings(paths, { ...ctx.settings });
  const memory = new MemoryStore(paths.home);
  // Like main: home skills and the project's skills/ in the synced
  // workspace, home winning a clash (C51).
  const skills = new SkillLibrary({
    home: join(paths.home, "skills"),
    project: join(paths.syncedWorkspace, "skills"),
  });
  const processes = new ProcessRegistry();
  const minis = new MiniRegistry();
  const mcp = new McpRuntime(() => undefined, async () => null);
  const tools = [...allTools(), ...contextTools(memory, skills), createProcessTool(processes)];
  const computerGrants = settingsGrantStore(
    () => ctx.settings.computerGrants,
    (grants) => {
      ctx.settings = { ...ctx.settings, computerGrants: grants };
    },
  );
  const computerDriver = options.computerDriver ?? unavailableDriver("no display in a walking test");
  if (options.policyJson !== undefined) {
    await writeFile(join(paths.home, "policy.json"), options.policyJson, "utf8");
  }
  const ownerPolicy = await loadOwnerPolicy(paths.home, paths.syncedWorkspace, {
    fullDisk: false,
    log: (message) => logs.push(message),
  });
  const audit = createPersistedAuditLog({ file: auditFilePath(paths.workspace) });
  const turns = createTurns(ctx, {
    // The real prompt assembly, not a stub: project instructions and
    // project skills reach walked turns exactly as they reach real ones.
    agentContext: { memory, skills, tools, prompt: createAgentPrompt(paths, memory, skills) },
    memory,
    skills,
    tools,
    mcp,
    processes,
    minis,
    computerGrants,
    computerDriver,
    ownerPolicy,
    audit,
    relayOptions: () =>
      ctx.session === null
        ? null
        : { store, chain: CHAIN, node: NODE, tools, cwd: paths.syncedWorkspace, log: () => undefined },
    waitDeviceResult: async () => "no other device in a walking test",
  });
  // The real scheduler, wired as main wires it, so a due job can be
  // walked into a real turn (S46) instead of only its frames.
  const cron = createCronRunner(ctx, {
    startSession: turns.startSession,
    runMessage: turns.runMessage,
  });
  const invites = new InviteService({
    session: () => ctx.session,
    hosts: () => ["127.0.0.1"],
    port: 6769,
    audit,
  });
  const { state } = createDaemonState(ctx, invites);
  // Pairing like main wires it, so first-run tests can mint and redeem.
  const pairing = new ControlPairing();
  const handlers = createControlHandlers(ctx, {
    pairingCreate: () => {
      const offer = pairing.create();
      return { code: offer.code, expiresAt: offer.expiresAt, urls: [] };
    },
    pairingCancel: () => pairing.cancel(),
    ...turns,
    invites,
    // Like main: save to the config file and hold the result live, so a
    // settings frame's reply and the next turn see the same values.
    saveShared: async (patch) => {
      ctx.settings = await saveSettings(paths, patch);
    },
    // The peer loops are the one part a walking test leaves out: no second
    // device exists here, and every frame under test is local to this node.
    env: { startEnvLoop: async () => undefined, announceNode: () => undefined } as never,
    workspace: {
      startWorkspaceLoop: async () => undefined,
      applyChainWorkspace: async () => undefined,
      forgetIndex: () => undefined,
      noteWritten: () => undefined,
    } as never,
    replication: { startReplication: async () => undefined } as never,
    cron,
    backup: createBackupRunner(ctx),
    stopDaemon: async () => undefined,
    memory,
    skills,
    mcp,
    minis,
    processes,
    computerGrants,
    computerDriver,
    tools,
    audit,
  });
  const server = await startControlServer({
    port: 0,
    controlToken: CONTROL_TOKEN,
    pairing,
    store: () => store,
    state,
    onMessage: (text, session, echoId, images, attachments) => {
      void turns.runMessage(text, session, echoId, images, undefined, attachments).catch((error: unknown) => {
        logs.push(`runMessage: ${String(error)}`);
      });
    },
    onNewSession: handlers.onNewSession,
    onRenameSession: handlers.onRenameSession,
    onCheckpoint: handlers.onCheckpoint,
    onRewind: handlers.onRewind,
    onRequest: handlers.onRequest,
    onWebhook: createInboundWebhook(ctx, { startSession: turns.startSession, runMessage: turns.runMessage }),
    logText: () => logs.join("\n"),
    onCreate: handlers.onCreate,
    onJoin: handlers.onJoin,
    log: () => undefined,
  });
  ctx.control = server;

  const frames: Record<string, unknown>[] = [];
  const socket = new WebSocket(`ws://127.0.0.1:${String(server.port)}/ws`, ["roan-control", CONTROL_TOKEN]);
  socket.on("message", (raw) => {
    try {
      frames.push(JSON.parse(String(raw)) as Record<string, unknown>);
    } catch {
      // A frame the harness cannot read is not one it can assert on.
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.on("open", resolve);
    socket.on("error", reject);
  });

  const events = (): Event[] => store.read(CHAIN, 1, 100_000) as unknown as Event[];
  let requests = 0;
  // The turn_end count the chain must reach before idle can be true.
  // Prompt assembly reads files before turn_start lands, so "no turn open"
  // alone can look idle while a said message is still on its way to
  // becoming a turn. The target is rebased on the closed count at send
  // time, not a plain count of sends: turns this harness did not send as
  // messages (a side question, a cron job, a webhook) also append
  // turn_end, and a plain count would let their endings satisfy a message
  // that has not even reached the daemon yet.
  let owedClosedTarget = 0;
  const owedMessageIds = new Set<string>();
  const daemon: WalkingDaemon = {
    stub,
    logs,
    paths,
    store,
    frames,
    port: server.port,
    events,
    seed: (type, data) => store.append(CHAIN, { id: randomUUID(), node: NODE, type, data }) as unknown as Event,
    send: (frame) => {
      // A message append sent directly (attachments, a resend) owes a turn
      // exactly like `say` does; the same id sent again is the resend the
      // daemon dedupes, so it owes nothing the second time.
      const event = frame["event"];
      if (
        frame["t"] === "append" &&
        typeof event === "object" &&
        event !== null &&
        (event as Record<string, unknown>)["type"] === "message"
      ) {
        const id = (event as Record<string, unknown>)["id"];
        if (typeof id !== "string" || !owedMessageIds.has(id)) {
          if (typeof id === "string") owedMessageIds.add(id);
          const closedNow = events().filter((entry) => entry.type === "turn_end").length;
          owedClosedTarget = Math.max(owedClosedTarget, closedNow) + 1;
        }
      }
      socket.send(JSON.stringify(frame));
    },
    request: async <T>(kind: string, data: Record<string, unknown> = {}): Promise<T> => {
      const req = `walking-${String(++requests)}`;
      socket.send(JSON.stringify({ t: kind, req, ...data }));
      const reply = await until(
        () => frames.find((frame) => frame["t"] === "reply" && frame["id"] === req) ?? null,
        `reply to ${kind}`,
      );
      return reply["data"] as T;
    },
    say: (text, session) => {
      daemon.send({
        t: "append",
        event: {
          id: randomUUID(),
          type: "message",
          data: { text, ...(session === undefined ? {} : { session }) },
        },
      });
    },
    waitFrame: (match, what) => until(() => frames.find(match) ?? null, what),
    waitEvent: (match, what) => until(() => events().find(match) ?? null, what),
    waitIdle: async (what = "the turn to end") => {
      // Event-driven, not a guessed sleep. `turnsInFlight` covers the whole
      // pipeline (prompt assembly before turn_start, the turn, post-turn
      // title/memory work after turn_end, and a queued message waiting on
      // its handover timer), and its count rises synchronously when a
      // starter calls runMessage — before any reply frame reaches this
      // socket. The one starter it cannot see is a message frame still in
      // flight to the daemon, which `owedClosedTarget` covers: every
      // message this harness sends owes one turn_end past the count at
      // send time, resends of the same id aside. Idle must also hold on
      // two consecutive polls, so a frame the socket delivers between
      // polls is seen by the second one.
      let idlePolls = 0;
      await until(() => {
        if (turns.turnsInFlight() > 0 || ctx.activeTurn !== null) {
          idlePolls = 0;
          return null;
        }
        let open = 0;
        let closed = 0;
        for (const event of events()) {
          if (event.type === "turn_start") open += 1;
          else if (event.type === "turn_end") closed += 1;
        }
        if (open !== closed || closed < owedClosedTarget) {
          idlePolls = 0;
          return null;
        }
        idlePolls += 1;
        return idlePolls >= 2 ? true : null;
      }, what);
    },
    tickCron: () => cron.tickCron(),
    close: async () => {
      socket.close();
      await server.close();
      store.close();
      await stub.close();
      await rm(home, { recursive: true, force: true });
    },
  };
  return daemon;
}

/** The text of the newest event of a type, or null. */
export function lastText(events: readonly Event[], type: Event["type"]): string | null {
  const found = [...events].reverse().find((event) => event.type === type);
  const text = (found?.data as { text?: unknown } | null)?.text;
  return typeof text === "string" ? text : null;
}

/** A scripted tool call, then the answer that follows its result. */
export function toolThenAnswer(name: string, args: Record<string, unknown>, answer: string): ScriptedResponse[] {
  return [
    { chunks: [{ id: `call-${name}`, name, arguments: JSON.stringify(args) }] },
    { chunks: [{ content: answer }] },
  ];
}
