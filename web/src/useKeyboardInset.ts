import { useEffect } from "react";

/**
 * The soft keyboard must never cover the composer. The Android shell hands the
 * IME inset over as a CSS variable (edge-to-edge window); where there is no
 * native inset (a browser, a desktop window), visualViewport answers.
 */
export function useKeyboardInset(): void {
  useEffect(() => {
    const root = document.documentElement;
    const vv = window.visualViewport;
    const native = (): boolean => root.dataset["nativeKeyboard"] === "1";
    const apply = (): void => {
      if (vv === null || vv === undefined || native()) return;
      // A test environment (or an old shell) may expose a partial
      // visualViewport; a missing number is "no keyboard", never a crash.
      const height = typeof vv.height === "number" && Number.isFinite(vv.height) ? vv.height : window.innerHeight;
      const offset = typeof vv.offsetTop === "number" && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
      const inset = Math.max(0, window.innerHeight - height - offset);
      root.style.setProperty("--keyboard-inset", `${String(Math.round(inset))}px`);
    };
    const onKeyboard = (event: Event): void => {
      const height = (event as CustomEvent<{ height?: number }>).detail?.height ?? 0;
      if (height <= 0) return;
      const scroller = document.querySelector(".transcript");
      if (scroller !== null) scroller.scrollTo({ top: scroller.scrollHeight });
    };
    vv?.addEventListener("resize", apply);
    vv?.addEventListener("scroll", apply);
    window.addEventListener("roan-keyboard", onKeyboard);
    apply();
    return () => {
      vv?.removeEventListener("resize", apply);
      vv?.removeEventListener("scroll", apply);
      window.removeEventListener("roan-keyboard", onKeyboard);
    };
  }, []);
}
