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
  | "commands"
  | "jobs"
  | "minis"
  | "computer"
  | "agent"
  | "workspace"
  | "git"
  | "appearance"
  | "doctor"
  | "import"
  | "schedules"
  | "checkpoints"
  | "tools"
  | "hooks"
  | "plugins"
  | "devices"
  | "storage"
  | "permissions"
  | "webhooks"
  | "about";

export const SETTINGS_ROWS: readonly [SettingsPage, string, string][] = [
  ["providers", "Models & keys", "providers and API keys"],
  ["models", "Model roles", "thinking effort, fallback and helper models"],
  ["skills", "Skills", "procedures Roan knows, and how often it uses them"],
  ["memory", "Memory", "what Roan remembers about you and your work"],
  ["connections", "Connections", "services Roan can use for you"],
  ["commands", "Commands", "your own slash commands"],
  ["agent", "Agent", "tools, skills and MCP servers"],
  ["tools", "Tools & rules", "on or off, ask first, MCP servers"],
  ["permissions", "Permissions", "ask, accept edits, or open"],
  ["hooks", "Hooks", "shell commands at turn moments; trust per device"],
  ["plugins", "Plugins", "what loaded on this device, and what failed"],
  ["workspace", "Workspace", "files shared across devices"],
  ["git", "Git", "the workspace repository: changes, and a commit"],
  ["appearance", "Appearance", "dark, light, or follow the system"],
  ["doctor", "Doctor", "what this device and the chain look like"],
  ["import", "Import", "bring instructions over from other agents"],
  ["schedules", "Schedules", "tasks that run later"],
  ["minis", "Mini Roans", "tasks Roan handed to itself, and what they are doing"],
  ["jobs", "Background jobs", "commands left running on this device"],
  ["computer", "Computer use", "let Roan use this device's mouse and keyboard"],
  ["checkpoints", "Checkpoints", "named points to rewind to"],
  ["devices", "Sync", "the chain, the nodes, the invite"],
  ["usage", "Usage", "tokens per day, across all devices"],
  ["logs", "Logs", "what Roan on this device wrote"],
  ["audit", "Audit", "tool decisions on this device: allowed, asked, refused"],
  ["voice", "Voice", "read answers aloud, dictate messages, speech servers"],
  ["storage", "Storage window", "Android's files, next to the home"],
  ["webhooks", "Inbound webhooks", "signed events that start a turn"],
  ["about", "About", "chain, node and version"],
];
