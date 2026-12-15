import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import type { RoanPaths } from "./paths.js";
import { isEffortLevel, type EffortLevel } from "../providers/effort.js";
import {
  isAccentSetting,
  isFontSizeSetting,
  isThemeSetting,
  loadSettings,
  parseComputerGrants,
  type AccentSetting,
  type FontSizeSetting,
  type Settings,
  type ThemeSetting,
} from "./settings.js";
import { parseAuxiliary, type AuxiliarySettings } from "./auxiliary.js";
import { parseRoleModels, type RolePins } from "../providers/roles.js";
import { parseVoiceSettings, type VoiceSettings } from "./voice-settings.js";
import { parseToolRateLimit, type ToolRateLimitSettings } from "../safety/rate-limit.js";
import {
  parseNotificationPrefs,
  type NotificationPrefs,
} from "./notification-prefs.js";
import {
  FAVORITE_MODELS_CAP,
  RECENT_MODELS_CAP,
  parseModelRefs,
  type ModelRef,
} from "./model-prefs.js";
import { isPermissionMode, type PermissionMode } from "../tools/permission-mode.js";
import {
  isStreamTerminatorMode,
  type StreamTerminatorMode,
} from "../providers/stream-terminator.js";
import { parseKeybindings, type KeybindingOverrides } from "../keybindings.js";
import { parseBackupPatch, type BackupSettings } from "./backup-settings.js";
import { parseEditingSettings, type EditingSettings } from "../tools/editing.js";

/**
 * Keys the app may write. Kept next to the type, not derived from the file on
 * disk: an unknown key in the app's payload is a bug in the app, and writing it
 * through would make the config file describe settings nothing reads.
 */
const SETTINGS_KEYS = [
  "baseUrl",
  "model",
  "apiKey",
  "provider",
  "streamTerminator",
  "effort",
  "access",
  "fallbackModel",
  "fallbackProvider",
  "auxiliary",
  "roleModels",
  "deviceOnly",
  "theme",
  "fontSize",
  "accent",
  "computerGrants",
  "notifications",
  "notificationPrefs",
  "autostart",
  "favoriteModels",
  "recentModels",
  "voice",
  "toolRateLimit",
  "permissionMode",
  "keybindings",
  "setupGuideDismissed",
  "backup",
  "editing",
] as const satisfies readonly (keyof Settings)[];

type SettingsKey = (typeof SETTINGS_KEYS)[number];

/**
 * A patch of settings the app sent over the local socket. Untrusted. `access`
 * is the one nested value: a capability flag, never a string, and never
 * anything but the exact boolean `true` to turn it on.
 */
export interface SettingsPatch {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  provider?: string;
  streamTerminator?: StreamTerminatorMode;
  effort?: EffortLevel;
  access?: { fullDisk?: boolean };
  fallbackModel?: string;
  fallbackProvider?: string;
  /** The whole auxiliary object; the caller merges one slot with `withAuxModel`. */
  auxiliary?: AuxiliarySettings;
  /** The whole pin map; the caller merges one role with `withRoleModel`. */
  roleModels?: RolePins;
  deviceOnly?: boolean;
  /** dark, light, or follow the operating system. */
  theme?: ThemeSetting;
  fontSize?: FontSizeSetting;
  accent?: AccentSetting;
  /** The whole map; the caller adds or removes one conversation. */
  computerGrants?: Record<string, number>;
  notifications?: boolean;
  /** The whole preference object; the caller merges one field at a time. */
  notificationPrefs?: NotificationPrefs;
  autostart?: boolean;
  /** The whole starred list; the caller toggles one entry with `withFavorite`. */
  favoriteModels?: readonly ModelRef[];
  /** The whole recent list, newest first; the caller records one pick. */
  recentModels?: readonly ModelRef[];
  /** The whole voice object; the caller merges one field at a time. */
  voice?: VoiceSettings;
  /** The whole rate-limit object. */
  toolRateLimit?: ToolRateLimitSettings;
  permissionMode?: PermissionMode;
  /** The whole override map; the caller merges one action at a time. */
  keybindings?: KeybindingOverrides;
  setupGuideDismissed?: boolean;
  /** Partial backup schedule; merged over the current one. */
  backup?: Partial<BackupSettings>;
  /** The whole editing-rules object; the caller merges one field at a time. */
  editing?: EditingSettings;
}

function isSettingsKey(key: string): key is SettingsKey {
  return (SETTINGS_KEYS as readonly string[]).includes(key);
}

function parseAccessPatch(input: unknown): { fullDisk?: boolean } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("setting access must be an object");
  }
  const access: { fullDisk?: boolean } = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (key !== "fullDisk") {
      throw new Error(`unknown access setting: ${key}`);
    }
    if (typeof value !== "boolean") {
      const kind = value === null ? "null" : typeof value;
      throw new Error(`access.fullDisk must be a boolean, got ${kind}`);
    }
    access.fullDisk = value;
  }
  return access;
}

/**
 * Validate an untrusted patch. Values are checked by type only and never echoed
 * back in an error: one of these keys holds an API key, and a leaked key in a
 * log line is a leaked key. `effort` is the one value with a closed set; a
 * string the adapter would not understand must not reach a request body.
 */
