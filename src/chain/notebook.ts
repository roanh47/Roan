/**
 * A Jupyter notebook (.ipynb) as readable text: cells in order, markdown
 * as written, code fenced, and the plain-text outputs under the cell that
 * produced them. Raw notebook JSON is mostly metadata and base64; a model
 * (or a person) reading the file wants the cells. Pure and total: input
 * that is not a notebook comes back as null so the caller can fall back
 * to reading the file as-is.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Notebook source is a string or a list of lines; both mean the same text. */
function sourceText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((line): line is string => typeof line === "string").join("");
  return "";
}

function outputText(outputs: unknown): string {
  if (!Array.isArray(outputs)) return "";
  const parts: string[] = [];
  for (const output of outputs) {
    if (!isRecord(output)) continue;
    if (typeof output["text"] !== "undefined") parts.push(sourceText(output["text"]));
    const data = output["data"];
    if (isRecord(data) && typeof data["text/plain"] !== "undefined") {
      parts.push(sourceText(data["text/plain"]));
    }
    if (output["output_type"] === "error" && typeof output["ename"] === "string") {
      const evalue = typeof output["evalue"] === "string" ? output["evalue"] : "";
      parts.push(`${output["ename"]}: ${evalue}`);
    }
  }
  return parts.join("").trim();
}

/** The notebook rendered, or null when the text is not a notebook. */
export function renderNotebook(source: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed["cells"])) return null;
  const blocks: string[] = [];
  let index = 0;
  for (const cell of parsed["cells"]) {
    if (!isRecord(cell)) continue;
    index += 1;
    const kind = typeof cell["cell_type"] === "string" ? cell["cell_type"] : "raw";
    const text = sourceText(cell["source"]).replace(/\n$/, "");
    if (kind === "markdown") {
      if (text.trim().length > 0) blocks.push(text);
      continue;
    }
    if (kind === "code") {
      const count = typeof cell["execution_count"] === "number" ? ` [${String(cell["execution_count"])}]` : "";
      blocks.push(`\`\`\`python\n# cell ${String(index)}${count}\n${text}\n\`\`\``);
      const output = outputText(cell["outputs"]);
      if (output.length > 0) blocks.push(`Output:\n\`\`\`\n${output}\n\`\`\``);
      continue;
    }
    if (text.trim().length > 0) blocks.push(text);
  }
  return blocks.length === 0 ? "(empty notebook)" : blocks.join("\n\n");
}
