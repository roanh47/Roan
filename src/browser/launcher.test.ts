import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  BrowserLauncher,
  browserCandidates,
  browserLaunchArgs,
  findBrowser,
  probeCdp,
  type BrowserChild,
} from "./launcher.js";

/** A fake child: records kills, can be told to exit. */
function fakeChild(): BrowserChild & { kills: string[]; exit(code: number): void } {
  const listeners: ((code: number | null) => void)[] = [];
  const child = {
    pid: 4242,
    kills: [] as string[],
    stderr: null,
    kill(signal?: NodeJS.Signals): boolean {
      child.kills.push(signal ?? "SIGTERM");
      return true;
    },
    on(_event: "exit", listener: (code: number | null) => void): unknown {
      listeners.push(listener);
      return child;
    },
    exit(code: number): void {
      for (const listener of listeners) listener(code);
    },
  };
  return child;
}

function withProfile(run: (profileDir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "roan-browser-"));
  return run(join(dir, "browser-profile")).finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe("browser launcher", () => {
  it("lets BROWSER_CDP_URL override everything, without probing or spawning", async () => {
    await withProfile(async (profileDir) => {
      let probed = 0;
      let spawned = 0;
      const launcher = new BrowserLauncher({
        profileDir,
        env: { BROWSER_CDP_URL: "ws://127.0.0.1:9333/devtools/browser/x" },
        probe: async () => {
          probed += 1;
          return null;
        },
        spawnImpl: () => {
          spawned += 1;
          return fakeChild();
        },
      });
      assert.equal(await launcher.ensure(), "ws://127.0.0.1:9333/devtools/browser/x");
      assert.equal(probed, 0);
      assert.equal(spawned, 0);
    });
  });

  it("refuses a non-loopback BROWSER_CDP_URL instead of launching around it", async () => {
    await withProfile(async (profileDir) => {
      const launcher = new BrowserLauncher({
        profileDir,
        env: { BROWSER_CDP_URL: "ws://192.168.1.20:9222/devtools/browser/x" },
        probe: async () => "ws://127.0.0.1:9222/devtools/browser/found",
      });
      await assert.rejects(launcher.ensure(), /not local; browser control is local-only/);
    });
  });

  it("uses a browser already answering on loopback 9222 and never reaps it", async () => {
    await withProfile(async (profileDir) => {
      let spawned = 0;
      const launcher = new BrowserLauncher({
        profileDir,
        env: {},
        probe: async (port) => {
          assert.equal(port, 9222);
          return "ws://127.0.0.1:9222/devtools/browser/already";
        },
        spawnImpl: () => {
          spawned += 1;
          return fakeChild();
        },
      });
      assert.equal(await launcher.ensure(), "ws://127.0.0.1:9222/devtools/browser/already");
      assert.equal(spawned, 0);
      assert.equal(launcher.launched, false);
      launcher.reap(); // a found browser is the owner's; nothing to kill
    });
  });

  it("launches an installed browser headless with the workspace profile, then reaps it", async () => {
    await withProfile(async (profileDir) => {
      const child = fakeChild();
      const calls: { command: string; args: readonly string[] }[] = [];
      let probes = 0;
      const launcher = new BrowserLauncher({
        profileDir,
        env: { PATH: "/fake/bin" },
        platform: "linux",
        isExecutable: (path) => path === "/fake/bin/chromium",
        probe: async () => {
          probes += 1;
          return probes < 3 ? null : "ws://127.0.0.1:9222/devtools/browser/launched";
        },
        spawnImpl: (command, args) => {
          calls.push({ command, args });
          return child;
        },
      });
      assert.equal(await launcher.ensure(), "ws://127.0.0.1:9222/devtools/browser/launched");
      assert.equal(calls[0]?.command, "/fake/bin/chromium");
      assert.ok(calls[0]?.args.includes("--headless=new"));
      assert.ok(calls[0]?.args.includes("--remote-debugging-port=9222"));
      assert.ok(calls[0]?.args.includes("--remote-debugging-address=127.0.0.1"));
      assert.ok(calls[0]?.args.includes(`--user-data-dir=${profileDir}`));
      assert.equal(launcher.launched, true);
      // A second ensure shares the launch instead of starting another browser.
      assert.equal(await launcher.ensure(), "ws://127.0.0.1:9222/devtools/browser/launched");
      launcher.reap();
      assert.deepEqual(child.kills, ["SIGTERM"]);
      assert.equal(launcher.launched, false);
    });
  });

  it("says honestly when no browser is installed and nothing answers", async () => {
    await withProfile(async (profileDir) => {
      const launcher = new BrowserLauncher({
        profileDir,
        env: { PATH: "/fake/bin" },
        platform: "linux",
        isExecutable: () => false,
        probe: async () => null,
      });
      await assert.rejects(launcher.ensure(), /no Chrome, Chromium, Edge or Brave found/);
      await assert.rejects(launcher.ensure(), /BROWSER_CDP_URL/);
    });
  });

  it("reports a browser that exits before its port answers, and retries next time", async () => {
    await withProfile(async (profileDir) => {
      const child = fakeChild();
      let spawns = 0;
      const launcher = new BrowserLauncher({
        profileDir,
        env: { PATH: "/fake/bin" },
        platform: "linux",
        isExecutable: (path) => path === "/fake/bin/google-chrome",
        probe: async () => null,
        spawnImpl: () => {
          spawns += 1;
          queueMicrotask(() => child.exit(1));
          return child;
        },
      });
      await assert.rejects(launcher.ensure(), /exited \(1\) before its debugging port answered/);
      await assert.rejects(launcher.ensure(), /exited \(1\)/);
      assert.equal(spawns, 2);
    });
  });

  it("finds browsers per platform and builds loopback-only launch args", () => {
    assert.ok(browserCandidates("darwin", {}).some((path) => path.includes("Google Chrome.app")));
    assert.ok(
      browserCandidates("win32", { PROGRAMFILES: "C:\\Program Files" }).some((path) =>
        path.endsWith("msedge.exe"),
      ),
    );
    assert.equal(
      findBrowser({
        platform: "darwin",
        env: {},
        isExecutable: (path) => path.includes("Brave Browser.app"),
      }),
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    );
    const args = browserLaunchArgs(9222, "/tmp/profile");
    assert.ok(args.includes("--remote-debugging-address=127.0.0.1"));
    assert.ok(!args.some((arg) => arg.includes("0.0.0.0")));
  });

  it("probeCdp only trusts a loopback websocket url in the answer", async () => {
    const answer = (url: string): typeof fetch =>
      (async () =>
        new Response(JSON.stringify({ webSocketDebuggerUrl: url }), { status: 200 })) as typeof fetch;
    assert.equal(
      await probeCdp(9222, answer("ws://127.0.0.1:9222/devtools/browser/x")),
      "ws://127.0.0.1:9222/devtools/browser/x",
    );
    assert.equal(await probeCdp(9222, answer("ws://192.168.1.20:9222/devtools/browser/x")), null);
    assert.equal(
      await probeCdp(9222, (async () => {
        throw new Error("connection refused");
      }) as typeof fetch),
      null,
    );
  });
});
