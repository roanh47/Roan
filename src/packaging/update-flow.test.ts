import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { checkGithubAndPrepareUpdate } from "./update-flow.js";
import { GITHUB_API_BASE } from "./github-releases.js";

/**
 * The GitHub update chain in one call: release answer -> version
 * decision -> platform plan -> verified download. `fetch` is injected
 * so no socket is opened.
 */

const BUNDLE_TEXT = "verified bundle bytes\n";
const BUNDLE_BYTES = Buffer.from(BUNDLE_TEXT, "utf8");
const BUNDLE_SHA256 = createHash("sha256").update(BUNDLE_BYTES).digest("hex");

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "roan-update-flow-test-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// The GitHub path: one call from "check" to "here is the installer".
// ---------------------------------------------------------------------------

const API_URL = `${GITHUB_API_BASE}/repos/roanh47/Roan/releases/latest`;
const DEB_NAME = "Roan-0.1.1-x86_64.deb";
const DEB_URL = `https://github.com/roanh47/Roan/releases/download/v0.1.1/${DEB_NAME}`;
const APK_NAME = "Roan-0.1.1.apk";
const APK_URL = `https://github.com/roanh47/Roan/releases/download/v0.1.1/${APK_NAME}`;

const RELEASE_BASE = "https://github.com/roanh47/Roan/releases/download/v0.1.1";

/** The release document, with the assets this flow is expected to pick. */
function githubRelease(): unknown {
  return {
    tag_name: "v0.1.1",
    body: "  Fixed the update card.  ",
    draft: false,
    prerelease: false,
    assets: [
      { name: "Roan-0.1.1-x64.exe", browser_download_url: `${RELEASE_BASE}/Roan-0.1.1-x64.exe`, size: 19, digest: null },
      { name: "Roan-0.1.1-arm64.dmg", browser_download_url: `${RELEASE_BASE}/Roan-0.1.1-arm64.dmg`, size: 19, digest: null },
      // A stray AppImage from an old release shape must not be picked.
      { name: "Roan-0.1.1-x86_64.AppImage", browser_download_url: `${RELEASE_BASE}/Roan-0.1.1-x86_64.AppImage`, size: 19, digest: null },
      { name: DEB_NAME, browser_download_url: DEB_URL, size: BUNDLE_BYTES.byteLength, digest: `sha256:${BUNDLE_SHA256}` },
      { name: APK_NAME, browser_download_url: APK_URL, size: BUNDLE_BYTES.byteLength, digest: null },
    ],
  };
}

/** Serves the release document and the two artefacts this suite downloads. */
function githubNet(
  document: unknown = githubRelease(),
  assetBody: Buffer = BUNDLE_BYTES,
): { fetchImpl: typeof fetch; seen: string[] } {
  const seen: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    seen.push(url);

    if (url === API_URL) {
      return new Response(JSON.stringify(document), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === DEB_URL || url === APK_URL) {
      return new Response(assetBody, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, seen };
}

describe("checkGithubAndPrepareUpdate", () => {
  it("checks, then downloads and verifies the .deb for a manual package install", async () => {
    const net = githubNet();

    await withTempDir(async (dir) => {
      const result = await checkGithubAndPrepareUpdate({
        currentVersion: "0.1.0",
        platform: "linux",
        arch: "x64",
        dir,
        fetchImpl: net.fetchImpl,
      });

      assert.equal(result.check.kind, "update");
      assert.equal(result.plan.action, "manual");
      assert.equal(result.plan.url, DEB_URL);
      assert.match(result.plan.notes.join("\n"), /apt install/);
      assert.doesNotMatch(result.plan.notes.join("\n"), /written over /);

      assert.ok(result.download !== null && result.download.ok);
      if (result.download === null || !result.download.ok) return;
      assert.equal(result.download.path, join(dir, DEB_NAME));
      assert.equal(result.download.sha256, BUNDLE_SHA256);
      assert.equal(await readFile(result.download.path, "utf8"), BUNDLE_TEXT);
      assert.deepEqual(net.seen, [API_URL, DEB_URL]);
    });
  });

  it("downloads the APK but plans a manual install, because Android cannot self-replace", async () => {
    const net = githubNet();

    await withTempDir(async (dir) => {
      const result = await checkGithubAndPrepareUpdate({
        currentVersion: "0.1.0",
        platform: "android",
        arch: "arm64",
        dir,
        fetchImpl: net.fetchImpl,
      });

      assert.equal(result.plan.action, "manual");
      assert.match(result.plan.notes.join("\n"), /system package installer/);
      assert.ok(result.download !== null && result.download.ok, "the APK is still fetched");
      if (result.download === null || !result.download.ok) return;
      assert.equal(result.download.path, join(dir, APK_NAME));
    });
  });

  it("fetches nothing when the running version is the latest", async () => {
    const net = githubNet();

    await withTempDir(async (dir) => {
      const result = await checkGithubAndPrepareUpdate({
        currentVersion: "0.1.1",
        platform: "linux",
        arch: "x64",
        dir,
        fetchImpl: net.fetchImpl,
      });

      assert.equal(result.check.kind, "current");
      assert.equal(result.plan.action, "none");
      assert.equal(result.download, null);
      assert.deepEqual(net.seen, [API_URL]);
      assert.deepEqual(await readdir(dir), []);
    });
  });

  it("resolves without throwing when GitHub cannot be reached", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error("connect ECONNREFUSED");
    };

    await withTempDir(async (dir) => {
      const result = await checkGithubAndPrepareUpdate({
        currentVersion: "0.1.0",
        platform: "linux",
        arch: "x64",
        dir,
        fetchImpl,
      });

      assert.equal(result.check.kind, "unreachable");
      assert.equal(result.plan.action, "none");
      assert.equal(result.download, null);
    });
  });

  it("decides without downloading when the caller asks for a check only", async () => {
    const net = githubNet();

    await withTempDir(async (dir) => {
      const result = await checkGithubAndPrepareUpdate({
        currentVersion: "0.1.0",
        platform: "linux",
        arch: "x64",
        dir,
        fetchImpl: net.fetchImpl,
        download: false,
      });

      assert.equal(result.plan.action, "manual");
      assert.equal(result.download, null);
      assert.deepEqual(net.seen, [API_URL]);
      assert.deepEqual(await readdir(dir), []);
    });
  });

  it("keeps the plan but adds the reason when the download fails its digest", async () => {
    const net = githubNet(githubRelease(), Buffer.from("tampered\n"));

    await withTempDir(async (dir) => {
      const result = await checkGithubAndPrepareUpdate({
        currentVersion: "0.1.0",
        platform: "linux",
        arch: "x64",
        dir,
        fetchImpl: net.fetchImpl,
      });

      assert.equal(result.plan.action, "manual");
      assert.match(result.plan.notes.join("\n"), /Download failed: .*sha256 mismatch/);
      assert.ok(result.download !== null && !result.download.ok);
      assert.deepEqual(await readdir(dir), [], "a tampered download leaves nothing behind");
    });
  });
});
