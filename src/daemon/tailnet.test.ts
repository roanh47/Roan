import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectTailnet,
  isTailnetIpv4,
  parseTailscaleStatus,
  tailscaleCommands,
  withRoanReachability,
  type TailnetRunner,
} from "./tailnet.js";

/** A realistic `tailscale status --json`, trimmed to the fields Roan reads. */
const RUNNING = {
  Version: "1.80.0",
  BackendState: "Running",
  HaveNodeKey: true,
  AuthURL: "",
  TailscaleIPs: ["100.101.102.103", "fd7a:115c:a1e0::1"],
  MagicDNSSuffix: "tail1234.ts.net",
  CurrentTailnet: { Name: "example.com", MagicDNSSuffix: "tail1234.ts.net", MagicDNSEnabled: true },
  Self: {
    HostName: "laptop",
    DNSName: "laptop.tail1234.ts.net.",
    OS: "windows",
    TailscaleIPs: ["100.101.102.103", "fd7a:115c:a1e0::1"],
    Online: true,
  },
  Peer: {
    phonekey: {
      HostName: "phone",
      DNSName: "phone.tail1234.ts.net.",
      OS: "android",
      TailscaleIPs: ["100.101.102.104"],
      Online: true,
      Active: true,
      Relay: "ams",
      CurAddr: "",
      LastSeen: "2026-12-15T20:00:00Z",
    },
    deskkey: {
      HostName: "desk",
      DNSName: "desk.tail1234.ts.net.",
      OS: "linux",
      TailscaleIPs: ["100.101.102.105"],
      Online: false,
      Active: false,
      Relay: "",
      CurAddr: "192.168.1.20:41641",
    },
  },
  Health: [],
};

function runnerAnswering(stdout: string): TailnetRunner {
  return () => Promise.resolve({ stdout });
}

function runnerFailing(failure: Record<string, unknown>): TailnetRunner {
  return () => Promise.reject(Object.assign(new Error("exec failed"), failure));
}

const NO_INTERFACES = { eth0: [{ address: "192.168.1.10", family: "IPv4", internal: false }] };
const TAILNET_INTERFACE = {
  tun0: [{ address: "100.101.102.103", family: "IPv4", internal: false }],
};

test("parses a running tailnet: self, peers, MagicDNS, tailnet name", () => {
  const report = parseTailscaleStatus(JSON.stringify(RUNNING), { platform: "win32" });
  assert.equal(report.state, "connected");
  assert.equal(report.installed, true);
  assert.equal(report.loggedIn, true);
  assert.equal(report.running, true);
  assert.equal(report.self?.name, "laptop");
  assert.equal(report.self?.dnsName, "laptop.tail1234.ts.net");
  assert.equal(report.self?.ipv4, "100.101.102.103");
  assert.equal(report.tailnetName, "example.com");
  assert.deepEqual(report.magicDns, { enabled: true, suffix: "tail1234.ts.net" });
  assert.equal(report.peersTotal, 2);
  assert.equal(report.peersOnline, 1);
  // Online peers sort first; relay vs direct is kept apart.
  assert.equal(report.peers[0]?.name, "phone");
  assert.equal(report.peers[0]?.relay, "ams");
  assert.equal(report.peers[0]?.direct, false);
  assert.equal(report.peers[1]?.online, false);
});

test("running with nobody online is its own state, not a failure", () => {
  const status = { ...RUNNING, Peer: {} };
  const report = parseTailscaleStatus(JSON.stringify(status));
  assert.equal(report.state, "connected-no-peers");
  assert.equal(report.peersKnown, true);
  assert.equal(report.peersOnline, 0);
});

