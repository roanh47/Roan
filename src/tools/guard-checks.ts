import { describeCall, type MutatingCall } from "./dry-run.js";
import { scanTextForSecrets, type SecretFinding } from "./secrets-scan.js";
import { isUntrustedMarked, markUntrusted } from "../safety/untrusted.js";

/**
 * The checks the tool guard runs around a call, kept apart from the guard
 * itself: a dry-run preview of a mutating call, a secrets scan of content
 * about to be written, and untrusted marking of outside content coming
 * back. Each helper only judges the calls it understands and stays quiet
 * (null / unchanged) for the rest.
 */

function text(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  return typeof value === "string" ? value : null;
}

function innerArgs(args: Record<string, unknown>): Record<string, unknown> | null {
  const inner = args["args"];
  return typeof inner === "object" && inner !== null ? (inner as Record<string, unknown>) : null;
}

/** The mutating call a preview can describe, or null when there is none. */
function mutatingCall(tool: string, args: Record<string, unknown>, cwd: string): MutatingCall | null {
  if (tool === "write_file") {
    const path = text(args, "path");
    const content = text(args, "content");
    return path === null || content === null ? null : { tool, path, content, cwd };
  }
  if (tool === "edit_file" || tool === "apply_patch") {
    const path = text(args, "path");
    const oldText = text(args, "old_text") ?? text(args, "oldText");
    const newText = text(args, "new_text") ?? text(args, "newText");
    if (path === null || oldText === null || newText === null) return null;
    return { tool: "apply_patch", path, oldText, newText, cwd };
  }
  if (tool === "run_shell" || (tool === "process" && args["action"] === "start")) {
    const command = text(args, "command");
    return command === null ? null : { tool: "run_shell", command, cwd };
  }
  // run_on_node is deliberately absent: its path belongs to another
  // machine, and inspecting this machine's disk would preview a lie. The
  // executor previews it there, where the path is real.
  return null;
}

/**
 * One preview block for the approval card and the audit log, or null.
 * A preview that cannot be built never blocks the call: the tool itself
 * reports the real error when it runs.
 */
export async function previewFor(
  tool: string,
  args: Record<string, unknown>,
  cwd: string,
): Promise<string | null> {
  const call = mutatingCall(tool, args, cwd);
  if (call === null) return null;
  try {
    const result = await describeCall(call);
    return [result.summary, ...result.details].join("\n");
  } catch {
    return null;
  }
}

/** Content a call is about to write, with the file it is headed for. */
function writableContent(
  tool: string,
  args: Record<string, unknown>,
): { file: string; content: string } | null {
  if (tool === "run_on_node") {
    const inner = innerArgs(args);
    const innerTool = text(args, "tool");
    return inner === null || innerTool === null ? null : writableContent(innerTool, inner);
  }
  const file = text(args, "path") ?? "content";
  if (tool === "write_file") {
    const content = text(args, "content");
    return content === null ? null : { file, content };
  }
  if (tool === "edit_file" || tool === "apply_patch") {
    const content = text(args, "new_text") ?? text(args, "newText");
    return content === null ? null : { file, content };
  }
  return null;
}

/** Suspected secrets in content about to be written; previews are redacted. */
export function secretFindingsFor(
  tool: string,
  args: Record<string, unknown>,
): SecretFinding[] {
  const writable = writableContent(tool, args);
  if (writable === null || writable.content === "") return [];
  return scanTextForSecrets(writable.content, writable.file);
}

/** Why the owner is being asked about a secret, without echoing the secret. */
export function secretReason(findings: readonly SecretFinding[]): string {
  const first = findings[0];
  if (first === undefined) return "";
  const more = findings.length > 1 ? ` and ${String(findings.length - 1)} more` : "";
  return (
    `the content looks like a secret (${first.kind} at ${first.file}:${String(first.line)}, ` +
    `${first.preview}${more}); writing it would put a credential in a file`
  );
}

/** Path-like arguments for the audit log; never content, never a secret. */
export function auditPaths(args: Record<string, unknown>): string[] {
  const paths: string[] = [];
  for (const key of ["path", "from", "to"]) {
    const value = text(args, key);
    if (value !== null && value !== "") paths.push(value);
  }
  const inner = innerArgs(args);
  if (inner !== null) paths.push(...auditPaths(inner));
  return paths;
}

/** Tools whose output is outside content, not the owner's or the agent's. */
const UNTRUSTED_TOOLS: ReadonlySet<string> = new Set(["web_fetch", "web_search", "browser"]);

/**
 * Marks web/browser output as untrusted data before the model reads it, so
 * instruction-shaped text in a page stays content. The tool's own length
 * limits already applied; marking never truncates further.
 */
export function markToolOutput(
  tool: string,
  args: Record<string, unknown>,
  output: string,
): string {
  if (!UNTRUSTED_TOOLS.has(tool) || output === "" || isUntrustedMarked(output)) return output;
  const source = text(args, "url") ?? text(args, "query") ?? tool;
  return markUntrusted(output, source, { maxChars: Math.max(8_000, output.length) });
}
