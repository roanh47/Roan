import { promises as fs } from "node:fs";
import path from "node:path";
import type { Tool, ToolContext } from "../types.js";
import { runResearch } from "../research/run.js";
import { runGeneration } from "../generate/runtime.js";
import { isGeneratedBytes, type GenerationConfig, type GenerationKind } from "../generate/types.js";
import { runExtract, runSearch } from "../web/runtime.js";
import { sendWebhook } from "../webhooks/dispatch.js";
import { chartMarkdown, parseChartSpec, type ChartType } from "../charts/spec.js";
import { getFile, listIssues } from "../connectors/github.js";

/**
 * The integration tools: things the model can do that are not files, shell or
 * the web directly. Each one wraps a module that was written and tested with
 * no caller; the wrapper is the doorway, the module stays the engine.
 *
 * - `research` plans sub-queries, searches, reads the pages and writes a
 *   report whose citations only point at pages that were actually fetched.
 * - `generate_image` makes one image through the configured provider and saves
 *   it into the turn's working directory, because a url alone is not a file.
 *
 * The model call is injected: the daemon owns the provider configuration.
 */

export type ModelCall = (prompt: string) => Promise<string>;

/** Where generated artifacts land, relative to the working directory. */
export const GENERATED_DIR = "generated";

function required(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} is required`);
  return value.trim();
}

function optionalString(args: Record<string, unknown>, field: string): string | undefined {
  const value = args[field];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Deep research as one tool call: the report comes back as markdown. */
export function createResearchTool(model: ModelCall): Tool {
  return {
    name: "research",
    description:
      "Research a question on the web and write a short report with sources. It plans a few searches, " +
      "reads the pages it found and cites only what it actually read. Takes up to a minute.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "What to find out; one clear question works best" },
      },
      required: ["question"],
    },
    async run(args, ctx: ToolContext) {
      const question = required(args, "question");
      const result = await runResearch(
        question,
        {
          search: (query) => runSearch(query, 3),
          extract: (url) => runExtract(url),
          model,
        },
        ctx.signal === undefined ? {} : { now: () => Date.now() },
      );
      const sources = result.sources.length;
      const footer =
        result.stopReason === "complete"
          ? `(${String(sources)} sources read)`
          : `(stopped: ${result.stopReason}; ${String(sources)} sources read)`;
      return `${result.report.markdown}\n\n${footer}`;
    },
  };
}

function extensionFor(mime: string): string {
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  if (mime === "video/mp4") return "mp4";
  if (mime === "audio/mpeg") return "mp3";
  return "bin";
}

/**
 * Generation as one tool: bytes land in `<cwd>/generated` and the model gets
 * the path back; a provider that only returns a link gets the link.
 */
export function createGenerationTool(
  kind: GenerationKind,
  loadConfig: () => Promise<GenerationConfig>,
): Tool {
  const name = kind === "image" ? "generate_image" : kind === "video" ? "generate_video" : "generate_music";
  return {
    name,
    description:
      kind === "image"
        ? "Generate one image from a prompt and save it in the working directory. Needs a configured image provider."
        : `Generate one ${kind} from a prompt and save it in the working directory.`,
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "What to make" },
        size: { type: "string", description: 'Optional size, e.g. "1024x1024"' },
        negative_prompt: { type: "string", description: "What to avoid, when the provider understands it" },
      },
      required: ["prompt"],
    },
    async run(args, ctx: ToolContext) {
      const prompt = required(args, "prompt");
      const size = optionalString(args, "size");
      const negative = optionalString(args, "negative_prompt");
      const config = await loadConfig();
      const result = await runGeneration(
        kind,
        {
          prompt,
          ...(size === undefined ? {} : { size }),
          ...(negative === undefined ? {} : { negativePrompt: negative }),
        },
        config,
      );
      if (!isGeneratedBytes(result)) return `made a ${kind}: ${result.url}`;
      const dir = path.join(ctx.cwd, GENERATED_DIR);
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, `${String(Date.now())}.${extensionFor(result.mime)}`);
      await fs.writeFile(file, result.bytes);
      return `saved ${kind} to ${path.relative(ctx.cwd, file)} (${String(result.bytes.byteLength)} bytes, ${result.mime})`;
    },
  };
}

/** The outbound webhook settings a tool reads from `<home>/webhooks.json`. */
export interface WebhookSettings {
  readonly url?: string;
  readonly secret?: string;
}

/**
 * `send_webhook`: sign one payload with the owner's webhook secret and POST it.
 * The settings travel with the env (rule 9), so every device sends to the same
 * place with the same secret.
 */
export function createWebhookTool(loadSettings: () => Promise<WebhookSettings | null>): Tool {
  return {
    name: "send_webhook",
    description:
      "Send one signed JSON event to the owner's configured webhook (Settings, under Integrations). " +
      "Reports the HTTP status; a network failure is an error, not a silent success.",
    parameters: {
      type: "object",
      properties: {
        event: { type: "string", description: "Event name, e.g. \"build.finished\"" },
        payload: { type: "object", description: "JSON payload to deliver" },
      },
      required: ["event"],
    },
    async run(args) {
      const event = required(args, "event");
      const settings = await loadSettings();
      if (settings === null || typeof settings.url !== "string" || settings.url.trim() === "") {
        throw new Error("no webhook configured: add one in Settings, under Integrations");
      }
      if (typeof settings.secret !== "string" || settings.secret === "") {
        throw new Error("the webhook secret is missing: set one in Settings, under Integrations");
      }
      const delivery = await sendWebhook(
        settings.url.trim(),
        { event, payload: args["payload"] ?? null, sentAt: Date.now() },
        { secret: settings.secret },
      );
      if (!delivery.ok) {
        throw new Error(`webhook delivery failed (status ${String(delivery.status)}): ${delivery.error ?? delivery.body}`);
      }
      return `webhook "${event}" delivered (status ${String(delivery.status)})`;
    },
  };
}

/**
 * `chart`: validate a small chart spec and return it as a markdown table.
 * The app draws the spec as SVG in the transcript with the table underneath,
 * so the numbers stay readable where nothing draws.
 */
export function createChartTool(): Tool {
  return {
    name: "chart",
    description:
      "Draw a chart in the conversation from a short table, and get a markdown table back. " +
      "type is line/bar/pie; labels and values must be the same length (at most 50 points).",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["line", "bar", "pie"] },
        title: { type: "string" },
        labels: { type: "array", items: { type: "string" } },
        values: { type: "array", items: { type: "number" } },
      },
      required: ["type", "title", "labels", "values"],
    },
    async run(args) {
      const type = required(args, "type");
      if (type !== "line" && type !== "bar" && type !== "pie") {
        throw new Error('chart type must be "line", "bar" or "pie"');
      }
      const title = required(args, "title");
      if (!Array.isArray(args["labels"]) || !args["labels"].every((label) => typeof label === "string")) {
        throw new Error("chart labels must be a list of strings");
      }
      if (!Array.isArray(args["values"]) || !args["values"].every((value) => typeof value === "number")) {
        throw new Error("chart values must be a list of numbers");
      }
      const spec = {
        type: type as ChartType,
        title,
        labels: args["labels"] as string[],
        values: args["values"] as number[],
      };
      const parsed = parseChartSpec(JSON.stringify(spec));
      if (!parsed.ok) throw new Error(parsed.error);
      return chartMarkdown(parsed.spec);
    },
  };
}

/** The GitHub token a tool reads from `<home>/github.json` (synced, rule 9). */
export interface GithubSettings {
  readonly token?: string;
}

/**
 * Read-only GitHub tools: the issue list and one file from a repository. The
 * token travels with the env like every other sign-in (rule 9); nothing here
 * writes to GitHub.
 */
export function createGithubTools(loadSettings: () => Promise<GithubSettings | null>): readonly Tool[] {
  const token = async (): Promise<string> => {
    const settings = await loadSettings();
    if (settings === null || typeof settings.token !== "string" || settings.token.trim() === "") {
      throw new Error("no GitHub token: add one in Settings, under Connections (GitHub tools)");
    }
    return settings.token.trim();
  };

  const issues: Tool = {
    name: "github_issues",
    description: "List issues of a GitHub repository (read-only). Pull requests are filtered out.",
    parameters: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/repo or a github.com URL" },
        state: { type: "string", enum: ["open", "closed", "all"], description: "Default open" },
      },
      required: ["repo"],
    },
    async run(args) {
      const repo = required(args, "repo");
      const state = optionalString(args, "state");
      if (state !== undefined && state !== "open" && state !== "closed" && state !== "all") {
        throw new Error('state must be "open", "closed" or "all"');
      }
      const result = await listIssues(await token(), repo, state ?? "open");
      if (result.issues.length === 0) return `(${state ?? "open"} issues: none)`;
      return result.issues
        .map((issue) => `#${String(issue.number)} [${issue.state}] ${issue.title}${issue.labels.length > 0 ? ` (${issue.labels.join(", ")})` : ""}`)
        .join("\n");
    },
  };

  const file: Tool = {
    name: "github_file",
    description: "Read one text file from a GitHub repository's default branch (read-only).",
    parameters: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/repo or a github.com URL" },
        path: { type: "string", description: "File path inside the repository" },
      },
      required: ["repo", "path"],
    },
    async run(args) {
      const repo = required(args, "repo");
      const path = required(args, "path");
      const result = await getFile(await token(), repo, path);
      if (result.file.content === null) return `(no text content returned for ${result.file.path}; the file may be binary or too large)`;
      return `--- ${result.file.path} ---\n${result.file.content}`;
    },
  };

  return [issues, file];
}
