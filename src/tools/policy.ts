import { realpathSync } from "node:fs";
import path from "node:path";

/**
 * Decision the policy attaches to a tool call.
 * - `allow`: the call may proceed without intervention
 * - `ask`: the user must confirm first
 * - `deny`: the call is rejected
 */
export type Decision = "allow" | "ask" | "deny";

export interface Policy {
  /** Decision per tool name. A missing tool falls back to the default rules. */
  tools: Record<string, Decision>;
  /** The working directory that paths are checked against. */
  workspace: string;
  /** Extra directories (name or path) that may never be written or read. */
  extraDenyDirs?: string[];
  /**
   * Owner opt-in (`access.fullDisk` in the settings store): file tools may
   * reach paths outside the workspace. Defaults to `false`, which keeps the
   * pre-existing workspace-only behaviour. This is a permission, not a
   * sandbox: the checks below still refuse kernel/process memory, device
   * nodes, writes into system roots, protected directories and `.pem` files.
   */
  fullDisk?: boolean;
}

export interface PolicyVerdict {
  decision: Decision;
  reason: string;
}

/** Tools that can write, delete or execute something: never allowed silently. */
const WRITE_TOOLS: readonly string[] = ["write_file", "apply_patch", "run_shell", "delete_file"];

/** Directory names that are always denied, wherever they sit in the working directory. */
const PROTECTED_DIRS: readonly string[] = ["secrets", ".ssh", ".gnupg"];

/**
 * Roots that stay off limits for writes even when the owner turned full-disk
 * access on. Reading `/boot` is allowed (the owner asked for the disk), writing
 * into it or into the kernel's interface is never.
 */
const WRITE_FORBIDDEN_ROOTS: readonly string[] = ["/boot", "/sys", "/proc", "/dev"];

/** Process/kernel memory devices: reading one is a memory disclosure, not a file read. */
const MEMORY_TRAPS: readonly RegExp[] = [
  /^\/proc\/(?:self|\d+|thread-self)\/mem$/,
  /^\/proc\/(?:kcore|kmem|kallsyms)$/,
  /^\/dev\/(?:mem|kmem|port)$/,
];

/** Keys in the tool arguments that contain a path. */
const PATH_KEYS: ReadonlySet<string> = new Set([
  "path",
  "paths",
  "file",
  "files",
  "filename",
  "filepath",
  "file_path",
  "target",
  "targets",
  "target_path",
  "source",
  "src",
  "dest",
  "destination",
  "dir",
  "directory",
  "cwd",
  "root",
]);

const MAX_ARG_DEPTH = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Resolves a path to an absolute path and follows symbolic links for the part
 * that already exists. If the path does not exist (yet), the missing
 * segments stay as they are: so lexically resolved.
 */
function resolvePath(input: string): string {
  const absolute = path.resolve(input);
  const missing: string[] = [];
  let candidate = absolute;
  for (;;) {
    try {
      const real = realpathSync(candidate);
      return missing.length === 0 ? real : path.join(real, ...missing.slice().reverse());
    } catch {
      const parent = path.dirname(candidate);
      if (parent === candidate) return absolute;
      missing.push(path.basename(candidate));
      candidate = parent;
    }
  }
}

function isWithin(root: string, resolved: string): boolean {
  if (resolved === root) return true;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return resolved.startsWith(prefix);
}

/**
 * Determines whether `target` falls within the working directory. Relative paths
 * are checked against the working directory; paths that escape via `..` fall
 * outside it by definition.
 */
export function isInsideWorkspace(workspace: string, target: string): boolean {
  if (!isNonEmptyString(target)) return false;
  if (!isNonEmptyString(workspace)) return false;
  const root = resolvePath(workspace);
  const resolved = resolvePath(path.resolve(root, target));
  return isWithin(root, resolved);
}

/** Collects all path-like arguments, also in nested objects. */
function collectPaths(args: unknown, depth = 0): string[] {
  const found: string[] = [];
  if (depth > MAX_ARG_DEPTH || !isRecord(args)) return found;

  for (const [key, value] of Object.entries(args)) {
    if (PATH_KEYS.has(key.toLowerCase())) {
      if (isNonEmptyString(value)) {
        found.push(value);
      } else if (Array.isArray(value)) {
        for (const item of value) {
          if (isNonEmptyString(item)) {
            found.push(item);
          } else if (isRecord(item)) {
            found.push(...collectPaths(item, depth + 1));
          }
        }
      } else if (isRecord(value)) {
        found.push(...collectPaths(value, depth + 1));
      }
      continue;
    }
    if (isRecord(value)) {
      found.push(...collectPaths(value, depth + 1));
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (isRecord(item)) found.push(...collectPaths(item, depth + 1));
      }
    }
  }
  return found;
}

