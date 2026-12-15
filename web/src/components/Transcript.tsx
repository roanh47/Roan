import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { openTurn } from "../chain.js";
import type { ChainEvent, PendingMessage } from "../chain.js";
import { Markdown } from "./Markdown.js";
// Formatting lives in the core, next to the payloads it formats; the transcript
// only decides where the line goes.
import { normalizeUsage, type TokenUsage } from "../../../src/usage.js";
import CostBadge from "./CostBadge.js";
import { imagesOf, textAttachmentsOf } from "../../../src/chain/attachments.js";
import { jumpWindowSize, targetRowIndex } from "../search.js";
import { Chart } from "./Chart.js";
import { McpAppFrame, appOf, type McpAppData } from "./McpAppFrame.js";
import { parseChartSpec, type ChartSpec } from "../../../src/charts/spec.js";

interface TranscriptProps {
  /** A search hit's message to scroll to and highlight, stamped per jump. */
  jumpTarget?: { seq: number; at: number } | null;
  events: readonly ChainEvent[];
  pending: readonly PendingMessage[];
  /** This device's node name, used to tell "you" from other devices. */
  node: string;
  /** Regenerate: answer again from the question before this answer. */
  onRegenerate?: (seq: number) => void;
  /** Retry a failed turn: ask its last user message again. */
  onRetry?: (seq: number) => void;
  /** Mark this answer as a point to come back to. */
  onCheckpoint?: () => void;
  /** Answer a tool asking for permission; an allow is learned in the chain. */
  onApprove?: (req: string, allow: boolean) => void;
  /** Tap your own words to send them again, changed. */
  onEditMessage?: (text: string, seq: number) => void;
  /** Read this answer aloud (or stop, when it is the one speaking). */
  onReadAloud?: (text: string) => void;
  /** The answer text currently being read aloud, if any. */
  speakingText?: string | null;
  /** Setup guidance for an empty chat (no model chosen yet), replacing the generic invitation. */
  emptyHint?: string | null;
}

/**
 * The conversation as a message thread: your bubbles on the right in the
 * Catppuccin accent, Roan's bubbles on the left, consecutive messages
 * grouped with tight corners, a timestamp closing each group, and tool
 * cards, approvals and diffs riding in the same flow. Bookkeeping stays
 * out of the way — three or more tool calls in a row collapse into one
 * toggle. Tapback reactions are this-device-only for now (the chain has
 * no reaction event yet) and say so.
 */

type ToolRow = {
  kind: "tool";
  key: string;
  seq: number;
  ts: number;
  name: string;
  args: string;
  output: string;
  ok: boolean | null;
};

type Row =
  | {
      kind: "user";
      key: string;
      text: string;
      seq: number;
      ts: number;
      images: { mime: string; data: string }[];
      /** Names of attached text files; the content rides in the chain. */
      attachmentNames: string[];
    }
  | {
      kind: "assistant";
      key: string;
      text: string;
      seq: number;
      ts: number;
      actions: boolean;
      /** Tokens this answer cost, when the turn closed with a usage record. */
      usage?: TokenUsage;
      /** Catalog price of those tokens in USD, when the turn recorded one. */
      costUsd?: number;
    }
  | ToolRow
  /** A chart tool result: drawn, with its table, never folded into steps. */
  | { kind: "chart"; key: string; seq: number; ts: number; spec: ChartSpec; output: string }
  /** An MCP App tool result: sandboxed frame, never folded into steps. */
  | { kind: "app"; key: string; seq: number; ts: number; app: McpAppData; args: string; output: string }
  | { kind: "steps"; key: string; seq: number; ts: number; tools: ToolRow[] }
  | {
      kind: "notice";
      key: string;
      seq: number;
      ts: number;
      text: string;
      /** A user message precedes it, so the failed turn can be retried. */
      retry: boolean;
    }
  /** What the model thought before it answered; folded shut until opened. */
  | { kind: "thought"; key: string; seq: number; ts: number; text: string }
  | {
      kind: "approval";
      key: string;
      seq: number;
      ts: number;
      req: string;
      tool: string;
      reason: string | null;
      /** Dry-run preview of what the call would do, when the daemon sent one. */
      preview: string | null;
      resolved: "allow" | "deny" | null;
    }
  | { kind: "meta"; key: string; seq: number; ts: number; text: string };

