import { readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  PLUGIN_CAPABILITIES,
  type PluginCapability,
  type PluginContext,
  type PluginReport,
  type RoanPlugin,
} from "./context.js";
import { toolSurface } from "../tools/surface.js";
import { webRegistry } from "../web/runtime.js";
import { webPlugin } from "./web/index.js";
import type { Tool } from "../types.js";
import type { WebProvider } from "../web/types.js";

/**
 * Plugin loading with a declared-capability gate (T66, cheap half).
 *
 * A home plugin's `plugin.json` must declare `capabilities`
 * (`"tools"`, `"web-providers"`); the registrar refuses anything the
 * manifest did not declare, a manifest with no declaration does not
 * load, the entry module must live inside the plugin's own folder,
 * and a plugin may not shadow a core tool, another plugin's tool, or
 * an existing web provider. None of this is isolation — plugin code
 * runs in-process with the daemon's rights, and docs/security.md
 * section 11 says so plainly. It is the consent surface: what a
 * synced plugin registers is what its manifest said, visible on the
 * Plugins screen before anyone wonders where a tool came from.
 */

/** Which plugin registered each web provider, for the shadow check. */
const webProviderOwners = new Map<string, string>();

function registerToolFor(pluginId: string, tool: Tool): void {
  const name = tool.name?.trim() ?? "";
  const owner = name.length > 0 ? toolSurface.ownerOf(name) : undefined;
  if (owner !== undefined && !(owner.source === "plugin" && owner.set === pluginId)) {
    throw new Error(
      `plugin "${pluginId}" may not replace the ${owner.source} tool "${name}"; pick a new tool name`,
    );
  }
  // A case variant ("Web_Search") is a different registry key but the
  // same name to a model or a person reading an approval card, so it
  // shadows in every way that matters. Refuse it like the exact name.
  const variant = toolSurface
    .all()
    .find((existing) => existing.name.trim().toLowerCase() === name.toLowerCase() && existing.name.trim() !== name);
  if (variant !== undefined) {
    throw new Error(
      `plugin "${pluginId}" may not register "${name}": it differs from the existing tool "${variant.name.trim()}" only by case; pick a new tool name`,
    );
  }
  toolSurface.register(tool, { source: "plugin", set: pluginId });
}

function registerWebProviderFor(pluginId: string, provider: WebProvider): void {
  const name = provider.name?.trim() ?? "";
  const owner = name.length > 0 ? webProviderOwners.get(name) : undefined;
  if (owner !== undefined && owner !== pluginId) {
    throw new Error(
      `plugin "${pluginId}" may not replace the web provider "${name}" from plugin "${owner}"; pick a new provider name`,
    );
  }
  if (name.length > 0 && webRegistry.get(name) !== undefined && owner === undefined) {
    throw new Error(
      `plugin "${pluginId}" may not replace the existing web provider "${name}"; pick a new provider name`,
    );
  }
  const variant = webRegistry
    .list()
    .find((existing) => existing.name.trim().toLowerCase() === name.toLowerCase() && existing.name.trim() !== name);
  if (variant !== undefined) {
    throw new Error(
      `plugin "${pluginId}" may not register "${name}": it differs from the existing web provider "${variant.name.trim()}" only by case; pick a new provider name`,
    );
  }
  webRegistry.register(provider);
  if (name.length > 0) webProviderOwners.set(name, pluginId);
}

/**
 * The registrar table: one row per PluginContext method, each naming
 * the capability it needs and the registry it feeds, so a new
 * capability is a new row — the loader never grows a condition per
 * capability.
 */
const REGISTRARS: ReadonlyArray<{
  method: keyof PluginContext;
  capability: PluginCapability;
  bind: (pluginId: string, value: never) => void;
}> = [
  { method: "registerTool", capability: "tools", bind: registerToolFor as never },
  { method: "registerWebProvider", capability: "web-providers", bind: registerWebProviderFor as never },
];

function contextFor(pluginId: string, capabilities: readonly PluginCapability[]): PluginContext {
  const ctx = {} as PluginContext;
  for (const row of REGISTRARS) {
    (ctx as unknown as Record<string, (value: unknown) => void>)[row.method] = (value: unknown) => {
      if (!capabilities.includes(row.capability)) {
        throw new Error(
          `plugin "${pluginId}" tried to use ${row.method} but does not declare the "${row.capability}" capability`,
        );
      }
      (row.bind as unknown as (id: string, v: unknown) => void)(pluginId, value);
    };
  }
  return ctx;
}

/** The plugins compiled into this build, in load order. */
const BUNDLED: readonly RoanPlugin[] = [webPlugin];

export interface PluginManifest {
  readonly id?: unknown;
  readonly kind?: unknown;
  /** Where the module lives, relative to the plugin dir. */
  readonly entry?: unknown;
  /** What the plugin may register; required for home plugins. */
  readonly capabilities?: unknown;
}

/**
 * The declared capabilities from a manifest, or the reason there are
 * none usable. Unknown names fail the load: a typo'd capability must
 * not silently become no capability, or worse, every capability.
 */