/**
 * Refuses the handful of paths that are not files at all: process memory,
 * kernel interfaces, and device nodes. Checked even with `fullDisk` on.
 */
function trapViolation(resolved: string, raw: string, write: boolean): string | null {
  for (const trap of MEMORY_TRAPS) {
    if (trap.test(resolved)) {
      return `path "${raw}" is process or kernel memory and is never accessible`;
    }
  }
  if (isWithin("/dev", resolved)) {
    return `path "${raw}" is a device node and is never accessible`;
  }
  if (write) {
    for (const root of WRITE_FORBIDDEN_ROOTS) {
      if (isWithin(root, resolved)) {
        return `path "${raw}" is under ${root} and is never writable, even with access.fullDisk`;
      }
    }
  }
  return null;
}

/** Returns the denial reason for a path, or `null` if the path is allowed. */
function pathViolation(policy: Policy, raw: string, write: boolean): string | null {
  const root = resolvePath(policy.workspace);
  const resolved = resolvePath(path.resolve(root, raw));
  const fullDisk = policy.fullDisk === true;

  const trap = trapViolation(resolved, raw, write);
  if (trap !== null) return trap;

  const inside = isWithin(root, resolved);
  if (!inside && !fullDisk) {
    return (
      `path "${raw}" escapes the workspace ${root}; ` +
      `set access.fullDisk=true in the settings to allow access outside the workspace`
    );
  }

  // Inside the workspace the old relative-segment rule applies, so a workspace
  // that itself lives under a directory named e.g. "secrets" keeps working.
  // Outside it (full-disk mode) every absolute segment is judged instead.
  const segments = inside
    ? path.relative(root, resolved).split(path.sep).filter((segment) => segment !== "")
    : resolved.split(path.sep).filter((segment) => segment !== "");

  const deniedNames = new Set<string>(PROTECTED_DIRS);
  const deniedRoots: string[] = [];
  for (const entry of policy.extraDenyDirs ?? []) {
    if (!isNonEmptyString(entry)) continue;
    const cleaned = entry.trim().replace(/[\\/]+$/, "");
    if (cleaned === "") continue;
    if (cleaned.includes(path.sep) || cleaned.includes("/")) {
      deniedRoots.push(resolvePath(path.resolve(root, cleaned)));
    } else {
      deniedNames.add(cleaned.toLowerCase());
    }
  }

  for (const segment of segments) {
    const name = segment.toLowerCase();
    if (deniedNames.has(name)) {
      return `path "${raw}" is inside protected directory "${segment}"`;
    }
  }
  for (const deniedRoot of deniedRoots) {
    if (isWithin(deniedRoot, resolved)) {
      return `path "${raw}" is inside denied directory ${deniedRoot}`;
    }
  }
  if (resolved.toLowerCase().endsWith(".pem")) {
    return `path "${raw}" is a .pem file and is never accessible`;
  }
  return null;
}

function isDeclaredDecision(value: Decision | undefined): value is Decision {
  return value === "allow" || value === "ask" || value === "deny";
}

/**
 * Determines what happens with a tool call. Paths in the arguments always win:
 * a path outside the working directory or in a protected directory yields `deny`,
 * even if the policy explicitly allows the tool.
 */
export function decide(
  policy: Policy,
  toolName: string,
  toolArgs: Record<string, unknown> = {},
): PolicyVerdict {
  const declared: Decision | undefined = Object.prototype.hasOwnProperty.call(policy.tools, toolName)
    ? policy.tools[toolName]
    : undefined;
  const configured = isDeclaredDecision(declared) ? declared : undefined;
  const writeCapable = WRITE_TOOLS.includes(toolName);

  for (const raw of collectPaths(toolArgs)) {
    const violation = pathViolation(policy, raw, writeCapable);
    if (violation !== null) {
      return { decision: "deny", reason: `tool "${toolName}": ${violation}` };
    }
  }

  if (configured === undefined) {
    if (writeCapable) {
      return {
        decision: "ask",
        reason: `tool "${toolName}" can modify the workspace and is not explicitly allowed, so it needs confirmation`,
      };
    }
    return {
      decision: "deny",
      reason: `tool "${toolName}" is not listed in the policy, so it is denied by default`,
    };
  }

  switch (configured) {
    case "allow":
      return { decision: "allow", reason: `tool "${toolName}" is allowed by policy` };
    case "ask":
      return { decision: "ask", reason: `tool "${toolName}" requires confirmation by policy` };
    case "deny":
      return { decision: "deny", reason: `tool "${toolName}" is denied by policy` };
  }
}

