/**
 * The shared workspace as it was at one point in the chain.
 *
 * Files travel as chain events (`workspace` puts/deletes, with `blob` chunks
 * for big or binary files), so the history already contains every state a
 * checkpoint could mean. This module reconstructs the file set at a given
 * sequence number and can write it back onto a disk — that is what "rewind"
 * means for files: the conversation opens a new chat from that point, and the
 * shared workspace looks the way it did there.
 *
 * Append-only stays true: restoring writes *new* file events when the sync
 * loop next scans, so every device converges on the restored content instead
 * of quietly rewriting history.
 */

import { mkdir, readdir, rmdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import { BlobSlate } from "./blob.js";

/** The parts of a chain event this module reads. */
export interface WorkspaceEventLike {
  readonly seq: number;
  readonly type: string;
  readonly data: unknown;
}

export interface WorkspaceFile {
  readonly path: string;
  /** Text content for a plain put. */
  readonly content?: string;
  /** Blob id for a binary put; the chunks are in the same range. */
  readonly blobHash?: string;
}

/**
 * The file set at `until`: newest op per path, with ops after the checkpoint
 * ignored. Deletions remove the path, so the map is exactly "what exists".
 */
export function workspaceAt(events: readonly WorkspaceEventLike[], until: number): Map<string, WorkspaceFile> {
  const files = new Map<string, WorkspaceFile>();
  const ordered = [...events].filter((event) => event.seq <= until).sort((a, b) => a.seq - b.seq);
  for (const event of ordered) {
    if (event.type !== "workspace") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) continue;
    const record = data as Record<string, unknown>;
    const path = record["path"];
    if (typeof path !== "string" || path.length === 0) continue;
    if (record["op"] === "delete") {
      files.delete(path);
      continue;
    }
    const content = record["content"];
    const blobHash = record["blobHash"];
    if (typeof content === "string") files.set(path, { path, content });
    else if (typeof blobHash === "string") files.set(path, { path, blobHash });
  }
  return files;
}

/** The blob chunks up to `until`, so the puts in the same range can resolve. */
export function blobsAt(events: readonly WorkspaceEventLike[], until: number): BlobSlate {
  const slate = new BlobSlate();
  for (const event of [...events].filter((entry) => entry.seq <= until).sort((a, b) => a.seq - b.seq)) {
    if (event.type === "blob") slate.add(event as never);
  }
  return slate;
}

async function filesUnder(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) found.push(relative(root, full).split("\\").join("/"));
    }
  };
  await walk(root);
  return found;
}

/** Removes directories that no longer hold anything, deepest first. */
async function pruneEmptyDirs(root: string): Promise<void> {
  const walk = async (dir: string): Promise<boolean> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    let empty = true;
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const gone = await walk(join(dir, entry.name));
        if (!gone) empty = false;
      } else empty = false;
    }
    if (!empty || dir === root) return false;
    try {
      await rmdir(dir);
      return true;
    } catch {
      return false;
    }
  };
  await walk(root);
}

export interface RestoreOutcome {
  readonly written: number;
  /** Files that existed after the checkpoint and are gone at it. */
  readonly removed: number;
  /** Paths the snapshot names but whose bytes are missing from the chain. */
  readonly skipped: readonly string[];
}

/**
 * Writes the workspace state at `until` onto `root`.
 *
 * Text puts are written as they are; a binary put is resolved from the blob
 * chunks in the same range (a missing chunk skips the file rather than writing
 * a half file). Files on disk that the snapshot does not contain are removed,
 * because "the workspace at that point" includes what was not there.
 */
export async function restoreWorkspaceAt(
  root: string,
  events: readonly WorkspaceEventLike[],
  until: number,
): Promise<RestoreOutcome> {
  const wanted = workspaceAt(events, until);
  const blobs = blobsAt(events, until);
  const skipped: string[] = [];
  let written = 0;

  for (const file of wanted.values()) {
    let bytes: Buffer | null = null;
    if (file.content !== undefined) bytes = Buffer.from(file.content, "utf8");
    else if (file.blobHash !== undefined) bytes = blobs.get(file.blobHash);
    if (bytes === null) {
      skipped.push(file.path);
      continue;
    }
    const target = join(root, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    written += 1;
  }

  let removed = 0;
  for (const path of await filesUnder(root)) {
    if (wanted.has(path)) continue;
    await rm(join(root, path), { force: true });
    removed += 1;
  }
  await pruneEmptyDirs(root);

  return { written, removed, skipped };
}
