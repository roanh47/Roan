import type { ComputerDriver } from "../computer/actions.js";
import type { GrantStore } from "../computer/grant.js";
import { type AgentContext, type DaemonContext } from "./context.js";
import { loadSettings, mainProviderConfig } from "./settings.js";
import { sendDeviceRequest } from "./peers.js";
import { createDeviceTool } from "../tools/device-tools.js";
import {
  bindSurface,
  createDeferredSurface,
  createToolSearchTool,
} from "../tools/tool-search.js";
import { readNodes } from "../chain/nodes.js";
import { runTurn } from "./turn-runner.js";
import { createChartTool, createGenerationTool, createGithubTools, createResearchTool, createWebhookTool } from "./integration-tools.js";
import { loadGenerateConfig } from "../generate/config.js";
import { loadGithubToken, loadWebhookSettings } from "./connector-config.js";
import { MemoryStore } from "../context/memory.js";
import { SkillLibrary } from "../context/skills.js";
import { adoptEnvEvent } from "./env-sync.js";
import { join, resolve } from "node:path";
import { callNode, createRunOnNodeTool, type RelayOptions } from "./relay.js";
import { autoTitleFor, readSessions, sessionMessages } from "../chain/sessions.js";
import { cleanGeneratedTitle, mayReplaceTitle, titlePrompt } from "./session-title.js";
import { conversationModel } from "../chain/session-model.js";
import { modelForTurnRole, type Role } from "../providers/roles.js";
import { isSideSession } from "../side/side-question.js";
import { ChainTodoList } from "../chain/todo-list.js";
import { openSession } from "./session-open.js";
import { foldGoals, goalContext } from "../chain/goals.js";
import { resolveMessage } from "../chain/commands.js";
import {
  imageEventFields,
  normalizeImages,
  normalizeTextAttachments,
  withTextAttachments,
  type AttachedImage,
  type TextAttachment,
} from "../chain/attachments.js";
import { expandFileMentions } from "./file-mentions.js";
import { createSkillProposeTool } from "../skills/propose-tool.js";
import { searchStoreMemories } from "../knowledge/search.js";
import { createMemorySearchTool, createTodoTool } from "../tools/recall-tools.js";
import { ProcessRegistry, finishedJobsNote } from "../tools/processes.js";
import { distilMemories, memoryCandidatePayload, memoryKnownTexts } from "../memory/index.js";
import { planModeEnabled } from "./plan.js";
import { createSteerInbox } from "../turn/index.js";
import { MessageQueue } from "../side/queue.js";
import { ASK_TIMEOUT_MS, createAskUserTool } from "../tools/ask-user.js";
import { chat } from "../provider.js";
import { type Policy } from "../tools/policy.js";
import { setFullDiskAccess } from "../tools.js";
import { randomUUID as uuid } from "node:crypto";
import { runHooks, type HookConfig } from "../hooks/run.js";
import { hooksStatus, loadTrustedHooks } from "../hooks/trust.js";
import { guardTool, type ApprovalAnswer, type GuardOptions } from "../tools/guard.js";
import { gateAsk } from "../tools/permission-mode.js";
import { createAuditLog, type AuditLog } from "../safety/audit-log.js";
import { createLimiter, type Limiter } from "../safety/rate-limit.js";
import { runMiniRoan } from "./mini.js";
import { MiniRegistry, finishedMinisNote } from "./mini-registry.js";
import { condense, condenseCacheKey, type PlainMessage } from "../context/condense.js";
import { planCompaction, tokensAfterCompaction } from "../context/compact.js";
import { latestCompaction } from "../chain/compaction.js";
import { createComputerTool, describeScreenPrompt } from "../computer/tool.js";
import { buildAdapter } from "../agent.js";
import type { ProviderConfig } from "../providers/adapter.js";
import { describeImagePrompt, resolveAux, resolvePick, withImageDescription, type AuxSlot } from "./auxiliary.js";
import { McpRuntime } from "./mcp-runtime.js";
import { approvedToolsFromEvents, mcpServersFromEvents, toolRulesFromEvents } from "../chain/gates.js";
import type { Tool } from "../types.js";
import { loadProviders } from "./providers.js";
import { approvalFrame, questionFrame, turnDoneFrame, type NotifyFrame } from "./notify.js";
import { applyAutostartSetting } from "./login-item.js";

/** What turn execution needs from the daemon around it. */
export interface TurnsDeps {
  /** Memory and skills as this device knows them, for the prompt. */
  agentContext: AgentContext;
  memory: MemoryStore;
  skills: SkillLibrary;
  /** The base toolset; the chain's rules and the MCP fleet are added per turn. */
  tools: readonly Tool[];
  mcp: McpRuntime;
  processes: ProcessRegistry;
  /** Mini Roans and the background jobs belong to this daemon run. */
  minis: MiniRegistry;
  /** Computer use grants and the driver of this machine. */
  computerGrants: GrantStore;
  computerDriver: ComputerDriver;
  /** The owner's policy file, when there is one. */
  ownerPolicy: Policy | null;
  /** The relay's options for `run_on_node`; null before a chain exists. */
  relayOptions: () => RelayOptions | null;
  /** Shared decision log and rate limiter; main shares them with the relay. */
  audit?: AuditLog;
  limiter?: Limiter;
  /** Waits for a result that arrives on the chain from another device. */
  waitDeviceResult: (node: string, command: string, timeoutMs: number) => Promise<string>;
}

