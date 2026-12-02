import { useEffect } from "react";
import type { ReactElement } from "react";

import type { TodoEntry } from "../../../src/chain/todos.js";

/**
 * The agent's task list for this conversation: the same list the `todo` tool
 * writes, as a screen. Ticking a box appends the same `todo` event the tool
 * would, so the list is chain state either way.
 */
export function TodoSheet({
  tasks,
  onToggle,
  onRemove,
  onClear,
  onClose,
}: {
  tasks: readonly TodoEntry[];
  onToggle: (id: number, done: boolean) => void;
  onRemove: (id: number) => void;
  onClear: () => void;
  onClose: () => void;
}): ReactElement {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const open = tasks.filter((task) => !task.done).length;

  return (
    <div className="sheet__wrap" role="dialog" aria-label="Task list">
      <button type="button" className="sheet__scrim" aria-label="Close" onClick={onClose} />
      <div className="sheet">
        <div className="sheet__grip" aria-hidden="true" />
        <header className="sheet__head">
          <h2 className="sheet__title">
            Task list{open > 0 ? ` · ${String(open)} open` : ""}
          </h2>
          <button type="button" className="sheet__close" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="sheet__body">
          {tasks.length === 0 ? (
            <p className="sheet__note">Nothing on the list. Ask Roan to plan something and it appears here.</p>
          ) : (
            <ul className="todo__list">
              {tasks.map((task) => (
                <li key={task.id} className={task.done ? "todo__row todo__row--done" : "todo__row"}>
                  <button
                    type="button"
                    className="todo__check"
                    aria-label={task.done ? `Reopen ${task.text}` : `Finish ${task.text}`}
                    aria-pressed={task.done}
                    onClick={() => onToggle(task.id, !task.done)}
                  >
                    {task.done ? "✓" : ""}
                  </button>
                  <span className="todo__text">{task.text}</span>
                  <button
                    type="button"
                    className="todo__remove"
                    aria-label={`Remove ${task.text}`}
                    onClick={() => onRemove(task.id)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          {tasks.length > 0 ? (
            <button type="button" className="panel__secondary" onClick={onClear}>
              Clear the list
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
