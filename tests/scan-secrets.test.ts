import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// @ts-expect-error no types for the script
import { isAllowlisted, isPlaceholder, scanHistory, scanText, scanTracked } from "../scripts/scan-secrets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Fake values are built by concatenation so this file never contains
// a literal key-shaped string for the scanner to find in itself.
const fakeOpenAi = "sk-" + "a1B2".repeat(8);
const fakeAnthropic = "sk-ant-" + "c3D4".repeat(8);
const fakeGithub = "ghp_" + "e5F6".repeat(9);
const fakeJwt = ["eyJ" + "g7H8".repeat(4), "eyJ" + "i9J0".repeat(4), "k1L2".repeat(4)].join(".");

describe("scan-secrets: rules", () => {
  it("finds key shapes and never carries the value", () => {
    const text = [
      `const a = "${fakeOpenAi}";`,
      `const b = "${fakeAnthropic}";`,
      `const c = "${fakeGithub}";`,
      `const d = "${fakeJwt}";`,
      "-----BEGIN " + "PRIVATE KEY-----",
    ].join("\n");
    const findings = scanText(text, "src/example.ts");
    assert.deepEqual(
      findings.map((f: { kind: string }) => f.kind),
      ["openai-key", "anthropic-key", "github-token", "jwt", "private-key"],
    );
    const rendered = JSON.stringify(findings);
    for (const value of [fakeOpenAi, fakeAnthropic, fakeGithub, fakeJwt]) {
      assert.ok(!rendered.includes(value), "finding must not contain the value");
    }
  });

  it("finds assigned credentials in env and quoted form", () => {
    const env = scanText("SOME_API_KEY=" + "Zx9Qw8Er7Ty6Ui5Op4", ".env.example");
    assert.equal(env.length, 1);
    assert.equal(env[0].kind, "assigned-credential");
    const quoted = scanText('apiKey: "Zx9Qw8Er7Ty6Ui5Op4"', "src/example.ts");
    assert.equal(quoted.length, 1);
  });

  it("ignores placeholders, labels, references and names", () => {
    const text = [
      'apiKey: "your-api-key-here"',
      'token: "control-token"',
      'secret: "settings.token"',
      'apiKey: "SOME_API_KEY"',
      "apiKey: config.apiKey",
      'password: "test-password-123"',
      "SOME_TOKEN=${{ secrets.SOME_TOKEN }}",
      'token: "secrets/identity.json"',
    ].join("\n");
    assert.deepEqual(scanText(text, "src/example.ts"), []);
    assert.equal(isPlaceholder("bench-token"), true);
  });

  it("allowlist is exact: a different value in a fixture file still fails", () => {
    const findings = scanText(`const x = "${fakeOpenAi}";`, "src/protocol/redact.test.ts");
    assert.equal(findings.length, 1);
    assert.equal(findings[0].allowlisted, false);
    assert.equal(isAllowlisted("src/protocol/redact.test.ts", "openai-key", "d67ee745ad52"), true);
    assert.equal(isAllowlisted("src/daemon/main.ts", "openai-key", "d67ee745ad52"), false);
  });
});

describe("scan-secrets: this tree", () => {
  it("tracked tree is clean", () => {
    const result = scanTracked(root);
    assert.deepEqual(result.findings.filter((f: { allowlisted: boolean }) => !f.allowlisted), []);
    assert.ok(result.scanned > 500);
  });
});

describe("scan-secrets: history", () => {
  it("a secret committed and then removed still reports, without its value", async () => {
    const dir = mkdtempSync(join(tmpdir(), "roan-scan-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
      git("init", "-q");
      git("config", "user.email", "scan@example.invalid");
      git("config", "user.name", "Scan Test");
      writeFileSync(join(dir, "leak.txt"), `key = "${fakeOpenAi}"\n`);
      git("add", ".");
      git("commit", "-qm", "add file");
      writeFileSync(join(dir, "leak.txt"), "key removed\n");
      git("add", ".");
      git("commit", "-qm", "remove key");
      const history = await scanHistory(dir);
      const real = history.findings.filter((f: { allowlisted: boolean }) => !f.allowlisted);
      assert.equal(real.length, 1);
      assert.equal(real[0].path, "leak.txt");
      assert.equal(real[0].kind, "openai-key");
      assert.ok(!JSON.stringify(real).includes(fakeOpenAi));
      // And the tracked tree at HEAD is clean: history is the point.
      assert.deepEqual(scanTracked(dir).findings, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
