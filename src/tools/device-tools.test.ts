import assert from "node:assert/strict";
import test from "node:test";

import { createDeviceTool, DEVICE_COMMANDS } from "./device-tools.js";

/** Device control from the asking side: allowlist first, then one command. */
test("device_run sends an allowlisted command and returns the answer", async () => {
  const sent: string[] = [];
  const tool = createDeviceTool({
    send: (node, command) => {
      sent.push(`${node}:${command}`);
      return { sent: true };
    },
    wait: async () => "Linux phone 6.1",
  });
  const output = await tool.run({ node: "node-phone", command: "uname -a" }, { cwd: "/tmp" });
  assert.equal(output, "Linux phone 6.1");
  assert.deepEqual(sent, ["node-phone:uname -a"]);
});

test("a command outside the allowlist never leaves the process", async () => {
  let called = false;
  const tool = createDeviceTool({
    send: () => {
      called = true;
      return { sent: true };
    },
    wait: async () => "",
  });
  await assert.rejects(() => tool.run({ node: "node-phone", command: "rm -rf /" }, { cwd: "/tmp" }), /allowlist/);
  assert.equal(called, false);
  assert.ok(DEVICE_COMMANDS.includes("uptime"));
});

test("no live link and a refusal are both reported honestly", async () => {
  const unreachable = createDeviceTool({
    send: () => ({ sent: false, reason: "no live link to that device" }),
    wait: async () => "",
  });
  await assert.rejects(() => unreachable.run({ node: "node-gone", command: "uptime" }, { cwd: "/tmp" }), /no live link/);

  const refused = createDeviceTool({
    send: () => ({ sent: true }),
    wait: async () => "refused: device control: there is no grant for that node",
  });
  assert.match(
    await refused.run({ node: "node-phone", command: "uptime" }, { cwd: "/tmp" }),
    /no grant for that node/,
  );
});
