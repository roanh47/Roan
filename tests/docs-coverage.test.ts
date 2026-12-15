import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * The frame references must match the code: every control request kind,
 * dedicated control frame, peer frame, chain event type and SDK export
 * is documented, no documented kind is handler-less, stated counts are
 * the code's counts, and every relative markdown link resolves.
 * `scripts/check-docs.mjs` does the extraction; this walks it.
 */

function repoRoot(): string {
  const start = dirname(fileURLToPath(import.meta.url));
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "scripts", "check-docs.mjs"))) return dir;
    if (dirname(dir) === dir) throw new Error(`could not find scripts/check-docs.mjs above ${start}`);
  }
}

const ROOT = repoRoot();

function runCheck(root: string): { status: number; output: string } {
  try {
    const output = execFileSync("node", [join(ROOT, "scripts", "check-docs.mjs"), "--root", root], {
      encoding: "utf8",
    });
    return { status: 0, output };
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string };
    return { status: failed.status ?? 1, output: `${failed.stdout ?? ""}${failed.stderr ?? ""}` };
  }
}

test("every frame, kind, event type and SDK export is documented, links resolve", () => {
  const { status, output } = runCheck(ROOT);
  assert.equal(status, 0, output);
  assert.match(output, /control request kinds: (\d+)\/\1 documented/);
  assert.match(output, /chain event types: (\d+)\/\1 documented/);
  assert.match(output, /documentation coverage: ok/);
});

test("the check goes red on an undocumented kind and a broken link", () => {
  const fixture = mkdtempSync(join(tmpdir(), "roan-docs-check-"));
  const write = (rel: string, text: string) => {
    mkdirSync(dirname(join(fixture, rel)), { recursive: true });
    writeFileSync(join(fixture, rel), text);
  };
  write("src/daemon/requests.ts", 'const onRequest = () => { if (kind === "secret_kind") return; };\nconst onCheckpoint = () => {};\n');
  write("src/daemon/connector-frames.ts", "");
  write("src/daemon/memory-frames.ts", 'export const MEMORY_FRAME_KINDS = new Set([]);\n');
  write("src/daemon/skill-frames.ts", 'export const SKILL_FRAME_KINDS = new Set([]);\n');
  write("src/daemon/control.ts", 'export type ControlPush = { t: "stream" };\nconst GREET_PAGE = 200;\nconst handleMessage = () => { if (type === "state") return; };\n');
  write("src/daemon/control-protocol.ts", 'export interface StateResponse { readonly t: "state" }\nexport interface ChainResponse { readonly t: "chain" }\nexport interface ControlError { readonly t: "control_error" }\n');
  write("src/daemon/notify.ts", 'export type NotifyFrame = { t: "notify" };\n');
  write("src/protocol/validate.ts", "const EVENT_TYPES = {\n  message: true,\n};\nconst FRAME_TYPES = {\n  hello: true,\n};\n");
  write("sdk/client.ts", "export function connect() {}\n");
  write("sdk/README.md", "# sdk\n");
  write("docs/api.md", "# API\n\n(1 request kinds) state stream chain control_error notify connect\n\n[missing](nope.md)\n");
  write("docs/protocol.md", "# Protocol\n\nOne of the 1 event types: `message`, `hello`.\n");
  const { status, output } = runCheck(fixture);
  assert.equal(status, 1, output);
  assert.match(output, /secret_kind exists in code but is not documented/);
  assert.match(output, /links nope\.md, which does not exist/);
});
