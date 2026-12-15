import { useCallback, useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { GenerateKeySection } from "./GenerateKeySection.js";
import {
  NUMBER_FIELDS,
  TEXT_FIELDS,
  type GenerateAnswer,
  type NumberField,
  type TextField,
} from "./generate-panel-fields.js";

/**
 * Generation providers: which backend makes images (and video/music when a
 * provider exists), the ComfyUI address and workflow, and an optional
 * generation key. Synced like every setting; the key and the workflow are
 * set or removed here, never shown back.
 */
export function GeneratePanel({ client }: { client: ChainClient }): ReactElement {
  const [draft, setDraft] = useState<Record<TextField, string>>({
    backend: "",
    imageBackend: "",
    videoBackend: "",
    musicBackend: "",
    baseUrl: "",
    model: "",
  });
  const [numbers, setNumbers] = useState<Record<NumberField, string>>({
    timeoutMs: "",
    pollIntervalMs: "",
    maxBytes: "",
  });
  const [workflowSet, setWorkflowSet] = useState<boolean | null>(null);
  const [apiKeySet, setApiKeySet] = useState<boolean | null>(null);
  const [workflow, setWorkflow] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const take = useCallback((answer: GenerateAnswer, done: string | null): boolean => {
    if (answer.ok === true && answer.generate !== undefined) {
      const generate = answer.generate;
      setDraft({
        backend: generate.backend,
        imageBackend: generate.imageBackend,
        videoBackend: generate.videoBackend,
        musicBackend: generate.musicBackend,
        baseUrl: generate.baseUrl,
        model: generate.model,
      });
      setNumbers({
        timeoutMs: generate.timeoutMs === null ? "" : String(generate.timeoutMs),
        pollIntervalMs: generate.pollIntervalMs === null ? "" : String(generate.pollIntervalMs),
        maxBytes: generate.maxBytes === null ? "" : String(generate.maxBytes),
      });
      setWorkflowSet(generate.workflowSet);
      setApiKeySet(generate.apiKeySet);
      setStatus(generate.problem ?? done);
      return true;
    }
    setStatus(answer.error ?? "that did not work");
    return false;
  }, []);

  useEffect(() => {
    void client
      .request<GenerateAnswer>("generate_config_status")
      .then((answer) => take(answer, null))
      .catch(() => setStatus("could not read the generation settings"));
  }, [client, take]);

  function act(kind: string, data: Record<string, unknown>, done: string): void {
    setBusy(true);
    void client
      .request<GenerateAnswer>(kind, data)
      .then((answer) => {
        if (!take(answer, done)) return;
        if (kind === "generate_key_set") setApiKey("");
        if (kind === "generate_config_save") setWorkflow("");
      })
      .catch(() => setStatus("that did not work"))
      .finally(() => setBusy(false));
  }

  function save(): void {
    const data: Record<string, unknown> = { ...draft };
    for (const [field] of NUMBER_FIELDS) {
      const raw = numbers[field].trim();
      if (raw.length === 0) {
        data[field] = null;
      } else {
        const value = Number(raw);
        if (!Number.isFinite(value) || value <= 0) {
          setStatus(`${field} must be a positive number, or empty`);
          return;
        }
        data[field] = value;
      }
    }
    if (workflow.trim().length > 0) {
      try {
        const parsed: unknown = JSON.parse(workflow);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          setStatus("the workflow must be a ComfyUI workflow object");
          return;
        }
        data["workflow"] = parsed;
      } catch {
        setStatus("the workflow is not valid JSON");
        return;
      }
    }
    act("generate_config_save", data, "generation settings saved — they sync to every device");
  }

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Generation</h2>
      </header>
      <p className="panel__sub">
        Who makes images for Roan: a local ComfyUI, OpenAI images, or a plugin provider. Settings
        sync to every device.
        {workflowSet === null
          ? " Loading…"
          : `${workflowSet ? " A ComfyUI workflow is saved." : ""}${apiKeySet ? " A generation key is set." : ""}`}
      </p>
      {status !== null ? (
        <p className="panel__status" role="status">
          {status}
        </p>
      ) : null}
      <div className="panel__form">
        {TEXT_FIELDS.map(([field, label, placeholder]) => (
          <label key={field}>
            {label}
            <input
              className="panel__input"
              aria-label={label}
              placeholder={placeholder}
              value={draft[field]}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setDraft((value) => ({ ...value, [field]: event.target.value }))}
            />
          </label>
        ))}
        {NUMBER_FIELDS.map(([field, label]) => (
          <label key={field}>
            {label}
            <input
              className="panel__input"
              aria-label={label}
              placeholder="empty uses the default"
              value={numbers[field]}
              inputMode="numeric"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setNumbers((value) => ({ ...value, [field]: event.target.value }))}
            />
          </label>
        ))}
        <label>
          ComfyUI workflow{workflowSet ? " (one is saved)" : ""}
          <textarea
            className="panel__input panel__textarea"
            aria-label="ComfyUI workflow"
            placeholder="Paste a workflow in API format to save or replace it"
            value={workflow}
            spellCheck={false}
            onChange={(event) => setWorkflow(event.target.value)}
          />
        </label>
        <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="panel__primary" disabled={busy} onClick={save}>
            Save generation settings
          </button>
          {workflowSet ? (
            <button
              type="button"
              className="panel__secondary"
              disabled={busy}
              onClick={() => act("generate_config_save", { workflow: null }, "ComfyUI workflow removed")}
            >
              Remove workflow
            </button>
          ) : null}
        </span>
        <GenerateKeySection
          apiKeySet={apiKeySet}
          apiKey={apiKey}
          busy={busy}
          onKeyChange={setApiKey}
          onSave={() => act("generate_key_set", { apiKey: apiKey.trim() }, "generation key saved")}
          onRemove={() => act("generate_key_remove", {}, "generation key removed")}
        />
      </div>
    </section>
  );
}

export default GeneratePanel;