interface OpenTool {
  key: string;
  seq: number;
  ts: number;
  name: string;
  args: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function pickString(source: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string") return value;
  }
  return null;
}

function textOf(data: unknown): string {
  if (typeof data === "string") return data;
  if (isRecord(data)) {
    return pickString(data, ["text", "content", "message", "delta"]) ?? "";
  }
  return "";
}

function show(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toolOf(data: unknown): { name: string; args: string } {
  if (!isRecord(data)) return { name: "tool", args: "" };
  const fn = isRecord(data["function"]) ? (data["function"] as Record<string, unknown>) : null;
  const name =
    pickString(data, ["name", "tool"]) ?? (fn ? pickString(fn, ["name"]) : null) ?? "tool";
  const args = data["args"] ?? data["arguments"] ?? data["input"] ?? (fn ? fn["arguments"] : undefined);
  return { name, args: show(args) };
}

function resultOk(data: unknown): boolean {
  if (!isRecord(data)) return true;
  if (typeof data["ok"] === "boolean") return data["ok"];
  return !("error" in data) || data["error"] === null || data["error"] === false;
}

/** Three or more tools in a row are bookkeeping, not news: one toggle. */
const STEPS_GROUP_MIN = 3;

function groupSteps(rows: Row[]): Row[] {
  const out: Row[] = [];
  let run: ToolRow[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    if (run.length < STEPS_GROUP_MIN) {
      out.push(...run);
    } else {
      out.push({ kind: "steps", key: `steps-${run[0]?.key ?? "0"}`, seq: run[0]?.seq ?? 0, ts: run[0]?.ts ?? 0, tools: run });
    }
    run = [];
  };
  for (const row of rows) {
    if (row.kind === "tool") {
      run.push(row);
      continue;
    }
    flush();
    out.push(row);
  }
  flush();
  return out;
}

/** Only the last answer of a conversation carries the actions. */
function markLastAnswer(rows: Row[]): Row[] {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row !== undefined && row.kind === "assistant") {
      row.actions = true;
      break;
    }
  }
  return rows;
}

