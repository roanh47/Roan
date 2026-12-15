// @vitest-environment jsdom

/**
 * Artifact preview (C11): an HTML block offers Preview, which swaps the
 * code for a sandboxed frame holding the document; ordinary code does
 * not offer it.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Markdown } from "./Markdown.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("Markdown artifact preview", () => {
  it("previews an html block in a sandboxed frame and toggles back", async () => {
    await act(async () => {
      root.render(<Markdown source={"Here:\n\n```html\n<h1>Hello</h1>\n```"} />);
    });
    const preview = [...container.querySelectorAll("button")].find((b) => b.textContent === "Preview");
    if (preview === undefined) throw new Error("no Preview button");
    await act(async () => {
      preview.click();
    });
    const frame = container.querySelector("iframe");
    if (frame === null) throw new Error("no preview frame");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc")).toContain("<h1>Hello</h1>");
    const code = [...container.querySelectorAll("button")].find((b) => b.textContent === "Code");
    if (code === undefined) throw new Error("no Code button");
    await act(async () => {
      code.click();
    });
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.textContent).toContain("<h1>Hello</h1>");
  });

  it("offers no preview for ordinary code", async () => {
    await act(async () => {
      root.render(<Markdown source={"```ts\nconst x = 1;\n```"} />);
    });
    expect([...container.querySelectorAll("button")].some((b) => b.textContent === "Preview")).toBe(false);
  });
});
