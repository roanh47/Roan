import type { IncomingMessage, ServerResponse } from "node:http";
import { EventStore } from "../chain/store.js";
import type { ChainResponse } from "./control-protocol.js";
import { decodeJoinCode } from "./control-protocol.js";
import { PORT, type DaemonContext } from "./context.js";
import { anchorRelative, cronJobsProblem, loadCron, saveCron, type CronJob } from "../cron/jobs.js";
import { createIdentity, joinIdentity, loadIdentity, saveIdentity, type Identity } from "./identity.js";
import { leaveChain } from "./leave.js";
import { ANDROID_STORAGE_TARGETS, openStorageWindow, sharedStorageProbe } from "./storage-window.js";
import { isAccentSetting, isFontSizeSetting, isThemeSetting, loadSettings } from "./settings.js";
import { withFavorite, withRecent } from "./model-prefs.js";
import { isQuietTime, parseNotificationPrefs } from "./notification-prefs.js";
import { applyAutostartSetting } from "./login-item.js";
import { parseVoiceSettings, publicVoiceSettings } from "./voice-settings.js";
import { parseToolRateLimit } from "../safety/rate-limit.js";
import { parseEditingSettings } from "../tools/editing.js";
import { recentAuditEntries } from "./audit-store.js";
import { handleVoiceRequest } from "./voice-frames.js";
import type { AuditLog } from "../safety/audit-log.js";
import type { SettingsPatch } from "./settings-write.js";
import { addPeer, dropPeer, peers as peerList, reconnectPeers } from "./peers.js";
import type { InviteService } from "./invites.js";
import { probe } from "./discovery.js";
import { readNodes } from "../chain/nodes.js";
import { verifyStore } from "../chain/verify.js";
import { formatSummary, summarize } from "../chain/summary.js";
import { MemoryStore } from "../context/memory.js";
import { SkillLibrary } from "../context/skills.js";
import { publishEnv } from "./env-sync.js";
import { handleConnectorFrame } from "./connector-frames.js";
import { handleMemoryFrame } from "./memory-frames.js";
import { handleSkillFrame } from "./skill-frames.js";
import { parkLegacyConnectors } from "./legacy-connectors.js";
import { parkEnv } from "../env/park.js";
import { dirname, join, resolve, sep } from "node:path";
import { readSessions, sessionMessages } from "../chain/sessions.js";
import { imagesOf, textAttachmentsOf, type AttachedImage, type TextAttachment } from "../chain/attachments.js";
import { latestCompaction } from "../chain/compaction.js";
import { contextMeter } from "../context/compact.js";
import { conversationModel } from "../chain/session-model.js";
import { findModel } from "../providers/lookup.js";
import { normalizeUsage } from "../usage.js";
import { restoreWorkspaceAt } from "../workspace/snapshot.js";
import { removeNode, revokeNode } from "./membership.js";
import { parseCommandLine } from "../chain/commands.js";
import { installSkill } from "../skills/propose-tool.js";
import { ProcessRegistry } from "../tools/processes.js";
import { foldFacts } from "../memory/distil.js";
import { foldMemoryMd, writeMemoryMd } from "../context/memory-md.js";
import { approvePlan, planModeEvent } from "./plan.js";
import { isSideSession, sideSession } from "../side/side-question.js";
import { chat } from "../provider.js";
import { discoverInstructionFiles } from "../import/discover.js";
import { toSnapshotEntries } from "../import/parse.js";
import { planImport, writeImportedEntries } from "../import/apply.js";
import { collectEnvEntries } from "../env/pack.js";
import { listWorkspace, readWorkspaceFile } from "../workspace/library.js";
import { renderConversationHtml } from "../chain/export-html.js";
import { VERSION } from "../version.js";
import { setFullDiskAccess } from "../tools.js";
import { checkGithubAndPrepareUpdate } from "../packaging/update-flow.js";
import { detectLinuxPackage } from "../packaging/github-releases.js";
import { readFileSync } from "node:fs";
import { exportChain } from "../chain/export.js";
import { inboundWebhookStatus, removeInboundSecret, setInboundSecret } from "../webhooks/config.js";
import { restoreChainBackup } from "./restore.js";
import { verifyBackup, writeExportManifest } from "./backup-verify.js";
import { importSession, parseSessionImport } from "../chain/import-session.js";
import { homedir } from "node:os";
import { isPermissionMode } from "../tools/permission-mode.js";
import {
  canonicalChord,
  isKeyAction,
  KEY_ACTION_LABEL,
  keybindingConflict,
  parseKeybindings,
  resolveKeybindings,
} from "../keybindings.js";
import { sessionAttachments, sessionMarkdown } from "../chain/export-markdown.js";
import { hashContent, scanWorkspace } from "../workspace/scan.js";
import { randomUUID as uuid } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, readFile as readFileAsync, rm, writeFile as writeFileAsync } from "node:fs/promises";
import { isEffortLevel } from "../providers/effort.js";
import { MiniRegistry } from "./mini-registry.js";
import { normaliseSkillName } from "../skills/parse.js";
import { skillUsage, skillVerdict } from "../skills/usage.js";
import { isConnectionId, loadConnectionToken, removeConnectionToken, saveConnectionSignIn, saveConnectionToken } from "./connection-tokens.js";
import { authorizeUrl, createPkce, createState, discover, exchangeCode, refreshToken, registerClient, type OAuthClient, type OAuthEndpoints } from "../mcp/oauth.js";
import { isAuxSlot, withAuxModel } from "./auxiliary.js";
import { hooksStatus, trustHooks, untrustHooks } from "../hooks/trust.js";
import { pluginReports } from "../plugins/index.js";
import { isRole, withRoleModel } from "../providers/roles.js";
import { McpRuntime } from "./mcp-runtime.js";
import { discoverMcpServers } from "../mcp/discover.js";
import { approvedToolsFromEvents, mcpServersFromEvents, toolRulesFromEvents } from "../chain/gates.js";
import type { Tool } from "../types.js";
import { catalogSource, loadCatalog } from "../providers/live.js";
import {
  accountStreamTerminator,
  presetsFromCatalog,
  fetchModels,
  loadProviders,
  saveProviders,
  upsertAccount,
  type ProviderAccount,
} from "./providers.js";
import { isStreamTerminatorMode } from "../providers/stream-terminator.js";
import { saveSettings } from "./settings-write.js";
import type { ComputerDriver } from "../computer/actions.js";
import type { GrantStore } from "../computer/grant.js";
import type { RemoveOutcome } from "./control.js";
import type { CronRunner } from "./cron-runner.js";
import type { BackupRunner } from "./backup-runner.js";
import { parseBackupPatch } from "./backup-settings.js";
import type { EnvSync } from "./env-sync.js";
import type { Replication } from "./replication.js";
import type { Turns } from "./turns.js";
import type { WorkspaceSync } from "./workspace-sync.js";

/** What the control handlers need from the rest of the daemon. */
export interface ControlDeps
  extends Pick<
    Turns,
    | "startSession"
    | "resolveSession"
    | "openNewSession"
    | "runMessage"
    | "toolsForTurn"
    | "answerApproval"
    | "answerOwner"
    | "clearPrompts"
    | "resetNewSessionIssued"
    | "forgetIssued"
    | "queueFor"
    | "broadcastQueue"
    | "compactPreview"
    | "compactApply"
  > {
  /** Minting/revoking one-time invites; the code never carries a chain token. */
  readonly invites: InviteService;
  readonly saveShared: (patch: SettingsPatch) => Promise<void>;
  readonly env: EnvSync;
  readonly workspace: WorkspaceSync;
  readonly replication: Replication;
  readonly cron: CronRunner;
  readonly backup: BackupRunner;
  readonly stopDaemon: (reason: string) => Promise<void>;
  readonly memory: MemoryStore;
  readonly skills: SkillLibrary;
  readonly mcp: McpRuntime;
  readonly minis: MiniRegistry;
  readonly processes: ProcessRegistry;
  readonly computerGrants: GrantStore;
  readonly computerDriver: ComputerDriver;
  readonly tools: readonly Tool[];
  /** This device's decision log, for the Audit screen. Local, never synced. */
  readonly audit: AuditLog;
  /** Mint a one-time pairing code for a second browser. Authenticated frame only. */
  readonly pairingCreate?: () => { code: string; expiresAt: number; urls: string[] };
  readonly pairingCancel?: () => void;
}

/** Everything the one control server calls into: requests and chain actions. */
export interface ControlHandlers {
  readonly onPage: (req: IncomingMessage, res: ServerResponse) => boolean;
  readonly onRequest: (kind: string, data: Record<string, unknown>, reply: (value: unknown) => void) => void;
  readonly onCreate: () => Promise<ChainResponse>;
  readonly onJoin: (code: string) => Promise<ChainResponse>;
  readonly onCheckpoint: (label?: string) => void;
  readonly onRewind: (seq: number) => void;
  readonly onRenameNode: (node: string, name: string) => void;
  readonly onLeaveChain: () => void;
  readonly onRenameSession: (session: string, title: string) => void;
  readonly onRemoveNode: (node: string) => RemoveOutcome;
  readonly onNewSession: (title?: string, ephemeral?: boolean) => string | null;
}

/**
 * The app's control surface: the request switch the screens call, create and
 * join, the OAuth return page and the chain actions the socket routes (rename,
 * rewind, archive, leave). It is a factory over the daemon context; the rest of
 * the daemon is passed in explicitly instead of being reached through a
 * closure.
 */
