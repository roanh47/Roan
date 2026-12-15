// @vitest-environment jsdom

/**
 * Round 9: malformed daemon payloads render safely, and the a11y
 * semantics audit's fixes hold in a real DOM. Payloads go through
 * parseFrame exactly as the socket delivers them — wrong types, huge
 * strings, nested junk, missing fields — then into the screens that
 * used to crash on them (DevicesPage on a null sync probe / object
 * invite status, Rail on an object session title). Markup in text
 * stays text: no element is ever created from daemon strings.
 */

import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseFrame } from "./chain.js";
import type { ChainClient, ChainEvent, ChainSnapshot } from "./chain.js";
import { ContextMeter } from "./components/ContextMeter.js";
import { Conversation } from "./components/Conversation.js";
import { EffortPicker } from "./components/EffortPicker.js";
import { MermaidDiagram } from "./components/Diagram.js";
import { Rail } from "./components/Rail.js";
import { Transcript } from "./components/Transcript.js";
import { FileExplorer } from "./panels/FileExplorer.js";
import { PermissionModeCard } from "./panels/PermissionModeCard.js";
import { DevicesPage } from "./screens/DevicesPage.js";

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

const noop = (): void => undefined;

function snapshotFrom(raw: string): ChainSnapshot {
  const frame = parseFrame(raw);
  if (frame?.t !== "state") throw new Error("expected a state frame");
  const base: ChainSnapshot = {
    status: "open", chain: "c", node: "pc", peer: null, events: [], pending: [],
    lastSeq: 0, error: null, connectionIssue: null, theme: "system",
    fontSize: "normal", accent: "green", permissionMode: "open", keybindings: {},
    setupGuideDismissed: false, invite: null, inviteExpiresAt: null, invites: [],
    revokedNodes: [], selfRevoked: false, sessions: [], archivedSessions: [],
    activeSession: null, peers: [], nodes: [], ask: null, jobsFinished: null,
    notify: null, queued: null, stream: null,
  };
  return {
    ...base,
    invites: frame.data.invites ?? [],
    revokedNodes: frame.data.revokedNodes ?? [],
    sessions: frame.data.sessions ?? [],
    archivedSessions: frame.data.archivedSessions ?? [],
    nodes: frame.data.nodes ?? [],
    peers: frame.data.peers ?? [],
    ...(frame.data.sync === undefined ? {} : { sync: frame.data.sync }),
  };
}

const fakeClient = {
  request: () => Promise.resolve({ ok: true }),
  renameNode: noop,
  grantDevice: () => Promise.resolve(undefined),
  syncTest: () => Promise.resolve(undefined),
  leaveChain: noop,
} as unknown as ChainClient;

describe("malformed daemon payloads render safely", () => {
  it("DevicesPage survives object fields, a null sync probe and huge strings", async () => {
    const snapshot = snapshotFrom(
      JSON.stringify({
        t: "state",
        data: {
          chain: "c",
          node: "pc",
          invites: [
            { id: "i1", expiresAt: 1, status: { x: 1 }, createdBy: ["a"], redeemedBy: { z: 3 } },
            { id: "i2", expiresAt: 9_999_999_999_999, status: "pending", createdBy: "pc", redeemedBy: null },
          ],
          revokedNodes: [{ node: "old", name: { x: 1 } }],
          nodes: [
            { node: "pc", name: "<script>alert(1)</script>", host: { x: 1 }, port: "evil", live: true },
            { node: "phone", name: "n".repeat(5_000), host: "100.64.0.9", port: 99_999 },
          ],
          sync: {
            targetHead: "soon",
            upToDate: false,
            test: { probe: null, nodes: [null, { node: 5 }], pending: [{ x: 1 }], ok: true },
            peers: [{ node: "phone", endpoint: { x: 1 }, head: -3, lastSeen: "then", status: null }],
          },
        },
      }),
    );
    await act(async () => {
      root.render(<DevicesPage snapshot={snapshot} client={fakeClient} />);
    });
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.textContent).toContain("expired");
    // Live state is words for a screen reader, not only a coloured dot.
    expect(container.textContent).toContain("(live)");
    expect(container.textContent).toContain("(not live)");
    // Repeated Revoke buttons name their invite.
    const revoke = [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Revoke invite i2",
    );
    expect(revoke).toBeDefined();
  });

  it("Rail survives object titles and negative counts; badges are not live regions in buttons", async () => {
    const snapshot = snapshotFrom(
      JSON.stringify({
        t: "state",
        data: {
          chain: "c",
          node: "pc",
          sessions: [
            { id: "s1", title: { x: 1 }, messages: -5 },
            { id: "s1", title: "duplicate", messages: "many" },
            { id: "s2", title: "t".repeat(5_000), messages: 3 },
          ],
        },
      }),
    );
    await act(async () => {
      root.render(
        <Rail
          menuOpen={false}
          disabled={false}
          activeSession="s1"
          sessions={snapshot.sessions}
          archivedSessions={[]}
          events={[]}
          pendingApprovals={new Map([["s1", 2]])}
          tasks={[]}
          exportNote={null}
          settingsActive={false}
          updateAvailable
          searchRef={createRef<HTMLInputElement>()}
          onCloseMenu={noop}
          onNewChat={noop}
          onTemporaryChat={noop}
          onOpenTasks={noop}
          onOpenSettings={noop}
          onSelect={noop}
          onRename={noop}
          onExport={noop}
          onArchive={noop}
          onPin={noop}
          onUnarchive={noop}
          onDelete={noop}
        />,
      );
    });
    expect(container.textContent).toContain("Untitled chat");
    expect(container.textContent).toContain("(2 approval waiting in this chat)");
    expect(container.textContent).toContain("(update available)");
    // No live region nested inside a button.
    for (const button of container.querySelectorAll("button")) {
      expect(button.querySelector('[role="status"], [role="alert"]')).toBeNull();
    }
    const archivedToggle = [...container.querySelectorAll("button")].find((button) =>
      button.textContent.includes("Archived"),
    );
    expect(archivedToggle).toBeUndefined();
  });

  it("Transcript renders junk event data as inert text with named photos", async () => {
    const event = (seq: number, type: string, data: unknown): ChainEvent =>
      ({ v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "pc", ts: seq, type, data }) as ChainEvent;
    await act(async () => {
      root.render(
        <Transcript
          events={[
            event(1, "message", {
              text: "<img src=x onerror=alert(1)>",
              session: "s1",
              image: { mime: "image/png", data: "aGVsbG8=" },
            }),
            event(2, "assistant", { text: "[click](javascript:alert(1)) and [ok](https://example.com)", session: "s1" }),
            event(3, "compaction", { covers: -5, tokensBefore: Number.POSITIVE_INFINITY, tokensAfter: -1 }),
            event(4, "error", { message: { nested: ["junk"] } }),
            event(5, "tool_call", { name: { x: 1 }, args: { deep: { deeper: [1, 2, 3] } } }),
            event(6, "tool_result", { output: "x".repeat(20_000), ok: false }),
          ]}
          pending={[]}
          node="pc"
          onApprove={noop}
        />,
      );
    });
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
    const links = [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links).toEqual(["https://example.com"]);
    expect(container.textContent).not.toContain("-5 messages");
    expect(container.textContent).not.toContain("Infinity");
    const photo = container.querySelector("img.bubble__photo");
    expect(photo?.getAttribute("alt")).toBe("Attached photo 1");
  });

  it("ContextMeter clamps a malformed percent into the meter range", async () => {
    await act(async () => {
      root.render(
        <ContextMeter
          meter={{ usedTokens: Number.NaN, windowTokens: 100, percent: Number.NaN, estimated: false }}
          onCompact={noop}
          compactDisabled={false}
        />,
      );
    });
    const meter = container.querySelector('[role="meter"]');
    expect(meter?.getAttribute("aria-valuenow")).toBe("0");
    expect(container.textContent).not.toContain("NaN");
  });
});

