import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  applyLoginItem,
  defaultLoginTarget,
  linuxDesktopEntry,
  macosLaunchAgent,
  windowsRunValue,
} from "./login-item.js";

const home = mkdtempSync(path.join(tmpdir(), "roan-login-"));
after(() => rmSync(home, { recursive: true, force: true }));

describe("login item", () => {
  it("linux writes and removes an XDG autostart entry", async () => {
    const options = { platform: "linux" as const, home, target: ["/opt/Roan/Roan"] };
    const on = await applyLoginItem(true, options);
    assert.equal(on.supported, true);
    const file = path.join(home, ".config", "autostart", "roan.desktop");
    assert.equal(on.detail, file);
    const text = readFileSync(file, "utf8");
    assert.match(text, /\[Desktop Entry\]/);
    assert.match(text, /Exec="\/opt\/Roan\/Roan"/);
    await applyLoginItem(false, options);
    assert.equal(existsSync(file), false);
    // Removing twice is still fine.
    await applyLoginItem(false, options);
  });

  it("macos writes and removes a LaunchAgent plist", async () => {
    const options = { platform: "darwin" as const, home, target: ["/Applications/Roan.app/Contents/MacOS/Roan"] };
    const on = await applyLoginItem(true, options);
    const file = path.join(home, "Library", "LaunchAgents", "dev.roan.plist");
    assert.equal(on.detail, file);
    const text = readFileSync(file, "utf8");
    assert.match(text, /<string>dev\.roan<\/string>/);
    assert.match(text, /<key>RunAtLoad<\/key>\s*<true\/>/);
    await applyLoginItem(false, options);
    assert.equal(existsSync(file), false);
  });

  it("windows writes and deletes the per-user Run value through reg.exe", async () => {
    const calls: string[][] = [];
    const run = async (file: string, args: readonly string[]): Promise<void> => {
      calls.push([file, ...args]);
    };
    const options = { platform: "win32" as const, home, target: ["C:\\Program Files\\Roan\\Roan.exe"], run };
    await applyLoginItem(true, options);
    assert.deepEqual(calls[0]?.slice(0, 2), ["reg.exe", "add"]);
    assert.ok(calls[0]?.includes('"C:\\Program Files\\Roan\\Roan.exe"'));
    await applyLoginItem(false, options);
    assert.deepEqual(calls[1]?.slice(0, 2), ["reg.exe", "delete"]);
  });

  it("a platform with no login is a supported no-op, not an error", async () => {
    const result = await applyLoginItem(true, { platform: "other", home });
    assert.equal(result.supported, false);
    assert.equal(result.enabled, false);
  });

  it("the target is the app when the shell named it, the daemon otherwise", () => {
    assert.deepEqual(defaultLoginTarget({ ROAN_APP_EXE: "/opt/Roan/Roan" }), ["/opt/Roan/Roan"]);
    const headless = defaultLoginTarget({});
    assert.equal(headless[0], process.execPath);
    assert.match(headless[1] ?? "", /main\.js$/);
  });

  it("entry renderers quote and escape what the OS will parse", () => {
    assert.match(linuxDesktopEntry(["/opt/my app/Roan"]), /Exec="\/opt\/my app\/Roan"/);
    assert.match(macosLaunchAgent(["/opt/a&b/Roan"]), /a&amp;b/);
    assert.equal(windowsRunValue(["C:\\Roan.exe", "--flag"]), '"C:\\Roan.exe" "--flag"');
  });
});