export function createControlHandlers(ctx: DaemonContext, deps: ControlDeps): ControlHandlers {
  const log = ctx.log;
  const paths = ctx.paths;
  const {
    invites,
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
    pairingCreate,
    pairingCancel,
  } = deps;

  /** Set the moment a side question is accepted, before its turn marks itself active. */
  let sideStarting = false;
  /** Browser sign-ins that were started and are waiting for the browser to come back. */
  const pendingSignIns = new Map<
    string,
    {
      id: string;
      endpoints: OAuthEndpoints;
      client: OAuthClient;
      verifier: string;
      redirectUri: string;
      resource: string;
    }
  >();

  const onCreate = async (): Promise<ChainResponse> => {
    // Creating twice must not make a second chain: a double tap on the button,
    // or a client that asks again after a reconnect, would otherwise leave this
    // device with two identities and half its history in each.
    if (ctx.session !== null) {
      const existing = ctx.session.identity;
      const outstanding = invites.current();
      return {
        t: "chain",
        chain: existing.chainId,
        node: existing.nodeId,
        ...(outstanding === null
          ? {}
          : { invite: outstanding.code, inviteExpiresAt: outstanding.expiresAt }),
      };
    }
    const created = await createIdentity(paths);
    ctx.session = { identity: created, store: EventStore.open(paths.database) };
    // A fresh chain has its own conversations: what was issued for the previous
    // one means nothing here.
    resetNewSessionIssued();
    await replication.startReplication();
    // A fresh chain invites its second device right away; the code is a
    // one-time invite with an expiry, minted as a chain event. Loopback-only
    // daemons cannot invite yet and say so in state instead of failing create.
    let minted: { code: string; expiresAt: number } | null = null;
    try {
      minted = invites.mint();
    } catch (error) {
      log("invite: " + (error instanceof Error ? error.message : String(error)));
    }
    await env.startEnvLoop();
    await workspace.startWorkspaceLoop();
    await cron.startCron();
    // The first conversation exists from the start: an empty session list in
    // the drawer reads as a bug, and every reference app opens a conversation
    // the moment you create an account/chain. It is a placeholder, not a
    // conversation somebody asked for, so it stays adoptable: the first "new
    // chat" takes it over instead of leaving two empty conversations behind.
    const seed = startSession("New chat");
    if (seed !== null) forgetIssued(seed);
    return {
      t: "chain",
      chain: created.chainId,
      node: created.nodeId,
      ...(minted === null ? {} : { invite: minted.code, inviteExpiresAt: minted.expiresAt }),
    };
  };

  const onJoin = async (code: string): Promise<ChainResponse> => {
    const parsed = decodeJoinCode(code);
    if (Date.now() >= parsed.expiresAt) {
      throw new Error(
        "this invite has expired; make a fresh invite in Settings, Sync, on a device that is already in",
      );
    }
    const existing = await loadIdentity(paths);
    if (existing !== null && existing.chainId !== parsed.chain) {
      // Never overwrite a device's identity behind its back: the old chain and
      // its history stay on this machine, and the owner has to say so first.
      throw new Error(
        "This device is already on another chain. Leave that chain first (Sync, then Leave this chain); " +
          "its history stays here under a timestamped archive. Then join again.",
      );
    }
    let joined: Identity;
    if (existing !== null) {
      // Same chain, new invite: keep this device's node id and secret, and
      // present the fresh invite until a peer registers the credential.
      joined =
        existing.inviteId === parsed.inviteId
          ? existing
          : { ...existing, inviteId: parsed.inviteId, inviteSecret: parsed.inviteSecret };
      if (joined !== existing) await saveIdentity(paths, joined);
      // Repeating a join must be idempotent. Without this, every retry (a second
      // tap, a restart while the first join is still syncing) minted a new node
      // id and the chain saw a brand-new device each time.
      if (ctx.session !== null) {
        ctx.syncTargetHead = parsed.head ?? ctx.syncTargetHead;
        return {
          t: "chain",
          chain: joined.chainId,
          node: joined.nodeId,
          head: ctx.session.store.head(joined.chainId),
          ...(parsed.head === undefined ? {} : { targetHead: parsed.head }),
        };
      }
    } else {
      // Rule 10: before the chain's env replaces this device's, park the
      // local env and any legacy connector tokens aside. A joiner adopts;
      // nothing local is merged or pushed up, now or at a later boot.
      const parked = await parkEnv({
        home: paths.home,
        reason: "joining a chain: local env parked before adopting",
        logger: { info: log, warn: log },
      });
      if (parked !== null) log(`join: local env parked at ${parked.path}`);
      const parkedLegacy = await parkLegacyConnectors(paths.home);
      if (parkedLegacy !== null) log(`join: legacy connector tokens parked at ${parkedLegacy}`);
      joined = joinIdentity(parsed.chain, parsed.inviteId, parsed.inviteSecret);
      await saveIdentity(paths, joined);
    }
    ctx.session = { identity: joined, store: EventStore.open(paths.database) };
    ctx.syncTargetHead = parsed.head ?? null;
    resetNewSessionIssued();
    await replication.startReplication();
    // Give replication a moment to hand over the chain: a joining device must
    // adopt the copy that already exists before it considers publishing its own,
    // or both ends race to write the same first events.
    setTimeout(() => {
      void (async () => {
        // A joiner takes the chain's files as its own before it publishes any.
        await workspace.applyChainWorkspace(paths.syncedWorkspace);
        await env.startEnvLoop();
        await workspace.startWorkspaceLoop();
        await cron.startCron();
      })().catch((error: unknown) => log("join: " + String(error)));
    }, 2_500);
    // Every route in the code gets a peer: dead addresses sit idle, the
    // handshake refuses wrong tokens, and whichever network the two devices
    // share is the one that opens.
    for (const host of parsed.hosts) {
      addPeer({ host, port: parsed.port });
    }
    log("peer: joined via " + parsed.hosts.join(", ") + ":" + String(parsed.port));
    return {
      t: "chain",
      chain: joined.chainId,
      node: joined.nodeId,
      head: ctx.session.store.head(joined.chainId),
      ...(parsed.head === undefined ? {} : { targetHead: parsed.head }),
    };
  };

  const onPage = (req: IncomingMessage, res: ServerResponse): boolean => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      return false;
    }
    if (url.pathname !== "/oauth/callback") return false;
    const say = (status: number, line: string): void => {
      const body = `<!doctype html><meta charset="utf-8"><title>Roan</title><body style="font-family:system-ui;padding:2rem"><p>${line}</p><p>You can close this window and go back to Roan.</p></body>`;
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "content-length": Buffer.byteLength(body) });
      res.end(body);
    };
    const state = url.searchParams.get("state") ?? "";
    const code = url.searchParams.get("code") ?? "";
    const waiting = pendingSignIns.get(state);
    if (waiting === undefined || code.length === 0) {
      say(400, "This sign-in was not started from Roan, or it was already used.");
      return true;
    }
    pendingSignIns.delete(state);
    void (async () => {
      try {
        const tokens = await exchangeCode(waiting.endpoints, waiting.client, {
          code,
          verifier: waiting.verifier,
          redirectUri: waiting.redirectUri,
          resource: waiting.resource,
        });
        await saveConnectionSignIn(paths.home, waiting.id, {
          token: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          expiresAt: tokens.expiresAt,
          clientId: waiting.client.clientId,
          clientSecret: waiting.client.clientSecret,
          tokenEndpoint: waiting.endpoints.token,
          resource: waiting.resource,
        });
        log(`connection ${waiting.id}: signed in`);
        if (ctx.session !== null) {
          const current = ctx.session;
          await mcp.sync(mcpServersFromEvents(current.store.read(current.identity.chainId, 1, 100_000)));
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        say(200, "Signed in.");
      } catch (error) {
        log(`connection ${waiting.id}: sign-in failed — ${error instanceof Error ? error.message : String(error)}`);
        say(502, "The service did not complete the sign-in. Try again from Roan.");
      }
    })();
    return true;
  };

  const onRequest = async (
    kind: string,
    data: Record<string, unknown>,
    reply: (value: unknown) => void,
  ): Promise<void> => {
    try {
      // Connector config screens (GitHub tools token, webhook, generation):
      // secrets in, status out, published to the chain at once.
      const connectorReply = await handleConnectorFrame(kind, data, {
        home: paths.home,
        publish: async () => {
          if (ctx.session === null) return;
          const current = ctx.session;
          await publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          });
        },
      });
      if (connectorReply !== null) {
        reply(connectorReply);
        return;
      }
      // Memory review queue and skill proposals/bundles: chain state and
      // the skills directory, answered by their own frame modules.
      const reviewReply =
        (await handleMemoryFrame(kind, data, { ctx, clearPrompts })) ??
        (await handleSkillFrame(kind, data, {
          ctx,
          skills,
          clearPrompts,
          publish: () => {
            if (ctx.session === null) return;
            const current = ctx.session;
            void publishEnv({
              store: current.store,
              chain: current.identity.chainId,
              node: current.identity.nodeId,
              home: paths.home,
            }).catch(() => undefined);
          },
        }));
      if (reviewReply !== null) {
        reply(reviewReply);
        return;
      }
      if (kind === "update_check" || kind === "update_download") {
        // Every platform asks its own release, and the answer is whatever the
        // release really says: no update, an update, or why it could not tell.
        const target = process.env["ROAN_PLATFORM"] ?? process.platform;
        const linuxPackage =
          target === "linux"
            ? detectLinuxPackage({
                override: process.env["ROAN_LINUX_PACKAGE"],
                appImageEnv: process.env["APPIMAGE"],
                executablePath: process.execPath,
                osRelease: (() => {
                  try {
                    return readFileSync("/etc/os-release", "utf8");
                  } catch {
                    return "";
                  }
                })(),
              })
            : undefined;
        const result = await checkGithubAndPrepareUpdate({
          currentVersion: VERSION,
          platform: target,
          arch: process.arch,
          ...(linuxPackage === undefined ? {} : { linuxPackage }),
          ...(kind === "update_download" ? { dir: join(paths.home, "updates") } : { download: false }),
        });
        reply({ check: result.check, plan: result.plan, download: result.download });
        return;
      }
      if (kind === "workspace_list") {
        // Two roots the owner can look at: the free workspace and the copy that
        // syncs between devices. The hash is what makes "synced" exact, so it
        // travels with every entry.
        const wanted = data["root"] === "workspace" ? "workspace" : "synced";
        const root = wanted === "workspace" ? paths.workspace : paths.syncedWorkspace;
        const entries = await listWorkspace(root);
        const scanned = new Map<string, { hash: string }>();
        const scan = await scanWorkspace(root);
        for (const entry of scan.files.values()) scanned.set(entry.path, entry);
        reply({
          root: wanted,
          files: entries.map((entry: { path: string; bytes: number; kind: string }) => ({
            path: entry.path,
            bytes: entry.bytes,
            kind: entry.kind,
            hash: scanned.get(entry.path)?.hash ?? null,
          })),
        });
        return;
      }
      if (kind === "workspace_read") {
        const wanted = typeof data["path"] === "string" ? data["path"] : "";
        try {
          const file = await readWorkspaceFile(paths.syncedWorkspace, wanted);
          reply({ path: file.path, content: file.bytes.toString("utf8"), mime: file.mime });
        } catch (error) {
          reply({ error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (kind === "workspace_write") {
        const path = typeof data["path"] === "string" ? data["path"] : "";
        const content = typeof data["content"] === "string" ? data["content"] : null;
        if (content === null || ctx.session === null) {
          reply({ error: "no content" });
          return;
        }
        const full = resolve(paths.syncedWorkspace, path);
        if (!full.startsWith(paths.syncedWorkspace)) {
          reply({ error: "outside the workspace" });
          return;
        }
        await mkdir(dirname(full), { recursive: true });
        await writeFileAsync(full, content, "utf8");
        const hash = hashContent(content);
        const current = ctx.session;
        current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "workspace",
          data: { op: "put", path, content, hash },
        });
        // Tell the scanner this hash is already in the chain, or it would
        // publish the same file again a few seconds later.
        workspace.noteWritten(path, hash, content.length);
        reply({ ok: true, hash });
        return;
      }
      if (kind === "cron_list") {
        reply({ jobs: await loadCron(paths.home) });
        return;
      }
      if (kind === "cron_save") {
        const problem = cronJobsProblem(data["jobs"]);
        if (problem !== null) {
          reply({ ok: false, error: problem });
          return;
        }
        // An `in 2h` typed in the app means two hours from this save:
        // anchor it to the absolute `once …` moment before it is stored,
        // so the file that travels never carries a relative delay another
        // device would anchor again. The reply carries the stored list,
        // so the panel shows the moment it will actually fire.
        const { jobs } = anchorRelative(data["jobs"] as CronJob[], Date.now());
        await saveCron(paths.home, jobs);
        if (ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        reply({ ok: true, jobs });
        return;
      }
      if (kind === "regenerate") {
        // Regenerating is a branch, not a delete: a checkpoint marks the
        // seam, the same question is asked again, and the new answer lands
        // below the old one. Append-only stays intact.
        if (ctx.activeTurn !== null) {
          reply({ error: "a turn is running" });
          return;
        }
        const seq = typeof data["seq"] === "number" ? data["seq"] : 0;
        if (ctx.session === null || seq <= 0) {
          reply({ error: "nothing to regenerate" });
          return;
        }
        const current = ctx.session;
        let text = "";
        let fromSession: string | undefined;
        // The question is asked again whole: its photos and attached files
        // go with it, or the new answer would be to a different question.
        let images: AttachedImage[] = [];
        let attachments: TextAttachment[] = [];
        for (const event of current.store.read(current.identity.chainId, 1, 100_000)) {
          if (event.seq > seq) break;
          if (event.type !== "message") continue;
          const payload = event.data as { text?: unknown; session?: unknown };
          if (typeof payload.text === "string" && payload.text.trim().length > 0) {
            text = payload.text;
            images = imagesOf(event.data);
            attachments = textAttachmentsOf(event.data);
            if (typeof payload.session === "string") fromSession = payload.session;
          }
        }
        if (text.length === 0) {
          reply({ error: "no message before that answer" });
          return;
        }
        const marked = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "checkpoint",
          // A retry of a failed turn is the same re-ask, named honestly.
          data: {
            label: data["label"] === "retry" ? "retry" : "regenerate",
            ...(fromSession !== undefined ? { session: fromSession } : {}),
          },
        });
        ctx.control?.broadcast({ t: "append", event: marked });
        reply({ ok: true });
        void runMessage(text, fromSession, undefined, images, undefined, attachments);
        return;
      }
      if (kind === "edit_branch") {
        // Editing a sent message branches from just before it: the original
        // conversation stays exactly as it was, the branch inherits its past
        // up to that point, and the edited words open the branch.
        if (ctx.activeTurn !== null) {
          reply({ ok: false, error: "a turn is running" });
          return;
        }
        const current = ctx.session;
        const session = typeof data["session"] === "string" ? data["session"] : "";
        const seq = typeof data["seq"] === "number" ? data["seq"] : 0;
        const text = typeof data["text"] === "string" ? data["text"].trim() : "";
        if (current === null || session.length === 0 || seq <= 0 || text.length === 0) {
          reply({ ok: false, error: "an edit needs a conversation, a message and new text" });
          return;
        }
        const original = current.store
          .read(current.identity.chainId, 1, 100_000)
          .find((event) => event.seq === seq && event.type === "message");
        const owner = (original?.data as { session?: unknown } | null)?.session;
        if (original === undefined || (typeof owner === "string" && owner !== session)) {
          reply({ ok: false, error: "that message is not in this conversation" });
          return;
        }
        const branch = startSession(text.slice(0, 60), { session, seq: seq - 1 });
        if (branch === null) {
          reply({ ok: false, error: "could not open the branch" });
          return;
        }
        reply({ ok: true, session: branch });
        void runMessage(text, branch).catch((error: unknown) => log("edit branch: " + String(error)));
        return;
      }
      if (kind === "cancel_turn") {
        if (ctx.activeTurn === null) {
          reply({ ok: false, error: "no turn is running" });
          return;
        }
        // Only abort: the turn clears `activeTurn` itself when it has
        // unwound. Clearing it here would let a second turn start (and
        // write) while the stopped one is still closing.
        ctx.activeTurn.abort();
        reply({ ok: true });
        return;
      }
      if (kind === "skills_list") {
        const all = await skills.list();
        reply({
          skills: all.map((skill) => ({
            name: skill.name,
            description: skill.description,
            files: skill.files.length,
            origin: skill.origin,
          })),
          root: join(paths.home, "skills"),
        });
        return;
      }
      if (kind === "skills_overview" || kind === "skill_read" || kind === "skill_save" || kind === "skill_delete") {
        // The Skills page: every skill with how often it was used, its text,
        // and the owner's own edits. A skill is a file in the home, so a
        // change is published like the rest of the config.
        const name = typeof data["name"] === "string" ? data["name"].trim() : "";
        const publish = (): void => {
          clearPrompts();
          if (ctx.session === null) return;
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        };
        if (kind === "skill_read") {
          reply({ ok: true, name, body: await skills.view(name) });
          return;
        }
        if (kind === "skill_save") {
          const slug = normaliseSkillName(name);
          const body = typeof data["body"] === "string" ? data["body"].trim() : "";
          const description = typeof data["description"] === "string" ? data["description"].replace(/\s+/g, " ").trim() : "";
          if (slug === null || body.length === 0 || description.length === 0) {
            reply({ ok: false, error: "a skill needs a name, one line saying when to use it, and its instructions" });
            return;
          }
          await installSkill(paths.home, { name: slug, description, body });
          publish();
          reply({ ok: true, name: slug });
          return;
        }
        if (kind === "skill_delete") {
          const slug = normaliseSkillName(name);
          if (slug === null) {
            reply({ ok: false, error: "that is not a skill name" });
            return;
          }
          // Remove the copy that actually runs: a project skill lives in
          // the synced workspace, a home skill in the home. Deleting only
          // the home path would leave a project skill listed and running.
          const found = (await skills.list()).find((skill) => skill.name === slug);
          const roots = [join(paths.home, "skills"), join(paths.syncedWorkspace, "skills")];
          if (found !== undefined && roots.some((root) => found.dir.startsWith(root + sep))) {
            await rm(found.dir, { recursive: true, force: true });
          } else {
            await rm(join(paths.home, "skills", slug), { recursive: true, force: true });
          }
          publish();
          reply({ ok: true, name: slug });
          return;
        }
        const events = ctx.session === null ? [] : ctx.session.store.read(ctx.session.identity.chainId, 1, 100_000);
        const usage = skillUsage(events);
        const all = await skills.list();
        reply({
          ok: true,
          skills: all.map((skill) => {
            const use = usage.get(skill.name);
            return {
              name: skill.name,
              description: skill.description,
              files: skill.files.length,
              origin: skill.origin,
              uses: use?.uses ?? 0,
              lastUsed: use?.lastUsed ?? null,
              verdict: skillVerdict(use, Date.now()),
            };
          }),
        });
        return;
      }
      if (kind === "memory_view" || kind === "memory_edit") {
        // The Memory page: what Roan keeps about the owner and what it
        // learned, as the entries the agent itself reads and writes.
        const target = data["target"] === "user" ? "user" : "memory";
        // What Roan learned is folded from the chain, so the page edits the
        // chain: a correction written to the file alone would be undone by
        // the next fold. Forgetting is an event too, and it is synced.
        if (target === "memory" && ctx.session !== null) {
          const current = ctx.session;
          const read = () => foldFacts(current.store.read(current.identity.chainId, 1, 100_000));
          if (kind === "memory_edit") {
            const text = typeof data["text"] === "string" ? data["text"].replace(/\s+/g, " ").trim() : "";
            const index = typeof data["index"] === "number" ? data["index"] : Number.NaN;
            const chosen = read()[index - 1];
            const record = (payload: Record<string, unknown>): void => {
              const event = current.store.append(current.identity.chainId, {
                id: uuid(),
                node: current.identity.nodeId,
                type: "memory",
                data: payload,
              });
              ctx.control?.broadcast({ t: "append", event });
            };
            const action = data["action"];
            if (action === "add" && text.length > 0) record({ text });
            else if (action === "remove" && chosen !== undefined) record({ text: chosen.text, forgotten: true });
            else if (action === "replace" && chosen !== undefined && text.length > 0) {
              record({ text: chosen.text, forgotten: true });
              record({ text });
            } else {
              reply({ ok: false, error: "that memory does not exist, or the text is empty" });
              return;
            }
            await writeMemoryMd(paths.home, foldMemoryMd(current.store.read(current.identity.chainId, 1, 100_000)));
            clearPrompts();
          }
          const facts = read();
          reply({
            ok: true,
            target,
            entries: facts.map((fact, position) => ({ index: position + 1, text: fact.text })),
            budget: await memory.budget(target),
          });
          return;
        }
        if (kind === "memory_edit") {
          const text = typeof data["text"] === "string" ? data["text"] : "";
          const index = typeof data["index"] === "number" ? data["index"] : Number.NaN;
          if (data["action"] === "add") await memory.add(target, text);
          else if (data["action"] === "replace") await memory.replace(target, index, text);
          else if (data["action"] === "remove") await memory.remove(target, index);
          else {
            reply({ ok: false, error: "action must be add, replace or remove" });
            return;
          }
          clearPrompts();
          if (ctx.session !== null) {
            const current = ctx.session;
            void publishEnv({
              store: current.store,
              chain: current.identity.chainId,
              node: current.identity.nodeId,
              home: paths.home,
            }).catch(() => undefined);
          }
        }
        reply({
          ok: true,
          target,
          entries: (await memory.entries(target)).map((entry) => ({ index: entry.index, text: entry.text })),
          budget: await memory.budget(target),
        });
        return;
      }
      if (kind === "tools_list") {
        reply({
          tools: toolsForTurn().map((tool) => ({ name: tool.name, description: tool.description })),
        });
        return;
      }
      if (kind === "control_pairing_create") {
        if (pairingCreate === undefined) {
          reply({ ok: false, error: "pairing is not available on this daemon" });
          return;
        }
        // The code rides this authenticated reply only; it is never
        // logged, chained, or synced. The urls are where a second
        // browser redeems it (QR payload is the first url).
        reply({ ok: true, ...pairingCreate() });
        return;
      }
      if (kind === "control_pairing_cancel") {
        pairingCancel?.();
        reply({ ok: true });
        return;
      }
      if (kind === "invite_create") {
        try {
          const minted = invites.mint();
          ctx.control?.sendState();
          reply({ ok: true, invite: minted.code, inviteId: minted.id, expiresAt: minted.expiresAt });
        } catch (error) {
          reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (kind === "invite_revoke") {
        const id = typeof data["id"] === "string" ? data["id"] : "";
        try {
          invites.revoke(id);
          ctx.control?.sendState();
          reply({ ok: true });
        } catch (error) {
          reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (kind === "node_revoke") {
        const wanted = typeof data["node"] === "string" ? data["node"].trim() : "";
        if (ctx.session === null) {
          reply({ ok: false, error: "this device is not in a chain yet" });
          return;
        }
        const current = ctx.session;
        const revoked = revokeNode(
          current.store,
          current.identity.chainId,
          current.identity.nodeId,
          wanted,
        );
        if (!revoked.ok) {
          reply({ ok: false, error: revoked.message });
          return;
        }
        if (revoked.event !== null) {
          ctx.control?.broadcast({ t: "append", event: revoked.event });
          // Cut its live links now; peers refuse its hello from here on.
          dropPeer(revoked.node);
          try {
            audit.record({
              tool: "device_revoke",
              decision: "allow",
              paths: [],
              reason: `device ${revoked.node} revoked by ${current.identity.nodeId}`,
            });
          } catch { /* the log is a record, not an arbiter */ }
          log("node: revoked " + (revoked.name ?? revoked.node) + " (" + revoked.node + ")");
        }
        ctx.control?.sendState();
        reply({ ok: true, node: revoked.node });
        return;
      }
      if (kind === "plugins_list") {
        reply({ plugins: pluginReports() });
        return;
      }
      if (kind === "webhook_inbound_status" || kind === "webhook_inbound_secret_set" || kind === "webhook_inbound_secret_remove") {
        // The inbound secret lives in synced webhooks.json (rule 9); the reply
        // is a boolean status, never the secret itself.
        if (kind === "webhook_inbound_secret_set") {
          const secret = typeof data["secret"] === "string" ? data["secret"] : "";
          await setInboundSecret(paths.home, secret);
        } else if (kind === "webhook_inbound_secret_remove") {
          await removeInboundSecret(paths.home);
        }
        if (kind !== "webhook_inbound_status" && ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        reply({ ok: true, ...(await inboundWebhookStatus(paths.home)) });
        return;
      }
      if (kind === "hooks_status") {
        reply(await hooksStatus(paths.home, paths.state));
        return;
      }
      if (kind === "hooks_trust") {
        try {
          reply({ ok: true, ...(await trustHooks(paths.home, paths.state)) });
        } catch (error) {
          reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (kind === "hooks_untrust") {
        await untrustHooks(paths.state);
        reply({ ok: true, ...(await hooksStatus(paths.home, paths.state)) });
        return;
      }
      if (kind === "providers_list") {
        const file = await loadProviders(paths);
        const catalog = await loadCatalog();
        reply({
          presets: presetsFromCatalog(catalog),
          source: catalogSource(catalog),
          active: file.active,
          accounts: file.accounts.map((account) => ({
            id: account.id,
            label: account.label,
            baseUrl: account.baseUrl,
            keySet: account.apiKey.length > 0,
            preset: account.preset ?? null,
            streamTerminator: accountStreamTerminator(account),
          })),
        });
        return;
      }
      if (kind === "tools_state") {
        // The per-tool screen: everything the model could reach, what the
        // chain says about it, and which MCP servers are live right now.
        const current = ctx.session;
        const events = current === null ? [] : current.store.read(current.identity.chainId, 1, 100_000);
        const rules = toolRulesFromEvents(events);
        const approvedList = [...approvedToolsFromEvents(events)];
        const names = [...tools.map((tool) => tool.name), ...mcp.tools().map((tool) => tool.name)];
        const configured = mcpServersFromEvents(events);
        const live = new Set(mcp.serverLabels().map((entry) => entry.id));
        const liveTools = new Map(mcp.serverLabels().flatMap((entry) => entry.tools.map((name) => [name, entry.label] as const)));
        reply({
          ok: true,
          tools: [...new Set(names)].map((name) => {
            const rule = rules.get(name) ?? { enabled: true, ask: false };
            return {
              name,
              source: liveTools.get(name) !== undefined ? `mcp: ${String(liveTools.get(name))}` : "built-in",
              enabled: rule.enabled,
              ask: rule.ask,
              approved: approvedList.includes(name),
            };
          }),
          servers: configured.map((server) => ({
            id: server.id,
            label: server.label,
            transport: server.transport,
            ...(server.url !== undefined ? { url: server.url } : {}),
            ...(server.command !== undefined ? { command: server.command } : {}),
            enabled: server.enabled,
            live: live.has(server.id) && server.enabled,
          })),
        });
        return;
      }
      if (kind === "connection_sign_in") {
        // Starts a browser sign-in: find who signs people in for this
        // service, introduce Roan, and hand the app the address to open.
        // The browser comes back to this device on /oauth/callback.
        const current = ctx.session;
        const id = typeof data["id"] === "string" ? data["id"].trim() : "";
        const server =
          current === null
            ? undefined
            : mcpServersFromEvents(current.store.read(current.identity.chainId, 1, 100_000)).find((entry) => entry.id === id);
        if (server === undefined || server.url === undefined) {
          reply({ ok: false, error: "that connection does not exist, or has no address to sign in to" });
          return;
        }
        const redirectUri = `http://127.0.0.1:${String(PORT)}/oauth/callback`;
        const endpoints = await discover(server.url);
        const client = await registerClient(endpoints, redirectUri);
        const pkce = createPkce();
        const state = createState();
        pendingSignIns.set(state, {
          id,
          endpoints,
          client,
          verifier: pkce.verifier,
          redirectUri,
          resource: server.url,
        });
        // An unfinished sign-in is forgotten after ten minutes.
        setTimeout(() => pendingSignIns.delete(state), 600_000).unref();
        reply({
          ok: true,
          url: authorizeUrl(endpoints, {
            clientId: client.clientId,
            redirectUri,
            state,
            challenge: pkce.challenge,
            resource: server.url,
          }),
        });
        return;
      }
      if (kind === "connections_list" || kind === "connection_token_set" || kind === "connection_token_clear") {
        // Connections: the services Roan can reach, whether the owner is
        // signed in to each, and whether this device is connected right
        // now. A token travels with the config and is never sent to the app.
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain to keep connections on yet" });
          return;
        }
        const read = (): ReturnType<typeof mcpServersFromEvents> =>
          mcpServersFromEvents(current.store.read(current.identity.chainId, 1, 100_000));
        if (kind !== "connections_list") {
          const id = typeof data["id"] === "string" ? data["id"].trim() : "";
          if (!isConnectionId(id) || !read().some((server) => server.id === id)) {
            reply({ ok: false, error: "that connection does not exist" });
            return;
          }
          if (kind === "connection_token_set") {
            const token = typeof data["token"] === "string" ? data["token"].trim() : "";
            if (token.length === 0) {
              reply({ ok: false, error: "the token is empty" });
              return;
            }
            await saveConnectionToken(paths.home, id, token);
          } else {
            await removeConnectionToken(paths.home, id);
          }
          // A sign-in travels like the rest of the config: publish it now.
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
          // Dial again now, so the answer already says whether it worked.
          await mcp.sync(read());
        }
        const servers = read();
        const connections = await Promise.all(
          servers.map(async (server) => ({
            id: server.id,
            label: server.label,
            transport: server.transport,
            address: server.url ?? server.command ?? "",
            enabled: server.enabled,
            signedIn: (await loadConnectionToken(paths.home, server.id)) !== null,
            tools: mcp.toolCount(server.id),
            connected: mcp.toolCount(server.id) > 0,
            problem: mcp.failure(server.id),
          })),
        );
        reply({ ok: true, connections });
        return;
      }
      if (kind === "mcp_discover") {
        // MCP servers other agents configured on this device, offered for
        // import. Reading only: nothing is added until the owner taps Add,
        // which goes through mcp_server_save like a hand-typed server.
        // Env/header secrets in those files are never read into the reply.
        const current = ctx.session;
        const configured =
          current === null
            ? []
            : mcpServersFromEvents(current.store.read(current.identity.chainId, 1, 100_000));
        const found = await discoverMcpServers(homedir(), paths.syncedWorkspace);
        reply({
          ok: true,
          servers: found.map((server) => ({
            ...server,
            alreadyConfigured: configured.some(
              (entry) =>
                entry.id === server.id ||
                (server.url !== undefined && entry.url === server.url) ||
                (server.command !== undefined && entry.command === server.command),
            ),
          })),
        });
        return;
      }
      if (kind === "mcp_server_save") {
        // An MCP server is chain config: the event travels, every instance
        // folds the same fleet. The id is the app's address for it.
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain to configure MCP servers on yet" });
          return;
        }
        const id = typeof data["id"] === "string" && data["id"].trim().length > 0 ? data["id"].trim() : null;
        const label = typeof data["label"] === "string" && data["label"].trim().length > 0 ? data["label"].trim() : id;
        const transport = data["transport"] === "stdio" ? "stdio" : "http";
        const url = typeof data["url"] === "string" && data["url"].length > 0 ? data["url"] : undefined;
        const command = typeof data["command"] === "string" && data["command"].length > 0 ? data["command"] : undefined;
        if (id === null || (transport === "http" && url === undefined) || (transport === "stdio" && command === undefined)) {
          reply({ ok: false, error: "an id and an url or command are required" });
          return;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "mcp_server",
          data: {
            id,
            label,
            transport,
            ...(url !== undefined ? { url } : {}),
            ...(command !== undefined ? { command } : {}),
            enabled: data["enabled"] !== false,
          },
        });
        ctx.control?.broadcast({ t: "append", event });
        void mcp.sync(mcpServersFromEvents(current.store.read(current.identity.chainId, 1, 100_000)));
        reply({ ok: true, id });
        return;
      }
      if (kind === "mcp_server_delete") {
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain to configure MCP servers on yet" });
          return;
        }
        const id = typeof data["id"] === "string" && data["id"].trim().length > 0 ? data["id"].trim() : null;
        if (id === null) {
          reply({ ok: false, error: "an id is required" });
          return;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "mcp_server",
          data: { id, removed: true },
        });
        ctx.control?.broadcast({ t: "append", event });
        void mcp.sync(mcpServersFromEvents(current.store.read(current.identity.chainId, 1, 100_000)));
        reply({ ok: true, id });
        return;
      }
      if (kind === "tool_rule") {
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain for tool rules yet" });
          return;
        }
        const tool = typeof data["tool"] === "string" && data["tool"].trim().length > 0 ? data["tool"].trim() : null;
        if (tool === null) {
          reply({ ok: false, error: "a tool name is required" });
          return;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "tool_rule",
          data: {
            tool,
            ...(typeof data["enabled"] === "boolean" ? { enabled: data["enabled"] } : {}),
            ...(typeof data["ask"] === "boolean" ? { ask: data["ask"] } : {}),
          },
        });
        ctx.control?.broadcast({ t: "append", event });
        reply({ ok: true, tool });
        return;
      }
      if (kind === "tool_approve") {
        // The answer to an approval_request: allow learns for next time,
        // deny answers this call only.
        // `approval`, not `req`: `req` on a request frame is the reply
        // correlation id, so an approval id sent under that name overwrote
        // it and the answer never reached the screen that asked.
        const req =
          typeof data["approval"] === "string" && data["approval"].length > 0 ? data["approval"] : null;
        if (req === null) {
          reply({ ok: false, error: "an approval id is required" });
          return;
        }
        const allow = data["allow"] !== false;
        const answered = answerApproval(req, allow);
        if (answered === null) {
          reply({ ok: false, error: "no pending approval for that req" });
          return;
        }
        const tool = answered.tool;
        // A yes to one dangerous call is not a yes to the tool from now on.
        const learned = allow && answered.learn;
        if (ctx.session !== null) {
          const current = ctx.session;
          // Every answer is recorded so the card closes on every device. Only
          // "allow" is learned by the fold; "once" and "deny" answer this call.
          const event = current.store.append(current.identity.chainId, {
            id: uuid(),
            node: current.identity.nodeId,
            type: "tool_approval",
            data: {
              tool,
              req,
              decision: learned ? "allow" : allow ? "once" : "deny",
              // The answer closes the card in the conversation that asked.
              ...(answered.session !== null ? { session: answered.session } : {}),
            },
          });
          ctx.control?.broadcast({ t: "append", event });
        }
        reply({ ok: true, tool, learned, session: answered.session });
        return;
      }
      if (kind === "tool_approval_reset") {
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain for approvals yet" });
          return;
        }
        const tool = typeof data["tool"] === "string" && data["tool"].trim().length > 0 ? data["tool"].trim() : null;
        if (tool === null) {
          reply({ ok: false, error: "a tool name is required" });
          return;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "tool_approval",
          data: { tool, decision: "reset" },
        });
        ctx.control?.broadcast({ t: "append", event });
        reply({ ok: true, tool });
        return;
      }
      if (kind === "provider_save") {
        // A preset, or anything with a URL. Several customs can exist at once;
        // the id is what the rest of the app addresses.
        const label = typeof data["label"] === "string" ? data["label"].trim() : "";
        const baseUrl = typeof data["baseUrl"] === "string" ? data["baseUrl"].trim() : "";
        const apiKey = typeof data["apiKey"] === "string" ? data["apiKey"] : "";
        const preset = typeof data["preset"] === "string" ? data["preset"] : undefined;
        const streamTerminator = data["streamTerminator"];
        if (streamTerminator !== undefined && !isStreamTerminatorMode(streamTerminator)) {
          reply({ error: "streamTerminator must be strict or lenient" });
          return;
        }
        const wanted = typeof data["id"] === "string" ? data["id"] : "";
        if (baseUrl.length === 0 || label.length === 0) {
          reply({ error: "a provider needs a name and a URL" });
          return;
        }
        if (!/^https?:\/\//.test(baseUrl)) {
          reply({ error: "the URL has to start with http:// or https://" });
          return;
        }
        const file = await loadProviders(paths);
        const id = wanted.length > 0 ? wanted : `prov-${String(Date.now())}`;
        const existing = file.accounts.find((account) => account.id === id);
        const account: ProviderAccount = {
          id,
          label,
          baseUrl,
          apiKey: apiKey.length > 0 ? apiKey : (existing?.apiKey ?? ""),
          ...((preset ?? existing?.preset) !== undefined
            ? { preset: preset ?? existing?.preset }
            : {}),
          streamTerminator:
            streamTerminator ??
            (existing !== undefined ? accountStreamTerminator(existing) : "strict"),
        };
        await saveProviders(paths, upsertAccount(file, account));
        // Toggling the provider in use takes effect on the next turn,
        // without making the owner re-pick it: config.json holds the
        // active account's copy, exactly like its base URL and key.
        if (file.active === id) {
          await saveSettings(paths, { streamTerminator: accountStreamTerminator(account) });
          ctx.settings = await loadSettings(paths);
        }
        ctx.control?.sendState();
        reply({
          ok: true,
          id,
          keySet: account.apiKey.length > 0,
          streamTerminator: accountStreamTerminator(account),
        });
        return;
      }
      if (kind === "take_shared") {
        // The Android share sheet parks its text in a one-slot inbox next
        // to the home; one read clears it, so the same text never lands twice.
        const inbox = join(dirname(paths.home), "shared-inbox.txt");
        try {
          const shared = await readFileAsync(inbox, "utf8");
          await rm(inbox, { force: true });
          reply({ ok: true, text: shared.slice(0, 20_000) });
        } catch {
          reply({ ok: true, text: "" });
        }
        return;
      }
      if (kind === "take_deep_link") {
        // The Android activity parks a roan:// link in a one-slot inbox
        // next to the home, like shared text; one read clears it.
        const inbox = join(dirname(paths.home), "deep-link-inbox.txt");
        try {
          const link = await readFileAsync(inbox, "utf8");
          await rm(inbox, { force: true });
          reply({ ok: true, link: link.trim().slice(0, 20_000) });
        } catch {
          reply({ ok: true, link: "" });
        }
        return;
      }
      if (kind === "export") {
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain to export yet" });
          return;
        }
        const what = typeof data["what"] === "string" ? data["what"] : "";
        const exports = join(paths.home, "exports");
        await mkdir(exports, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const allEvents = current.store.read(current.identity.chainId, 1, 100_000);
        if (what === "chain") {
          const path = join(exports, `chain-${stamp}.jsonl`);
          const result = exportChain(current.store, current.identity.chainId, path);
          // The sidecar manifest (sha256, count, head, sessions) is written
          // and the pair verified by reading it back before we call this an
          // export: a backup nobody checked is a hope, not a backup.
          const manifestPath = writeExportManifest(path, current.identity.chainId);
          const verified = verifyBackup(path);
          // The download window, when the owner opened it: a second copy in
          // the Android download map, where a phone can share it.
          const window = join(dirname(paths.home), "downloads");
          let shared: string | null = null;
          if (existsSync(window)) {
            try {
              shared = join(window, `roan-chain-${stamp}.jsonl`);
              await copyFile(path, shared);
              await copyFile(manifestPath, `${shared}.manifest.json`);
            } catch {
              shared = null;
            }
          }
          reply({ ok: true, path, shared, count: result.count, manifestPath, verified: true, sessions: verified.sessions, sha256: verified.manifest?.files[0]?.sha256 ?? null });
          return;
        }
        const known = readSessions(allEvents).all.some((entry) => entry.id === what);
        if (!known) {
          reply({ ok: false, error: "unknown conversation" });
          return;
        }
        const markdown = sessionMarkdown(allEvents, what);
        // The shareable copy: one self-contained file, no scripts, no external requests.
        const html = renderConversationHtml(allEvents, what, { now: Date.now() });
        const attachments = sessionAttachments(allEvents, what);
        const window = join(dirname(paths.home), "downloads");
        let shared: string | null = null;
        if (attachments.length > 0) {
          // A conversation with photos becomes a folder: the story in
          // conversation.md, the photos beside it in attachments/.
          const folder = join(exports, `conversation-${stamp}`);
          await mkdir(join(folder, "attachments"), { recursive: true });
          const path = join(folder, "conversation.md");
          await writeFileAsync(path, markdown, "utf8");
          await writeFileAsync(join(folder, "conversation.html"), html, "utf8");
          for (const file of attachments) {
            await writeFileAsync(join(folder, "attachments", file.file), Buffer.from(file.data, "base64"));
          }
          if (existsSync(window)) {
            try {
              shared = join(window, `roan-conversation-${stamp}`);
              await cp(folder, shared, { recursive: true });
            } catch {
              shared = null;
            }
          }
          reply({ ok: true, path, shared, count: attachments.length });
          return;
        }
        const path = join(exports, `conversation-${stamp}.md`);
        await writeFileAsync(path, markdown, "utf8");
        const htmlPath = join(exports, `conversation-${stamp}.html`);
        await writeFileAsync(htmlPath, html, "utf8");
        if (existsSync(window)) {
          try {
            shared = join(window, `roan-conversation-${stamp}.md`);
            await copyFile(path, shared);
          } catch {
            shared = null;
          }
        }
        reply({ ok: true, path, html: htmlPath, shared, count: 1 });
        return;
      }
      if (kind === "backup_settings" || kind === "backup_status" || kind === "backup_now") {
        // The schedule is a synced setting; the bundles are this device's
        // own copies. Without fields this is a question; with fields the
        // schedule is saved and published like every setting (rule 9).
        if (kind === "backup_now") {
          try {
            const info = backup.backupNow();
            reply({ ok: true, ...info, status: backup.status() });
          } catch (error) {
            reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (kind === "backup_settings" && (data["enabled"] !== undefined || data["schedule"] !== undefined || data["keep"] !== undefined)) {
          try {
            const patch = parseBackupPatch({
              ...(data["enabled"] !== undefined ? { enabled: data["enabled"] } : {}),
              ...(data["schedule"] !== undefined ? { schedule: data["schedule"] } : {}),
              ...(data["keep"] !== undefined ? { keep: data["keep"] } : {}),
            });
            await saveShared({ backup: patch });
          } catch (error) {
            reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
            return;
          }
        }
        reply({ ok: true, ...backup.status() });
        return;
      }
      if (kind === "restore_backup") {
        // Replacing this device's chain with a backup: confirm is required in
        // the frame itself, the current chain is parked aside first, and the
        // daemon restarts into the restored chain like leaving does.
        if (data["confirm"] !== true) {
          reply({ ok: false, error: "restore needs confirm: true; the current chain is parked aside, not deleted" });
          return;
        }
        const rawPath = typeof data["path"] === "string" ? data["path"].trim() : "";
        if (rawPath.length === 0) {
          reply({ ok: false, error: "restore needs the backup file path" });
          return;
        }
        const backupPath = rawPath.startsWith("~/") ? join(homedir(), rawPath.slice(2)) : resolve(rawPath);
        const current = ctx.session;
        let result;
        try {
          result = await restoreChainBackup(
          paths,
          backupPath,
            current === null ? null : { store: current.store, identity: current.identity },
          );
        } catch (error) {
          reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
          return;
        }
        log(
          `chain: restored ${String(result.imported)} events from ${backupPath}; ` +
            `previous chain parked at ${result.parkedBackup ?? result.parkedDatabase ?? "nowhere (there was none)"}; restarting`,
        );
        reply({ ok: true, ...result });
        setTimeout(() => void stopDaemon("restored a chain backup"), 250);
        return;
      }
      if (kind === "import_session") {
        // One exported conversation back in, as a new session in this chain.
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain to import into yet" });
          return;
        }
        let text = typeof data["text"] === "string" ? data["text"] : "";
        if (text.trim().length === 0 && typeof data["path"] === "string" && data["path"].trim().length > 0) {
          const rawPath = data["path"].trim();
          const filePath = rawPath.startsWith("~/") ? join(homedir(), rawPath.slice(2)) : resolve(rawPath);
          text = await readFileAsync(filePath, "utf8");
        }
        if (text.trim().length === 0) {
          reply({ ok: false, error: "import needs a file path or pasted export text" });
          return;
        }
        let parsed;
        try {
          parsed = parseSessionImport(text);
        } catch (error) {
          reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
          return;
        }
        const imported = importSession(current.store, current.identity.chainId, current.identity.nodeId, parsed);
        ctx.control?.sendState();
        reply({ ok: true, ...imported, title: parsed.title });
        return;
      }
      if (kind === "storage_window") {
        // The Termux pattern: symlinks next to the home, pointing at the
        // public storages. The daemon lives in the app, so the base is the
        // app's own files dir — on Android. Elsewhere the probe refuses
        // honestly instead of inventing a window.
        const result = await openStorageWindow({
          base: dirname(paths.home),
          targets: ANDROID_STORAGE_TARGETS,
          canWriteShared: sharedStorageProbe("/storage/emulated/0"),
        });
        reply({ ok: result.refused === null, ...result });
        return;
      }
      if (kind === "provider_remove") {
        const id = typeof data["id"] === "string" ? data["id"] : "";
        const file = await loadProviders(paths);
        await saveProviders(paths, {
          accounts: file.accounts.filter((account) => account.id !== id),
          active: file.active === id ? null : file.active,
        });
        reply({ ok: true });
        return;
      }
      if (kind === "provider_pick") {
        const id = typeof data["id"] === "string" ? data["id"] : "";
        const model = typeof data["model"] === "string" ? data["model"] : "";
        const file = await loadProviders(paths);
        const account = file.accounts.find((item) => item.id === id);
        if (account === undefined) {
          reply({ error: "unknown provider" });
          return;
        }
        await saveProviders(paths, { accounts: file.accounts, active: id });
        await saveSettings(paths, {
          provider: account.id,
          baseUrl: account.baseUrl,
          streamTerminator: accountStreamTerminator(account),
          ...(account.apiKey.length > 0 ? { apiKey: account.apiKey } : {}),
          ...(model.length > 0 ? { model } : {}),
          // The picker remembers the pick on every device (rule 9).
          ...(model.length > 0
            ? { recentModels: withRecent(ctx.settings.recentModels, { provider: account.id, model }) }
            : {}),
        });
        ctx.settings = await loadSettings(paths);
        if (ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        // The model pill on every connected screen follows the state, so a
        // pick must be announced, not only stored.
        ctx.control?.sendState();
        reply({ ok: true, provider: account.id, model: ctx.settings.model });
        return;
      }
      if (kind === "models_list") {
        const id = typeof data["id"] === "string" ? data["id"] : "";
        const file = await loadProviders(paths);
        const account = file.accounts.find((item) => item.id === id);
        if (account === undefined) {
          reply({ error: "unknown provider" });
          return;
        }
        const live = await fetchModels(account);
        reply({ models: live.models, ...(live.error !== undefined ? { error: live.error } : {}) });
        return;
      }
      if (kind === "models_search") {
        // models.dev is the registry; the bundled snapshot only covers an
        // offline machine.
        const catalog = await loadCatalog();
        const query = (typeof data["query"] === "string" ? data["query"] : "").toLowerCase();
        const out: { provider: string; providerName: string; model: string; modelName: string; context?: number }[] = [];
        for (const provider of Object.values(catalog.providers)) {
          for (const model of Object.values(provider.models)) {
            const hay = `${provider.name} ${model.id} ${model.name}`.toLowerCase();
            if (query.length > 0 && !hay.includes(query)) continue;
            out.push({
              provider: provider.id,
              providerName: provider.name,
              model: model.id,
              modelName: model.name,
              ...(model.context !== undefined ? { context: model.context } : {}),
            });
            if (out.length >= 200) break;
          }
          if (out.length >= 200) break;
        }
        reply({ models: out, total: Object.keys(catalog.providers).length, source: catalogSource(catalog) });
        return;
      }
      if (kind === "settings_save") {
        // The key, the base URL and the model, from the app. This is how a
        // device that created its own chain becomes able to answer at all,
        // and how a key reaches the other machines: the saved file is part of
        // the env, so publishing it puts it in the chain.
        const patch: Record<string, string> = {};
        for (const field of ["apiKey", "baseUrl", "model", "provider"] as const) {
          if (typeof data[field] === "string") patch[field] = data[field] as string;
        }
        if (Object.keys(patch).length === 0) {
          reply({ error: "nothing to save" });
          return;
        }
        // Pointing the config at a different provider by hand leaves the
        // saved accounts behind, so their terminator opt-in goes with
        // them: the new endpoint starts strict until its account says
        // otherwise.
        const endpointChanged =
          (patch["provider"] !== undefined && patch["provider"] !== ctx.settings.provider) ||
          (patch["baseUrl"] !== undefined && patch["baseUrl"] !== ctx.settings.baseUrl);
        await saveSettings(paths, {
          ...patch,
          ...(endpointChanged ? { streamTerminator: "strict" as const } : {}),
        });
        ctx.settings = await loadSettings(paths);
        // Turning the setting on or off takes effect for the next tool call.
        setFullDiskAccess(ctx.settings.access.fullDisk);
        if (ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        // Never echo the value: a key in a reply is a key in a log.
        reply({ ok: true, model: ctx.settings.model, provider: ctx.settings.provider, keySet: ctx.settings.apiKey.length > 0 });
        return;
      }
      if (kind === "todo_set") {
        // The owner ticking a box on the task card is the same change the
        // agent makes through the todo tool: one chain event either way.
        const current = ctx.session;
        const wanted =
          typeof data["session"] === "string" && data["session"].length > 0
            ? data["session"]
            : resolveSession();
        const op = typeof data["op"] === "string" ? data["op"] : "";
        if (current === null || wanted === null) {
          reply({ ok: false, error: "the task list needs a conversation" });
          return;
        }
        if (op !== "doing" && op !== "done" && op !== "reopen" && op !== "remove" && op !== "clear") {
          reply({ ok: false, error: "unknown task-list change" });
          return;
        }
        const payload: Record<string, unknown> = { session: wanted, op };
        if (op !== "clear") {
          const id = data["id"];
          if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
            reply({ ok: false, error: "that change needs a task id" });
            return;
          }
          payload["id"] = id;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "todo",
          data: payload,
        });
        ctx.control?.broadcast({ t: "append", event });
        reply({ ok: true });
        return;
      }
      if (kind === "session_model_set") {
        // A model for one conversation, not for the machine: the choice is a
        // chain event, so every device shows and answers with the same one.
        const current = ctx.session;
        const wanted =
          typeof data["session"] === "string" && data["session"].length > 0
            ? data["session"]
            : resolveSession();
        const model = typeof data["model"] === "string" ? data["model"].trim() : "";
        if (current === null || wanted === null || model.length === 0) {
          reply({ ok: false, error: "a conversation model needs a conversation and a model" });
          return;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "session_model",
          data: { session: wanted, model },
        });
        ctx.control?.broadcast({ t: "append", event });
        // A conversation pick is still a pick: the picker on every device
        // lists it under Recent (synced setting, rule 9).
        await saveShared({
          recentModels: withRecent(ctx.settings.recentModels, {
            provider: ctx.settings.provider,
            model,
          }),
        });
        reply({ ok: true, session: wanted, model });
        return;
      }
      if (kind === "model_prefs") {
        // The picker's memory: starred models and recent picks, synced
        // like every setting. Without a model it is a question; with
        // { provider, model, favorite } it stars or unstars one model.
        const provider = typeof data["provider"] === "string" ? data["provider"].trim() : "";
        const model = typeof data["model"] === "string" ? data["model"].trim() : "";
        if (provider.length > 0 && model.length > 0 && typeof data["favorite"] === "boolean") {
          await saveShared({
            favoriteModels: withFavorite(
              ctx.settings.favoriteModels,
              { provider, model },
              data["favorite"],
            ),
          });
        }
        reply({
          ok: true,
          favorites: ctx.settings.favoriteModels,
          recents: ctx.settings.recentModels,
        });
        return;
      }
      if (kind === "model_set") {
        const provider = typeof data["provider"] === "string" ? data["provider"] : "";
        const model = typeof data["model"] === "string" ? data["model"] : "";
        const entry = (await loadCatalog()).providers[provider];
        if (entry === undefined || model.length === 0) {
          reply({ error: "unknown provider" });
          return;
        }
        const saved = await saveSettings(paths, {
          model,
          baseUrl: entry.api,
          streamTerminator: "strict",
          recentModels: withRecent(ctx.settings.recentModels, { provider, model }),
        });
        // Picking a model in the app has to take effect in this process; the
        // settings were read once at boot.
        ctx.settings = await loadSettings(paths);
        if (ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        reply({ ok: true, model: saved.model, baseUrl: saved.baseUrl });
        return;
      }
      if (kind === "side_question") {
        // A question beside the conversation: its own session id (never in
        // the drawer), a marker naming the parent message it quotes, and a
        // normal turn. The parent's transcript and next prompt stay clean.
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain" });
          return;
        }
        if (ctx.activeTurn !== null || sideStarting) {
          reply({ ok: false, error: "Roan is working: ask aside when this turn is done" });
          return;
        }
        const question = typeof data["text"] === "string" ? data["text"].trim() : "";
        if (question.length === 0) {
          reply({ ok: false, error: "a side question needs text" });
          return;
        }
        const wantedParent =
          typeof data["session"] === "string" && data["session"].length > 0 ? data["session"] : resolveSession();
        const parent = wantedParent ?? null;
        if (parent === null || isSideSession(parent)) {
          reply({ ok: false, error: "a side question needs a normal conversation to sit beside" });
          return;
        }
        const events = current.store.read(current.identity.chainId, 1, 100_000);
        let index = 1;
        for (const event of events) {
          if (event.type !== "session") continue;
          const id = (event.data as { id?: unknown } | null)?.id;
          if (typeof id !== "string" || !id.startsWith(`side:${parent}:`)) continue;
          const parsed = Number.parseInt(id.slice(`side:${parent}:`.length), 10);
          if (Number.isInteger(parsed)) index = Math.max(index, parsed + 1);
        }
        const sideId = sideSession(parent, index);
        const quoted = [...events].reverse().find(
          (event) => event.type === "message" && (event.data as { session?: unknown } | null)?.session === parent,
        );
        const started = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "session",
          data: { id: sideId, title: "Side question", sideOf: parent },
        });
        ctx.control?.broadcast({ t: "append", event: started });
        reply({ ok: true, session: sideId });
        sideStarting = true;
        void runMessage(question, sideId, undefined, undefined, {
          session: parent,
          seq: quoted?.seq ?? 0,
        })
          .catch((error: unknown) => log("side question: " + String(error)))
          .finally(() => {
            sideStarting = false;
          });
        return;
      }
      if (kind === "device_grant") {
        // The owner allows one other device to ask this node for allowlisted,
        // read-only commands. The grant is a chain event, so it holds on every
        // device and can be revoked the same way.
        const current = ctx.session;
        const node = typeof data["node"] === "string" ? data["node"].trim() : "";
        if (current === null || node.length === 0) {
          reply({ ok: false, error: "a device grant needs a chain and a node" });
          return;
        }
        const enabled = data["enabled"] !== false;
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "device_grant",
          data: { node, enabled },
        });
        ctx.control?.broadcast({ t: "append", event });
        reply({ ok: true, node, enabled });
        return;
      }
      if (kind === "user_answer") {
        const id = typeof data["id"] === "string" ? data["id"] : "";
        const answer = typeof data["answer"] === "string" ? data["answer"].trim() : "";
        if (!answerOwner(id, answer)) {
          reply({ ok: false, error: "that question is no longer waiting" });
          return;
        }
        reply({ ok: true });
        return;
      }
      if (kind === "queue_remove") {
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain" });
          return;
        }
        const wanted = typeof data["session"] === "string" && data["session"].length > 0 ? data["session"] : resolveSession();
        const index = typeof data["index"] === "number" ? data["index"] : Number.NaN;
        if (wanted === null) {
          reply({ ok: false, error: "no conversation" });
          return;
        }
        const removed = queueFor(wanted).removeAt(index);
        broadcastQueue(wanted);
        reply({ ok: removed !== undefined, removed: removed ?? null });
        return;
      }
      if (kind === "sync_test") {
        // A probe on the chain plus a reconnect of every link: each peer's
        // next hello is its own statement of how far it is.
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain to test" });
          return;
        }
        const probeId = uuid();
        const at = Date.now();
        const probe = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "probe",
          data: { id: probeId, at, by: current.identity.nodeId },
        });
        ctx.control?.broadcast({ t: "append", event: probe });
        const reconnected = reconnectPeers();
        ctx.control?.sendState();
        // A hello on the first reconnect reports where the peer was *before*
        // it applied the probe. One more reconnect after the backlog lands
        // makes each peer's own statement include it, so a device that is
        // fine says "confirmed" instead of "one behind".
        setTimeout(() => {
          reconnectPeers();
          ctx.control?.sendState();
        }, 1_500);
        reply({ ok: true, probe: { id: probeId, seq: probe.seq, at }, reconnected });
        return;
      }
      if (kind === "tailnet_status") {
        // The Tailscale setup screen: what this device's tailnet looks
        // like right now. Detection names every failure (not installed,
        // signed out, service down, unreadable answer) instead of
        // erroring, so the reply is ok even when Tailscale is absent;
        // the state in the report is what the screen renders. Online
        // peers are also probed on the peer port, so the checklist can
        // tell "phone is on the tailnet" from "phone's Roan answered".
        // Read-only: nothing here changes Tailscale or the chain, and
        // it works before a chain exists (setup comes first).
        try {
          const { detectTailnet, withRoanReachability } = await import("./tailnet.js");
          const report = await detectTailnet();
          const tailnet = await withRoanReachability(report, PORT, probe);
          reply({ ok: true, tailnet });
        } catch (error) {
          reply({ ok: false, error: error instanceof Error ? error.message : "tailnet check failed" });
        }
        return;
      }
      if (kind === "doctor" || kind === "health") {
        // The doctor behind the About screen: what this daemon is, where its
        // data is, how far the chain is and what it is running on. Health is
        // built field by field, so no key or token can ever ride along.
        const { describeHealth } = await import("./health.js");
        const { collectDiagnostics, formatDiagnostics } = await import("./diagnostics.js");
        const startedAt = Date.now() - Math.round(process.uptime() * 1000);
        const health = describeHealth({
          version: VERSION,
          head: ctx.session === null ? 0 : ctx.session.store.head(ctx.session.identity.chainId),
          peers: peerList(),
          dataPath: paths.home,
          chain: ctx.session?.identity.chainId ?? null,
          node: ctx.session?.identity.nodeId ?? null,
          startedAt,
        });
        const diagnostics = collectDiagnostics({
          appVersion: VERSION,
          ...(ctx.session === null
            ? {}
            : {
                chainId: ctx.session.identity.chainId,
                headSeq: ctx.session.store.head(ctx.session.identity.chainId),
              }),
          providerId: ctx.settings.provider,
          model: ctx.settings.model,
          workspace: paths.workspace,
          peers: peerList().length,
        });
        // The chain checks itself on demand: integrity (gaps, duplicate
        // ids, head mismatch) and the one-glance summary ride the same
        // reply, so the About screen shows them without a second frame.
        let chainCheck: { ok: boolean; count: number; head: number; problems: string[] } | null = null;
        let summaryLines: string[] = [];
        if (ctx.session !== null) {
          const current = ctx.session;
          const report = verifyStore(current.store, current.identity.chainId);
          const sqliteProblems = current.store.integrity();
          chainCheck = {
            ok: report.ok && sqliteProblems.length === 0,
            count: report.count,
            head: report.head,
            problems: [
              ...report.problems.map((problem) => `${problem.code} at seq ${String(problem.seq)}`),
              ...sqliteProblems.map((problem) => `sqlite: ${problem}`),
            ],
          };
          summaryLines = formatSummary(
            summarize(current.store.read(current.identity.chainId, 1, 100_000)),
          );
        }
        const { crashDoctorLine } = await import("./crash-report.js");
        const crashLines = [crashDoctorLine(paths.workspace)];
        const backupStatus = backup.status();
        const backupLines = [
          `backup: ${backupStatus.enabled ? `scheduled (${backupStatus.schedule}, keep ${String(backupStatus.keep)})` : "scheduled backups off"}` +
            `, ${String(backupStatus.count)} bundle(s) on this device` +
            (backupStatus.latest === null
              ? ", none yet"
              : `, latest ${backupStatus.latest.createdAt} (${String(backupStatus.latest.count)} events)`),
        ];
        const checkLines =
          chainCheck === null
            ? ["chainCheck: no chain on this device yet"]
            : [
                `chainCheck: ${chainCheck.ok ? "ok" : "PROBLEMS"} (${String(chainCheck.count)} events, head ${String(chainCheck.head)})`,
                ...chainCheck.problems.map((problem) => `chainProblem: ${problem}`),
                ...summaryLines.map((line) => `chainSummary: ${line}`),
              ];
        reply({
          ok: true,
          health,
          diagnostics,
          chainCheck,
          backup: backupStatus,
          text: [formatDiagnostics(diagnostics), ...checkLines, ...backupLines, ...crashLines].join("\n"),
        });
        return;
      }
      if (kind === "git_status" || kind === "git_commit") {
        // The Git page of the app: the workspace repository, read here and
        // committed only when the owner says so. `execFile` (never a shell)
        // keeps a commit message from becoming a command.
        const { execFile } = await import("node:child_process");
        const { promisify } = await import("node:util");
        const run = promisify(execFile);
        const repo = paths.workspace;
        if (kind === "git_status") {
          try {
            const { gitStatus, gitWorkspaceDiff } = await import("../tools/git.js");
            const status = await gitStatus(repo);
            // The diff is the review surface of the Git page; if it fails,
            // the file list still answers and the page says why no diff.
            let diff = "";
            let diffError: string | undefined;
            try {
              diff = await gitWorkspaceDiff(repo);
            } catch (error) {
              diffError = error instanceof Error ? error.message : String(error);
            }
            reply({
              ok: true,
              branch: status.branch,
              entries: status.entries,
              workspace: repo,
              diff,
              ...(diffError === undefined ? {} : { diffError }),
            });
          } catch (error) {
            reply({ ok: false, error: error instanceof Error ? error.message : String(error), workspace: repo });
          }
          return;
        }
        const message = typeof data["message"] === "string" ? data["message"].trim() : "";
        if (message.length === 0) {
          reply({ ok: false, error: "a commit needs a message" });
          return;
        }
        try {
          await run("git", ["add", "-A"], { cwd: repo });
          const committed = await run("git", ["commit", "-m", message], { cwd: repo });
          reply({ ok: true, output: committed.stdout.trim() });
        } catch (error) {
          const failure = error as { stdout?: string; stderr?: string; message?: string };
          reply({
            ok: false,
            error: [failure.stdout, failure.stderr, failure.message].filter(Boolean).join("\n").trim() || "git commit failed",
          });
        }
        return;
      }
      if (kind === "checkpoints_list") {
        const list: { seq: number; label: string; ts: number; session?: string }[] = [];
        if (ctx.session !== null) {
          for (const event of ctx.session.store.read(ctx.session.identity.chainId, 1, 100_000)) {
            if (event.type !== "checkpoint") continue;
            const payload = event.data as { label?: unknown; session?: unknown };
            list.push({
              seq: event.seq,
              label: typeof payload.label === "string" ? payload.label : "checkpoint",
              ts: event.ts,
              ...(typeof payload.session === "string" ? { session: payload.session } : {}),
            });
          }
        }
        reply({ checkpoints: list.reverse() });
        return;
      }
      if (kind === "import_discover" || kind === "import_plan" || kind === "import_apply") {
        const current = ctx.session;
        if (current === null) {
          reply({ ok: false, error: "no chain" });
          return;
        }
        const candidates = Array.isArray(data["candidates"])
          ? (data["candidates"] as unknown[]).filter((entry): entry is string => typeof entry === "string")
          : [];
        const found = await discoverInstructionFiles(candidates);
        if (kind === "import_discover") {
          reply({ ok: true, files: found });
          return;
        }
        const entries = await toSnapshotEntries(found);
        const existing = await collectEnvEntries({ home: paths.home });
        const plan = planImport(existing.map((entry: { path: string }) => entry.path), entries);
        if (kind === "import_plan") {
          reply({ ok: true, plan });
          return;
        }
        // Applying needs an explicit confirmation from the owner's screen,
        // and it writes into the home only the plan's non-conflicting adds.
        if (data["confirm"] !== true) {
          reply({ ok: false, error: "import needs confirm: true", plan });
          return;
        }
        const written = await writeImportedEntries(paths.home, plan, true);
        // The chain carries the env; publishing now makes the import visible
        // on every other device without waiting for the next env loop.
        if (written.length > 0) {
          await publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch((error: unknown) => log("import: env publish failed: " + String(error)));
        }
        reply({
          ok: true,
          written,
          conflicts: plan.conflicts.map((conflict) => ({ path: conflict.path, reason: conflict.reason })),
        });
        return;
      }
      if (kind === "steer") {
        if (ctx.activeSteer === null) {
          reply({ ok: false, error: "no turn is running" });
          return;
        }
        const text = typeof data["text"] === "string" ? data["text"] : "";
        reply({ ok: true, ...ctx.activeSteer.push(text) });
        return;
      }
      if (kind === "session_archive" || kind === "session_delete" || kind === "session_pin") {
        const current = ctx.session;
        const wanted = typeof data["id"] === "string" ? data["id"] : "";
        if (current === null || wanted.length === 0) {
          reply({ ok: false, error: "no chain or session id" });
          return;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "session",
          data:
            kind === "session_delete"
              ? { id: wanted, deleted: true }
              : kind === "session_pin"
                ? { id: wanted, pinned: data["pinned"] !== false }
                : { id: wanted, archived: data["archived"] !== false },
        });
        ctx.control?.broadcast({ t: "append", event });
        ctx.control?.sendState();
        reply({ ok: true });
        return;
      }
      if (kind === "computer_state" || kind === "computer_allow" || kind === "computer_stop") {
        // The owner's switch for computer use, per conversation and for a
        // limited time. The grant lives in this daemon and nowhere else.
        const wanted = typeof data["session"] === "string" && data["session"].length > 0 ? data["session"] : resolveSession();
        if (wanted === null) {
          reply({ ok: false, error: "no conversation to allow computer use for" });
          return;
        }
        if (kind === "computer_allow") {
          const minutes = typeof data["minutes"] === "number" && data["minutes"] > 0 ? Math.min(data["minutes"], 60) : 10;
          computerGrants.grantSession(wanted, { ttlMs: minutes * 60_000 });
          log(`computer: allowed for ${wanted.slice(0, 8)} for ${String(minutes)} minutes`);
        }
        if (kind === "computer_stop") {
          computerGrants.revokeSession(wanted);
          log(`computer: stopped for ${wanted.slice(0, 8)}`);
        }
        const availability = computerDriver.available();
        const check = computerGrants.check(wanted);
        reply({
          ok: true,
          session: wanted,
          available: availability.available,
          reason: availability.available ? null : availability.reason,
          driver: computerDriver.name,
          allowed: check.granted,
          expiresAt: check.granted ? check.grant.expiresAtMs : null,
        });
        return;
      }
      if (kind === "minis_list" || kind === "mini_stop") {
        // The Mini Roans of this device, for the screen that shows them work.
        if (kind === "mini_stop") {
          const id = typeof data["id"] === "number" ? data["id"] : Number.NaN;
          if (!Number.isInteger(id)) {
            reply({ ok: false, error: "mini_stop needs the number of a Mini Roan" });
            return;
          }
          minis.stop(id);
        }
        reply({ ok: true, minis: minis.list() });
        return;
      }
      if (kind === "jobs_list" || kind === "job_stop") {
        // The background jobs of this device, for the screen that shows them.
        if (kind === "job_stop") {
          const id = typeof data["id"] === "number" ? data["id"] : Number.NaN;
          if (!Number.isInteger(id)) {
            reply({ ok: false, error: "job_stop needs the number of a job" });
            return;
          }
          processes.stop(id);
        }
        reply({
          ok: true,
          jobs: processes.list().map((job) => ({
            id: job.id,
            command: job.command,
            status: job.status,
            exitCode: job.exitCode,
            output: job.output.slice(-4000),
          })),
        });
        return;
      }
      if (kind === "auxiliary") {
        // A model of its own for one job (vision, background). Without a
        // slot it is a question; an empty model hands the job back to the
        // main model.
        if (data["slot"] === undefined) {
          reply({ ok: true, auxiliary: ctx.settings.auxiliary });
          return;
        }
        if (!isAuxSlot(data["slot"]) || typeof data["model"] !== "string") {
          reply({ ok: false, error: "auxiliary needs a slot (vision, background or mini) and a model" });
          return;
        }
        const provider = typeof data["provider"] === "string" ? data["provider"] : "";
        ctx.settings = await saveSettings(paths, {
          auxiliary: withAuxModel(ctx.settings.auxiliary, data["slot"], data["model"], provider),
        });
        if (ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        reply({ ok: true, auxiliary: ctx.settings.auxiliary });
        return;
      }
      if (kind === "role_models") {
        // A model pin per turn role (planner, executor, side) on the provider
        // in use. Without a role it is a question; an empty model clears the
        // pin and the role inherits again.
        if (data["role"] === undefined) {
          reply({ ok: true, roleModels: ctx.settings.roleModels });
          return;
        }
        if (!isRole(data["role"]) || typeof data["model"] !== "string") {
          reply({ ok: false, error: "role_models needs a role (planner, executor or side) and a model" });
          return;
        }
        ctx.settings = await saveSettings(paths, {
          roleModels: withRoleModel(ctx.settings.roleModels, data["role"], data["model"]),
        });
        if (ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        reply({ ok: true, roleModels: ctx.settings.roleModels });
        return;
      }
      if (kind === "fallback_model") {
        // The provider+model a turn retries on when the first one fails.
        // Without a value it is a question; an empty model turns it off.
        // An empty provider means the provider in use.
        if (data["model"] === undefined) {
          reply({ ok: true, model: ctx.settings.fallbackModel, provider: ctx.settings.fallbackProvider });
          return;
        }
        if (typeof data["model"] !== "string") {
          reply({ ok: false, error: "model must be a model id, or empty to turn the fallback off" });
          return;
        }
        const provider = typeof data["provider"] === "string" ? data["provider"] : ctx.settings.fallbackProvider;
        ctx.settings = await saveSettings(paths, {
          fallbackModel: data["model"],
          fallbackProvider: data["model"].trim().length === 0 ? "" : provider,
        });
        if (ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        reply({ ok: true, model: ctx.settings.fallbackModel, provider: ctx.settings.fallbackProvider });
        return;
      }
      if (kind === "access") {
        // Who may reach the UI and the control socket of a device. Without a
        // value it is a question; with one it is saved, synced to every
        // device, and applies to the next connection (the gate reads the
        // setting each time).
        if (data["deviceOnly"] === undefined) {
          reply({ ok: true, deviceOnly: ctx.settings.deviceOnly });
          return;
        }
        if (typeof data["deviceOnly"] !== "boolean") {
          reply({ ok: false, error: "deviceOnly must be true or false" });
          return;
        }
        await saveShared({ deviceOnly: data["deviceOnly"] });
        log(`access: ${ctx.settings.deviceOnly ? "each device only" : "each device and the tailnet"}`);
        reply({ ok: true, deviceOnly: ctx.settings.deviceOnly });
        return;
      }
      if (kind === "setup_guide") {
        // The first-run checklist's dismissal. Synced like every setting,
        // so closing it on one device closes it everywhere; without a
        // value it is a question.
        if (data["dismissed"] === undefined) {
          reply({ ok: true, dismissed: ctx.settings.setupGuideDismissed });
          return;
        }
        if (typeof data["dismissed"] !== "boolean") {
          reply({ ok: false, error: "dismissed must be true or false" });
          return;
        }
        await saveShared({ setupGuideDismissed: data["dismissed"] });
        ctx.control?.sendState();
        reply({ ok: true, dismissed: ctx.settings.setupGuideDismissed });
        return;
      }
      if (kind === "platform_settings") {
        // The desktop switches: notifications and start-at-login. Synced
        // like every setting; each device applies them to itself. Without a
        // value it is a question; with one it is saved and published.
        // `notificationPrefs` refines the master switch per kind, plus the
        // quiet-hours window; fields merge one at a time.
        const patch: {
          notifications?: boolean;
          autostart?: boolean;
          notificationPrefs?: typeof ctx.settings.notificationPrefs;
        } = {};
        for (const key of ["notifications", "autostart"] as const) {
          if (data[key] === undefined) continue;
          if (typeof data[key] !== "boolean") {
            reply({ ok: false, error: `${key} must be true or false` });
            return;
          }
          patch[key] = data[key];
        }
        if (data["notificationPrefs"] !== undefined) {
          const raw = data["notificationPrefs"];
          if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
            reply({ ok: false, error: "notificationPrefs must be an object" });
            return;
          }
          const merged: Record<string, unknown> = { ...ctx.settings.notificationPrefs };
          for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
            if (!(key in merged)) {
              reply({ ok: false, error: `unknown notification preference: ${key}` });
              return;
            }
            if (key === "quietStart" || key === "quietEnd") {
              if (value !== null && !isQuietTime(value)) {
                reply({ ok: false, error: `${key} must be HH:MM or null` });
                return;
              }
            } else if (typeof value !== "boolean") {
              reply({ ok: false, error: `${key} must be true or false` });
              return;
            }
            merged[key] = value;
          }
          patch.notificationPrefs = parseNotificationPrefs(merged);
        }
        if (Object.keys(patch).length > 0) {
          await saveShared(patch);
          // This desktop applies the switch to itself at once; the others
          // apply it when the setting lands from the chain, and at boot.
          if (patch.autostart !== undefined) await applyAutostartSetting(ctx.settings, log);
        }
        reply({
          ok: true,
          notifications: ctx.settings.notifications,
          autostart: ctx.settings.autostart,
          notificationPrefs: ctx.settings.notificationPrefs,
        });
        return;
      }
      if (kind === "command_save" || kind === "command_remove") {
        // The owner's own slash commands are chain events, so a command
        // saved on one device works on all of them.
        const current = ctx.session;
        const raw = typeof data["name"] === "string" ? data["name"].trim().replace(/^\//, "") : "";
        const name = parseCommandLine(`/${raw}`)?.name === raw ? raw : null;
        const prompt = typeof data["prompt"] === "string" ? data["prompt"].trim() : "";
        if (current === null || name === null) {
          reply({ ok: false, error: "no chain, or not a usable command name" });
          return;
        }
        if (kind === "command_save" && prompt.length === 0) {
          reply({ ok: false, error: "a command needs a prompt" });
          return;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "command",
          data: kind === "command_save" ? { name, prompt } : { name, removed: true },
        });
        ctx.control?.broadcast({ t: "append", event });
        reply({ ok: true, name });
        return;
      }
      if (kind === "goal") {
        const current = ctx.session;
        const text = typeof data["text"] === "string" ? data["text"].trim() : "";
        if (current === null || text.length === 0) {
          reply({ ok: false, error: "no chain or empty goal text" });
          return;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "goal",
          data: { id: uuid(), text, status: "open", createdAt: Date.now() },
        });
        ctx.control?.broadcast({ t: "append", event });
        reply({ ok: true });
        return;
      }
      if (kind === "goal_update") {
        const current = ctx.session;
        const goal = typeof data["id"] === "string" ? data["id"] : "";
        const status = data["status"] === "done" || data["status"] === "cancelled" || data["status"] === "open" ? data["status"] : null;
        if (current === null || goal.length === 0 || status === null) {
          reply({ ok: false, error: "goal_update needs an id and a valid status" });
          return;
        }
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "goal_update",
          data: { goal, status, ...(typeof data["note"] === "string" ? { note: data["note"] } : {}) },
        });
        ctx.control?.broadcast({ t: "append", event });
        reply({ ok: true });
        return;
      }
      if (kind === "theme_set" || kind === "appearance_set") {
        // How the app looks is a setting like the model: it travels with the
        // env, so changing it on the phone changes it on the PC too. Theme,
        // text size and accent are one screen, so they are one request;
        // `theme_set` stays as the older name for the same handler. Without
        // values it is a question; with any subset it saves and publishes.
        const patch: {
          theme?: typeof ctx.settings.theme;
          fontSize?: typeof ctx.settings.fontSize;
          accent?: typeof ctx.settings.accent;
        } = {};
        if (data["theme"] !== undefined) {
          if (!isThemeSetting(data["theme"])) {
            reply({ ok: false, error: "theme must be a Catppuccin flavour (latte, frappe, macchiato or mocha)" });
            return;
          }
          patch.theme = data["theme"];
        }
        if (data["fontSize"] !== undefined) {
          if (!isFontSizeSetting(data["fontSize"])) {
            reply({ ok: false, error: "fontSize must be small, normal, large or xlarge" });
            return;
          }
          patch.fontSize = data["fontSize"];
        }
        if (data["accent"] !== undefined) {
          if (!isAccentSetting(data["accent"])) {
            reply({ ok: false, error: "accent must be a Catppuccin accent (rosewater, flamingo, pink, mauve, red, maroon, peach, yellow, green, teal, sky, sapphire, blue or lavender)" });
            return;
          }
          patch.accent = data["accent"];
        }
        if (Object.keys(patch).length > 0) {
          // saveShared, not a bare save: the choice must reach the chain
          // now, not whenever the env loop next notices the file.
          await saveShared(patch);
          ctx.control?.sendState();
        }
        reply({
          ok: true,
          theme: ctx.settings.theme,
          fontSize: ctx.settings.fontSize,
          accent: ctx.settings.accent,
        });
        return;
      }
      if (kind === "keybindings") {
        // Synced keybinding overrides. No action: a question. With one:
        // set that action's chord ("" unbinds, null resets it to the
        // shipped key). A chord another action already holds is refused
        // by name, never silently stolen. reset:true clears all.
        if (data["action"] === undefined && data["reset"] !== true) {
          reply({ ok: true, keybindings: ctx.settings.keybindings });
          return;
        }
        let next = { ...ctx.settings.keybindings };
        if (data["reset"] === true) {
          next = {};
        } else {
          if (!isKeyAction(data["action"])) {
            reply({ ok: false, error: "keybindings needs a known action" });
            return;
          }
          const action = data["action"];
          if (data["chord"] === null) {
            delete next[action];
          } else if (data["chord"] === "") {
            next[action] = "";
          } else {
            const chord = canonicalChord(data["chord"]);
            if (chord === null) {
              reply({
                ok: false,
                error: "that chord cannot be a binding: it needs Ctrl/Cmd (or be ? for shortcuts), and Escape stays reserved",
              });
              return;
            }
            next[action] = chord;
          }
        }
        const parsed = parseKeybindings(next);
        const conflict = keybindingConflict(resolveKeybindings(parsed));
        if (conflict !== null) {
          reply({
            ok: false,
            error: `${conflict.chord} already does "${KEY_ACTION_LABEL[conflict.actions[0]]}"; unbind or move that first`,
          });
          return;
        }
        ctx.settings = await saveSettings(paths, { keybindings: parsed });
        if (ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        ctx.control?.sendState();
        reply({ ok: true, keybindings: ctx.settings.keybindings });
        return;
      }
      if (kind === "effort") {
        // A preference, not chain state: it appends nothing and only changes
        // how the next turn is asked. Invalid values are rejected here so a
        // typo never becomes a request field.
        // Without a level it is a question: the picker asks what is set.
        if (data["effort"] === undefined) {
          reply({ ok: true, effort: ctx.settings.effort });
          return;
        }
        const requested = typeof data["effort"] === "string" ? data["effort"] : "";
        if (!isEffortLevel(requested)) {
          reply({ ok: false, error: "effort must be low, normal or high" });
          return;
        }
        ctx.settings = await saveSettings(paths, { effort: requested });
        // The config travels: the level is part of how the agent behaves, so
        // the other devices should run their turns the same way. The file is
        // what publishes it — an `effort` event would be chain state, and
        // this is not.
        if (ctx.session !== null) {
          const current = ctx.session;
          void publishEnv({
            store: current.store,
            chain: current.identity.chainId,
            node: current.identity.nodeId,
            home: paths.home,
          }).catch(() => undefined);
        }
        reply({ ok: true, effort: ctx.settings.effort });
        return;
      }
      if (kind === "compact") {
        // Manual compaction: preview summarises and reports the estimated
        // tokens before/after without changing anything; apply stores that
        // exact summary as a compaction event every device folds.
        const wanted =
          typeof data["session"] === "string" && data["session"].length > 0
            ? data["session"]
            : resolveSession();
        if (wanted === null) {
          reply({ ok: false, error: "no conversation to compact" });
          return;
        }
        if (data["action"] === "apply") {
          const previewId = typeof data["previewId"] === "string" ? data["previewId"] : "";
          reply(compactApply(wanted, previewId));
          return;
        }
        reply(await compactPreview(wanted));
        return;
      }
      if (kind === "context_meter") {
        // How full this conversation's context is: the last turn's reported
        // prompt size (uncached + cache write + cache read) when there is
        // one, else a character-ratio estimate; the window is the catalog
        // context size of the model this conversation answers with.
        const wanted =
          typeof data["session"] === "string" && data["session"].length > 0
            ? data["session"]
            : resolveSession();
        if (ctx.session === null || wanted === null) {
          reply({ ok: false, error: "no conversation" });
          return;
        }
        const current = ctx.session;
        const events = current.store.read(current.identity.chainId, 1, 100_000);
        const model = conversationModel(events, wanted) ?? ctx.settings.model;
        const windowTokens = findModel(ctx.settings.provider, model)?.context ?? null;
        let latestPromptTokens: number | null = null;
        for (const event of [...events].reverse()) {
          if (event.type !== "turn_end") continue;
          const record =
            typeof event.data === "object" && event.data !== null
              ? (event.data as Record<string, unknown>)
              : null;
          if (record === null || record["session"] !== wanted) continue;
          const usage = normalizeUsage(record["usage"]);
          if (usage !== null) {
            latestPromptTokens = usage.input + (usage.cacheCreation ?? 0) + (usage.cacheRead ?? 0);
          }
          break;
        }
        const compaction = latestCompaction(events, wanted);
        const meter = contextMeter({
          messages: sessionMessages(events, wanted).map((message) => ({
            role: message.role,
            content: message.text,
          })),
          summary: compaction?.summary ?? null,
          covers: compaction?.covers ?? 0,
          latestPromptTokens,
          windowTokens,
        });
        reply({ ok: true, session: wanted, model, provider: ctx.settings.provider, ...meter });
        return;
      }
      if (kind === "permission_mode") {
        // The preset is a synced setting: saveShared publishes it, and the
        // state frame carries it to every screen's indicator.
        if (data["mode"] === undefined) {
          reply({ ok: true, mode: ctx.settings.permissionMode });
          return;
        }
        if (!isPermissionMode(data["mode"])) {
          reply({ ok: false, error: "mode must be ask, accept-edits or open" });
          return;
        }
        await saveShared({ permissionMode: data["mode"] });
        ctx.control?.sendState();
        reply({ ok: true, mode: ctx.settings.permissionMode });
        return;
      }
      if (kind === "plan_mode") {
        const current = ctx.session;
        const wanted = typeof data["session"] === "string" && data["session"].length > 0 ? data["session"] : resolveSession();
        if (current === null || wanted === null) {
          reply({ ok: false, error: "no chain or session for plan mode" });
          return;
        }
        const payload = data["approve"] === true ? approvePlan(wanted) : planModeEvent(wanted, data["enabled"] === true);
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: payload.type,
          data: payload.data,
        });
        ctx.control?.broadcast({ t: "append", event });
        reply({ ok: true, session: wanted, enabled: payload.data.enabled });
        return;
      }
      if (kind === "tool_rate_limit") {
        // The per-tool rate limit knob. Without values it is a question;
        // with them it is saved, synced, and honoured live from the next
        // turn (toolsForTurn re-applies the setting to the limiter).
        if (data["limit"] === undefined && data["windowSeconds"] === undefined && data["burst"] === undefined) {
          reply({ ok: true, toolRateLimit: ctx.settings.toolRateLimit });
          return;
        }
        const merged = { ...ctx.settings.toolRateLimit };
        for (const field of ["limit", "windowSeconds", "burst"] as const) {
          const value = data[field];
          if (value === undefined) continue;
          if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
            reply({ ok: false, error: `${field} must be a positive number` });
            return;
          }
          merged[field] = Math.floor(value);
        }
        await saveShared({ toolRateLimit: parseToolRateLimit(merged) });
        reply({ ok: true, toolRateLimit: ctx.settings.toolRateLimit });
        return;
      }
      if (kind === "editing_rules") {
        // Post-edit check command + read-only patterns. Without values it
        // is a question; with them it is saved, synced, and enforced by
        // the guard from the next tool call on every device.
        if (data["postEditCommand"] === undefined && data["readOnlyPaths"] === undefined) {
          reply({ ok: true, editing: ctx.settings.editing });
          return;
        }
        const merged: Record<string, unknown> = { ...ctx.settings.editing };
        if (data["postEditCommand"] !== undefined) {
          if (typeof data["postEditCommand"] !== "string") {
            reply({ ok: false, error: "postEditCommand must be a string" });
            return;
          }
          merged["postEditCommand"] = data["postEditCommand"];
        }
        if (data["readOnlyPaths"] !== undefined) {
          if (!Array.isArray(data["readOnlyPaths"]) || data["readOnlyPaths"].some((entry) => typeof entry !== "string")) {
            reply({ ok: false, error: "readOnlyPaths must be a list of glob patterns" });
            return;
          }
          merged["readOnlyPaths"] = data["readOnlyPaths"];
        }
        await saveShared({ editing: parseEditingSettings(merged) });
        reply({ ok: true, editing: ctx.settings.editing });
        return;
      }
      if (kind === "voice_settings") {
        // Read-aloud/dictation switches and speech servers. Keys are never
        // echoed back: the reply carries only whether one is set.
        if (data["voice"] === undefined) {
          reply({ ok: true, voice: publicVoiceSettings(ctx.settings.voice) });
          return;
        }
        if (typeof data["voice"] !== "object" || data["voice"] === null || Array.isArray(data["voice"])) {
          reply({ ok: false, error: "voice must be an object" });
          return;
        }
        const patch = data["voice"] as Record<string, unknown>;
        const merged: Record<string, unknown> = { ...ctx.settings.voice };
        for (const [key, value] of Object.entries(patch)) {
          if (key in merged) merged[key] = value;
        }
        await saveShared({ voice: parseVoiceSettings(merged) });
        reply({ ok: true, voice: publicVoiceSettings(ctx.settings.voice) });
        return;
      }
      if (kind === "audit_list") {
        // Recent tool decisions on this device, newest first. The log is
        // local (a log, not chain state), so this answers for this machine
        // only — which is the point of an audit trail.
        reply({
          ok: true,
          entries: recentAuditEntries(audit, {
            ...(typeof data["limit"] === "number" ? { limit: data["limit"] } : {}),
            ...(typeof data["decision"] === "string" && data["decision"].length > 0
              ? { decision: data["decision"] }
              : {}),
            ...(typeof data["query"] === "string" ? { query: data["query"] } : {}),
          }),
        });
        return;
      }
      if (kind === "tts_speak" || kind === "stt_transcribe") {
        const answer = await handleVoiceRequest(kind, data, ctx.settings.voice);
        reply(answer ?? { ok: false, error: "unknown voice request" });
        return;
      }
      if (kind === "net_probe") {
        // A diagnostic for the app: when a model call fails, this answers with
        // the underlying cause instead of the useless "fetch failed".
        const url = typeof data["url"] === "string" ? data["url"] : "";
        if (url.length === 0) {
          reply({ error: "no url" });
          return;
        }
        try {
          const response = await fetch(url, { method: "GET" });
          reply({ ok: true, status: response.status });
        } catch (error) {
          const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
          reply({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            cause: cause === undefined ? null : String(cause),
          });
        }
        return;
      }
      reply({ error: "unknown request: " + kind });
    } catch (error) {
      reply({ error: error instanceof Error ? error.message : String(error) });
    }
  };

  const onCheckpoint = (label?: string) => {
    if (ctx.session === null) return;
    const current = ctx.session;
    current.store.append(current.identity.chainId, {
      id: uuid(),
      node: current.identity.nodeId,
      type: "checkpoint",
      data: { label: label ?? "checkpoint", session: resolveSession() },
    });
    log("checkpoint: " + (label ?? "checkpoint"));
  };
  const onRewind = (seq: number) => {
    const active = resolveSession();
    if (active === null) return;
    // Rewinding never deletes: it opens a new conversation that starts from
    // that point, so the old one stays readable. The shared workspace is
    // put back to the same point — the chain already holds every file state,
    // so this is a replay, not a guess. New file events follow from the sync
    // loop, which is how every other device learns about the restore.
    startSession(`Rewind to #${String(seq)}`, { session: active, seq });
    const current = ctx.session;
    if (current !== null) {
      const events = current.store.read(current.identity.chainId, 1, 100_000);
      void restoreWorkspaceAt(paths.syncedWorkspace, events, seq)
        .then((outcome) => {
          // The next scan compares against the disk it finds, not the index
          // it remembered from before the restore.
          workspace.forgetIndex();
          log(
            "rewind: shared workspace restored (" +
              String(outcome.written) +
              " written, " +
              String(outcome.removed) +
              " removed" +
              (outcome.skipped.length > 0 ? ", " + String(outcome.skipped.length) + " skipped" : "") +
              ")",
          );
          ctx.control?.sendState();
        })
        .catch((error: unknown) => log("rewind: could not restore the shared workspace: " + String(error)));
    }
    log("rewind: new session from " + String(seq));
  };
  const onRenameNode = (wanted: string, name: string) => {
    if (ctx.session === null) return;
    const current = ctx.session;
    const roster = readNodes(current.store.read(current.identity.chainId, 1, 100_000));
    const known = roster.find((entry) => entry.node === wanted);
    if (known === undefined) return;
    // The same shape as an announcement, only the name is new: the fold
    // takes the newest fact per node, so the rename rides the chain and
    // every device shows the same roster.
    current.store.append(current.identity.chainId, {
      id: uuid(),
      node: current.identity.nodeId,
      type: "node",
      data: { node: known.node, name, host: known.host, port: known.port },
    });
    ctx.control?.sendState();
  };
  const onLeaveChain = () => {
    if (ctx.session === null) return;
    try {
      const archive = leaveChain(paths);
      log("chain: left — identity and history archived at " + archive + "; restart into onboarding");
    } catch (error) {
      log("chain: leave refused — " + String(error));
      return;
    }
    // The identity is gone; this process is a daemon for a chain it no
    // longer has. The supervisor (systemd, the app shell) restarts it into
    // onboarding, where a new chain can be created or a code joined.
    setTimeout(() => void stopDaemon("left the chain"), 250);
  };
  const onRenameSession = (wanted: string, title: string) => {
    if (ctx.session === null) return;
    const current = ctx.session;
    const index = readSessions(current.store.read(current.identity.chainId, 1, 100_000));
    if (!index.all.some((entry) => entry.id === wanted)) return;
    current.store.append(current.identity.chainId, {
      id: uuid(),
      node: current.identity.nodeId,
      type: "session_title",
      data: { session: wanted, title },
    });
    ctx.control?.sendState();
  };
  const onRemoveNode = (wanted: string) => {
    if (ctx.session === null) {
      return { ok: false as const, message: "this device is not in a chain yet" };
    }
    const current = ctx.session;
    const removed = removeNode(
      current.store,
      current.identity.chainId,
      current.identity.nodeId,
      wanted,
    );
    if (!removed.ok) return removed;
    if (removed.event !== null) {
      // Membership is a chain fact like any other: the event travels to every
      // device, and the fold is what decides who is still here.
      ctx.control?.broadcast({ t: "append", event: removed.event });
      ctx.control?.sendState();
      log("node: removed " + (removed.name ?? removed.node) + " (" + removed.node + ")");
    }
    return { ok: true as const };
  };
  const onNewSession = (title?: string, ephemeral?: boolean) => {
    const id = openNewSession(title, ephemeral);
    return id;
  };

  return {
    onPage,
    onRequest,
    onCreate,
    onJoin,
    onCheckpoint,
    onRewind,
    onRenameNode,
    onLeaveChain,
    onRenameSession,
    onRemoveNode,
    onNewSession,
  };
}
