import { useEffect, useState } from "react";
import type { ChainSnapshot } from "./chain.js";

/**
 * The theme is a setting and travels; "system" follows the operating system.
 * On Android the shell resolves "system" itself (it also paints the system
 * bars), and hands the answer over; elsewhere prefers-color-scheme decides.
 */
export function useShellTheme(theme: ChainSnapshot["theme"]): void {
  const [shellTheme, setShellTheme] = useState<"light" | "dark" | null>(null);

  useEffect(() => {
    const onShellTheme = (event: Event): void => {
      const next = (event as CustomEvent<{ theme?: string }>).detail?.theme;
      if (next === "light" || next === "dark") setShellTheme(next);
    };
    window.addEventListener("roan-shell-theme", onShellTheme);
    const fromDataset = document.documentElement.dataset["shellTheme"];
    if (fromDataset === "light" || fromDataset === "dark") setShellTheme(fromDataset);
    return () => window.removeEventListener("roan-shell-theme", onShellTheme);
  }, []);

  useEffect(() => {
    // A test environment or an old shell may not have matchMedia; the theme
    // then follows the explicit setting only instead of crashing the app.
    const media =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: light)")
        : null;
    const apply = (): void => {
      const systemLight = shellTheme !== null ? shellTheme === "light" : media?.matches === true;
      const light = theme === "light" || (theme === "system" && systemLight);
      document.documentElement.setAttribute("data-theme", light ? "light" : "dark");
    };
    apply();
    if (media === null || theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme, shellTheme]);
}
