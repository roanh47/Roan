import { useEffect, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";
import type { TodoEntry } from "../../../src/chain/todos.js";
import type { SessionSummary } from "../chain.js";
import { sessionTree } from "../conversation.js";

export interface RailProps {
  menuOpen: boolean;
  /** No new conversation or message while a turn is open or the chain is offline. */
  disabled: boolean;
  activeSession: string | null;
  sessions: readonly SessionSummary[];
  archivedSessions: readonly SessionSummary[];
  /** Lowercased transcript text per session, for search. */
  sessionText: ReadonlyMap<string, string>;
  /** Approvals waiting per session; the card lives in that conversation. */
  pendingApprovals?: ReadonlyMap<string, number>;
  tasks: readonly TodoEntry[];
  exportNote: string | null;
  settingsActive: boolean;
  /** An update is waiting; the Settings entry wears a badge until it lands. */
  updateAvailable?: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  onCloseMenu: () => void;
  onNewChat: () => void;
  onTemporaryChat: () => void;
  onOpenTasks: () => void;
  onOpenSettings: () => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onExport: (id: string) => void;
  onArchive: (id: string) => void;
  onUnarchive: (id: string) => void;
  onDelete: (id: string) => void;
}

/**
 * The conversation drawer: new and temporary chats, the task list, search, the
 * session rows with rename/export/archive/delete, the archived fold and the
 * settings entry. It owns only the state a drawer shows (query, rename draft,
 * archived fold); everything else is a prop.
 */
export function Rail({
  menuOpen,
  disabled,
  activeSession,
  sessions,
  archivedSessions,
  sessionText,
  pendingApprovals,
  tasks,
  exportNote,
  settingsActive,
  updateAvailable,
  searchRef,
  onCloseMenu,
  onNewChat,
  onTemporaryChat,
  onOpenTasks,
  onOpenSettings,
  onSelect,
  onRename,
  onExport,
  onArchive,
  onUnarchive,
  onDelete,
}: RailProps): ReactElement {
  const [query, setQuery] = useState("");
  const asideRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  // Drawer keyboard contract: opening moves focus into the drawer (search
  // first), Escape closes it, and closing hands focus back to the menu
  // button when focus was inside. On a wide screen the rail is a column
  // and menuOpen never turns on, so none of this fires there.
  useEffect(() => {
    if (menuOpen && !wasOpen.current) {
      searchRef.current?.focus();
    }
    if (!menuOpen && wasOpen.current) {
      const aside = asideRef.current;
      if (aside !== null && aside.contains(document.activeElement)) {
        document.querySelector<HTMLElement>(".titlebar__menu--drawer")?.focus();
      }
    }
    wasOpen.current = menuOpen;
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseMenu();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen, onCloseMenu, searchRef]);
  /** The chat being renamed, with its draft title; null when not editing. */
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const needle = query.trim().toLowerCase();
  const visibleSessions = sessionTree(sessions).filter(({ session }) => {
    if (needle.length === 0) return true;
    if (session.title.toLowerCase().includes(needle)) return true;
    return (sessionText.get(session.id) ?? "").includes(needle);
  });
  return (
    <>
      {menuOpen ? (
        <button
          type="button"
          className="rail__scrim"
          aria-label="Close menu"
          onClick={onCloseMenu}
        />
      ) : null}

      <aside ref={asideRef} id="rail" className={menuOpen ? "rail rail--open" : "rail"} aria-label="Conversations">
        <div className="rail__brand">
          <span className="rail__mark" aria-hidden="true" />
          <span className="rail__name">Roan</span>
        </div>

        <button
          type="button"
          className="rail__new"
          disabled={disabled}
          onClick={onNewChat}
        >
          ＋ New chat
        </button>
        <button
          type="button"
          className="rail__new rail__new--temporary"
          disabled={disabled}
          title="A chat that ends when you start another one; it is not kept in history"
          onClick={onTemporaryChat}
        >
          ◌ Temporary chat
        </button>
        <button
          type="button"
          className="rail__new rail__new--tasks"
          disabled={activeSession === null}
          title="The task list Roan keeps for this conversation"
          onClick={onOpenTasks}
        >
          ☑ Task list{tasks.length > 0 ? ` · ${String(tasks.filter((task) => !task.done).length)} open` : ""}
        </button>

        <input
          ref={searchRef}
          className="rail__search"
          placeholder="Search chats  ·  Ctrl-K"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />

        {exportNote !== null ? <p className="rail__exportnote">{exportNote}</p> : null}
        <div className="rail__sessions">
          {visibleSessions.length === 0 ? (
            sessions.length === 0 && archivedSessions.length === 0 ? (
              <p className="rail__empty" role="status">
                No chats yet. Start a new chat and it will live here, on every device.
              </p>
            ) : needle.length > 0 ? (
              <p className="rail__empty" role="status">
                No chats match “{query.trim()}”.{" "}
                <button type="button" className="rail__clearsearch" onClick={() => setQuery("")}>
                  Clear search
                </button>
              </p>
            ) : null
          ) : null}
          <ul className="rail__list">
            {visibleSessions.map(({ session, depth }) => (
                <li key={session.id} style={depth > 0 ? { paddingLeft: depth * 16 } : undefined}>
                  {renaming !== null && renaming.id === session.id ? (
                    <input
                      className="rail__rename"
                      autoFocus
                      aria-label="Rename chat"
                      // Typing replaces the old name instead of appending to it.
                      onFocus={(event) => event.target.select()}
                      value={renaming.draft}
                      onChange={(event) => setRenaming({ id: session.id, draft: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          const title = renaming.draft.trim();
                          if (title.length > 0) onRename(session.id, title);
                          setRenaming(null);
                        } else if (event.key === "Escape") {
                          setRenaming(null);
                        }
                      }}
                    />
                  ) : (
                    <div
                      className={
                        session.id === activeSession ? "rail__row rail__row--active" : "rail__row"
                      }
                    >
                      <button
                        type="button"
                        className="rail__session"
                        aria-current={session.id === activeSession ? "true" : undefined}
                        onClick={() => onSelect(session.id)}
                        title={`${session.title} — ${String(session.messages)} messages${depth > 0 ? " (branch)" : ""}`}
                      >
                        {depth > 0 ? `↳ ${session.title}` : session.title}
                        {(pendingApprovals?.get(session.id) ?? 0) > 0 ? (
                          <span
                            className="rail__approval"
                            role="status"
                            aria-label={`${String(pendingApprovals?.get(session.id) ?? 0)} approval waiting in this chat`}
                            title="An approval is waiting in this chat"
                          >
                            ● {String(pendingApprovals?.get(session.id) ?? 0)}
                          </span>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className="rail__edit"
                        aria-label={`Rename ${session.title}`}
                        title="Rename"
                        onClick={() => setRenaming({ id: session.id, draft: session.title })}
                      >
                        ✎
                      </button>
                      <button
                        type="button"
                        className="rail__edit"
                        aria-label={`Export ${session.title}`}
                        title="Export as markdown"
                        onClick={() => onExport(session.id)}
                      >
                        ⤓
                      </button>
                      <button
                        type="button"
                        className="rail__edit"
                        aria-label={`Archive ${session.title}`}
                        title="Archive"
                        onClick={() => onArchive(session.id)}
                      >
                        ▣
                      </button>
                      <button
                        type="button"
                        className="rail__edit"
                        aria-label={`Delete ${session.title}`}
                        title="Delete"
                        onClick={() => {
                          if (confirm(`Delete "${session.title}"? It cannot be undone.`)) {
                            onDelete(session.id);
                          }
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </li>
              ))}
          </ul>
          {archivedSessions.length > 0 ? (
            <div className="rail__archived">
              <button
                type="button"
                className="rail__archivetoggle"
                aria-expanded={showArchived}
                onClick={() => setShowArchived((value) => !value)}
              >
                {showArchived ? "Hide archived" : `Archived (${String(archivedSessions.length)})`}
              </button>
              {showArchived ? (
                <ul className="rail__list">
                  {archivedSessions.map((session) => (
                    <li key={session.id}>
                      <div className="rail__row">
                        <span className="rail__session rail__session--archived" title={session.title}>
                          {session.title}
                        </span>
                        <button
                          type="button"
                          className="rail__edit"
                          aria-label={`Unarchive ${session.title}`}
                          title="Unarchive"
                          onClick={() => onUnarchive(session.id)}
                        >
                          ↺
                        </button>
                        <button
                          type="button"
                          className="rail__edit"
                          aria-label={`Delete ${session.title}`}
                          title="Delete"
                          onClick={() => {
                            if (confirm(`Delete "${session.title}"? It cannot be undone.`)) {
                              onDelete(session.id);
                            }
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>

        <button
          type="button"
          className={settingsActive ? "rail__footer rail__footer--active" : "rail__footer"}
          onClick={onOpenSettings}
        >
          ⚙ Settings
          {updateAvailable === true ? (
            <span className="rail__updatebadge" role="status">
              Update
            </span>
          ) : null}
        </button>
      </aside>
    </>
  );
}
