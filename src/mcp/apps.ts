/**
 * MCP Apps (T38): a tool may name a `ui://` HTML resource in its
 * `_meta.ui.resourceUri`; when the tool runs, the host reads that
 * resource and shows it to the owner in a sandboxed frame beside the
 * text result. This module is the parsing and the refusal rules; the
 * client fetches, the web app renders.
 *
 * The HTML is untrusted server content. It is capped, it must come
 * from a `ui://` URI, and it must declare itself HTML — anything else
 * is not an app and the text result stands alone. Rendering isolation
 * (sandboxed iframe, no same-origin, no app-initiated tool calls) is
 * the web side's half, in `web/src/components/McpAppFrame.tsx`.
 */

/** Largest app document that may ride a chain event, in characters. */
export const MAX_MCP_APP_HTML_CHARS = 512 * 1024;

/** The app a tool definition points at, before anything is fetched. */
export interface McpAppRef {
  readonly resourceUri: string;
  readonly title: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The app reference on one `tools/list` entry, or null. Both spellings
 * in the wild are read: `_meta.ui.resourceUri` (current) and the flat
 * `_meta["ui/resourceUri"]` (earlier drafts). Only `ui://` URIs count —
 * an app is a resource the server serves, never a web page to embed.
 */
export function appRefOf(tool: Record<string, unknown>): McpAppRef | null {
  const meta = asRecord(tool["_meta"]);
  const ui = asRecord(meta["ui"]);
  const uri = stringField(ui, "resourceUri") ?? stringField(meta, "ui/resourceUri");
  if (uri === undefined || !uri.startsWith("ui://")) return null;
  const title = stringField(tool, "title") ?? stringField(tool, "name") ?? "MCP app";
  return { resourceUri: uri, title };
}

/**
 * The HTML out of a `resources/read` answer for `uri`, or null when the
 * answer is not a capped HTML document: wrong URI, a non-HTML mime
 * type, no text/blob, or over the cap. A base64 `blob` is decoded.
 */
export function appHtmlOf(result: unknown, uri: string): string | null {
  const contents = asRecord(result)["contents"];
  if (!Array.isArray(contents)) return null;
  for (const item of contents) {
    const record = asRecord(item);
    if (record["uri"] !== uri) continue;
    const mime = stringField(record, "mimeType");
    if (mime !== undefined && !mime.toLowerCase().startsWith("text/html")) return null;
    let html: string | null = null;
    if (typeof record["text"] === "string") html = record["text"];
    else if (typeof record["blob"] === "string") {
      html = Buffer.from(record["blob"], "base64").toString("utf8");
    }
    if (html === null || html.length === 0 || html.length > MAX_MCP_APP_HTML_CHARS) return null;
    return html;
  }
  return null;
}
