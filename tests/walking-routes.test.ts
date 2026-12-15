/**
 * Round 3 batch A walking tests (truth C23, M05, T21, T32, T34, A04, A13,
 * A29, A40, S18, S38, S52): real socket frames into the real daemon, a stub
 * model, a fake CDP endpoint and a fake computer driver. Nothing here calls
 * a handler directly, and nothing leaves this machine.
 */
import assert from "node:assert/strict";
import { access, mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";

import type { ComputerDriver } from "../src/computer/actions.js";
import { startFakeCdp } from "../src/testing/fake-cdp.js";
import { lastText, startWalkingDaemon, type WalkingDaemon } from "./walking-harness.js";

/** The memory distil after every turn is one more model call; feed it "[]". */
const DISTIL = { chunks: [{ content: "[]" }] };
const answer = (text: string) => ({ chunks: [{ content: text }] });
const call = (name: string, args: Record<string, unknown>) => ({
  chunks: [{ id: `call-${name}`, name, arguments: JSON.stringify(args) }],
});

function models(daemon: WalkingDaemon): string[] {
  return daemon.stub.requests.map((request) => {
    const body = request.body as { model?: unknown } | null;
    return typeof body?.model === "string" ? body.model : "?";
  });
}

function offeredTools(daemon: WalkingDaemon, requestIndex: number): string {
  const body = daemon.stub.requests[requestIndex]?.body as { tools?: unknown } | null;
  return JSON.stringify(body?.tools ?? []);
}

function toolResults(daemon: WalkingDaemon): string {
  return daemon
    .events()
    .filter((event) => event.type === "tool_result")
    .map((event) => JSON.stringify(event.data))
    .join("\n");
}

async function until(probe: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("C23 a thought is stored beside the answer and never replayed to the model", async () => {
  const daemon = await startWalkingDaemon([
    {
      chunks: [
        { reasoning: "THOUGHT-MARKER first. " },
        { reasoning: "Then the answer." },
        { content: "The answer itself." },
      ],
    },
    DISTIL,
    answer("Second answer."),
    DISTIL,
  ]);
  try {
    daemon.say("think about it");
    await daemon.waitIdle();
    const reasoning = daemon.events().find((event) => event.type === "reasoning");
    assert.equal(
      (reasoning?.data as { text?: string } | null)?.text,
      "THOUGHT-MARKER first. Then the answer.",
    );
    assert.equal(lastText(daemon.events(), "assistant"), "The answer itself.");
    assert.ok(
      daemon.frames.some((frame) => frame["t"] === "stream" && frame["kind"] === "reasoning"),
      "the thought streamed to the screen while it was thought",
    );
    daemon.say("and now?");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Second answer.");
    const secondTurn = JSON.stringify(daemon.stub.requests[2]?.body);
    assert.doesNotMatch(secondTurn, /THOUGHT-MARKER/, "reasoning is shown, not replayed");
    assert.match(secondTurn, /The answer itself/);
  } finally {
    await daemon.close();
  }
});

test("M05 auxiliary slots set by frame drive the mini, background and vision calls", async () => {
  const daemon = await startWalkingDaemon([
    call("delegate", { task: "summarise" }),
    answer("Mini summary."),
    answer("The mini said so."),
    DISTIL,
    answer("Side answer."),
    DISTIL,
    answer("A red square on white."),
    answer("It is a red square."),
    DISTIL,
  ]);
  try {
    const bad = await daemon.request<{ ok?: boolean; error?: string }>("auxiliary", {
      slot: "everything",
      model: "x",
    });
    assert.equal(bad.ok, false);
    assert.match(bad.error ?? "", /vision, background or mini/);
    for (const [slot, model] of [
      ["mini", "mini-stub"],
      ["background", "bg-stub"],
      ["vision", "vision-stub"],
    ] as const) {
      const saved = await daemon.request<{ ok?: boolean }>("auxiliary", { slot, model });
      assert.equal(saved.ok, true, slot);
    }
    const listed = await daemon.request<{ auxiliary: Record<string, { model: string } | null> }>(
      "auxiliary",
    );
    assert.equal(listed.auxiliary["mini"]?.model, "mini-stub");
    assert.equal(listed.auxiliary["background"]?.model, "bg-stub");
    assert.equal(listed.auxiliary["vision"]?.model, "vision-stub");

    daemon.seed("session", { id: "s-aux", title: "Aux" });
    daemon.say("delegate this", "s-aux");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "The mini said so.");
    // Main asks, the mini slot answers the delegate, main wraps up, the
    // background slot distils.
    assert.deepEqual(models(daemon), ["stub-model", "mini-stub", "stub-model", "bg-stub"]);

    const side = await daemon.request<{ ok?: boolean }>("side_question", {
      text: "quick aside?",
      session: "s-aux",
    });
    assert.equal(side.ok, true);
    await daemon.waitEvent(
      (event) => event.type === "assistant" && JSON.stringify(event.data).includes("Side answer."),
      "the side answer",
    );
    await daemon.waitIdle();
    assert.deepEqual(models(daemon).slice(4), ["bg-stub", "bg-stub"], "side + distil on background");

    daemon.send({
      t: "append",
      event: {
        id: "aux-image-1",
        type: "message",
        data: {
          text: "what is this?",
          session: "s-aux",
          image: { mime: "image/png", data: "aGVsbG8=" },
        },
      },
    });
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "It is a red square.");
    assert.deepEqual(models(daemon).slice(6), ["vision-stub", "stub-model", "bg-stub"]);
    const mainSaw = JSON.stringify(daemon.stub.requests[7]?.body);
    assert.match(mainSaw, /A red square on white/, "the main model got the description as text");
    assert.doesNotMatch(mainSaw, /aGVsbG8=/, "and not the image itself");

    const cleared = await daemon.request<{ auxiliary: Record<string, unknown> }>("auxiliary", {
      slot: "mini",
      model: "",
    });
    assert.equal(cleared.auxiliary["mini"], null, "an empty model hands the job back");
  } finally {
    await daemon.close();
  }
});

