import { randomUUID } from "node:crypto";
import type { EventStore } from "../chain/store.js";
import type { Event } from "../protocol/types.js";
import type { Tool, ToolContext } from "../types.js";
import { describeNodes, findNode, type NodeInfo } from "../chain/nodes.js";
import { probe } from "./discovery.js";
import { claimRequest, decideRoute, releaseRequest } from "./relay-mesh.js";
import { guardTool } from "../tools/guard.js";
import { defaultPolicy, type Policy } from "../tools/policy.js";
import type { AuditLog } from "../safety/audit-log.js";
import type { Limiter } from "../safety/rate-limit.js";
import type { EditingSettings } from "../tools/editing.js";

/**
 * Doing something on another machine — without turning the agent into a remote.
 *
 * Every device still runs its own turns against its own copy of the chain. This
 * adds one narrow thing: a turn on this machine may ask another node in the
 * chain to run one tool, and wait for the answer. The request and the answer
 * are chain events, so they survive a disconnect: if the other machine is off,
 * the request is simply still there when it comes back.
 *
 * Only tools on the allow list can travel. `run_shell` is on it because that is
 * the point — but it means the machine that executes is trusting the chain, and
 * the chain is only as closed as its peers.
 */
export const DELEGABLE_TOOLS: ReadonlySet<string> = new Set([
  "read_file",
  "write_file",
  "list_dir",
  "run_shell",
  "stat",
  "hash",
]);

export interface DelegationRequest {
  readonly requestId: string;
  readonly from: string;
  readonly target: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

function isDelegation(data: unknown): DelegationRequest | null {
  if (typeof data !== "object" || data === null) return null;
  const value = data as Record<string, unknown>;
  if (value["delegated"] !== true) return null;
  const requestId = value["requestId"];
  const target = value["target"];
  const tool = value["tool"];
  const from = value["from"];
  const args = value["args"];
  if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > 128) return null;
  if (typeof target !== "string" || target.length === 0) return null;
  if (typeof tool !== "string" || typeof from !== "string" || from.length === 0) return null;
  if (typeof args !== "object" || args === null || Array.isArray(args)) return null;
  return { requestId, from, target, tool, args: args as Record<string, unknown> };
}

/** A request this node should carry out: it names us and is not our own. */
export function delegationFor(event: Event, node: string): DelegationRequest | null {
  if (event.type !== "tool_call") return null;
  const request = isDelegation(event.data);
  if (request === null) return null;
  if (request.target !== node || request.from === node) return null;
  // The claimed sender must be the event's actual sender: a peer may
  // not attribute a delegation (and its audit trail) to another node.
  if (event.node !== request.from) return null;
  return request;
}

export interface RelayOptions {
  readonly store: EventStore;
  readonly chain: string;
  readonly node: string;
  readonly tools: readonly Tool[];
  readonly cwd: string;
  readonly timeoutMs?: number;
  readonly log?: (message: string) => void;
  /** This device's owner policy, re-checked here on the executor. */
  readonly policy?: Policy | null;
  /** The owner's editing rules, re-checked here on the executor. */
  readonly editing?: EditingSettings;
  /** This device's full-disk setting, so path checks match local calls. */
  readonly fullDisk?: boolean;
  readonly audit?: AuditLog;
  readonly limiter?: Limiter;
  /**
   * Nodes this device currently holds a live peer link to. A partial mesh
   * (A–B, B–C, no A–C) still carries a delegation: the request is a chain
   * event, replication is transitive, and the answer comes back the same
   * way. So a failed direct probe is not a refusal while any mesh link
   * is up — only a device with no path at all is refused up front.
   */
  readonly meshPeers?: () => readonly string[];
  /** Direct-reachability probe; injectable so tests need no network. */
  readonly probeNode?: (host: string, port: number) => Promise<boolean>;
}

/**
 * The policy a relayed call is judged by on the machine that executes it.
 *
 * Nobody is sitting at this device to answer an approval question, so an
 * `ask` cannot mean what it means locally. The delegation itself is the
 * consent for ordinary work — the owner was asked at the origin for
 * anything dangerous — so `ask` becomes `allow` here, while every hard
 * refusal survives: a policy `deny`, a path outside the workspace, a
 * dangerous shell line and secret-looking content are all refused by the
 * guard (its question is answered "deny" below). A peer that bypasses the
 * origin's guard therefore gains nothing the origin would have refused.
 */
