import { randomUUID } from "node:crypto";
import type { EventStore } from "./store.js";

/**
 * Bringing one exported conversation back in: the markdown `sessionMarkdown`
 * writes (`# title`, `## Owner` / `## Roan` sections), or JSONL lines of
 * `{ role, text }` / chain events. It lands as a new conversation in the
 * current chain — importing a session never touches the rest of the chain,
 * unlike a chain restore.
 *
 * Parsing is strict about shape and forgiving about content: a file with no
 * recognisable turns is refused with a reason instead of importing an empty
 * conversation that looks like data loss.
 */

export interface ImportedTurn {
  readonly role: "owner" | "roan";
  readonly text: string;
}

export interface ImportedSession {
  readonly title: string;
  readonly turns: readonly ImportedTurn[];
}

const FOOTER = /^\*\d+ messages? — exported from the chain\.\*$/u;

/** The markdown export shape, parsed back. Throws when it is not that shape. */
export function parseSessionMarkdown(text: string): ImportedSession {
  const lines = text.split(/\r?\n/u);
  let title = "Imported conversation";
  const turns: ImportedTurn[] = [];
  let role: ImportedTurn["role"] | null = null;
  let buffer: string[] = [];
  const flush = (): void => {
    if (role === null) return;
    const body = buffer.join("\n").trim();
    if (body.length > 0) turns.push({ role, text: body });
    buffer = [];
  };
  for (const line of lines) {
    if (line.startsWith("# ") && role === null && turns.length === 0) {
      title = line.slice(2).trim() || title;
      continue;
    }
    if (line.trim() === "## Owner" || line.trim() === "## Roan") {
      flush();
      role = line.trim() === "## Owner" ? "owner" : "roan";
      continue;
    }
    if (FOOTER.test(line.trim())) continue;
    if (role !== null) buffer.push(line);
  }
  flush();
  if (turns.length === 0) {
    throw new Error("no conversation turns found; expected a Roan markdown export with ## Owner / ## Roan sections");
  }
  return { title, turns };
}

/** JSONL: `{role, text}` lines, or chain `message`/`assistant` events. */
export function parseSessionJsonl(text: string): ImportedSession {
  const turns: ImportedTurn[] = [];
  let title = "Imported conversation";
  const rawLines = text.split("\n");
  for (let index = 0; index < rawLines.length; index += 1) {
    const line = (rawLines[index] ?? "").trim();
    if (line.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      throw new Error(`line ${String(index + 1)}: not valid JSON`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`line ${String(index + 1)}: expected a JSON object`);
    }
    const record = parsed as Record<string, unknown>;
    const data =
      typeof record["data"] === "object" && record["data"] !== null
        ? (record["data"] as Record<string, unknown>)
        : record;
    if (record["type"] === "session" && typeof data["title"] === "string") {
      title = data["title"];
      continue;
    }
    const roleRaw = record["role"] ?? (record["type"] === "assistant" ? "roan" : record["type"] === "message" ? "owner" : undefined);
    const body = typeof data["text"] === "string" ? data["text"].trim() : "";
    if ((roleRaw === "owner" || roleRaw === "user" || roleRaw === "roan" || roleRaw === "assistant") && body.length > 0) {
      turns.push({ role: roleRaw === "owner" || roleRaw === "user" ? "owner" : "roan", text: body });
    }
  }
  if (turns.length === 0) {
    throw new Error("no conversation turns found; expected JSONL {role, text} lines or chain events");
  }
  return { title, turns };
}

/** Sniffs the format from the content, never the file name. */
export function parseSessionImport(text: string): ImportedSession {
  const first = text.trimStart()[0] ?? "";
  return first === "{" ? parseSessionJsonl(text) : parseSessionMarkdown(text);
}

/** Appends the imported conversation as a new session; returns its id. */
export function importSession(
  store: EventStore,
  chain: string,
  node: string,
  session: ImportedSession,
): { session: string; messages: number } {
  const sessionId = randomUUID();
  store.append(chain, {
    id: randomUUID(),
    node,
    type: "session",
    data: { id: sessionId, title: session.title },
  });
  for (const turn of session.turns) {
    store.append(chain, {
      id: randomUUID(),
      node,
      type: turn.role === "owner" ? "message" : "assistant",
      data: { text: turn.text, session: sessionId },
    });
  }
  return { session: sessionId, messages: session.turns.length };
}