test("T21 the owner's policy.json is enforced in a daemon turn", async () => {
  const daemon = await startWalkingDaemon(
    [
      call("read_file", { path: "note.txt" }),
      call("read_file", { path: "private/secret.txt" }),
      call("run_shell", { command: "echo should-not-run" }),
      call("write_file", { path: "written.txt", content: "by policy\n" }),
      answer("Policy obeyed."),
      DISTIL,
    ],
    {
      policyJson: JSON.stringify({
        tools: { read_file: "allow", run_shell: "deny", write_file: "ask" },
        extraDenyDirs: ["private"],
      }),
    },
  );
  try {
    await writeFile(join(daemon.paths.syncedWorkspace, "note.txt"), "the note\n", "utf8");
    await mkdir(join(daemon.paths.syncedWorkspace, "private"), { recursive: true });
    await writeFile(join(daemon.paths.syncedWorkspace, "private", "secret.txt"), "secret\n", "utf8");
    daemon.say("read, peek, run, write");
    // write_file asks by policy; the other three resolve on their own.
    const request = await daemon.waitEvent(
      (event) => event.type === "approval_request",
      "the policy approval request",
    );
    assert.equal((request.data as { tool?: string }).tool, "write_file");
    assert.match(JSON.stringify(request.data), /requires confirmation by policy/);
    const req = (request.data as { req?: string }).req;
    assert.ok(req !== undefined);
    await daemon.request("tool_approve", { approval: req, allow: true });
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Policy obeyed.");
    const results = toolResults(daemon);
    assert.match(results, /the note/);
    assert.match(results, /policy denies read_file: .*protected directory/);
    assert.match(results, /policy denies run_shell: .*denied by policy/);
    assert.doesNotMatch(results, /should-not-run\n/, "the denied shell line never ran");
    assert.equal(
      await import("node:fs/promises").then((fs) =>
        fs.readFile(join(daemon.paths.syncedWorkspace, "written.txt"), "utf8"),
      ),
      "by policy\n",
    );
  } finally {
    await daemon.close();
  }
});

