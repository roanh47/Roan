import { useEffect } from "react";
import { applyAppearance } from "./appearance.js";
import type { AccentSetting, FontSizeSetting, ThemeSetting } from "./appearance.js";

/**
 * The Catppuccin flavour/accent/text size are synced settings; applying
 * them is writing the palette variables the stylesheet reads. There is
 * no system/dark/light mode any more: Latte is the light flavour, the
 * other three are dark, and Mocha + pink is the default.
 */
export function useShellTheme(
  theme: ThemeSetting,
  fontSize: FontSizeSetting = "normal",
  accent: AccentSetting = "pink",
): void {
  useEffect(() => {
    applyAppearance(document.documentElement, fontSize, accent, theme);
  }, [theme, fontSize, accent]);
}
