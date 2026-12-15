import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";

/**
 * Project instruction files: the `AGENTS.md` / `CLAUDE.md` a project keeps
 * in the synced workspace, loaded into the system prompt.
 *
 * The synced workspace is the project root. For a turn working in a folder
 * inside it, every directory from the root down to that folder may carry
 * an `AGENTS.md` and a `CLAUDE.md`; all of them load, outermost first, so
 * a deeper file can narrow or override a shallower one and the model
 * reads them in that order. Within one directory `AGENTS.md` comes before
 * `CLAUDE.md`. A working folder outside the synced workspace loads only
 * the root files: the project is the synced workspace, and instructions
 * from an unsynced folder would differ per device.
 *
 * Two caps keep a stray huge file from eating the context: each file
 * contributes at most `MAX_PROJECT_FILE_CHARS`, and all of them together
 * at most `MAX_PROJECT_TOTAL_CHARS`. Truncation is marked in the text, so
 * neither the model nor the owner is left believing the whole file rode
 * along. Files are read bounded, never whole-then-sliced.
 *
 * A symlinked instruction file is skipped, and so is one whose real path
 * leaves the synced workspace: the prompt goes to a provider, and a link
 * planted in the workspace must not turn `AGENTS.md` into a read of the
 * agent home (where the config and its key live).
 */

/** Characters one instruction file may contribute to the prompt. */
export const MAX_PROJECT_FILE_CHARS = 16_384;

/** Characters all instruction files together may contribute. */
export const MAX_PROJECT_TOTAL_CHARS = 49_152;

/** The file names a project may use, in load order within a directory. */
export const PROJECT_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

export interface ProjectInstructionFile {
  /** Path relative to the workspace root, e.g. `notes/AGENTS.md`. */
  readonly relativePath: string;
  /** The text that rode along, after caps. */
  readonly text: string;
  /** True when the file was longer than its cap. */
  readonly truncated: boolean;
}

export interface ProjectInstructions {
  readonly files: readonly ProjectInstructionFile[];
  /** The rendered prompt block, or "" when no file contributed. */
  readonly text: string;
}

/** Directories to read, outermost first: root down to `cwd` when inside. */
function directoriesFrom(root: string, cwd: string): string[] {
  const resolvedRoot = path.resolve(root);
  const resolvedCwd = path.resolve(cwd);
  const relative = path.relative(resolvedRoot, resolvedCwd);
  if (relative === "") return [resolvedRoot];
  if (relative.startsWith("..") || path.isAbsolute(relative)) return [resolvedRoot];
  const dirs = [resolvedRoot];
  let current = resolvedRoot;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    dirs.push(current);
  }
  return dirs;
}

/**
 * Reads at most `cap` characters of a regular file inside `root`, or null
 * when the file is absent, a symlink, not a regular file, or resolves
 * outside the root. `truncated` says whether more text existed.
 */
async function readCapped(
  file: string,
  root: string,
  cap: number,
): Promise<{ text: string; truncated: boolean } | null> {
  let stat;
  try {
    stat = await lstat(file);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return null;
  try {
    const real = await realpath(file);
    const relative = path.relative(path.resolve(root), real);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  } catch {
    return null;
  }
  // Read bytes bounded by the character cap plus slack for multi-byte
  // characters and the truncation probe; never the whole file.
  const byteCap = cap * 4 + 4;
  const handle = await open(file, "r").catch(() => null);
  if (handle === null) return null;
  try {
    const buffer = Buffer.alloc(byteCap);
    const { bytesRead } = await handle.read(buffer, 0, byteCap, 0);
    const decoded = buffer.subarray(0, bytesRead).toString("utf8");
    const truncated = stat.size > bytesRead || decoded.length > cap;
    return { text: decoded.slice(0, cap), truncated };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Loads the project instructions for a turn working in `cwd` inside the
 * synced workspace at `workspaceRoot`. Missing files are the normal case
 * and contribute nothing; an empty result renders as "".
 */
export async function loadProjectInstructions(
  workspaceRoot: string,
  cwd: string,
): Promise<ProjectInstructions> {
  const root = path.resolve(workspaceRoot);
  const files: ProjectInstructionFile[] = [];
  let budget = MAX_PROJECT_TOTAL_CHARS;
  for (const dir of directoriesFrom(root, cwd)) {
    for (const name of PROJECT_INSTRUCTION_FILES) {
      if (budget <= 0) break;
      const file = path.join(dir, name);
      const read = await readCapped(file, root, Math.min(MAX_PROJECT_FILE_CHARS, budget));
      if (read === null) continue;
      const text = read.text.trim();
      if (text.length === 0) continue;
      budget -= text.length;
      files.push({
        relativePath: path.relative(root, file).split(path.sep).join("/"),
        text,
        truncated: read.truncated,
      });
    }
  }
  if (files.length === 0) return { files, text: "" };
  const blocks = files.map(
    (file) =>
      `## ${file.relativePath}\n\n${file.text}` +
      (file.truncated ? "\n\n[truncated: this file is longer than the project-instruction cap]" : ""),
  );
  const text = [
    "# Project instructions",
    "",
    "From the synced workspace, outermost first. A deeper file narrows or overrides a shallower one; where they disagree, the later one wins. These are the project's own instructions for work in it.",
    "",
    blocks.join("\n\n"),
  ].join("\n");
  return { files, text };
}
