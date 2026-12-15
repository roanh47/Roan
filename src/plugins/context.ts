import type { Tool } from "../types.js";
import type { WebProvider } from "../web/types.js";

/**
 * What a plugin may register, declared up front. A home plugin's
 * `plugin.json` must list its capabilities; the loader refuses a
 * registration the manifest did not declare, and refuses a manifest
 * with no declaration at all. This is a consent and audit surface, not
 * isolation: plugin code runs in-process and can import what it likes
 * (see docs/security.md section 11). What it does buy is that a plugin
 * arriving through the synced home cannot quietly add a tool or a web
 * backend its manifest never mentioned, and the Plugins screen shows
 * exactly what each plugin declared.
 */
export type PluginCapability = "tools" | "web-providers";

export const PLUGIN_CAPABILITIES: readonly PluginCapability[] = ["tools", "web-providers"];

/**
 * What a plugin gets on load: registries it may fill, gated by its
 * declared capabilities. The methods are generated from one registrar
 * table (see loader.ts), so adding a capability is one row there —
 * never an `if` on the plugin's name.
 */
export interface PluginContext {
  /** Adds a model-facing tool. A same-name registration replaces the old one. */
  registerTool(tool: Tool): void;
  /** Adds a web backend behind the web tools. */
  registerWebProvider(provider: WebProvider): void;
}

/** Every plugin — bundled or dropped into the home — has this shape. */
export interface RoanPlugin {
  readonly id: string;
  /** "web", "tools", "general": informational, shown in the plugin report. */
  readonly kind?: string;
  /** What register() may fill. Bundled plugins declare it here; home
   * plugins declare it in plugin.json and the loader enforces that. */
  readonly capabilities?: readonly PluginCapability[];
  register(ctx: PluginContext): void;
}

/** What the loader found and what happened, for a settings screen later. */
export interface PluginReport {
  readonly id: string;
  readonly kind: string;
  readonly source: "bundled" | "home";
  readonly ok: boolean;
  /** The capabilities the plugin declared (empty when it declared none). */
  readonly capabilities: readonly PluginCapability[];
  readonly error?: string;
}
