import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { Tool } from "./types.js";
import { ensureBundledPlugins } from "./plugins/index.js";
import { toolSurface } from "./tools/surface.js";
import { defineBrowserTool } from "./browser/provider.js";
import { defaultPolicy, isInsideWorkspace, pathAccessViolation } from "./tools/policy.js";
import { createFileTools } from "./tools/file-tools.js";
import { createGitTools } from "./tools/git-tools.js";
import { runShell as runHardenedShell } from "./tools/exec.js";
import { detectSandbox, wrapShellCommand } from "./safety/sandbox.js";
import { extractPdfText } from "./chain/pdf-text.js";
import { renderNotebook } from "./chain/notebook.js";

/**
 * The agent home (`~/.Roan`), set by the daemon from its paths. Until then
 * the same default the daemon itself uses applies, so the protection below
 * holds even for a caller that never wired the setter.
 */
let agentHome: string | null = null;
export function setAgentHome(home: string | null): void {
  agentHome = home;
}

function currentHome(): string {
  return agentHome ?? process.env["ROAN_HOME"] ?? path.join(homedir(), ".Roan");
}

/**
 * Home-file write protection, enforced rather than prompted: the prompt
 * already says the home is the owner's to change in the app (memory and
 * skills have their own tools), but a prompt is not a boundary. A write
 * inside the home is refused unless it lands in the two folders that exist
 * for the agent's work — `workspace/` and `synced-workspace/`. Reading the
 * home stays allowed; `secrets/` and friends are refused by the policy.
 */
function homeWriteViolation(target: string): string | null {
  const home = currentHome();
  if (!isInsideWorkspace(home, target)) return null;
  if (isInsideWorkspace(path.join(home, "workspace"), target)) return null;
  if (isInsideWorkspace(path.join(home, "synced-workspace"), target)) return null;
  return (
    `path "${target}" is inside the agent home ${home}, which file tools may not change; ` +
    `use the memory tool, skill_propose, or the app, and put work in the workspace`
  );
}

/**
 * Resolve a tool path against the working directory and let the policy decide.
 * With `access.fullDisk` on, the owner has said the agent works with the
 * daemon's own rights, so a path outside the workspace is allowed (the policy
 * still refuses device nodes, /proc memory and writes into /boot and /sys).
 * With it off, this is the old "inside the workspace only" refusal.
 */
function resolveInside(cwd: string, target: unknown, write = false): string {
  const raw = typeof target === "string" && target.length > 0 ? target : ".";
  const full = path.resolve(cwd, raw);
  const policy = defaultPolicy(cwd, { fullDisk: fullDiskAccess });
  const violation = pathAccessViolation(policy, full, write);
  if (violation !== null) throw new Error(violation);
  if (write) {
    const homeViolation = homeWriteViolation(full);
    if (homeViolation !== null) throw new Error(homeViolation);
  }
  return full;
}

/** Sandbox detection is a disk lookup twice; one answer per process is enough. */
let sandboxDetection: ReturnType<typeof detectSandbox> | null = null;

/** Set by the daemon from settings.access.fullDisk; read once per process. */
let fullDiskAccess = false;
export function setFullDiskAccess(enabled: boolean): void {
  fullDiskAccess = enabled;
}

export const readFile: Tool = {
  name: "read_file",
  description: "Read a text file and return its contents. A PDF returns its extracted text; a Jupyter notebook (.ipynb) returns its cells and outputs.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path, relative to the working directory" },
    },
    required: ["path"],
  },
  async run(args, ctx) {
    const target = resolveInside(ctx.cwd, args["path"]);
    let content: string;
    // A PDF or notebook is read whole before it is rendered, so its size
    // is refused up front instead of after the memory is spent. Ordinary
    // text keeps the old behaviour: read, then truncate the answer.
    const lower = target.toLowerCase();
    if (lower.endsWith(".pdf") || lower.endsWith(".ipynb")) {
      const { size } = await fs.stat(target);
      const cap = lower.endsWith(".pdf") ? 32 * 1024 * 1024 : 16 * 1024 * 1024;
      if (size > cap) {
        throw new Error(
          `"${path.basename(target)}" is too large to read (${String(Math.round(size / 1048576))} MB; the limit is ${String(cap / 1048576)} MB)`,
        );
      }
    }
    if (lower.endsWith(".pdf")) {
      content = await extractPdfText(new Uint8Array(await fs.readFile(target)));
      if (content.length === 0) {
        throw new Error(
          `"${path.basename(target)}" holds no readable text — it may be scanned pages or encrypted`,
        );
      }
    } else {
      content = await fs.readFile(target, "utf8");
      if (lower.endsWith(".ipynb")) content = renderNotebook(content) ?? content;
    }
    return content.length > 40_000 ? content.slice(0, 40_000) + "\n…(truncated)" : content;
  },
};

