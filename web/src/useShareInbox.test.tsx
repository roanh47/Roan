// @vitest-environment jsdom

/**
 * S18 (web half): the share inbox hook asks on mount and whenever the app
 * becomes visible again, and only hands over real text. The daemon half —
 * one read clears the parked file — is walked in tests/walking-routes.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "./chain.js";
import { useShareInbox } from "./useShareInbox.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: string[];
let shared: string[];
let replies: string[];

function Probe({ client }: { client: ChainClient }): null {
  useShareInbox(client, (entry) => shared.push(entry.text));
  return null;
}

beforeEach(() => {
  asked = [];
  shared = [];
  replies = [];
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

async function mount(): Promise<void> {
  const client = {
    request<T>(kind: string): Promise<T> {
      asked.push(kind);
      return Promise.resolve({ ok: true, text: replies.shift() ?? "" } as T);
    },
  } as unknown as ChainClient;
  await act(async () => {
    root.render(<Probe client={client} />);
  });
}

describe("useShareInbox", () => {
  it("pulls on mount and hands over shared text once", async () => {
    replies = ["shared from another app"];
    await mount();
    expect(asked).toEqual(["take_shared"]);
    expect(shared).toEqual(["shared from another app"]);
  });

  it("empty and whitespace replies hand over nothing; visibility pulls again", async () => {
    replies = ["", "   ", "later share"];
    await mount();
    expect(shared).toEqual([]);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(shared).toEqual([]);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(asked).toEqual(["take_shared", "take_shared", "take_shared"]);
    expect(shared).toEqual(["later share"]);
  });
});
