/** Settings is a menu, not a drawer full of panels: chat stays the app. */
export type SettingsPage =
  | "menu"
  | "providers"
  | "models"
  | "skills"
  | "memory"
  | "usage"
  | "logs"
  | "audit"
  | "voice"
  | "connections"
  | "integrations"
  | "commands"
  | "jobs"
  | "minis"
  | "computer"
  | "agent"
  | "workspace"
  | "git"
  | "appearance"
  | "keyboard"
  | "notifications"
  | "doctor"
  | "import"
  | "schedules"
  | "checkpoints"
  | "tools"
  | "hooks"
  | "plugins"
  | "devices"
  | "tailnet"
  | "storage"
  | "permissions"
  | "webhooks"
  | "about";

/**
 * One menu row: page, label, hint, and the words an owner might search by
 * that are in neither — synonyms and the deep items on that page. Search
 * matches all four, so "quiet" finds Notifications and "dark" finds
 * Appearance without either word being on the row.
 */
export const SETTINGS_ROWS: readonly [SettingsPage, string, string, string][] = [
  ["providers", "Models & keys", "providers and API keys", "api key provider account add model openai anthropic google groq openrouter ollama lm studio base url"],
  ["models", "Model roles", "thinking effort, fallback and helper models", "effort thinking fallback helper planner executor side favorite starred recent picker"],
  ["skills", "Skills", "procedures Roan knows, and how often it uses them", "procedure skill usage proposal"],
  ["memory", "Memory", "what Roan remembers about you and your work", "facts remember forget memory.md profile"],
  ["connections", "Connections", "services Roan can use for you", "sign in oauth token service github account connect"],
  ["commands", "Commands", "your own slash commands", "slash command custom prompt shortcut"],
  ["agent", "Agent", "tools, skills and MCP servers", "capabilities mcp server tool skill"],
  ["tools", "Tools & rules", "on or off, ask first, MCP servers", "permission approve ask first rate limit mcp rule allow deny"],
  ["permissions", "Permissions", "ask, accept edits, or open", "permission mode ask accept edits open approval preset"],
  ["hooks", "Hooks", "shell commands at turn moments; trust per device", "hook shell trust event command"],
  ["plugins", "Plugins", "what loaded on this device, and what failed", "plugin loaded failed extension"],
  ["workspace", "Workspace", "files shared across devices", "files folder shared documents"],
  ["git", "Git", "the workspace repository: changes, and a commit", "commit diff changes repository branch"],
  ["appearance", "Appearance", "Catppuccin flavour, accent and text size", "catppuccin latte frappe macchiato mocha dark light theme font size text size accent color colour appearance pink"],
  ["keyboard", "Keyboard", "global keybindings, the same on every device", "keyboard shortcut keybinding rebind hotkey ctrl cmd keys"],
  ["notifications", "Notifications", "what may interrupt you, and quiet hours", "notify alert quiet hours do not disturb turn finished job ended question approval"],
  ["doctor", "Doctor", "what this device and the chain look like", "diagnostics health check chain integrity peers version"],
  ["import", "Import", "bring instructions over from other agents", "import instructions migrate other agent"],
  ["schedules", "Schedules", "tasks that run later", "schedule cron reminder later goal recurring"],
  ["minis", "Mini Roans", "tasks Roan handed to itself, and what they are doing", "mini subagent delegated task background agent"],
  ["jobs", "Background jobs", "commands left running on this device", "job process running command kill"],
  ["computer", "Computer use", "let Roan use this device's mouse and keyboard", "mouse keyboard screen control grant permission desktop"],
  ["checkpoints", "Checkpoints", "named points to rewind to", "checkpoint rewind restore undo branch"],
  ["devices", "Sync", "the chain, the nodes, the invite", "device node invite join chain pairing pair browser tailnet access autostart start at login web access backup restore"],
  ["tailnet", "Tailscale & school networks", "reach your other device from anywhere", "tailscale tailnet vpn school wifi network blocked hotspot magicdns install sign in laptop phone sync anywhere"],
  ["usage", "Usage", "tokens per day, across all devices", "tokens cost usage spend per day"],
  ["logs", "Logs", "what Roan on this device wrote", "log daemon output error debug"],
  ["audit", "Audit", "tool decisions on this device: allowed, asked, refused", "audit decisions allowed refused history pairing invite revoke"],
  ["voice", "Voice", "read answers aloud, dictate messages, speech servers", "voice read aloud dictation speech tts stt microphone"],
  ["storage", "Storage window", "Android's files, next to the home", "storage android files folder window"],
  ["webhooks", "Inbound webhooks", "signed events that start a turn", "webhook inbound signed event trigger secret"],
  ["about", "About", "chain, node and version", "about version update upgrade chain node diagnostics"],
];

