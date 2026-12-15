import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { openTurn } from "../chain.js";
import type { ChainEvent, PendingMessage } from "../chain.js";
import { Markdown } from "./Markdown.js";
// Formatting lives in the core, next to the payloads it formats; the transcript
// only decides where the line goes.
import { normalizeUsage, type TokenUsage } from "../../../src/usage.js";
import CostBadge from "./CostBadge.js";
import { Chart } from "./Chart.js";
import { parseChartSpec, type ChartSpec } from "../../../src/charts/spec.js";

interface TranscriptProps {
  events: readonly ChainEvent[];
  pending: readonly PendingMessage[];
  /** This device's node name, used to tell "you" from other devices. */
  node: string;
  /** Regenerate: answer again from the question before this answer. */
  onRegenerate?: (seq: number) => void;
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
}

/**
 * The conversation, drawn the way a person reads a chat: your words in a quiet
 * bubble on the right, Roan's answer as plain text on the left, a tool as one
 * small line that opens for the details. Bookkeeping stays out of the way —
 * three or more tool calls in a row are the agent's internal steps and collapse
 * into one toggle. Node names, clocks and bookkeeping are behind the details
 * toggle, never in your face.
 */

type ToolRow = {
  kind: "tool";
  key: string;
  name: string;
  args: string;
  output: string;
  ok: boolean | null;
};

type Row =
  | { kind: "user"; key: string; text: string; seq: number; image?: { mime: string; data: string } }
  | {
      kind: "assistant";
      key: string;
      text: string;
      seq: number;
      actions: boolean;
      /** Tokens this answer cost, when the turn closed with a usage record. */
      usage?: TokenUsage;
      /** Catalog price of those tokens in USD, when the turn recorded one. */
      costUsd?: number;
    }
  | ToolRow
  /** A chart tool result: drawn, with its table, never folded into steps. */
  | { kind: "chart"; key: string; spec: ChartSpec; output: string }
  | { kind: "steps"; key: string; tools: ToolRow[] }
  | { kind: "notice"; key: string; text: string }
  /** What the model thought before it answered; folded shut until opened. */
  | { kind: "thought"; key: string; text: string }
  | {
      kind: "approval";
      key: string;
      req: string;
      tool: string;
      reason: string | null;
      /** Dry-run preview of what the call would do, when the daemon sent one. */
      preview: string | null;
      resolved: "allow" | "deny" | null;
    }
  | { kind: "meta"; key: string; text: string };

interface OpenTool {
  key: string;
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
      out.push({ kind: "steps", key: `steps-${run[0]?.key ?? "0"}`, tools: run });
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

export function buildRows(events: readonly ChainEvent[], local: string): Row[] {
  const rows: Row[] = [];
  const open: OpenTool[] = [];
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
      rows.push({ kind: "tool", key: tool.key, name: tool.name, args: tool.args, output: "", ok: null });
    }
    open.length = 0;
  };

  for (const event of events) {
    const data = event.data;
    switch (event.type) {
      case "message": {
        flush();
        const image =
          typeof (data as { image?: unknown } | null)?.image === "object" && data !== null
            ? ((data as { image?: { mime?: unknown; data?: unknown } }).image ?? undefined)
            : undefined;
        rows.push({
          kind: event.node === local ? "user" : "user",
          key: event.id,
          seq: event.seq,
          // A slash command is shown as it was typed; the model got the prompt.
          text: isRecord(data) && typeof data["typed"] === "string" ? data["typed"] : textOf(data),
          ...(image !== undefined &&
          typeof image.mime === "string" &&
          typeof image.data === "string"
            ? { image: { mime: image.mime, data: image.data } }
            : {}),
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
        } else {
          rows.push({ kind: "assistant", key: event.id, text, seq: event.seq, actions: false });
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
        open.push({ key: event.id, name: tool.name, args: tool.args });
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
          if (chart !== null && chart.ok) {
            rows.push({ kind: "chart", key: call.key, spec: chart.spec, output });
          } else {
            rows.push({ kind: "tool", key: call.key, name: call.name, args: call.args, output, ok });
          }
        } else {
          rows.push({ kind: "tool", key: event.id, name: tool.name, args: "", output, ok });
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
        rows.push({ kind: "notice", key: event.id, text });
        break;
      }
      case "session": {
        flush();
        rows.push({ kind: "meta", key: event.id, text: "new chat" });
        break;
      }
      case "reasoning": {
        // No text, no block: a provider that shares no reasoning leaves nothing.
        const text = textOf(data).trim();
        if (text.length === 0) break;
        flush();
        rows.push({ kind: "thought", key: event.id, text });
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
          kind: "approval", key: event.id, req, tool, reason, preview, resolved: null,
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
          text: label.length > 0 && label !== "checkpoint" ? `checkpoint · ${label}` : "checkpoint",
        });
        break;
      }
      case "workspace": {
        const path = isRecord(data) && typeof data["path"] === "string" ? data["path"] : "";
        if (path.length > 0) rows.push({ kind: "meta", key: event.id, text: path });
        break;
      }
      default:
        break;
    }
  }
  flush();
  return markLastAnswer(groupSteps(rows));
}

