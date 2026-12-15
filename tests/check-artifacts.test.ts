import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("check-artifacts.sh", () => {
  function runCheck(assets: string[]): { status: number; out: string } {
    const dir = mkdtempSync(join(tmpdir(), "roan-check-artifacts-"));
    try {
      // A fake `gh` that answers the one query the script makes.
      const gh = join(dir, "gh");
      writeFileSync(gh, `#!/bin/sh\nprintf '%s\\n' ${assets.map((a) => `'${a}'`).join(" ")}\n`);
      chmodSync(gh, 0o755);
      const result = spawnSync("bash", [join(root, "scripts/check-artifacts.sh"), "v0.2.0", "roanh47/Roan"], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` },
      });
      return { status: result.status ?? 1, out: `${result.stdout}\n${result.stderr}` };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const installers = [
    "Roan-0.2.0-x64.msi",
    "Roan-0.2.0-arm64.dmg",
    "Roan-0.2.0-x86_64.AppImage",
    "Roan-0.2.0-x86_64.deb",
    "Roan-0.2.0-x86_64.rpm",
    "Roan-0.2.0-x86_64-pacman.tar.gz",
    "Roan-0.2.0.apk",
    "latest.json",
  ];

  it("accepts the seven installers plus the feed, updater artifacts allowed", () => {
    const { status, out } = runCheck([...installers, "Roan-0.2.0-x86_64.AppImage.sig", "Roan-0.2.0-x86_64.deb.sig", "Roan-0.2.0-x86_64.rpm.sig"]);
    assert.equal(status, 0, out);
    assert.match(out, /OK:/);
  });

  it("rejects the old .exe name and a missing feed", () => {
    const { status, out } = runCheck([
      "Roan-0.2.0-x64.exe",
      "Roan-0.2.0-arm64.dmg",
      "Roan-0.2.0-x86_64.AppImage",
      "Roan-0.2.0.apk",
    ]);
    assert.equal(status, 1, out);
    assert.match(out, /missing expected asset\(s\):\n  - Roan-0\.2\.0-x64\.msi\n(?:  - .*\n)*  - latest\.json/);
    assert.match(out, /unexpected asset\(s\).*\n  \+ Roan-0\.2\.0-x64\.exe/);
  });

  it("the script itself is valid bash", () => {
    execFileSync("bash", ["-n", join(root, "scripts/check-artifacts.sh")]);
  });
});
