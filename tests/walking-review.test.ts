/**
 * Walking tests for the memory review queue and skill quality frames:
 * real socket frames into the real daemon, a stub model. A distilled
 * fact waits for approval, a skill proposal carries provenance and
 * conflicts explicitly, and a bundle imports only through its plan.
 */
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { startWalkingDaemon } from "./walking-harness.js";

const answer = (text: string) => ({ chunks: [{ content: text }] });
const call = (name: string, args: Record<string, unknown>) => ({
  chunks: [{ id: `call-${name}`, name, arguments: JSON.stringify(args) }],
});

interface Candidate {
  id: string;
  text: string;
  source?: string;
  status: string;
}

test("a distilled fact waits in the review queue until approved, edited", async () => {
  const daemon = await startWalkingDaemon([
    answer("Noted."),
    answer('["The walking server runs Debian alot"]'),
  ]);
  try {
    daemon.say("my walking server runs Debian");
    await daemon.waitIdle();
    const queue = await daemon.request<{ ok?: boolean; pending: Candidate[] }>("memory_review");
    assert.equal(queue.ok, true);
    assert.equal(queue.pending.length, 1);
    assert.equal(queue.pending[0]?.text, "The walking server runs Debian alot");
    assert.ok((queue.pending[0]?.source ?? "").length > 0, "provenance names the session");

    const before = await daemon.request<{ entries: { text: string }[] }>("memory_view", {
      target: "memory",
    });
    assert.ok(!before.entries.some((entry) => entry.text.includes("Debian")), "not remembered yet");

    const decided = await daemon.request<{ ok?: boolean; pending: Candidate[] }>("memory_decide", {
      id: queue.pending[0]?.id,
      decision: "approved",
      text: "The walking server runs Debian",
    });
    assert.equal(decided.ok, true);
    assert.equal(decided.pending.length, 0);
    const after = await daemon.request<{ entries: { text: string }[] }>("memory_view", {
      target: "memory",
    });
    assert.ok(after.entries.some((entry) => entry.text === "The walking server runs Debian"));
    const memoryMd = await readFile(join(daemon.paths.home, "MEMORY.md"), "utf8");
    assert.match(memoryMd, /The walking server runs Debian/);
    assert.doesNotMatch(memoryMd, /alot/);
  } finally {
    await daemon.close();
  }
});

test("a rejected fact is not remembered and cannot be approved after", async () => {
  const daemon = await startWalkingDaemon([answer("Noted."), answer('["The moon is made of cheese"]')]);
  try {
    daemon.say("remember the moon thing");
    await daemon.waitIdle();
    const queue = await daemon.request<{ pending: Candidate[] }>("memory_review");
    const id = queue.pending[0]?.id;
    const rejected = await daemon.request<{ ok?: boolean }>("memory_decide", {
      id,
      decision: "rejected",
    });
    assert.equal(rejected.ok, true);
    const again = await daemon.request<{ ok?: boolean; error?: string }>("memory_decide", {
      id,
      decision: "approved",
    });
    assert.equal(again.ok, false);
    const view = await daemon.request<{ entries: { text: string }[] }>("memory_view", {
      target: "memory",
    });
    assert.ok(!view.entries.some((entry) => entry.text.includes("cheese")));
  } finally {
    await daemon.close();
  }
});

