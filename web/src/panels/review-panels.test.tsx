// @vitest-environment jsdom

/**
 * The memory review queue, the skill proposal card and the skill bundle
 * card against the daemon's frame shapes: approve/edit/reject, conflict
 * diff with explicit replace, and import checked before it is written.
 */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChainClient } from "../chain.js";
import { SkillProposals, type SkillProposalRow } from "../components/SkillProposals.js";
import { MemoryReview } from "./MemoryReview.js";
import { SkillBundleCard } from "./SkillBundleCard.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let asked: { kind: string; data: Record<string, unknown> }[];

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

function fakeClient(handler: (kind: string, data: Record<string, unknown>) => unknown): ChainClient {
  const client = {
    request<T>(kind: string, data: Record<string, unknown> = {}): Promise<T> {
      asked.push({ kind, data });
      return Promise.resolve(handler(kind, data) as T);
    },
  };
  return client as unknown as ChainClient;
}

async function click(label: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find((entry) => entry.textContent === label);
  if (button === undefined) throw new Error(`no button "${label}" in: ${container.textContent ?? ""}`);
  await act(async () => {
    button.click();
  });
}

async function setText(label: string, value: string): Promise<void> {
  const field = container.querySelector<HTMLTextAreaElement | HTMLInputElement>(
    `[aria-label="${label}"]`,
  );
  if (field === null) throw new Error(`no field "${label}"`);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("MemoryReview", () => {
  it("lists pending facts with provenance and approves an edit", async () => {
    const candidate = {
      id: "c1",
      text: "The server runs Debian alot",
      source: "session-123456",
      seq: 4,
      status: "pending" as const,
    };
    const client = fakeClient((kind, data) => {
      if (kind === "memory_review") return { ok: true, pending: [candidate], decided: [] };
      if (kind === "memory_decide") return { ok: true, pending: [], decided: [{ ...candidate, status: data["decision"] }] };
      return { ok: false };
    });
    await act(async () => {
      root.render(<MemoryReview client={client} />);
    });
    expect(container.textContent).toContain("not remembered yet");
    expect(container.textContent).toContain("from chat session-");
    await click("Edit");
    await setText("Edited memory", "The server runs Debian");
    await click("Approve edited");
    const decide = asked.find((entry) => entry.kind === "memory_decide");
    expect(decide?.data).toEqual({ id: "c1", decision: "approved", text: "The server runs Debian" });
    expect(container.textContent).toContain("Recently decided");
  });

  it("rejects a candidate", async () => {
    const candidate = { id: "c2", text: "Wrong fact", seq: 1, status: "pending" as const };
    const client = fakeClient((kind) =>
      kind === "memory_review"
        ? { ok: true, pending: [candidate], decided: [] }
        : { ok: true, pending: [], decided: [{ ...candidate, status: "rejected" }] },
    );
    await act(async () => {
      root.render(<MemoryReview client={client} />);
    });
    await click("Reject");
    expect(asked.at(-1)?.data).toEqual({ id: "c2", decision: "rejected" });
  });
});

describe("SkillProposals", () => {
  const proposal: SkillProposalRow = {
    id: "skill:deploy-site:x",
    name: "deploy-site",
    description: "How to deploy",
    body: "1. build\n2. test\n3. push",
    status: "pending",
    seq: 3,
    source: "session-abcdef",
  };

  it("shows provenance and sends an edit-before-approve", async () => {
    const answers: unknown[] = [];
    await act(async () => {
      root.render(
        <SkillProposals
          proposals={[proposal]}
          onAnswer={(id, approve, options) => {
            answers.push({ id, approve, options });
            return Promise.resolve({ ok: true });
          }}
        />,
      );
    });
    expect(container.textContent).toContain("from chat session-");
    await click("Edit first");
    await setText("Instructions", "1. build\n2. push");
    await click("Save edited skill");
    expect(answers).toEqual([
      {
        id: proposal.id,
        approve: true,
        options: { edited: { name: "deploy-site", description: "How to deploy", body: "1. build\n2. push" } },
      },
    ]);
  });

  it("shows the conflict diff and only replaces on the explicit button", async () => {
    const answers: { replace?: boolean }[] = [];
    await act(async () => {
      root.render(
        <SkillProposals
          proposals={[
            {
              ...proposal,
              conflict: { name: "deploy-site", description: "Old way", body: "1. build\n2. push" },
            },
          ]}
          onAnswer={(_id, _approve, options) => {
            answers.push(options ?? {});
            return Promise.resolve({ ok: true });
          }}
        />,
      );
    });
    expect(container.textContent).toContain("already exists");
    expect(container.textContent).toContain("+ 2. test");
    await click("Replace existing skill");
    expect(answers).toEqual([{ replace: true }]);
  });
});

describe("SkillBundleCard", () => {
  it("checks an import, flags scripts, and gates the import button", async () => {
    const client = fakeClient((kind, data) => {
      if (kind === "skill_import" && data["dryRun"] === true) {
        return {
          ok: true,
          plan: {
            skills: [{ name: "deploy-site", description: "How", files: ["scripts/run.sh"] }],
            collisions: ["deploy-site"],
            flagged: [{ skill: "deploy-site", path: "scripts/run.sh", reason: "script" }],
          },
        };
      }
      if (kind === "skill_import") return { ok: true, imported: ["deploy-site"], skipped: [] };
      return { ok: false };
    });
    await act(async () => {
      root.render(<SkillBundleCard client={client} skillNames={["deploy-site"]} onChanged={() => undefined} />);
    });
    await setText("Skill bundle to import", '{"format":"roan-skill-bundle"}');
    await click("Check import");
    expect(container.textContent).toContain("Already exists: deploy-site");
    expect(container.textContent).toContain("script deploy-site/scripts/run.sh");
    const importButton = [...container.querySelectorAll("button")].find(
      (entry) => entry.textContent === "Import",
    );
    expect(importButton?.disabled).toBe(true);
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => {
      checkbox?.click();
    });
    expect(importButton?.disabled).toBe(false);
    await click("Import");
    const applied = asked.filter((entry) => entry.kind === "skill_import").at(-1);
    expect(applied?.data["allowFlagged"]).toBe(true);
    expect(container.textContent).toContain("Imported deploy-site");
  });
});
