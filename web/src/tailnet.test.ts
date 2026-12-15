import { describe, expect, it } from "vitest";
import { tailnetChecklist, tailnetHeadline, type TailnetStatus } from "./tailnet.js";
import { guideOsForPlatform, NO_RELAY_NOTE, OS_GUIDES, SCHOOL_FALLBACKS } from "./tailnet-guide.js";
import { searchSettings } from "./settings.js";

function report(patch: Partial<TailnetStatus>): TailnetStatus {
  return {
    state: "unknown",
    platform: "linux",
    checkedAt: "2026-12-15T20:00:00.000Z",
    installed: null,
    loggedIn: null,
    running: false,
    self: null,
    tailnetName: null,
    magicDns: { enabled: null, suffix: null },
    peers: [],
    peersKnown: false,
    peersOnline: 0,
    peersTotal: 0,
    interfaceIpv4: null,
    authUrl: null,
    health: [],
    detail: "detail",
    roanPeersReachable: null,
    ...patch,
  };
}

const PHONE = {
  name: "phone",
  dnsName: "phone.tail1234.ts.net",
  os: "android",
  ips: ["100.101.102.104"],
  ipv4: "100.101.102.104",
  online: true,
  active: true,
  relay: "ams",
  direct: false,
  lastSeen: null,
};

describe("tailnet checklist", () => {
  it("walks installed, signed in, peer visible for a connected device", () => {
    const steps = tailnetChecklist(
      report({
        state: "connected",
        installed: true,
        loggedIn: true,
        running: true,
        tailnetName: "example.com",
        peers: [PHONE],
        peersKnown: true,
        peersOnline: 1,
        peersTotal: 1,
        roanPeersReachable: 1,
      }),
    );
    expect(steps.map((step) => step.status)).toEqual(["done", "done", "done"]);
    expect(steps[2]?.detail).toContain("phone");
    expect(steps[2]?.detail).toContain("Roan answered");
  });

  it("a fresh laptop has all three steps to do, in order", () => {
    const steps = tailnetChecklist(report({ state: "not-installed", installed: false }));
    expect(steps.map((step) => step.id)).toEqual(["installed", "signed-in", "peer-visible"]);
    expect(steps.map((step) => step.status)).toEqual(["todo", "todo", "todo"]);
  });

  it("needs-login ticks only installed; machine-auth blocks sign-in", () => {
    const login = tailnetChecklist(report({ state: "needs-login", installed: true, loggedIn: false }));
    expect(login.map((step) => step.status)).toEqual(["done", "todo", "todo"]);
    const auth = tailnetChecklist(report({ state: "needs-machine-auth", installed: true, loggedIn: true }));
    expect(auth[1]?.status).toBe("blocked");
  });

  it("connected with nobody online leaves only the peer step", () => {
    const steps = tailnetChecklist(
      report({ state: "connected-no-peers", installed: true, loggedIn: true, peersKnown: true, peersTotal: 1 }),
    );
    expect(steps.map((step) => step.status)).toEqual(["done", "done", "todo"]);
    expect(steps[2]?.detail).toContain("offline right now");
  });

  it("Android interface-only is honest about what Roan cannot see", () => {
    const steps = tailnetChecklist(
      report({ state: "interface-only", platform: "android", installed: true, loggedIn: true, running: true }),
    );
    expect(steps.map((step) => step.status)).toEqual(["done", "done", "unknown"]);
    const unseen = tailnetChecklist(report({ state: "not-installed", platform: "android", installed: null }));
    expect(unseen[0]?.status).toBe("unknown");
  });
});

describe("tailnet headline", () => {
  it("names every daemon state without blaming the owner", () => {
    const states = [
      "connected",
      "connected-no-peers",
      "needs-login",
      "needs-machine-auth",
      "stopped",
      "starting",
      "not-installed",
      "daemon-unreachable",
      "permission-denied",
      "malformed",
      "timeout",
      "interface-only",
      "unknown",
    ] as const;
    for (const state of states) {
      const headline = tailnetHeadline(report({ state, installed: state !== "not-installed" }));
      expect(headline.title.length).toBeGreaterThan(0);
      expect(headline.detail.length).toBeGreaterThan(0);
    }
    expect(tailnetHeadline(report({ state: "connected", peersOnline: 1 })).tone).toBe("good");
    expect(tailnetHeadline(report({ state: "not-installed", installed: false })).detail).toContain("no server");
  });
});

describe("setup guide copy", () => {
  it("covers the four systems, same account everywhere, official downloads", () => {
    expect(OS_GUIDES.map((guide) => guide.os)).toEqual(["windows", "macos", "linux", "android"]);
    for (const guide of OS_GUIDES) {
      expect(guide.downloadUrl.startsWith("https://tailscale.com/")).toBe(true);
      expect(guide.steps.join(" ")).toContain("same account");
      expect(guide.steps.length).toBeGreaterThanOrEqual(3);
    }
    expect(guideOsForPlatform("win32")).toBe("windows");
    expect(guideOsForPlatform("darwin")).toBe("macos");
    expect(guideOsForPlatform("android")).toBe("android");
    expect(guideOsForPlatform("linux")).toBe("linux");
    expect(guideOsForPlatform(undefined)).toBe("linux");
  });

  it("fallbacks are honest: no hosted relay, waiting is designed", () => {
    expect(NO_RELAY_NOTE).toContain("no relay");
    expect(NO_RELAY_NOTE).toContain("no hosted fallback");
    const titles = SCHOOL_FALLBACKS.map((option) => option.title).join(" | ");
    expect(titles).toContain("hotspot");
    expect(titles).toContain("Wait and sync later");
    const all = SCHOOL_FALLBACKS.map((option) => `${option.title} ${option.detail}`).join(" ");
    expect(all).toContain("Same Wi-Fi");
    expect(all).toContain("equal member");
    expect(all).not.toContain("Roan's relay");
    expect(all).not.toContain("our server");
  });

  it("settings search finds the screen by tailscale and by school", () => {
    expect(searchSettings("tailscale").rows.map(([page]) => page)).toContain("tailnet");
    expect(searchSettings("school wifi").deep.map((item) => item.page)).toContain("tailnet");
  });
});
