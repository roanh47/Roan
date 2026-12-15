// @vitest-environment jsdom

/**
 * The shared slot picker: live models become suggestions, a typed id
 * still works when the list cannot be had, and Clear saves an empty pick
 * (inherit) rather than only blanking the field.
 */

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { ModelPickField, type ModelPick } from "./ModelPickField.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root !== null) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function render(modelsAnswer: unknown): Promise<{ saved: ModelPick[]; asked: string[] }> {
  const saved: ModelPick[] = [];
  const asked: string[] = [];
  const client = {
    request: (kind: string, data: Record<string, unknown>) => {
      asked.push(`${kind}:${String(data["id"] ?? "")}`);
      return Promise.resolve(modelsAnswer);
    },
  } as unknown as ChainClient;
  function Harness(): React.ReactElement {
    const [pick, setPick] = useState<ModelPick>({ provider: "", model: "old-model" });
    return (
      <ModelPickField
        client={client}
        label="Vision"
        hint="hint"
        pick={pick}
        accounts={[{ id: "other", label: "Other account" }]}
        activeProvider="main-account"
        placeholder="Pick or type"
        onChange={setPick}
        onSave={(next) => saved.push(next)}
      />
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<Harness />);
  });
  return { saved, asked };
}

function button(text: string): HTMLButtonElement {
  const found = [...(container?.querySelectorAll("button") ?? [])].find(
    (entry) => entry.textContent === text,
  );
  if (found === undefined) throw new Error(`no ${text} button`);
  return found;
}

describe("ModelPickField", () => {
  it("offers the active provider's live models as suggestions", async () => {
    const { asked } = await render({
      models: [
        { id: "vision-1", name: "Vision One" },
        { id: "vision-2", name: "Vision Two" },
      ],
    });
    expect(asked).toEqual(["models_list:main-account"]);
    const options = [...(container?.querySelectorAll("datalist option") ?? [])].map(
      (entry) => entry.getAttribute("value"),
    );
    expect(options).toEqual(["vision-1", "vision-2"]);
    const input = container?.querySelector('input[aria-label="Vision model id"]');
    expect(input?.getAttribute("list")).not.toBeNull();
  });

  it("saves the current pick and clears to inherit", async () => {
    const { saved } = await render({ models: [] });
    await act(async () => button("Save").click());
    await act(async () => button("Clear").click());
    expect(saved).toEqual([
      { provider: "", model: "old-model" },
      { provider: "", model: "" },
    ]);
  });

  it("still renders a usable field when the provider lists nothing", async () => {
    await render({ error: "unknown provider" });
    expect(container?.querySelector("datalist")).toBeNull();
    expect(container?.querySelector('input[aria-label="Vision model id"]')).not.toBeNull();
  });
});
