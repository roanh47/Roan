/**
 * Detecting this device's tailnet, for the setup screen.
 *
 * Discovery (`discovery.ts`) asks Tailscale for addresses and treats
 * every failure the same — an empty list — because for finding peers
 * that is all that matters. A setup screen needs the opposite: *why*
 * there are no addresses. So this module runs the same
 * `tailscale status --json`, parses it defensively (every field is
 * `unknown` until narrowed; a future Tailscale may reshape it), and
 * names every way it can go wrong instead of throwing.
 *
 * Nothing here needs Tailscale installed, signed in or running, and
 * nothing here changes Tailscale's state: it only ever reads status.
 * The runner and the interface list are injectable so tests use
 * fixtures, never the machine they run on.
 */

import { execFile } from "node:child_process";
import { networkInterfaces } from "node:os";
import { promisify } from "node:util";
import { baseTailnetReport, parseTailscaleStatus, tailnetInterfaceIpv4, TAILNET_DETAIL } from "./tailnet-parse.js";
import type { InterfaceAddress, TailnetReport, TailnetState, TailnetStatus } from "./tailnet-types.js";

export type { InterfaceAddress, TailnetPeer, TailnetReport, TailnetSelf, TailnetState, TailnetStatus } from "./tailnet-types.js";
export { isTailnetIpv4, parseTailscaleStatus, tailnetInterfaceIpv4 } from "./tailnet-parse.js";

const execFileAsync = promisify(execFile);
const CLI_TIMEOUT_MS = 4_000;
const MAX_TEXT = 200;

export interface TailscaleCommand {
  readonly bin: string;
  readonly args: readonly string[];
  readonly source: "env" | "path" | "app-bundle" | "docker";
}

/**
 * Where the Tailscale CLI might live, best first. Windows and macOS
 * installs do not reliably put it on PATH (the macOS App Store build
 * keeps it inside the app bundle), and the owner's server runs it in a
 * container, so all of those are candidates. Android has no CLI at
 * all: no candidates, the interface address is the only evidence.
 */
export function tailscaleCommands(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: string = process.platform,
): TailscaleCommand[] {
  const own = env["ROAN_TAILSCALE_BIN"];
  if (own !== undefined && own !== "") return [{ bin: own, args: [], source: "env" }];
  if (platform === "android") return [];
  const commands: TailscaleCommand[] = [{ bin: "tailscale", args: [], source: "path" }];
  if (platform === "win32") {
    commands.push({ bin: "C:\\Program Files\\Tailscale\\tailscale.exe", args: [], source: "app-bundle" });
  } else if (platform === "darwin") {
    commands.push({ bin: "/Applications/Tailscale.app/Contents/MacOS/Tailscale", args: [], source: "app-bundle" });
    commands.push({ bin: "/usr/local/bin/tailscale", args: [], source: "app-bundle" });
  }
  const container = env["ROAN_TAILSCALE_CONTAINER"] ?? "tailscale-tailscale-1";
  commands.push({ bin: "docker", args: ["exec", container, "tailscale"], source: "docker" });
  return commands;
}

/** Runs one candidate; rejects with the exec error, like `execFile`. */
export type TailnetRunner = (bin: string, args: readonly string[]) => Promise<{ stdout: string }>;

