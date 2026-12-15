import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";

/**
 * An MCP App (T38) in the transcript: one HTML document from an MCP
 * server, rendered for the owner and nobody else.
 *
 * The document is untrusted server content, so the frame is sandboxed
 * with scripts only — no same-origin, no forms, no popups, no top
 * navigation — and it is fed by `srcDoc`, never by a URL the server
 * chose. The postMessage bridge speaks just enough of the MCP Apps
 * protocol for a well-behaved app to start: it answers
 * `ui/initialize`, then hands over the tool input and result as
 * notifications. Requests from the app to call tools, send messages
 * or open links are refused by name: an app the owner did not write
 * does not get to act in their agent. Size requests are clamped.
 */

export interface McpAppData {
  readonly title: string;
  readonly resourceUri: string;
  readonly html: string;
}

/** Validates the `app` field of a tool_result event before rendering it. */
export function appOf(data: unknown): McpAppData | null {
  if (typeof data !== "object" || data === null) return null;
  const app = (data as Record<string, unknown>)["app"];
  if (typeof app !== "object" || app === null) return null;
  const record = app as Record<string, unknown>;
  const title = record["title"];
  const resourceUri = record["resourceUri"];
  const html = record["html"];
  if (typeof title !== "string" || typeof resourceUri !== "string" || typeof html !== "string") return null;
  if (!resourceUri.startsWith("ui://") || html.length === 0 || html.length > 512 * 1024) return null;
  return { title, resourceUri, html };
}

const MIN_HEIGHT = 120;
const MAX_HEIGHT = 720;
const DEFAULT_HEIGHT = 320;

export interface AppBridgeAnswer {
  /** JSON-RPC messages to post back into the frame, in order. */
  readonly replies: readonly Record<string, unknown>[];
  /** A clamped height the app asked for, when it asked. */
  readonly height?: number;
}

/**
 * One message from the app, answered. Pure, so the bridge rules are
 * testable without a browser: initialize is answered and followed by
 * the tool input/result notifications; size changes clamp; every
 * other request is refused; notifications are ignored.
 */
export function answerAppMessage(
  data: unknown,
  context: { readonly args: string; readonly output: string },
): AppBridgeAnswer {
  if (typeof data !== "object" || data === null) return { replies: [] };
  const message = data as Record<string, unknown>;
  const method = message["method"];
  if (typeof method !== "string") return { replies: [] };
  const id = message["id"];
  const hasId = typeof id === "number" || typeof id === "string";

  if (method === "ui/notifications/size-changed") {
    const params = message["params"];
    const height =
      typeof params === "object" && params !== null
        ? (params as Record<string, unknown>)["height"]
        : undefined;
    if (typeof height !== "number" || !Number.isFinite(height)) return { replies: [] };
    return { replies: [], height: Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(height))) };
  }

  if (!hasId) return { replies: [] };

  if (method === "ui/initialize") {
    const params = message["params"];
    const asked =
      typeof params === "object" && params !== null
        ? (params as Record<string, unknown>)["protocolVersion"]
        : undefined;
    let args: unknown = {};
    try {
      args = JSON.parse(context.args) as unknown;
    } catch {
      args = {};
    }
    return {
      replies: [
        {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: typeof asked === "string" ? asked : "2025-11-21",
            hostInfo: { name: "Roan", version: "0.1.9" },
            hostCapabilities: {},
            hostContext: {},
          },
        },
        {
          jsonrpc: "2.0",
          method: "ui/notifications/tool-input",
          params: { arguments: args },
        },
        {
          jsonrpc: "2.0",
          method: "ui/notifications/tool-result",
          params: { content: [{ type: "text", text: context.output }] },
        },
      ],
    };
  }

  // tools/call, ui/message, ui/open-link and anything else an app
  // might ask: refused by name, never silently dropped.
  return {
    replies: [
      {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: `Roan does not let MCP apps use ${method} yet; the app is display-only here.`,
        },
      },
    ],
  };
}

export function McpAppFrame({
  app,
  args,
  output,
}: {
  app: McpAppData;
  args: string;
  output: string;
}): ReactElement {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  // The bridge reads the newest input/result without re-binding.
  const context = useRef({ args, output });
  context.current = { args, output };

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      // Only this frame may speak; it has an opaque origin, so the
      // source window is the identity check, not the origin string.
      if (frame.current === null || event.source !== frame.current.contentWindow) return;
      const answer = answerAppMessage(event.data, context.current);
      if (answer.height !== undefined) setHeight(answer.height);
      for (const reply of answer.replies) {
        frame.current.contentWindow?.postMessage(reply, "*");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <figure className="mcpapp" style={{ margin: 0 }}>
      <iframe
        ref={frame}
        className="mcpapp__frame"
        title={app.title}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={app.html}
        style={{
          width: "100%",
          height,
          border: "1px solid var(--line-soft)",
          borderRadius: 12,
          background: "var(--surface)",
        }}
      />
      <figcaption style={{ color: "var(--faint)", fontSize: "calc(12px * var(--font-scale))" }}>
        {app.title} · MCP app, sandboxed
      </figcaption>
    </figure>
  );
}
