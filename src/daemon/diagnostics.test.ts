import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { collectDiagnostics, formatDiagnostics } from "./diagnostics.js";

/** Diagnostics must be safe to paste into an issue: secrets never survive. */
test("diagnostics describe the device and redact a secret in a note", () => {
  const diagnostics = collectDiagnostics({
    appVersion: "9.9.9",
    chainId: "chain-1",
    headSeq: 12,
    providerId: "openrouter",
    model: "some-model",
    workspace: join(homedir(), "work"),
    peers: 1,
    notes: ["failed with api_key=sk-live-abcd1234 and a path /home/x"],
  });
  const text = formatDiagnostics(diagnostics);
  assert.match(text, /9\.9\.9/);
  assert.match(text, /chain-1/);
  assert.match(text, /some-model/);
  assert.match(text, /~/);
  assert.doesNotMatch(text, /sk-live-abcd1234/);
  assert.match(text, /redacted/i);
});