export function buildRows(events: readonly ChainEvent[], _local: string): Row[] {
  const rows: Row[] = [];
  const open: OpenTool[] = [];
  let sawUserMessage = false;
  // Approval cards by request and by tool, so an answer resolves its card
  // in O(1). Scanning every row per answer made a long, approval-heavy
  // chain quadratic (measured ~205 ms for 2_000 approval pairs).
  const approvalsByReq = new Map<string, Extract<Row, { kind: "approval" }>[]>();
  const approvalsByTool = new Map<string, Extract<Row, { kind: "approval" }>[]>();
  const indexApproval = (row: Extract<Row, { kind: "approval" }>): void => {
    const byReq = approvalsByReq.get(row.req) ?? [];
    byReq.push(row);
    approvalsByReq.set(row.req, byReq);
    const byTool = approvalsByTool.get(row.tool) ?? [];
    byTool.push(row);
    approvalsByTool.set(row.tool, byTool);
  };

  // A tool call and its answer are one step to a reader, so an open call waits
  // for its result and they are drawn as one line.
  const flush = (): void => {
    for (const tool of open) {
      rows.push({ kind: "tool", key: tool.key, seq: tool.seq, ts: tool.ts, name: tool.name, args: tool.args, output: "", ok: null });
    }
    open.length = 0;
  };

  for (const event of events) {
    const data = event.data;
    switch (event.type) {
      case "message": {
        flush();
        sawUserMessage = true;
        rows.push({
          kind: "user",
          key: event.id,
          seq: event.seq,
          ts: event.ts,
          // A slash command is shown as it was typed; the model got the prompt.
          text: isRecord(data) && typeof data["typed"] === "string" ? data["typed"] : textOf(data),
          // Legacy single `image` and multi-photo `images` read the same.
          images: imagesOf(data),
          attachmentNames: textAttachmentsOf(data).map((entry) => entry.name),
        });
        break;
      }
      case "assistant": {
        flush();
        const text = textOf(data);
        const last = rows[rows.length - 1];
        // Streaming arrives as several assistant events in one turn; one block
        // reads better than a fragment per delta.
        if (last !== undefined && last.kind === "assistant") {
          last.text = last.text.length > 0 ? `${last.text}\n${text}` : text;
          last.ts = event.ts;
        } else {
          rows.push({ kind: "assistant", key: event.id, text, seq: event.seq,
          ts: event.ts, actions: false });
        }
        break;
      }
      case "turn_end": {
        // A turn's cost rides its `turn_end` event — no extra type — and it
        // belongs under the answer that just finished.
        flush();
        const usage = normalizeUsage(isRecord(data) ? data["usage"] : null);
        if (usage === null) break;
        const cost = isRecord(data) ? data["costUsd"] : undefined;
        for (let index = rows.length - 1; index >= 0; index--) {
          const row = rows[index];
          if (row !== undefined && row.kind === "assistant") {
            row.usage = usage;
            if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) {
              row.costUsd = cost;
            }
            break;
          }
        }
        break;
      }
      case "tool_call": {
        const tool = toolOf(data);
        open.push({ key: event.id, seq: event.seq, ts: event.ts, name: tool.name, args: tool.args });
        break;
      }
      case "tool_result": {
        const tool = toolOf(data);
        const output = isRecord(data)
          ? show(data["output"] ?? data["result"] ?? data["text"] ?? data["content"])
          : "";
        const ok = resultOk(data);
        const index = open.findIndex((item) => item.name === tool.name);
        if (index >= 0) {
          const call = open.splice(index, 1)[0] as OpenTool;
          // A chart result is drawn from its spec (the call's arguments),
          // with the markdown table the tool returned as the fallback text.
          const chart = call.name === "chart" && ok ? parseChartSpec(call.args) : null;
          const app = ok ? appOf(data) : null;
          if (app !== null) {
            rows.push({ kind: "app", key: call.key, seq: call.seq, ts: call.ts, app, args: call.args, output });
          } else if (chart !== null && chart.ok) {
            rows.push({ kind: "chart", key: call.key, seq: call.seq, ts: call.ts, spec: chart.spec, output });
          } else {
            rows.push({ kind: "tool", key: call.key, seq: call.seq, ts: call.ts, name: call.name, args: call.args, output, ok });
          }
        } else {
          const app = ok ? appOf(data) : null;
          if (app !== null) {
            rows.push({ kind: "app", key: event.id, seq: event.seq,
          ts: event.ts, app, args: "", output });
          } else {
            rows.push({ kind: "tool", key: event.id, seq: event.seq,
          ts: event.ts, name: tool.name, args: "", output, ok });
          }
        }
        break;
      }
      case "error": {
        flush();
        const message = isRecord(data) ? pickString(data, ["message", "error", "text"]) : null;
        const text = message ?? (textOf(data) || "something went wrong");
        const last = rows[rows.length - 1];
        // A failed turn often writes the same error twice (the adapter and the
        // loop both report it). One line is the truth; two look like two bugs.
        if (last !== undefined && last.kind === "notice" && last.text === text) break;
        rows.push({ kind: "notice", key: event.id, seq: event.seq,
          ts: event.ts, text, retry: sawUserMessage });
        break;
      }
      case "session": {
        flush();
        rows.push({ kind: "meta", key: event.id, seq: event.seq,
          ts: event.ts, text: "new chat" });
        break;
      }
      case "reasoning": {
        // No text, no block: a provider that shares no reasoning leaves nothing.
        const text = textOf(data).trim();
        if (text.length === 0) break;
        flush();
        rows.push({ kind: "thought", key: event.id, seq: event.seq,
          ts: event.ts, text });
        break;
      }
      case "approval_request": {
        const data = event.data as { req?: unknown; tool?: unknown; reason?: unknown; preview?: unknown } | null | undefined;
        const req = typeof data?.req === "string" ? data.req : event.id;
        const tool = typeof data?.tool === "string" ? data.tool : "a tool";
        // A reason marks a one-off question about a dangerous call.
        const reason = typeof data?.reason === "string" && data.reason.length > 0 ? data.reason : null;
        const preview = typeof data?.preview === "string" && data.preview.length > 0 ? data.preview : null;
        const row: Extract<Row, { kind: "approval" }> = {
          kind: "approval", key: event.id, seq: event.seq, ts: event.ts, req, tool, reason, preview, resolved: null,
        };
        rows.push(row);
        indexApproval(row);
        break;
      }
      case "tool_approval": {
        // The answer to a request: allow learns, once and deny answer this
        // call, reset only touches the fold — none of them needs a row.
        const data = event.data as { tool?: unknown; req?: unknown; decision?: unknown } | null | undefined;
        const tool = typeof data?.tool === "string" ? data.tool : null;
        const answered = typeof data?.req === "string" ? data.req : null;
        const decision =
          data?.decision === "allow" || data?.decision === "once"
            ? "allow"
            : data?.decision === "deny"
              ? "deny"
              : null;
        if (tool !== null && decision !== null) {
          // An answer that names its request closes that card only; an older
          // event without one closes every open card of the tool.
          const targets =
            answered !== null ? (approvalsByReq.get(answered) ?? []) : (approvalsByTool.get(tool) ?? []);
          for (const row of targets) {
            if (row.resolved === null) row.resolved = decision;
          }
        }
        break;
      }
      case "checkpoint": {
        flush();
        const label = isRecord(data) && typeof data["label"] === "string" ? data["label"] : "";
        rows.push({
          kind: "meta",
          key: event.id,
          seq: event.seq,
          ts: event.ts,
          text: label.length > 0 && label !== "checkpoint" ? `checkpoint · ${label}` : "checkpoint",
        });
        break;
      }
      case "compaction": {
        flush();
        const count = (value: unknown): number | null =>
          typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
        const covers = isRecord(data) ? count(data["covers"]) : null;
        const before = isRecord(data) ? count(data["tokensBefore"]) : null;
        const after = isRecord(data) ? count(data["tokensAfter"]) : null;
        const parts = ["compacted"];
        if (covers !== null) parts.push(`${String(covers)} messages summarised`);
        if (before !== null && after !== null) {
          parts.push(`~${String(Math.round(before / 100) / 10)}k → ~${String(Math.round(after / 100) / 10)}k tokens`);
        }
        rows.push({ kind: "meta", key: event.id, seq: event.seq,
          ts: event.ts, text: parts.join(" · ") });
        break;
      }
      case "workspace": {
        const path = isRecord(data) && typeof data["path"] === "string" ? data["path"] : "";
        if (path.length > 0) rows.push({ kind: "meta", key: event.id, seq: event.seq,
          ts: event.ts, text: path });
        break;
      }
      default:
        break;
    }
  }
  flush();
  return markLastAnswer(groupSteps(rows));
}

