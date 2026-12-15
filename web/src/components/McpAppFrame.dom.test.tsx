// @vitest-environment jsdom

/**
 * T38 in the DOM: the app frame is sandboxed scripts-only with the
 * document inline, and the bridge answers initialize with the tool
 * input/result, clamps size requests, and refuses app-initiated
 * actions by name.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { McpAppFrame, answerAppMessage, appOf } from "./McpAppFrame.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

const app = { title: "Weather", resourceUri: "ui://weather/app.html", html: "<p>sunny</p>" };

describe("the MCP app frame", () => {
  it("renders sandboxed, scripts only, document inline, titled", async () => {
    await act(async () => {
      root.render(<McpAppFrame app={app} args="{}" output="18 degrees" />);
    });
    const frame = container.querySelector("iframe");
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame?.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(frame?.getAttribute("srcdoc")).toContain("sunny");
    expect(frame?.getAttribute("src")).toBeNull();
    expect(frame?.getAttribute("title")).toBe("Weather");
    expect(container.textContent).toContain("MCP app, sandboxed");
  });

  it("appOf validates the chain event before anything renders", () => {
    expect(appOf({ app })).toEqual(app);
    expect(appOf({ app: { ...app, resourceUri: "https://example.com" } })).toBeNull();
    expect(appOf({ app: { ...app, html: "" } })).toBeNull();
    expect(appOf({ app: { title: "x" } })).toBeNull();
    expect(appOf({})).toBeNull();
    expect(appOf(null)).toBeNull();
  });
});

describe("the app bridge", () => {
  const context = { args: '{"city":"Amsterdam"}', output: "18 degrees and clear" };

  it("answers initialize, then hands over tool input and result", () => {
    const answer = answerAppMessage(
      { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: "2025-11-21" } },
      context,
    );
    expect(answer.replies).toHaveLength(3);
    expect(answer.replies[0]).toMatchObject({
      id: 1,
      result: { protocolVersion: "2025-11-21", hostInfo: { name: "Roan" } },
    });
    expect(answer.replies[1]).toMatchObject({
      method: "ui/notifications/tool-input",
      params: { arguments: { city: "Amsterdam" } },
    });
    expect(answer.replies[2]).toMatchObject({
      method: "ui/notifications/tool-result",
      params: { content: [{ type: "text", text: "18 degrees and clear" }] },
    });
  });

  it("refuses app-initiated tool calls, messages and links by name", () => {
    for (const method of ["tools/call", "ui/message", "ui/open-link"]) {
      const answer = answerAppMessage({ jsonrpc: "2.0", id: 7, method, params: {} }, context);
      expect(answer.replies).toHaveLength(1);
      expect(answer.replies[0]).toMatchObject({ id: 7, error: { code: -32601 } });
      expect(JSON.stringify(answer.replies[0])).toContain(method);
    }
  });

  it("clamps size requests and ignores noise", () => {
    expect(
      answerAppMessage({ method: "ui/notifications/size-changed", params: { height: 5000 } }, context).height,
    ).toBe(720);
    expect(
      answerAppMessage({ method: "ui/notifications/size-changed", params: { height: 10 } }, context).height,
    ).toBe(120);
    expect(answerAppMessage({ method: "ui/notifications/initialized" }, context)).toEqual({ replies: [] });
    expect(answerAppMessage("hello", context)).toEqual({ replies: [] });
    expect(answerAppMessage(null, context)).toEqual({ replies: [] });
  });
});
