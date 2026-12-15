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
import { callNode, delegationFor, serveDelegation, type RelayOptions } from "./relay.js";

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

describe("two nodes over one chain", () => {
  it("callNode on A is served by B and the answer returns through the chain", async () => {
    const dirA = await fs.mkdtemp(path.join(os.tmpdir(), "roan-relay-a-"));
    const dirB = await fs.mkdtemp(path.join(os.tmpdir(), "roan-relay-b-"));
    const store = EventStore.open(":memory:");
    try {
      await fs.writeFile(path.join(dirB, "only-on-b.txt"), "from b\n", "utf8");
      const optionsA: RelayOptions = {
        store,
        chain: "chain-1",
        node: "node-a",
        tools: allTools(),
        cwd: dirA,
        timeoutMs: 5_000,
      };
      const optionsB: RelayOptions = { ...optionsA, node: "node-b", cwd: dirB };
      // B's replication loop, in miniature: serve every new chain event.
      let served = 0;
      const pump = setInterval(() => {
        const events = store.read("chain-1", served + 1, 100);
        for (const event of events) {
          served = Math.max(served, event.seq);
          void serveDelegation(optionsB, event);
        }
      }, 25);
      try {
        const output = await callNode(optionsA, "node-b", "read_file", { path: "only-on-b.txt" });
        assert.match(output, /from b/);
        // A file that only exists on A is not readable through B: the path
        // belongs to the machine that executes.
        await fs.writeFile(path.join(dirA, "only-on-a.txt"), "from a\n", "utf8");
        await assert.rejects(callNode(optionsA, "node-b", "read_file", { path: "only-on-a.txt" }));
      } finally {
        clearInterval(pump);
      }
      await assert.rejects(callNode(optionsA, "node-a", "read_file", { path: "x" }), /this machine/);
      await assert.rejects(callNode(optionsA, "node-b", "delete_path", { path: "x" }), /cannot be run/);
    } finally {
      store.close();
      await fs.rm(dirA, { recursive: true, force: true });
      await fs.rm(dirB, { recursive: true, force: true });
    }
  });
});

describe("partial mesh", () => {
  it("serves a request once even when it is applied twice", async () => {
    const h = await harness();
    try {
      const event = h.options.store.append("chain-1", {
        id: randomUUID(),
        node: "origin",
        type: "tool_call",
        data: {
          delegated: true,
          requestId: "req-duplicate",
          from: "origin",
          target: "executor",
          tool: "write_file",
          args: { path: "once.txt", content: "first" },
        },
      });
      assert.equal(await serveDelegation(h.options, event), true);
      // The same event applied again over a second mesh path, and a
      // replay after the answer landed: neither runs the write again.
      assert.equal(await serveDelegation(h.options, event), true);
      const results = h.options.store
        .read("chain-1", 1, 100)
        .filter((entry) => entry.type === "tool_result");
      assert.equal(results.length, 1);
    } finally {
      await h.cleanup();
    }
  });

  it("run_on_node goes through the mesh when the target cannot be dialled", async () => {
    const { createRunOnNodeTool } = await import("./relay.js");
    const { decideRoute } = await import("./relay-mesh.js");
    assert.equal(
      decideRoute({ targetName: "C", host: "10.0.0.3", port: 1, directReachable: false, meshPeers: ["B"] }).kind,
      "mesh",
    );
    assert.equal(
      decideRoute({ targetName: "C", host: "10.0.0.3", port: 1, directReachable: false, meshPeers: [] }).kind,
      "unreachable",
    );
    assert.equal(
      decideRoute({ targetName: "C", host: "", port: 0, directReachable: null, meshPeers: ["B"] }).kind,
      "mesh",
    );

    const dirA = await fs.mkdtemp(path.join(os.tmpdir(), "roan-mesh-a-"));
    const dirC = await fs.mkdtemp(path.join(os.tmpdir(), "roan-mesh-c-"));
    const store = EventStore.open(":memory:");
    try {
      await fs.writeFile(path.join(dirC, "on-c.txt"), "from c\n", "utf8");
      const optionsA: RelayOptions = {
        store,
        chain: "chain-1",
        node: "node-a",
        tools: allTools(),
        cwd: dirA,
        timeoutMs: 5_000,
        meshPeers: () => ["node-b"],
        probeNode: async () => false,
      };
      const optionsC: RelayOptions = { ...optionsA, node: "node-c", cwd: dirC };
      let served = 0;
      const pump = setInterval(() => {
        for (const event of store.read("chain-1", served + 1, 100)) {
          served = Math.max(served, event.seq);
          void serveDelegation(optionsC, event);
        }
      }, 25);
      try {
        const tool = createRunOnNodeTool(optionsA, () => [
          { node: "node-c", name: "C", host: "10.0.0.3", port: 6769, updatedAt: 0 },
        ]);
        const output = await tool.run(
          { node: "C", tool: "read_file", args: { path: "on-c.txt" } },
          { cwd: dirA },
        );
        assert.match(output, /from c/);
      } finally {
        clearInterval(pump);
      }
      // With no mesh link either, the refusal is up front and plain.
      const stranded = createRunOnNodeTool(
        { ...optionsA, meshPeers: () => [] },
        () => [{ node: "node-c", name: "C", host: "10.0.0.3", port: 6769, updatedAt: 0 }],
      );
      await assert.rejects(
        stranded.run({ node: "C", tool: "read_file", args: { path: "on-c.txt" } }, { cwd: dirA }),
        /no peer link is up/,
      );
    } finally {
      store.close();
      await fs.rm(dirA, { recursive: true, force: true });
      await fs.rm(dirC, { recursive: true, force: true });
    }
  });
});
describe("delegation sender binding", () => {
  it("a peer may not attribute a delegation to another node", async () => {
    const h = await harness();
    try {
      const event = h.options.store.append("chain-1", {
        id: randomUUID(),
        node: "mallory",
        type: "tool_call",
        data: {
          delegated: true, requestId: randomUUID(), from: "origin",
          target: "executor", tool: "read_file", args: { path: "note.txt" },
        },
      });
      assert.equal(delegationFor(event, "executor"), null);
      assert.equal(await serveDelegation(h.options, event), false);
    } finally {
      await h.cleanup();
    }
  });
});
