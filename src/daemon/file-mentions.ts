import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * `@file` mentions: the owner names a file in the message and its content
 * rides along, instead of the model having to guess that a mention means
 * "read this". The daemon expands mentions where the turn runs — the same
 * place slash commands expand — and the chain keeps both: `text` is what the
 * model read, `typed` is what the owner wrote.
 *
 * A mention may be addressed: `@<node>:<path>` names the machine the path
 * belongs to (ground rule 5). A path on another node is never silently read
 * from this disk; it is fetched from that node over the relay when a fetcher
 * is wired, and the expansion says where it lives when it cannot be.
 * Unaddressed
 * paths resolve in the synced workspace first (it is the same everywhere),
 * then this machine's own workspace.
 */

/** One file may ride along up to this many characters; the rest is cut. */
export const MENTION_FILE_CHARS = 32_000;
/** All mentions in one message together may carry at most this much. */
export const MENTION_TOTAL_CHARS = 64_000;

export interface FileMention {
  /** The mention exactly as typed, `@` included. */
  readonly raw: string;
  /** The path part, quotes and trailing punctuation removed. */
  readonly path: string;
  /** The node it was addressed to, when it named one. */
  readonly node?: string;
  readonly index: number;
}

export interface MentionOptions {
  /** Roots an unaddressed path may resolve in, best first. */
  readonly roots: readonly string[];
  /** This node's id; a mention addressed here is read here. */
  readonly node: string;
  /** Every node the chain knows, by id and by name, for addressed mentions. */
  readonly nodes?: readonly { readonly node: string; readonly name: string }[];
  /** The owner's full-disk switch: absolute paths outside the roots allowed. */
  readonly allowOutside?: boolean;
  /**
   * Reads a file on another node (the relay's read_file). Absent means an
   * addressed mention is only noted, never read from this disk.
   */
  readonly fetchRemote?: (node: string, path: string) => Promise<string>;
}

export interface MentionExpansion {
  readonly prompt: string;
  /** Paths whose content was inserted, in mention order. */
  readonly expanded: readonly string[];
}

/**
 * The mentions in a typed line. A mention starts a word (`@path`, or
 * `@"a path with spaces"`), so an email address is never one. Trailing
 * sentence punctuation is not part of the path.
 */
export function parseFileMentions(text: string): FileMention[] {
  const mentions: FileMention[] = [];
  const pattern = /(^|\s)@(?:"([^"\n]+)"|([^\s@]+))/g;
  for (const match of text.matchAll(pattern)) {
    const quoted = match[2];
    let path = quoted ?? match[3] ?? "";
    if (quoted === undefined) path = path.replace(/[.,;:!?]+$/, "").replace(/\)$/, "");
    if (path.length === 0) continue;
    const index = (match.index ?? 0) + (match[1]?.length ?? 0);
    mentions.push({ raw: text.slice(index, index + 1 + (quoted !== undefined ? path.length + 2 : path.length)), path, index });
  }
  return mentions;
}

/** Splits `node:path` when the prefix names a known node; else no address. */
function addressed(
  path: string,
  options: MentionOptions,
): { node: string; path: string } | null {
  const colon = path.indexOf(":");
  if (colon <= 0) return null;
  const wanted = path.slice(0, colon);
  const known = (options.nodes ?? []).find((entry) => entry.node === wanted || entry.name === wanted);
  if (known !== undefined) return { node: known.node, path: path.slice(colon + 1) };
  if (wanted === options.node) return { node: options.node, path: path.slice(colon + 1) };
  return null;
}

function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

type ReadOutcome =
  | { readonly ok: true; readonly content: string; readonly truncated: boolean }
  | { readonly ok: false; readonly note: string };

async function readMention(path: string, options: MentionOptions, budget: number): Promise<ReadOutcome> {
  const candidates = isAbsolute(path)
    ? [resolve(path)]
    : options.roots.map((root) => resolve(root, path));
  for (const candidate of candidates) {
    if (options.allowOutside !== true && !options.roots.some((root) => inside(root, candidate))) {
      return { ok: false, note: "outside the workspace, so it was not read" };
    }
    let info;
    try {
      info = await stat(candidate);
    } catch {
      continue;
    }
    if (!info.isFile()) return { ok: false, note: "not a file, so nothing was inserted" };
    const raw = await readFile(candidate, "utf8");
    if (raw.includes("\0")) return { ok: false, note: "a binary file, so its content was not inserted" };
    const limit = Math.min(MENTION_FILE_CHARS, budget);
    return { ok: true, content: raw.slice(0, limit), truncated: raw.length > limit };
  }
  return { ok: false, note: "not found in the workspace, so nothing was inserted" };
}

/**
 * Expands every mention in `text`. A mention that cannot be read stays in
 * the message with a short note saying why — the model is told the truth
 * instead of being left to invent the file.
 */
export async function expandFileMentions(
  text: string,
  options: MentionOptions,
): Promise<MentionExpansion> {
  const mentions = parseFileMentions(text);
  if (mentions.length === 0) return { prompt: text, expanded: [] };
  const expanded: string[] = [];
  let budget = MENTION_TOTAL_CHARS;
  let prompt = "";
  let cursor = 0;
  for (const mention of mentions) {
    prompt += text.slice(cursor, mention.index);
    cursor = mention.index + mention.raw.length;
    const address = addressed(mention.path, options);
    const path = address?.path ?? mention.path;
    if (budget <= 0) {
      prompt += `${mention.raw} [not inserted: the message already carries ${String(MENTION_TOTAL_CHARS)} characters of files]`;
      continue;
    }
    let outcome: ReadOutcome;
    if (address !== null && address.node !== options.node) {
      if (options.fetchRemote === undefined) {
        prompt += `${mention.raw} [file on node ${address.node}: not read on this machine; use run_on_node to read it there]`;
        continue;
      }
      try {
        const raw = await options.fetchRemote(address.node, path);
        if (raw.includes("\0")) {
          outcome = { ok: false, note: `a binary file on node ${address.node}, so its content was not inserted` };
        } else {
          const limit = Math.min(MENTION_FILE_CHARS, budget);
          outcome = { ok: true, content: raw.slice(0, limit), truncated: raw.length > limit };
        }
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        outcome = { ok: false, note: `could not be read on node ${address.node} (${why}), so nothing was inserted` };
      }
    } else {
      outcome = await readMention(path, options, budget);
    }
    if (!outcome.ok) {
      prompt += `${mention.raw} [${outcome.note}]`;
      continue;
    }
    budget -= outcome.content.length;
    const label =
      address !== null && address.node !== options.node ? `${address.node}:${path}` : path;
    expanded.push(label);
    // The closing tag is escaped in the content so a file cannot end its
    // own block early and pose as the owner's words after it.
    const body = outcome.content.replaceAll("</file>", "<\\/file>");
    prompt += `${mention.raw}\n\n<file path="${label}">\n${body}${outcome.truncated ? "\n…(truncated)" : ""}\n</file>`;
  }
  prompt += text.slice(cursor);
  return { prompt, expanded };
}
