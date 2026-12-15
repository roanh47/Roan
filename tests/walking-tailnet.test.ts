/**
 * The Tailscale setup screen's frame, walked: the daemon answers
 * `tailnet_status` with a named state for a connected tailnet, for a
 * CLI that answers nonsense, and for no CLI at all — never with an
 * error the screen would have to guess at. The Tailscale CLI is a fake
 * script (`ROAN_TAILSCALE_BIN`); no real Tailscale, no real key.
 */
import assert from "node:assert/strict";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { startWalkingDaemon } from "./walking-harness.js";

interface TailnetReply {
  ok?: boolean;
  error?: string;
  tailnet?: {
    state?: string;
    installed?: boolean | null;
    loggedIn?: boolean | null;
    self?: { name?: string | null; ipv4?: string | null } | null;
    peersOnline?: number;
    peersTotal?: number;
    magicDns?: { enabled?: boolean | null; suffix?: string | null };
    roanPeersReachable?: number | null;
    detail?: string;
  };
}

/** A fake `tailscale` that prints exactly what the test hands it. */
async function fakeTailscale(stdout: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "roan-walking-ts-"));
  const file = join(dir, "tailscale");
  await writeFile(file, `#!/bin/sh\ncat <<'ROAN_EOF'\n${stdout}\nROAN_EOF\n`);
  await chmod(file, 0o755);
  return file;
}

const CONNECTED = JSON.stringify({
  BackendState: "Running",
  HaveNodeKey: true,
  CurrentTailnet: { Name: "example.com", MagicDNSSuffix: "tail1234.ts.net", MagicDNSEnabled: true },
  Self: { HostName: "laptop", DNSName: "laptop.tail1234.ts.net.", TailscaleIPs: ["100.101.102.103"] },
  Peer: {
    phone: {
      HostName: "phone",
      DNSName: "phone.tail1234.ts.net.",
      OS: "android",
      TailscaleIPs: ["100.101.102.104"],
      Online: true,
      Relay: "ams",
    },
  },
});

test("tailnet_status names connected, malformed and not-installed over the socket", async () => {
  const daemon = await startWalkingDaemon([]);
  const previous = process.env["ROAN_TAILSCALE_BIN"];
  try {
    process.env["ROAN_TAILSCALE_BIN"] = await fakeTailscale(CONNECTED);
    const connected = await daemon.request<TailnetReply>("tailnet_status");
    assert.equal(connected.ok, true);
    assert.equal(connected.tailnet?.state, "connected");
    assert.equal(connected.tailnet?.installed, true);
    assert.equal(connected.tailnet?.loggedIn, true);
    assert.equal(connected.tailnet?.self?.name, "laptop");
    assert.equal(connected.tailnet?.self?.ipv4, "100.101.102.103");
    assert.equal(connected.tailnet?.peersOnline, 1);
    assert.equal(connected.tailnet?.peersTotal, 1);
    assert.equal(connected.tailnet?.magicDns?.enabled, true);
    // The fake phone runs no Roan, so the probe count is a number, 0.
    assert.equal(typeof connected.tailnet?.roanPeersReachable, "number");

    process.env["ROAN_TAILSCALE_BIN"] = await fakeTailscale("this is not json");
    const malformed = await daemon.request<TailnetReply>("tailnet_status");
    assert.equal(malformed.ok, true, "a broken CLI is a named state, not a frame error");
    assert.equal(malformed.tailnet?.state, "malformed");
    assert.equal(malformed.tailnet?.installed, true);

    process.env["ROAN_TAILSCALE_BIN"] = "/nonexistent/tailscale";
    const absent = await daemon.request<TailnetReply>("tailnet_status");
    assert.equal(absent.ok, true);
    // The test machine may itself hold a tailnet address; then the
    // honest answer is interface-only instead of not-installed.
    assert.ok(
      absent.tailnet?.state === "not-installed" || absent.tailnet?.state === "interface-only",
      `expected not-installed or interface-only, got ${String(absent.tailnet?.state)}`,
    );
    assert.ok((absent.tailnet?.detail ?? "").length > 0);
  } finally {
    if (previous === undefined) delete process.env["ROAN_TAILSCALE_BIN"];
    else process.env["ROAN_TAILSCALE_BIN"] = previous;
    await daemon.close();
  }
});