test("T21 an absolute path inside the turn's folder is not denied by the policy", async () => {
  // The policy is judged against the synced workspace turns work in; judged
  // against the local workspace, this read was denied as an escape.
  const daemon = await startWalkingDaemon(
    [call("read_file", { path: "PLACEHOLDER" }), answer("Read it."), DISTIL],
    { policyJson: JSON.stringify({ tools: { read_file: "allow" } }) },
  );
  try {
    // The script is fixed before the daemon exists, so the absolute path is
    // swapped in by re-asking: first turn proves the harness path shape.
    await writeFile(join(daemon.paths.syncedWorkspace, "abs.txt"), "absolute\n", "utf8");
    daemon.stub.enqueue(call("read_file", { path: join(daemon.paths.syncedWorkspace, "abs.txt") }));
    daemon.stub.enqueue(answer("Read absolute."));
    daemon.stub.enqueue(DISTIL);
    daemon.say("read the placeholder");
    await daemon.waitIdle();
    daemon.say("read the absolute path");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Read absolute.");
    assert.match(toolResults(daemon), /absolute/);
  } finally {
    await daemon.close();
  }
});

test("A04 tool_rule frames change what the next turn is offered", async () => {
  const daemon = await startWalkingDaemon([
    answer("First."),
    DISTIL,
    call("read_file", { path: "note.txt" }),
    answer("Second."),
    DISTIL,
    answer("Third."),
    DISTIL,
  ]);
  try {
    await writeFile(join(daemon.paths.syncedWorkspace, "note.txt"), "noted\n", "utf8");
    const off = await daemon.request<{ ok?: boolean }>("tool_rule", {
      tool: "read_file",
      enabled: false,
    });
    assert.equal(off.ok, true);
    await daemon.request("tool_rule", { tool: "delegate", enabled: false });
    await daemon.request("tool_rule", { tool: "research", enabled: false });
    daemon.say("first");
    await daemon.waitIdle();
    const firstTools = offeredTools(daemon, 0);
    assert.doesNotMatch(firstTools, /"read_file"/, "disabled by frame, not offered");
    assert.doesNotMatch(firstTools, /"delegate"/, "appended tools honour the switch too");
    assert.doesNotMatch(firstTools, /"research"/);
    assert.match(firstTools, /"list_dir"/, "neighbours stay offered");

    await daemon.request("tool_rule", { tool: "read_file", enabled: true, ask: true });
    daemon.say("second");
    const request = await daemon.waitEvent(
      (event) => event.type === "approval_request",
      "the ask rule from the frame",
    );
    const req = (request.data as { req?: string }).req;
    assert.ok(req !== undefined);
    await daemon.request("tool_approve", { approval: req, allow: true });
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Second.");
    assert.match(toolResults(daemon), /noted/);

    await daemon.request("tool_rule", { tool: "read_file", ask: false });
    daemon.say("third");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Third.");
    assert.equal(
      daemon.events().filter((event) => event.type === "approval_request").length,
      1,
      "ask switched off by frame: no second question",
    );
  } finally {
    await daemon.close();
  }
});

test("A13 a dangerous shell line asks every time; deny blocks, allow runs, nothing is learned", async () => {
  const daemon = await startWalkingDaemon([
    call("run_shell", { command: "chmod 777 victim.txt" }),
    answer("Refused, so nothing changed."),
    DISTIL,
    call("run_shell", { command: "chmod 777 victim.txt" }),
    answer("Allowed this once."),
    DISTIL,
  ]);
  try {
    const victim = join(daemon.paths.syncedWorkspace, "victim.txt");
    await writeFile(victim, "victim\n", "utf8");
    daemon.say("make it world-writable");
    const first = await daemon.waitEvent(
      (event) => event.type === "approval_request",
      "the dangerous-command question",
    );
    assert.match(JSON.stringify(first.data), /world-writable/);
    const firstReq = (first.data as { req?: string }).req;
    assert.ok(firstReq !== undefined);
    const denied = await daemon.request<{ ok?: boolean; learned?: boolean }>("tool_approve", {
      approval: firstReq,
      allow: false,
    });
    assert.deepEqual({ ok: denied.ok, learned: denied.learned }, { ok: true, learned: false });
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Refused, so nothing changed.");
    assert.notEqual((await stat(victim)).mode & 0o777, 0o777, "deny means the command never ran");
    assert.match(toolResults(daemon), /refused this tool call/);

    daemon.say("make it world-writable, really");
    await until(
      () => daemon.events().filter((event) => event.type === "approval_request").length === 2,
      "the second dangerous-command question",
    );
    const second = daemon.events().filter((event) => event.type === "approval_request")[1];
    const secondReq = (second?.data as { req?: string } | null)?.req;
    assert.ok(secondReq !== undefined);
    const allowed = await daemon.request<{ ok?: boolean; learned?: boolean }>("tool_approve", {
      approval: secondReq,
      allow: true,
    });
    assert.deepEqual(
      { ok: allowed.ok, learned: allowed.learned },
      { ok: true, learned: false },
      "a yes to one dangerous call is not a yes to the tool",
    );
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Allowed this once.");
    assert.equal((await stat(victim)).mode & 0o777, 0o777, "allow means it ran, this once");
    const decisions = daemon
      .events()
      .filter((event) => event.type === "tool_approval")
      .map((event) => (event.data as { decision?: string }).decision);
    assert.deepEqual(decisions, ["deny", "once"]);
  } finally {
    await daemon.close();
  }
});

