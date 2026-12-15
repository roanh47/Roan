import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, mkdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { BROWSER_CDP_ENV, browserAvailability } from "./provider.js";

/**
 * Finding a browser to drive, so the owner does not have to start one by hand
 * with a debugging flag before the browser tool works.
 *
 * Order: `BROWSER_CDP_URL` wins outright (the owner's explicit endpoint, still
 * loopback-checked by the provider). Otherwise a browser already listening on
 * the loopback CDP port is used as found — it is the owner's, so it is never
 * reaped. Only when nothing answers does this launch an installed
 * Chrome/Chromium/Edge/Brave headless, with a dedicated profile inside the
 * local workspace (never the owner's real profile, never synced), and that
 * child is reaped when the daemon stops.
 *
 * Everything is injectable — probe, spawn, executable lookup — so tests never
 * launch a real browser. A real installed browser is still unverified here.
 */

export const DEFAULT_CDP_PORT = 9222;

export interface BrowserChild {
  readonly pid?: number;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null) => void): unknown;
  readonly stderr?: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
}

export interface LauncherOptions {
  /** Dedicated profile directory, inside the local workspace. */
  readonly profileDir: string;
  readonly env?: Record<string, string | undefined>;
  readonly platform?: NodeJS.Platform;
  readonly port?: number;
  /** How long a launched browser may take to answer the probe. */
  readonly launchTimeoutMs?: number;
  /** Probe one CDP port; resolves the websocket url or null. */
  readonly probe?: (port: number) => Promise<string | null>;
  readonly spawnImpl?: (command: string, args: readonly string[]) => BrowserChild;
  /** True when `path` is an executable file. */
  readonly isExecutable?: (path: string) => boolean;
  readonly log?: (line: string) => void;
}

/** The `/json/version` probe: the browser-level websocket url, or null. */
export async function probeCdp(port: number, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetchImpl(`http://127.0.0.1:${String(port)}/json/version`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { webSocketDebuggerUrl?: unknown };
    const url = body.webSocketDebuggerUrl;
    if (typeof url !== "string" || url.length === 0) return null;
    // The answer is only trusted when it names this machine back.
    return browserAvailability({ url, env: {} }).available ? url : null;
  } catch {
    return null;
  }
}

function defaultIsExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Candidate executable names/paths per platform, best first. */
export function browserCandidates(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
): string[] {
  if (platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ];
  }
  if (platform === "win32") {
    const roots = [env["PROGRAMFILES"], env["PROGRAMFILES(X86)"], env["LOCALAPPDATA"]].filter(
      (root): root is string => typeof root === "string" && root.length > 0,
    );
    const tails = [
      "Google\\Chrome\\Application\\chrome.exe",
      "Chromium\\Application\\chrome.exe",
      "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      "Microsoft\\Edge\\Application\\msedge.exe",
    ];
    return roots.flatMap((root) => tails.map((tail) => `${root}\\${tail}`));
  }
  // Linux and friends: bare names, resolved against PATH by findBrowser.
  return [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "brave-browser",
    "brave",
    "microsoft-edge",
    "microsoft-edge-stable",
  ];
}

/** The first installed browser, or null. Bare names are looked up on PATH. */
export function findBrowser(options: {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  isExecutable?: (path: string) => boolean;
} = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const pathDirs = (env["PATH"] ?? "").split(delimiter).filter((dir) => dir.length > 0);
  for (const candidate of browserCandidates(platform, env)) {
    if (candidate.includes("/") || candidate.includes("\\")) {
      if (isExecutable(candidate)) return candidate;
      continue;
    }
    for (const dir of pathDirs) {
      const full = join(dir, candidate);
      if (isExecutable(full)) return full;
    }
  }
  return null;
}

/** The headless launch line. Loopback debugging only, dedicated profile. */
export function browserLaunchArgs(port: number, profileDir: string): string[] {
  return [
    "--headless=new",
    `--remote-debugging-port=${String(port)}`,
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "about:blank",
  ];
}

export class BrowserLauncher {
  private child: BrowserChild | null = null;
  private ensuring: Promise<string> | null = null;
  private readonly options: LauncherOptions;

  constructor(options: LauncherOptions) {
    this.options = options;
  }

  /** True when this launcher started (and therefore owns) the browser. */
  get launched(): boolean {
    return this.child !== null;
  }

  /**
   * The CDP websocket url to dial, launching a browser when none answers.
   * Concurrent callers share one launch. A failure is not cached: installing
   * a browser or fixing the env works on the next call, no restart.
   */
  ensure(): Promise<string> {
    this.ensuring ??= this.resolve().catch((error: unknown) => {
      this.ensuring = null;
      throw error;
    });
    return this.ensuring;
  }

  private async resolve(): Promise<string> {
    const env = this.options.env ?? process.env;
    const configured = env[BROWSER_CDP_ENV];
    if (typeof configured === "string" && configured.trim().length > 0) {
      const availability = browserAvailability({ env });
      if (!availability.available || availability.url === undefined) {
        throw new Error(availability.reason ?? `browser: ${BROWSER_CDP_ENV} is not usable`);
      }
      return availability.url;
    }
    const port = this.options.port ?? DEFAULT_CDP_PORT;
    const probe = this.options.probe ?? ((p: number) => probeCdp(p));
    const already = await probe(port);
    if (already !== null) return already;

    const executable = findBrowser({
      ...(this.options.platform !== undefined ? { platform: this.options.platform } : {}),
      env,
      ...(this.options.isExecutable !== undefined ? { isExecutable: this.options.isExecutable } : {}),
    });
    if (executable === null) {
      throw new Error(
        "browser: no Chrome, Chromium, Edge or Brave found on this machine, and nothing answers " +
          `on 127.0.0.1:${String(port)}; install one, or start a browser with ` +
          `--remote-debugging-port=${String(port)} and set ${BROWSER_CDP_ENV}`,
      );
    }
    mkdirSync(this.options.profileDir, { recursive: true });
    const spawnImpl =
      this.options.spawnImpl ??
      ((command: string, args: readonly string[]): BrowserChild =>
        spawn(command, [...args], { stdio: ["ignore", "ignore", "pipe"] }) as ChildProcess);
    const child = spawnImpl(executable, browserLaunchArgs(port, this.options.profileDir));
    this.child = child;
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-2_000);
    });
    let exited: number | null = null;
    child.on("exit", (code) => {
      exited = code ?? -1;
      if (this.child === child) {
        this.child = null;
        this.ensuring = null;
      }
    });
    this.options.log?.(`browser: launched ${executable} headless on 127.0.0.1:${String(port)}`);
    const deadline = Date.now() + (this.options.launchTimeoutMs ?? 15_000);
    for (;;) {
      const url = await probe(port);
      if (url !== null) return url;
      if (exited !== null) {
        throw new Error(
          `browser: ${executable} exited (${String(exited)}) before its debugging port answered` +
            (stderr.trim().length > 0 ? `: ${stderr.trim().split("\n").slice(-3).join(" ")}` : ""),
        );
      }
      if (Date.now() >= deadline) {
        this.reap();
        throw new Error(
          `browser: ${executable} did not answer on 127.0.0.1:${String(port)} in time; it was stopped again`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  /** Stops a browser this launcher started. A found browser is left alone. */
  reap(): void {
    const child = this.child;
    this.child = null;
    this.ensuring = null;
    if (child === null) return;
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }, 3_000);
    timer.unref();
  }
}
