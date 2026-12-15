// @vitest-environment jsdom

/**
 * M01/M29: the model sheet one tap from chat. A pick inside a conversation
 * belongs to that conversation (`setSessionModel`); only a sheet without a
 * session writes the global provider pick. A refused pick stays open and
 * says why instead of closing as if it worked.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { ModelSheet } from "./ModelSheet.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: { kind: string; data: Record<string, unknown> }[];
let sessionPicks: { session: string; model: string }[];
let closed: number;

interface FakeOptions {
  readonly models?: { id: string; name: string }[];
  readonly modelsError?: string;
  readonly pickError?: string;
}

function fakeClient(options: FakeOptions = {}): ChainClient {
  const client = {
    request<T>(kind: string, data: Record<string, unknown> = {}): Promise<T> {
      asked.push({ kind, data });
      if (kind === "models_list") {
        return Promise.resolve({
          models: options.models ?? [
            { id: "model-a", name: "Model A" },
            { id: "model-b", name: "Model B" },
          ],
          ...(options.modelsError === undefined ? {} : { error: options.modelsError }),
        } as T);
      }
      if (kind === "effort") {
        return Promise.resolve(
          (data["effort"] === undefined ? { effort: "normal" } : { ok: true }) as T,
        );
      }
      if (kind === "provider_pick") {
        return Promise.resolve(
          (options.pickError === undefined
            ? { ok: true, provider: data["id"], model: data["model"] }
            : { error: options.pickError }) as T,
        );
      }
      return Promise.reject(new Error(`unexpected ${kind}`));
    },
    setSessionModel(session: string, model: string): Promise<unknown> {
      sessionPicks.push({ session, model });
      return Promise.resolve(
        options.pickError === undefined ? { ok: true, session, model } : { ok: false, error: options.pickError },
      );
    },
  };
  return client as unknown as ChainClient;
}

beforeEach(() => {
  asked = [];
  sessionPicks = [];
  closed = 0;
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

async function mount(
  client: ChainClient,
  props: { provider?: string | null; model?: string | null; session?: string | null } = {},
): Promise<void> {
  await act(async () => {
    root.render(
      <ModelSheet
        client={client}
        provider={props.provider === undefined ? "prov-1" : props.provider}
        model={props.model === undefined ? "model-a" : props.model}
        session={props.session === undefined ? "s-1" : props.session}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
  });
}

async function click(label: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes(label),
  );
  if (button === undefined) throw new Error(`no button "${label}" in: ${container.textContent ?? ""}`);
  await act(async () => {
    button.click();
  });
}

describe("ModelSheet", () => {
  it("lists the provider's models, marks the current one, picks per conversation", async () => {
    await mount(fakeClient());
    expect(asked).toContainEqual({ kind: "models_list", data: { id: "prov-1" } });
    expect(container.textContent).toContain("Model A");
    expect(container.textContent).toContain("Model B");
    expect(container.querySelector(".sheet__row--active")?.textContent).toContain("Model A");

    await click("Model B");
    expect(sessionPicks).toEqual([{ session: "s-1", model: "model-b" }]);
    expect(asked.some((entry) => entry.kind === "provider_pick")).toBe(false);
    expect(closed).toBe(1);
  });

  it("without a session the pick is the global provider pick", async () => {
    await mount(fakeClient(), { session: null });
    await click("Model B");
    expect(sessionPicks).toEqual([]);
    expect(asked).toContainEqual({
      kind: "provider_pick",
      data: { id: "prov-1", model: "model-b" },
    });
    expect(closed).toBe(1);
  });

  it("search narrows the list; effort is its own setting", async () => {
    await mount(fakeClient());
    const search = container.querySelector<HTMLInputElement>(".sheet__search");
    if (search === null) throw new Error("no search field");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(search, "model-b");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("Model B");
    expect(container.textContent).not.toContain("Model A");

    const high = [...container.querySelectorAll("button")].find(
      (entry) => entry.textContent === "High",
    );
    await act(async () => {
      high?.click();
    });
    expect(asked).toContainEqual({ kind: "effort", data: { effort: "high" } });
    expect(high?.getAttribute("aria-pressed")).toBe("true");
  });

  it("a refused pick stays open and shows the reason", async () => {
    await mount(fakeClient({ pickError: "unknown provider" }), { session: null });
    await click("Model B");
    expect(closed).toBe(0);
    expect(container.textContent).toContain("unknown provider");
  });

  it("no provider yet, and a provider that errors, both say so", async () => {
    await mount(fakeClient(), { provider: null });
    expect(container.textContent).toContain("No provider yet");
    expect(asked.some((entry) => entry.kind === "models_list")).toBe(false);

    await mount(fakeClient({ models: [], modelsError: "the provider refused the key" }));
    expect(container.textContent).toContain("the provider refused the key");
  });
});
