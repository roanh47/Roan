import { useRef } from "react";
import { useModalFocus } from "../useModalFocus.js";
import type { ReactElement } from "react";

import type { TodoEntry } from "../../../src/chain/todos.js";

/**
 * The agent's task list for this conversation as a small board: To do,
 * Doing, Done. It is the same list the `todo` tool writes; moving a task
 * appends the same `todo` event the tool would, so the board is chain
 * state either way and every device folds the same columns.
 */
export function TodoSheet({
  tasks,
  onToggle,
  onStart,
  onRemove,
  onClear,
  onClose,
}: {
  tasks: readonly TodoEntry[];
  onToggle: (id: number, done: boolean) => void;
  onStart: (id: number) => void;
  onRemove: (id: number) => void;
  onClear: () => void;
  onClose: () => void;
}): ReactElement {
  const wrap = useRef<HTMLDivElement>(null);
  useModalFocus(wrap, true, onClose);

  const columns: readonly { title: string; tasks: readonly TodoEntry[] }[] = [
    { title: "To do", tasks: tasks.filter((task) => !task.done && !task.doing) },
    { title: "Doing", tasks: tasks.filter((task) => task.doing && !task.done) },
    { title: "Done", tasks: tasks.filter((task) => task.done) },
  ];
  const open = tasks.filter((task) => !task.done).length;

  const row = (task: TodoEntry): ReactElement => (
    <li key={task.id} className={task.done ? "todo__row todo__row--done" : "todo__row"}>
      <button
        type="button"
        className="todo__check"
        aria-label={task.done ? `Reopen ${task.text}` : `Finish ${task.text}`}
        onClick={() => onToggle(task.id, !task.done)}
      >
        {task.done ? "✓" : task.doing ? "▶" : ""}
      </button>
      <span className="todo__text">{task.text}{task.doing && !task.done ? <span className="sr-only"> (doing)</span> : null}</span>
      {!task.done && !task.doing ? (
        <button type="button" className="todo__move" aria-label={`Start ${task.text}`} onClick={() => onStart(task.id)}>
          Start
        </button>
      ) : null}
      {task.doing && !task.done ? (
        <button
          type="button"
          className="todo__move"
          aria-label={`Finish ${task.text}`}
          onClick={() => onToggle(task.id, true)}
        >
          Done
        </button>
      ) : null}
      <button
        type="button"
        className="todo__remove"
        aria-label={`Remove ${task.text}`}
        onClick={() => onRemove(task.id)}
      >
        ×
      </button>
    </li>
  );

  return (
    <div ref={wrap} className="sheet__wrap" role="dialog" aria-modal="true" aria-label="Task list">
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
            columns
              .filter((column) => column.tasks.length > 0)
              .map((column) => (
                <section key={column.title} aria-label={column.title}>
                  <h3 className="todo__column">{column.title}</h3>
                  <ul className="todo__list">{column.tasks.map(row)}</ul>
                </section>
              ))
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
