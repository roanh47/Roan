import { randomUUID as uuid } from "node:crypto";
import { foldMemoryMd, writeMemoryMd } from "../context/memory-md.js";
import {
  MAX_FACT_CHARS,
  foldMemoryCandidates,
  memoryDecisionPayload,
  pendingMemoryCandidates,
} from "../memory/fold.js";
import type { DaemonContext } from "./context.js";

/**
 * The memory review queue frames. Candidates live in the chain, so the
 * queue is the same on every device; deciding appends a decision event,
 * broadcasts it, and refolds MEMORY.md. Approval may carry edited text —
 * the edit is validated here and is what lands.
 */

export interface MemoryFrameDeps {
  readonly ctx: DaemonContext;
  readonly clearPrompts: () => void;
}

export const MEMORY_FRAME_KINDS: ReadonlySet<string> = new Set(["memory_review", "memory_decide"]);

function queue(deps: MemoryFrameDeps): Record<string, unknown> {
  const current = deps.ctx.session;
  if (current === null) return { ok: true, pending: [], decided: [], synced: false };
  const events = current.store.read(current.identity.chainId, 1, 100_000);
  const all = foldMemoryCandidates(events);
  return {
    ok: true,
    synced: true,
    pending: pendingMemoryCandidates(events),
    // The newest few decisions, so the screen can show what was settled.
    decided: all.filter((candidate) => candidate.status !== "pending").slice(-10).reverse(),
  };
}

export async function handleMemoryFrame(
  kind: string,
  data: Record<string, unknown>,
  deps: MemoryFrameDeps,
): Promise<Record<string, unknown> | null> {
  if (!MEMORY_FRAME_KINDS.has(kind)) return null;
  if (kind === "memory_review") return queue(deps);

  const current = deps.ctx.session;
  const id = typeof data["id"] === "string" ? data["id"].trim() : "";
  const decision = data["decision"] === "approved" || data["decision"] === "rejected" ? data["decision"] : null;
  if (current === null || id.length === 0 || decision === null) {
    return { ok: false, error: "no chain, or memory_decide needs an id and a decision" };
  }
  const events = current.store.read(current.identity.chainId, 1, 100_000);
  const candidate = foldMemoryCandidates(events).find((entry) => entry.id === id);
  if (candidate === undefined || candidate.status !== "pending") {
    return { ...queue(deps), ok: false, error: "that memory is not waiting for an answer" };
  }
  let edited: string | undefined;
  if (decision === "approved" && data["text"] !== undefined) {
    edited = typeof data["text"] === "string" ? data["text"].replace(/\s+/g, " ").trim() : "";
    if (edited.length === 0 || edited.length > MAX_FACT_CHARS) {
      return { ok: false, error: `an approved memory is one sentence of at most ${String(MAX_FACT_CHARS)} characters` };
    }
    if (edited === candidate.text) edited = undefined;
  }
  const event = current.store.append(current.identity.chainId, {
    id: uuid(),
    node: current.identity.nodeId,
    type: "memory",
    data: memoryDecisionPayload(id, decision, edited),
  });
  deps.ctx.control?.broadcast({ t: "append", event });
  if (decision === "approved") {
    await writeMemoryMd(
      deps.ctx.paths.home,
      foldMemoryMd(current.store.read(current.identity.chainId, 1, 100_000)),
    );
    deps.clearPrompts();
  }
  return { ...queue(deps), decidedId: id, decision };
}