/** What the rest of the daemon asks of turn execution. */
export interface Turns {
  runMessage: (
    text: string,
    wanted?: string,
    echoId?: string,
    images?: readonly AttachedImage[],
    sideOf?: { session: string; seq: number },
    attachments?: readonly TextAttachment[],
  ) => Promise<void>;
  resolveSession: (wanted?: string) => string | null;
  startSession: (title?: string, branchOf?: { session: string; seq: number }, ephemeral?: boolean) => string | null;
  openNewSession: (title?: string, ephemeral?: boolean) => string | null;
  toolsForTurn: (hooks?: HookConfig | null, hookEnv?: Record<string, string>) => readonly Tool[];
  /** The owner's answer to an approval request, or null when it expired. */
  answerApproval: (req: string, allow: boolean) => { tool: string; learn: boolean; session: string | null } | null;
  /** The owner's answer to a waiting question; false when it is no longer waiting. */
  answerOwner: (id: string, answer: string) => boolean;
  /** A skill or memory change makes every held system prompt stale. */
  clearPrompts: () => void;
  /** A create or join starts a new chain: the issued ids mean nothing there. */
  resetNewSessionIssued: () => void;
  /** One issued id becomes adoptable again (the seeded empty chat). */
  forgetIssued: (id: string) => void;
  queueFor: (sessionId: string) => MessageQueue;
  broadcastQueue: (sessionId: string) => void;
  /**
   * Turn pipelines currently running, plus a queued message whose handover
   * timer has not fired yet. Zero means no turn is on its way: prompt
   * assembly, the turn itself and the post-turn title/memory work are all
   * inside the count, so a caller waiting for idle does not have to guess
   * with a sleep. A message still in a queue behind a running turn is
   * counted through that turn's handover, not separately.
   */
  turnsInFlight: () => number;
  /**
   * Manual compaction, preview first: summarises the older part and
   * reports what would be replaced and the estimated tokens before/after,
   * without changing anything. `compactApply` stores that exact summary
   * as a `compaction` chain event.
   */
  compactPreview: (sessionId: string) => Promise<CompactPreview>;
  compactApply: (sessionId: string, previewId: string) => CompactApplied;
}

/** What a manual compaction would do, before it is applied. */
export interface CompactPreview {
  readonly ok: boolean;
  readonly error?: string;
  readonly previewId?: string;
  readonly summary?: string;
  /** Messages the summary would replace / keep whole. */
  readonly summarised?: number;
  readonly kept?: number;
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
}

export interface CompactApplied {
  readonly ok: boolean;
  readonly error?: string;
  readonly covers?: number;
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
}

/**
 * Turn execution: the queues, approvals and questions of a conversation, the
 * toolset the chain and this machine allow, and `runMessage` itself. It is a
 * factory over the daemon context, so the per-conversation state belongs to
 * this process and nowhere else.
 */
