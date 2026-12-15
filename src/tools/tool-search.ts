import type { Tool } from "../types.js";
import { DeferredToolRegistry } from "./deferred.js";

/**
 * Finding a tool by what it does, and loading its schema on demand.
 *
 * With few tools every schema rides along exactly as before and `tool_search`
 * is only a catalogue. Past `DEFER_THRESHOLD` tools — the normal turn, and
 * especially a turn with MCP servers attached — only the core set carries a
 * full schema; the rest travel as name + one-line summary (see deferred.ts).
 * The model calls `tool_search` with `load: ["name"]` to get the full schema,
 * which then also joins the tool list of the next request, and only then may
 * it call that tool. Calling a deferred tool before loading it is refused
 * with the instruction, never executed on a guessed schema.
 */

export const MAX_RESULTS = 25;

/** At or below this many tools nothing is deferred: behaviour is unchanged. */
export const DEFER_THRESHOLD = 20;

/** Tools that always carry their full schema, however many are attached. */
export const CORE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "run_shell",
  "glob",
  "grep",
  "tree",
  "ask_user",
  "todo",
  "run_on_node",
  "process",
  "delegate",
  "tool_search",
]);

const SUMMARY_LIMIT = 140;

/** One line for the model: the first sentence, capped. */
export function summaryOf(description: string): string {
  const text = description.replace(/\s+/g, " ").trim();
  const sentence = /^[^.!?]+[.!?]/.exec(text)?.[0] ?? text;
  return sentence.length > SUMMARY_LIMIT ? `${sentence.slice(0, SUMMARY_LIMIT - 1)}…` : sentence;
}

function fullSpec(tool: Tool): unknown {
  return {
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  };
}

function matches(tool: Tool, query: string): boolean {
  return (
    query.length === 0 ||
    tool.name.toLowerCase().includes(query) ||
    tool.description.toLowerCase().includes(query)
  );
}

/** The catalogue-only search used when nothing is deferred. */
export function createToolSearchTool(catalogue: () => readonly Tool[]): Tool {
  return {
    name: "tool_search",
    description:
      "Find the tools the current turn has, by name or by what they do. Use it when many MCP or plugin " +
      "tools are attached and you are not sure which one fits. Returns name and a short description.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to match against a tool's name or description" },
      },
    },
    async run(args): Promise<string> {
      const query = typeof args["query"] === "string" ? args["query"].trim().toLowerCase() : "";
      const tools = catalogue()
        .filter((tool) => tool.name !== "tool_search")
        .filter((tool) => matches(tool, query))
        .slice(0, MAX_RESULTS);
      if (tools.length === 0) return `no tool matches "${query}"`;
      return tools.map((tool) => `${tool.name} — ${summaryOf(tool.description)}`).join("\n");
    },
  };
}

/** One turn's deferred view over its tools. */
export interface DeferredSurface {
  /** The `tool_search` tool that searches and loads from this surface. */
  readonly tool: Tool;
  /** True when anything is actually deferred this turn. */
  readonly active: boolean;
  /** Names travelling as name + summary until loaded. */
  readonly deferredNames: readonly string[];
  /** Narrows the surface to the tools the turn finally offers (plan mode). */
  setOffered(names: ReadonlySet<string>): void;
  /** Tool specs for the next request: core + loaded full, the rest stubs. */
  specs(): unknown[];
  /** Why a call may not run yet, or null when it may. */
  gate(name: string): string | null;
  /** Names whose full schema has been loaded this turn. */
  loadedNames(): readonly string[];
}

/** Surfaces keyed by their (possibly guard-wrapped) search tool object. */
const surfaces = new WeakMap<Tool, DeferredSurface>();

/** Registers a guard-wrapped copy of a surface's search tool as its key. */
export function bindSurface(tool: Tool, surface: DeferredSurface): Tool {
  surfaces.set(tool, surface);
  return tool;
}

/** The surface a search tool belongs to, when the turn built one. */
export function surfaceFor(tool: Tool): DeferredSurface | undefined {
  return surfaces.get(tool);
}

