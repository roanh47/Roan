import type { ReactElement } from "react";

/**
 * The optional generation key: set or removed, never shown. Without one,
 * generation falls back to the model key.
 */
export function GenerateKeySection({
  apiKeySet,
  apiKey,
  busy,
  onKeyChange,
  onSave,
  onRemove,
}: {
  apiKeySet: boolean | null;
  apiKey: string;
  busy: boolean;
  onKeyChange: (value: string) => void;
  onSave: () => void;
  onRemove: () => void;
}): ReactElement {
  return (
    <>
        <label>
          Generation key{apiKeySet ? " (one is set)" : " (optional; empty uses your model key)"}
          <input
            className="panel__input"
            type="password"
            aria-label="Generation key"
            placeholder={apiKeySet ? "Paste a new key to replace it" : "Only if generation needs its own key"}
            value={apiKey}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onKeyChange(event.target.value)}
          />
        </label>
        <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="panel__primary"
            disabled={busy || apiKey.trim().length === 0}
            onClick={onSave}
          >
            Save generation key
          </button>
          {apiKeySet ? (
            <button
              type="button"
              className="panel__secondary"
              disabled={busy}
              onClick={onRemove}
            >
              Remove key
            </button>
          ) : null}
        </span>
    </>
  );
}

export default GenerateKeySection;
