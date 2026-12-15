import { promises as fs } from "node:fs";
import path from "node:path";
import type { Tool, ToolContext } from "../types.js";
import { applyPatch } from "./patch.js";
import { glob as globFiles } from "./glob.js";
import { grep as grepFiles } from "./search.js";
import { readMany } from "./read-many.js";
import { outline } from "./outline.js";
import { listTree } from "./tree.js";
import { statMany } from "./stat.js";
import { formatHashLine, hashFile } from "./hash.js";
import { movePath } from "./move.js";
import { mkdir as makeDirectory } from "./mkdir.js";
import { deletePath } from "./delete.js";

/**
 * The file tools the model actually gets: edit, search, inspect, move, create
 * and delete. They are thin wrappers over libraries that already exist and are
 * tested (`patch.ts`, `glob.ts`, `search.ts`, …); the wrapper only adds the JSON
 * schema, the model-facing description and the workspace policy.
 *
 * Every path goes through the same resolver the core file tools use, so the
 * full-disk switch, protected directories and the workspace boundary mean the
 * same thing here as in `read_file`/`write_file`.
 */

/** Resolves a model-supplied path the way the core tools do, or throws with the reason. */
export type ResolvePath = (cwd: string, target: unknown, write?: boolean) => string;

function required(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} is required`);
  }
  return value;
}

function optionalString(args: Record<string, unknown>, field: string): string | undefined {
  const value = args[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optionalNumber(args: Record<string, unknown>, field: string): number | undefined {
  const value = args[field];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringList(args: Record<string, unknown>, field: string): string[] {
  const value = args[field];
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${field} must be a non-empty list of paths`);
  return value.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "");
}

function relative(cwd: string, file: string): string {
  const root = cwd.endsWith("/") ? cwd : `${cwd}/`;
  return file.startsWith(root) ? file.slice(root.length) : file;
}

