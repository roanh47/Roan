import type { Tool, ToolContext } from "../types.js";

/**
 * Asking the owner a question mid-turn.
 *
 * Every other turn shape is one-way: the model guesses, runs tools and answers.
 * This is the missing half — a structured question with optional choices that
 * waits for the person instead of inventing their intent. It is a tool, so the
 * model decides when a guess would be worse than a question.
 *
 * The transport is injected: the daemon shows the card and resolves the promise
 * when the owner answers (or skips, or the question times out). Nothing here
 * touches a socket or a clock.
 */

/** One question put to the owner; `options` may be empty for a free answer. */
export interface AskRequest {
  readonly question: string;
  readonly options: readonly string[];
}

/** Resolves with the owner's answer, or null when they skipped or it timed out. */
export type AskOwner = (request: AskRequest, signal?: AbortSignal) => Promise<string | null>;

/** Default cap: a turn should not hang forever on a question nobody saw. */
export const ASK_TIMEOUT_MS = 5 * 60_000;

export function createAskUserTool(ask: AskOwner): Tool {
  return {
    name: "ask_user",
    description:
      "Ask the owner a question when the answer genuinely changes what to do next (a missing path, " +
      "which of two projects, whether to continue). Give short options when the choice is closed. " +
      "Do not use this for anything you can find out yourself.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question, one sentence" },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Optional short choices; the owner can still type something else",
        },
      },
      required: ["question"],
    },
    async run(args, ctx: ToolContext): Promise<string> {
      const question = typeof args["question"] === "string" ? args["question"].trim() : "";
      if (question.length === 0) throw new Error("ask_user needs a question");
      const raw = Array.isArray(args["options"]) ? args["options"] : [];
      const options = raw
        .filter((option): option is string => typeof option === "string" && option.trim() !== "")
        .slice(0, 6);
      const answer = await ask({ question, options }, ctx.signal);
      if (answer === null) return "the owner did not answer (skipped or the question timed out); continue without it";
      return `the owner answered: ${answer}`;
    },
  };
}
