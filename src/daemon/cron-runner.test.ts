import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { EventStore } from "../chain/store.js";
import type { DaemonContext } from "./context.js";
import { createCronRunner } from "./cron-runner.js";
import { ensurePaths, resolvePaths } from "./paths.js";
import { NO_AUXILIARY } from "./auxiliary.js";

/**
 * A scheduled job fires once per moment across the whole chain, not once
 * per awake device: the firing is claimed in the chain before the turn
 * runs, and every runner folds those claims.
 */
test("two runners on one chain fire a due job once between them", async () => {
  const home = await mkdtemp(join(tmpdir(), "roan-cron-"));
  const store = EventStore.open(":memory:");
  try {
    const paths = resolvePaths(home);
    await ensurePaths(paths);
    await writeFile(
      join(paths.home, "cron.json"),
      JSON.stringify({
        jobs: [
          { id: "morning", title: "Morning", prompt: "summarise", schedule: "every 30m", enabled: true },
        ],
      }),
      "utf8",
    );
    const contextFor = (nodeId: string): DaemonContext => ({
      paths,
      log: () => undefined,
      settings: {
        baseUrl: "http://127.0.0.1:1",
        model: "stub",
        apiKey: "",
        provider: "lmstudio",
        effort: "normal",
        access: { fullDisk: false },
        fallbackModel: "",
        auxiliary: NO_AUXILIARY,
        deviceOnly: false,
        theme: "system",
        fontSize: "normal",
        accent: "green",
        computerGrants: {},
        roleModels: {},
        favoriteModels: [],
        recentModels: [],
        notifications: true,
        notificationPrefs: {
          turnDone: true,
          jobDone: true,
          question: true,
          approval: true,
          quietStart: null,
          quietEnd: null,
        },
        autostart: false,
        voice: {
          readAloud: true,
          dictation: true,
          ttsBaseUrl: "",
          ttsModel: "",
          ttsVoice: "",
          ttsApiKey: "",
          sttBaseUrl: "",
          sttModel: "",
          sttApiKey: "",
        },
        toolRateLimit: { limit: 300, windowSeconds: 60, burst: 60 },
      },
      session: {
        identity: { nodeId, chainId: "chain-cron", token: "t", createdAt: new Date().toISOString() },
        store,
      },
      syncTargetHead: null,
      control: null,
      activeTurn: null,
      activeSteer: null,
    });
    const ran: string[] = [];
    const deps = {
      startSession: (title?: string) => `session-${title ?? "x"}`,
      runMessage: async (text: string) => {
        ran.push(text);
      },
    };
    const laptop = createCronRunner(contextFor("laptop"), deps);
    const phone = createCronRunner(contextFor("phone"), deps);
    await laptop.tickCron();
    await phone.tickCron();
    await laptop.tickCron();
    assert.deepEqual(ran, ["summarise"], "one firing across both devices");
    const claims = store
      .read("chain-cron", 1, 100)
      .filter((event) => event.type === "cron_job");
    assert.equal(claims.length, 1);
    assert.equal(claims[0]?.node, "laptop");
  } finally {
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});
