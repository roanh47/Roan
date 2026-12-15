/**
 * How edits are checked and which files are off limits — the owner's
 * editing rules, synced like every setting (rule 9) and enforced by the
 * guard on whichever device runs the tool, relayed calls included.
 *
 * Two mainstream-harness gaps in one setting object:
 * - a post-edit command (formatter, linter, typecheck, tests — the
 *   owner's choice) run after every successful write/edit, its result
 *   appended to the tool output so the model sees a broken build in the
 *   same step instead of three turns later;
 * - read-only path patterns the file tools may not write, edit, move or
 *   delete, however the model asks. Reading stays allowed.
 *
 * The shell is deliberately not policed by the patterns: `run_shell` can
 * write anything the owner could, and pretending a glob list contains it
 * would be a lie. The patterns bind the file tools, which is where an
 * agent edits by default; the screen says exactly that.
 */

export interface EditingSettings {
  /** Shell command after a successful write/edit; "" is off. `{file}` is replaced. */
  readonly postEditCommand: string;
  /** Glob patterns (workspace-relative) the file tools must not change. */
  readonly readOnlyPaths: readonly string[];
}

export const NO_EDITING_RULES: EditingSettings = { postEditCommand: "", readOnlyPaths: [] };

const MAX_COMMAND_CHARS = 500;
const MAX_PATTERNS = 50;
const MAX_PATTERN_CHARS = 200;

/** Reads the `editing` value of a config file; anything malformed is dropped. */
export function parseEditingSettings(raw: unknown): EditingSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return NO_EDITING_RULES;
  const record = raw as Record<string, unknown>;
  const command = typeof record["postEditCommand"] === "string" ? record["postEditCommand"].trim() : "";
  const patterns: string[] = [];
  if (Array.isArray(record["readOnlyPaths"])) {
    for (const entry of record["readOnlyPaths"]) {
      if (typeof entry !== "string") continue;
      const pattern = entry.trim().replace(/\\/g, "/");
      if (pattern.length === 0 || pattern.length > MAX_PATTERN_CHARS) continue;
      if (!patterns.includes(pattern)) patterns.push(pattern);
      if (patterns.length >= MAX_PATTERNS) break;
    }
  }
  return { postEditCommand: command.slice(0, MAX_COMMAND_CHARS), readOnlyPaths: patterns };
}

/** Tools that change a file's contents; the post-edit command follows these. */
export const EDIT_TOOLS: ReadonlySet<string> = new Set(["write_file", "edit_file"]);

/** Tools the read-only patterns bind, with the argument fields they judge. */
const MUTATING_FIELDS: Readonly<Record<string, readonly string[]>> = {
  write_file: ["path"],
  edit_file: ["path"],
  delete_path: ["path"],
  mkdir: ["path"],
  move_path: ["from", "to"],
};

/** One glob segment to regex source; `*` and `?` stay inside the segment. */
function segmentSource(segment: string): string {
  let source = "";
  for (const char of segment) {
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return source;
}

/**
 * Whether `pattern` covers workspace-relative `relPath`. A pattern with no
 * slash matches the file name at any depth (`*.lock`, `generated`); a
 * trailing slash covers a folder and everything under it; `**` crosses
 * folders. Matching a folder covers its contents, so `docs` protects
 * `docs/guide.md` too.
 */
export function readOnlyMatches(pattern: string, relPath: string): boolean {
  const clean = pattern.replace(/^\.\//, "").replace(/\/$/, "");
  const target = relPath.replace(/^\.\//, "");
  if (clean.length === 0 || target.length === 0) return false;
  const segments = clean.split("/").filter((segment) => segment.length > 0);
  let source = segments.length === 1 && !clean.includes("/") ? "(?:[^/]+/)*" : "";
  segments.forEach((segment, index) => {
    if (segment === "**") {
      source +=
        index === segments.length - 1 ? "(?:/.*)?" : index === 0 ? "(?:[^/]+/)*" : "(?:/[^/]+)*";
      return;
    }
    if (index > 0 && !(index === 1 && segments[0] === "**")) source += "/";
    source += segmentSource(segment);
  });
  return new RegExp(`^${source}(?:/.*)?$`).test(target);
}

/** Workspace-relative form of a tool path argument, or null when outside. */
function relativeTo(cwd: string, value: string): string | null {
  const normalized = value.replace(/\\/g, "/");
  const root = cwd.replace(/\\/g, "/").replace(/\/$/, "");
  if (normalized === root) return "";
  if (normalized.startsWith(`${root}/`)) return normalized.slice(root.length + 1);
  if (normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized)) return null;
  return normalized.replace(/^\.\//, "");
}

/**
 * Why this call may not change its target, or null. Judged on the path as
 * the model named it (relative to the turn's folder); a path outside the
 * workspace is the resolver's business, not the patterns'.
 */
export function readOnlyViolation(
  settings: EditingSettings,
  tool: string,
  args: Record<string, unknown>,
  cwd: string,
): string | null {
  const fields = MUTATING_FIELDS[tool];
  if (fields === undefined || settings.readOnlyPaths.length === 0) return null;
  for (const field of fields) {
    const value = args[field];
    if (typeof value !== "string" || value.trim() === "") continue;
    const rel = relativeTo(cwd, value.trim());
    if (rel === null || rel === "") continue;
    for (const pattern of settings.readOnlyPaths) {
      if (readOnlyMatches(pattern, rel)) {
        return `"${rel}" is read-only by the owner's editing rules (pattern "${pattern}"); read it, but do not change it`;
      }
    }
  }
  return null;
}

/** The edited file a post-edit command should name, relative when possible. */
export function editedFileOf(tool: string, args: Record<string, unknown>, cwd: string): string | null {
  if (!EDIT_TOOLS.has(tool)) return null;
  const value = args["path"];
  if (typeof value !== "string" || value.trim() === "") return null;
  return relativeTo(cwd, value.trim()) ?? value.trim();
}

/** The command with `{file}` replaced by the shell-quoted edited path. */
export function postEditCommandLine(command: string, file: string): string {
  const quoted = `'${file.replace(/'/g, `'\\''`)}'`;
  return command.includes("{file}") ? command.replaceAll("{file}", quoted) : command;
}
