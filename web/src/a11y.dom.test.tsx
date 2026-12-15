// @vitest-environment jsdom

/**
 * S34: the accessibility contract of the main surfaces, checked in a
 * real DOM instead of by eyeballing aria attributes. Every control a
 * screen reader can land on must have a name, every field a label,
 * every image alt text, toggles must say their state, and nothing may
 * jump the tab order with a positive tabIndex. Modal focus trapping
 * has its own suite (components/modal-focus.dom.test.tsx); a real
 * screen reader on a real phone is still the missing device proof.
 */

import { act, createRef } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainEvent } from "./chain.js";
import { Composer } from "./components/Composer.js";
import { EffortPicker } from "./components/EffortPicker.js";
import { Rail } from "./components/Rail.js";
import { TitleBar } from "./components/TitleBar.js";
import { Transcript } from "./components/Transcript.js";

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

const event = (seq: number, type: string, data: unknown): ChainEvent =>
  ({ v: 1, chain: "c", seq, id: `e${String(seq)}`, node: "n", ts: seq, type, data }) as ChainEvent;

const noop = (): void => undefined;

/** The name a screen reader would announce, simplified to our surfaces. */
function accessibleName(element: Element): string {
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy !== null) {
    return labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
      .join(" ")
      .trim();
  }
  const label = element.getAttribute("aria-label")?.trim();
  if (label !== undefined && label.length > 0) return label;
  return element.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function fieldLabel(field: Element): string {
  const own = accessibleName(field);
  if (own.length > 0) return own;
  const id = field.getAttribute("id");
  if (id !== null) {
    const label = container.querySelector(`label[for="${id}"]`);
    if (label !== null) return label.textContent?.trim() ?? "";
  }
  return field.closest("label")?.textContent?.trim() ?? "";
}

async function renderApp(): Promise<void> {
  const tree: ReactElement = (
    <>
      <TitleBar
        pageTitle="Storage chat"
        inSettingsSubpage={false}
        menuOpen={false}
        railExpanded
        effort="high"
        provider="stub"
        shownModel="stub-model"
        onBack={noop}
        onToggleMenu={noop}
        onToggleRail={noop}
        onOpenSheet={noop}
        permissionMode="ask"
        onOpenPermissions={noop}
      />
      <Rail
        menuOpen={false}
        disabled={false}
        activeSession="a"
        sessions={[{ id: "a", title: "Storage chat", messages: 2 }]}
        archivedSessions={[{ id: "old", title: "Old incident", messages: 1 }]}
        events={[event(1, "message", { text: "the disk filled up", session: "a" })]}
        pendingApprovals={new Map([["a", 1]])}
        tasks={[]}
        exportNote={null}
        settingsActive={false}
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
      />
      <Transcript
        events={[
          event(1, "message", { text: "run the thing", session: "a" }),
          event(2, "assistant", { text: "Done.", session: "a" }),
          event(3, "error", { message: "provider is down", session: "a" }),
        ]}
        pending={[]}
        node="n"
        onRetry={noop}
        onRegenerate={noop}
        onReadAloud={noop}
        onApprove={noop}
      />
      <EffortPicker effort="normal" onPick={noop} labelled />
      <Composer
        disabled={false}
        placeholder="Message Roan"
        onSend={noop}
        planMode
        onPlanModeChange={noop}
        effort="high"
        onEffortChange={noop}
        onRecord={noop}
      />
    </>
  );
  await act(async () => {
    root.render(tree);
  });
}

describe("the main surfaces announce themselves (S34)", () => {
  it("every button and link has an accessible name", async () => {
    await renderApp();
    const controls = [...container.querySelectorAll("button, a[href]")];
    expect(controls.length).toBeGreaterThan(15);
    const unnamed = controls.filter((control) => accessibleName(control).length === 0);
    expect(unnamed.map((control) => control.outerHTML.slice(0, 120))).toEqual([]);
  });

  it("every field has a label and every image has alt text", async () => {
    await renderApp();
    const fields = [...container.querySelectorAll("input, textarea, select")];
    expect(fields.length).toBeGreaterThan(2);
    const unlabelled = fields.filter((field) => fieldLabel(field).length === 0);
    expect(unlabelled.map((field) => field.outerHTML.slice(0, 120))).toEqual([]);
    for (const image of container.querySelectorAll("img")) {
      expect(image.hasAttribute("alt")).toBe(true);
    }
  });

  it("toggles state, expanders point at real targets, tab order is natural", async () => {
    await renderApp();
    for (const toggle of container.querySelectorAll("[aria-pressed], [aria-expanded]")) {
      for (const attribute of ["aria-pressed", "aria-expanded"]) {
        const value = toggle.getAttribute(attribute);
        if (value !== null) expect(["true", "false"]).toContain(value);
      }
    }
    expect(container.querySelectorAll("[aria-pressed]").length).toBeGreaterThan(2);
    for (const expander of container.querySelectorAll("[aria-controls]")) {
      const target = expander.getAttribute("aria-controls");
      expect(target).not.toBeNull();
      expect(document.getElementById(target ?? "")).not.toBeNull();
    }
    for (const element of container.querySelectorAll("[tabindex]")) {
      expect(Number(element.getAttribute("tabindex"))).toBeLessThanOrEqual(0);
    }
  });

  it("the conversation is a polite live log and errors alert", async () => {
    await renderApp();
    const log = container.querySelector('[role="log"]');
    expect(log?.getAttribute("aria-live")).toBe("polite");
    expect(log?.getAttribute("aria-label")).toBe("Conversation");
    const alert = [...container.querySelectorAll('[role="alert"]')].find((entry) =>
      entry.textContent?.includes("provider is down"),
    );
    expect(alert).toBeDefined();
  });

  it("landmarks name the rail and the conversation", async () => {
    await renderApp();
    expect(container.querySelector('aside[aria-label="Conversations"]')).not.toBeNull();
    expect(container.querySelector("header")).not.toBeNull();
    const current = container.querySelector('[aria-current="true"]');
    expect(current?.textContent).toContain("Storage chat");
  });
});
