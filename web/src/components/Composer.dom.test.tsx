// @vitest-environment jsdom

/**
 * The composer in a real (if small) DOM: the textarea it actually sizes, and
 * the caret that a new conversation puts in it. Both are effects, so the test
 * mounts the component and looks at the element — no source text, no guessed
 * class names.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COMPOSER_CONTROL_SIZE, Composer, mentionPartial } from "./Composer.js";
import type { ChainClient } from "../chain.js";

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

function tree(focusSignal = 0) {
  return (
    <Composer
      disabled={false}
      placeholder="Message Roan"
      onSend={() => undefined}
      focusSignal={focusSignal}
    />
  );
}

function textarea(): HTMLTextAreaElement {
  const element = container.querySelector("textarea");
  if (!(element instanceof HTMLTextAreaElement)) throw new Error("the composer rendered no textarea");
  return element;
}

describe("the composer's field in the DOM", () => {
  it("is never shorter than the control row it shares with the send button", async () => {
    await act(async () => {
      root.render(tree());
    });
    // jsdom has no layout: scrollHeight is 0, which is exactly the first-paint
    // case the floor exists for.
    expect(textarea().style.height).toBe(`${String(COMPOSER_CONTROL_SIZE)}px`);
  });

  it("takes the focus when a new conversation opens, and only then", async () => {
    await act(async () => {
      root.render(tree(0));
    });
    expect(document.activeElement).not.toBe(textarea());

    await act(async () => {
      root.render(tree(1));
    });
    expect(document.activeElement).toBe(textarea());
    expect(textarea().getAttribute("id")).toBe("composer-input");
  });
});

describe("the @file mention menu", () => {
  it("finds the half-typed mention at the end of the draft", () => {
    expect(mentionPartial("read @notes/to")).toBe("notes/to");
    expect(mentionPartial("read @notes/todo.md please")).toBeNull();
    expect(mentionPartial("mail roan@example.com")).toBeNull();
  });

  it("offers workspace files and completes the mention on pick", async () => {
    const client = {
      request: async () => ({ files: [{ path: "notes/todo.md", bytes: 2048 }] }),
    } as unknown as ChainClient;
    await act(async () => {
      root.render(
        <Composer disabled={false} placeholder="Message Roan" onSend={() => undefined} client={client} />,
      );
    });
    const field = textarea();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(field, "read @notes/to");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const option = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("@notes/todo.md"),
    );
    expect(option).toBeDefined();
    await act(async () => {
      option?.click();
    });
    expect(textarea().value).toBe("read @notes/todo.md ");
  });
});

describe("attachments: paste, drop, chips and refusals", () => {
  function pasteFiles(files: File[]): Event {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files } });
    return event;
  }

  it("pastes a text file into a removable chip and sends it inline", async () => {
    const sent: { text: string; attachments: unknown }[] = [];
    await act(async () => {
      root.render(
        <Composer
          disabled={false}
          placeholder="Message Roan"
          onSend={(text, attachments) => sent.push({ text, attachments })}
        />,
      );
    });
    const field = textarea();
    await act(async () => {
      field.dispatchEvent(pasteFiles([new File(["disk full at 03:12"], "server.log", { type: "text/plain" })]));
    });
    expect(container.textContent).toContain("server.log");
    const remove = [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Remove server.log",
    );
    expect(remove).toBeDefined();

    await act(async () => {
      field.dispatchEvent(pasteFiles([new File(["second file"], "notes.md", { type: "text/markdown" })]));
    });
    expect(container.textContent).toContain("notes.md");
    await act(async () => {
      remove?.click();
    });
    expect(container.textContent).not.toContain("server.log");

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(field, "what happened?");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(sent).toEqual([
      {
        text: "what happened?",
        attachments: { images: [], texts: [{ name: "notes.md", content: "second file" }] },
      },
    ]);
    expect(container.textContent).not.toContain("notes.md");
  });

  it("refuses a PDF, a binary and an undecodable photo with reasons, not silence", async () => {
    await act(async () => {
      root.render(<Composer disabled={false} placeholder="Message Roan" onSend={() => undefined} />);
    });
    const field = textarea();
    await act(async () => {
      field.dispatchEvent(
        pasteFiles([
          new File(["%PDF-1.7"], "paper.pdf", { type: "application/pdf" }),
          new File(["PK\u0000\u0000binary"], "archive.zip", { type: "application/zip" }),
          new File(["not really a png"], "broken.png", { type: "image/png" }),
          new File(["real text"], "ok.txt", { type: "text/plain" }),
        ]),
      );
    });
    // The good file still attaches; each refusal says why.
    expect(container.textContent).toContain("ok.txt");
    expect(container.textContent).toContain("paper.pdf");
    expect(container.textContent).toMatch(/PDF, which Roan cannot read yet/);
    expect(container.textContent).toMatch(/archive\.zip.*not a photo or a text-like file/);
    expect(container.textContent).toMatch(/broken\.png.*could not be read as an image/);
    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
  });

  it("drops files onto the composer and caps an oversized text file", async () => {
    await act(async () => {
      root.render(<Composer disabled={false} placeholder="Message Roan" onSend={() => undefined} />);
    });
    const form = container.querySelector("form");
    if (form === null) throw new Error("no composer form");
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: {
        files: [
          new File(["dropped words"], "dropped.txt", { type: "text/plain" }),
          new File(["x".repeat(70_000)], "huge.log", { type: "text/plain" }),
        ],
        types: ["Files"],
      },
    });
    await act(async () => {
      form.dispatchEvent(drop);
    });
    expect(container.textContent).toContain("dropped.txt");
    expect(container.textContent).toMatch(/huge\.log.*too large to attach/);
  });
});

describe("per-session drafts and prompt history", () => {
  function type(field: HTMLTextAreaElement, text: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function key(field: HTMLTextAreaElement, name: string): void {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  }

  it("keeps each conversation's draft where it was left", async () => {
    const tree = (sessionKey: string) => (
      <Composer disabled={false} placeholder="Message Roan" onSend={() => undefined} sessionKey={sessionKey} />
    );
    await act(async () => {
      root.render(tree("a"));
    });
    await act(async () => {
      type(textarea(), "draft for a");
    });
    await act(async () => {
      root.render(tree("b"));
    });
    expect(textarea().value).toBe("");
    await act(async () => {
      type(textarea(), "draft for b");
    });
    await act(async () => {
      root.render(tree("a"));
    });
    expect(textarea().value).toBe("draft for a");
    await act(async () => {
      root.render(tree("b"));
    });
    expect(textarea().value).toBe("draft for b");
  });

  it("recalls sent prompts with ArrowUp and returns the draft with ArrowDown", async () => {
    await act(async () => {
      root.render(
        <Composer
          disabled={false}
          placeholder="Message Roan"
          onSend={() => undefined}
          sessionKey="a"
          history={["first prompt", "second prompt"]}
        />,
      );
    });
    const field = textarea();
    await act(async () => {
      type(field, "half-written");
      field.setSelectionRange(0, 0);
    });
    await act(async () => {
      key(field, "ArrowUp");
    });
    expect(field.value).toBe("second prompt");
    await act(async () => {
      key(field, "ArrowUp");
    });
    expect(field.value).toBe("first prompt");
    await act(async () => {
      key(field, "ArrowDown");
    });
    expect(field.value).toBe("second prompt");
    await act(async () => {
      key(field, "ArrowDown");
    });
    expect(field.value).toBe("half-written");
  });

  it("leaves the arrows to multi-line editing when the caret is not at the start", async () => {
    await act(async () => {
      root.render(
        <Composer
          disabled={false}
          placeholder="Message Roan"
          onSend={() => undefined}
          sessionKey="a"
          history={["older prompt"]}
        />,
      );
    });
    const field = textarea();
    await act(async () => {
      type(field, "line one\nline two");
      field.setSelectionRange(12, 12);
    });
    await act(async () => {
      key(field, "ArrowUp");
    });
    expect(field.value).toBe("line one\nline two");
  });

  it("leaves ArrowUp to the slash menu while it is open", async () => {
    await act(async () => {
      root.render(
        <Composer
          disabled={false}
          placeholder="Message Roan"
          onSend={() => undefined}
          sessionKey="a"
          history={["older prompt"]}
          commands={[
            { name: "new", description: "New chat" },
            { name: "notes", description: "Notes" },
          ]}
        />,
      );
    });
    const field = textarea();
    await act(async () => {
      type(field, "/n");
      field.setSelectionRange(0, 0);
    });
    await act(async () => {
      key(field, "ArrowUp");
    });
    expect(field.value).toBe("/n");
  });
});

describe("the composer effort pill (M17)", () => {
  it("shows the level and one tap cycles low → normal → high → low", async () => {
    const picked: string[] = [];
    const render = async (effort: "low" | "normal" | "high" | null, offline = false) => {
      await act(async () => {
        root.render(
          <Composer
            disabled={false}
            offline={offline}
            placeholder="Message Roan"
            onSend={() => undefined}
            effort={effort}
            onEffortChange={(level) => picked.push(level)}
          />,
        );
      });
      return container.querySelector<HTMLButtonElement>(".composer__effort");
    };

    let pill = await render("normal");
    expect(pill?.textContent).toContain("Normal");
    expect(pill?.getAttribute("aria-label")).toContain("Thinking effort: normal");
    await act(async () => {
      pill?.click();
    });
    expect(picked).toEqual(["high"]);

    pill = await render("high");
    await act(async () => {
      pill?.click();
    });
    pill = await render("low");
    expect(pill?.textContent).toContain("Low");
    await act(async () => {
      pill?.click();
    });
    expect(picked).toEqual(["high", "low", "normal"]);

    // Offline the daemon cannot save it, so the pill refuses honestly.
    pill = await render("normal", true);
    expect(pill?.disabled).toBe(true);
  });

  it("is absent without a handler, so lean embeddings stay lean", async () => {
    await act(async () => {
      root.render(tree());
    });
    expect(container.querySelector(".composer__effort")).toBeNull();
  });
});
