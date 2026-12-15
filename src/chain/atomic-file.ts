/**
 * Atomic file writes for the files data safety depends on: exports, backups,
 * config recovery, the schedule file.
 *
 * A reader sees either the old file or the new one, never a half-written
 * one: the bytes land in a temp file in the same directory, are fsynced,
 * and are renamed over the target. A crash mid-write leaves a `.tmp` file
 * next to an intact target — the recovery sweep quarantines those, it never
 * has to guess whether the target is whole.
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { chmod, mkdir, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** The temp name a partial write leaves behind; the sweep looks for `.tmp`. */
export function tempPathFor(file: string): string {
  return join(
    dirname(file),
    `.${basename(file)}.${String(process.pid)}.${randomBytes(6).toString("hex")}.tmp`,
  );
}

/** Synchronous atomic write. `mode` is applied to the temp file and target. */
export function writeFileAtomicSync(
  file: string,
  data: string | Buffer,
  mode = 0o600,
): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = tempPathFor(file);
  let renamed = false;
  try {
    const handle = openSync(temp, "wx", mode);
    try {
      // writeSync may write fewer bytes than asked (a full disk, a size
      // limit): loop until every byte is out or the write fails. Ignoring
      // the count renamed a truncated temp over the intact target.
      const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      let written = 0;
      while (written < bytes.length) {
        const count = writeSync(handle, bytes, written, bytes.length - written);
        if (count <= 0) throw new Error(`atomic write to ${file} made no progress`);
        written += count;
      }
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    chmodSync(temp, mode);
    renameSync(temp, file);
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        rmSync(temp, { force: true });
      } catch {
        // Cleanup must not mask the write failure that got us here; the
        // recovery sweep quarantines a leftover .tmp.
      }
    }
  }
}

/** Asynchronous atomic write, same contract as the synchronous one. */
export async function writeFileAtomic(
  file: string,
  data: string | Buffer,
  mode = 0o600,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = tempPathFor(file);
  let renamed = false;
  try {
    const handle = await open(temp, "wx", mode);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(temp, mode);
    await rename(temp, file);
    renamed = true;
  } finally {
    if (!renamed) await unlink(temp).catch(() => undefined);
  }
}
