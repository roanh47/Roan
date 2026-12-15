import type { Tool } from "../types.js";
import { classifyCommand } from "./shell-allowlist.js";
import { decide, type Policy } from "./policy.js";

/**
 * The one seam every tool call of a turn passes through.
 *
 * Three things happen here and nowhere else: a dangerous shell line always
 * asks the owner first, a tool the chain marked "ask" asks until an allow is
 * learned, and the `before_tool` / `after_tool` hooks fire around the call.
 * The tool itself stays unaware of all three.
 */

export type ApprovalAnswer = "allow" | "deny" | "timeout";

export interface GuardOptions {
  /** True when the chain says this tool asks and no allow was learned yet. */
  readonly ask: boolean;
  /**
   * Puts the question to the owner. A `reason` marks a one-off question about
   * this exact call: the answer must not be learned for the tool as a whole.
   */
  readonly askPermission: (
    tool: string,
    args: Record<string, unknown>,
    reason?: string,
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
  return {
    ...tool,
    async run(args, ctx) {
      let policyReason: string | null = null;
      if (options.policy !== undefined) {
        const verdict = decide(options.policy, tool.name, args);
        if (verdict.decision === "deny") {
          throw new Error(`policy denies ${tool.name}: ${verdict.reason}`);
        }
        if (verdict.decision === "ask") policyReason = verdict.reason;
      }
      const danger = dangerReason(tool.name, args);
      if (danger !== null || options.ask || policyReason !== null) {
        const answer = await options.askPermission(tool.name, args, danger ?? policyReason ?? undefined, ctx.signal);
        if (answer === "timeout") throw new Error("no approval arrived in time");
        if (answer === "deny") throw new Error("the user refused this tool call");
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
      return output;
    },
  };
}
