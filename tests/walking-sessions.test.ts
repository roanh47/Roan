/**
 * Walking tests for conversation frames (truth C12, C13, C14, C41, C42, C43,
 * C45) and the core tools in a real turn (T11, T12, A12): socket frames in,
 * chain and disk as the record.
 */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { readSessions, sessionMessages } from "../src/chain/sessions.js";
import { lastText, startWalkingDaemon } from "./walking-harness.js";

const DISTIL = { chunks: [{ content: "[]" }] };
const answer = (text: string) => ({ chunks: [{ content: text }] });

test("C12/C13 archive, unarchive and delete frames fold the drawer", async () => {
  const daemon = await startWalkingDaemon();
  try {
    daemon.seed("session", { id: "s-one", title: "One" });
    daemon.seed("message", { text: "hello one", session: "s-one" });
    daemon.seed("session", { id: "s-two", title: "Two" });
    daemon.seed("message", { text: "hello two", session: "s-two" });

    assert.equal((await daemon.request<{ ok?: boolean }>("session_archive", { id: "s-one" })).ok, true);
    let index = readSessions(daemon.events());
    assert.deepEqual(index.sessions.map((entry) => entry.id), ["s-two"]);
    assert.deepEqual(index.archived.map((entry) => entry.id), ["s-one"]);
    // Archived is out of the way, not gone: its messages still fold.
    assert.deepEqual(sessionMessages(daemon.events(), "s-one"), [{ role: "user", text: "hello one" }]);

    await daemon.request("session_archive", { id: "s-one", archived: false });
    assert.equal((await daemon.request<{ ok?: boolean }>("session_pin", { id: "s-one" })).ok, true);
    assert.equal(readSessions(daemon.events()).sessions.find((entry) => entry.id === "s-one")?.pinned, true);
    await daemon.request("session_pin", { id: "s-one", pinned: false });
    assert.equal(readSessions(daemon.events()).sessions.find((entry) => entry.id === "s-one")?.pinned, false);

    index = readSessions(daemon.events());
    assert.deepEqual(index.sessions.map((entry) => entry.id), ["s-one", "s-two"]);
    assert.deepEqual(index.archived, []);

    await daemon.request("session_delete", { id: "s-two" });
    index = readSessions(daemon.events());
    assert.deepEqual(index.sessions.map((entry) => entry.id), ["s-one"]);
    assert.ok(!index.all.some((entry) => entry.id === "s-two"), "a deleted chat never reopens");
    // The tombstone hides; the chain keeps the words.
    assert.ok(daemon.events().some((event) => JSON.stringify(event.data).includes("hello two")));
  } finally {
    await daemon.close();
  }
});

test("C14 a temporary chat answers, then leaves history when another starts", async () => {
  const daemon = await startWalkingDaemon([answer("Temporary answer."), DISTIL]);
  try {
    daemon.send({ t: "new_session", ephemeral: true });
    const opened = await daemon.waitFrame((frame) => frame["t"] === "new_session", "the temporary session id");
    const temp = opened["session"];
    assert.equal(typeof temp, "string");
    daemon.say("a passing thought", temp as string);
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Temporary answer.");
    let index = readSessions(daemon.events());
    assert.ok(index.sessions.some((entry) => entry.id === temp && entry.ephemeral));

    daemon.send({ t: "new_session" });
    await daemon.waitFrame(
      (frame) => frame["t"] === "new_session" && frame["session"] !== temp,
      "the next session id",
    );
    index = readSessions(daemon.events());
    assert.ok(!index.all.some((entry) => entry.id === temp), "the ended temporary chat is not history");
    assert.ok(
      daemon.events().some((event) => JSON.stringify(event.data).includes("a passing thought")),
      "its events stay in the chain",
    );
  } finally {
    await daemon.close();
  }
});

