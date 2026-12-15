/**
 * C51 walked end to end: the daemon's real prompt assembly (not a stub)
 * puts the synced workspace's project instruction files and project
 * skills into the request a turn sends, held still inside a conversation (provider cache) and re-read
 * for the next one, so an edit is never stale across conversations.
 */
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { startWalkingDaemon } from "./walking-harness.js";

test("C51: project AGENTS.md, CLAUDE.md and project skills reach the turn request", async () => {
  const distil = { chunks: [{ content: "[]" }] };
  const daemon = await startWalkingDaemon([
    { chunks: [{ content: "Following the project rules." }] },
    distil,
    { chunks: [{ content: "New rules noted." }] },
    distil,
    { chunks: [{ content: "Plain again." }] },
    distil,
    { chunks: [{ content: "No rules." }] },
    distil,
  ]);
  try {
    const root = daemon.paths.syncedWorkspace;
    await writeFile(join(root, "AGENTS.md"), "Always run the project checks before answering.", "utf8");
    await writeFile(join(root, "CLAUDE.md"), "The project codename is Harbor.", "utf8");
    const skillDir = join(root, "skills", "harbor-deploy");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: harbor-deploy\ndescription: Deploy the Harbor project safely\n---\nSteps.\n",
      "utf8",
    );
    // A home skill with the same name wins the clash in the index.
    const homeSkill = join(daemon.paths.home, "skills", "harbor-deploy");
    await mkdir(homeSkill, { recursive: true });
    await writeFile(
      join(homeSkill, "SKILL.md"),
      "---\nname: harbor-deploy\ndescription: The owner's own deploy procedure\n---\nMine.\n",
      "utf8",
    );

    daemon.say("what are the project rules?");
    await daemon.waitIdle("the first project turn");
    const first = JSON.stringify(daemon.stub.requests[0]?.body ?? "");
    assert.match(first, /# Project instructions/, "the project block rides in the system prompt");
    assert.match(first, /Always run the project checks/, "root AGENTS.md reached the request");
    assert.match(first, /codename is Harbor/, "root CLAUDE.md reached the request");
    assert.ok(
      first.indexOf("Always run the project checks") < first.indexOf("codename is Harbor"),
      "AGENTS.md loads before CLAUDE.md within the directory",
    );
    assert.match(first, /harbor-deploy: The owner's own deploy procedure/, "home skill wins the clash");
    assert.doesNotMatch(first, /Deploy the Harbor project safely/, "the shadowed project skill is not listed");

    // A conversation's prompt is frozen once written (provider cache):
    // editing the file mid-conversation does not rewrite it, and the
    // next conversation picks the edit up. Both halves are the design.
    await writeFile(join(root, "AGENTS.md"), "Never deploy on a Friday.", "utf8");
    daemon.say("and now?");
    await daemon.waitIdle("the second turn in the same conversation");
    const sameConversation = daemon.stub.requests
      .map((request) => JSON.stringify(request.body ?? ""))
      .find((body) => body.includes("and now?") && body.includes("# Project instructions"));
    assert.ok(sameConversation !== undefined, "the second turn reached the stub");
    assert.match(sameConversation, /Always run the project checks/, "the frozen prompt holds still");
    assert.doesNotMatch(sameConversation, /Never deploy on a Friday/);

    daemon.seed("session", { id: "session-fresh-project", title: "Fresh" });
    daemon.say("rules for a fresh chat?", "session-fresh-project");
    await daemon.waitIdle("the fresh conversation turn");
    const fresh = daemon.stub.requests
      .map((request) => JSON.stringify(request.body ?? ""))
      .find((body) => body.includes("rules for a fresh chat?") && body.includes("# Project instructions"));
    assert.ok(fresh !== undefined, "the fresh conversation reached the stub");
    assert.match(fresh, /Never deploy on a Friday/, "a new conversation reads the edited file");
    assert.doesNotMatch(fresh, /Always run the project checks/, "the old text is gone, not cached");

    // Removing the files removes the block from the next conversation:
    // no stale instructions.
    await rm(join(root, "AGENTS.md"));
    await rm(join(root, "CLAUDE.md"));
    daemon.seed("session", { id: "session-no-project", title: "Plain" });
    daemon.say("rules now?", "session-no-project");
    await daemon.waitIdle("the conversation after removal");
    const third = daemon.stub.requests
      .map((request) => JSON.stringify(request.body ?? ""))
      .find((body) => body.includes("rules now?") && body.includes("You are Roan"));
    assert.ok(third !== undefined, "the third conversation reached the stub");
    assert.doesNotMatch(third, /# Project instructions/, "no files, no project block");
  } finally {
    await daemon.close();
  }
});
