import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  inboundWebhookStatus,
  loadInboundSecret,
  removeInboundSecret,
  setInboundSecret,
  webhooksFile,
} from "./config.js";

describe("webhooks.json inbound secret", () => {
  it("is off until set, keeps the outbound section, and never echoes in status", async () => {
    const home = mkdtempSync(join(tmpdir(), "roan-webhooks-"));
    try {
      assert.equal(await loadInboundSecret(home), null);
      assert.deepEqual(await inboundWebhookStatus(home), { configured: false });

      writeFileSync(
        webhooksFile(home),
        JSON.stringify({ outbound: { url: "https://example.invalid/hook", secret: "out-secret" } }),
      );
      await setInboundSecret(home, "inbound-secret-value");
      assert.equal(await loadInboundSecret(home), "inbound-secret-value");
      const status = await inboundWebhookStatus(home);
      assert.deepEqual(status, { configured: true });
      assert.ok(!JSON.stringify(status).includes("inbound-secret-value"));
      const onDisk = JSON.parse(readFileSync(webhooksFile(home), "utf8")) as Record<string, unknown>;
      assert.deepEqual(onDisk["outbound"], { url: "https://example.invalid/hook", secret: "out-secret" });

      await removeInboundSecret(home);
      assert.equal(await loadInboundSecret(home), null);
      const after = JSON.parse(readFileSync(webhooksFile(home), "utf8")) as Record<string, unknown>;
      assert.deepEqual(after["outbound"], { url: "https://example.invalid/hook", secret: "out-secret" });
      assert.equal(after["inbound"], undefined);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses a short secret", async () => {
    const home = mkdtempSync(join(tmpdir(), "roan-webhooks-"));
    try {
      await assert.rejects(setInboundSecret(home, "short"), /at least 8 characters/);
      assert.equal(await loadInboundSecret(home), null);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
