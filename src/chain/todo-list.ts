/**
 * A task list read from and written to the chain.
 *
 * The shape is the one the `todo` tool already speaks (`TodoList`); what
 * changes is the storage: every mutation appends a `todo` event, and the list
 * is folded back from the chain on every read. Two daemon runs over the same
 * chain therefore see the same list, and so does every other device.
 */

import { nextTodoId, todosFromEvents } from "./todos.js";
import { type TodoItem, type TodoList } from "../tools/todo.js";

export interface ChainTodoListOptions {
  /** The conversation whose list this is. */
  readonly session: string;
  /** The chain's events, oldest first. */
  readonly events: () => readonly { readonly type: string; readonly data: unknown }[];
  /** Appends one `todo` event for this conversation. */
  readonly append: (data: Record<string, unknown>) => void;
}

export class ChainTodoList implements TodoList {
  constructor(private readonly options: ChainTodoListOptions) {}

  add(text: string): TodoItem {
    const trimmed = text.trim();
    if (trimmed === "") {
      throw new Error(`todo text must not be empty: ${JSON.stringify(text)}`);
    }
    const id = nextTodoId(this.options.events(), this.options.session);
    this.options.append({ session: this.options.session, op: "add", id, text: trimmed });
    return { id, text: trimmed, done: false, doing: false };
  }

  start(id: number): TodoItem {
    this.require(id);
    this.options.append({ session: this.options.session, op: "doing", id });
    return { id, text: this.find(id).text, done: false, doing: true };
  }

  complete(id: number): TodoItem {
    this.require(id);
    this.options.append({ session: this.options.session, op: "done", id });
    return { id, text: this.find(id).text, done: true, doing: false };
  }

  remove(id: number): void {
    this.require(id);
    this.options.append({ session: this.options.session, op: "remove", id });
  }

  list(): readonly TodoItem[] {
    return todosFromEvents(this.options.events(), this.options.session);
  }

  private find(id: number): TodoItem {
    const item = this.list().find((entry) => entry.id === id);
    if (item === undefined) throw new Error(`unknown todo id: ${String(id)}`);
    return item;
  }

  private require(id: number): void {
    this.find(id);
  }
}
