import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// The hardening scripts are plain .mjs; their pure parts are imported
// here so the gates are pinned without a network or a real registry
// (same pattern as tests/release-check.test.ts).
// @ts-expect-error no types for the script
import {
  checkDeps,
  licenseAllowed,
  licenseException,
  lockfileProblems,
  manifestProblems,
} from "../scripts/check-deps.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("check-deps: this tree", () => {
  it("passes on the real manifests and lockfiles", () => {
    const result = checkDeps(root);
    assert.deepEqual(result.problems, []);
    // Vite 8 (rolldown + lightningcss) dropped ~50 transitive
    // packages versus Vite 6; 192 locked across both trees today.
    assert.ok(result.summary.packages > 150);
  });
});

describe("check-deps: license allowlist", () => {
  it("accepts permissive licenses and expressions", () => {
    for (const ok of [
      "MIT",
      "Apache-2.0",
      "Apache-2.0 OR MIT",
      "MIT OR Apache-2.0",
      "(MIT OR Apache-2.0)",
      "MIT AND ISC",
      "BSD-3-Clause",
      "BlueOak-1.0.0",
    ]) {
      assert.equal(licenseAllowed(ok), true, ok);
    }
  });

  it("refuses copyleft, unknown and missing licenses", () => {
    for (const bad of [
      "GPL-3.0-only",
      "LGPL-2.1-or-later",
      "AGPL-3.0-only",
      "MPL-2.0",
      "EPL-2.0",
      "UNLICENSED",
      "SEE LICENSE IN LICENSE.txt",
      "MIT AND GPL-2.0-only",
      "SomeCustomLicense",
      "",
      undefined,
      null,
    ]) {
      assert.equal(licenseAllowed(bad), false, String(bad));
    }
  });

  it("the lightningcss MPL-2.0 exception is scoped to that package", () => {
    // Vite 8's dev-only CSS minifier; MPL-2.0 stays refused in general.
    assert.equal(licenseException("lightningcss", "MPL-2.0"), true);
    assert.equal(licenseException("lightningcss-linux-x64-gnu", "MPL-2.0"), true);
    assert.equal(licenseException("some-other-package", "MPL-2.0"), false);
    assert.equal(licenseException("lightningcss", "GPL-3.0-only"), false);
    assert.equal(licenseAllowed("MPL-2.0"), false);
  });

  it("an OR with one permissive side is a choice the project can make", () => {
    assert.equal(licenseAllowed("MIT OR GPL-2.0-only"), true);
  });
});

describe("check-deps: reviewed dependency sets", () => {
  it("ws is the only daemon runtime dependency", () => {
    const problems = manifestProblems("package.json", {
      dependencies: { ws: "^8.0.0", leftpad: "^1.0.0" },
      devDependencies: {
        "@tauri-apps/cli": "1",
        "@types/node": "1",
        "@types/ws": "1",
        esbuild: "1",
        postject: "1",
        tsx: "1",
        typescript: "1",
      },
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /leftpad/);
  });

  it("an install script in a manifest needs review", () => {
    const problems = manifestProblems("web/package.json", {
      dependencies: {
        "@tauri-apps/api": "1",
        "@tauri-apps/plugin-process": "1",
        "@tauri-apps/plugin-updater": "1",
        react: "1",
        "react-dom": "1",
      },
      devDependencies: {
        "@types/node": "1",
        "@types/react": "1",
        "@types/react-dom": "1",
        "@vitejs/plugin-react": "1",
        jsdom: "1",
        typescript: "1",
        vite: "1",
        vitest: "1",
      },
      scripts: { postinstall: "node setup.js" },
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /install script/);
  });
});

describe("check-deps: lockfile integrity", () => {
  const pkg = { dependencies: { ws: "^8.0.0" }, devDependencies: {} };
  const goodEntry = {
    version: "8.0.0",
    resolved: "https://registry.npmjs.org/ws/-/ws-8.0.0.tgz",
    integrity: "sha512-abc",
    license: "MIT",
  };

  it("accepts a whole lockfile", () => {
    const lock = {
      lockfileVersion: 3,
      packages: { "": { dependencies: { ws: "^8.0.0" } }, "node_modules/ws": goodEntry },
    };
    assert.deepEqual(lockfileProblems("package-lock.json", pkg, lock), []);
  });

  it("names a stale lockfile, a foreign registry, a missing hash and copyleft", () => {
    const lock = {
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { ws: "^7.0.0" } },
        "node_modules/ws": { ...goodEntry, resolved: "https://evil.example/ws.tgz" },
        "node_modules/nohash": { version: "1.0.0", resolved: goodEntry.resolved, license: "MIT" },
        "node_modules/copyleft": { ...goodEntry, license: "GPL-3.0-only" },
        "node_modules/scripty": { ...goodEntry, hasInstallScript: true },
      },
    };
    const problems = lockfileProblems("package-lock.json", pkg, lock).join("\n");
    assert.match(problems, /range is \^8\.0\.0 .* but \^7\.0\.0/);
    assert.match(problems, /resolves outside registry\.npmjs\.org/);
    assert.match(problems, /nohash.*no integrity hash/);
    assert.match(problems, /copyleft.*not on the permissive allowlist/);
    assert.match(problems, /scripty.*install script/);
  });
});
