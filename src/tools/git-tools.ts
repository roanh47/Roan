import type { Tool, ToolContext } from "../types.js";
import { gitDiff, gitLog, gitStatus } from "./git.js";

/**
 * Read-only git tools: status, diff and log. They never mutate the repository;
 * a commit stays an owner action in the app (the Git page), not something the
 * model does behind the owner's back.
 *
 * The repository is the working directory the turn runs in, resolved through
 * the same policy as the file tools.
 */
export type ResolvePath = (cwd: string, target: unknown, write?: boolean) => string;

function optionalString(args: Record<string, unknown>, field: string): string | undefined {
  const value = args[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optionalNumber(args: Record<string, unknown>, field: string): number | undefined {
  const value = args[field];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function createGitTools(resolve: ResolvePath): readonly Tool[] {
  const status: Tool = {
    name: "git_status",
    description: "Branch and changed files of the repository in the working directory (read-only).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Repository folder; defaults to the working directory" },
      },
    },
    async run(args, ctx: ToolContext) {
      const repo = resolve(ctx.cwd, optionalString(args, "path") ?? ".", false);
      const result = await gitStatus(repo);
      if (result.entries.length === 0) return `branch ${result.branch}: clean`;
      return [
        `branch ${result.branch}`,
        ...result.entries.map((entry) => `${entry.status} ${entry.path}`),
      ].join("\n");
    },
  };

  const diff: Tool = {
    name: "git_diff",
    description: "Diff of the working tree (or the staged diff). Read-only; the output is capped.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Limit the diff to this path" },
        staged: { type: "boolean", description: "Show the staged diff instead of the working tree" },
        max_chars: { type: "number", description: "Maximum characters (default 20000)" },
      },
    },
    async run(args, ctx: ToolContext) {
      const target = optionalString(args, "path");
      const maxChars = optionalNumber(args, "max_chars");
      const options: Parameters<typeof gitDiff>[1] = {};
      if (target !== undefined) options.path = target;
      if (args["staged"] === true) options.staged = true;
      if (maxChars !== undefined) options.maxChars = maxChars;
      const text = await gitDiff(ctx.cwd, options);
      return text.trim() === "" ? "(no changes)" : text;
    },
  };

  const log: Tool = {
    name: "git_log",
    description: "Recent commits (hash, date, subject), newest first.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "number", description: "How many commits (default 20)" },
      },
    },
    async run(args, ctx: ToolContext) {
      const limit = optionalNumber(args, "limit");
      const entries = await gitLog(ctx.cwd, limit === undefined ? {} : { limit });
      if (entries.length === 0) return "(no commits yet)";
      return entries.map((entry) => `${entry.hash.slice(0, 12)} ${entry.date} ${entry.subject}`).join("\n");
    },
  };

  return [status, diff, log];
}