function executorPolicy(options: RelayOptions): Policy {
  const base = options.policy ?? defaultPolicy(options.cwd, { fullDisk: options.fullDisk === true });
  const tools: Record<string, Policy["tools"][string]> = {};
  for (const [name, decision] of Object.entries(base.tools)) {
    tools[name] = decision === "ask" ? "allow" : decision;
  }
  for (const name of DELEGABLE_TOOLS) if (!(name in tools)) tools[name] = "allow";
  return { ...base, tools, workspace: options.cwd };
}

/** Runs a request that came from another node and answers in the chain. */

function alreadyAnswered(
  options: RelayOptions,
  requestId: string,
  target: string,
): boolean {
  // Only the addressed node's own result counts (the same binding
  // callNode applies): a third peer that saw the request id may not
  // "answer" it to block the real execution. The lookup is a containing
  // search, not a 100,000-event scan: past that many events the old scan
  // missed the answer and a replayed request ran the tool a second time.
  const needle = requestId.toLowerCase();
  const candidates = /^[a-z0-9-]+$/.test(needle)
    ? options.store.readContaining(options.chain, needle, 1, 100)
    : options.store.readTypes(options.chain, ["tool_result"]);
  return candidates.some((event) => {
    if (event.type !== "tool_result" || event.node !== target) return false;
    const data = event.data as Record<string, unknown> | null;
    return data !== null && data["requestId"] === requestId;
  });
}

export async function serveDelegation(
  options: RelayOptions,
  event: Event,
): Promise<boolean> {
  const request = delegationFor(event, options.node);
  if (request === null) return false;
  const log = options.log ?? (() => undefined);
  const claimed = claimRequest(options.store, request.requestId);
  try {
    if (!claimed || alreadyAnswered(options, request.requestId, request.target)) {
      log(`relay: ${request.tool} from ${request.from} already served; not running it twice`);
      return true;
    }
    return await serveOnce(options, request, log);
  } catch (error) {
    // Serving is called from the replication handler: a store failure
    // here (full disk, closed store) is logged and contained, never
    // thrown back into the socket path. The request stays in the chain.
    log(
      `relay: serving ${request.tool} from ${request.from} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return true;
  } finally {
    if (claimed) releaseRequest(options.store, request.requestId);
  }
}

async function serveOnce(
  options: RelayOptions,
  request: DelegationRequest,
  log: (message: string) => void,
): Promise<boolean> {

  const tool = options.tools.find((candidate) => candidate.name === request.tool);
  if (tool === undefined || !DELEGABLE_TOOLS.has(request.tool)) {
    log(`relay: refused ${request.tool} from ${request.from}`);
    appendResult(options, request, false, `tool "${request.tool}" is not delegable`);
    return true;
  }

  const context: ToolContext = { cwd: options.cwd };
  // The same guard a local call passes, re-run here: the chain is trusted,
  // but a request in it is not proof the origin judged it.
  const guarded = guardTool(tool, {
    ask: false,
    askPermission: async () => "deny",
    policy: executorPolicy(options),
    ...(options.audit === undefined ? {} : { audit: options.audit }),
    ...(options.limiter === undefined ? {} : { limiter: options.limiter }),
    ...(options.editing === undefined ? {} : { editing: options.editing }),
    onAudit: (entry) =>
      log(`audit: #${String(entry.seq)} ${entry.tool} ${entry.decision} ${entry.reason} (relayed from ${request.from})`),
  });
  try {
    const output = await guarded.run(request.args, context);
    appendResult(options, request, true, output);
    log(`relay: ran ${request.tool} for ${request.from}`);
  } catch (error) {
    appendResult(options, request, false, error instanceof Error ? error.message : String(error));
    log(`relay: ${request.tool} failed for ${request.from}`);
  }
  return true;
}

