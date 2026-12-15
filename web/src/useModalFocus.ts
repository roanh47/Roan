import { useEffect, useRef } from "react";
import type { RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The keyboard contract of a modal overlay, in one place: focus moves in
 * when it opens, Tab cycles inside it (never into the page behind),
 * Escape closes it, and focus returns to whatever opened it. Sheets, the
 * shortcuts help and the command palette all share this; before, each did
 * a subset and Tab walked straight out of every one of them.
 */
export function useModalFocus(
  container: RefObject<HTMLElement | null>,
  active: boolean,
  onClose: () => void,
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const element = container.current;
    if (element === null) return;
    const restore = document.activeElement as HTMLElement | null;

    const focusables = (): HTMLElement[] =>
      [...element.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        // The sheet scrim is a click target, not a keyboard stop: Escape
        // is the keyboard way out, and landing focus on an invisible
        // full-screen button helps nobody.
        (node) => node.closest("[hidden]") === null && !node.classList.contains("sheet__scrim"),
      );
    // Focus the first control, unless something inside already has it
    // (the palette focuses its query itself).
    if (!element.contains(document.activeElement)) {
      (focusables()[0] ?? element).focus();
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (first === undefined || last === undefined) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!element.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      // Hand focus back to the opener, when it is still in the document.
      if (restore !== null && document.contains(restore)) restore.focus();
    };
  }, [active, container]);
}
