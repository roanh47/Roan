import type { Tool } from "../types.js";
import { classifyCommand } from "./shell-allowlist.js";
import { decide, type Policy } from "./policy.js";
import {
  auditPaths,
  markToolOutput,
  previewFor,
  secretFindingsFor,
  secretReason,
} from "./guard-checks.js";
import type { AuditDecision, AuditEntry, AuditLog } from "../safety/audit-log.js";
import type { Limiter } from "../safety/rate-limit.js";
import {
  editedFileOf,
  postEditCommandLine,
  readOnlyViolation,
  type EditingSettings,
} from "./editing.js";
import { runShell } from "./exec.js";

/**
 * The one seam every tool call of a turn passes through.
 *
 * What happens here and nowhere else: the owner's policy decides, a
 * dangerous shell line always asks, content that looks like a secret asks
 * before it is written, a tool the chain marked "ask" asks until an allow
 * is learned, a per-tool rate limit stops a runaway loop, every decision
 * lands in the audit log, a dry-run preview rides along with the approval
 * question, web output comes back marked as untrusted data, and the
 * `before_tool` / `after_tool` hooks fire around the call. The tool itself
 * stays unaware of all of it.
 */

export type ApprovalAnswer = "allow" | "deny" | "timeout";

export interface GuardOptions {
  /** True when the chain says this tool asks and no allow was learned yet. */
  readonly ask: boolean;
  /**
   * Puts the question to the owner. A `reason` marks a one-off question about
   * this exact call: the answer must not be learned for the tool as a whole.
   * A `preview` is the dry-run description of what the call would do; it is
   * shown with the question but never changes whether an allow is learned.
   */
  readonly askPermission: (
    tool: string,
    args: Record<string, unknown>,
    reason?: string,
    preview?: string,
    signal?: AbortSignal,
  ) => Promise<ApprovalAnswer>;
  /** Fired right before the tool runs. A failure is the caller's to report. */
  readonly beforeTool?: (tool: string) => Promise<void>;
  /** Fired after the tool ran or threw. */
  readonly afterTool?: (tool: string, ok: boolean) => Promise<void>;
  /**
   * The owner's policy file, when there is one. A `deny` stops the call before
   * the tool runs; an `ask` puts the file's reason in front of the owner.
   */
  readonly policy?: Policy;
  /** Structured decision log; one entry per call, whatever was decided. */
  readonly audit?: AuditLog;
  /** Called with each audit entry, e.g. to write it to the daemon log. */
  readonly onAudit?: (entry: AuditEntry) => void;
  /** Per-tool rate limit; a call over the limit is refused, not queued. */
  readonly limiter?: Limiter;
  /** Clock for the limiter; tests pass their own. */
  readonly now?: () => number;
  /**
   * The owner's editing rules: read-only patterns refuse a mutating file
   * call before it runs, and the post-edit command runs after a
   * successful write/edit with its result appended to the output.
   */
  readonly editing?: EditingSettings;
}

/**
 * Why this call is dangerous enough to ask about every time, or `null`.
 *
 * Only `run_shell` is judged, and only the classifier's `deny` verdict counts:
 * an unknown command is ordinary work, a recursive delete of the root is not.
 * The owner can still say yes — it is their machine — but never by default.
 */
export function dangerReason(tool: string, args: Record<string, unknown>): string | null {
  // A shell line sent to another device is judged here, where the owner is:
  // the machine that executes it has nobody to ask.
  if (tool === "run_on_node") {
    const inner = args["args"];
    if (args["tool"] !== "run_shell" || typeof inner !== "object" || inner === null) return null;
    return dangerReason("run_shell", inner as Record<string, unknown>);
  }
  // A background job is a shell line too; only starting one is judged.
  if (tool === "process" && args["action"] !== "start") return null;
  if (tool !== "run_shell" && tool !== "process") return null;
  const command = typeof args["command"] === "string" ? args["command"] : "";
  if (command.trim() === "") return null;
  const decision = classifyCommand(command);
  return decision.verdict === "deny" ? decision.reason : null;
}

/** A hook must never be able to take the turn down. */
async function quiet(work: Promise<void> | undefined): Promise<void> {
  if (work === undefined) return;
  try {
    await work;
  } catch {
    // reported by whoever supplied the hook
  }
}

