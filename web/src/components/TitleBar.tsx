import type { ReactElement } from "react";
import type { EffortLevel } from "../chain.js";

export interface TitleBarProps {
  /** The window title: the open chat, the settings page, or "Settings". */
  pageTitle: string;
  /** A settings subpage is open, so the menu button becomes a back button. */
  inSettingsSubpage: boolean;
  menuOpen: boolean;
  railExpanded: boolean;
  effort: EffortLevel | null;
  provider: string | undefined;
  shownModel: string | undefined;
  onBack: () => void;
  onToggleMenu: () => void;
  onToggleRail: () => void;
  onOpenSheet: () => void;
  /** Permission preset indicator; tapping opens Settings → Permissions. */
  permissionMode?: "ask" | "accept-edits" | "open";
  onOpenPermissions?: () => void;
}

/**
 * The bar across the top: back/menu, rail toggle, title, thinking effort and
 * the model. It draws state only; every action is a prop.
 */
export function TitleBar({
  pageTitle,
  inSettingsSubpage,
  menuOpen,
  railExpanded,
  effort,
  provider,
  shownModel,
  onBack,
  onToggleMenu,
  onToggleRail,
  onOpenSheet,
  permissionMode = "open",
  onOpenPermissions,
}: TitleBarProps): ReactElement {
  return (
    <header className="titlebar" data-tauri-drag-region>
      {inSettingsSubpage ? (
        <button
          type="button"
          className="titlebar__menu"
          aria-label="Back"
          onClick={onBack}
        >
          ‹
        </button>
      ) : (
        <button
          type="button"
          className="titlebar__menu titlebar__menu--drawer"
          aria-label="Menu"
          aria-expanded={menuOpen}
          aria-controls="rail"
          onClick={onToggleMenu}
        >
          ☰
        </button>
      )}
      <button
        type="button"
        className="titlebar__railtoggle"
        aria-label={railExpanded ? "Hide sidebar" : "Show sidebar"}
        aria-expanded={railExpanded}
        aria-controls="rail"
        onClick={onToggleRail}
      >
        ☰
      </button>
      <h1 className="titlebar__title" data-tauri-drag-region>
        {pageTitle}
      </h1>
      <button
        type="button"
        className={
          effort === "high"
            ? "titlebar__effort titlebar__effort--high"
            : effort === "low"
              ? "titlebar__effort titlebar__effort--low"
              : "titlebar__effort"
        }
        aria-label={`Thinking effort: ${effort ?? "normal"} — tap to change`}
        title={`Thinking effort: ${effort ?? "normal"} (low, normal, high)`}
        onClick={onOpenSheet}
      >
        <span aria-hidden="true">◐</span>
      </button>
      <button
        type="button"
        className="titlebar__effort"
        aria-label={`Permission mode: ${permissionMode === "accept-edits" ? "Accept edits" : permissionMode === "ask" ? "Ask" : "Open"} — tap to change`}
        title="Permission mode — tap to change in Settings"
        onClick={onOpenPermissions}
      >
        {permissionMode === "accept-edits" ? "Accept edits" : permissionMode === "ask" ? "Ask" : "Open"}
      </button>
      <button
        type="button"
        className="titlebar__model"
        onClick={onOpenSheet}
        aria-label={`Model: ${shownModel ?? "none selected"}${provider === undefined ? "" : ` via ${provider}`} — tap to switch`}
        title={`${provider ?? "no provider"} — tap to switch`}
      >
        {shownModel ?? "Select a model"}
      </button>
    </header>
  );
}
