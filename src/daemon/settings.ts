import { readFile } from "node:fs/promises";
import type { RoanPaths } from "./paths.js";
import { isEffortLevel, type EffortLevel } from "../providers/effort.js";
import type { ProviderConfig } from "../providers/adapter.js";
import {
  parseStreamTerminatorMode,
  type StreamTerminatorMode,
} from "../providers/stream-terminator.js";

export type { StreamTerminatorMode };
import { NO_AUXILIARY, parseAuxiliary, type AuxiliarySettings } from "./auxiliary.js";
import { parseRoleModels, type RolePins } from "../providers/roles.js";
import {
  DEFAULT_VOICE_SETTINGS,
  parseVoiceSettings,
  type VoiceSettings,
} from "./voice-settings.js";
import { parsePermissionMode, type PermissionMode } from "../tools/permission-mode.js";
import { NO_EDITING_RULES, parseEditingSettings, type EditingSettings } from "../tools/editing.js";
import { parseKeybindings, type KeybindingOverrides } from "../keybindings.js";
import {
  DEFAULT_BACKUP_SETTINGS,
  parseBackupSettings,
  type BackupSettings,
} from "./backup-settings.js";
import {
  DEFAULT_NOTIFICATION_PREFS,
  parseNotificationPrefs,
  type NotificationPrefs,
} from "./notification-prefs.js";
import {
  FAVORITE_MODELS_CAP,
  RECENT_MODELS_CAP,
  parseModelRefs,
  type ModelRef,
} from "./model-prefs.js";
import {
  DEFAULT_TOOL_RATE_LIMIT,
  parseToolRateLimit,
  type ToolRateLimitSettings,
} from "../safety/rate-limit.js";

export type { VoiceSettings, ToolRateLimitSettings, ModelRef, NotificationPrefs, PermissionMode, KeybindingOverrides, BackupSettings, EditingSettings };

/**
 * Owner-granted capabilities. Every flag defaults to off; a hand-edited config
 * can only turn one on by writing the boolean `true`, never a string.
 */
export interface AccessSettings {
  /**
   * `access.fullDisk`: the agent's file tools may reach paths outside the
   * workspace. Default off. A permission, not a sandbox escape — see
   * docs/security.md.
   */
  readonly fullDisk: boolean;
}

/** What the user picked in the app. Never environment variables. */
/** Catppuccin is the only colour system; the flavour travels (rule 9). */
export type ThemeSetting = "latte" | "frappe" | "macchiato" | "mocha";

export function isThemeSetting(value: unknown): value is ThemeSetting {
  return value === "latte" || value === "frappe" || value === "macchiato" || value === "mocha";
}

/** Old dark/light/system values migrate to the nearest Catppuccin flavour. */
export function migrateThemeSetting(value: unknown): ThemeSetting {
  if (isThemeSetting(value)) return value;
  return value === "light" ? "latte" : "mocha";
}

/** How large the app's text is: a setting, so it is the same on every device. */
export type FontSizeSetting = "small" | "normal" | "large" | "xlarge";

export function isFontSizeSetting(value: unknown): value is FontSizeSetting {
  return value === "small" || value === "normal" || value === "large" || value === "xlarge";
}

/** All fourteen Catppuccin accents; pink on Mocha is the default look. */
export type AccentSetting =
  | "rosewater" | "flamingo" | "pink" | "mauve" | "red" | "maroon"
  | "peach" | "yellow" | "green" | "teal" | "sky" | "sapphire"
  | "blue" | "lavender";

export const ACCENT_SETTINGS: readonly AccentSetting[] = [
  "rosewater", "flamingo", "pink", "mauve", "red", "maroon", "peach",
  "yellow", "green", "teal", "sky", "sapphire", "blue", "lavender",
];

export function isAccentSetting(value: unknown): value is AccentSetting {
  return ACCENT_SETTINGS.some((accent) => accent === value);
}

/** Old five-accent values migrate to their nearest Catppuccin accent. */
export function migrateAccentSetting(value: unknown): AccentSetting {
  if (isAccentSetting(value)) return value;
  if (value === "purple") return "mauve";
  if (value === "orange") return "peach";
  if (value === "rose") return "pink";
  return "pink";
}