test("T32 the browser tool walks a turn against a fake CDP endpoint", async () => {
  const cdp = await startFakeCdp();
  cdp.handle("Runtime.evaluate", () => ({ result: { type: "string", value: "Inbox: 2 unread" } }));
  const previous = process.env["BROWSER_CDP_URL"];
  process.env["BROWSER_CDP_URL"] = cdp.url;
  const daemon = await startWalkingDaemon([
    call("tool_search", { load: ["browser"] }),
    call("browser", { action: "read" }),
    answer("Two unread."),
    DISTIL,
  ]);
  try {
    daemon.say("read the page");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Two unread.");
    assert.match(toolResults(daemon), /Inbox: 2 unread/);
    assert.ok(cdp.connections >= 1, "the turn really dialled the CDP endpoint");
    assert.ok(cdp.lastRequest("Runtime.evaluate") !== undefined);
  } finally {
    await daemon.close();
    await cdp.close();
    if (previous === undefined) delete process.env["BROWSER_CDP_URL"];
    else process.env["BROWSER_CDP_URL"] = previous;
  }
});

/** A fake driver: records what it was asked, screenshots a real PNG header. */
function fakeDriver(): { driver: ComputerDriver; seen: string[] } {
  const seen: string[] = [];
  const png = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(800, 16);
  png.writeUInt32BE(600, 20);
  const ok = async (what: string) => {
    seen.push(what);
    return { ok: true as const };
  };
  return {
    seen,
    driver: {
      name: "fake-driver",
      available: () => ({ available: true }),
      screenshot: async () => {
        seen.push("screenshot");
        return {
          ok: true as const,
          screenshot: { mimeType: "image/png", base64: png.toString("base64") },
        };
      },
      move: (x, y) => ok(`move ${String(x)},${String(y)}`),
      click: (x, y) => ok(`click ${String(x)},${String(y)}`),
      type: (text) => ok(`type ${text}`),
      key: (combo) => ok(`key ${combo}`),
    },
  };
}

test("T34/A29 computer use in a turn: grant frame gates the fake driver", async () => {
  const { driver, seen } = fakeDriver();
  const daemon = await startWalkingDaemon(
    [
      call("tool_search", { load: ["computer"] }),
      call("computer", { action: "look" }),
      answer("Not allowed yet."),
      DISTIL,
      call("tool_search", { load: ["computer"] }),
      call("computer", { action: "look", question: "the button" }),
      answer("A button at (10, 20)."),
      call("computer", { action: "click", x: 10, y: 20 }),
      answer("Clicked it."),
      DISTIL,
      call("tool_search", { load: ["computer"] }),
      call("computer", { action: "look" }),
      answer("Stopped again."),
      DISTIL,
    ],
    { computerDriver: driver },
  );
  try {
    daemon.seed("session", { id: "s-comp", title: "Computer" });
    const before = await daemon.request<{ allowed?: boolean; available?: boolean; driver?: string }>(
      "computer_state",
      { session: "s-comp" },
    );
    assert.deepEqual(
      { allowed: before.allowed, available: before.available, driver: before.driver },
      { allowed: false, available: true, driver: "fake-driver" },
    );
    daemon.say("look at the screen", "s-comp");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Not allowed yet.");
    assert.match(toolResults(daemon), /not allowed for this conversation/);
    assert.deepEqual(seen, [], "no grant, the driver is never touched");

    const allowed = await daemon.request<{ allowed?: boolean; expiresAt?: number }>(
      "computer_allow",
      { session: "s-comp", minutes: 5 },
    );
    assert.equal(allowed.allowed, true);
    assert.ok((allowed.expiresAt ?? 0) > Date.now(), "the grant carries its end time");
    daemon.say("look and click", "s-comp");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Clicked it.");
    assert.deepEqual(seen, ["screenshot", "click 10,20"]);
    assert.match(toolResults(daemon), /Screen 800x600/);
    assert.match(toolResults(daemon), /A button at \(10, 20\)/);
    assert.match(toolResults(daemon), /clicked at \(10, 20\)/);

    const stopped = await daemon.request<{ allowed?: boolean }>("computer_stop", {
      session: "s-comp",
    });
    assert.equal(stopped.allowed, false);
    daemon.say("look again", "s-comp");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Stopped again.");
    assert.deepEqual(seen, ["screenshot", "click 10,20"], "stopped means stopped");
  } finally {
    await daemon.close();
  }
});

