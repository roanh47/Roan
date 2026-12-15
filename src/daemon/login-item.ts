/**
 * Start Roan at login, per desktop OS.
 *
 * The shell starts the daemon; this is how the OS starts the app. The switch is a synced setting (rule 9), the entry is
 * per machine: every desktop applies the switch to itself when it boots
 * and when the setting changes, so turning it on from the phone registers
 * the PC and the laptop, and a phone — no login to start at — does
 * nothing. The entry targets the app when the shell named it
 * (`ROAN_APP_EXE`, set when the sidecar is spawned, because opening the
 * app is what starts the daemon); without a shell it targets this daemon
 * entry directly, which is the headless shape.
 *
 * Linux: an XDG autostart `.desktop` file. macOS: a LaunchAgent plist.
 * Windows: the per-user Run key, through `reg.exe`. No new dependency,
 * and every path is injectable so tests write into a temp home.
 */

import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type LoginPlatform = "linux" | "darwin" | "win32" | "other";

export interface LoginItemOptions {
  readonly platform?: LoginPlatform;
  /** The owner's home; the entry lives under it on Linux and macOS. */
  readonly home?: string;
  /** XDG config dir on Linux; defaults to `<home>/.config`. */
  readonly configHome?: string;
  /** What to launch: the app exe, or the daemon entry when headless. */
  readonly target?: readonly string[];
  /** Runs a command (Windows `reg.exe`); injectable for tests. */
  readonly run?: (file: string, args: readonly string[]) => Promise<void>;
  /** True on Android, where there is no login: always a no-op. */
  readonly android?: boolean;
}

export interface LoginItemResult {
  readonly supported: boolean;
  readonly enabled: boolean;
  /** Where the entry lives, or why there is none. */
  readonly detail: string;
}

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const ENTRY_NAME = "Roan";

function platformOf(options: LoginItemOptions): LoginPlatform {
  if (options.platform !== undefined) return options.platform;
  if (options.android === true || process.env["ROAN_SHELL"] === "android") return "other";
  return process.platform === "linux" || process.platform === "darwin" || process.platform === "win32"
    ? process.platform
    : "other";
}

/** The compiled daemon entry beside this module: `dist/daemon/main.js`.
 * In the SEA sidecar `import.meta.url` is not a file URL, so fall back to
 * the running executable itself — that is the daemon. */
function defaultEntry(): string {
  try {
    return fileURLToPath(new URL("./main.js", import.meta.url));
  } catch {
    return process.execPath;
  }
}

/** The app when the shell named it, else this daemon under its own node. */
export function defaultLoginTarget(env: NodeJS.ProcessEnv = process.env): string[] {
  const app = env["ROAN_APP_EXE"];
  if (app !== undefined && app.length > 0) return [app];
  return [process.execPath, defaultEntry()];
}

function desktopQuote(arg: string): string {
  return `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
}

export function linuxDesktopEntry(target: readonly string[]): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Roan",
    "Comment=One agent, several machines",
    `Exec=${target.map(desktopQuote).join(" ")}`,
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

function xmlEscape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function macosLaunchAgent(target: readonly string[]): string {
  const args = target.map((arg) => `    <string>${xmlEscape(arg)}</string>`).join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    "  <string>dev.roan</string>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    args,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** The Run-key value: every argument quoted, as Windows expects. */
export function windowsRunValue(target: readonly string[]): string {
  return target.map((arg) => `"${arg.replace(/"/g, '\\"')}"`).join(" ");
}

function defaultRun(file: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { windowsHide: true }, (error) => {
      if (error) reject(new Error(`${file} ${args[0] ?? ""} failed: ${error.message}`));
      else resolve();
    });
  });
}

/**
 * Write or remove this machine's login entry so it matches `enabled`.
 * Idempotent: applying the same state twice writes the same entry.
 */
export async function applyLoginItem(
  enabled: boolean,
  options: LoginItemOptions = {},
): Promise<LoginItemResult> {
  const platform = platformOf(options);
  const home = options.home ?? homedir();
  const target = enabled ? (options.target ?? defaultLoginTarget()) : [];
  if (platform === "other") {
    return { supported: false, enabled: false, detail: "no login to start at on this platform" };
  }
  if (platform === "win32") {
    const run = options.run ?? defaultRun;
    if (enabled) {
      await run("reg.exe", ["add", RUN_KEY, "/v", ENTRY_NAME, "/t", "REG_SZ", "/d", windowsRunValue(target), "/f"]);
    } else {
      // Deleting a value that is not there is an error to reg.exe and a
      // no-op to us: the entry is gone either way.
      await run("reg.exe", ["delete", RUN_KEY, "/v", ENTRY_NAME, "/f"]).catch(() => undefined);
    }
    return { supported: true, enabled, detail: `${RUN_KEY}\\${ENTRY_NAME}` };
  }
  const file =
    platform === "linux"
      ? join(options.configHome ?? join(home, ".config"), "autostart", "roan.desktop")
      : join(home, "Library", "LaunchAgents", "dev.roan.plist");
  if (enabled) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, platform === "linux" ? linuxDesktopEntry(target) : macosLaunchAgent(target), "utf8");
  } else {
    await rm(file, { force: true });
  }
  return { supported: true, enabled, detail: file };
}

let lastApplied: boolean | null = null;

/**
 * Apply the synced switch to this machine, once per change per process.
 * Called at boot and whenever settings land from the chain; a failure is
 * logged, never fatal — autostart must not stop the daemon starting.
 */
export async function applyAutostartSetting(
  settings: { readonly autostart: boolean },
  log: (message: string) => void,
  options: LoginItemOptions = {},
): Promise<void> {
  if (lastApplied === settings.autostart) return;
  lastApplied = settings.autostart;
  try {
    const result = await applyLoginItem(settings.autostart, options);
    if (result.supported) {
      log(`autostart: ${result.enabled ? "starts at login" : "does not start at login"} (${result.detail})`);
    }
  } catch (error) {
    lastApplied = null;
    log(`autostart: could not apply the setting: ${error instanceof Error ? error.message : String(error)}`);
  }
}