export interface Settings {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly provider: string;
  /**
   * How strictly the provider in use must end its stream: strict (the
   * default) refuses a missing terminator, lenient accepts a clean end
   * of body. Per provider account in providers.json; this is the active
   * account's copy, in config.json like its base URL and key, so every
   * device that adopts the config judges the stream the same way.
   */
  readonly streamTerminator: StreamTerminatorMode;
  /**
   * How hard the model should think on every turn. A conversation-level
   * preference, not a per-message knob: it lives here so it survives a restart
   * and reaches the adapter as `ChatOptions.effort`. `normal` puts nothing on
   * the wire, which keeps every provider on its own default.
   */
  readonly effort: EffortLevel;
  readonly access: AccessSettings;
  /**
   * A second model, tried once when a request to the first one fails
   * before it answered anything. Empty means none.
   */
  readonly fallbackModel: string;
  /**
   * The saved provider account the fallback model lives on; empty means
   * the provider in use. A fallback on another provider is resolved
   * against the saved accounts, so its base URL and key travel like the
   * main provider's do.
   */
  readonly fallbackProvider: string;
  /** A model of its own for a job the main one is wrong for; see auxiliary.ts. */
  readonly auxiliary: AuxiliarySettings;
  /**
   * Model pins per turn role (planner/executor/side) on the provider in use;
   * see providers/roles.ts. An absent pin inherits the main model.
   */
  readonly roleModels: RolePins;
  /**
   * Only a device itself may open its UI and control socket; the tailnet is
   * refused. Off by default. Synced like every setting: it holds on all
   * devices of the chain.
   */
  readonly deviceOnly: boolean;
  /** Catppuccin flavour; Mocha (darkest) is the default. */
  readonly theme: ThemeSetting;
  /** Text size in the app; synced like the theme (rule 9). */
  readonly fontSize: FontSizeSetting;
  /** Accent colour family in the app; synced like the theme (rule 9). */
  readonly accent: AccentSetting;
  /**
   * Computer use permissions: conversation id → the moment it ends, in
   * milliseconds. Synced, so a permission given on one device counts on the
   * device that is being controlled.
   */
  readonly computerGrants: Readonly<Record<string, number>>;
  /**
   * Desktop notifications when a turn finishes, a job ends, or the owner is
   * being waited on. On by default; synced like every setting (rule 9), so
   * off on the phone is off on the PC. Only a literal `false` turns it off.
   */
  readonly notifications: boolean;
  /**
   * Per-kind notification switches and the quiet-hours window, refining
   * the master switch above. Synced like every setting (rule 9).
   */
  readonly notificationPrefs: NotificationPrefs;
  /**
   * Start Roan when the owner logs in to a desktop. Off by default; synced
   * like every setting, and each desktop applies it to itself (the OS entry
   * is per machine, the switch is not). A phone has no login to start at.
   */
  readonly autostart: boolean;
  /** Models the owner starred in the picker; synced like every setting. */
  readonly favoriteModels: readonly ModelRef[];
  /** Models picked most recently, newest first; synced like every setting. */
  readonly recentModels: readonly ModelRef[];
  /** Read-aloud and dictation: switches plus optional speech servers. */
  readonly voice: VoiceSettings;
  /**
   * Per-tool rate limit: `limit` calls per `windowSeconds`, bursting to
   * `burst`. Synced; the daemon applies it live to the next tool call.
   */
  readonly toolRateLimit: ToolRateLimitSettings;
  /**
   * Permission preset over the per-tool rules: ask / accept-edits / open.
   * Default open is the behaviour before presets existed. Synced like every
   * setting; a dangerous shell line asks in all three.
   */
  readonly permissionMode: PermissionMode;
  /**
   * Keybinding overrides (action → chord, "" unbound); absent actions keep
   * the shipped keys. Synced like every setting (rule 9): a rebind on the
   * desktop is the same chord on the phone's keyboard. See keybindings.ts.
   */
  readonly keybindings: KeybindingOverrides;
  /**
   * The first-run setup guide was dismissed. Synced like every setting
   * (rule 9): dismissing it on the laptop dismisses it on the phone.
   */
  readonly setupGuideDismissed: boolean;
  /**
   * Scheduled chain+config backups: the schedule is synced like every
   * setting, the bundles are each device's own copy. On by default.
   */
  readonly backup: BackupSettings;
  /**
   * Editing rules: a post-edit check command and read-only path patterns,
   * enforced by the guard on every device. Synced like every setting.
   */
  readonly editing: EditingSettings;
}

/**
 * Whether a model was actually chosen, as opposed to the untouched
 * first-run default (LM Studio on loopback, the placeholder model, no
 * key). The setup guide keys off this: a classmate who never picked a
 * provider must not be dropped into an empty chat whose first message
 * fails against a local server that is not running. A local server the
 * owner really picked has a real model name, so it counts.
 */
export function modelConfigured(settings: Pick<Settings, "provider" | "model" | "apiKey" | "baseUrl">): boolean {
  if (settings.model.trim().length === 0 || settings.baseUrl.trim().length === 0) return false;
  const untouchedDefault =
    settings.provider === "lmstudio" && settings.model === "local-model" && settings.apiKey.length === 0;
  return !untouchedDefault;
}

/**
 * How to reach the provider in use, as one object: the single place the
 * settings become an adapter config, so a field added here (the
 * terminator mode was the lesson) reaches every turn, helper and
 * background call instead of only the call sites someone remembered.
 */
export function mainProviderConfig(settings: Settings, model: string = settings.model): ProviderConfig {
  return {
    baseUrl: settings.baseUrl,
    apiKey: settings.apiKey,
    model,
    providerId: settings.provider,
    streamTerminator: settings.streamTerminator,
  };
}