test("A40 a grant synced from another device counts here; an expired one does not", async () => {
  const { driver, seen } = fakeDriver();
  const daemon = await startWalkingDaemon(
    [
      call("tool_search", { load: ["computer"] }),
      call("computer", { action: "look" }),
      answer("A button at (10, 20)."),
      answer("Saw it, no local grant needed."),
      DISTIL,
    ],
    {
      computerDriver: driver,
      computerGrants: {
        "s-synced": Date.now() + 60_000,
        "s-expired": Date.now() - 1_000,
      },
    },
  );
  try {
    daemon.seed("session", { id: "s-synced", title: "Synced" });
    daemon.seed("session", { id: "s-expired", title: "Expired" });
    const synced = await daemon.request<{ allowed?: boolean }>("computer_state", {
      session: "s-synced",
    });
    assert.equal(synced.allowed, true, "the phone allowed it; this device honours it");
    const expired = await daemon.request<{ allowed?: boolean }>("computer_state", {
      session: "s-expired",
    });
    assert.equal(expired.allowed, false);
    daemon.say("look at the screen", "s-synced");
    await daemon.waitIdle();
    assert.equal(lastText(daemon.events(), "assistant"), "Saw it, no local grant needed.");
    assert.deepEqual(seen, ["screenshot"]);
  } finally {
    await daemon.close();
  }
});

test("S18 share-sheet intake hands the parked text over exactly once", async () => {
  const daemon = await startWalkingDaemon([]);
  try {
    const empty = await daemon.request<{ ok?: boolean; text?: string }>("take_shared");
    assert.deepEqual(empty, { ok: true, text: "" });
    const inbox = join(dirname(daemon.paths.home), "shared-inbox.txt");
    await writeFile(inbox, "shared from another app", "utf8");
    const taken = await daemon.request<{ ok?: boolean; text?: string }>("take_shared");
    assert.deepEqual(taken, { ok: true, text: "shared from another app" });
    await assert.rejects(access(inbox), "one read clears the inbox");
    const again = await daemon.request<{ ok?: boolean; text?: string }>("take_shared");
    assert.deepEqual(again, { ok: true, text: "" }, "the same text never lands twice");
  } finally {
    await daemon.close();
  }
});

test("S52 the storage window frame answers honestly off Android", async () => {
  const daemon = await startWalkingDaemon([]);
  try {
    const reply = await daemon.request<{
      ok?: boolean;
      created?: string[];
      existed?: string[];
      refused?: string | null;
    }>("storage_window");
    // This machine has no /storage/emulated/0: the frame must refuse with
    // the reason, not invent windows. The Android success path needs the
    // phone's All-files grant and stays unproven here.
    assert.equal(reply.ok, false);
    assert.deepEqual(reply.created, []);
    assert.match(reply.refused ?? "", /All files access/);
  } finally {
    await daemon.close();
  }
});

test("S38 the daemon serves its log at /log on the control port", async () => {
  const daemon = await startWalkingDaemon([]);
  try {
    daemon.seed("session", { id: "s-log", title: "Log" });
    await daemon.request("computer_allow", { session: "s-log", minutes: 1 });
    const response = await fetch(`http://127.0.0.1:${String(daemon.port)}/log`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/plain/);
    assert.match(await response.text(), /computer: allowed/);
  } finally {
    await daemon.close();
  }
});