/**
 * The default tool decisions: reading, searching and looking are allowed;
 * anything that writes, moves, deletes, executes or leaves the device asks
 * first. Tools that are not listed here (MCP servers, plugins, the model's own
 * delegation tools) keep the live tool rules instead of this default, so a
 * policy file lists only the tools it wants to change.
 */
const DEFAULT_TOOL_DECISIONS: Readonly<Record<string, Decision>> = {
  read_file: "allow",
  list_dir: "allow",
  glob: "allow",
  grep: "allow",
  read_many: "allow",
  outline: "allow",
  tree: "allow",
  stat: "allow",
  hash: "allow",
  git_status: "allow",
  git_diff: "allow",
  git_log: "allow",
  web_search: "allow",
  web_fetch: "allow",
  memory_search: "allow",
  memory: "allow",
  todo: "allow",
  skill_view: "allow",
  skill_file: "allow",
  research: "allow",
  write_file: "ask",
  edit_file: "ask",
  move_path: "ask",
  mkdir: "ask",
  delete_path: "ask",
  run_shell: "ask",
  process: "ask",
  run_on_node: "ask",
  delegate: "ask",
  computer: "ask",
  generate_image: "ask",
  browser: "ask",
};

/** Default policy: reading and searching is allowed, writing and executing needs confirmation. */
export function defaultPolicy(
  workspace: string,
  options: { readonly fullDisk?: boolean } = {},
): Policy {
  return {
    tools: { ...DEFAULT_TOOL_DECISIONS },
    workspace: path.resolve(workspace),
    extraDenyDirs: [],
    fullDisk: options.fullDisk === true,
  };
}

/**
 * Reads an owner-written policy file: `{ "tools": { "run_shell": "deny" },
 * "extraDenyDirs": ["~/code/secret"] }`. Unknown tool names are allowed on
 * purpose — a policy file changes the tools it names and leaves the rest to
 * the chain's live rules. A wrong decision word or a non-list dirs field is an
 * error, never a silent default.
 */
export function parsePolicy(
  raw: unknown,
  workspace: string,
  options: { readonly fullDisk?: boolean } = {},
): Policy {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("policy must be a JSON object");
  }
  const record = raw as Record<string, unknown>;
  const base = defaultPolicy(workspace, options);
  const tools: Record<string, Decision> = { ...base.tools };

  const rawTools = record["tools"];
  if (rawTools !== undefined) {
    if (typeof rawTools !== "object" || rawTools === null || Array.isArray(rawTools)) {
      throw new Error("policy.tools must be an object of tool name to allow/ask/deny");
    }
    for (const [name, value] of Object.entries(rawTools as Record<string, unknown>)) {
      if (value !== "allow" && value !== "ask" && value !== "deny") {
        throw new Error(`policy.tools.${name} must be "allow", "ask" or "deny", got ${JSON.stringify(value)}`);
      }
      if (name.trim() === "") throw new Error("policy.tools has an empty tool name");
      tools[name] = value;
    }
  }

  const rawDirs = record["extraDenyDirs"];
  if (rawDirs !== undefined) {
    if (!Array.isArray(rawDirs) || rawDirs.some((dir) => typeof dir !== "string")) {
      throw new Error("policy.extraDenyDirs must be a list of directories");
    }
    return { ...base, tools, extraDenyDirs: rawDirs as string[] };
  }
  return { ...base, tools };
}

/**
 * The same path verdict `decide` uses, for callers that resolve one path
 * themselves (the live file tools do). `write` selects the stricter trap list.
 * Returns `null` when the path may be used.
 */
export function pathAccessViolation(policy: Policy, target: string, write: boolean): string | null {
  return pathViolation(policy, target, write);
}