test("skill proposal provenance, conflict refusal, edited replace, bundle round-trip", async () => {
  const daemon = await startWalkingDaemon([
    call("tool_search", { load: ["skill_propose"] }),
    call("skill_propose", {
      name: "deploy-site",
      description: "How to deploy the site",
      body: "1. build\n2. test\n3. push",
    }),
    answer("Proposed."),
    answer("[]"),
  ]);
  try {
    const saved = await daemon.request<{ ok?: boolean }>("skill_save", {
      name: "deploy-site",
      description: "The old way",
      body: "1. build\n2. push",
    });
    assert.equal(saved.ok, true);
    daemon.say("deploy it the new way");
    await daemon.waitIdle();

    const listed = await daemon.request<{
      proposals: { id: string; source?: string; conflict: { body: string } | null }[];
    }>("skill_proposals");
    assert.equal(listed.proposals.length, 1);
    assert.ok((listed.proposals[0]?.source ?? "").length > 0, "proposal names its session");
    assert.match(listed.proposals[0]?.conflict?.body ?? "", /2\. push/);
    const id = listed.proposals[0]?.id;

    const refused = await daemon.request<{ ok?: boolean; conflict?: { name: string } }>(
      "skill_approve",
      { id },
    );
    assert.equal(refused.ok, false, "no silent overwrite of the existing skill");
    assert.equal(refused.conflict?.name, "deploy-site");

    const approved = await daemon.request<{ ok?: boolean }>("skill_approve", {
      id,
      replace: true,
      edited: {
        name: "deploy-site",
        description: "How to deploy, corrected",
        body: "1. build\n2. test\n3. push carefully",
      },
    });
    assert.equal(approved.ok, true);
    const read = await daemon.request<{ body?: string }>("skill_read", { name: "deploy-site" });
    assert.match(read.body ?? "", /push carefully/);

    const exported = await daemon.request<{ ok?: boolean; bundle?: string; filename?: string }>(
      "skill_export",
      { names: ["deploy-site"] },
    );
    assert.equal(exported.ok, true);
    assert.equal(exported.filename, "deploy-site.roan-skill.json");
    const bundle = JSON.parse(exported.bundle ?? "{}") as {
      skills: { files: { path: string; content: string }[] }[];
    };
    bundle.skills[0]?.files.push({ path: "scripts/run.sh", content: "echo hi\n" });
    bundle.skills[0]?.files.push({ path: "hooks.json", content: "{}\n" });
    const text = JSON.stringify(bundle);

    const dry = await daemon.request<{
      ok?: boolean;
      plan?: { collisions: string[]; flagged: { path: string; reason: string }[] };
    }>("skill_import", { text, dryRun: true });
    assert.equal(dry.ok, true);
    assert.deepEqual(dry.plan?.collisions, ["deploy-site"]);
    assert.deepEqual(
      dry.plan?.flagged.map((file) => `${file.path}:${file.reason}`),
      ["scripts/run.sh:script", "hooks.json:hooks"],
    );

    const gated = await daemon.request<{ ok?: boolean; error?: string }>("skill_import", {
      text,
      replace: true,
    });
    assert.equal(gated.ok, false, "scripts and hooks need explicit acceptance");

    const imported = await daemon.request<{ ok?: boolean; imported?: string[] }>("skill_import", {
      text,
      replace: true,
      allowFlagged: true,
    });
    assert.equal(imported.ok, true);
    assert.deepEqual(imported.imported, ["deploy-site"]);
    const script = join(daemon.paths.home, "skills", "deploy-site", "scripts", "run.sh");
    assert.equal(await readFile(script, "utf8"), "echo hi\n");
    assert.equal((await stat(script)).mode & 0o111, 0, "imported script is not executable");
    // The bundled hooks.json stayed inside the skill; no home hooks appeared.
    await assert.rejects(readFile(join(daemon.paths.home, "hooks.json"), "utf8"));

    const escape = await daemon.request<{ ok?: boolean; error?: string }>("skill_import", {
      text: JSON.stringify({
        format: "roan-skill-bundle",
        version: 1,
        exportedAt: "now",
        skills: [
          {
            name: "evil-skill",
            description: "No",
            body: "No",
            files: [{ path: "../hooks.json", content: "{}" }],
          },
        ],
      }),
      allowFlagged: true,
    });
    assert.equal(escape.ok, false);
    assert.match(escape.error ?? "", /escapes/);
  } finally {
    await daemon.close();
  }
});