describe("a11y semantics from the round 9 audit", () => {
  it("effort is a radiogroup: one Tab stop, arrows move and pick", async () => {
    const picked: string[] = [];
    await act(async () => {
      root.render(<EffortPicker effort="normal" onPick={(level) => picked.push(level)} labelled />);
    });
    const radios = [...container.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual([
      "false", "true", "false",
    ]);
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
    radios[1]?.focus();
    await act(async () => {
      radios[1]?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
    });
    expect(picked).toEqual(["high"]);
    expect(document.activeElement).toBe(radios[2]);
  });

  it("permission mode radios rove with arrow keys", async () => {
    await act(async () => {
      root.render(<PermissionModeCard client={fakeClient} current="open" />);
    });
    const radios = [...container.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, -1, 0]);
    radios[2]?.focus();
    await act(async () => {
      radios[2]?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
    });
    expect(document.activeElement).toBe(radios[0]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
  });

  it("explorer roots are a real tab pattern and the cursor is announced", async () => {
    await act(async () => {
      root.render(
        <FileExplorer
          nodes={[
            {
              node: "pc",
              name: "pc",
              folders: [
                { root: "workspace", entries: [{ path: "a.md", kind: "file", bytes: 1, status: "local" }] },
                { root: "synced", entries: [{ path: "b.md", kind: "file", bytes: 2, status: "synced" }] },
              ],
            },
          ]}
          self="pc"
          loadPreview={({ path }) => ({ path, text: "hi" })}
        />,
      );
    });
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs).toHaveLength(2);
    const selected = tabs.find((tab) => tab.getAttribute("aria-selected") === "true");
    expect(selected?.tabIndex).toBe(0);
    expect(tabs.filter((tab) => tab.tabIndex === -1)).toHaveLength(1);
    const panel = container.querySelector('[role="tabpanel"]');
    expect(panel?.getAttribute("aria-labelledby")).toBe(selected?.id);
    expect(selected?.getAttribute("aria-controls")).toBe(panel?.id);
    const group = container.querySelector('[aria-activedescendant]');
    const activeId = group?.getAttribute("aria-activedescendant");
    expect(activeId).not.toBeNull();
    expect(document.getElementById(activeId ?? "")).not.toBeNull();
    selected?.focus();
    await act(async () => {
      selected?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
    });
    const nowSelected = [...container.querySelectorAll('[role="tab"]')].find(
      (tab) => tab.getAttribute("aria-selected") === "true",
    );
    expect(nowSelected?.id).not.toBe(selected?.id);
    expect(document.activeElement).toBe(nowSelected);
  });

  it("turn status always exists for the composer's description", async () => {
    await act(async () => {
      root.render(
        <Conversation
          events={[]}
          pending={[]}
          node="pc"
          stream={null}
          activeSession="s1"
          onRegenerate={noop}
          onRetry={noop}
          onCheckpoint={noop}
          onApprove={noop}
          onEditMessage={noop}
        />,
      );
    });
    const status = document.getElementById("turn-status");
    expect(status?.getAttribute("role")).toBe("status");
    expect(status?.textContent).toBe("");
  });

  it("diagram drawing is hidden from assistive tech; the label carries it", async () => {
    await act(async () => {
      root.render(<MermaidDiagram source={"graph TD\n  A[Start] --> B[End]"} />);
    });
    const figure = container.querySelector('figure[role="img"]');
    expect(figure?.getAttribute("aria-label")).toContain("Start");
    expect(figure?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
});
