import assert from "node:assert/strict";
import { describe, it } from "node:test";

// The release script is plain .mjs; its pure builder is imported here
// so the feed shape is pinned without a real release.
// @ts-expect-error no types for the script
import { buildLatestJson, updaterAssets } from "../scripts/make-latest-json.mjs";

describe("make-latest-json", () => {
  it("names the updater asset per Tauri platform", () => {
    assert.deepEqual(updaterAssets("0.2.0"), {
      "windows-x86_64": "Roan-0.2.0-x64.msi",
      "windows-x86_64-msi": "Roan-0.2.0-x64.msi",
      "darwin-aarch64": "Roan-0.2.0-arm64.app.tar.gz",
      "linux-x86_64-deb": "Roan-0.2.0-x86_64.deb",
      "linux-x86_64-rpm": "Roan-0.2.0-x86_64.rpm",
    });
    // No pacman/AUR, APK or dmg entry: the updater cannot install those.
    // No bare linux-x86_64 or appimage entry either: Linux ships deb/rpm
    // packages only, named with their format suffix.
    assert.equal(Object.keys(updaterAssets("0.2.0")).some((k) => /pacman|android|appimage/.test(k)), false);
    assert.equal("linux-x86_64" in updaterAssets("0.2.0"), false);
  });

  it("builds the Tauri feed from signed artifacts and skips the rest", () => {
    const files = new Set([
      "release/Roan-0.2.0-x64.msi",
      "release/Roan-0.2.0-x64.msi.sig",
      "release/Roan-0.2.0-x86_64.deb",
      // No .sig for Linux, no macOS artifact at all.
    ]);
    const { feed, skipped } = buildLatestJson({
      version: "0.2.0",
      repo: "roanh47/Roan",
      dir: "release",
      notes: "Notes.",
      pubDate: "2026-12-15T00:00:00Z",
      exists: (path: string) => files.has(path),
      readFile: () => "c2lnbmF0dXJl\n",
    });
    assert.equal(feed.version, "0.2.0");
    assert.equal(feed.notes, "Notes.");
    assert.equal(feed.pub_date, "2026-12-15T00:00:00Z");
    assert.deepEqual(Object.keys(feed.platforms), ["windows-x86_64", "windows-x86_64-msi"]);
    assert.equal(feed.platforms["windows-x86_64"].signature, "c2lnbmF0dXJl");
    assert.equal(
      feed.platforms["windows-x86_64"].url,
      "https://github.com/roanh47/Roan/releases/download/v0.2.0/Roan-0.2.0-x64.msi",
    );
    assert.equal(skipped.length, 3);
    assert.match(skipped.join("\n"), /linux-x86_64-deb: no .*\.sig/);
    assert.match(skipped.join("\n"), /darwin-aarch64: no Roan-0\.2\.0-arm64\.app\.tar\.gz/);
  });

  it("an empty signature is skipped, never published", () => {
    const { feed, skipped } = buildLatestJson({
      version: "0.2.0",
      repo: "roanh47/Roan",
      dir: "release",
      exists: () => true,
      readFile: () => "  \n",
    });
    assert.deepEqual(feed.platforms, {});
    assert.equal(skipped.length, 5);
  });
});
