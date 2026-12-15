import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import { withTempDir } from "../testing/temp-dir.js";
import {
  assertWebhookConfigUrl,
  loadWebhookSettings,
  removeWebhookSecret,
  saveWebhookSecret,
  saveWebhookUrl,
  webhookStatus,
} from "./webhook-config.js";

describe("webhook config", () => {
  it("url validation: https only, no credentials, empty clears, errors never echo", () => {
    assert.equal(assertWebhookConfigUrl("  "), "");
    assert.equal(
      assertWebhookConfigUrl(" https://hooks.example/x "),
      "https://hooks.example/x",
    );
    assert.throws(() => assertWebhookConfigUrl("http://hooks.example/x"), /must start with https/);
    assert.throws(() => assertWebhookConfigUrl("not a url"), /not a valid URL/);
    assert.throws(
      () => assertWebhookConfigUrl("https://user:pw@hooks.example/x"),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /must not contain a user name or password/);
        assert.ok(!error.message.includes("pw@"));
        return true;
      },
    );
  });

  it("status reports url and secret-set only; settings load for the tool", async () => {
    await withTempDir(async (home) => {
      assert.deepEqual(await webhookStatus(home), { url: "", secretSet: false, problem: null });
      assert.equal(await loadWebhookSettings(home), null);
      await saveWebhookUrl(home, "https://hooks.example/x");
      await saveWebhookSecret(home, "  shh  ");
      const status = await webhookStatus(home);
      assert.deepEqual(status, {
        url: "https://hooks.example/x",
        secretSet: true,
        problem: null,
      });
      assert.ok(!JSON.stringify(status).includes("shh"));
      assert.deepEqual(await loadWebhookSettings(home), {
        url: "https://hooks.example/x",
        secret: "shh",
      });
    });
  });

  it("clearing the url keeps the secret; removing the secret keeps the url", async () => {
    await withTempDir(async (home) => {
      await saveWebhookUrl(home, "https://hooks.example/x");
      await saveWebhookSecret(home, "shh");
      await saveWebhookUrl(home, "");
      assert.deepEqual(await loadWebhookSettings(home), { secret: "shh" });
      await saveWebhookUrl(home, "https://hooks.example/y");
      await removeWebhookSecret(home);
      assert.deepEqual(await loadWebhookSettings(home), { url: "https://hooks.example/y" });
      assert.equal((await webhookStatus(home)).secretSet, false);
    });
  });

  it("an empty secret is refused", async () => {
    await withTempDir(async (home) => {
      await assert.rejects(saveWebhookSecret(home, "  "), /the secret is empty/);
      assert.equal((await webhookStatus(home)).secretSet, false);
    });
  });

  it("a malformed file is a problem; saves refuse, remove is the way out", async () => {
    await withTempDir(async (home) => {
      const raw = "[1,2]";
      await writeFile(join(home, "webhooks.json"), raw, "utf8");
      assert.equal((await webhookStatus(home)).problem, "webhooks.json is not a JSON object");
      await assert.rejects(saveWebhookUrl(home, "https://hooks.example/x"), /not a JSON object/);
      await assert.rejects(saveWebhookSecret(home, "shh"), /not a JSON object/);
      assert.equal(await readFile(join(home, "webhooks.json"), "utf8"), raw);
      await removeWebhookSecret(home);
      assert.deepEqual(JSON.parse(await readFile(join(home, "webhooks.json"), "utf8")), {
        outbound: { secret: null },
      });
    });
  });

  it("a non-object outbound section reads as unset and is replaced on save", async () => {
    await withTempDir(async (home) => {
      await writeFile(
        join(home, "webhooks.json"),
        JSON.stringify({ outbound: "junk", other: 1 }),
        "utf8",
      );
      assert.deepEqual(await webhookStatus(home), { url: "", secretSet: false, problem: null });
      await saveWebhookSecret(home, "shh");
      assert.deepEqual(JSON.parse(await readFile(join(home, "webhooks.json"), "utf8")), {
        outbound: { secret: "shh" },
        other: 1,
      });
    });
  });
});
