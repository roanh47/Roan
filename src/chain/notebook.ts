/**
 * A Jupyter notebook (.ipynb) as readable text: cells in order, markdown
 * as written, code fenced, and the plain-text outputs under the cell that
 * produced them. Raw notebook JSON is mostly metadata and base64; a model
 * (or a person) reading the file wants the cells. Pure and total: input
 * that is not a notebook comes back as null so the caller can fall back
 * to reading the file as-is.
 *
 * Notebook content is untrusted (a downloaded .ipynb is somebody else's
 * file), so the rendering is inert by construction: only `text/plain`
 * and stream text are read — `text/html`, `image/svg+xml` and
 * `application/javascript` outputs are never carried, so embedded markup
 * or script cannot ride along — code and outputs sit inside a fence
 * longer than any backtick run they contain, so a cell cannot break out
 * of its block, and ANSI/control/bidi-override characters are stripped.
 * Size is bounded at every level (cells, per-cell text, total), because
 * callers hand this whatever file the owner picked.
 */

/** Rendered notebooks stop here; a marker says so when it truncates. */
export const MAX_NOTEBOOK_CHARS = 256_000;
const MAX_CELLS = 2_000;
const MAX_CELL_CHARS = 32_000;
const MAX_OUTPUTS_PER_CELL = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** ANSI escapes, control characters and bidi overrides out; text stays. */
function inert(text: string): string {
  return text
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");
}

/**
 * Notebook source is a string or a list of lines; both mean the same text.
 * Accumulation stops at the cap, so a hostile list of a million lines is
 * not joined whole just to be truncated afterwards.
 */
function sourceText(value: unknown, cap: number): string {
  if (typeof value === "string") return inert(value.slice(0, cap));
  if (!Array.isArray(value)) return "";
  let out = "";
  for (const line of value) {
    if (typeof line !== "string") continue;
    out += line;
    if (out.length >= cap) break;
  }
  return inert(out.slice(0, cap));
}

function outputText(outputs: unknown): string {
  if (!Array.isArray(outputs)) return "";
  const parts: string[] = [];
  let total = 0;
  for (const output of outputs.slice(0, MAX_OUTPUTS_PER_CELL)) {
    if (!isRecord(output) || total >= MAX_CELL_CHARS) continue;
    const room = MAX_CELL_CHARS - total;
    // Only plain text is read. Rich outputs (text/html, image/svg+xml,
    // application/javascript, …) are dropped whole: they are markup and
    // script from an untrusted file, and the plain rendering beside
    // them says what the cell produced.
    if (typeof output["text"] !== "undefined") parts.push(sourceText(output["text"], room));
    const data = output["data"];
    if (isRecord(data) && typeof data["text/plain"] !== "undefined") {
      parts.push(sourceText(data["text/plain"], room));
    }
    if (output["output_type"] === "error" && typeof output["ename"] === "string") {
      const evalue = typeof output["evalue"] === "string" ? output["evalue"] : "";
      parts.push(inert(`${output["ename"]}: ${evalue}`).slice(0, room));
      const traceback = sourceText(output["traceback"], room).trim();
      if (traceback.length > 0) parts.push(`\n${traceback}`);
    }
    total = parts.reduce((sum, part) => sum + part.length, 0);
  }
  return parts.join("").trim();
}

/** A fence longer than any backtick run inside, so text cannot break out. */
function fenced(text: string, lang: string): string {
  let longest = 0;
  for (const run of text.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
}

/** The notebook's own language for the code fence, when it names a sane one. */
function notebookLanguage(parsed: Record<string, unknown>): string {
  const metadata = parsed["metadata"];
  if (isRecord(metadata)) {
    const info = metadata["language_info"];
    const kernel = metadata["kernelspec"];
    const name =
      (isRecord(info) && typeof info["name"] === "string" && info["name"]) ||
      (isRecord(kernel) && typeof kernel["language"] === "string" && kernel["language"]) ||
      "";
    if (/^[A-Za-z0-9+#-]{1,30}$/.test(name)) return name.toLowerCase();
  }
  return "python";
}

/** Cells from nbformat 4, or the first worksheet of an nbformat 3 file. */
function cellsOf(parsed: Record<string, unknown>): unknown[] | null {
  if (Array.isArray(parsed["cells"])) return parsed["cells"];
  const sheets = parsed["worksheets"];
  if (Array.isArray(sheets) && isRecord(sheets[0]) && Array.isArray(sheets[0]["cells"])) {
    return sheets[0]["cells"];
  }
  return null;
}

/** The notebook rendered, or null when the text is not a notebook. */
export function renderNotebook(source: string): string | null {
  let parsed: unknown;
  try {
    // Editors and Windows tooling prepend a BOM; JSON.parse refuses it.
    parsed = JSON.parse(source.replace(/^\ufeff/, "")) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const cells = cellsOf(parsed);
  if (cells === null) return null;
  const lang = notebookLanguage(parsed);
  const blocks: string[] = [];
  let total = 0;
  let truncated = cells.length > MAX_CELLS;
  let index = 0;
  for (const cell of cells.slice(0, MAX_CELLS)) {
    if (!isRecord(cell)) continue;
    index += 1;
    if (total >= MAX_NOTEBOOK_CHARS) {
      truncated = true;
      break;
    }
    const kind = typeof cell["cell_type"] === "string" ? cell["cell_type"] : "raw";
    // nbformat 3 code cells carry `input`/`prompt_number` instead.
    const rawSource = cell["source"] ?? cell["input"];
    const text = sourceText(rawSource, MAX_CELL_CHARS).replace(/\n$/, "");
    if (typeof rawSource === "string" && rawSource.length > MAX_CELL_CHARS) truncated = true;
    const push = (block: string): void => {
      blocks.push(block);
      total += block.length + 2;
    };
    if (kind === "markdown") {
      if (text.trim().length > 0) push(text);
      continue;
    }
    if (kind === "code") {
      const countValue = cell["execution_count"] ?? cell["prompt_number"];
      const count =
        typeof countValue === "number" && Number.isInteger(countValue) && countValue >= 0
          ? ` [${String(countValue)}]`
          : "";
      push(fenced(`# cell ${String(index)}${count}\n${text}`, lang));
      const output = outputText(cell["outputs"]);
      if (output.length > 0) push(`Output:\n${fenced(output, "")}`);
      continue;
    }
    if (text.trim().length > 0) push(text);
  }
  if (blocks.length === 0) return "(empty notebook)";
  const rendered = blocks.join("\n\n");
  if (!truncated && rendered.length <= MAX_NOTEBOOK_CHARS) return rendered;
  return `${rendered.slice(0, MAX_NOTEBOOK_CHARS)}\n\n[Notebook truncated at ${String(MAX_NOTEBOOK_CHARS)} characters]`;
}
