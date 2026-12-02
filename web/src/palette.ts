import type { CommandAction } from "./components/CommandPalette.js";
import { SETTINGS_ROWS } from "./settings.js";

/** Everything the palette can do: the same places the rail and Settings reach. */
export function shellPaletteActions(): readonly CommandAction[] {
  return [
    { id: "new-chat", label: "New chat", hint: "Ctrl/Cmd N" },
    { id: "temporary-chat", label: "Temporary chat", hint: "not kept in history" },
    { id: "search", label: "Search chats", hint: "Ctrl/Cmd K" },
    { id: "test-sync", label: "Test sync", hint: "probe every device" },
    { id: "shortcuts", label: "Keyboard shortcuts", hint: "?" },
    ...SETTINGS_ROWS.map(([page, label, hint]) => ({ id: `page:${page}`, label, hint })),
  ];
}
