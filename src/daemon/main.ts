import { EventStore } from "../chain/store.js";
import { redact } from "../protocol/redact.js";
import { HOST, PORT, type AgentContext, type DaemonContext } from "./context.js";
import { createDaemonState, dialHosts } from "./state.js";
import { createEnvSync } from "./env-sync.js";
import { createControlHandlers } from "./requests.js";
import { createCronRunner } from "./cron-runner.js";
import { createBackupRunner } from "./backup-runner.js";
import { createReplication } from "./replication.js";
import { createTurns } from "./turns.js";
import { createWorkspaceSync } from "./workspace-sync.js";
import { loadIdentity } from "./identity.js";
import { openStoreWithRecovery, sweepPartialWrites } from "./recovery.js";
import { recoverConfig } from "./recovery-config.js";
import { ensurePaths, migrateLegacyHome, migrateStateSplit, resolvePaths } from "./paths.js";
import { ensureBootstrapFiles, readGuideFile } from "./bootstrap.js";
import { loadSettings } from "./settings.js";
import { startControlServer } from "./control.js";
import { mayControl, mayLoadUi } from "./device-access.js";
import type { SettingsPatch } from "./settings-write.js";
import { peers as peerList, stopPeers } from "./peers.js";
import { loadBundledGenerationPlugins } from "../generate/bundled.js";
import { generationRegistry } from "../generate/runtime.js";
import { loadGenerateConfig, setGenerateConfigSource } from "../generate/config.js";
import { allTools } from "../tools.js";
import { loadWebConfig, setWebConfigSource } from "../web/config.js";
import { loadPlugins } from "../plugins/index.js";
import { contextTools } from "../tools/context-tools.js";
import { MemoryStore } from "../context/memory.js";
import { SkillLibrary } from "../context/skills.js";
import { buildSystemPrompt } from "../context/prompt.js";
import { publishEnv } from "./env-sync.js";
import { join, resolve } from "node:path";
import { type RelayOptions } from "./relay.js";
import { ProcessRegistry, createProcessTool } from "../tools/processes.js";
import { loadOwnerPolicy } from "./owner-policy.js";
import { setAgentHome, setFullDiskAccess } from "../tools.js";
import { MiniRegistry } from "./mini-registry.js";
import { placesPrompt } from "../context/places.js";
import { loadProjectInstructions } from "../context/project.js";
import { loadConnectionSignIn, loadConnectionToken, saveConnectionSignIn } from "./connection-tokens.js";
import { hasLegacyConnectors, migrateLegacyConnectors } from "./legacy-connectors.js";
import { mcpServersFromEvents } from "../chain/gates.js";
import { refreshToken } from "../mcp/oauth.js";
import { settingsGrantStore } from "../computer/synced-grants.js";
import { createLinuxDriver } from "../computer/driver-linux.js";
import { createWindowsDriver } from "../computer/driver-windows.js";
import { createMacDriver } from "../computer/driver-macos.js";
import { unavailableDriver } from "../computer/tool.js";
import { McpRuntime } from "./mcp-runtime.js";
import { auditFilePath, createPersistedAuditLog } from "./audit-store.js";
import { createLimiter } from "../safety/rate-limit.js";
import { saveSettings } from "./settings-write.js";
import { jobDoneFrame } from "./notify.js";
import { applyAutostartSetting } from "./login-item.js";
import { loadOrCreateControlToken } from "./control-credential.js";
import { DaemonLock } from "./singleton.js";
import { ControlPairing } from "./control-pairing.js";
import { createInboundWebhook } from "./webhook-inbound.js";
import { BrowserLauncher } from "../browser/launcher.js";
import { setBrowserEndpointResolver } from "../browser/provider.js";

/** The last stretch of the daemon's own output, served at `/log` on the port. */
const LOG_RING_CHARS = 64 * 1024;