function appendResult(
  options: RelayOptions,
  request: DelegationRequest,
  ok: boolean,
  output: string,
): void {
  try {
    options.store.append(options.chain, {
    id: randomUUID(),
    node: options.node,
    type: "tool_result",
    data: {
      delegated: true,
      requestId: request.requestId,
      from: request.from,
      target: request.target,
      tool: request.tool,
      ok,
      output,
    },
    });
  } catch (error) {
    // A full disk while answering must not escape into the replication
    // handler that delivered the request. The requester times out by
    // name; the request stays in the chain for a later retry.
    options.log?.(
      `relay: could not record the result for ${request.tool}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Asks another node to run one tool and waits for its answer.
 *
 * Polling the local store rather than holding a socket open is deliberate: the
 * answer may arrive on a different connection than the one that exists now, and
 * a chain that already keeps every event makes a second delivery path pointless.
 */
export async function callNode(
  options: RelayOptions,
  target: string,
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<string> {
  if (target === options.node) throw new Error("that is this machine; call the tool directly");
  if (!DELEGABLE_TOOLS.has(tool)) {
    throw new Error(
      `"${tool}" cannot be run on another machine; allowed: ${[...DELEGABLE_TOOLS].join(", ")}`,
    );
  }

  const requestId = randomUUID();
  const sent = options.store.append(options.chain, {
    id: randomUUID(),
    node: options.node,
    type: "tool_call",
    data: { delegated: true, requestId, from: options.node, target, tool, args },
  });

  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  // Scan from the request itself: a fast executor (or a short mesh path)
  // can land the answer before the first poll, and starting at the head
  // read after the append would step over it and wait out the timeout.
  let scanned = Math.max(0, sent.seq - 1);

  while (Date.now() < deadline) {
    // The owner stopping the turn stops the wait too: a peer that
    // disconnected mid-turn must not hold the turn for the full timeout.
    // The request stays in the chain; a late answer still lands there.
    if (signal?.aborted === true) {
      const error = new Error(`stopped waiting for ${target} to run ${tool}`);
      error.name = "AbortError";
      throw error;
    }
    await sleep(250);
    const now = options.store.head(options.chain);
    if (now <= scanned) continue;
    const batch = options.store.read(options.chain, scanned + 1, Math.min(now - scanned, 200));
    // Advance past the last seq actually read, not by count and not to
    // the head: a hole in a damaged chain would make a count-based cursor
    // re-read the same batch for ever, and a head jump could skip the
    // answer in the part between batches.
    const last = batch[batch.length - 1];
    if (last !== undefined) scanned = Math.max(scanned, last.seq);
    for (const event of batch) {
      if (event.type !== "tool_result") continue;
      const data = event.data as Record<string, unknown> | null;
      if (data === null || data["requestId"] !== requestId) continue;
      // Only the addressed node's own result counts; another peer that
      // saw the request id in the chain may not answer in its name.
      if (event.node !== target) continue;
      const ok = data["ok"] === true;
      const output = typeof data["output"] === "string" ? data["output"] : "";
      if (!ok) throw new Error(`${target} could not run ${tool}: ${output}`);
      return output;
    }
  }
  throw new Error(`${target} did not answer ${tool} within the wait; the request is still in the chain`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The tool the agent calls. One entry point, with the node named explicitly. */
export function createRunOnNodeTool(options: RelayOptions, nodes: () => readonly NodeInfo[]): Tool {
  return {
    name: "run_on_node",
    description:
      "Run one tool on another machine in this chain (run_shell, read_file, write_file, list_dir). " +
      "Use it when the work belongs on that machine, not on this one. " +
      "Name the machine the way a person would, for example Roans-Server; the address is looked up in " +
      "the chain and probed before anything is sent.",
    parameters: {
      type: "object",
      properties: {
        node: { type: "string", description: "Which machine: its name, its address, or its node id" },
        tool: { type: "string", description: "Tool to run there" },
        args: { type: "object", description: "Arguments for that tool" },
      },
      required: ["node", "tool"],
    },
    async run(args, context) {
      const wanted = String(args["node"] ?? "");
      const tool = String(args["tool"] ?? "");
      const inner = typeof args["args"] === "object" && args["args"] !== null ? (args["args"] as Record<string, unknown>) : {};
      const known = nodes();
      if (wanted.length === 0) throw new Error(`node is required; in this chain: ${describeNodes(known)}`);
      const target = findNode(known, wanted);
      if (target === null) {
        throw new Error(`no machine called "${wanted}" in this chain; known: ${describeNodes(known)}`);
      }
      if (target.node === options.node) throw new Error(`${target.name} is this machine; call the tool directly`);
      const mesh = options.meshPeers?.() ?? [];
      const directReachable =
        target.host.length === 0
          ? null
          : await (options.probeNode ?? probe)(target.host, target.port);
      const route = decideRoute({
        targetName: target.name,
        host: target.host,
        port: target.port,
        directReachable,
        meshPeers: mesh,
      });
      if (route.kind === "unreachable") throw new Error(route.reason);
      if (route.kind === "mesh") {
        options.log?.(
          `relay: ${target.name} not directly reachable; sending ${tool} through the mesh (${route.via.join(", ")})`,
        );
      }
      return callNode(options, target.node, tool, inner, context?.signal);
    },
  };
}