const DEFAULTS: Settings = {
  baseUrl: "http://127.0.0.1:1234/v1",
  model: "local-model",
  apiKey: "",
  provider: "lmstudio",
  streamTerminator: "strict",
  effort: "normal",
  access: { fullDisk: false },
  fallbackModel: "",
  fallbackProvider: "",
  auxiliary: NO_AUXILIARY,
  roleModels: {},
  deviceOnly: false,
  theme: "mocha",
  fontSize: "normal",
  accent: "pink",
  computerGrants: {},
  notifications: true,
  notificationPrefs: DEFAULT_NOTIFICATION_PREFS,
  autostart: false,
  favoriteModels: [],
  recentModels: [],
  voice: DEFAULT_VOICE_SETTINGS,
  toolRateLimit: DEFAULT_TOOL_RATE_LIMIT,
  permissionMode: "open",
  keybindings: {},
  setupGuideDismissed: false,
  backup: DEFAULT_BACKUP_SETTINGS,
  editing: NO_EDITING_RULES,
};

/** Conversation → end time; anything that is not a finite number is dropped. */
export function parseComputerGrants(raw: unknown): Record<string, number> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const grants: Record<string, number> = {};
  for (const [session, until] of Object.entries(raw as Record<string, unknown>)) {
    if (session.length > 0 && typeof until === "number" && Number.isFinite(until)) grants[session] = until;
  }
  return grants;
}

/** Only a literal `true` turns a capability on; `"true"` and `1` stay off. */
function parseAccess(raw: unknown): AccessSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { fullDisk: false };
  }
  const fullDisk = (raw as Record<string, unknown>)["fullDisk"];
  return { fullDisk: fullDisk === true };
}

export async function loadSettings(paths: RoanPaths): Promise<Settings> {
  let raw: string;
  try {
    raw = await readFile(paths.configFile, "utf8");
  } catch (error) {
    // No config yet is a fresh device. An unreadable one is not: falling
    // back to defaults would silently lose the model, the key and every
    // switch, so it is an error that names the file.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return DEFAULTS;
    throw new Error(`could not read config ${paths.configFile}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(raw) as unknown;
  } catch {
    throw new Error(
      `config ${paths.configFile} is not valid JSON (truncated or hand-edited into nonsense). ` +
        "It is not replaced with defaults: restart Roan to quarantine it and recover the config " +
        "from the chain or the newest backup bundle, or fix the file by hand.",
    );
  }
  if (typeof parsedRaw !== "object" || parsedRaw === null || Array.isArray(parsedRaw)) {
    throw new Error(`config ${paths.configFile} is not a JSON object; refusing to fall back to defaults`);
  }
  {
    const parsed = parsedRaw as Partial<Record<keyof Settings, unknown>>;
    const pick = (key: "baseUrl" | "model" | "apiKey" | "provider"): string => {
      const value = parsed[key];
      if (typeof value === "string") return value;
      return DEFAULTS[key];
    };
    // A hand-edited config may hold anything; an unknown level falls back to
    // the default instead of reaching a provider as a nonsense knob.
    const level: unknown = parsed["effort"];
    return {
      baseUrl: pick("baseUrl"),
      model: pick("model"),
      apiKey: pick("apiKey"),
      provider: pick("provider"),
      streamTerminator: parseStreamTerminatorMode(parsed["streamTerminator"]),
      effort: isEffortLevel(level) ? level : DEFAULTS.effort,
      access: parseAccess(parsed["access"]),
      fallbackModel: typeof parsed["fallbackModel"] === "string" ? parsed["fallbackModel"].trim() : "",
      fallbackProvider:
        typeof parsed["fallbackProvider"] === "string" ? parsed["fallbackProvider"].trim() : "",
      auxiliary: parseAuxiliary(parsed["auxiliary"]),
      roleModels: parseRoleModels(parsed["roleModels"]),
      deviceOnly: parsed["deviceOnly"] === true,
      theme: migrateThemeSetting(parsed["theme"]),
      fontSize: isFontSizeSetting(parsed["fontSize"]) ? parsed["fontSize"] : DEFAULTS.fontSize,
      accent: migrateAccentSetting(parsed["accent"]),
      computerGrants: parseComputerGrants(parsed["computerGrants"]),
      notifications: parsed["notifications"] !== false,
      notificationPrefs: parseNotificationPrefs(parsed["notificationPrefs"]),
      autostart: parsed["autostart"] === true,
      favoriteModels: parseModelRefs(parsed["favoriteModels"], FAVORITE_MODELS_CAP),
      recentModels: parseModelRefs(parsed["recentModels"], RECENT_MODELS_CAP),
      voice: parseVoiceSettings(parsed["voice"]),
      toolRateLimit: parseToolRateLimit(parsed["toolRateLimit"]),
      permissionMode: parsePermissionMode(parsed["permissionMode"]),
      keybindings: parseKeybindings(parsed["keybindings"]),
      setupGuideDismissed: parsed["setupGuideDismissed"] === true,
      backup: parseBackupSettings(parsed["backup"]),
      editing: parseEditingSettings(parsed["editing"]),
    };
  }
}