export function createFileTools(resolve: ResolvePath): readonly Tool[] {
  const editFile: Tool = {
    name: "edit_file",
    description:
      "Replace one unique piece of text in a file. The exact text must occur once; nothing is created " +
      "and the rest of the file is untouched. Prefer this over rewriting a whole file. Returns a diff.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File to edit" },
        old_text: { type: "string", description: "Exact existing text to replace; must be unique in the file" },
        new_text: { type: "string", description: "Replacement text" },
      },
      required: ["path", "old_text", "new_text"],
    },
    async run(args, ctx: ToolContext) {
      const target = resolve(ctx.cwd, required(args, "path"), true);
      const oldText = required(args, "old_text");
      const newText = typeof args["new_text"] === "string" ? args["new_text"] : "";
      const result = await applyPatch(target, oldText, newText, { cwd: ctx.cwd, allowOutside: true });
      return result.diff === "" ? `no change: ${relative(ctx.cwd, result.path)}` : result.diff;
    },
  };

  const globTool: Tool = {
    name: "glob",
    description:
      "Find files by pattern (`*` within a folder, `**` for any depth), e.g. `src/**/*.test.ts`. " +
      "Returns one path per line; node_modules, .git and .gitignore-excluded paths are never entered.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern" },
        path: { type: "string", description: "Folder to search in; defaults to the working directory" },
        limit: { type: "number", description: "Maximum results (default 200)" },
      },
      required: ["pattern"],
    },
    async run(args, ctx: ToolContext) {
      const pattern = required(args, "pattern");
      const root = resolve(ctx.cwd, optionalString(args, "path") ?? ".", false);
      const limit = optionalNumber(args, "limit");
      const found = await globFiles(pattern, root, limit === undefined ? {} : { limit });
      return found.length === 0 ? "(no matches)" : found.map((file) => relative(ctx.cwd, file)).join("\n");
    },
  };

  const grepTool: Tool = {
    name: "grep",
    description:
      "Search file contents with a regular expression, honouring .gitignore. Returns `path:line: text` per match. " +
      "Use `include` to limit to a glob (e.g. `*.ts`).",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression (or literal text with literal: true)" },
        path: { type: "string", description: "File or folder; defaults to the working directory" },
        include: { type: "string", description: "Only files matching this glob" },
        literal: { type: "boolean", description: "Treat the pattern as plain text" },
        ignore_case: { type: "boolean", description: "Case-insensitive match" },
        max_results: { type: "number", description: "Maximum matches (default 200)" },
      },
      required: ["pattern"],
    },
    async run(args, ctx: ToolContext) {
      const pattern = required(args, "pattern");
      const target = resolve(ctx.cwd, optionalString(args, "path") ?? ".", false);
      const options: Parameters<typeof grepFiles>[2] = {};
      const include = optionalString(args, "include");
      // The library filters by extension ("ts" or ".ts"); accept the glob form
      // the model is likelier to pass ("*.ts") as the same thing.
      if (include !== undefined) options.include = include.startsWith("*.") ? include.slice(1) : include;
      const maxResults = optionalNumber(args, "max_results");
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (args["literal"] === true) options.literal = true;
      if (args["ignore_case"] === true) options.ignoreCase = true;
      const result = await grepFiles(pattern, target, options);
      if (result.error !== undefined) throw new Error(result.error);
      if (result.matches.length === 0) return "(no matches)";
      // `match.file` is relative to the searched folder (or just the basename
      // for a single file), so put it back under the path the caller named.
      const searched = await fs.stat(target).catch(() => null);
      const base = searched?.isDirectory() === true ? target : path.dirname(target);
      const lines = result.matches.map(
        (match) => `${relative(ctx.cwd, path.resolve(base, match.file))}:${String(match.line)}: ${match.text}`,
      );
      return result.truncated ? `${lines.join("\n")}\n(truncated)` : lines.join("\n");
    },
  };

  const readManyTool: Tool = {
    name: "read_many",
    description: "Read several files in one call, within a total character budget. Cheaper than one read per file.",
    parameters: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" }, description: "Files to read" },
        max_total_chars: { type: "number", description: "Total budget (default 40000)" },
      },
      required: ["paths"],
    },
    async run(args, ctx: ToolContext) {
      const paths = stringList(args, "paths").map((entry) => resolve(ctx.cwd, entry, false));
      const maxTotalChars = optionalNumber(args, "max_total_chars");
      const result = await readMany(paths, maxTotalChars === undefined ? {} : { maxTotalChars });
      const blocks = result.results.map((entry) =>
        entry.ok
          ? `--- ${relative(ctx.cwd, entry.path)} ---\n${entry.text}`
          : `--- ${relative(ctx.cwd, entry.path)} ---\n(error: ${entry.error})`,
      );
      return result.truncated ? `${blocks.join("\n\n")}\n\n(truncated: character budget reached)` : blocks.join("\n\n");
    },
  };

  const outlineTool: Tool = {
    name: "outline",
    description: "List the top-level declarations of a source file (classes, functions, types) with line numbers.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Source file" } },
      required: ["path"],
    },
    async run(args, ctx: ToolContext) {
      const target = resolve(ctx.cwd, required(args, "path"), false);
      const source = await fs.readFile(target, "utf8");
      const entries = outline(source, relative(ctx.cwd, target));
      if (entries.length === 0) return "(no top-level declarations found)";
      return entries.map((entry) => `${String(entry.line)}: ${entry.kind} ${entry.name}`).join("\n");
    },
  };

  const treeTool: Tool = {
    name: "tree",
    description: "Show a folder as a tree, skipping node_modules, .git, dist, dotfiles and .gitignore-excluded paths.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Folder; defaults to the working directory" },
        depth: { type: "number", description: "Levels to show (default 3)" },
        max_entries: { type: "number", description: "Maximum lines (default 500)" },
      },
    },
    async run(args, ctx: ToolContext) {
      const root = resolve(ctx.cwd, optionalString(args, "path") ?? ".", false);
      const options: Parameters<typeof listTree>[1] = {};
      const depth = optionalNumber(args, "depth");
      if (depth !== undefined) options.depth = depth;
      const maxEntries = optionalNumber(args, "max_entries");
      if (maxEntries !== undefined) options.maxEntries = maxEntries;
      const result = await listTree(root, options);
      return result.truncated ? `${result.text}\n(truncated at ${String(result.entries)} entries)` : result.text;
    },
  };

  const statTool: Tool = {
    name: "stat",
    description: "Size, modification time and type for one or more paths.",
    parameters: {
      type: "object",
      properties: { paths: { type: "array", items: { type: "string" }, description: "Paths to stat" } },
      required: ["paths"],
    },
    async run(args, ctx: ToolContext) {
      const paths = stringList(args, "paths").map((entry) => resolve(ctx.cwd, entry, false));
      const results = await statMany(paths);
      return results
        .map((entry) => {
          if (!entry.ok) return `${relative(ctx.cwd, entry.path)}: (error: ${entry.error})`;
          const kind = entry.isDirectory ? "dir" : "file";
          const when = new Date(entry.mtimeMs).toISOString();
          return `${relative(ctx.cwd, entry.path)}: ${kind}, ${String(entry.size)} bytes, modified ${when}`;
        })
        .join("\n");
    },
  };

  const hashTool: Tool = {
    name: "hash",
    description: "SHA-256 and byte size of a file. Useful to check whether two copies are the same.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "File to hash" } },
      required: ["path"],
    },
    async run(args, ctx: ToolContext) {
      const target = resolve(ctx.cwd, required(args, "path"), false);
      const result = await hashFile(target, ctx.signal === undefined ? {} : { signal: ctx.signal });
      return formatHashLine(result);
    },
  };

  const moveTool: Tool = {
    name: "move_path",
    description: "Move or rename a file or folder inside the working directory. Never overwrites the destination.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "Existing path" },
        to: { type: "string", description: "New path; its parent folder must exist" },
      },
      required: ["from", "to"],
    },
    async run(args, ctx: ToolContext) {
      const from = required(args, "from");
      const to = required(args, "to");
      resolve(ctx.cwd, from, true);
      resolve(ctx.cwd, to, true);
      const result = await movePath(from, to, { root: ctx.cwd });
      return `moved ${result.kind}: ${result.from} -> ${result.to}`;
    },
  };

  const mkdirTool: Tool = {
    name: "mkdir",
    description: "Create a folder (and missing parents) inside the working directory.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Folder to create" } },
      required: ["path"],
    },
    async run(args, ctx: ToolContext) {
      const path = required(args, "path");
      resolve(ctx.cwd, path, true);
      const result = await makeDirectory(ctx.cwd, path, ctx.signal === undefined ? {} : { signal: ctx.signal });
      return result.created ? `created ${result.relative}` : `already exists: ${result.relative}`;
    },
  };

  const deleteTool: Tool = {
    name: "delete_path",
    description:
      "Delete a file or folder inside the working directory. Requires confirm: true. " +
      "Protected folders (secrets, .ssh, .gnupg) are refused.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to delete" },
        confirm: { type: "boolean", description: "Must be true; a delete is never implicit" },
      },
      required: ["path", "confirm"],
    },
    async run(args, ctx: ToolContext) {
      const path = required(args, "path");
      if (args["confirm"] !== true) throw new Error("delete_path needs confirm: true");
      resolve(ctx.cwd, path, true);
      const result = await deletePath(path, { cwd: ctx.cwd, confirm: true });
      return `deleted ${result.kind} ${result.path}`;
    },
  };

  return [
    editFile,
    globTool,
    grepTool,
    readManyTool,
    outlineTool,
    treeTool,
    statTool,
    hashTool,
    moveTool,
    mkdirTool,
    deleteTool,
  ];
}