const defaultRunner: TailnetRunner = async (bin, args) => {
  const { stdout } = await execFileAsync(bin, [...args, "status", "--json"], {
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return { stdout };
};

export interface DetectOptions {
  readonly runner?: TailnetRunner;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: string;
  readonly interfaces?: Readonly<Record<string, readonly InterfaceAddress[] | undefined>>;
  readonly now?: () => Date;
}

function rec(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

interface Failure {
  readonly state: TailnetState;
  readonly installed: boolean | null;
  readonly detail: string;
}

function failureOf(error: unknown, command: TailscaleCommand): Failure {
  const failure = rec(error) ?? {};
  const code = typeof failure["code"] === "string" ? failure["code"] : "";
  const stderr = typeof failure["stderr"] === "string" ? failure["stderr"] : "";
  const message = error instanceof Error ? error.message : "";
  const said = `${stderr}\n${message}`;
  if (code === "ENOENT") {
    return { state: "not-installed", installed: false, detail: TAILNET_DETAIL["not-installed"] };
  }
  if (failure["killed"] === true || code === "ETIMEDOUT") {
    return { state: "timeout", installed: true, detail: TAILNET_DETAIL.timeout };
  }
  if (
    code === "EACCES" ||
    code === "EPERM" ||
    /permission denied|access denied|operation not permitted|not authorized/i.test(said)
  ) {
    return { state: "permission-denied", installed: true, detail: TAILNET_DETAIL["permission-denied"] };
  }
  if (
    command.source === "docker" &&
    /no such container|cannot connect to the docker daemon|docker daemon is not running/i.test(said)
  ) {
    // No container to ask: that is "not here", not "broken here".
    return { state: "not-installed", installed: false, detail: TAILNET_DETAIL["not-installed"] };
  }
  if (/failed to connect|connection refused|is tailscaled running|dial unix|no such file or directory/i.test(said)) {
    return { state: "daemon-unreachable", installed: true, detail: TAILNET_DETAIL["daemon-unreachable"] };
  }
  const firstLine = stderr.split("\n").map((line) => line.trim()).find((line) => line.length > 0);
  return {
    state: "unknown",
    installed: true,
    detail: firstLine === undefined ? TAILNET_DETAIL.unknown : `Tailscale said: ${firstLine.slice(0, MAX_TEXT)}`,
  };
}

/** Which failure wins when several candidates fail differently. */
const FAILURE_RANK: Record<string, number> = {
  "permission-denied": 5,
  malformed: 4,
  "daemon-unreachable": 3,
  timeout: 2,
  unknown: 1,
  "not-installed": 0,
};

/**
 * The whole detection: try each CLI candidate, fall back to the
 * interface address, and always answer with a named state. It never
 * throws and never requires Tailscale to exist.
 */
export async function detectTailnet(options: DetectOptions = {}): Promise<TailnetReport> {
  const platform = options.platform ?? process.platform;
  const now = (options.now ?? (() => new Date()))();
  const interfaces = options.interfaces ?? networkInterfaces();
  const interfaceIpv4 = tailnetInterfaceIpv4(interfaces);
  const runner = options.runner ?? defaultRunner;
  const commands = tailscaleCommands(options.env ?? process.env, platform);
  let best: Failure | null = null;
  for (const command of commands) {
    try {
      const { stdout } = await runner(command.bin, command.args);
      try {
        return parseTailscaleStatus(stdout, { platform, now, interfaceIpv4 });
      } catch {
        const failure: Failure = { state: "malformed", installed: true, detail: TAILNET_DETAIL.malformed };
        if (best === null || (FAILURE_RANK[failure.state] ?? 0) > (FAILURE_RANK[best.state] ?? 0)) best = failure;
      }
    } catch (error) {
      const failure = failureOf(error, command);
      if (best === null || (FAILURE_RANK[failure.state] ?? 0) > (FAILURE_RANK[best.state] ?? 0)) best = failure;
      // A CLI that hangs will hang the next candidate the same way;
      // the screen's recheck button is the retry, not a queue here.
      if (failure.state === "timeout") break;
    }
  }
  const report = baseTailnetReport(platform, now, interfaceIpv4);
  if (interfaceIpv4 !== null && best?.state !== "permission-denied" && best?.state !== "malformed") {
    // The app is connected even though its CLI would not say so. On
    // Android this is the only signal there is.
    return {
      ...report,
      state: "interface-only",
      installed: true,
      loggedIn: true,
      running: true,
      self: { name: null, dnsName: null, ips: [interfaceIpv4], ipv4: interfaceIpv4 },
      detail: TAILNET_DETAIL["interface-only"],
    };
  }
  if (best === null) {
    // No candidates at all: Android without a tailnet address. Roan
    // genuinely cannot see whether the app is installed there.
    return {
      ...report,
      state: "not-installed",
      installed: platform === "android" ? null : false,
      detail:
        platform === "android"
          ? "Android has no Tailscale command Roan can ask, and this phone holds no tailnet address right now."
          : TAILNET_DETAIL["not-installed"],
    };
  }
  return { ...report, state: best.state, installed: best.installed, detail: best.detail };
}

/**
 * Adds how many online tailnet peers answer on Roan's peer port, so
 * the checklist can tell "your phone is on the tailnet" apart from
 * "your phone's Roan is reachable". Probing is the caller's (the
 * daemon already probes for discovery); bounded and parallel here.
 */
export async function withRoanReachability(
  report: TailnetReport,
  port: number,
  probe: (host: string, port: number) => Promise<boolean>,
): Promise<TailnetStatus> {
  const targets = report.peers
    .filter((peer) => peer.online && peer.ipv4 !== null)
    .slice(0, 16)
    .map((peer) => peer.ipv4 as string);
  if (targets.length === 0) return { ...report, roanPeersReachable: null };
  const answers = await Promise.all(targets.map((host) => probe(host, port).catch(() => false)));
  return { ...report, roanPeersReachable: answers.filter(Boolean).length };
}