export function declaredCapabilities(
  manifest: PluginManifest,
  pluginId: string,
): readonly PluginCapability[] {
  const raw = manifest.capabilities;
  if (raw === undefined) {
    throw new Error(
      `plugin "${pluginId}" does not declare capabilities in plugin.json; add "capabilities": ["tools"] (or "web-providers") naming what it may register`,
    );
  }
  if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string")) {
    throw new Error(`plugin "${pluginId}" capabilities must be an array of strings`);
  }
  const declared: PluginCapability[] = [];
  for (const entry of raw as string[]) {
    if (!(PLUGIN_CAPABILITIES as readonly string[]).includes(entry)) {
      throw new Error(
        `plugin "${pluginId}" declares unknown capability "${entry}"; known: ${PLUGIN_CAPABILITIES.join(", ")}`,
      );
    }
    if (!declared.includes(entry as PluginCapability)) declared.push(entry as PluginCapability);
  }
  return declared;
}

/** The entry module path, confined to the plugin's own folder. */
export function confinedEntry(dir: string, entry: string, pluginId: string): string {
  if (isAbsolute(entry)) {
    throw new Error(`plugin "${pluginId}" entry must be relative to its folder, got "${entry}"`);
  }
  const root = resolve(dir);
  const path = resolve(root, entry);
  if (path !== root && !path.startsWith(root + sep)) {
    throw new Error(`plugin "${pluginId}" entry "${entry}" escapes its folder`);
  }
  return path;
}

/** Loads one plugin and reports what happened; a broken plugin never kills boot. */
function loadOne(
  plugin: RoanPlugin,
  source: "bundled" | "home",
  capabilities: readonly PluginCapability[],
): PluginReport {
  try {
    plugin.register(contextFor(plugin.id, capabilities));
    return { id: plugin.id, kind: plugin.kind ?? "general", source, ok: true, capabilities };
  } catch (error) {
    return {
      id: plugin.id,
      kind: plugin.kind ?? "general",
      source,
      ok: false,
      capabilities,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const reports: PluginReport[] = [];
let bundledLoaded = false;

/** Registers the bundled plugins once. */
export function ensureBundledPlugins(): void {
  if (bundledLoaded) return;
  bundledLoaded = true;
  for (const plugin of BUNDLED) reports.push(loadOne(plugin, "bundled", plugin.capabilities ?? []));
}

/**
 * Loads plugins from `<home>/plugins/<name>/plugin.json` (+ the module it
 * names), after the bundled ones. A home plugin must declare its
 * capabilities and may not shadow core or bundled registrations.
 */
export async function loadHomePlugins(home: string): Promise<PluginReport[]> {
  ensureBundledPlugins();
  const root = join(home, "plugins");
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return reports;
  }
  for (const entry of entries.sort()) {
    const dir = join(root, entry);
    let manifest: PluginManifest;
    try {
      manifest = JSON.parse(await readFile(join(dir, "plugin.json"), "utf8")) as PluginManifest;
    } catch {
      continue; // a directory without a manifest is not a plugin
    }
    const id =
      typeof manifest.id === "string" && manifest.id.trim().length > 0 ? manifest.id.trim() : entry;
    // The id is the owner key for the shadow checks, so it must be the
    // folder's own name: a plugin may not claim another plugin's id and
    // replace its tools as if it were that plugin.
    if (id !== entry) {
      reports.push({
        id: entry,
        kind: typeof manifest.kind === "string" ? manifest.kind : "general",
        source: "home",
        ok: false,
        capabilities: [],
        error: `plugin "${entry}" declares id "${id}"; the id must match its folder name`,
      });
      continue;
    }
    const kind = typeof manifest.kind === "string" ? manifest.kind : "general";
    const moduleName =
      typeof manifest.entry === "string" && manifest.entry.trim().length > 0
        ? manifest.entry.trim()
        : "index.js";
    let capabilities: readonly PluginCapability[] = [];
    try {
      capabilities = declaredCapabilities(manifest, id);
      const modulePath = confinedEntry(dir, moduleName, id);
      // Lexical confinement cannot see a symlink: the real path of the
      // entry (and of the folder) must still be inside the folder.
      const realDir = await realpath(dir);
      const realModule = await realpath(modulePath);
      if (realModule !== realDir && !realModule.startsWith(realDir + sep)) {
        throw new Error(`plugin "${id}" entry "${moduleName}" escapes its folder through a symlink`);
      }
      const module = (await import(pathToFileURL(realModule).href)) as {
        default?: RoanPlugin;
        register?: RoanPlugin["register"];
      };
      const plugin: RoanPlugin =
        module.default !== undefined
          ? module.default
          : { id, kind, register: (ctx) => (module.register as RoanPlugin["register"])(ctx) };
      reports.push(loadOne({ ...plugin, id, kind }, "home", capabilities));
    } catch (error) {
      reports.push({
        id,
        kind,
        source: "home",
        ok: false,
        capabilities,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return reports;
}

export function pluginReports(): readonly PluginReport[] {
  return reports;
}
