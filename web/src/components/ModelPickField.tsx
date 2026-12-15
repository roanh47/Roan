import { useEffect, useId, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

/**
 * The one provider+model picker every secondary model slot uses: the
 * fallback, the three helper (auxiliary) slots and the turn-role pins.
 * Before this, ModelRolesPanel repeated the same select+input+Save/Clear
 * block seven times and every slot was a typed model id with no list to
 * pick from (M07: "build the picker first").
 *
 * The model field is a text input with the provider's live /models list
 * as suggestions (a datalist): picking is one tap when the list loads,
 * and typing an id the list does not carry still works, because a
 * catalogue cannot know what a key may call. An empty model means the
 * slot inherits the main model; Clear says so in one press.
 */

export interface PickAccount {
  id: string;
  label: string;
}

export interface ModelPick {
  /** A saved provider account id; empty means the provider in use. */
  provider: string;
  model: string;
}

interface LiveModel {
  id: string;
  name: string;
}

export interface ModelPickFieldProps {
  client: ChainClient;
  label: string;
  hint: string;
  pick: ModelPick;
  /** Saved accounts for the provider select; omit for a same-provider pin. */
  accounts?: readonly PickAccount[];
  /** The provider in use, whose live list fills the suggestions. */
  activeProvider: string | null;
  placeholder: string;
  onChange: (pick: ModelPick) => void;
  onSave: (pick: ModelPick) => void;
}

export function ModelPickField({
  client,
  label,
  hint,
  pick,
  accounts,
  activeProvider,
  placeholder,
  onChange,
  onSave,
}: ModelPickFieldProps): ReactElement {
  const [models, setModels] = useState<LiveModel[]>([]);
  const listId = useId();
  const effectiveProvider = pick.provider.length > 0 ? pick.provider : activeProvider;

  useEffect(() => {
    let alive = true;
    setModels([]);
    if (effectiveProvider === null || effectiveProvider.length === 0) return;
    void client
      .request<{ models?: LiveModel[]; error?: string }>("models_list", { id: effectiveProvider })
      .then((answer) => {
        if (alive) setModels(answer.models ?? []);
      })
      .catch(() => {
        // No list is not an error here: the typed id still saves.
        if (alive) setModels([]);
      });
    return () => {
      alive = false;
    };
  }, [client, effectiveProvider]);

  return (
    <div className="panel__form">
      <span className="panel__path">{label} model</span>
      <span className="panel__sub">{hint}</span>
      {accounts !== undefined ? (
        <select
          className="panel__input"
          aria-label={`${label} provider`}
          value={pick.provider}
          onChange={(event) => onChange({ ...pick, provider: event.target.value })}
        >
          <option value="">Same provider as the main model</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.label}
            </option>
          ))}
        </select>
      ) : null}
      <input
        className="panel__input"
        aria-label={`${label} model id`}
        placeholder={placeholder}
        value={pick.model}
        list={models.length > 0 ? listId : undefined}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onChange({ ...pick, model: event.target.value })}
      />
      {models.length > 0 ? (
        <datalist id={listId}>
          {models.map((entry) => (
            <option key={entry.id} value={entry.id} label={entry.name} />
          ))}
        </datalist>
      ) : null}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="panel__primary" onClick={() => onSave(pick)}>
          Save
        </button>
        <button
          type="button"
          className="panel__secondary"
          onClick={() => onSave({ provider: "", model: "" })}
        >
          Clear
        </button>
      </div>
    </div>
  );
}
