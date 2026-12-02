import { randomUUID as uuid } from "node:crypto";
import { readFile as readFileAsync } from "node:fs/promises";
import { join } from "node:path";
import type { Event } from "../protocol/types.js";
import { blobChunks, BlobSlate, hashBuffer } from "../workspace/blob.js";
import { diffWorkspace, scanWorkspace, type FileEntry } from "../workspace/scan.js";
import { applyWorkspaceEvent } from "../workspace/sync.js";
import type { DaemonContext } from "./context.js";

/** What the rest of the daemon asks of the workspace sync. */
export interface WorkspaceSync {
  /** First scan, then the quiet five-second loop that publishes local edits. */
  startWorkspaceLoop: () => Promise<void>;
  /** Replays every file event in the chain onto this disk, oldest first. */
  applyChainWorkspace: (root: string) => Promise<void>;
  /** A blob chunk arrived from a peer: keep it until the put points at it. */
  addBlob: (event: Event) => void;
  /** A workspace event arrived from a peer: write it out, keeping conflicts. */
  applyEvent: (event: Event) => void;
  /** A file was written through the app: tell the scanner its hash is known. */
  noteWritten: (path: string, hash: string, bytes: number) => void;
  /** The disk no longer matches the remembered index (a rewind): rescan. */
  forgetIndex: () => void;
}

/**
 * Files travel the same way the env does: as content in the chain, written
 * out on every device. The scan is what notices an edit, so nothing in the
 * app has to know a file changed.
 */
export function createWorkspaceSync(ctx: DaemonContext): WorkspaceSync {
  let workspaceKnown: Map<string, FileEntry> | null = null;
  let workspaceTimer: NodeJS.Timeout | null = null;
  /** Chunks that arrived, waiting for the put that points at them. */
  const blobSlate = new BlobSlate();
  let blobKnown: Map<string, FileEntry> = new Map();

  const publishWorkspace = async (): Promise<void> => {
    if (ctx.session === null) return;
    const current = ctx.session;
    const root = ctx.paths.syncedWorkspace;
    const scanned = await scanWorkspace(root);
    if (workspaceKnown === null) {
      workspaceKnown = scanned.files;
      blobKnown = new Map(scanned.blobs);
      return;
    }
    const before = workspaceKnown;
    const { puts, deletes } = diffWorkspace(before, scanned.files);
    for (const entry of puts) {
      const content = await readFileAsync(join(root, entry.path), "utf8");
      const base = before.get(entry.path)?.hash;
      current.store.append(current.identity.chainId, {
        id: uuid(),
        node: current.identity.nodeId,
        type: "workspace",
        data: { op: "put", path: entry.path, content, hash: entry.hash, ...(base !== undefined ? { base } : {}) },
      });
    }
    for (const path of deletes) {
      const gone = before.get(path)?.hash;
      current.store.append(current.identity.chainId, {
        id: uuid(),
        node: current.identity.nodeId,
        type: "workspace",
        data: { op: "delete", path, ...(gone !== undefined ? { base: gone } : {}) },
      });
    }
    // The blob channel: big or binary files travel as hashed chunks with the
    // put pointing at them, so sharing does not stop at the text cap.
    const { puts: blobPuts } = diffWorkspace(blobKnown, scanned.blobs);
    for (const entry of blobPuts) {
      const buffer = await readFileAsync(join(root, entry.path));
      const hash = hashBuffer(buffer);
      for (const part of blobChunks(buffer)) {
        const chunkEvent = current.store.append(current.identity.chainId, {
          id: uuid(),
          node: current.identity.nodeId,
          type: "blob",
          data: { hash, path: entry.path, ...part },
        });
        ctx.control?.broadcast({ t: "append", event: chunkEvent });
      }
      const putEvent = current.store.append(current.identity.chainId, {
        id: uuid(),
        node: current.identity.nodeId,
        type: "workspace",
        data: { op: "put", path: entry.path, blobHash: hash, bytes: buffer.length },
      });
      ctx.control?.broadcast({ t: "append", event: putEvent });
    }
    blobKnown = new Map(scanned.blobs);
    workspaceKnown = scanned.files;
  };

  const applyChainWorkspace = async (root: string): Promise<void> => {
    if (ctx.session === null) return;
    const events = ctx.session.store.read(ctx.session.identity.chainId, 1, 100_000);
    const slate = new BlobSlate();
    for (const event of events) {
      if (event.type === "blob") slate.add(event);
    }
    for (const event of events) {
      if (event.type !== "workspace") continue;
      await applyWorkspaceEvent(root, event as never, slate);
    }
  };

  /** What the chain already says each file is, so a first scan does not repeat it. */
  const chainWorkspaceIndex = (): Map<string, FileEntry> => {
    const index = new Map<string, FileEntry>();
    for (const [path, entry] of chainBlobIndex()) index.set(path, entry);
    if (ctx.session === null) return index;
    for (const event of ctx.session.store.read(ctx.session.identity.chainId, 1, 100_000)) {
      if (event.type !== "workspace") continue;
      const data = event.data as { op?: unknown; path?: unknown; hash?: unknown; blobHash?: unknown };
      if (typeof data.path !== "string") continue;
      if (data.op === "delete") index.delete(data.path);
      else if (typeof data.hash === "string") index.set(data.path, { path: data.path, hash: data.hash, bytes: 0 });
      else if (typeof data.blobHash === "string") index.set(data.path, { path: data.path, hash: data.blobHash, bytes: 0 });
    }
    return index;
  };

  /** What the chain already says each blob file is, keyed the same way. */
  const chainBlobIndex = (): Map<string, FileEntry> => {
    const index = new Map<string, FileEntry>();
    if (ctx.session === null) return index;
    for (const event of ctx.session.store.read(ctx.session.identity.chainId, 1, 100_000)) {
      if (event.type !== "workspace") continue;
      const data = event.data as { op?: unknown; path?: unknown; blobHash?: unknown };
      if (typeof data.path !== "string") continue;
      if (data.op === "delete") index.delete(data.path);
      else if (typeof data.blobHash === "string") index.set(data.path, { path: data.path, hash: data.blobHash, bytes: 0 });
    }
    return index;
  };

  const startWorkspaceLoop = async (): Promise<void> => {
    if (ctx.session === null) return;
    if (workspaceKnown === null) workspaceKnown = chainWorkspaceIndex();
    if (blobKnown.size === 0) blobKnown = chainBlobIndex();
    await publishWorkspace().catch((error: unknown) => ctx.log("workspace: " + String(error)));
    if (workspaceTimer !== null) return;
    workspaceTimer = setInterval(() => {
      void publishWorkspace().catch((error: unknown) => ctx.log("workspace: " + String(error)));
    }, 5_000);
    workspaceTimer.unref();
  };

  return {
    startWorkspaceLoop,
    applyChainWorkspace,
    addBlob: (event) => {
      blobSlate.add(event);
    },
    applyEvent: (event) => {
      void applyWorkspaceEvent(ctx.paths.syncedWorkspace, event as never, blobSlate)
        .then((outcome) => {
          if (outcome.kind === "conflict") {
            ctx.log(`workspace: conflict on ${outcome.path}, both versions kept`);
          }
        })
        .catch((error: unknown) => ctx.log("workspace: " + String(error)));
    },
    noteWritten: (path, hash, bytes) => {
      workspaceKnown?.set(path, { path, hash, bytes });
    },
    forgetIndex: () => {
      workspaceKnown = null;
    },
  };
}
