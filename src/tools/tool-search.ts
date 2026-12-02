import type { Tool } from "../types.js";

/**
 * Finding a tool by what it does.
 *
 * Every tool is always visible to the model in this app, so a search is not a
 * loading mechanism: it is how a model with many MCP servers attached finds
 * the right door without reading a hundred descriptions. The catalogue is
 * injected, so the tool always searches the set the current turn actually has.
 */
export const MAX_RESULTS = 25;

const DESCRIPTION_LIMIT = 140;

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
        .filter(
          (tool) =>
            query.length === 0 ||
            tool.name.toLowerCase().includes(query) ||
            tool.description.toLowerCase().includes(query),
        )
        .slice(0, MAX_RESULTS);
      if (tools.length === 0) return `no tool matches "${query}"`;
      return tools
        .map((tool) => {
          const text = tool.description.replace(/\s+/g, " ").trim();
          const short = text.length > DESCRIPTION_LIMIT ? `${text.slice(0, DESCRIPTION_LIMIT - 1)}…` : text;
          return `${tool.name} — ${short}`;
        })
        .join("\n");
    },
  };
}