const SYSTEM_PROMPT = [
  "You are Roan, an agent running on one of the user's machines.",
  "You work inside the user's folder and you have tools to read, write, search and run commands.",
  "Read a file before you change it. Never invent file contents.",
  "Run the build or the tests after changing something, and report what actually happened.",
].join("\n");

async function main(): Promise<void> {
  /**
   * The daemon's output goes to stderr (the Android service tails it) and to a
   * bounded ring, which `/log` serves over the same port as everything else.
   * There is no log server and no log port: one process, one listener.
   */
  const logRing: string[] = [];
  let logRingChars = 0;
  const log = (message: string): void => {
    // Scrub at the sink: log lines quote errors, peer close reasons and
    // paths, and /log serves this ring. Home stays uncollapsed so the
    // owner can still read where things are.
    const clean = redact(message, { home: "" });
    process.stderr.write(clean + "\n");
    logRing.push(clean);
    logRingChars += clean.length + 1;
    while (logRingChars > LOG_RING_CHARS && logRing.length > 1) {
      const dropped = logRing.shift() ?? "";
      logRingChars -= dropped.length + 1;
    }
  };

  const paths = resolvePaths();
  // The capital-R move happens before anything opens the database, so an
  // upgrade from a pre-capital install keeps its chain without noticing.
  const migration = await migrateLegacyHome(paths);
  // The chain database moves into `state/` once, before anything opens it:
  // `workspace/` becomes the agent's desk instead of a bookkeeping floor.
  // The web section (<home>/web.json) is synced config, read at call time:
  // the tools never cache it, so a provider change applies on the next call.
  setWebConfigSource(() => loadWebConfig(paths.home));
  // Bundled plugins now, home plugins (<home>/plugins/<id>/plugin.json) after.
  // A broken plugin is reported and skipped; boot never depends on one.
  await loadPlugins(paths.home);
  // Image/video/music providers are plugins too; the tool reads the synced
  // config at call time, so a change applies without a restart.
  loadBundledGenerationPlugins(generationRegistry);
  setGenerateConfigSource(() => loadGenerateConfig(paths.home, ctx.settings.apiKey));
  const stateSplit = await migrateStateSplit(paths);
  if (stateSplit === "moved") log("home: chain database moved to state/");
  const bootstrapped = await ensureBootstrapFiles(paths);
  if (bootstrapped.length > 0) log("home: wrote " + bootstrapped.join(", ") + " (first start)");
  if (migration === "moved") log("home: moved the old ~/.roan to ~/.Roan once");
  else if (migration === "merged") log("home: merged the old ~/.roan into ~/.Roan; the old folder is archived next to it");
  else if (migration === "both") {
    log(
      "home: WARNING both ~/.roan and ~/.Roan hold a chain. Running on ~/.Roan. " +
        "Two chains cannot be joined: export the one you do not want, then remove its folder.",
    );
  }
  await ensurePaths(paths);
  // One daemon per home: a second copy (a deep link that started the app
  // again, a stray dev daemon) must not open the same chain store. The lock
  // names the holder; a stale one from a crashed daemon is reclaimed.
  const daemonLock = DaemonLock.acquire(paths.state);
  if (daemonLock.reclaimed) log("daemon: reclaimed the lock from a daemon that is gone");
  // This device's control credential, created on first start and kept in
  // secrets/: the app on this device presents it, nobody else can. The
  // shell may have created the file already to hand it to its webview.
  const controlToken = await loadOrCreateControlToken(paths);
  // The browser tool launches an installed browser on first use when no CDP
  // endpoint is named; its profile is local workspace state, and a browser
  // this daemon started is reaped when the daemon stops.
  const browserLauncher = new BrowserLauncher({
    profileDir: join(paths.workspace, "browser-profile"),
    log: (line) => log(line),
  });
  setBrowserEndpointResolver(() => browserLauncher.ensure());
  // Data safety before anything trusts the disk: sweep partial writes,
  // open the chain with corruption recovery (quarantine + verified
  // backup, never silent empty), and make the config readable whole.
  sweepPartialWrites(paths, log);
  const identity = await loadIdentity(paths);
  const recoveredStore = openStoreWithRecovery(paths, identity, log).store;
  recoverConfig(paths, recoveredStore, identity, log);
  // One explicit context for the process. The mutable state that more than one
  // daemon module reads lives here — settings can be reloaded from the chain,
  // a session appears on create or join, the control server starts later — and
  // is handed to those modules instead of each keeping its own copy.
  const ctx: DaemonContext = {
    paths,
    log,
    // Reassigned when a snapshot from the chain lands: the key and the model
    // travel in `config.json`, so a device that joins mid-run has to pick them up
    // without a restart.
    settings: await loadSettings(paths),
    session: null,
    /** The head the invite promised on join, until this device has reached it. */
    syncTargetHead: null,
    control: null,
    activeTurn: null,
    activeSteer: null,
  };
  const ownerPolicy = await loadOwnerPolicy(paths.home, paths.syncedWorkspace, {
    fullDisk: ctx.settings.access.fullDisk,
    log,
  });
  // The file tools resolve paths through the policy, so the setting has to be
  // live in this process from the first turn, not just written to disk.
  setFullDiskAccess(ctx.settings.access.fullDisk);
  // File tools may not write the agent home outside its workspaces.
  setAgentHome(paths.home);
  // One decision log and rate limiter for this daemon run, shared by local
  // turns and by relayed calls this device executes for a peer. The log is
  // persisted in this device's local workspace — a log, so never synced —
  // and restored on restart; the Audit screen reads it back.
  const audit = createPersistedAuditLog({
    file: auditFilePath(paths.workspace),
    onError: (message) => log(message),
  });
  const limiter = createLimiter(ctx.settings.toolRateLimit);

  // Everything this device knows before the first token: its own memory files
  // and the skills on its own disk. Both are copies, never a fetch from a peer.
  const memory = new MemoryStore(paths.home);
  const skills = new SkillLibrary({
    home: join(paths.home, "skills"),
    // A project ships its own skills in skills/ at the synced-workspace
    // root, next to its AGENTS.md; the owner's home skill wins a clash.
    project: join(paths.syncedWorkspace, "skills"),
  });
  /**
   * Saves settings and publishes them: everything is synced, so a change made
   * here has to reach the other devices of the chain.
   */
  const saveShared = async (patch: SettingsPatch): Promise<void> => {
    ctx.settings = await saveSettings(paths, patch);
    if (ctx.session === null) return;
    const current = ctx.session;
    void publishEnv({
      store: current.store,
      chain: current.identity.chainId,
      node: current.identity.nodeId,
      home: paths.home,
    }).catch(() => undefined);
  };
  // Computer use: the permission is a synced setting (conversation → end
  // time), so one given on the phone counts on the desktop being controlled.
  const computerGrants = settingsGrantStore(
    () => ctx.settings.computerGrants,
    (grants) => {
      // Held in memory at once, so the next action sees it; saved and
      // published right behind.
      ctx.settings = { ...ctx.settings, computerGrants: grants };
      void saveShared({ computerGrants: grants }).catch((error: unknown) => log("computer: " + String(error)));
    },
  );
  const computerDriver =
    process.platform === "linux" && process.env["ROAN_SHELL"] !== "android"
      ? createLinuxDriver()
      : process.platform === "win32"
        ? createWindowsDriver()
        : process.platform === "darwin"
          ? createMacDriver()
          : unavailableDriver("a phone cannot be controlled this way; use computer use on a desktop");
  // Background jobs belong to this machine and this daemon run.
  const processes = new ProcessRegistry();
  // A job ending is news when it ends, not at the next turn: the app turns
  // this frame into a desktop notification when the switch is on. The
  // jobs_finished notice at the next turn stays, for the transcript.
  processes.onJobEnd((job) => {
    const frame = jobDoneFrame(ctx.settings, job);
    if (frame !== null) ctx.control?.broadcast(frame);
  });
  const tools = [...allTools(), ...contextTools(memory, skills), createProcessTool(processes)];
  // MCP servers are chain config: this node dials them, every instance folds
  // the same list. Unreachable servers are skipped, never fatal.
  // A connection's sign-in is read from the agent home at every dial.
  const mcp = new McpRuntime(
    (line) => log(line),
    async (id) => {
      // A browser sign-in runs out; renew it just before it does, so a
      // connection does not drop in the middle of a day.
      const signIn = await loadConnectionSignIn(paths.home, id);
      if (
        signIn !== null &&
        signIn.refreshToken !== null &&
        signIn.expiresAt !== null &&
        signIn.expiresAt - Date.now() < 60_000
      ) {
        try {
          const fresh = await refreshToken(
            { token: signIn.tokenEndpoint },
            { clientId: signIn.clientId, clientSecret: signIn.clientSecret },
            { refreshToken: signIn.refreshToken, resource: signIn.resource },
          );
          await saveConnectionSignIn(paths.home, id, {
            ...signIn,
            token: fresh.accessToken,
            refreshToken: fresh.refreshToken,
            expiresAt: fresh.expiresAt,
          });
          return fresh.accessToken;
        } catch (error) {
          log(`connection ${id}: could not renew the sign-in — ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return loadConnectionToken(paths.home, id);
    },
  );
  const agentContext: AgentContext = {
    memory,
    skills,
    tools,
    prompt: async (cwd?: string) =>
      buildSystemPrompt({
        // Roan is told where things go on this device, with its real paths:
        // nothing about a folder name says "this one is copied everywhere".
        base: `${SYSTEM_PROMPT}\n\n${placesPrompt({
          home: paths.home,
          workspace: paths.workspace,
          syncedWorkspace: paths.syncedWorkspace,
        })}`,
        soul: await readGuideFile(paths, "SOUL.md"),
        rules: await readGuideFile(paths, "AGENTS.md"),
        // The project's own AGENTS.md / CLAUDE.md from the synced
        // workspace, nested from the turn's folder up to the root.
        project: (await loadProjectInstructions(paths.syncedWorkspace, cwd ?? paths.syncedWorkspace)).text,
        user: await memory.render("user"),
        memory: await memory.render("memory"),
        skills: await skills.index(),
      }),
  };

  // The login entry on this machine follows the synced switch, whatever
  // device last changed it. Fire and forget: it must not delay the port.
  void applyAutostartSetting(ctx.settings, log);
  if (identity) ctx.session = { identity, store: recoveredStore };
  // The state builder and the invite read the context, not a copy: both load
  // late so a create or join mid-run is visible to the next caller.
  const { state, joinCode, presenceNow } = createDaemonState(ctx);
  const workspace = createWorkspaceSync(ctx);
  const env = createEnvSync(ctx);

  const replication = createReplication(ctx, {
    presenceNow,
    announceNode: env.announceNode,
    workspace,
    // The relay's options read the tools and the chain; both exist by the time
    // a peer sends the first request.
    relayOptions: () => relayOptions(),
  });
  const { startReplication, waitDeviceResult } = replication;

  // The process-wide way out: discovery and the peer links belong to this
  // daemon run, so the handler that stops them is registered with it.
  const shutdown = (): void => {
    browserLauncher.reap();
    daemonLock.release();
    replication.stopDiscovery();
    void stopPeers()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // Last resort, behind every contained handler above: a stray rejected
  // promise (one hostile frame reaching a path nobody wrapped) is logged
  // and the daemon keeps serving — the chain is transactional, so a lost
  // side effect is recoverable and a dead daemon is not. An uncaught
  // exception is different: state may be half-mutated, so it is logged
  // and the process exits for its supervisor to restart clean.
  process.on("unhandledRejection", (reason: unknown) => {
    log(
      "daemon: unhandled rejection contained: " +
        (reason instanceof Error ? reason.message : String(reason)),
    );
  });
  process.on("uncaughtException", (error: Error) => {
    log("daemon: uncaught exception, restarting clean: " + error.message);
    browserLauncher.reap();
    daemonLock.release();
    replication.stopDiscovery();
    void stopPeers()
      .catch(() => undefined)
      .finally(() => process.exit(1));
    // If stopping itself wedges, still leave: the supervisor restarts us.
    setTimeout(() => process.exit(1), 5_000).unref();
  });

  /**
   * The honest way out. On a supervised shell (systemd, the Android service)
   * exiting is fine; on the Android shell `process.exit` from the node thread
   * tears down static destructors mid-flight and kills the whole app with a
   * SIGABRT — the crash from the earlier rounds. There the servers close, the
   * event loop drains, the thread returns to its supervisor, and the process
   * stays whole.
   */
  const stopDaemon = async (reason: string): Promise<void> => {
    log("daemon: stopping (" + reason + ")");
    browserLauncher.reap();
    daemonLock.release();
    try {
      await ctx.control?.close();
    } catch {
      // already closed or a socket refusing politely; the loop drains either way
    }
    await stopPeers().catch(() => undefined);
    if (process.env["ROAN_SHELL"] === "android") return;
    process.exit(0);
  };

  /** Everything the relay needs, or null before this device has a chain. */
  const relayOptions = (): RelayOptions | null => {
    if (ctx.session === null) return null;
    // The synced setting applies live, including one that just arrived
    // from another device; configure is a no-op when nothing changed.
    limiter.configure(ctx.settings.toolRateLimit);
    return {
      store: ctx.session.store,
      chain: ctx.session.identity.chainId,
      node: ctx.session.identity.nodeId,
      tools,
      cwd: paths.syncedWorkspace,
      log: (message) => log(message),
      policy: ownerPolicy,
      fullDisk: ctx.settings.access.fullDisk,
      audit,
      limiter,
      // Partial mesh: a delegation to a node we cannot dial directly
      // still rides the chain through any live peer link.
      meshPeers: () => peerList(),
    };
  };

  /** Mini Roans that are working or finished, for the screen and the next turn. */
  const minis = new MiniRegistry();

  const turns = createTurns(ctx, {
    agentContext,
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
    limiter,
    relayOptions,
    waitDeviceResult,
  });
  const {
    runMessage,
    resolveSession,
    startSession,
    openNewSession,
    toolsForTurn,
    answerApproval,
    answerOwner,
    clearPrompts,
    resetNewSessionIssued,
    forgetIssued,
    queueFor,
    broadcastQueue,
    compactPreview,
    compactApply,
  } = turns;
  const backup = createBackupRunner(ctx);
  const cron = createCronRunner(ctx, {
    startSession,
    runMessage,
    backupTick: () => backup.tickBackup(),
  });

  // Both loops start here, after their definitions, for a chain that already exists.
  if (ctx.session !== null) {
    await env.startEnvLoop();
    // Legacy connector tokens out of secrets/ into the synced env (rule 9).
    // Only at boot on a device that already belongs to the chain, and after
    // the env loop's first adopt, so a migrated token never overwrites a
    // newer chain copy; joining parks them aside instead (rule 10).
    const current = ctx.session;
    // Only fold the chain for connection ids when there is something to
    // migrate; the common boot has no legacy files and paid a full parse.
    const connectionIds = (await hasLegacyConnectors(paths.home))
      ? new Set(
          mcpServersFromEvents(
            current.store.readTypes(current.identity.chainId, ["mcp_server"]),
          ).map((server) => server.id),
        )
      : new Set<string>();
    await migrateLegacyConnectors({
      home: paths.home,
      connectionIds,
      publish: async () => {
        await publishEnv({
          store: current.store,
          chain: current.identity.chainId,
          node: current.identity.nodeId,
          home: paths.home,
        });
      },
      log,
    }).catch((error: unknown) => log("legacy connectors: " + String(error)));
    await workspace.startWorkspaceLoop();
    // The first cron tick runs after the turn helpers above are wired.
    setTimeout(() => {
      void cron.startCron().catch((error: unknown) => log("cron: " + String(error)));
    }, 3_000);
  } else if (await hasLegacyConnectors(paths.home)) {
    // No chain yet: migrating now would push local sign-ins into whichever
    // chain is joined next. Joining parks them; creating seeds them at the
    // next boot's migration.
    log("legacy connectors: tokens in secrets/connectors/ left alone until this device has a chain");
  }
  // One-time pairing codes for a second browser: minted through an
  // authenticated frame, redeemed once at POST /pair.
  const pairing = new ControlPairing();
  const handlers = createControlHandlers(ctx, {
    pairingCreate: () => {
      const offer = pairing.create();
      const urls = dialHosts().map(
        (host) => `http://${host}:${String(PORT)}/?pair=${offer.code}`,
      );
      return { code: offer.code, expiresAt: offer.expiresAt, urls };
    },
    pairingCancel: () => pairing.cancel(),
    joinCode,
    saveShared,
    startSession,
    resolveSession,
    openNewSession,
    runMessage,
    toolsForTurn,
    answerApproval,
    answerOwner,
    clearPrompts,
    resetNewSessionIssued,
    forgetIssued,
    queueFor,
    broadcastQueue,
    compactPreview,
    compactApply,
    env,
    workspace,
    replication,
    cron,
    backup,
    stopDaemon,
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

  ctx.control = await startControlServer({
    port: PORT,
    controlToken,
    pairing,
    // One address, one port. Loopback by default: the app on this device is
    // the only caller with business on the control socket. A wider bind makes
    // the UI (and `/peer`) reachable; `/ws` still refuses everyone who is not
    // local unless ROAN_ALLOW_REMOTE_CONTROL=1 says otherwise.
    host: HOST,
    logText: () => logRing.join("\n"),
    // Read on every connection, so the switch in the app works at once.
    // The switch wins over the environment: with "this device only" on,
    // nothing but loopback opens the socket or loads the UI.
    isLocal: (address) => mayControl(ctx.settings, address, process.env["ROAN_ALLOW_REMOTE_CONTROL"] === "1"),
    allowWeb: (address) => mayLoadUi(ctx.settings, address),
    // Where the browser comes back to after the owner signed in to a
    // connection. Answered here, then finished in the background.
    onPage: handlers.onPage,
    onWebhook: createInboundWebhook(ctx, { startSession, runMessage }),
    store: () => ctx.session?.store ?? null,
    state,
    // The socket hands over photos and text files; a side question is the
    // only caller that names a parent, and it never comes through here.
    onMessage: (text, session, echoId, images, attachments) => {
      void runMessage(text, session, echoId, images, undefined, attachments);
    },
    onRequest: handlers.onRequest,
    onRewind: handlers.onRewind,
    onRenameNode: handlers.onRenameNode,
    onLeaveChain: handlers.onLeaveChain,
    onRenameSession: handlers.onRenameSession,
    onRemoveNode: handlers.onRemoveNode,
    onNewSession: handlers.onNewSession,
    onCreate: handlers.onCreate,
    onJoin: handlers.onJoin,
    log: (message) => log(message),
  });

  // The port exists now, so peers can be mounted on it and the app's own
  // windows have somewhere to connect.
  if (ctx.session !== null) await startReplication();

  const st = state();
  log(
    st.onboarding
      ? "roan daemon: waiting for a chain (port " + String(ctx.control.port) + ", " + ctx.control.url + ")"
      : "roan daemon: chain " +
          String(st.chain) +
          ", node " +
          String(st.node) +
          ", port " +
          String(ctx.control.port) +
          " (" +
          ctx.control.url +
          ")",
  );
}

main().catch((err: unknown) => {
  process.stderr.write((err instanceof Error ? err.message : String(err)) + "\n");
  process.exitCode = 1;
});