/**
 * Settings that live inside a page, named the way an owner would look for
 * them. Search shows these as their own results and jumps to the page;
 * the command palette offers the same list, so the two searches agree.
 */
export interface SettingsDeepItem {
  page: SettingsPage;
  label: string;
  hint: string;
  keywords: string;
}

export const SETTINGS_DEEP_ITEMS: readonly SettingsDeepItem[] = [
  { page: "appearance", label: "Text size", hint: "in Appearance", keywords: "font size bigger smaller large text" },
  { page: "appearance", label: "Accent colour", hint: "in Appearance", keywords: "accent color colour catppuccin pink mauve blue green peach lavender rosewater flamingo" },
  { page: "appearance", label: "Catppuccin flavour", hint: "in Appearance", keywords: "catppuccin latte frappe macchiato mocha dark mode light mode theme" },
  { page: "notifications", label: "Quiet hours", hint: "in Notifications", keywords: "quiet do not disturb night silence schedule" },
  { page: "notifications", label: "Turn-finished notifications", hint: "in Notifications", keywords: "notify turn done finished alert" },
  { page: "notifications", label: "Approval notifications", hint: "in Notifications", keywords: "notify approval question waiting alert" },
  { page: "providers", label: "API keys", hint: "in Models & keys", keywords: "api key provider account secret" },
  { page: "providers", label: "Lenient stream ending", hint: "in Models & keys, per provider", keywords: "lenient stream terminator done finish truncated provider compat" },
  { page: "models", label: "Thinking effort", hint: "in Model roles", keywords: "effort thinking low normal high reasoning" },
  { page: "models", label: "Favorite models", hint: "starred in the model picker", keywords: "favorite starred recent model picker star" },
  { page: "devices", label: "Start at login", hint: "in Sync", keywords: "autostart login startup boot open" },
  { page: "devices", label: "Pair a browser", hint: "in Sync", keywords: "pairing code pair browser control credential" },
  { page: "devices", label: "Invite a device", hint: "in Sync", keywords: "invite join chain add device node code" },
  { page: "devices", label: "Device-only access", hint: "in Sync", keywords: "tailnet access device only who may connect" },
  { page: "about", label: "Check for updates", hint: "in About", keywords: "update upgrade new version download" },
  { page: "doctor", label: "Diagnostics", hint: "in Doctor", keywords: "doctor diagnostics health check copy" },
  { page: "tools", label: "Tool rate limit", hint: "in Tools & rules", keywords: "rate limit tools per minute burst" },
  { page: "voice", label: "Read aloud", hint: "in Voice", keywords: "tts read aloud speak voice answer" },
  { page: "voice", label: "Dictation", hint: "in Voice", keywords: "stt dictate microphone speech to text" },
  { page: "schedules", label: "Goals", hint: "in Schedules", keywords: "goal goals objective" },
  { page: "checkpoints", label: "Rewind", hint: "in Checkpoints", keywords: "rewind restore checkpoint undo" },
  { page: "devices", label: "Backups", hint: "in Sync", keywords: "backup schedule restore bundle checksum manifest data safety" },
  { page: "devices", label: "Restore a backup", hint: "in Sync", keywords: "restore backup import chain bundle recover" },
  { page: "tailnet", label: "Tailscale setup", hint: "in Tailscale & school networks", keywords: "tailscale install sign in tailnet magicdns checklist" },
  { page: "tailnet", label: "School Wi-Fi blocks sync", hint: "in Tailscale & school networks", keywords: "school wifi blocked vpn hotspot client isolation relay offline wait sync later" },
];

export interface SettingsSearch {
  rows: readonly (readonly [SettingsPage, string, string, string])[];
  deep: readonly SettingsDeepItem[];
}

/**
 * Filter the menu by one query. Every word must match somewhere in the
 * row (or deep item), so "quiet hours" and "font size" both land. An
 * empty query is the whole menu and no deep results — deep items are a
 * search affordance, not a second menu.
 */
export function searchSettings(query: string): SettingsSearch {
  const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return { rows: SETTINGS_ROWS, deep: [] };
  const matches = (haystack: string): boolean =>
    words.every((word) => haystack.toLowerCase().includes(word));
  return {
    rows: SETTINGS_ROWS.filter(([page, label, hint, keywords]) =>
      matches(`${page} ${label} ${hint} ${keywords}`),
    ),
    deep: SETTINGS_DEEP_ITEMS.filter((item) =>
      matches(`${item.label} ${item.hint} ${item.keywords}`),
    ),
  };
}
