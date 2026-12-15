import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { startWalkingDaemon } from "./walking-harness.js";

/**
 * Route-level: keybindings over the real control socket — rebind, unbind,
 * reset, and a conflict refused by name. The value is a synced setting,
 * so it is also in the state frame the app reads.
 */
describe("walking: configurable keybindings", () => {
  it("rebinds, refuses a conflict, unbinds and resets", async () => {
    const daemon = await startWalkingDaemon([]);
    try {
      const initial = await daemon.request<{ ok?: boolean; keybindings?: Record<string, string> }>("keybindings");
      assert.equal(initial.ok, true);
      assert.deepEqual(initial.keybindings, {});

      const rebound = await daemon.request<{ ok?: boolean; keybindings?: Record<string, string> }>(
        "keybindings",
        { action: "newChat", chord: "mod+j" },
      );
      assert.equal(rebound.ok, true);
      assert.equal(rebound.keybindings?.["newChat"], "mod+j");

      const conflict = await daemon.request<{ ok?: boolean; error?: string }>("keybindings", {
        action: "settings",
        chord: "mod+j",
      });
      assert.equal(conflict.ok, false);
      assert.match(conflict.error ?? "", /Start a new chat/);

      const unsafe = await daemon.request<{ ok?: boolean; error?: string }>("keybindings", {
        action: "settings",
        chord: "x",
      });
      assert.equal(unsafe.ok, false);

      const unbound = await daemon.request<{ ok?: boolean; keybindings?: Record<string, string> }>(
        "keybindings",
        { action: "palette", chord: "" },
      );
      assert.equal(unbound.keybindings?.["palette"], "");

      const reset = await daemon.request<{ ok?: boolean; keybindings?: Record<string, string> }>(
        "keybindings",
        { reset: true },
      );
      assert.deepEqual(reset.keybindings, {});
    } finally {
      await daemon.close();
    }
  });
});
