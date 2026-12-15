// @vitest-environment jsdom

/**
 * The connector config screens against a fake daemon: the GitHub tools card
 * (distinct from the GitHub MCP connection), the webhook panel and the
 * generation panel. Secrets are typed, sent once, and never shown back;
 * the fake answers exactly the shapes `connector-frames.ts` replies with.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { GeneratePanel } from "./GeneratePanel.js";
import { GithubTokenCard } from "./GithubTokenCard.js";
import { WebhookPanel } from "./WebhookPanel.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: { kind: string; data: Record<string, unknown> }[];

function fakeClient(
  replies: Record<string, unknown | ((data: Record<string, unknown>) => unknown)>,
): Pick<ChainClient, "request"> {
  return {
    request<T>(kind: string, data: Record<string, unknown> = {}): Promise<T> {
      asked.push({ kind, data });
      const reply = replies[kind];
      if (reply === undefined) return Promise.reject(new Error(`unexpected ${kind}`));
      return Promise.resolve((typeof reply === "function" ? reply(data) : reply) as T);
    },
  };
}

async function mount(element: React.ReactElement): Promise<void> {
  await act(async () => {
    root.render(element);
  });
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes(label),
  );
  if (found === undefined) throw new Error(`no button "${label}" in: ${container.textContent ?? ""}`);
  return found;
}

async function click(label: string): Promise<void> {
  await act(async () => {
    button(label).click();
  });
}

async function type(label: string, value: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label="${label}"]`,
  );
  if (input === null) throw new Error(`no input "${label}"`);
  const prototype =
    input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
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

describe("GithubTokenCard", () => {
  it("is labelled apart from the MCP connection and sets/removes the token", async () => {
    let signedIn = false;
    const client = fakeClient({
      github_token_status: () => ({ ok: true, github: { signedIn, problem: null } }),
      github_token_set: () => {
        signedIn = true;
        return { ok: true, github: { signedIn, problem: null } };
      },
      github_token_remove: () => {
        signedIn = false;
        return { ok: true, github: { signedIn, problem: null } };
      },
    });
    await mount(<GithubTokenCard client={client as ChainClient} />);
    expect(container.textContent).toContain("GitHub tools (built-in)");
    expect(container.textContent).toContain("separate from a GitHub MCP connection");
    expect(container.textContent).toContain("No token is set yet");

    await type("GitHub tools token", "ghp-typed-secret");
    await click("Save GitHub tools token");
    expect(asked).toContainEqual({ kind: "github_token_set", data: { token: "ghp-typed-secret" } });
    expect(container.textContent).toContain("A token is set");
    expect(container.textContent).not.toContain("ghp-typed-secret");

    await click("Remove token");
    expect(asked.map((entry) => entry.kind)).toContain("github_token_remove");
    expect(container.textContent).toContain("No token is set yet");
  });
});

describe("WebhookPanel", () => {
  it("saves the address and secret separately and removes the secret", async () => {
    let secretSet = false;
    const reply = () => ({
      ok: true,
      webhook: { url: "https://example.test/hook", secretSet, problem: null },
    });
    const client = fakeClient({
      webhook_config_status: reply,
      webhook_config_save: reply,
      webhook_secret_set: () => {
        secretSet = true;
        return reply();
      },
      webhook_secret_remove: () => {
        secretSet = false;
        return reply();
      },
    });
    await mount(<WebhookPanel client={client as ChainClient} />);
    expect(container.textContent).toContain("No secret is set yet");
    await click("Save webhook address");
    expect(asked).toContainEqual({
      kind: "webhook_config_save",
      data: { url: "https://example.test/hook" },
    });
    await type("Webhook secret", "wh-typed-secret");
    await click("Save webhook secret");
    expect(asked).toContainEqual({ kind: "webhook_secret_set", data: { secret: "wh-typed-secret" } });
    expect(container.textContent).toContain("A secret is set");
    expect(container.textContent).not.toContain("wh-typed-secret");
    await click("Remove secret");
    expect(container.textContent).toContain("No secret is set yet");
  });
});

describe("GeneratePanel", () => {
  it("saves providers, workflow and key without showing them back", async () => {
    const status = {
      backend: "",
      imageBackend: "comfyui",
      videoBackend: "",
      musicBackend: "",
      baseUrl: "http://127.0.0.1:8188",
      model: "",
      timeoutMs: null,
      pollIntervalMs: null,
      maxBytes: null,
      workflowSet: true,
      apiKeySet: false,
      problem: null,
    };
    const client = fakeClient({
      generate_config_status: { ok: true, generate: status },
      generate_config_save: { ok: true, generate: status },
      generate_key_set: { ok: true, generate: { ...status, apiKeySet: true } },
    });
    await mount(<GeneratePanel client={client as ChainClient} />);
    expect(container.textContent).toContain("A ComfyUI workflow is saved");
    await type("Model", "gpt-image-1");
    await type("ComfyUI workflow", JSON.stringify({ "1": { class_type: "KSampler" } }));
    await click("Save generation settings");
    const save = asked.find((entry) => entry.kind === "generate_config_save");
    expect(save?.data["imageBackend"]).toBe("comfyui");
    expect(save?.data["model"]).toBe("gpt-image-1");
    expect(save?.data["workflow"]).toEqual({ "1": { class_type: "KSampler" } });
    expect(container.textContent).not.toContain("KSampler");

    await type("Generation key", "gen-typed-secret");
    await click("Save generation key");
    expect(asked).toContainEqual({ kind: "generate_key_set", data: { apiKey: "gen-typed-secret" } });
    expect(container.textContent).not.toContain("gen-typed-secret");
  });

  it("refuses a workflow that is not JSON before sending anything", async () => {
    const client = fakeClient({
      generate_config_status: {
        ok: true,
        generate: {
          backend: "",
          imageBackend: "",
          videoBackend: "",
          musicBackend: "",
          baseUrl: "",
          model: "",
          timeoutMs: null,
          pollIntervalMs: null,
          maxBytes: null,
          workflowSet: false,
          apiKeySet: false,
          problem: null,
        },
      },
    });
    await mount(<GeneratePanel client={client as ChainClient} />);
    await type("ComfyUI workflow", "not json");
    await click("Save generation settings");
    expect(container.textContent).toContain("not valid JSON");
    expect(asked.map((entry) => entry.kind)).toEqual(["generate_config_status"]);
  });
});