/** Rows drawn at once; earlier ones wait behind "Show earlier messages". */
export const TRANSCRIPT_WINDOW = 200;
const TRANSCRIPT_STEP = 400;

export function Transcript({
  events,
  pending,
  node,
  onRegenerate,
  onCheckpoint,
  onApprove,
  onEditMessage,
  onReadAloud,
  speakingText = null,
}: TranscriptProps): ReactElement {
  const rows = useMemo(() => buildRows(events, node), [events, node]);
  const turn = useMemo(() => openTurn(events), [events]);
  // A 10_000-event session is ~9_000 rows of DOM and markdown; drawing all
  // of it on every append is the jank. Only the tail is drawn, earlier
  // rows expand on request, and an unresolved approval is never hidden
  // behind the window — it is pinned above it until answered.
  const [windowSize, setWindowSize] = useState(TRANSCRIPT_WINDOW);
  const hiddenCount = Math.max(0, rows.length - windowSize);
  const tail = hiddenCount === 0 ? rows : rows.slice(hiddenCount);
  const pinnedApprovals =
    hiddenCount === 0
      ? []
      : rows.slice(0, hiddenCount).filter((row) => row.kind === "approval" && row.resolved === null);
  const shownRows = pinnedApprovals.length === 0 ? tail : [...pinnedApprovals, ...tail];
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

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
            <p className="empty__title">Where should we start?</p>
            <p className="empty__text">
              Ask anything, have Roan work in the workspace, or plan something for later. Everything
              you type here is on every device in the chain.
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
              turn={turn}
              onRegenerate={onRegenerate}
              onCheckpoint={onCheckpoint}
              onApprove={onApprove}
              onEditMessage={onEditMessage}
              onReadAloud={onReadAloud}
              speakingText={speakingText}
            />
          ))
        )}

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
  turn,
  onRegenerate,
  onCheckpoint,
  onApprove,
  onEditMessage,
  onReadAloud,
  speakingText,
}: {
  row: Row;
  turn: ReturnType<typeof openTurn>;
  onRegenerate?: (seq: number) => void;
  onCheckpoint?: () => void;
  onApprove?: (req: string, allow: boolean) => void;
  onEditMessage?: (text: string, seq: number) => void;
  onReadAloud?: (text: string) => void;
  speakingText?: string | null;
}): ReactElement {
  switch (row.kind) {
    case "user":
      return (
        <div className="bubble bubble--out">
          {row.image !== undefined ? (
            <img className="bubble__photo" src={`data:${row.image.mime};base64,${row.image.data}`} alt="" />
          ) : null}
          {row.text}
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
        </div>
      );
    case "thought":
      return (
        <details className="thought" style={{ color: "var(--faint)", fontSize: 13 }}>
          <summary style={{ cursor: "pointer" }}>Thought</summary>
          <div style={{ whiteSpace: "pre-wrap", padding: "6px 0 2px 12px", lineHeight: 1.45 }}>{row.text}</div>
        </details>
      );
    case "approval":
      return (
        <div
          className="approval"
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
            <span className="approval__preview" style={{ display: "block", whiteSpace: "pre-wrap", fontSize: 12, opacity: 0.8 }}>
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
        <div className="answer">
          {row.text.length > 0 ? (
            <Markdown source={row.text} />
          ) : (
            <span className="answer__caret" aria-label="Roan is answering" />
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
        </div>
      );
    case "tool":
      return <ToolView tool={row} />;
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
    case "steps":
      return (
        <details className="tool tool--steps">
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
                {tool.output.length > 0 ? <pre className="tool__body">{tool.output}</pre> : null}
              </div>
            ))}
          </div>
        </details>
      );
    case "notice":
      return (
        <p className="notice" role="alert">
          {row.text}
        </p>
      );
    case "meta":
      return <p className="chatmeta">{row.text}</p>;
  }
}

function ToolView({ tool }: { tool: ToolRow }): ReactElement {
  return (
    <details className="tool">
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
          </>
        ) : null}
      </div>
    </details>
  );
}

function CopyChip({ text }: { text: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="answer__action"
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
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
