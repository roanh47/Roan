import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// The release scripts are plain .mjs; their pure parts are imported here
// so the checks are pinned without a real release (same pattern as
// tests/latest-json.test.ts).
// @ts-expect-error no types for the script
import {
  cargoLockVersion,
  checkRelease,
  cliPackageProblems,
  collectVersions,
  tauriProblems,
  tomlTableVersion,
  versionProblems,
  workflowProblems,
} from "../scripts/check-release.mjs";
// @ts-expect-error no types for the script
import { categorize, formatChangelog } from "../scripts/changelog.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("check-release: version copies", () => {
  it("finds every copy in this tree and they agree", () => {
    const result = checkRelease(root);
    assert.equal(result.copies.length, 11);
    assert.deepEqual(result.problems, []);
    assert.match(result.version, /^\d+\.\d+\.\d+$/);
  });

  it("names the disagreeing copies instead of just failing", () => {
    const problems = versionProblems([
      { where: "package.json", version: "0.2.0" },
      { where: "src-tauri/tauri.conf.json", version: "0.1.9" },
      { where: "src/version.ts VERSION", version: undefined },
    ]);
    assert.equal(problems.length, 2);
    assert.match(problems.join("\n"), /src\/version\.ts VERSION: no version found/);
    assert.match(problems.join("\n"), /package\.json=0\.2\.0/);
    assert.match(problems.join("\n"), /tauri\.conf\.json=0\.1\.9/);
  });

  it("rejects a non-semver copy", () => {
    assert.match(
      versionProblems([{ where: "package.json", version: "0.2" }]).join("\n"),
      /not major\.minor\.patch/,
    );
  });

  it("reads the [package] version, not a dependency's", () => {
    const toml = '[dependencies]\nserde = { version = "1" }\n\n[package]\nname = "roan"\nversion = "0.2.0"\n';
    // [package] after [dependencies]: only its own version counts.
    assert.equal(tomlTableVersion(toml, "package"), "0.2.0");
    assert.equal(tomlTableVersion(toml, "missing"), undefined);
  });

  it("reads the roan package out of Cargo.lock", () => {
    const lock = '[[package]]\nname = "serde"\nversion = "1.0.0"\n\n[[package]]\nname = "roan"\nversion = "0.2.0"\n';
    assert.equal(cargoLockVersion(lock), "0.2.0");
    assert.equal(cargoLockVersion('[[package]]\nname = "serde"\nversion = "1.0.0"\n'), undefined);
  });

  it("collectVersions reads through the injected reader", () => {
    const files: Record<string, string> = {
      "package.json": '{"version":"0.2.0"}',
      "package-lock.json": '{"version":"0.2.0","packages":{"":{"version":"0.2.0"}}}',
      "web/package.json": '{"version":"0.2.0"}',
      "web/package-lock.json": '{"version":"0.2.0","packages":{"":{"version":"0.2.0"}}}',
      "src-tauri/tauri.conf.json": '{"version":"0.2.0"}',
      "src/version.ts": 'export const VERSION = "0.2.0";',
      "src-tauri/Cargo.toml": '[package]\nversion = "0.2.0"\n',
      "src-tauri/Cargo.lock": '[[package]]\nname = "roan"\nversion = "0.2.0"\n',
      ".github/workflows/release.yml": 'env:\n  APP_VERSION: "0.2.0"\n',
    };
    const copies = collectVersions((rel: string) => {
      const text = files[rel];
      if (text === undefined) throw new Error(`unexpected read ${rel}`);
      return text;
    });
    assert.deepEqual(versionProblems(copies), []);
  });
});