export function createTurns(ctx: DaemonContext, deps: TurnsDeps): Turns {
  const log = ctx.log;
  const paths = ctx.paths;
  const {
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
    relayOptions,
    waitDeviceResult,
  } = deps;

  // One decision log and one rate limiter for the daemon run, shared by
  // every turn (and, through main, by relayed calls this device executes).
  // The limit is a runaway-loop ceiling, not a budget: the default 300
  // calls a minute per tool, bursting to 60, is far above a person-paced
  // turn. The owner can move it in Settings; it applies live (below).
  const audit = deps.audit ?? createAuditLog({ capacity: 500 });
  const limiter = deps.limiter ?? createLimiter(ctx.settings.toolRateLimit);
  const onAudit = (entry: { seq: number; tool: string; decision: string; reason: string }): void =>
    log(`audit: #${String(entry.seq)} ${entry.tool} ${entry.decision} ${entry.reason}`);

  /** Messages typed while a turn runs: one queue per conversation, FIFO. */
  const queues = new Map<string, MessageQueue>();
  /** See `turnsInFlight` on the interface: running pipelines + pending handover. */
  let pipelinesInFlight = 0;
  let handoversPending = 0;
  /**
   * Client message ids already accepted, newest last. The app resends a
   * message whose echo it never saw (sent, then the socket dropped), and
   * the resend must be a no-op: without this the stored event deduped but
   * the turn ran a second time. Bounded FIFO; an id older than the window
   * is a message nobody is still resending.
   */
  const acceptedEchoIds: string[] = [];
  const acceptedEchoIdSet = new Set<string>();
  const rememberEchoId = (id: string): boolean => {
    if (acceptedEchoIdSet.has(id)) return false;
    acceptedEchoIdSet.add(id);
    acceptedEchoIds.push(id);
    if (acceptedEchoIds.length > 512) {
      const oldest = acceptedEchoIds.shift();
      if (oldest !== undefined) acceptedEchoIdSet.delete(oldest);
    }
    return true;
  };
  /** Questions the owner has not answered yet, keyed by request id. */
  const pendingAsks = new Map<string, { resolve: (answer: string | null) => void; timer: NodeJS.Timeout }>();
  const queueFor = (sessionId: string): MessageQueue => {
    let queue = queues.get(sessionId);
    if (queue === undefined) {
      queue = new MessageQueue();
      queues.set(sessionId, queue);
    }
    return queue;
  };
  const broadcastQueue = (sessionId: string): void => {
    ctx.control?.broadcast({ t: "queue", session: sessionId, items: queues.get(sessionId)?.toArray() ?? [] });
  };
  /** A desktop notification for this device's screens, when the switch is on. */
  const notify = (frame: NotifyFrame | null): void => {
    if (frame !== null) ctx.control?.broadcast(frame);
  };

  /**
   * Hooks travel with the synced env, but they only run on a device after
   * the owner trusted the exact file content there (see hooks/trust.ts).
   */
  const loadHooks = async (): Promise<HookConfig | null> => {
    const hooks = await loadTrustedHooks(paths.home, paths.state);
    if (hooks === null) {
      const status = await hooksStatus(paths.home, paths.state);
      if (status.present && !status.trusted) {
        log("hooks: hooks.json is present but not trusted on this device; not running it");
      }
    }
    return hooks;
  };

  /**
   * Permission a tool asks for before it runs. The request becomes a chain
   * event — the app shows it with Approve/Deny — and the answer arrives as a
   * `tool_approve` frame. An allow is learned (the next call does not ask), a
   * deny answers this call only, a timeout refuses honestly. The event is
   * tagged with the conversation that asked, so the card renders only there
   * (other conversations get a waiting badge, not someone else's question).
   */
  const APPROVAL_TIMEOUT_MS = 180_000;
  const pendingApprovals = new Map<
    string,
    { tool: string; learn: boolean; session: string | null; timer: NodeJS.Timeout; resolve: (decision: ApprovalAnswer) => void }
  >();
  /**
   * A `reason` means the question is about this one call (a dangerous shell
   * line): the card shows why, and a yes is never learned for the whole tool.
   */
  const askPermission = (
    tool: string,
    args: Record<string, unknown>,
    reason?: string,
    preview?: string,
    signal?: AbortSignal,
    session?: string,
  ): Promise<ApprovalAnswer> => {
    if (ctx.session === null) return Promise.resolve("deny");
    const current = ctx.session;
    const req = uuid();
    const request = current.store.append(current.identity.chainId, {
      id: uuid(),
      node: current.identity.nodeId,
      type: "approval_request",
      data: { req, tool, args, ...(session !== undefined && session.length > 0 ? { session } : {}), ...(reason !== undefined ? { reason, once: true } : {}), ...(preview !== undefined ? { preview } : {}) },
    });
    ctx.control?.broadcast({ t: "append", event: request });
    notify(approvalFrame(ctx.settings, tool));
    return new Promise((resolve) => {
      // Stopping the turn must not leave it waiting on a card nobody will
      // answer: the abort settles the question as a refusal, and the loop's
      // own interrupt gate ends the turn right after.
      const settle = (decision: ApprovalAnswer): void => {
        const pending = pendingApprovals.get(req);
        if (pending === undefined) return;
        clearTimeout(pending.timer);
        pendingApprovals.delete(req);
        resolve(decision);
      };
      const timer = setTimeout(() => settle("timeout"), APPROVAL_TIMEOUT_MS);
      timer.unref?.();
      pendingApprovals.set(req, { tool, learn: reason === undefined, session: session !== undefined && session.length > 0 ? session : null, timer, resolve: settle });
      if (signal !== undefined) {
        if (signal.aborted) settle("deny");
        else signal.addEventListener("abort", () => settle("deny"), { once: true });
      }
    });
  };
  const answerApproval = (
    req: string,
    allow: boolean,
  ): { tool: string; learn: boolean; session: string | null } | null => {
    const pending = pendingApprovals.get(req);
    if (pending === undefined) return null;
    pending.resolve(allow ? "allow" : "deny");
    return { tool: pending.tool, learn: pending.learn, session: pending.session };
  };

  /** The `before_tool` / `after_tool` hooks of one turn, with its env. */
  const toolHooks = (
    hooks: HookConfig | null,
    extra: Record<string, string>,
  ): Pick<GuardOptions, "beforeTool" | "afterTool"> => {
    const fire = async (point: "before_tool" | "after_tool", more: Record<string, string>): Promise<void> => {
      const results = await runHooks(hooks, point, { cwd: paths.syncedWorkspace, extra: { ...extra, ...more } });
      for (const result of results) {
        if (result.exitCode !== 0) log(`hook ${point} failed (${String(result.exitCode)}): ${result.command}`);
      }
    };
    return {
      beforeTool: (tool) => fire("before_tool", { ROAN_TOOL: tool }),
      afterTool: (tool, ok) => fire("after_tool", { ROAN_TOOL: tool, ROAN_TOOL_OK: ok ? "1" : "0" }),
    };
  };

  /** How to reach the model of an auxiliary slot, or null for "the main model". */
  const auxProvider = async (slot: AuxSlot): Promise<ProviderConfig | null> => {
    if (ctx.settings.auxiliary[slot] === null) return null;
    const accounts = (await loadProviders(paths).catch(() => ({ accounts: [] }))).accounts;
    return resolveAux(
      ctx.settings.auxiliary,
      slot,
      mainProviderConfig(ctx.settings),
      accounts,
    );
  };
  /** The prompt each conversation started with, held still for its lifetime. */
  const sessionPrompts = new Map<string, { orders: string; prompt: string }>();
  /** Summaries of the older part of long conversations, by where they were cut. */
  const sessionDigests = new Map<string, string>();
  /**
   * One non-streaming model call for the tools that need prose in and prose
   * out (research planning and the report). The main provider is used; a
   * failure is the tool's failure, not the turn's.
   */
  const askModel = async (prompt: string): Promise<string> => {
    const answer = await buildAdapter(mainProviderConfig(ctx.settings)).send([{ role: "user", content: prompt }], { maxTokens: 1500 });
    return typeof answer.message.content === "string" ? answer.message.content : "";
  };

  /** Puts one question to the owner's screens and waits for the answer. */
  const askOwner = (
    request: { question: string; options: readonly string[] },
    signal?: AbortSignal,
  ): Promise<string | null> =>
    new Promise<string | null>((resolve) => {
      const id = uuid();
      const settle = (answer: string | null): void => {
        const pending = pendingAsks.get(id);
        if (pending === undefined) return;
        clearTimeout(pending.timer);
        pendingAsks.delete(id);
        resolve(answer);
      };
      const timer = setTimeout(() => settle(null), ASK_TIMEOUT_MS);
      timer.unref?.();
      pendingAsks.set(id, { resolve: settle, timer });
      // A stopped turn stops waiting for the answer too; without this the
      // stop button did nothing until the question timed out minutes later.
      if (signal !== undefined) {
        if (signal.aborted) settle(null);
        else signal.addEventListener("abort", () => settle(null), { once: true });
      }
      ctx.control?.broadcast({ t: "ask_user", id, question: request.question, options: request.options });
      notify(questionFrame(ctx.settings, request.question));
    });

  /** Find a tool by purpose among the tools this turn actually has. */
  const withToolSearch = (
    tools: readonly Tool[],
    guard: (tool: Tool, ask: boolean) => Tool,
  ): readonly Tool[] => {
    // Past the defer threshold the search tool is also the loader: deferred
    // tools travel as name + summary until the model loads their schema.
    // The guarded copy is bound to the surface so the agent loop finds the
    // same surface the guard wrapped, instead of building an unguarded one.
    const surface = createDeferredSurface(tools);
    if (!surface.active) return [...tools, guard(createToolSearchTool(() => tools), false)];
    return [...tools, bindSurface(guard(surface.tool, false), surface)];
  };

  /**
   * The tools for one turn. The chain decides what exists: rules turn tools
   * off, ask-flags gate them behind an approval, MCP servers add theirs. A
   * config that arrived from a peer dials here, at the next look.
   */
  const toolsForTurn = (
    hooks: HookConfig | null = null,
    hookEnv: Record<string, string> = {},
  ): readonly Tool[] => {
    // Honour the synced rate-limit setting live: a change made here or on
    // another device applies from the next turn, no restart.
    limiter.configure(ctx.settings.toolRateLimit);
    let rules = new Map<string, { enabled: boolean; ask: boolean }>();
    let approved = new Set<string>();
    let fleet: readonly Tool[] = [];
    if (ctx.session !== null) {
      const current = ctx.session;
      const events = current.store.read(current.identity.chainId, 1, 100_000);
      const servers = mcpServersFromEvents(events);
      if (!mcp.matches(servers)) void mcp.sync(servers);
      rules = toolRulesFromEvents(events);
      approved = approvedToolsFromEvents(events);
      fleet = mcp.tools();
    }
    // A tool that cannot work here is not offered: a model that is shown a
    // browser with no browser behind it will try it and lose a step finding out.
    const unusable = new Set<string>();
    // The browser stays offered: with no endpoint named the daemon launches
    // an installed browser on first use, and with none installed the tool
    // says so honestly instead of vanishing from the catalogue.
    if (!computerDriver.available().available) unusable.add("computer");
    if (ctx.session !== null && readNodes(ctx.session.store.read(ctx.session.identity.chainId, 1, 100_000)).length < 2) {
      unusable.add("run_on_node");
    }
    const visible = [...tools, ...fleet].filter(
      (tool) => rules.get(tool.name)?.enabled !== false && !unusable.has(tool.name),
    );
    // Every tool passes the guard: it asks when the chain says so, always asks
    // before a dangerous shell line, and fires the tool hooks around the call.
    // An owner policy file narrows that further; a tool it does not name keeps
    // the chain's rules (so MCP and plugin tools are not denied by omission).
    const around = toolHooks(hooks, hookEnv);
    // A tool the policy file does not name keeps the chain's rules instead
    // of being denied by omission (MCP and plugin tools especially).
    const policyFor = (name: string): Policy | undefined => {
      if (ownerPolicy === null) return undefined;
      if (name in ownerPolicy.tools) return ownerPolicy;
      return { ...ownerPolicy, tools: { ...ownerPolicy.tools, [name]: "allow" } };
    };
    const guarded = (tool: Tool, ask: boolean): Tool => {
      const policy = policyFor(tool.name);
      return guardTool(tool, {
        ask,
        // The question belongs to the conversation whose turn is asking;
        // hookEnv carries that id for every tool of the turn, Mini included.
        askPermission: (name, args, reason, preview, signal) =>
          askPermission(name, args, reason, preview, signal, hookEnv["ROAN_SESSION"]),
        ...around,
        audit,
        limiter,
        editing: ctx.settings.editing,
        onAudit,
        ...(policy === undefined ? {} : { policy }),
      });
    };
    const askFor = (name: string): boolean =>
      gateAsk({
        mode: ctx.settings.permissionMode,
        tool: name,
        ruleAsk: rules.get(name)?.ask === true,
        approved: approved.has(name),
      });
    const gated = visible.map((tool) => guarded(tool, askFor(tool.name)));
    const relayNow = relayOptions();
    if (relayNow === null) return withToolSearch(gated, guarded);
    const everyRaw: Tool[] = [
      ...gated,
      // Guarded like the rest: a risky shell line for another device asks
      // here first, because here is where the owner can answer.
      guarded(
        createRunOnNodeTool(relayNow, () => {
          if (ctx.session === null) return [];
          const current = ctx.session;
          return readNodes(current.store.read(current.identity.chainId, 1, 100_000));
        }),
        askFor("run_on_node"),
      ),
      // Computer use: mouse and keyboard of this device, only for a
      // conversation the owner allowed, and only for a few minutes.
      guarded(
        createComputerTool({
          session: () => hookEnv["ROAN_SESSION"] ?? "",
          grants: computerGrants,
          driver: computerDriver,
          describe: async (shot, size, question) => {
            const seeing = (await auxProvider("vision")) ?? mainProviderConfig(ctx.settings);
            const answer = await buildAdapter(seeing).send(
              [
                {
                  role: "user",
                  content: [
                    { type: "text", text: describeScreenPrompt(size, question) },
                    { type: "image_url", image_url: { url: `data:${shot.mimeType};base64,${shot.base64}` } },
                  ],
                },
              ],
              { maxTokens: 1500 },
            );
            return typeof answer.message.content === "string" ? answer.message.content : "";
          },
        }),
        askFor("computer"),
      ),
      // Deep research, image generation, charts and signed webhooks: modules
      // that existed with no door.
      createResearchTool(askModel),
      createGenerationTool("image", () => loadGenerateConfig(paths.home, ctx.settings.apiKey)),
      createChartTool(),
      // The missing turn shape: a question that waits for the person.
      createAskUserTool(askOwner),
      // One read-only command on another device of the chain.
      createDeviceTool({
        send: (node, command) =>
          ctx.session === null
            ? { sent: false, reason: "no chain" }
            : sendDeviceRequest(node, command, ctx.session.identity.chainId),
        wait: waitDeviceResult,
      }),
      // The GitHub tools token and the outbound webhook are synced config
      // the owner sets on a screen (Settings); read at call time.
      ...createGithubTools(async () => {
        const token = await loadGithubToken(paths.home);
        return token === null ? null : { token };
      }),
      createWebhookTool(() => loadWebhookSettings(paths.home)),
      // Recall: the agent looks up what was said and learned before, itself.
      createMemorySearchTool((query, limit) => {
        if (ctx.session === null) return [];
        return searchStoreMemories(ctx.session.store, ctx.session.identity.chainId, query, limit);
      }),
      // The task list is chain state: every change is an event, so a restart
      // keeps it and every device shows what Roan is working on.
      createTodoTool(() => {
        const wanted = hookEnv["ROAN_SESSION"] ?? null;
        if (ctx.session === null || wanted === null) throw new Error("no conversation for the task list");
        const current = ctx.session;
        return new ChainTodoList({
          session: wanted,
          events: () => current.store.read(current.identity.chainId, 1, 100_000),
          append: (data) => {
            const event = current.store.append(current.identity.chainId, {
              id: uuid(),
              node: current.identity.nodeId,
              type: "todo",
              data,
            });
            ctx.control?.broadcast({ t: "append", event });
          },
        });
      }),
      // Self-improvement: the agent may propose a skill, only the owner saves it.
      createSkillProposeTool({
        newId: () => uuid().slice(0, 8),
        source: () => hookEnv["ROAN_SESSION"],
        append: (proposal) => {
          if (ctx.session === null) return;
          const current = ctx.session;
          const event = current.store.append(current.identity.chainId, {
            id: uuid(),
            node: current.identity.nodeId,
            type: proposal.type,
            data: proposal.data,
          });
          ctx.control?.broadcast({ t: "append", event });
        },
      }),
    ];
    // The tail of that list (research, github, webhook, recall, ...) used
    // to bypass the guard entirely; it passes the same policy, audit log
    // and rate limit now. The head is already guarded and must not be
    // wrapped twice, or the owner would be asked twice.
    const alreadyGuarded = gated.length + 2;
    const every = everyRaw.map((tool, index) =>
      index < alreadyGuarded ? tool : guarded(tool, askFor(tool.name)),
    );
    // Tools built in this function (computer, delegate's neighbours, the
    // tail) never passed the visible filter, so a tool_rule that disables
    // one of them has to bite here or the owner's switch does nothing.
    const shared = every.filter(
      (tool) => !unusable.has(tool.name) && rules.get(tool.name)?.enabled !== false,
    );
    return withToolSearch(
      [
        ...shared,
        ...(rules.get("delegate")?.enabled === false
          ? []
          : [
              guarded(
                {
                  name: "delegate",
                  description:
                    "Hand a self-contained task to a Mini Roan: yourself, with the same skills, memory and tools, " +
                    "in a context of its own. Only its summary comes back. " +
                    "Use it for work that would flood this conversation.",
                  parameters: {
                    type: "object",
                    properties: {
                      task: { type: "string", description: "What the Mini Roan must do, complete enough to stand alone" },
                      cwd: { type: "string", description: "Folder to work in; the workspace by default" },
                      background: {
                        type: "boolean",
                        description:
                          "True to let it work while you carry on: you get its number now and its summary at the start of a later turn. Start several this way for work that can be done side by side.",
                      },
                    },
                    required: ["task"],
                  },
                  async run(args, toolCtx) {
                    const task = String(args["task"] ?? "").trim();
                    if (task.length === 0) throw new Error("task is required");
                    const dir = typeof args["cwd"] === "string" ? args["cwd"] : paths.syncedWorkspace;
                    const background = args["background"] === true;
                    // A Mini Roan may run on a model of its own; empty means the main one.
                    const provider = (await auxProvider("mini")) ?? mainProviderConfig(ctx.settings);
                    const systemPrompt = await agentContext.prompt(dir);
                    // Roan's own loop: the Mini Roan is the same agent and passes the
                    // same guard, in a context nobody else reads. It is registered
                    // either way, so the owner can watch it work and stop it.
                    const started = minis.start(task, background, (handle) => {
                      // Waited for, it also stops when the turn that asked is stopped;
                      // one in the background outlives the turn on purpose.
                      if (!background) {
                        toolCtx.signal?.addEventListener("abort", () => minis.stop(started.id), { once: true });
                      }
                      return runMiniRoan(
                        {
                          provider,
                          systemPrompt,
                          tools: shared,
                          cwd: dir,
                          effort: ctx.settings.effort,
                          signal: handle.signal,
                          onActivity: handle.note,
                        },
                        task,
                      );
                    });
                    if (background) {
                      return `Mini Roan ${String(started.id)} is working on it in the background; its summary arrives at the start of a later turn`;
                    }
                    return await started.finished;
                  },
                },
                askFor("delegate"),
              ),
            ]),
      ],
      guarded,
    );
  };

  /**
   * Which conversation this belongs to. A chain with no session yet gets one
   * named after the first thing that was said, so the list is never empty.
   */
  const resolveSession = (wanted?: string): string | null => {
    if (ctx.session === null) return null;
    const current = ctx.session;
    const index = readSessions(current.store.read(current.identity.chainId, 1, 100_000));
    if (wanted !== undefined && index.all.some((entry) => entry.id === wanted)) return wanted;
    const active = index.active;
    if (active !== null) return active.id;
    return null;
  };

  /**
   * The ids this process already handed out for a "new chat". It is what keeps
   * two presses of that button two conversations while still letting the first
   * one adopt an untouched chat that is already there.
   */
  const newSessionIssued = new Set<string>();

  const startSession = (
    title?: string,
    branchOf?: { session: string; seq: number },
    ephemeral?: boolean,
  ): string | null => {
    if (ctx.session === null) return null;
    const current = ctx.session;
    const opened = openSession(
      current.store,
      current.identity.chainId,
      current.identity.nodeId,
      newSessionIssued,
      {
        ...(title === undefined ? {} : { title }),
        ...(branchOf === undefined ? {} : { branchOf }),
        ...(ephemeral === true ? { ephemeral: true } : {}),
      },
    );
    // A branch the app never hears about is a conversation it cannot open:
    // the start event and the refreshed drawer go out like a new chat's do.
    if (opened.event !== null) ctx.control?.broadcast({ t: "append", event: opened.event });
    ctx.control?.sendState();
    return opened.id;
  };

  /** A new chat from the app: adopt an untouched one, otherwise start one. */
  const openNewSession = (title?: string, ephemeral?: boolean): string | null => {
    if (ctx.session === null) return null;
    const current = ctx.session;
    const opened = openSession(
      current.store,
      current.identity.chainId,
      current.identity.nodeId,
      newSessionIssued,
      ephemeral === true
        ? { ...(title === undefined ? {} : { title }), ephemeral: true }
        : {
            ...(title === undefined ? {} : { title }),
            reuseEmpty: true,
          },
    );
    if (opened.event !== null) ctx.control?.broadcast({ t: "append", event: opened.event });
    log(`session: ${opened.created ? "started" : "adopted"} ${opened.id.slice(0, 8)}`);
    ctx.control?.sendState();
    return opened.id;
  };

  const runMessageBody = async (
    text: string,
    wanted?: string,
    echoId?: string,
    imagesIn?: readonly AttachedImage[],
    sideOf?: { session: string; seq: number },
    attachmentsIn?: readonly TextAttachment[],
  ): Promise<void> => {
    // Re-capped here as well as at the socket: regenerate and retry hand
    // stored attachments back in, and no caller may exceed the caps.
    const images = normalizeImages(undefined, imagesIn);
    const attachments = normalizeTextAttachments(attachmentsIn);
    if (!ctx.session) return;
    const current = ctx.session;
    if (echoId !== undefined && echoId.length > 0 && !rememberEchoId(echoId)) {
      // A resend of a message already accepted: echo the stored event so
      // the app's pending bubble clears, and run nothing again.
      const stored = current.store.eventById(current.identity.chainId, echoId);
      if (stored !== undefined) ctx.control?.broadcast({ t: "append", event: stored });
      return;
    }
    const sessionId = resolveSession(wanted) ?? startSession(text.slice(0, 60));
    if (sessionId === null) return;
    // A turn owns the chain until it ends. Typing while it runs is not an
    // error: the message waits in order and starts as soon as this turn is
    // done, which is what the queue strip above the composer shows.
    if (ctx.activeTurn !== null) {
      if (images.length > 0 || attachments.length > 0) {
        log("queue: attachments cannot wait in the queue; they were not sent");
      }
      queueFor(sessionId).enqueue(text);
      broadcastQueue(sessionId);
      return;
    }
    // A slash command the chain defines becomes its prompt here: `text` in
    // the event is what the model reads, `typed` is what the owner wrote.
    const eventsBefore = current.store.read(current.identity.chainId, 1, 100_000);
    const resolved = resolveMessage(text, eventsBefore);
    // An `@file` mention carries the file with it: expanded here, where the
    // turn runs and the workspace is, with `typed` keeping the owner's line.
    const relay = relayOptions();
    const mentioned = await expandFileMentions(resolved.prompt, {
      roots: [paths.syncedWorkspace, paths.workspace],
      node: current.identity.nodeId,
      nodes: readNodes(eventsBefore),
      allowOutside: ctx.settings.access.fullDisk,
      // An addressed mention is fetched from its own machine over the relay,
      // with a short wait: a sleeping node notes the file instead of
      // stalling the turn for the relay's full timeout.
      ...(relay === null
        ? {}
        : {
            fetchRemote: (node: string, path: string) =>
              callNode({ ...relay, timeoutMs: 15_000 }, node, "read_file", { path }),
          }),
    });
    const prompt = mentioned.prompt;
    const typed = resolved.typed ?? (prompt !== text ? text : undefined);
    const stored = current.store.append(current.identity.chainId, {
      // The app's own event id, when it sent one: its pending bubble clears
      // the moment this echo arrives, instead of a second copy appearing.
      id: echoId !== undefined && echoId.length > 0 ? echoId : uuid(),
      node: current.identity.nodeId,
      type: "message",
      data: {
        text: prompt,
        ...(typed !== undefined ? { typed } : {}),
        session: sessionId,
        // One photo keeps the legacy `image` field; several ride as
        // `images`. Text files are stored whole, so they sync and replay.
        ...imageEventFields(images),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(sideOf === undefined ? {} : { sideOf }),
      },
    });
    ctx.control?.broadcast({ t: "append", event: stored });
    // The first turn names the conversation after what was asked: a default
    // title is a placeholder, and the rename rides the chain like any other.
    const indexAfter = readSessions(current.store.read(current.identity.chainId, 1, 100_000));
    const infoAfter = indexAfter.sessions.find((entry) => entry.id === sessionId);
    // The slice title this first turn carries, if it is one: either just
    // applied over a placeholder, or the name startSession gave a brand-new
    // conversation. A name the owner chose is neither, and is never
    // replaced by the generated title below (M08).
    let sliceTitle: string | null = null;
    if (infoAfter !== undefined && infoAfter.messages <= 1) {
      const autoTitle = autoTitleFor(infoAfter.title, text);
      if (autoTitle !== null) sliceTitle = autoTitle;
      else if (infoAfter.title === text.slice(0, 60) || infoAfter.title === text.trim().slice(0, 60)) {
        sliceTitle = infoAfter.title;
      }
      if (autoTitle !== null) {
        const named = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "session_title",
          data: { session: sessionId, title: autoTitle },
        });
        ctx.control?.broadcast({ t: "append", event: named });
        ctx.control?.sendState();
      }
    }
    // Standing orders ride the system prompt of every new turn: they are the
    // owner's own words, folded from the chain like everything else.
    const orders = goalContext(foldGoals(current.store.read(current.identity.chainId, 1, 100_000)));
    // The prompt of a conversation is written once and then held still: a
    // provider only reuses its work on a request that starts exactly like the
    // last one. What changed since (a new memory, a new skill) is picked up by
    // the next conversation; standing orders are the exception, because the
    // owner changing one means it now.
    const frozen = sessionPrompts.get(sessionId);
    const basePrompt = frozen !== undefined && frozen.orders === orders ? frozen.prompt : await agentContext.prompt();
    sessionPrompts.set(sessionId, { orders, prompt: basePrompt });
    const systemPrompt = [orders, basePrompt].filter((part) => part.length > 0).join("\n\n");
    // A background job that ended while nobody was looking is told once, in
    // the turn's own message, so the prompt above stays untouched.
    const endedJobs = processes.takeFinished();
    const finished = finishedJobsNote(endedJobs);
    if (endedJobs.length > 0) {
      // The owner should learn it too, not only the model: a job ending while
      // a screen is open becomes a notice there.
      ctx.control?.broadcast({
        t: "jobs_finished",
        jobs: endedJobs.map((job) => ({ id: job.id, command: job.command, status: job.status })),
      });
    }
    const hooks = await loadHooks();
    const started = await runHooks(hooks, "turn_start", {
      cwd: paths.syncedWorkspace,
      extra: { ROAN_CHAIN: current.identity.chainId, ROAN_SESSION: sessionId },
    });
    for (const result of started) {
      if (result.exitCode !== 0) log(`hook turn_start failed (${String(result.exitCode)}): ${result.command}`);
    }
    const controller = new AbortController();
    const inbox = createSteerInbox();
    ctx.activeTurn = controller;
    ctx.activeSteer = inbox;
    // A main model that cannot see gets the image as words: the vision slot
    // looks at it first. When the slot is empty, or the look fails, the image
    // goes to the main model as before.
    const minisDone = finishedMinisNote(minis.takeFinished());
    // Attached files join the live message after the owner's words; the
    // stored event carries them separately, and history replay re-joins
    // them the same way, so this turn and later ones read identically.
    let turnText = [withTextAttachments(prompt, attachments), finished, minisDone]
      .filter((part) => part.length > 0)
      .join("\n\n");
    let turnImages: readonly AttachedImage[] = images;
    if (images.length > 0) {
      const vision = await auxProvider("vision");
      if (vision !== null) {
        try {
          const seen = await buildAdapter(vision).send(
            [
              {
                role: "user",
                content: [
                  { type: "text", text: describeImagePrompt(prompt) },
                  ...images.map((entry) => ({
                    type: "image_url" as const,
                    image_url: { url: `data:${entry.mime};base64,${entry.data}` },
                  })),
                ],
              },
            ],
            { maxTokens: 1200, signal: controller.signal },
          );
          const description = typeof seen.message.content === "string" ? seen.message.content.trim() : "";
          if (description.length > 0) {
            turnText = withImageDescription(turnText, description, vision.model);
            turnImages = [];
          }
        } catch (error) {
          log("vision: " + (error instanceof Error ? error.message : String(error)));
        }
      }
    }
    // A conversation may answer with its own model; the chain is the truth,
    // so the choice is folded here, not held in this process. A role pin
    // (planner in plan mode, side for a side question, executor otherwise)
    // resolves against it in providers/roles.ts.
    const conversationEvents = current.store.read(current.identity.chainId, 1, 100_000);
    const planning = planModeEnabled(conversationEvents, sessionId);
    const turnRole: Role =
      sideOf !== undefined || isSideSession(sessionId)
        ? "side"
        : planning
          ? "planner"
          : "executor";
    const background = ctx.settings.auxiliary.background;
    const turnModel =
      modelForTurnRole(turnRole, {
        model: ctx.settings.model,
        roles: ctx.settings.roleModels,
        sessionModel: conversationModel(conversationEvents, sessionId),
        // The cheap background model is the side default, but only when it
        // lives on the provider in use: a model id means nothing elsewhere.
        ...(background !== null &&
        (background.provider === "" || background.provider === ctx.settings.provider)
          ? { sideModel: background.model }
          : {}),
      }) ?? ctx.settings.model;
    // The fallback may live on another saved provider; resolve it against
    // the accounts so its base URL and key are the ones that provider
    // saved. A pick naming an account this device does not hold resolves
    // to nothing — logged, never silently rerouted to the main provider.
    const fallbackPick = { provider: ctx.settings.fallbackProvider, model: ctx.settings.fallbackModel };
    const fallbackAccounts =
      fallbackPick.provider.length > 0 && fallbackPick.provider !== ctx.settings.provider
        ? (await loadProviders(paths).catch(() => ({ accounts: [] }))).accounts
        : [];
    const fallback = resolvePick(
      fallbackPick,
      mainProviderConfig(ctx.settings, turnModel),
      fallbackAccounts,
    );
    if (fallbackPick.model.length > 0 && fallback === null) {
      log(`fallback: provider "${fallbackPick.provider}" is not saved on this device; no fallback this turn`);
    }
    await runTurn(
      {
        ...(turnImages.length > 0 ? { images: turnImages } : {}),
        signal: controller.signal,
        // The app draws the answer as it arrives; the chain still gets the
        // finished assistant event, so a dropped link loses nothing durable.
        onStream: (part) => {
          ctx.control?.broadcast({
            t: "stream",
            session: sessionId,
            kind: part.kind,
            text: part.text,
          });
        },
        store: current.store,
        chain: current.identity.chainId,
        node: current.identity.nodeId,
        provider: mainProviderConfig(ctx.settings, turnModel),
        effort: ctx.settings.effort,
        ...(fallback !== null ? { fallback } : {}),
        // The older part of a long conversation, summarised once per step by
        // the background model and remembered until the boundary moves again.
        condenseOlder: async (older) => {
          // Fingerprint the words, not just the lengths: after a manual
          // compaction the same shape can be different messages, and the
          // old summary must not be handed back for them.
          const key = condenseCacheKey(sessionId, older);
          const known = sessionDigests.get(key);
          if (known !== undefined) return known;
          const written = await condense(older, async (ask) => {
            const cheap = (await auxProvider("background")) ?? mainProviderConfig(ctx.settings);
            const reply = await chat(cheap, [{ role: "user", content: ask }], { maxTokens: 900 });
            return typeof reply.content === "string" ? reply.content : "";
          });
          sessionDigests.set(key, written);
          return written;
        },
        cwd: paths.syncedWorkspace,
        systemPrompt,
        tools: toolsForTurn(hooks, { ROAN_CHAIN: current.identity.chainId, ROAN_SESSION: sessionId }),
        planMode: planning,
        steer: inbox,
        session: sessionId,
        onAppend: (event) => {
          ctx.control?.broadcast({ t: "append", event });
          // Skills and memory are copies on every device: an env event that
          // arrives from a peer is written here, not fetched later.
          if (event.type === "env") {
            void adoptEnvEvent(event, paths.home).then(async (applied) => {
              if (!applied) return;
              log("env: applied a snapshot from the chain");
              // Everything is synced: a setting another device changed has
              // to hold here from now on, not after a restart.
              ctx.settings = await loadSettings(paths);
              setFullDiskAccess(ctx.settings.access.fullDisk);
              void applyAutostartSetting(ctx.settings, log);
            });
          }
        },
      },
      turnText,
    );
    ctx.activeTurn = null;
    ctx.activeSteer = null;
    // The Android service tails the log for this line: a closed app still
    // learns that the turn of its owner is done.
    log("notify:turn-done");
    notify(turnDoneFrame(ctx.settings, sessionId));
    const ended = await runHooks(hooks, "turn_end", {
      cwd: paths.syncedWorkspace,
      extra: { ROAN_CHAIN: current.identity.chainId, ROAN_SESSION: sessionId },
    });
    for (const result of ended) {
      if (result.exitCode !== 0) log(`hook turn_end failed (${String(result.exitCode)}): ${result.command}`);
    }
    // Name the conversation properly (M08): only when this was its first
    // turn, it still carries the slice title, and a background model is
    // set — the main model is never billed for a title. A rename during
    // the turn wins; a failed call keeps the slice.
    if (sliceTitle !== null) {
      try {
        const background = await auxProvider("background");
        if (background !== null) {
          const messages = sessionMessages(
            current.store.read(current.identity.chainId, 1, 100_000),
            sessionId,
          );
          const answerText = [...messages].reverse().find((m) => m.role === "assistant")?.text ?? "";
          const reply = await chat(
            background,
            [{ role: "user", content: titlePrompt(text, answerText) }],
            { maxTokens: 40 },
          );
          const generated = cleanGeneratedTitle(
            typeof reply.content === "string" ? reply.content : "",
          );
          const now = readSessions(current.store.read(current.identity.chainId, 1, 100_000));
          const info = now.sessions.find((entry) => entry.id === sessionId);
          if (generated !== null && info !== undefined && mayReplaceTitle(info.title, sliceTitle)) {
            const named = current.store.append(current.identity.chainId, {
              id: uuid(),
              node: current.identity.nodeId,
              type: "session_title",
              data: { session: sessionId, title: generated },
            });
            ctx.control?.broadcast({ t: "append", event: named });
            ctx.control?.sendState();
          }
        }
      } catch (error) {
        log(`title: generated title failed, keeping the slice: ${String(error)}`);
      }
    }
    // Distil at most three durable facts from the finished session. They
    // land in the review queue as candidates, synced but not remembered:
    // only the owner's approval applies one. A failed distil never breaks
    // the turn.
    try {
      const all = current.store.read(current.identity.chainId, 1, 100_000);
      const facts = await distilMemories(
        { session: sessionId, messages: sessionMessages(all, sessionId) },
        memoryKnownTexts(all),
        async (prompt) => {
          // Nobody reads this live, so the background slot does it when set.
          const background = await auxProvider("background");
          const answer = await chat(
            background ?? mainProviderConfig(ctx.settings),
            [{ role: "user", content: prompt }],
            { maxTokens: 300 },
          );
          return typeof answer.content === "string" ? answer.content : "";
        },
      );
      for (const fact of facts) {
        const event = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "memory",
          data: memoryCandidatePayload(fact, uuid()),
        });
        ctx.control?.broadcast({ t: "append", event });
      }
    } catch (error) {
      log(`memory: distil failed: ${String(error)}`);
    }
    // The turn is over and the lock is free: hand over the oldest queued
    // message. One at a time, in order; the strip updates as it leaves.
    const nextQueued = queueFor(sessionId).shift();
    if (nextQueued !== undefined) {
      broadcastQueue(sessionId);
      // Counted from the shift, not from the timer firing: between the two
      // the queue is empty and no pipeline is running, which must not read
      // as idle to a caller waiting on `turnsInFlight`.
      handoversPending += 1;
      setTimeout(() => {
        handoversPending -= 1;
        void runMessage(nextQueued, sessionId).catch((error: unknown) => log("queue: " + String(error)));
      }, 0);
    }
  };

  /**
   * Every turn starter — composer, regenerate, edit-branch, side question,
   * cron, webhook, queue handover — goes through here, and the count rises
   * synchronously on entry, before the first await. A reply frame sent just
   * before the call therefore never reaches a waiter ahead of the count.
   */
  const runMessage: Turns["runMessage"] = async (...args) => {
    pipelinesInFlight += 1;
    try {
      await runMessageBody(...args);
    } finally {
      pipelinesInFlight -= 1;
    }
  };

  /**
   * The owner's answer to a waiting question. False means the request id is no
   * longer waiting (it timed out), which the app shows as a refusal.
   */
  const answerOwner = (id: string, answer: string): boolean => {
    const pending = pendingAsks.get(id);
    if (pending === undefined) return false;
    pending.resolve(answer === "" ? null : answer);
    return true;
  };

  /**
   * Manual compaction. The preview does the summarising (background model,
   * plain digest when it fails — `condense` never throws) and holds the
   * result under an id; applying stores exactly that summary as a
   * `compaction` event, so what the owner read in the preview is what
   * later turns send. Nothing is deleted: the covered messages stay in
   * the chain and the transcript.
   */
  interface PendingCompaction {
    readonly session: string;
    readonly summary: string;
    readonly covers: number;
    readonly tokensBefore: number;
    readonly tokensAfter: number;
  }
  const pendingCompactions = new Map<string, PendingCompaction>();

  const summarise = async (older: readonly PlainMessage[]): Promise<string> =>
    condense(older, async (ask) => {
      const cheap = (await auxProvider("background")) ?? mainProviderConfig(ctx.settings);
      const reply = await chat(cheap, [{ role: "user", content: ask }], { maxTokens: 900 });
      return typeof reply.content === "string" ? reply.content : "";
    });

  const compactPreview = async (sessionId: string): Promise<CompactPreview> => {
    if (ctx.session === null) return { ok: false, error: "no chain yet" };
    if (ctx.activeTurn !== null) return { ok: false, error: "a turn is running; compact when it finishes" };
    const current = ctx.session;
    const events = current.store.read(current.identity.chainId, 1, 100_000);
    const messages: PlainMessage[] = sessionMessages(events, sessionId).map((message) => ({
      role: message.role,
      content: message.text,
    }));
    const previous = latestCompaction(events, sessionId);
    const plan = planCompaction(messages, previous?.covers ?? 0, previous?.summary ?? null);
    if (plan === null) {
      return { ok: false, error: "nothing to compact yet — this conversation is still short" };
    }
    // The previous summary folds into the new one, so compacting twice
    // loses nothing the first summary kept.
    const source: PlainMessage[] =
      previous === null
        ? plan.older
        : [{ role: "assistant", content: `[Summary of the conversation so far]\n${previous.summary}` }, ...plan.older];
    const summary = await summarise(source);
    if (summary.trim().length === 0) return { ok: false, error: "the summary came back empty" };
    const tokensAfter = tokensAfterCompaction(summary, plan.recent);
    const previewId = uuid();
    pendingCompactions.set(previewId, {
      session: sessionId,
      summary,
      covers: plan.covers,
      tokensBefore: plan.tokensBefore,
      tokensAfter,
    });
    // One live preview per conversation is enough; older ones are stale.
    for (const [id, pending] of pendingCompactions) {
      if (pending.session === sessionId && id !== previewId) pendingCompactions.delete(id);
    }
    return {
      ok: true,
      previewId,
      summary,
      summarised: plan.covers,
      kept: plan.recent.length,
      tokensBefore: plan.tokensBefore,
      tokensAfter,
    };
  };

  const compactApply = (sessionId: string, previewId: string): CompactApplied => {
    if (ctx.session === null) return { ok: false, error: "no chain yet" };
    if (ctx.activeTurn !== null) return { ok: false, error: "a turn is running; compact when it finishes" };
    const pending = pendingCompactions.get(previewId);
    if (pending === undefined || pending.session !== sessionId) {
      return { ok: false, error: "that preview is gone; preview the compaction again" };
    }
    pendingCompactions.delete(previewId);
    const current = ctx.session;
    const event = current.store.append(current.identity.chainId, {
      id: uuid(),
      node: current.identity.nodeId,
      type: "compaction",
      data: {
        session: sessionId,
        summary: pending.summary,
        covers: pending.covers,
        tokensBefore: pending.tokensBefore,
        tokensAfter: pending.tokensAfter,
      },
    });
    ctx.control?.broadcast({ t: "append", event });
    log(
      `compact: ${sessionId} summarised ${String(pending.covers)} messages ` +
        `(~${String(pending.tokensBefore)} -> ~${String(pending.tokensAfter)} tokens)`,
    );
    return {
      ok: true,
      covers: pending.covers,
      tokensBefore: pending.tokensBefore,
      tokensAfter: pending.tokensAfter,
    };
  };

  return {
    runMessage,
    resolveSession,
    startSession,
    openNewSession,
    toolsForTurn,
    answerApproval,
    answerOwner,
    clearPrompts: () => sessionPrompts.clear(),
    resetNewSessionIssued: () => newSessionIssued.clear(),
    forgetIssued: (id) => newSessionIssued.delete(id),
    queueFor,
    broadcastQueue,
    turnsInFlight: () => pipelinesInFlight + handoversPending,
    compactPreview,
    compactApply,
  };
}