test("needs-login keeps only a Tailscale sign-in link", () => {
  const good = parseTailscaleStatus(
    JSON.stringify({ BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/abc" }),
  );
  assert.equal(good.state, "needs-login");
  assert.equal(good.loggedIn, false);
  assert.equal(good.authUrl, "https://login.tailscale.com/a/abc");
  const hostile = parseTailscaleStatus(
    JSON.stringify({ BackendState: "NeedsLogin", AuthURL: "https://evil.example/phish" }),
  );
  assert.equal(hostile.authUrl, null);
});

test("stopped, starting and machine-auth are named, with login kept apart", () => {
  const stopped = parseTailscaleStatus(
    JSON.stringify({ BackendState: "Stopped", HaveNodeKey: true, Self: RUNNING.Self }),
  );
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.loggedIn, true);
  assert.equal(stopped.running, false);
  assert.equal(parseTailscaleStatus(JSON.stringify({ BackendState: "Starting" })).state, "starting");
  const auth = parseTailscaleStatus(JSON.stringify({ BackendState: "NeedsMachineAuth" }));
  assert.equal(auth.state, "needs-machine-auth");
  assert.equal(auth.loggedIn, true);
});

test("a status without BackendState is read from its shape; junk throws", () => {
  const legacy = parseTailscaleStatus(JSON.stringify({ Self: RUNNING.Self, Peer: RUNNING.Peer }));
  assert.equal(legacy.state, "connected");
  assert.throws(() => parseTailscaleStatus("not json"), /not JSON/);
  assert.throws(() => parseTailscaleStatus("[1,2]"), /not an object/);
  assert.throws(() => parseTailscaleStatus('"hello"'), /not an object/);
});

test("hostile field shapes narrow instead of crashing", () => {
  const report = parseTailscaleStatus(
    JSON.stringify({
      BackendState: "Running",
      Self: { HostName: 42, TailscaleIPs: ["100.64.0.9", 7, null] },
      Peer: { a: "nope", b: { HostName: "x".repeat(500), Online: "yes", TailscaleIPs: "100.64.0.2" } },
      CurrentTailnet: { Name: ["x"], MagicDNSEnabled: "yes" },
      Health: ["warn one", 3, "warn two"],
    }),
  );
  assert.equal(report.self?.name, null);
  assert.equal(report.self?.ipv4, "100.64.0.9");
  assert.equal(report.peersTotal, 1);
  assert.equal(report.peers[0]?.online, false);
  assert.equal(report.peers[0]?.name?.length, 200);
  assert.equal(report.magicDns.enabled, null);
  assert.deepEqual(report.health, ["warn one", "warn two"]);
});

test("tailnet-range addresses are recognised, LAN addresses are not", () => {
  assert.equal(isTailnetIpv4("100.64.0.1"), true);
  assert.equal(isTailnetIpv4("100.127.255.254"), true);
  assert.equal(isTailnetIpv4("100.128.0.1"), false);
  assert.equal(isTailnetIpv4("100.63.0.1"), false);
  assert.equal(isTailnetIpv4("192.168.1.1"), false);
});

test("candidates cover PATH, the app bundles and the container; Android has none", () => {
  assert.deepEqual(tailscaleCommands({ ROAN_TAILSCALE_BIN: "/opt/ts" }, "linux").map((c) => c.bin), ["/opt/ts"]);
  assert.ok(tailscaleCommands({}, "win32").some((c) => c.bin.includes("Program Files")));
  assert.ok(tailscaleCommands({}, "darwin").some((c) => c.bin.includes("Tailscale.app")));
  assert.ok(tailscaleCommands({}, "linux").some((c) => c.source === "docker"));
  assert.deepEqual(tailscaleCommands({}, "android"), []);
});

test("no CLI anywhere is not-installed, never an error", async () => {
  const report = await detectTailnet({
    runner: runnerFailing({ code: "ENOENT" }),
    env: {},
    platform: "linux",
    interfaces: NO_INTERFACES,
  });
  assert.equal(report.state, "not-installed");
  assert.equal(report.installed, false);
  assert.equal(report.loggedIn, null);
});

test("permission denied, daemon down, timeout and malformed are named states", async () => {
  const base = { env: { ROAN_TAILSCALE_BIN: "tailscale" }, platform: "linux", interfaces: NO_INTERFACES };
  const denied = await detectTailnet({ ...base, runner: runnerFailing({ code: "EACCES" }) });
  assert.equal(denied.state, "permission-denied");
  assert.equal(denied.installed, true);
  const deniedText = await detectTailnet({
    ...base,
    runner: runnerFailing({ code: 1, stderr: "Access denied: check prefs failed" }),
  });
  assert.equal(deniedText.state, "permission-denied");
  const down = await detectTailnet({
    ...base,
    runner: runnerFailing({ code: 1, stderr: "failed to connect to local tailscaled; is tailscaled running?" }),
  });
  assert.equal(down.state, "daemon-unreachable");
  const slow = await detectTailnet({ ...base, runner: runnerFailing({ killed: true, signal: "SIGTERM" }) });
  assert.equal(slow.state, "timeout");
  const junk = await detectTailnet({ ...base, runner: runnerAnswering("<html>nope</html>") });
  assert.equal(junk.state, "malformed");
  assert.equal(junk.installed, true);
});

test("a later candidate wins: PATH missing, app bundle answering", async () => {
  const runner: TailnetRunner = (bin) =>
    bin === "tailscale"
      ? Promise.reject(Object.assign(new Error("nope"), { code: "ENOENT" }))
      : Promise.resolve({ stdout: JSON.stringify(RUNNING) });
  const report = await detectTailnet({ runner, env: {}, platform: "darwin", interfaces: NO_INTERFACES });
  assert.equal(report.state, "connected");
});

test("a tailnet interface address without a CLI answer is interface-only", async () => {
  const report = await detectTailnet({
    runner: runnerFailing({ code: "ENOENT" }),
    env: {},
    platform: "android",
    interfaces: TAILNET_INTERFACE,
  });
  assert.equal(report.state, "interface-only");
  assert.equal(report.installed, true);
  assert.equal(report.loggedIn, true);
  assert.equal(report.self?.ipv4, "100.101.102.103");
  assert.equal(report.peersKnown, false);
});

test("Android with no tailnet address says installed is unknown, not absent", async () => {
  const report = await detectTailnet({ env: {}, platform: "android", interfaces: NO_INTERFACES });
  assert.equal(report.state, "not-installed");
  assert.equal(report.installed, null);
  assert.match(report.detail, /Android has no Tailscale command/);
});

test("permission denied is not papered over by an interface address", async () => {
  const report = await detectTailnet({
    runner: runnerFailing({ code: "EPERM" }),
    env: { ROAN_TAILSCALE_BIN: "tailscale" },
    platform: "linux",
    interfaces: TAILNET_INTERFACE,
  });
  assert.equal(report.state, "permission-denied");
  assert.equal(report.interfaceIpv4, "100.101.102.103");
});

test("reachability counts online peers that answer as Roan, null when nobody to ask", async () => {
  const report = parseTailscaleStatus(JSON.stringify(RUNNING));
  const status = await withRoanReachability(report, 6769, (host) => Promise.resolve(host.endsWith(".104")));
  assert.equal(status.roanPeersReachable, 1);
  const alone = parseTailscaleStatus(JSON.stringify({ ...RUNNING, Peer: {} }));
  assert.equal((await withRoanReachability(alone, 6769, () => Promise.resolve(true))).roanPeersReachable, null);
  const refused = await withRoanReachability(report, 6769, () => Promise.reject(new Error("refused")));
  assert.equal(refused.roanPeersReachable, 0);
});
