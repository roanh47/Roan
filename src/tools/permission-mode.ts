/**
 * Permission-mode presets: one switch over the per-tool rules.
 *
 * - `open` is today's behaviour and the default: a tool asks only when its
 *   chain rule says ask and no allow was learned.
 * - `accept-edits`: file edits run free; anything else that changes something
 *   (shell, browser, computer, sends, deletes, unknown/MCP tools) asks.
 * - `ask`: anything that changes something asks, edits included.
 *
 * Read-only tools never ask because of the mode. A learned allow still
 * silences the mode (the owner already said yes to that tool), and an
 * explicit per-tool ask rule still asks in every mode. The mode never
 * silences the guard's own reasons: a dangerous shell line, secret-looking
 * content and a policy `ask` ask in all three modes — there is deliberately
 * no bypass-dangerous variant.
 *
 * The setting is synced like every setting (rule 9): it lives in
 * `config.json` and travels with the env.
 */

export const PERMISSION_MODES = ["ask", "accept-edits", "open"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** Today's behaviour: nothing asks unless a rule says so. */
export const DEFAULT_PERMISSION_MODE: PermissionMode = "open";

export function isPermissionMode(value: unknown): value is PermissionMode {
  return value === "ask" || value === "accept-edits" || value === "open";
}

export function parsePermissionMode(value: unknown): PermissionMode {
  return isPermissionMode(value) ? value : DEFAULT_PERMISSION_MODE;
}

/** Tools that only look. The mode never asks about these. */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "read_file",
  "read_many",
  "list_dir",
  "glob",
  "grep",
  "tree",
  "stat",
  "hash",
  "outline",
  "git_status",
  "git_diff",
  "git_log",
  "web_search",
  "web_fetch",
  "memory_search",
  "skill_view",
  "skill_file",
  "github_issues",
  "github_file",
  "chart",
  "tool_search",
  "ask_user",
]);

/** File edits `accept-edits` lets through. Deletes are not edits. */
const EDIT_TOOLS: ReadonlySet<string> = new Set(["write_file", "edit_file", "mkdir", "move_path"]);

export type ToolKind = "read-only" | "edit" | "mutating";

export function toolKind(name: string): ToolKind {
  if (READ_ONLY_TOOLS.has(name)) return "read-only";
  if (EDIT_TOOLS.has(name)) return "edit";
  // Shell, browser, computer, sends, deletes, delegate, todo/memory writes,
  // and every unknown tool (MCP, plugins): assumed to change something.
  return "mutating";
}

/** Whether the mode alone puts a question in front of this tool. */
export function modeAsks(mode: PermissionMode, tool: string): boolean {
  const kind = toolKind(tool);
  if (kind === "read-only") return false;
  if (mode === "open") return false;
  if (mode === "accept-edits") return kind === "mutating";
  return true; // ask
}

export interface GateInput {
  readonly mode: PermissionMode;
  readonly tool: string;
  /** The chain rule's ask flag for this tool. */
  readonly ruleAsk: boolean;
  /** A learned allow exists for this tool. */
  readonly approved: boolean;
}

/**
 * The one gate decision the turn makes per tool. Guard-internal reasons
 * (dangerous shell, secrets, policy) are decided in guard.ts and ask
 * regardless of this result.
 */
export function gateAsk(input: GateInput): boolean {
  if (input.approved) return false;
  return input.ruleAsk || modeAsks(input.mode, input.tool);
}