export function guardTool(tool: Tool, options: GuardOptions): Tool {
  const record = (
    args: Record<string, unknown>,
    decision: AuditDecision,
    reason: string,
  ): void => {
    if (options.audit === undefined) return;
    try {
      const entry = options.audit.record({
        tool: tool.name,
        decision,
        paths: auditPaths(args),
        reason,
      });
      options.onAudit?.(entry);
    } catch {
      // The log is a record, never an arbiter: it must not stop a call.
    }
  };

  return {
    ...tool,
    async run(args, ctx) {
      if (options.editing !== undefined) {
        const violation = readOnlyViolation(options.editing, tool.name, args, ctx.cwd);
        if (violation !== null) {
          record(args, "deny", violation);
          throw new Error(violation);
        }
      }
      let policyReason: string | null = null;
      if (options.policy !== undefined) {
        const verdict = decide(options.policy, tool.name, args);
        if (verdict.decision === "deny") {
          record(args, "deny", verdict.reason);
          throw new Error(`policy denies ${tool.name}: ${verdict.reason}`);
        }
        if (verdict.decision === "ask") policyReason = verdict.reason;
      }
      if (options.limiter !== undefined) {
        const taken = options.limiter.take(tool.name, (options.now ?? Date.now)());
        if (!taken.ok) {
          const reason =
            `rate limit for ${tool.name}: ${String(options.limiter.limit)} calls per ${String(options.limiter.windowSeconds)}s, ` +
            `retry in ${String(Math.ceil(taken.waitMs / 1000))}s`;
          record(args, "deny", reason);
          throw new Error(reason);
        }
      }
      const preview = await previewFor(tool.name, args, ctx.cwd);
      const secrets = secretFindingsFor(tool.name, args);
      const reasons = [
        dangerReason(tool.name, args),
        policyReason,
        secrets.length > 0 ? secretReason(secrets) : null,
      ].filter((reason): reason is string => reason !== null);
      const reason = reasons.length > 0 ? reasons.join("; ") : undefined;
      if (reason !== undefined || options.ask) {
        const answer = await options.askPermission(
          tool.name,
          args,
          reason,
          preview ?? undefined,
          ctx.signal,
        );
        if (answer === "timeout") {
          record(args, "deny", `no approval arrived in time${reason === undefined ? "" : `: ${reason}`}`);
          throw new Error("no approval arrived in time");
        }
        if (answer === "deny") {
          record(args, "deny", `the user refused this tool call${reason === undefined ? "" : `: ${reason}`}`);
          throw new Error("the user refused this tool call");
        }
        record(args, "ask", reason ?? preview?.split("\n")[0] ?? "the owner approved this tool call");
      } else {
        record(args, "allow", preview?.split("\n")[0] ?? "no confirmation needed");
      }
      await quiet(options.beforeTool?.(tool.name));
      let output: string;
      try {
        output = await tool.run(args, ctx);
      } catch (error) {
        await quiet(options.afterTool?.(tool.name, false));
        throw error;
      }
      await quiet(options.afterTool?.(tool.name, true));
      const checked = await postEditCheck(options.editing, tool.name, args, ctx.cwd, ctx.signal);
      return markToolOutput(tool.name, args, checked === null ? output : `${output}\n\n${checked}`);
    },
  };
}

/**
 * The owner's post-edit command after a successful write/edit: a
 * formatter, linter or test run whose result rides back with the tool
 * output. It never fails the edit — the file is already written — so a
 * non-zero exit, a timeout and a spawn failure are all reported in the
 * appended note instead of thrown.
 */
async function postEditCheck(
  editing: EditingSettings | undefined,
  tool: string,
  args: Record<string, unknown>,
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  if (editing === undefined || editing.postEditCommand.trim() === "") return null;
  const file = editedFileOf(tool, args, cwd);
  if (file === null) return null;
  const command = postEditCommandLine(editing.postEditCommand.trim(), file);
  try {
    const result = await runShell({
      command,
      workspace: cwd,
      cwd,
      timeoutMs: 120_000,
      ...(signal === undefined ? {} : { signal }),
    });
    const verdict = result.timedOut
      ? "timed out after 120s"
      : result.aborted
        ? "aborted"
        : `exit ${String(result.exitCode ?? "unknown")}`;
    const output = result.output.trim().slice(0, 4000);
    return `[post-edit check: ${command} — ${verdict}]${output.length > 0 ? `\n${output}` : ""}`;
  } catch (error) {
    return `[post-edit check: ${command} — could not run: ${error instanceof Error ? error.message : String(error)}]`;
  }
}