test("C41/C42/C43 checkpoint, rewind branch and workspace restore", async () => {
  const daemon = await startWalkingDaemon([answer("Before."), DISTIL, answer("After rewind."), DISTIL]);
  try {
    daemon.seed("session", { id: "s-rewind", title: "Rewind" });
    daemon.seed("workspace", { path: "note.txt", op: "put", content: "version one\n" });
    await writeFile(join(daemon.paths.syncedWorkspace, "note.txt"), "version one\n", "utf8");
    daemon.say("first question", "s-rewind");
    await daemon.waitIdle();

    daemon.send({ t: "checkpoint", label: "before the change" });
    const checkpoint = await daemon.waitEvent((event) => event.type === "checkpoint", "the checkpoint event");
    const listed = await daemon.request<{ checkpoints?: { seq: number; label: string }[] }>("checkpoints_list");
    assert.ok(
      listed.checkpoints?.some((entry) => entry.seq === checkpoint.seq && entry.label === "before the change"),
      "the checkpoint panel frame lists it",
    );

    // The workspace moves on after the checkpoint, in the chain and on disk.
    daemon.seed("workspace", { path: "note.txt", op: "put", content: "version two\n" });
    daemon.seed("workspace", { path: "extra.txt", op: "put", content: "later\n" });
    await writeFile(join(daemon.paths.syncedWorkspace, "note.txt"), "version two\n", "utf8");
    await writeFile(join(daemon.paths.syncedWorkspace, "extra.txt"), "later\n", "utf8");

    daemon.send({ t: "rewind", seq: checkpoint.seq });
    const branch = await daemon.waitEvent(
      (event) =>
        event.type === "session" &&
        (event.data as { branchOf?: { session?: string } }).branchOf?.session === "s-rewind",
      "the branch session event",
    );
    const branchId = (branch.data as { id?: string }).id ?? "";
    assert.equal((branch.data as { branchOf?: { seq?: number } }).branchOf?.seq, checkpoint.seq);
    // The branch inherits the conversation up to the checkpoint.
    assert.deepEqual(sessionMessages(daemon.events(), branchId), [
      { role: "user", text: "first question" },
      { role: "assistant", text: "Before." },
    ]);
    // And the shared workspace is put back to that point.
    await daemon.waitFrame(
      (frame) => frame["t"] === "state",
      "a state frame after the restore",
    );
    const deadline = Date.now() + 5_000;
    for (;;) {
      const note = await readFile(join(daemon.paths.syncedWorkspace, "note.txt"), "utf8").catch(() => "");
      if (note === "version one\n") break;
      if (Date.now() > deadline) assert.fail(`workspace not restored, note.txt is ${JSON.stringify(note)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await assert.rejects(readFile(join(daemon.paths.syncedWorkspace, "extra.txt"), "utf8"));

    // The branch is a real conversation: a turn there sees the inherited past.
    daemon.say("continue from here", branchId);
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "After rewind.");
    const turnBody = JSON.stringify(daemon.stub.requests.at(-2)?.body);
    assert.match(turnBody, /first question/);
    assert.match(turnBody, /continue from here/);
  } finally {
    await daemon.close();
  }
});

test("C45 export frames write a conversation and the whole chain", async () => {
  const daemon = await startWalkingDaemon();
  try {
    daemon.seed("session", { id: "s-export", title: "Export me" });
    daemon.seed("message", { text: "export this question", session: "s-export" });
    daemon.seed("assistant", { text: "and this answer", session: "s-export" });

    const one = await daemon.request<{ ok?: boolean; path?: string; html?: string }>("export", {
      what: "s-export",
    });
    assert.equal(one.ok, true);
    const markdown = await readFile(one.path ?? "", "utf8");
    assert.match(markdown, /export this question/);
    assert.match(markdown, /and this answer/);
    assert.match(await readFile(one.html ?? "", "utf8"), /export this question/);

    const chain = await daemon.request<{ ok?: boolean; path?: string; count?: number }>("export", {
      what: "chain",
    });
    assert.equal(chain.ok, true);
    assert.equal(chain.count, daemon.events().length);
    const lines = (await readFile(chain.path ?? "", "utf8")).trim().split("\n");
    assert.equal(lines.length, daemon.events().length);

    const unknown = await daemon.request<{ ok?: boolean }>("export", { what: "no-such-chat" });
    assert.equal(unknown.ok, false);
  } finally {
    await daemon.close();
  }
});

test("T11/T12/A12 read, write, list and shell through allTools in one turn", async () => {
  const daemon = await startWalkingDaemon([
    {
      chunks: [
        { index: 0, id: "c-write", name: "write_file", arguments: JSON.stringify({ path: "made.txt", content: "made by the turn\n" }) },
        { index: 1, id: "c-read", name: "read_file", arguments: JSON.stringify({ path: "seed.txt" }) },
        { index: 2, id: "c-list", name: "list_dir", arguments: JSON.stringify({ path: "." }) },
        { index: 3, id: "c-shell", name: "run_shell", arguments: JSON.stringify({ command: "printf shell-ok" }) },
      ],
    },
    answer("All four ran."),
    DISTIL,
  ]);
  try {
    await writeFile(join(daemon.paths.syncedWorkspace, "seed.txt"), "seed content\n", "utf8");
    daemon.say("use your hands");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "All four ran.");
    assert.equal(await readFile(join(daemon.paths.syncedWorkspace, "made.txt"), "utf8"), "made by the turn\n");
    const results = daemon.events().filter((event) => event.type === "tool_result");
    const byName = new Map(
      results.map((event) => {
        const data = event.data as { name?: string; ok?: boolean; output?: string };
        return [data.name ?? "", data] as const;
      }),
    );
    for (const name of ["write_file", "read_file", "list_dir", "run_shell"]) {
      assert.equal(byName.get(name)?.ok, true, `${name} should succeed`);
    }
    assert.match(byName.get("read_file")?.output ?? "", /seed content/);
    assert.match(byName.get("list_dir")?.output ?? "", /seed\.txt/);
    assert.match(byName.get("run_shell")?.output ?? "", /shell-ok/);
  } finally {
    await daemon.close();
  }
});

test("A28 stop aborts a running shell command", async () => {
  const daemon = await startWalkingDaemon([
    {
      chunks: [
        {
          id: "c-sleep",
          name: "run_shell",
          arguments: JSON.stringify({ command: "sleep 30; printf done", timeout_seconds: 35 }),
        },
      ],
    },
    answer("should not be reached"),
    DISTIL,
  ]);
  try {
    daemon.say("run something slow");
    await daemon.waitEvent((event) => event.type === "tool_call", "the shell call");
    await new Promise((resolve) => setTimeout(resolve, 150));
    const started = Date.now();
    await daemon.request("cancel_turn");
    await daemon.waitIdle("the stopped shell turn to close");
    assert.ok(Date.now() - started < 10_000, "the shell did not run to completion");
    assert.notEqual(lastText(daemon.events(), "assistant"), "should not be reached");
  } finally {
    await daemon.close();
  }
});