export function createDeferredSurface(tools: readonly Tool[]): DeferredSurface {
  const catalogue = tools.filter((tool) => tool.name !== "tool_search");
  const active = catalogue.length > DEFER_THRESHOLD;
  const registry = new DeferredToolRegistry();
  const deferred = new Map<string, Tool>();
  if (active) {
    for (const tool of catalogue) {
      if (CORE_TOOL_NAMES.has(tool.name)) continue;
      deferred.set(tool.name, tool);
      registry.defer({
        name: tool.name,
        summary: summaryOf(tool.description),
        description: tool.description,
        parameters: tool.parameters,
        run: (args, ctx) => tool.run(args, ctx),
      });
    }
  }
  const loaded = new Set<string>();
  let offered: ReadonlySet<string> | null = null;
  const isOffered = (name: string): boolean => offered === null || offered.has(name);

  const load = (names: readonly string[]): string => {
    const parts: string[] = [];
    for (const name of names) {
      const tool = catalogue.find((entry) => entry.name === name);
      if (tool === undefined || !isOffered(name)) {
        parts.push(`unknown tool: "${name}" — search first with tool_search {"query": "..."}`);
        continue;
      }
      if (deferred.has(name)) {
        loaded.add(name);
        const schema = registry.resolveSchema(name);
        parts.push(
          `loaded ${name}: ${schema.description}\nparameters: ${JSON.stringify(schema.parameters)}\n` +
            `You may call ${name} now.`,
        );
      } else {
        parts.push(`${name} is a core tool; its full schema is already in your tool list.`);
      }
    }
    return parts.join("\n\n");
  };

  const tool: Tool = {
    name: "tool_search",
    description:
      "Find tools by name or purpose and load their full schema. Tools listed with only a one-line " +
      "summary are deferred: call tool_search with load: [\"tool_name\"] first, then call the tool. " +
      "Use query to search when you are not sure which tool fits, especially among MCP tools.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to match against a tool's name or description" },
        load: {
          type: "array",
          items: { type: "string" },
          description: "Exact tool names whose full schema to load so they can be called",
        },
      },
    },
    async run(args): Promise<string> {
      const wanted = args["load"];
      const names = Array.isArray(wanted)
        ? wanted.filter((entry): entry is string => typeof entry === "string")
        : typeof wanted === "string" && wanted.trim().length > 0
          ? [wanted.trim()]
          : [];
      if (names.length > 0) return load(names);
      const query = typeof args["query"] === "string" ? args["query"].trim().toLowerCase() : "";
      // An exact name is a load request in disguise; answer with the schema.
      const exact = catalogue.find((entry) => entry.name.toLowerCase() === query);
      if (exact !== undefined && deferred.has(exact.name) && !loaded.has(exact.name)) {
        return load([exact.name]);
      }
      const found = catalogue
        .filter((entry) => isOffered(entry.name) && matches(entry, query))
        .slice(0, MAX_RESULTS);
      if (found.length === 0) return `no tool matches "${query}"`;
      const lines = found.map((entry) => {
        const state = !deferred.has(entry.name)
          ? ""
          : loaded.has(entry.name)
            ? " (loaded)"
            : " (deferred — load it with tool_search before calling)";
        return `${entry.name} — ${summaryOf(entry.description)}${state}`;
      });
      return lines.join("\n");
    },
  };

  const surface: DeferredSurface = {
    tool,
    active,
    deferredNames: [...deferred.keys()],
    setOffered(names) {
      offered = names;
    },
    specs() {
      const stubs = new Map(registry.list().map((entry) => [entry.name, entry.summary]));
      return catalogue
        .filter((entry) => isOffered(entry.name))
        .map((entry) => {
          if (!deferred.has(entry.name) || loaded.has(entry.name)) return fullSpec(entry);
          // The summary says what it is; the tail says how to get the rest.
          return {
            type: "function",
            function: {
              name: entry.name,
              description:
                `${stubs.get(entry.name) ?? summaryOf(entry.description)} ` +
                `[Deferred: load the full schema with tool_search {"load": ["${entry.name}"]} before calling.]`,
            },
          };
        })
        .concat(isOffered("tool_search") ? [fullSpec(tool)] : []);
    },
    gate(name) {
      if (!deferred.has(name) || loaded.has(name)) return null;
      return (
        `${name} is deferred: its schema is not loaded yet. Call tool_search with ` +
        `{"load": ["${name}"]} first, then call ${name} with the loaded schema.`
      );
    },
    loadedNames: () => [...loaded],
  };
  surfaces.set(tool, surface);
  return surface;
}
