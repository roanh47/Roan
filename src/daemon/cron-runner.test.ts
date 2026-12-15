import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { EventStore } from "../chain/store.js";
import type { DaemonContext } from "./context.js";
import { createCronRunner } from "./cron-runner.js";
import { ensurePaths, resolvePaths, type RoanPaths } from "./paths.js";
import { NO_AUXILIARY } from "./auxiliary.js";

function contextFor(paths: RoanPaths, store: EventStore, nodeId: string): DaemonContext {
  return {
  paths,
  log: () => undefined,
  settings: {
    baseUrl: "http://127.0.0.1:1",
    model: "stub",
    apiKey: "",
    provider: "lmstudio",
    streamTerminator: "strict",
    effort: "normal",
    access: { fullDisk: false },
    fallbackModel: "",
        fallbackProvider: "",
    auxiliary: NO_AUXILIARY,
    deviceOnly: false,
    theme: "system",
    fontSize: "normal",
    accent: "green",
    computerGrants: {},
    roleModels: {},
    notifications: true,
    permissionMode: "open",
    keybindings: {},
    setupGuideDismissed: false,
    backup: { enabled: true, schedule: "daily 03:30", keep: 7 },
    notificationPrefs: { turnDone: true, jobDone: true, question: true, approval: true, quietStart: "", quietEnd: "" },
    favoriteModels: [],
    recentModels: [],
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
    editing: { postEditCommand: "", readOnlyPaths: [] },
  },
  session: {
    identity: { nodeId, chainId: "chain-cron", token: "t", createdAt: new Date().toISOString() },
    store,
  },
  syncTargetHead: null,
  control: null,
  activeTurn: null,
  activeSteer: null,
};
}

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
    streamTerminator: "strict",
        effort: "normal",
        access: { fullDisk: false },
        fallbackModel: "",
        fallbackProvider: "",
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
        permissionMode: "open",
    keybindings: {},
    setupGuideDismissed: false,
    backup: { enabled: true, schedule: "daily 03:30", keep: 7 },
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
    editing: { postEditCommand: "", readOnlyPaths: [] },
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

test("a one-shot fires once, switches itself off in the file, and stays off", async () => {
  const home = await mkdtemp(join(tmpdir(), "roan-cron-once-"));
  const store = EventStore.open(":memory:");
  try {
    const paths = resolvePaths(home);
    await ensurePaths(paths);
    // A moment already past: the catch-up firing, then the self-disable.
    await writeFile(
      join(paths.home, "cron.json"),
      JSON.stringify({
        jobs: [
          { id: "flight", title: "Flight", prompt: "check in", schedule: "once 2020-01-01 07:30", enabled: true },
          { id: "later", title: "Later", prompt: "not yet", schedule: "in 2h", enabled: true },
        ],
      }),
      "utf8",
    );
    const ran: string[] = [];
    const runner = createCronRunner(contextFor(paths, store, "laptop"), {
      startSession: (title?: string) => `session-${title ?? "x"}`,
      runMessage: async (text: string) => {
        ran.push(text);
      },
    });
    await runner.tickCron();
    assert.deepEqual(ran, ["check in"], "the past one-shot catches up; the relative one waits");
    const stored = JSON.parse(await readFile(join(paths.home, "cron.json"), "utf8")) as {
      jobs: { id: string; schedule: string; enabled?: boolean }[];
    };
    const flight = stored.jobs.find((job) => job.id === "flight");
    const later = stored.jobs.find((job) => job.id === "later");
    assert.equal(flight?.enabled, false, "the one-shot disabled itself after firing");
    assert.match(later?.schedule ?? "", /^once \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, "in 2h was anchored");
    await runner.tickCron();
    assert.deepEqual(ran, ["check in"], "no second firing on the next tick");
  } finally {
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});
