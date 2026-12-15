import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { ChainClient } from "../chain.js";

/** The editing rules as the daemon reports them. */
export interface EditingRules {
  postEditCommand: string;
  readOnlyPaths: string[];
}

interface EditingReply {
  ok?: boolean;
  error?: string;
  editing?: EditingRules;
}

/**
 * Editing rules: a check command run after every file write/edit (a
 * formatter, linter or test run; `{file}` names the edited file), and
 * read-only path patterns the file tools may not change. Synced like
 * every setting, enforced by the guard on whichever device runs the
 * tool. The shell is not bound by the patterns — the card says so,
 * because pretending otherwise would be a lie.
 */
export function EditingCard({ client }: { client: ChainClient }): ReactElement {
  const [command, setCommand] = useState("");
  const [patterns, setPatterns] = useState("");
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback((): void => {
    void client
      .request<EditingReply>("editing_rules")
      .then((answer) => {
        if (answer.editing !== undefined) {
          setCommand(answer.editing.postEditCommand);
          setPatterns(answer.editing.readOnlyPaths.join("\n"));
        }
      })
      .catch(() => setNote("the daemon did not answer"));
  }, [client]);

  useEffect(load, [load]);

  function save(): void {
    const readOnlyPaths = patterns
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    void client
      .request<EditingReply>("editing_rules", { postEditCommand: command.trim(), readOnlyPaths })
      .then((answer) => {
        if (answer.ok === true && answer.editing !== undefined) {
          setCommand(answer.editing.postEditCommand);
          setPatterns(answer.editing.readOnlyPaths.join("\n"));
          setNote("saved — applies from the next tool call, on every device");
        } else {
          setNote(answer.error ?? "the change did not stick");
        }
      })
      .catch(() => setNote("the change did not stick"));
  }

  return (
    <section aria-label="Editing rules">
      <h2 className="panel__title">Editing rules</h2>
      <p className="panel__intro">
        After Roan writes or edits a file, run this command in the workspace and show the result with
        the edit — a formatter, linter or test run. {"{file}"} is replaced with the edited file.
        Leave it empty for no check.
      </p>
      {note !== null ? (
        <p className="panel__note" role="status">
          {note}
        </p>
      ) : null}
      <div className="panel__form">
        <label>
          Post-edit check command
          <input
            className="panel__input"
            aria-label="Post-edit check command"
            placeholder="npm run typecheck"
            value={command}
            onChange={(event) => setCommand(event.target.value)}
          />
        </label>
        <label>
          Read-only paths (one glob per line)
          <textarea
            className="panel__input"
            aria-label="Read-only paths"
            placeholder={"generated/**\n*.lock"}
            rows={3}
            value={patterns}
            onChange={(event) => setPatterns(event.target.value)}
          />
        </label>
        <p className="panel__intro">
          The file tools may read these paths but never write, edit, move or delete them. The shell is
          not bound by the patterns.
        </p>
        <button type="button" className="panel__cta" onClick={save}>
          Save editing rules
        </button>
      </div>
    </section>
  );
}

export default EditingCard;
