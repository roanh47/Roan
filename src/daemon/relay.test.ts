import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { EventStore } from "../chain/store.js";
import { allTools } from "../tools.js";
import { parsePolicy } from "../tools/policy.js";
import { createAuditLog, type AuditLog } from "../safety/audit-log.js";
import { serveDelegation, type RelayOptions } from "./relay.js";

/**
 * A relayed call is re-checked on the machine that executes it, through the
 * same guard a local call passes. These tests walk the real registered
 * tools and a real chain store, the way replication hands requests over.
 */
interface Harness {
  readonly options: RelayOptions;
  readonly audit: AuditLog;
  readonly dir: string;
  serve(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: string }>;
  cleanup(): Promise<void>;
}

async function harness(policy?: RelayOptions["policy"]): Promise<Harness> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "roan-relay-"));
  const store = EventStore.open(":memory:");
  const audit = createAuditLog({ capacity: 50 });
  const options: RelayOptions = {
    store,
    chain: "chain-1",
    node: "executor",
    tools: allTools(),
    cwd: dir,
    audit,
    ...(policy === undefined ? {} : { policy }),
  };
  return {
    options,
    audit,
    dir,
    async serve(tool, args) {
      const event = store.append("chain-1", {
        id: randomUUID(),
        node: "origin",
        type: "tool_call",
        data: {
          delegated: true,
          requestId: randomUUID(),
          from: "origin",
          target: "executor",
          tool,
          args,
        },
      });
      assert.equal(await serveDelegation(options, event), true);
      const results = store
        .read("chain-1", 1, 100)
        .filter((entry) => entry.type === "tool_result");
      const last = results[results.length - 1];
      const data = last?.data as { ok?: unknown; output?: unknown } | null;
      return {
        ok: data?.ok === true,
        output: typeof data?.output === "string" ? data.output : "",
      };
    },
    async cleanup() {
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

describe("relayed calls are re-checked on the executor", () => {
  it("runs an ordinary delegated write and audits it", async () => {
    const h = await harness();
    try {
      const result = await h.serve("write_file", { path: "note.txt", content: "hello" });
      assert.equal(result.ok, true);
      assert.equal(await fs.readFile(path.join(h.dir, "note.txt"), "utf8"), "hello");
      assert.equal(h.audit.list()[0]?.decision, "allow");
      assert.match(h.audit.list()[0]?.reason ?? "", /Create note\.txt/);
    } finally {
      await h.cleanup();
    }
  });

  it("refuses a dangerous shell line nobody here approved", async () => {
    const h = await harness();
    try {
      const result = await h.serve("run_shell", { command: "rm -rf /" });
      assert.equal(result.ok, false);
      assert.match(result.output, /refused/);
      assert.equal(h.audit.list()[0]?.decision, "deny");
    } finally {
      await h.cleanup();
    }
  });

  it("refuses secret-looking content and paths outside the workspace", async () => {
    const h = await harness();
    try {
      const secret = await h.serve("write_file", {
        path: ".env",
        content: `key = "sk-${"b".repeat(24)}"\n`,
      });
      assert.equal(secret.ok, false);
      await assert.rejects(fs.stat(path.join(h.dir, ".env")));
      const escape = await h.serve("write_file", { path: "../outside.txt", content: "x" });
      assert.equal(escape.ok, false);
      assert.match(escape.output, /policy denies|escapes the workspace/);
    } finally {
      await h.cleanup();
    }
  });

  it("honours this device's owner policy deny", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "roan-relay-policy-"));
    const h = await harness(parsePolicy({ tools: { write_file: "deny" } }, dir));
    try {
      const result = await h.serve("write_file", { path: "note.txt", content: "hello" });
      assert.equal(result.ok, false);
      assert.match(result.output, /policy denies write_file/);
      await assert.rejects(fs.stat(path.join(h.dir, "note.txt")));
    } finally {
      await h.cleanup();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("still refuses a tool that is not delegable", async () => {
    const h = await harness();
    try {
      const result = await h.serve("delete_path", { path: "note.txt", confirm: true });
      assert.equal(result.ok, false);
      assert.match(result.output, /not delegable/);
    } finally {
      await h.cleanup();
    }
  });
});
