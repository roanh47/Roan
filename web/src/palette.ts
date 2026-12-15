import type { CommandAction } from "./components/CommandPalette.js";
import { SETTINGS_DEEP_ITEMS, SETTINGS_ROWS } from "./settings.js";

/**
 * Everything the palette can do: the same places the rail and Settings
 * reach. Settings pages carry their search keywords, and the deep items
 * inside pages are actions of their own — so "quiet hours" in the palette
 * lands where "quiet hours" in Settings search lands.
 */
export function shellPaletteActions(): readonly CommandAction[] {
  return [
    { id: "new-chat", label: "New chat", hint: "Ctrl/Cmd N", keywords: "conversation start" },
    { id: "temporary-chat", label: "Temporary chat", hint: "not kept in history", keywords: "ephemeral private conversation" },
    { id: "search", label: "Search chats", hint: "Ctrl/Cmd K", keywords: "find conversation history" },
    { id: "test-sync", label: "Test sync", hint: "probe every device", keywords: "sync devices chain probe" },
    { id: "shortcuts", label: "Keyboard shortcuts", hint: "?", keywords: "keys hotkeys help" },
    ...SETTINGS_ROWS.map(([page, label, hint, keywords]) => ({
      id: `page:${page}`,
      label,
      hint,
      keywords: `settings ${keywords}`,
    })),
    ...SETTINGS_DEEP_ITEMS.map((item) => ({
      // Unique per item (the palette keys rows by id); the shell reads the
      // page back out of the first segment.
      id: `page:${item.page}:${item.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      label: item.label,
      hint: item.hint,
      keywords: `settings ${item.keywords}`,
    })),
  ];
}
