/**
 * Settings search: rows match by label, hint and keywords; deep items
 * inside pages are their own results; the command palette offers exactly
 * the same deep items, so the two searches cannot drift apart.
 */

import { describe, expect, it } from "vitest";

import { shellPaletteActions } from "./palette.js";
import { SETTINGS_DEEP_ITEMS, SETTINGS_ROWS, searchSettings } from "./settings.js";

describe("searchSettings", () => {
  it("an empty query is the whole menu and no deep results", () => {
    const found = searchSettings("  ");
    expect(found.rows).toHaveLength(SETTINGS_ROWS.length);
    expect(found.deep).toHaveLength(0);
  });

  it("keywords find pages whose label never says the word", () => {
    expect(searchSettings("quiet").rows.map(([page]) => page)).toContain("notifications");
    expect(searchSettings("dark").rows.map(([page]) => page)).toContain("appearance");
    expect(searchSettings("autostart").rows.map(([page]) => page)).toContain("devices");
    expect(searchSettings("api key").rows.map(([page]) => page)).toContain("providers");
  });

  it("deep items match and name their page", () => {
    const quiet = searchSettings("quiet hours");
    expect(quiet.deep).toContainEqual(
      expect.objectContaining({ page: "notifications", label: "Quiet hours" }),
    );
    const font = searchSettings("font size");
    expect(font.deep).toContainEqual(
      expect.objectContaining({ page: "appearance", label: "Text size" }),
    );
    const updates = searchSettings("updates");
    expect(updates.deep).toContainEqual(
      expect.objectContaining({ page: "about", label: "Check for updates" }),
    );
  });

  it("every word must match; nonsense matches nothing", () => {
    expect(searchSettings("quiet banana").rows).toHaveLength(0);
    expect(searchSettings("quiet banana").deep).toHaveLength(0);
    expect(searchSettings("zzzz").rows).toHaveLength(0);
  });

  it("palette parity: every deep item and page is a palette action", () => {
    const actions = shellPaletteActions();
    for (const item of SETTINGS_DEEP_ITEMS) {
      expect(actions).toContainEqual(
        expect.objectContaining({
          id: expect.stringMatching(new RegExp(`^page:${item.page}:`)),
          label: item.label,
        }),
      );
    }
    for (const [page, label] of SETTINGS_ROWS) {
      expect(actions).toContainEqual(
        expect.objectContaining({ id: `page:${page}`, label }),
      );
    }
    // And the keywords ride along, so the palette filter finds them too.
    const quiet = actions.find((action) => action.label === "Quiet hours");
    expect(quiet?.keywords).toContain("do not disturb");
  });
});