export const writeFile: Tool = {
  name: "write_file",
  description: "Write a text file. Creates directories if they do not exist yet.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      content: { type: "string" },
    },
    required: ["path", "content"],
  },
  async run(args, ctx) {
    const target = resolveInside(ctx.cwd, args["path"], true);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, String(args["content"] ?? ""), "utf8");
    const bytes = Buffer.byteLength(String(args["content"] ?? ""));
    return `written: ${path.relative(ctx.cwd, target)} (${bytes} bytes)`;
  },
};

export const listDir: Tool = {
  name: "list_dir",
  description: "List the files and directories in a directory.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Defaults to the working directory" },
    },
  },
  async run(args, ctx) {
    const target = resolveInside(ctx.cwd, args["path"] ?? ".");
    const entries = await fs.readdir(target, { withFileTypes: true });
    if (entries.length === 0) return "(empty)";
    return entries
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .join("\n");
  },
};

export const runShell: Tool = {
  name: "run_shell",
  description:
    "Run a shell command in the working directory. Use this for git, tests, builds and inspecting files.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string" },
      timeout_seconds: { type: "number", description: "Default 60" },
    },
    required: ["command"],
  },
  async run(args, ctx) {
    const command = String(args["command"] ?? "").trim();
    if (!command) throw new Error("empty command");
    const timeoutSeconds = Math.min(Math.max(Number(args["timeout_seconds"]) || 60, 1), 600);
    // ROAN_SANDBOX=1 is the opt-in: every shell call runs inside the detected
    // sandbox, and an unsupported host says so instead of silently running free.
    let argv: readonly string[] | undefined;
    if (process.env["ROAN_SANDBOX"] === "1") {
      sandboxDetection ??= detectSandbox();
      const wrapped = wrapShellCommand(command, sandboxDetection, { workspace: ctx.cwd });
      if (!wrapped.sandboxed) {
        throw new Error(`sandbox requested (ROAN_SANDBOX=1) but unavailable: ${wrapped.reason}`);
      }
      argv = wrapped.argv;
    }
    const result = await runHardenedShell({
      command,
      ...(argv === undefined ? {} : { argv }),
      workspace: ctx.cwd,
      cwd: ctx.cwd,
      timeoutMs: timeoutSeconds * 1000,
      signal: ctx.signal,
    });
    const out = result.output.trim();
    if (result.timedOut) throw new Error(`timed out after ${String(timeoutSeconds)}s\n${out}`);
    if (result.aborted) throw new Error(`aborted\n${out}`);
    if (result.exitCode !== 0) throw new Error(`exit ${String(result.exitCode)}\n${out || "no output"}`);
    if (result.truncated) return `${out}\n(output truncated)`;
    return out === "" ? "(no output, exit 0)" : out;
  },
};

export const builtinTools: Tool[] = [readFile, writeFile, listDir, runShell];

for (const tool of builtinTools) toolSurface.register(tool, { set: "core", source: "core" });

// The browser is a core tool with an optional endpoint (BROWSER_CDP_URL):
// without one it refuses honestly instead of pretending to browse.
toolSurface.register(defineBrowserTool(), { set: "core", source: "core" });

// The file tools the model gets beyond the four core ones: edit, search,
// inspect, move, create, delete. Same resolver, so the workspace policy and
// the full-disk switch apply to them exactly as to read_file/write_file.
for (const tool of createFileTools(resolveInside)) {
  toolSurface.register(tool, { set: "core", source: "core" });
}

// Read-only git: the model can look at the repository, never commit to it.
for (const tool of createGitTools(resolveInside)) {
  toolSurface.register(tool, { set: "core", source: "core" });
}

/** Everything the model may call: core tools plus whatever plugins brought. */
export function allTools(): Tool[] {
  ensureBundledPlugins();
  return toolSurface.all();
}

export function toToolSpecs(tools: Tool[]) {
  return tools.map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}