function parsePatch(input: unknown): SettingsPatch {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    const kind = input === null ? "null" : Array.isArray(input) ? "array" : typeof input;
    throw new Error(`settings patch must be an object, got ${kind}`);
  }

  const patch: SettingsPatch = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!isSettingsKey(key)) {
      throw new Error(`unknown setting: ${key}`);
    }
    if (key === "access") {
      patch.access = parseAccessPatch(value);
      continue;
    }
    if (key === "auxiliary") {
      // Parsed, never trusted: a malformed slot becomes an empty one.
      patch.auxiliary = parseAuxiliary(value);
      continue;
    }
    if (key === "roleModels") {
      patch.roleModels = parseRoleModels(value);
      continue;
    }
    if (key === "streamTerminator") {
      if (!isStreamTerminatorMode(value)) {
        throw new Error("streamTerminator must be strict or lenient");
      }
      patch.streamTerminator = value;
      continue;
    }
    if (key === "deviceOnly") {
      if (typeof value !== "boolean") throw new Error("setting deviceOnly must be a boolean");
      patch.deviceOnly = value;
      continue;
    }
    if (key === "theme") {
      if (!isThemeSetting(value)) throw new Error("theme must be a Catppuccin flavour (latte, frappe, macchiato or mocha)");
      patch.theme = value;
      continue;
    }
    if (key === "fontSize") {
      if (!isFontSizeSetting(value)) throw new Error("fontSize must be small, normal, large or xlarge");
      patch.fontSize = value;
      continue;
    }
    if (key === "accent") {
      if (!isAccentSetting(value)) throw new Error("accent must be a Catppuccin accent (rosewater, flamingo, pink, mauve, red, maroon, peach, yellow, green, teal, sky, sapphire, blue or lavender)");
      patch.accent = value;
      continue;
    }
    if (key === "notifications" || key === "autostart" || key === "setupGuideDismissed") {
      if (typeof value !== "boolean") throw new Error(`setting ${key} must be a boolean`);
      patch[key] = value;
      continue;
    }
    if (key === "computerGrants") {
      patch.computerGrants = parseComputerGrants(value);
      continue;
    }
    if (key === "notificationPrefs") {
      patch.notificationPrefs = parseNotificationPrefs(value);
      continue;
    }
    if (key === "favoriteModels") {
      patch.favoriteModels = parseModelRefs(value, FAVORITE_MODELS_CAP);
      continue;
    }
    if (key === "recentModels") {
      patch.recentModels = parseModelRefs(value, RECENT_MODELS_CAP);
      continue;
    }
    if (key === "voice") {
      // Parsed, never trusted; keys inside are never echoed in an error.
      patch.voice = parseVoiceSettings(value);
      continue;
    }
    if (key === "toolRateLimit") {
      patch.toolRateLimit = parseToolRateLimit(value);
      continue;
    }
    if (key === "keybindings") {
      patch.keybindings = parseKeybindings(value);
      continue;
    }
    if (key === "backup") {
      patch.backup = parseBackupPatch(value);
      continue;
    }
    if (key === "editing") {
      patch.editing = parseEditingSettings(value);
      continue;
    }
    if (key === "permissionMode") {
      if (!isPermissionMode(value)) throw new Error("permissionMode must be ask, accept-edits or open");
      patch.permissionMode = value;
      continue;
    }
    if (typeof value !== "string") {
      throw new Error(`setting ${key} must be a string, got ${value === null ? "null" : typeof value}`);
    }
    if (key === "effort") {
      if (!isEffortLevel(value)) throw new Error("effort must be low, normal or high");
      patch.effort = value;
      continue;
    }
    switch (key) {
      case "baseUrl":
        patch.baseUrl = value;
        break;
      case "model":
        patch.model = value;
        break;
      case "apiKey":
        patch.apiKey = value;
        break;
      case "provider":
        patch.provider = value;
        break;
      case "fallbackModel":
        patch.fallbackModel = value.trim();
        break;
      case "fallbackProvider":
        patch.fallbackProvider = value.trim();
        break;
    }
  }
  return patch;
}

function tempPathFor(file: string): string {
  return `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
}

/**
 * Write `contents` to `file` so a reader sees either the old file or the new
 * one, never a half-written one: write a temp file in the same directory,
 * fsync it, then rename over the target. The temp file is created 0600 and the
 * target is chmod'ed after the rename, so the config is never world-readable.
 */
async function writeAtomically(file: string, contents: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });

  const temp = tempPathFor(file);
  const handle = await open(temp, "wx", 0o600);
  let renamed = false;
  try {
    try {
      await handle.writeFile(contents, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
    renamed = true;
  } finally {
    if (!renamed) {
      await unlink(temp).catch(() => undefined);
    }
  }

  await chmod(file, 0o600);
}

/**
 * Merge a validated patch onto the settings currently on disk and write the
 * result atomically. Returns what was written, so the caller can answer the app
 * without re-reading the file.
 */
export async function saveSettings(paths: RoanPaths, input: unknown): Promise<Settings> {
  const patch = parsePatch(input);
  const current = await loadSettings(paths);
  const { access: accessPatch, backup: backupPatch, ...flat } = patch;
  const next: Settings = {
    ...current,
    ...flat,
    backup: { ...current.backup, ...backupPatch },
    // A patch may carry only one access flag; merge instead of replacing the
    // whole object so a later capability does not reset an earlier one.
    access: { fullDisk: accessPatch?.fullDisk ?? current.access.fullDisk },
  };

  // Reads happen above; the write itself is one atomic step.
  await writeAtomically(paths.configFile, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
