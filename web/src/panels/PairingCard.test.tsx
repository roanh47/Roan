// @vitest-environment jsdom

/**
 * The pairing card against a fake daemon: making a code shows the
 * code, the redemption link and the countdown; cancelling tells the
 * daemon and clears the card.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { PairingCard } from "./PairingCard.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: string[];

function fakeClient(): ChainClient {
  return {
    request<T>(kind: string): Promise<T> {
      asked.push(kind);
      if (kind === "control_pairing_create") {
        return Promise.resolve({
          ok: true,
          code: "ABCD-1234-EFGH-5678",
          expiresAt: Date.now() + 300_000,
          urls: ["http://100.64.0.2:6769/?pair=ABCD-1234-EFGH-5678"],
        } as T);
      }
      return Promise.resolve({ ok: true } as T);
    },
  } as ChainClient;
}

beforeEach(() => {
  asked = [];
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

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === label,
  );
  if (found === undefined) throw new Error(`no button "${label}"`);
  return found;
}

describe("PairingCard", () => {
  it("makes a code and shows the link and countdown", async () => {
    await act(async () => {
      root.render(<PairingCard client={fakeClient()} />);
    });
    expect(container.textContent).toContain("Pair another browser");
    await act(async () => {
      button("Make a pairing code").click();
    });
    expect(asked).toEqual(["control_pairing_create"]);
    expect(container.textContent).toContain("ABCD-1234-EFGH-5678");
    expect(container.textContent).toContain("one use");
    // The page origin wins over the daemon's advertised address here.
    expect(container.textContent).toContain("?pair=ABCD-1234-EFGH-5678");
    await act(async () => {
      button("Cancel this code").click();
    });
    expect(asked).toEqual(["control_pairing_create", "control_pairing_cancel"]);
    expect(container.textContent).toContain("Make a pairing code");
  });
});