export type MessageGroupPosition = "single" | "first" | "middle" | "last";

/** Consecutive same-side messages within five minutes read as one group. */
export function groupPositions(rows: readonly Row[]): Map<string, MessageGroupPosition> {
  const positions = new Map<string, MessageGroupPosition>();
  const side = (row: Row): "user" | "assistant" | null =>
    row.kind === "user" ? "user" : row.kind === "assistant" ? "assistant" : null;
  rows.forEach((row, index) => {
    const mine = side(row);
    if (mine === null) return;
    const near = (other: Row | undefined): boolean =>
      other !== undefined && side(other) === mine && Math.abs(other.ts - row.ts) <= 5 * 60_000;
    const before = near(rows[index - 1]);
    const after = near(rows[index + 1]);
    positions.set(row.key, before && after ? "middle" : before ? "last" : after ? "first" : "single");
  });
  return positions;
}

/** "14:32" today, "Tue 14:32" this week, else a short date; "" for no stamp. */
export function messageTime(ts: number, now: number = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const date = new Date(ts);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = (value: Date): string => value.toDateString();
  if (day(date) === day(new Date(now))) return time;
  if (now - ts < 7 * 24 * 60 * 60_000) {
    return `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
  }
  return `${date.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

/** Rows drawn at once; earlier ones wait behind "Show earlier messages". */
export const TRANSCRIPT_WINDOW = 200;
const TRANSCRIPT_STEP = 400;

export function Transcript({
  jumpTarget = null,
  events,
  pending,
  node,
  onRegenerate,
  onRetry,
  onCheckpoint,
  onApprove,
  onEditMessage,
  onReadAloud,
  speakingText = null,
  emptyHint = null,
}: TranscriptProps): ReactElement {
  const rows = useMemo(() => buildRows(events, node), [events, node]);
  const turn = useMemo(() => openTurn(events), [events]);
  // A 10_000-event session is ~9_000 rows of DOM and markdown; drawing all
  // of it on every append is the jank. Only the tail is drawn, earlier
  // rows expand on request, and an unresolved approval is never hidden
  // behind the window — it is pinned above it until answered.
  const [windowSize, setWindowSize] = useState(TRANSCRIPT_WINDOW);
  const positions = useMemo(() => groupPositions(rows), [rows]);
  // Tapbacks have no chain event yet, so they live in this screen only
  // and are labelled as such; nothing pretends they synced.
  const [reactions, setReactions] = useState<ReadonlyMap<string, string>>(new Map());
  const react = (key: string, mark: string): void =>
    setReactions((old) => {
      const next = new Map(old);
      if (next.get(key) === mark) next.delete(key);
      else next.set(key, mark);
      return next;
    });
  const hiddenCount = Math.max(0, rows.length - windowSize);
  const tail = hiddenCount === 0 ? rows : rows.slice(hiddenCount);
  const pinnedApprovals =
    hiddenCount === 0
      ? []
      : rows.slice(0, hiddenCount).filter((row) => row.kind === "approval" && row.resolved === null);
  const shownRows = pinnedApprovals.length === 0 ? tail : [...pinnedApprovals, ...tail];
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // A search jump: grow the window until the target row is drawn, then
  // scroll it into the middle and leave it highlighted. The stamp makes
  // jumping to the same message twice work twice.
  const targetIndex =
    jumpTarget === null ? -1 : targetRowIndex(rows.map((row) => row.seq), jumpTarget.seq);
  const targetKey = targetIndex >= 0 ? rows[targetIndex]?.key : undefined;
  useEffect(() => {
    if (jumpTarget === null || targetIndex < 0) return;
    stick.current = false;
    setWindowSize((size) => jumpWindowSize(rows.length, targetIndex, size));
  }, [jumpTarget, targetIndex, rows.length]);
  useEffect(() => {
    if (jumpTarget === null || targetKey === undefined) return;
    const element = scroller.current?.querySelector(`[data-row-key="${CSS.escape(targetKey)}"]`);
    if (element instanceof HTMLElement && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "center" });
    }
  }, [jumpTarget, targetKey, windowSize]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (stick.current) element.scrollTop = element.scrollHeight;
  }, [rows, pending.length]);

  function onScroll(): void {
    const element = scroller.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    stick.current = distance < 56;
  }

  // A fresh conversation may already carry its own `session` marker (the chain
  // keeps one for every chat). Markers are history, not content: an otherwise
  // empty chat still gets the invitation instead of a lone "new chat" line.
  const hasContent = rows.some((row) => row.kind !== "meta");
  const empty = !hasContent && pending.length === 0;

  return (
    <div className="transcript" ref={scroller} onScroll={onScroll}>
      <div className="transcript__list" role="log" aria-label="Conversation" aria-live="polite">
        {empty ? (
          <div className="empty">
            <div className="empty__mark" aria-hidden="true" />
            <p className="empty__title">{emptyHint !== null ? "One step first" : "Where should we start?"}</p>
            <p className="empty__text">
              {emptyHint ??
                "Ask anything, have Roan work in the workspace, or plan something for later. Everything you type here is on every device in the chain."}
            </p>
          </div>
        ) : null}

        {empty ? null : hiddenCount > 0 ? (
          <button
            type="button"
            className="transcript__earlier"
            onClick={() => {
              stick.current = false;
              setWindowSize((size) => size + TRANSCRIPT_STEP);
            }}
          >
            Show earlier messages ({String(hiddenCount)} hidden)
          </button>
        ) : null}

        {empty ? null : (
          shownRows.map((row) => (
            <RowView
              key={row.key}
              row={row}
              target={row.key === targetKey}
              turn={turn}
              onRegenerate={onRegenerate}
              onRetry={onRetry}
              onCheckpoint={onCheckpoint}
              onApprove={onApprove}
              onEditMessage={onEditMessage}
              onReadAloud={onReadAloud}
              speakingText={speakingText}
              position={positions.get(row.key) ?? "single"}
              reaction={reactions.get(row.key) ?? null}
              onReact={react}
            />
          ))
        )}

        {turn !== null ? (
          <div className="bubble bubble--in bubble--typing" role="status" aria-label="Roan is typing">
            <span aria-hidden="true" />
            <span aria-hidden="true" />
            <span aria-hidden="true" />
          </div>
        ) : null}

        {pending.map((item) => (
          <div className="bubble bubble--out bubble--pending" key={item.id}>
            {item.text}
            {item.queued ? <span className="bubble__queued">queued — sends when the daemon is back</span> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function RowView({
  row,
  target = false,
  turn,
  onRegenerate,
  onRetry,
  onCheckpoint,
  onApprove,
  onEditMessage,
  onReadAloud,
  speakingText,
  position = "single",
  reaction = null,
  onReact,
}: {
  row: Row;
  position?: MessageGroupPosition;
  reaction?: string | null;
  onReact?: (key: string, mark: string) => void;
  /** The message a search jump landed on: highlighted until the next jump. */
  target?: boolean;
  turn: ReturnType<typeof openTurn>;
  onRegenerate?: (seq: number) => void;
  onRetry?: (seq: number) => void;
  onCheckpoint?: () => void;
  onApprove?: (req: string, allow: boolean) => void;
  onEditMessage?: (text: string, seq: number) => void;
  onReadAloud?: (text: string) => void;
  speakingText?: string | null;
}): ReactElement {
  switch (row.kind) {
    case "user":
      return (
        <div className={`bubble bubble--out bubble--${position}${target ? " transcript__target" : ""}`} data-row-key={row.key} data-group={position}>
          {row.images.map((entry, index) => (
            <img
              className="bubble__photo"
              key={`photo-${String(index)}`}
              src={`data:${entry.mime};base64,${entry.data}`}
              alt={`Attached photo ${String(index + 1)}`}
            />
          ))}
          {row.attachmentNames.map((name, index) => (
            <span className="bubble__attachment" key={`file-${String(index)}-${name}`} title={name}>
              {name}
            </span>
          ))}
          {row.text}
          <CopyChip text={row.text} label="Copy message" />
          {onEditMessage !== undefined && turn === null ? (
            <button
              type="button"
              className="answer__action"
              title="Edit this message; sending branches the conversation from here"
              onClick={() => onEditMessage(row.text, row.seq)}
            >
              Edit
            </button>
          ) : null}
          <BubbleMeta row={row} position={position} reaction={reaction} onReact={onReact} />
        </div>
      );
    case "thought":
      return (
        <details className={target ? "thought transcript__target" : "thought"} data-row-key={row.key} style={{ color: "var(--faint)", fontSize: 13 }}>
          <summary style={{ cursor: "pointer" }}>Thought</summary>
          <div style={{ whiteSpace: "pre-wrap", padding: "6px 0 2px 12px", lineHeight: 1.45 }}>{row.text}</div>
        </details>
      );
    case "approval":
      return (
        <div
          className={target ? "approval transcript__target" : "approval"}
          data-row-key={row.key}
          data-resolved={row.resolved ?? "open"}
          role="group"
          aria-label={row.resolved === null ? `Approval needed to use ${row.tool}` : `Approval for ${row.tool}: ${row.resolved}`}
        >
          <span className="approval__text">
            {row.resolved === null
              ? row.reason !== null
                ? `Roan asks to run a risky command with ${row.tool}: ${row.reason}`
                : `Roan asks to use ${row.tool}`
              : row.resolved === "allow"
                ? `${row.tool} — approved`
                : `${row.tool} — denied`}
          </span>
          {row.preview !== null && row.resolved === null ? (
            <span className="approval__preview" style={{ display: "block", whiteSpace: "pre-wrap", fontSize: "calc(12px * var(--font-scale))", opacity: 0.8 }}>
              {row.preview}
            </span>
          ) : null}
          {row.resolved === null && onApprove !== undefined ? (
            <span className="approval__buttons">
              <button type="button" aria-label={`Approve using ${row.tool}`} onClick={() => onApprove(row.req, true)}>
                Approve
              </button>
              <button
                type="button"
                className="approval__deny"
                aria-label={`Deny using ${row.tool}`}
                onClick={() => onApprove(row.req, false)}
              >
                Deny
              </button>
            </span>
          ) : null}
        </div>
      );
    case "assistant":
      return (
        <div className={`answer bubble bubble--in bubble--${position}${target ? " transcript__target" : ""}`} data-row-key={row.key} data-group={position}>
          {row.text.length > 0 ? (
            <Markdown source={row.text} />
          ) : (
            <span className="answer__caret" role="status" aria-label="Roan is answering" />
          )}
          {row.usage !== undefined ? (
            <p className="answer__usage">
              <CostBadge
                compact
                inputTokens={row.usage.input}
                outputTokens={row.usage.output}
                costUsd={row.costUsd ?? null}
              />
            </p>
          ) : null}
          {row.text.length > 0 ? (
            <div className="answer__actions">
              <CopyChip text={row.text} />
              {onReadAloud !== undefined ? (
                <button
                  type="button"
                  className="answer__action"
                  aria-pressed={speakingText === row.text}
                  title="Read this answer aloud"
                  onClick={() => onReadAloud(row.text)}
                >
                  {speakingText === row.text ? "Stop" : "Read aloud"}
                </button>
              ) : null}
              {row.actions && turn === null && onRegenerate !== undefined ? (
                <button
                  type="button"
                  className="answer__action"
                  onClick={() => onRegenerate(row.seq)}
                >
                  Regenerate
                </button>
              ) : null}
              {row.actions && turn === null && onCheckpoint !== undefined ? (
                <button
                  type="button"
                  className="answer__action"
                  onClick={() => onCheckpoint()}
                >
                  📌 Checkpoint
                </button>
              ) : null}
            </div>
          ) : null}
          <BubbleMeta row={row} position={position} reaction={reaction} onReact={onReact} />
        </div>
      );
    case "tool":
      return <ToolView tool={row} target={target} />;
    case "chart":
      return (
        <div className="answer">
          <Chart spec={row.spec} />
          <details className="chart__fallback">
            <summary>Chart data as text</summary>
            <pre className="tool__body">{row.output}</pre>
          </details>
        </div>
      );
    case "app":
      return (
        <div className="answer">
          <McpAppFrame app={row.app} args={row.args} output={row.output} />
          <details className="chart__fallback">
            <summary>App result as text</summary>
            <pre className="tool__body">{row.output}</pre>
          </details>
        </div>
      );
    case "steps":
      return (
        <details className={target ? "tool tool--steps transcript__target" : "tool tool--steps"} data-row-key={row.key}>
          <summary className="tool__line">
            <span className="tool__dot" aria-hidden="true" />
            <span className="tool__name">internal steps</span>
            <span className="tool__state">{String(row.tools.length)}</span>
          </summary>
          <div className="tool__detail">
            {row.tools.map((tool) => (
              <div className="steps__tool" key={tool.key}>
                <span
                  className={`tool__state${tool.ok === false ? " tool__state--bad" : tool.ok === true ? " tool__state--ok" : ""}`}
                >
                  {tool.name} · {tool.ok === null ? "running" : tool.ok === true ? "done" : "failed"}
                </span>
                {tool.args.length > 0 ? <pre className="tool__body">{tool.args}</pre> : null}
                {tool.output.length > 0 ? (
                  <>
                    <pre className="tool__body">{tool.output}</pre>
                    <CopyChip text={tool.output} label="Copy output" />
                  </>
                ) : null}
              </div>
            ))}
          </div>
        </details>
      );
    case "notice":
      return (
        <p className={target ? "notice transcript__target" : "notice"} data-row-key={row.key} role="alert">
          {row.text}
          {row.retry && turn === null && onRetry !== undefined ? (
            <button
              type="button"
              className="answer__action notice__retry"
              title="Ask the last message again"
              onClick={() => onRetry(row.seq)}
            >
              Retry
            </button>
          ) : null}
        </p>
      );
    case "meta":
      return (
        <p className={target ? "chatmeta transcript__target" : "chatmeta"} data-row-key={row.key}>
          {row.text}
        </p>
      );
  }
}


const TAPBACKS = ["♥", "👍", "👎", "?", "!!"] as const;

/** Timestamp closing a group, plus this-device-only tapback reactions. */
function BubbleMeta({
  row,
  position,
  reaction,
  onReact,
}: {
  row: Extract<Row, { kind: "user" | "assistant" }>;
  position: MessageGroupPosition;
  reaction: string | null;
  onReact?: (key: string, mark: string) => void;
}): ReactElement {
  const time = position === "last" || position === "single" ? messageTime(row.ts) : "";
  return (
    <span className="bubble__meta">
      {reaction !== null ? (
        <span className="bubble__reaction" aria-label={`Your reaction on this device: ${reaction}`}>
          {reaction}
        </span>
      ) : null}
      {onReact !== undefined ? (
        <span className="bubble__tapbacks" role="group" aria-label="React on this device only">
          {TAPBACKS.map((mark) => (
            <button
              key={mark}
              type="button"
              className="bubble__tapback"
              aria-pressed={reaction === mark}
              aria-label={`React ${mark} on this device only`}
              title="Reaction stays on this device; it does not sync yet"
              onClick={() => onReact(row.key, mark)}
            >
              {mark}
            </button>
          ))}
        </span>
      ) : null}
      {time.length > 0 ? (
        <time className="bubble__time" dateTime={new Date(row.ts).toISOString()}>
          {time}
        </time>
      ) : null}
    </span>
  );
}

function ToolView({ tool, target = false }: { tool: ToolRow; target?: boolean }): ReactElement {
  return (
    <details className={target ? "tool transcript__target" : "tool"} data-row-key={tool.key}>
      <summary className="tool__line">
        <span className={`tool__dot${tool.ok === false ? " tool__dot--bad" : ""}`} aria-hidden="true" />
        <span className="tool__name">{tool.name}</span>
        <span
          className={`tool__state${tool.ok === true ? " tool__state--ok" : tool.ok === false ? " tool__state--bad" : ""}`}
        >
          {tool.ok === null ? "running" : tool.ok === true ? "done" : "failed"}
        </span>
      </summary>
      <div className="tool__detail">
        {tool.args.length > 0 ? (
          <>
            <span className="tool__label">input</span>
            <pre className="tool__body">{tool.args}</pre>
          </>
        ) : null}
        {tool.output.length > 0 ? (
          <>
            <span className="tool__label">output</span>
            <pre className="tool__body">{tool.output}</pre>
            <CopyChip text={tool.output} label="Copy output" />
          </>
        ) : null}
      </div>
    </details>
  );
}

function CopyChip({ text, label = "Copy" }: { text: string; label?: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="answer__action"
      aria-live="polite"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          },
          () => setCopied(false),
        );
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}