describe("check-release: Tauri config and workflows", () => {
  const conf = {
    productName: "Roan",
    identifier: "dev.roan",
    build: { frontendDist: "../web/dist", beforeBuildCommand: "npm --prefix web run build" },
    bundle: {
      active: true,
      createUpdaterArtifacts: true,
      targets: ["msi", "dmg", "app", "deb", "rpm", "pacman"],
      icon: ["icons/icon.png"],
    },
    plugins: {
      updater: {
        pubkey: "key",
        endpoints: ["https://example.invalid/releases/latest/download/latest.json"],
      },
    },
  };
  const desktop = { bundle: { externalBin: ["binaries/roan-daemon"] } };

  it("accepts the shipped config shape", () => {
    assert.deepEqual(tauriProblems(conf, desktop, () => true), []);
  });

  it("flags a devUrl, a missing icon and a missing sidecar", () => {
    const broken = structuredClone(conf);
    (broken.build as Record<string, unknown>).devUrl = "http://localhost:5173";
    const problems = tauriProblems(broken, { bundle: {} }, () => false).join("\n");
    assert.match(problems, /devUrl is set/);
    assert.match(problems, /icons\/icon\.png does not exist/);
    assert.match(problems, /externalBin must name binaries\/roan-daemon/);
  });

  it("flags a workflow calling a script that does not exist", () => {
    const problems = workflowProblems(
      {
        release:
          'tags:\n      - "v*"\nRoan-${APP_VERSION}-x64.msi Roan-${APP_VERSION}-arm64.dmg ' +
          "Roan-${APP_VERSION}-x86_64.deb Roan-${APP_VERSION}-x86_64.rpm " +
          "Roan-${APP_VERSION}-x86_64-pacman.tar.gz Roan-${APP_VERSION}-arm64.apk make-latest-json.mjs scripts/gone.mjs " +
          "--bundles msi --bundles deb,rpm,pacman @tauri-apps/cli@^2.13 " +
          "Require updater signing secrets Require Android signing secrets " +
          "TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD ANDROID_KEYSTORE_BASE64 " +
          "ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD",
        dry: "workflow_dispatch:\npermissions:\n  contents: read\n--bundles msi --bundles deb,rpm,pacman @tauri-apps/cli@^2.13 createUpdaterArtifacts false android build --apk --debug signing/android-cert-sha256.txt\n",
        ci: "npm run check:release check:deps scan:secrets fetch-depth: 0 npm audit npm ci perf:budget",
      },
      (script: string) => script !== "scripts/gone.mjs",
    );
    assert.deepEqual(problems, ["release.yml calls scripts/gone.mjs, which does not exist"]);
  });

  it("flags CI dropping a hardening gate", () => {
    const problems = workflowProblems(
      { release: "", dry: "workflow_dispatch:\npermissions:\n  contents: read\n", ci: "npm run check:release" },
      () => true,
    ).join("\n");
    assert.match(problems, /dependency and license gate/);
    assert.match(problems, /secret scan/);
    assert.match(problems, /full-history checkout/);
    assert.match(problems, /npm audit/);
    assert.match(problems, /performance budgets/);
  });

  it("flags a dry run that publishes", () => {
    const problems = workflowProblems(
      { release: "", dry: "workflow_dispatch:\nuses: softprops/action-gh-release@v2\n", ci: "" },
      () => true,
    ).join("\n");
    assert.match(problems, /release-dry\.yml publishes something/);
    assert.match(problems, /contents: read only/);
  });

  it("pins the CLI package shape", () => {
    assert.deepEqual(
      cliPackageProblems({
        bin: { roan: "build/cli/cli/roan.js" },
        files: ["build/cli"],
        scripts: { "build:cli": "tsc", prepare: "npm run build:cli" },
      }),
      [],
    );
    assert.match(
      cliPackageProblems({ bin: {}, files: [], scripts: {} }).join("\n"),
      /bin\.roan/,
    );
  });
});

describe("changelog generation", () => {
  it("categorizes by the documented verb heuristic", () => {
    assert.equal(categorize("Add Ollama presets"), "Added");
    assert.equal(categorize("Delete dead web panels"), "Removed");
    assert.equal(categorize("Docs: correct ops pages"), "Documentation");
    assert.equal(categorize("Walk turn shapes over the socket"), "Tests");
    assert.equal(categorize("Security: scrub logs"), "Fixed and hardened");
    assert.equal(categorize("Require a per-device credential"), "Fixed and hardened");
    assert.equal(categorize("Cron: weekdays and one-shot schedules"), "Changed");
  });

  it("copies subjects verbatim, grouped, with hashes", () => {
    const document = formatChangelog({
      title: "Unreleased",
      from: "v0.1.9",
      to: "HEAD",
      commits: [
        { hash: "aaa1111", date: "2026-12-15", subject: "Add a thing" },
        { hash: "bbb2222", date: "2026-12-15", subject: "Delete an old thing" },
      ],
    });
    assert.match(document, /## Unreleased/);
    assert.match(document, /2 non-merge commit\(s\) in `v0\.1\.9\.\.HEAD`/);
    assert.match(document, /### Added\n\n- Add a thing \(aaa1111\)/);
    assert.match(document, /### Removed\n\n- Delete an old thing \(bbb2222\)/);
    assert.doesNotMatch(document, /### Tests/);
  });
});
